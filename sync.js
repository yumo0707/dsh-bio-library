/** BioLit multi-user project sync (beta.12).
 *
 * Host-side bridge between a local BioLit library and a BioLit sync server.
 * Every participant installs BioLit, signs in with the same sync server, and
 * shares a cloud project via invite code. Only shareable bibliographic
 * metadata + PDF files are exchanged: per-user annotations, fixed translations,
 * personal notes and reading state stay strictly local (reading/<uid>.json,
 * <uid>.md, reader.html storage) and are never placed in any request body.
 */
import { readFileSync } from 'node:fs'

// Official BioLit sync service. The sharecode is required by the hosting
// platform; projects themselves are isolated by account membership + invite code.
const DEFAULT_SERVER = 'https://biolit-sync-server.app.workbuddy.host/?sharecode=XCKQRIORLH'
const POLL_MS = 20000
const MAX_PDF_BYTES = 40 * 1024 * 1024
// Bound each sync cycle so a large library finishes well inside the RPC timeout;
// remaining papers are picked up on the next 20-second poll.
const MAX_PUSH_PER_CYCLE = 30
const MAX_IMPORT_PER_CYCLE = 15

function cleanStr(value, max = 500) {
  return String(value == null ? '' : value).replace(/\x00/g, '').trim().slice(0, max)
}

function normalizeServerUrl(raw) {
  const s = cleanStr(raw, 300).replace(/\/+$/, '')
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) throw new Error('同步服务地址需以 http:// 或 https:// 开头')
  try {
    const u = new URL(s)
    if (!u.hostname || u.username || u.password) throw new Error('同步服务地址格式不正确')
    const base = `${u.origin}${u.pathname}`.replace(/\/+$/, '')
    const code = cleanStr(u.searchParams.get('sharecode') || '', 80)
    return code ? `${base}?sharecode=${encodeURIComponent(code)}` : base
  } catch (err) {
    throw new Error(err.message || '同步服务地址格式不正确')
  }
}

function apiUrl(serverUrl, endpoint) {
  const [base, query = ''] = String(serverUrl || '').split('?')
  const share = query.split('&').find((p) => p.startsWith('sharecode=')) || ''
  const sep = String(endpoint || '').includes('?') ? '&' : '?'
  return `${String(base || '').replace(/\/+$/, '')}${endpoint || ''}${share ? sep + share : ''}`
}

function safePdfName(title, fallback = 'paper.pdf') {
  const stem = (cleanStr(title, 80)
    .replace(/[\\/:*?"<>|\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/\.+$/, '')) || ''
  const base = stem ? `${stem}.pdf` : fallback
  return base.replace(/\.+$/, '') + '.pdf'
}

export function normalizeSync(raw) {
  const s = raw && typeof raw === 'object' ? raw : {}
  const links = {}
  if (s.links && typeof s.links === 'object') {
    for (const [k, v] of Object.entries(s.links)) {
      if (!v || typeof v !== 'object') continue
      links[String(k)] = {
        cloudProjectId: cleanStr(v.cloudProjectId, 120),
        cloudProjectName: cleanStr(v.cloudProjectName, 120),
        inviteCode: cleanStr(v.inviteCode, 40),
        lastSeq: Math.max(0, Number(v.lastSeq || 0) || 0),
        uidMap: v.uidMap && typeof v.uidMap === 'object' ? { ...v.uidMap } : {},
        commentMap: v.commentMap && typeof v.commentMap === 'object' ? { ...v.commentMap } : {},
        myRole: cleanStr(v.myRole, 20) || 'member',
        canUpload: Boolean(v.canUpload),
        // beta.13: scope each link to the account / server that created it, so
        // switching accounts or services never resurrects stale cloud links.
        ownerUserId: cleanStr(v.ownerUserId, 120),
        serverUrl: cleanStr(v.serverUrl, 200),
        // beta.13: set when the cloud project is gone (404 project_not_found).
        invalid: cleanStr(v.invalid, 60),
      }
    }
  }
  let serverUrl = DEFAULT_SERVER
  try { serverUrl = normalizeServerUrl(s.serverUrl || DEFAULT_SERVER) } catch { /* keep default */ }
  return {
    serverUrl,
    token: cleanStr(s.token, 200),
    userId: cleanStr(s.userId, 120),
    userName: cleanStr(s.userName, 60),
    // Credentials are kept only in this machine's local settings.json so the
    // login form can be prefilled next time; never sent to any other server.
    remember: s.remember !== false,
    savedName: cleanStr(s.savedName, 60),
    savedPassword: cleanStr(s.savedPassword, 200),
    autoPull: s.autoPull !== false,
    links,
  }
}

// beta.13: only links belonging to the current signed-in account and server
// are active. Legacy links without ownerUserId/serverUrl stay compatible.
function scopedLinks(s) {
  if (!s || !s.token) return {}
  const uid = cleanStr(s.userId, 120)
  const server = cleanStr(s.serverUrl, 200)
  const out = {}
  for (const [k, v] of Object.entries(s.links || {})) {
    if (!v || typeof v !== 'object') continue
    if (v.ownerUserId && uid && v.ownerUserId !== uid) continue
    if (v.serverUrl && server && v.serverUrl !== server) continue
    out[k] = v
  }
  return out
}

// beta.13: comment counts are derived only from active, valid links and are
// also exposed per local project so the UI can scope them to the open view.
function commentCountsByUid(s, links = scopedLinks(s)) {
  const out = {}
  const byProject = {}
  for (const [localId, link] of Object.entries(links || {})) {
    if (link.invalid) continue
    const perProject = {}
    for (const [cloudPaperId, uid] of Object.entries(link.uidMap || {})) {
      const count = Number(link.commentMap && link.commentMap[cloudPaperId])
      if (uid && count > 0) {
        perProject[uid] = (perProject[uid] || 0) + count
        out[uid] = (out[uid] || 0) + count
      }
    }
    byProject[String(localId)] = perProject
  }
  return { byUid: out, byProject }
}

export function createSyncEngine({ getSettings, saveSettings, callWorker, log = () => {} }) {
  let busy = false
  let timer = null
  // Serialize local settings read-modify-write: poll, manual sync and single
  // project RPCs can no longer clobber each other's uidMap.
  let writeChain = Promise.resolve()

  function readSync() {
    return normalizeSync(getSettings().sync)
  }

  function writeSync(patch) {
    const task = writeChain.then(() => {
      const next = normalizeSync({ ...readSync(), ...(patch || {}) })
      saveSettings({ sync: next })
      return next
    })
    writeChain = task.catch(() => {})
    return task
  }

  function saveLink(localProjectId, patch) {
    return writeChain.then(() => {
      const s = readSync()
      const key = String(localProjectId)
      const old = s.links[key] || {
        cloudProjectId: '', cloudProjectName: '', inviteCode: '', lastSeq: 0,
        uidMap: {}, commentMap: {}, myRole: 'member', canUpload: false,
      }
      s.links[key] = {
        ...old,
        ...(patch || {}),
        ownerUserId: s.userId || old.ownerUserId || '',
        serverUrl: s.serverUrl || old.serverUrl || '',
      }
      const next = normalizeSync(s)
      saveSettings({ sync: next })
      return next
    })
  }

  // beta.13: remove a local collaboration link without touching local papers
  // or the cloud project. Used when deleting a local project or manually
  // unfollowing a collaboration.
  function unlinkProject(localProjectId) {
    const key = String(localProjectId || '')
    if (!key) throw new Error('缺少本地项目 ID')
    return writeChain.then(() => {
      const s = readSync()
      delete s.links[key]
      const next = normalizeSync(s)
      saveSettings({ sync: next })
      return status()
    })
  }

  // beta.13: drop links whose local project no longer exists (e.g. after a
  // local project was deleted outside the sync dialog).
  function pruneLinks(validLocalIds) {
    const valid = new Set((Array.isArray(validLocalIds) ? validLocalIds : []).map((x) => String(x)))
    return writeChain.then(() => {
      const s = readSync()
      let changed = false
      for (const key of Object.keys(s.links)) {
        if (!valid.has(key)) { delete s.links[key]; changed = true }
      }
      if (changed) {
        const next = normalizeSync(s)
        saveSettings({ sync: next })
      }
      return status()
    })
  }

  function status() {
    const s = readSync()
    const links = scopedLinks(s)
    const counts = commentCountsByUid(s, links)
    const projects = Object.entries(links).map(([localProjectId, link]) => ({
      localProjectId: Number(localProjectId) || localProjectId,
      cloudProjectId: link.cloudProjectId,
      cloudProjectName: link.cloudProjectName,
      inviteCode: link.inviteCode,
      importedCount: Object.keys(link.uidMap).length,
      myRole: link.canUpload ? (link.myRole || 'admin') : 'member',
      canUpload: link.canUpload,
      invalid: link.invalid || '',
      paperMap: { ...(link.uidMap || {}) },
    }))
    return {
      configured: Boolean(s.serverUrl),
      serverUrl: s.serverUrl,
      defaultServer: normalizeServerUrl(DEFAULT_SERVER),
      usingDefaultServer: s.serverUrl === normalizeServerUrl(DEFAULT_SERVER),
      loggedIn: Boolean(s.token),
      userId: s.userId,
      userName: s.userName,
      remember: s.remember,
      savedName: s.savedName,
      savedPassword: s.savedPassword,
      autoPull: s.autoPull,
      projects,
      commentCountsByUid: counts.byUid,
      commentCountsByLocalProject: counts.byProject,
      busy,
    }
  }

  async function requestOnce(method, endpoint, body, opts = {}) {
    const s = readSync()
    const base = opts.serverUrl || s.serverUrl
    const url = apiUrl(base, endpoint)
    const headers = { Accept: 'application/json' }
    if (body !== undefined) headers['Content-Type'] = 'application/json'
    const userToken = opts.token !== undefined ? opts.token : s.token
    if (userToken) {
      headers.Authorization = `Bearer ${userToken}`
      headers['X-BioLit-Token'] = userToken
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), opts.timeoutMs || 120000)
    try {
      const res = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: controller.signal,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        const err = new Error(data.error || `同步服务返回 ${res.status}`)
        err.status = res.status
        err.code = data.code || 'http_error'
        // Server session expired or was revoked: drop the stale token locally so
        // the UI immediately returns to the login form with a clear message.
        if (res.status === 401 && data.code === 'unauthorized' && opts.token !== '' && s.token) {
          await writeSync({ token: '', userId: '', userName: '' })
          err.message = '协作登录状态已失效，请重新登录'
        }
        throw err
      }
      return data
    } catch (err) {
      if (err.name === 'AbortError') {
        const e = new Error('连接同步服务超时（服务可能正在启动），请稍后重试')
        e.timeout = true
        throw e
      }
      if (err.cause && err.cause.code === 'ECONNREFUSED') {
        const e = new Error('无法连接同步服务，请确认服务已启动且地址正确')
        e.timeout = true
        throw e
      }
      throw err
    } finally {
      clearTimeout(timeout)
    }
  }

  async function request(method, endpoint, body, opts = {}) {
    // Hosted services may sleep when idle; a single bounded retry absorbs the
    // first cold-start timeout without making the user re-enter credentials.
    const retries = Math.max(0, Number(opts.retry) || 0)
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await requestOnce(method, endpoint, body, opts)
      } catch (err) {
        if (attempt < retries && err && err.timeout) {
          log('sync request retrying:', endpoint, (err && err.message) || err)
          await new Promise((r) => setTimeout(r, 1200))
          continue
        }
        throw err
      }
    }
  }

  // beta.13: when the cloud project behind a link is gone (404
  // project_not_found), flag that link locally so stale comment counts and
  // background polling stop immediately instead of looping on errors.
  async function scopedRequest(method, endpoint, body, localProjectId, opts = {}) {
    try {
      return await request(method, endpoint, body, opts)
    } catch (err) {
      if (err && err.code === 'project_not_found') {
        await saveLink(localProjectId, { invalid: 'project_not_found' }).catch(() => {})
        const e = new Error('该云端协作项目已不存在，请解除关联后重新发起或加入协作')
        e.code = 'project_not_found'
        throw e
      }
      throw err
    }
  }

  async function login(args = {}) {
    const serverUrl = normalizeServerUrl(args.serverUrl || readSync().serverUrl)
    if (!serverUrl) throw new Error('请填写同步服务地址（由项目创建者提供）')
    const name = cleanStr(args.name, 60)
    const password = String(args.password || '')
    if (!name || !password) throw new Error('请填写昵称和密码')
    const register = Boolean(args.register)
    const remember = args.remember !== false
    const data = await request('POST', register ? '/api/register' : '/api/login', { name, password }, {
      serverUrl,
      token: '',
      timeoutMs: 60000,
      retry: 1,
    })
    if (!data.token || !data.user) throw new Error('同步服务未返回登录结果')
    await writeSync({
      serverUrl,
      token: data.token,
      userId: data.user.id,
      userName: data.user.name,
      remember,
      savedName: remember ? name : '',
      savedPassword: remember ? password : '',
    })
    ensureTimer()
    return status()
  }

  async function logout() {
    // Revoke the server-side session so a stolen/cached token stops working.
    try {
      await request('POST', '/api/logout', {}, { timeoutMs: 15000, retry: 0 })
    } catch (err) {
      log('sync logout revoke skipped:', (err && err.message) || err)
    }
    // Keep saved credentials so signing in again does not require retyping.
    await writeSync({ token: '', userId: '', userName: '' })
    ensureTimer()
    return status()
  }

  async function health(serverUrl) {
    const s = readSync()
    return request('GET', '/api/health', undefined, {
      serverUrl: normalizeServerUrl(serverUrl || s.serverUrl),
      token: '',
      timeoutMs: 45000,
      retry: 1,
    })
  }

  // One-click setup for non-technical users: save the official public service
  // address locally and verify it before handing control back to the UI.
  async function usePublicServer() {
    const serverUrl = normalizeServerUrl(DEFAULT_SERVER)
    if (!serverUrl) throw new Error('BioLit 尚未配置官方同步服务地址')
    const info = await request('GET', '/api/health', undefined, {
      serverUrl,
      token: '',
      timeoutMs: 45000,
      retry: 1,
    })
    await writeSync({ serverUrl })
    return { ...status(), health: info }
  }

  function getLink(localProjectId) {
    const s = readSync()
    const link = scopedLinks(s)[String(localProjectId)]
    if (!link) {
      const raw = s.links[String(localProjectId)]
      if (raw && raw.ownerUserId && raw.ownerUserId !== s.userId) {
        throw new Error('该协作关联属于其他账号，请重新发起或加入协作')
      }
      throw new Error('该本地项目尚未关联云端协作项目')
    }
    if (link.invalid) {
      throw new Error('该云端协作项目已不存在，请在「我的协作」中解除关联后重新发起或加入')
    }
    return { s, link }
  }

  // Only shareable bibliographic metadata + PDF binary are ever sent.
  // Personal notes, annotations, pinned translations and reading state are
  // deliberately absent from this payload.
  async function pushPaper(localProjectId, uid) {
    const { link } = getLink(localProjectId)
    const { paper } = await callWorker('get_paper', { uid }, 30000)
    if (!paper) throw new Error(`找不到本地论文 ${uid}`)
    if (!paper.pdf_exists || !paper.pdf_abs) {
      return { paper: null, duplicate: false, imported: false, skipped: 'no_pdf' }
    }
    const raw = readFileSync(paper.pdf_abs)
    if (raw.length > MAX_PDF_BYTES) throw new Error('PDF 超过 40 MB，暂不能同步')
    const tags = (paper.tags || []).map((t) => String(t).replace(/^[^:]+:/, '')).filter(Boolean)
    const body = {
      title: paper.title || '',
      authors: paper.authors || '',
      year: paper.year || null,
      venue: paper.venue || '',
      doi: paper.doi || '',
      abstract: paper.abstract || '',
      tags,
      localUid: uid,
      pdfBase64: raw.toString('base64'),
      pdfName: String(paper.pdf_abs).split(/[\\/]/).pop() || safePdfName(paper.title),
    }
    const res = await scopedRequest('POST', `/api/projects/${encodeURIComponent(link.cloudProjectId)}/papers`, body, localProjectId, {
      timeoutMs: 180000,
    })
    if (res.paper && res.paper.id) {
      await saveLink(localProjectId, {
        uidMap: { ...(readSync().links[String(localProjectId)] || {}).uidMap, [res.paper.id]: uid },
      })
    }
    return { paper: res.paper, duplicate: Boolean(res.duplicate), imported: false }
  }

  async function importCloudPaper(localProjectId, cloudPaper, token) {
    const { s, link } = getLink(localProjectId)
    if (!cloudPaper.hasPdf || !cloudPaper.fileId) {
      return { uid: null, skipped: 'no_pdf' }
    }
    const fileToken = token || s.token
    const fileRes = await fetch(apiUrl(s.serverUrl, `/api/files/${encodeURIComponent(cloudPaper.fileId)}`), {
      headers: { Authorization: `Bearer ${fileToken}`, 'X-BioLit-Token': fileToken },
      signal: AbortSignal.timeout(180000),
    })
    if (!fileRes.ok) throw new Error(`下载协作 PDF 失败 (${fileRes.status})`)
    const raw = Buffer.from(await fileRes.arrayBuffer())
    if (!raw.subarray(0, 5).equals(Buffer.from('%PDF-'))) {
      throw new Error('协作 PDF 文件内容无效')
    }
    const name = safePdfName(cloudPaper.title || cloudPaper.fileName, 'collab-paper.pdf')
    const up = await callWorker('upload_pdfs', {
      files: [{ name, data_base64: raw.toString('base64') }],
    }, 300000)
    const written = (up.written || [])[0]
    const events = ((up.scan && up.scan.events) || [])
      .filter((e) => e && e.paper_uid && (e.action === 'added' || e.action === 'refreshed' || e.action === 'skipped'))
    // Prefer the exact imported file name to avoid mapping to an unrelated paper
    // when upload_pdfs emits multiple events. Never blindly use events[0].
    const hit = events.find((e) => written && String(e.file || '').endsWith('/' + written)) ||
      events.find((e) => written && String(e.file || '') === written) ||
      events.find((e) => written && String(e.file || '').includes(String(written))) ||
      events.find((e) => String(e.file || '').includes(name)) ||
      (events.length === 1 ? events[0] : null)
    if (!hit || !hit.paper_uid) throw new Error('导入 PDF 后未能取得本地论文编号')
    const uid = hit.paper_uid
    await callWorker('add_project_papers', { id: Number(localProjectId) || localProjectId, uids: [uid] }, 60000)
    // Only shareable metadata is written to the imported local paper.
    const patch = {}
    for (const k of ['title', 'authors', 'year', 'venue', 'doi', 'abstract']) {
      if (cloudPaper[k]) patch[k] = cloudPaper[k]
    }
    if (cloudPaper.tags && cloudPaper.tags.length) patch.add_tags = cloudPaper.tags
    if (Object.keys(patch).length > 1 || (patch.add_tags && patch.title)) {
      try {
        await callWorker('update', { uid, ...patch }, 120000)
      } catch (err) {
        log('sync metadata update skipped:', (err && err.message) || err)
      }
    }
    await saveLink(localProjectId, {
      uidMap: { ...(readSync().links[String(localProjectId)] || link).uidMap, [cloudPaper.id]: uid },
    })
    return { uid, skipped: null }
  }

  async function pullProject(localProjectId, opts = {}) {
    const { s: before, link } = getLink(localProjectId)
    const pid = link.cloudProjectId
    const data = await scopedRequest('GET',
      `/api/projects/${encodeURIComponent(pid)}/papers?since=${link.lastSeq || 0}&includeDeleted=1`,
      undefined, localProjectId, { token: opts.token })
    const s = readSync()
    const cur = (s.links[String(localProjectId)] || link)
    const uidMap = { ...(cur.uidMap || {}) }
    const commentMap = { ...(cur.commentMap || {}) }
    let imported = 0
    let skippedNoPdf = 0
    const errors = []
    const project = data.project || null
    const canUpload = Boolean(project && project.canUpload)
    const myRole = (project && project.myRole) || cur.myRole || 'member'

    // Prune deleted cloud papers from the local mapping.
    for (const paper of data.papers || []) {
      if (paper.deleted && uidMap[paper.id]) delete uidMap[paper.id]
    }

    const toImport = (data.papers || []).filter((p) => !p.deleted && !uidMap[p.id] && p.hasPdf)
    for (const paper of toImport.slice(0, MAX_IMPORT_PER_CYCLE)) {
      try {
        const out = await importCloudPaper(localProjectId, paper, opts.token)
        if (out.uid) { uidMap[paper.id] = out.uid; imported += 1 }
        else if (out.skipped === 'no_pdf') skippedNoPdf += 1
      } catch (err) {
        errors.push(`${paper.title || paper.id}: ${(err && err.message) || err}`)
      }
    }
    for (const paper of data.papers || []) {
      if (paper.deleted) delete commentMap[paper.id]
      else commentMap[paper.id] = Number(paper.commentCount || 0)
    }
    await saveLink(localProjectId, {
      uidMap,
      commentMap,
      cloudProjectName: (project && project.name) || cur.cloudProjectName,
      inviteCode: (project && project.inviteCode) || cur.inviteCode,
      lastSeq: data.projectSeq || data.seq || before.lastSeq,
      myRole,
      canUpload,
    })
    return {
      imported,
      skippedNoPdf,
      errors,
      pendingImport: Math.max(0, toImport.length - MAX_IMPORT_PER_CYCLE),
      total: (data.papers || []).filter((p) => !p.deleted).length,
      project,
      myRole,
      canUpload,
    }
  }

  // Bidirectional push: detect local papers that have not been uploaded to the
  // cloud yet and push them. Read-only members never attempt to push.
  async function pushProject(localProjectId, opts = {}) {
    const { link } = getLink(localProjectId)
    if (!link.canUpload) return { pushed: 0, pushErrors: [], pendingPush: 0, skipped: 'read_only' }
    const local = await callWorker('list_projects', {}, 30000)
    const pr = (local.projects || []).find((x) => String(x.id) === String(localProjectId))
    const uids = (pr && pr.uids) || []
    const mappedUids = new Set(Object.values(readSync().links[String(localProjectId)]?.uidMap || {}))
    const candidates = []
    for (const uid of uids) {
      if (!mappedUids.has(uid)) candidates.push(uid)
    }
    const errors = []
    let pushed = 0
    for (const uid of candidates.slice(0, opts.limit || MAX_PUSH_PER_CYCLE)) {
      try {
        const out = await pushPaper(localProjectId, uid)
        if (out.skipped === 'no_pdf') continue
        pushed += 1
      } catch (err) {
        errors.push(`${uid}: ${(err && err.message) || err}`)
      }
    }
    return {
      pushed,
      pushErrors: errors,
      pendingPush: Math.max(0, candidates.length - (opts.limit || MAX_PUSH_PER_CYCLE)),
    }
  }

  async function createProject(args = {}) {
    const s = readSync()
    if (!s.token) throw new Error('请先登录协作账号')
    const name = cleanStr(args.name, 60)
    if (!name) throw new Error('请填写协作项目名称')
    let localId = args.localProjectId
    if (localId != null && localId !== '') {
      const exists = await callWorker('list_projects', {}, 30000)
      if (!(exists.projects || []).some((p) => String(p.id) === String(localId))) {
        throw new Error('找不到对应的本地项目')
      }
    } else {
      const local = await callWorker('create_project', { name }, 60000)
      localId = local.project.id
    }
    const data = await request('POST', '/api/projects', {
      name,
      description: cleanStr(args.description, 500),
    })
    const p = data.project
    await saveLink(String(localId), {
      cloudProjectId: p.id,
      cloudProjectName: p.name,
      inviteCode: p.inviteCode || '',
      lastSeq: 0,
      uidMap: {},
      commentMap: {},
      myRole: 'owner',
      canUpload: true,
    })
    let pushed = 0
    const pushErrors = []
    if (args.pushExisting !== false) {
      const pushedOut = await pushProject(localId)
      pushed = pushedOut.pushed
      pushErrors.push(...pushedOut.pushErrors)
    }
    ensureTimer()
    return { localProjectId: Number(localId) || localId, project: p, pushed, pushErrors }
  }

  async function joinProject(args = {}) {
    const s = readSync()
    if (!s.token) throw new Error('请先登录协作账号')
    const code = cleanStr(args.inviteCode || args.code, 40).toUpperCase().replace(/[\s-]/g, '')
    if (!code) throw new Error('请填写邀请码')
    const data = await request('POST', '/api/projects/join', { inviteCode: code })
    const cloud = data.project
    let localId = args.localProjectId
    if (localId != null && localId !== '') {
      const exists = await callWorker('list_projects', {}, 30000)
      const found = (exists.projects || []).find((p) => String(p.id) === String(localId))
      if (!found) throw new Error('找不到对应的本地项目')
    } else {
      const local = await callWorker('list_projects', {}, 30000)
      const names = new Set((local.projects || []).map((p) => p.name))
      let localName = args.localProjectName || cloud.name
      let i = 2
      while (names.has(localName)) localName = `${cloud.name} (${i++})`
      const created = await callWorker('create_project', {
        name: localName,
        description: cloud.description || '',
      }, 60000)
      localId = created.project.id
    }
    await saveLink(String(localId), {
      cloudProjectId: cloud.id,
      cloudProjectName: cloud.name,
      inviteCode: cloud.inviteCode || '',
      lastSeq: 0,
      uidMap: {},
      commentMap: {},
      myRole: cloud.myRole || 'member',
      canUpload: Boolean(cloud.canUpload),
    })
    const pulled = await pullProject(localId)
    ensureTimer()
    return { localProjectId: Number(localId) || localId, project: cloud, ...pulled }
  }

  async function inviteInfo(args = {}) {
    const { link } = getLink(args.localProjectId)
    const s = readSync()
    const data = await scopedRequest('GET', `/api/projects/${encodeURIComponent(link.cloudProjectId)}`, undefined, args.localProjectId)
    const p = data.project
    if (p.inviteCode || p.myRole || p.canUpload !== undefined) {
      await saveLink(args.localProjectId, {
        inviteCode: p.inviteCode || link.inviteCode,
        myRole: p.myRole || link.myRole,
        canUpload: Boolean(p.canUpload),
      })
    }
    return {
      serverUrl: s.serverUrl,
      inviteCode: p.inviteCode || '',
      inviteUrl: p.inviteCode ? apiUrl(s.serverUrl, `/?code=${encodeURIComponent(p.inviteCode)}`) : '',
      members: p.members || [],
      myRole: p.myRole,
      canUpload: Boolean(p.canUpload),
      ownerId: p.ownerId,
      paperCount: p.paperCount,
    }
  }

  async function cloudPapers(args = {}) {
    const { link } = getLink(args.localProjectId)
    const data = await scopedRequest('GET', `/api/projects/${encodeURIComponent(link.cloudProjectId)}/papers?since=0`, undefined, args.localProjectId)
    const s = readSync()
    const mapped = (s.links[String(args.localProjectId)] || link).uidMap || {}
    return {
      papers: (data.papers || []).map((p) => ({ ...p, localUid: mapped[p.id] || null })),
      project: data.project,
    }
  }

  async function syncAll() {
    if (busy) return { skipped: true }
    busy = true
    const s = readSync()
    if (!s.token) { busy = false; return { skipped: true, reason: 'not_logged_in' } }
    const results = []
    for (const [localId, link] of Object.entries(scopedLinks(s))) {
      if (link.invalid) {
        results.push({ localProjectId: Number(localId) || localId, skipped: 'invalid', error: '该云端协作项目已不存在，请解除关联' })
        continue
      }
      try {
        const pull = await pullProject(localId)
        let push = { pushed: 0, pushErrors: [], pendingPush: 0, skipped: 'read_only' }
        if (pull.canUpload) {
          push = await pushProject(localId).catch((err) => ({
            pushed: 0, pushErrors: [(err && err.message) || String(err)], pendingPush: 0,
          }))
        }
        results.push({
          localProjectId: Number(localId) || localId,
          ...pull,
          ...push,
          errors: [...(pull.errors || []), ...(push.pushErrors || [])],
        })
      } catch (err) {
        results.push({ localProjectId: Number(localId) || localId, error: (err && err.message) || String(err) })
      }
    }
    busy = false
    return { results }
  }

  async function setMemberRole(args = {}) {
    const { link } = getLink(args.localProjectId)
    const data = await scopedRequest('POST',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/members/role`,
      { userId: args.userId, role: args.role }, args.localProjectId)
    return { project: data.project }
  }

  async function removeMember(args = {}) {
    const { link } = getLink(args.localProjectId)
    const data = await scopedRequest('POST',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/members/remove`,
      { userId: args.userId }, args.localProjectId)
    return { project: data.project }
  }

  async function regenerateInvite(args = {}) {
    const { link } = getLink(args.localProjectId)
    const data = await scopedRequest('POST',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/invite/regenerate`, {}, args.localProjectId)
    if (data.project && data.project.inviteCode) {
      await saveLink(args.localProjectId, { inviteCode: data.project.inviteCode })
    }
    return { project: data.project }
  }

  function resolveCloudPaperId(localProjectId, args = {}) {
    if (args.cloudPaperId) return cleanStr(args.cloudPaperId, 120)
    const { link } = getLink(localProjectId)
    const uid = cleanStr(args.uid || args.localUid, 120)
    const hit = Object.entries(link.uidMap || {}).find(([, v]) => String(v) === uid)
    if (!hit) throw new Error('该论文尚未同步到云端，暂不能查看或发表协作评论')
    return hit[0]
  }

  async function comments(args = {}) {
    const { link } = getLink(args.localProjectId)
    const paperId = resolveCloudPaperId(args.localProjectId, args)
    const data = await scopedRequest('GET',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/papers/${encodeURIComponent(paperId)}/comments`,
      undefined, args.localProjectId)
    return { comments: data.comments || [], cloudPaperId: paperId, project: data.project }
  }

  async function addComment(args = {}) {
    const { link } = getLink(args.localProjectId)
    const paperId = resolveCloudPaperId(args.localProjectId, args)
    const data = await scopedRequest('POST',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/papers/${encodeURIComponent(paperId)}/comments`,
      { text: args.text, parentId: args.parentId || null }, args.localProjectId)
    return { comment: data.comment }
  }

  async function deleteComment(args = {}) {
    const { link } = getLink(args.localProjectId)
    const paperId = resolveCloudPaperId(args.localProjectId, args)
    await scopedRequest('DELETE',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/papers/${encodeURIComponent(paperId)}/comments/${encodeURIComponent(args.commentId)}`,
      undefined, args.localProjectId)
    return { ok: true }
  }

  async function toggleCommentLike(args = {}) {
    const { link } = getLink(args.localProjectId)
    const paperId = resolveCloudPaperId(args.localProjectId, args)
    const data = await scopedRequest('POST',
      `/api/projects/${encodeURIComponent(link.cloudProjectId)}/papers/${encodeURIComponent(paperId)}/comments/${encodeURIComponent(args.commentId)}/like`,
      undefined, args.localProjectId)
    return { comment: data.comment, liked: Boolean(data.liked) }
  }

  function setAutoPull(enabled) {
    return writeSync({ autoPull: Boolean(enabled) }).then((next) => {
      ensureTimer()
      return status()
    })
  }

  function ensureTimer() {
    if (timer) { clearInterval(timer); timer = null }
    const s = readSync()
    if (!s.autoPull || !s.token || !Object.values(scopedLinks(s)).some((l) => !l.invalid)) return
    timer = setInterval(() => {
      syncAll().catch((err) => log('sync poll failed:', (err && err.message) || err))
    }, POLL_MS)
    if (typeof timer.unref === 'function') timer.unref()
  }

  function dispose() {
    if (timer) clearInterval(timer)
    timer = null
  }

  return {
    status,
    login,
    logout,
    health,
    usePublicServer,
    createProject,
    joinProject,
    inviteInfo,
    cloudPapers,
    pushPaper,
    pushProject,
    pullProject,
    syncAll,
    setMemberRole,
    removeMember,
    regenerateInvite,
    comments,
    addComment,
    deleteComment,
    toggleCommentLike,
    unlinkProject,
    pruneLinks,
    setAutoPull,
    ensureTimer,
    dispose,
  }
}
