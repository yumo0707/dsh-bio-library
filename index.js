/** Host half of the BioLit library DSH plugin.
 *
 * Serves JSON RPC routes under /_dsh/dsh-bio-library/<method> through the
 * host's authenticated webServer, delegating library reads and writes to
 * worker.py (same SQLite DB, taxonomy.yaml and biolit CLI as MCP/CLI).
 * Also serves PDFs inline and calls the host's configured LLM for AI
 * classification suggestions.
 */
import { spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import http from 'node:http'
import https from 'node:https'
import { copyFileSync, createWriteStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { fileURLToPath } from 'node:url'
import {
  base64ToVec, cosine, createEmbeddingService, setRuntimeDir, sha256Text, vecToBase64,
} from './embedding.js'
import { BUILTIN_GLOSSARY } from './glossary-builtin.js'
import { DEFAULT_THEME, normalizeTheme, themeCssReader } from './themes.js'
import { atomicWriteJson, createReadingStore } from './reading-store.js'
import { createSyncEngine, normalizeSync } from './sync.js'

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url))
const DEFAULT_PROJECT_DIR = PACKAGE_DIR
const BUNDLE_VERSION = JSON.parse(readFileSync(join(PACKAGE_DIR, 'package.json'), 'utf8')).version
const WORKER = join(PACKAGE_DIR, 'worker.py')
const DATA_DIR_CONFIG = join(PACKAGE_DIR, 'data-dir.json')
const LEGACY_SETTINGS_CONFIG = join(PACKAGE_DIR, 'settings.json')
const READER_HTML = join(PACKAGE_DIR, 'reader.html')
const ROUTE_PREFIX = '/_dsh/dsh-bio-library'
const MAX_BODY = 256 * 1024 * 1024
const DEFAULT_RUNTIME_URL = 'https://github.com/yumo0707/dsh-bio-library/releases/download/v1.1.0/biolit-runtime-win-x64-1.1.0.tgz'
const DEFAULT_RUNTIME_SHA256 = 'c0e2bffda49ea8464a54295f5e8d9a15756d09f6e5955e297f9ef7716a55edaf'
const DEFAULT_RUNTIME_BYTES = 50480668
const VALID_READ_STATUS = new Set(['unread', 'skimming', 'close_reading', 'noted', 'reproduced'])
const STRUCTURED_FIELDS = [
  ['question', '研究问题'],
  ['method', '方法设计'],
  ['data', '关键数据与图表'],
  ['conclusion', '主要结论'],
  ['limitations', '局限与疑问'],
  ['use', '对我的用处'],
]

function loadSavedDataDir() {
  try {
    const saved = JSON.parse(readFileSync(DATA_DIR_CONFIG, 'utf8'))
    return saved && typeof saved.dataDir === 'string' ? saved.dataDir : ''
  } catch { return '' }
}

function cleanLibraryTitle(raw) {
  return String(raw || '')
    .replace(/[\x00-\x1f\x7f]/g, '')
    .trim()
    .slice(0, 40)
}

const DEFAULT_LOCAL_MODEL = 'Xenova/multilingual-e5-small'

function normalizeModelPick(raw) {
  const o = raw && typeof raw === 'object' ? raw : {}
  return {
    provider: String(o.provider || '').trim(),
    model: String(o.model || '').trim(),
  }
}

function defaultSettings() {
  return {
    libraryTitle: '',
    theme: DEFAULT_THEME,
    models: {
      fast: { provider: '', model: '' },
      reading: { provider: '', model: '' },
    },
    embedding: {
      // Pinned to the bundled local ONNX model so every classification uses the
      // exact same candidate prefilter (no cross-mode classification drift).
      mode: 'local',
      baseUrl: '',
      apiKey: '',
      model: '',
      localModel: DEFAULT_LOCAL_MODEL,
      mirrorUrl: 'https://hf-mirror.com/',
    },
    sync: {
      serverUrl: '',
      token: '',
      userId: '',
      userName: '',
      autoPull: true,
      links: {},
    },
    runtimeSource: {
      url: '',
      mirrors: [],
    },
  }
}

function normalizeHttpUrl(value) {
  const s = String(value || '').trim()
  if (!s) return ''
  try {
    const u = new URL(s)
    return u.protocol === 'http:' || u.protocol === 'https:' ? s : ''
  } catch { return '' }
}

function normalizeRuntimeSource(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}
  const mirrors = Array.isArray(r.mirrors) ? r.mirrors : []
  const seen = new Set()
  const list = []
  for (const item of mirrors) {
    const u = normalizeHttpUrl(item)
    if (u && !seen.has(u)) { seen.add(u); list.push(u) }
    if (list.length >= 8) break
  }
  return { url: normalizeHttpUrl(r.url), mirrors: list }
}

function normalizeSettings(raw) {
  const d = defaultSettings()
  const r = raw && typeof raw === 'object' ? raw : {}
  const rm = r.models && typeof r.models === 'object' ? r.models : {}
  // Legacy migration: the old single `classifyModel` becomes the fast tier.
  const legacy = r.classifyModel && typeof r.classifyModel === 'object' ? r.classifyModel : {}
  const fastRaw = rm.fast && typeof rm.fast === 'object' ? rm.fast : (r.fastModel || legacy)
  const readingRaw = rm.reading && typeof rm.reading === 'object' ? rm.reading : (r.readingModel || {})
  const em = r.embedding && typeof r.embedding === 'object' ? r.embedding : {}
  // Fixed to local ONNX: ignore any previously saved mode so classification
  // candidates stay consistent across upgrades and machines.
  const mode = 'local'
  return {
    libraryTitle: cleanLibraryTitle(r.libraryTitle),
    theme: normalizeTheme(r.theme),
    models: {
      fast: normalizeModelPick(fastRaw),
      reading: normalizeModelPick(readingRaw),
    },
    embedding: {
      mode,
      baseUrl: String(em.baseUrl || '').trim().replace(/\/+$/, ''),
      apiKey: String(em.apiKey || ''),
      model: String(em.model || '').trim(),
      localModel: String(em.localModel || d.embedding.localModel).trim() || d.embedding.localModel,
      mirrorUrl: String(em.mirrorUrl || d.embedding.mirrorUrl).trim() || d.embedding.mirrorUrl,
    },
    sync: normalizeSync(r.sync || d.sync),
    runtimeSource: normalizeRuntimeSource(r.runtimeSource),
  }
}

/** Persistent Python worker client: JSON-lines over stdin/stdout.
 * Requests are processed one at a time; interactive requests jump ahead of
 * background ones (lazy full-text extraction). A crashed or timed-out worker
 * is killed and lazily respawned on the next request.
 */
function createWorkerClient({ pythonPath, workerScript, cwd, getEnv, log }) {
  let child = null
  let seq = 0
  let buffer = ''
  let active = null
  let queue = []
  let stderrTail = ''
  let disposed = false

  function failActive(message) {
    if (!active) return
    const a = active
    active = null
    clearTimeout(a.timer)
    a.reject(new Error(message))
  }

  function killChild() {
    const c = child
    child = null
    buffer = ''
    if (c) {
      try { c.kill() } catch { /* ignore */ }
    }
  }

  function spawnChild() {
    const env = {
      ...process.env,
      ...getEnv(),
      PYTHONUTF8: '1',
      PYTHONIOENCODING: 'utf-8',
    }
    const c = spawn(pythonPath(), ['-X', 'utf8', workerScript, 'serve'], {
      cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
    })
    child = c
    c.stdout.setEncoding('utf8')
    c.stderr.setEncoding('utf8')
    c.stdout.on('data', (d) => {
      if (c !== child) return
      buffer += d
      let idx
      while ((idx = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, idx).trim()
        buffer = buffer.slice(idx + 1)
        if (!line) continue
        let msg
        try { msg = JSON.parse(line) } catch {
          log('worker non-JSON stdout ignored:', line.slice(0, 200))
          continue
        }
        if (!active || msg.id !== active.id) continue
        const a = active
        active = null
        clearTimeout(a.timer)
        if (msg.ok === false) a.reject(new Error(msg.error || '论文库操作失败'))
        else a.resolve(msg.data)
        schedule()
      }
    })
    c.stderr.on('data', (d) => { stderrTail = (stderrTail + d).slice(-4000) })
    c.on('error', (err) => {
      if (c !== child) return
      child = null
      failActive('论文库工作进程启动失败：' + ((err && err.message) || err))
      schedule()
    })
    c.on('exit', (code) => {
      if (c !== child) return
      child = null
      buffer = ''
      failActive(`论文库工作进程异常退出 (${code})${stderrTail.trim() ? '：' + stderrTail.trim().slice(-300) : ''}`)
      schedule()
    })
  }

  function schedule() {
    if (disposed || active) return
    if (!queue.length) return
    let idx = queue.findIndex((q) => !q.background)
    if (idx < 0) idx = 0
    const item = queue.splice(idx, 1)[0]
    if (!child) {
      try {
        spawnChild()
      } catch (err) {
        item.reject(new Error('论文库工作进程启动失败：' + ((err && err.message) || err)))
        schedule()
        return
      }
    }
    const id = ++seq
    item.id = id
    item.timer = setTimeout(() => {
      if (active !== item) return
      active = null
      clearTimeout(item.timer)
      killChild()
      item.reject(new Error('论文库操作超时'))
      schedule()
    }, item.timeoutMs || 600000)
    active = item
    try {
      const env = item.env || getEnv()
      child.stdin.write(JSON.stringify({ id, method: item.method, args: item.args || {}, env }) + '\n')
    } catch (err) {
      active = null
      clearTimeout(item.timer)
      killChild()
      item.reject(new Error('无法写入论文库工作进程：' + ((err && err.message) || err)))
      schedule()
    }
  }

  function request(method, args, opts = {}) {
    return new Promise((resolve, reject) => {
      queue.push({
        method, args: args || {}, resolve, reject,
        timeoutMs: opts.timeoutMs, background: !!opts.background, env: opts.env || null,
      })
      schedule()
    })
  }

  function dispose() {
    disposed = true
    const pending = queue.splice(0)
    for (const item of pending) item.reject(new Error('论文库工作进程已关闭'))
    killChild()
    failActive('论文库工作进程已关闭')
  }

  return { request, dispose }
}

const CLASSIFY_RULES = [
  '你是科研论文库 BioLit 的归类助手。请依据论文标题、作者、摘要/首页正文，从给定的分类列表中选择唯一最合适的主分区，并补全可识别的元数据。',
  '规则：',
  '1. primary 必须严格等于本次给定的分类列表中的某一个 code，不可自造、不可选非叶子节点；若本次只给出了候选分类，则只能从候选中选择，且当候选都不适合时 primary 必须填 "NONE"。',
  '2. 优先按研究主题/对象归类；仅在主题难以区分时再考虑方法或疾病。',
  '3. tags 给出 1-4 个交叉标签，前缀只能是 topic / method / model / disease / technique / keyword / project / custom 之一（例如 "topic:高原适应"、"method:全基因组测序"、"keyword:Homo sapiens"）；绝对不要使用 organism、species、cell 等其它英文前缀，可为空数组。',
  '4. 元数据只填从文中可确定的内容；无法确定的字段留空字符串或 null，不要编造。年份填四位数字字符串。',
  '5. reason 用一两句中文说明选择理由。',
  '6. 只输出一个 JSON 对象，不要输出 markdown 或解释文字。格式：',
  '{"primary":"XX.XX.XX","tags":["topic:xxx"],"reason":"...","title":"...","authors":"...","year":"2024","venue":"...","doi":"..."}',
]

function buildTaxonomyBlock(leaves) {
  return (leaves || []).map((l) => `${l.code} ${l.path_label}${l.description ? ' — ' + l.description : ''}`).join('\n')
}

/** Rules-only system prompt used in candidate mode (Top-K prefilter):
 * the taxonomy is deliberately NOT sent, only the candidates in the user turn. */
function buildClassifyRulesPrompt() {
  return CLASSIFY_RULES.join('\n')
}

/** Full-taxonomy system prompt (mode 1 / full-tree retry). Identical for every
 * paper so providers with automatic prefix caching can reuse the static prefix. */
function buildClassifySystemPrompt(leaves) {
  return CLASSIFY_RULES.join('\n')
    + '\n\n【完整的叶子分类树（code 路径）】\n'
    + buildTaxonomyBlock(leaves)
}

const USAGE_FIELDS = ['inputTokens', 'outputTokens', 'totalTokens', 'cacheReadTokens', 'cacheWriteTokens', 'reasoningTokens']
function addUsage(acc, usage) {
  if (!usage || typeof usage !== 'object') return acc
  for (const key of USAGE_FIELDS) {
    const v = Number(usage[key])
    if (Number.isFinite(v)) acc[key] = (acc[key] || 0) + v
  }
  return acc
}

function buildClassifyUserPrompt(paper, abstract, firstPage, candidates) {
  const lines = [
    '【论文现有信息】',
    `uid: ${paper.uid || ''}`,
    `title: ${paper.title || ''}`,
    `authors: ${paper.authors || ''}`,
    `year: ${paper.year || ''}`,
    `venue: ${paper.venue || ''}`,
    `doi: ${paper.doi || ''}`,
    `abstract: ${String(abstract || '').slice(0, 2500)}`,
    `first_page: ${String(firstPage || '').slice(0, 1500)}`,
  ]
  if (Array.isArray(candidates) && candidates.length) {
    lines.push(
      '',
      '【候选分类（已按语义相似度预筛）】',
      ...candidates.map((l) => `${l.code} ${l.path_label}${l.description ? ' — ' + l.description : ''}`),
      '',
      '请只从上面的候选分类里选择 primary。如果这些候选都不适合，primary 必须填 "NONE"，不要硬凑。',
    )
  }
  return lines.join('\n')
}

function structuredToMarkdown(structured, excerpts, extras) {
  const lines = []
  for (const [key, label] of STRUCTURED_FIELDS) {
    const val = String((structured && structured[key]) || '').trim()
    if (val) lines.push('## ' + label, '', val, '')
  }
  const list = (Array.isArray(excerpts) ? excerpts : []).filter((e) => e && (e.quote || e.comment))
  if (list.length) {
    lines.push('## 摘录与页码', '')
    for (const e of list) {
      lines.push('- [p.' + (e.page || '?') + '] ' + String(e.quote || '').trim()
        + (e.comment ? ' —— ' + String(e.comment).trim() : ''))
    }
    lines.push('')
  }
  const custom = (extras && Array.isArray(extras.custom_notes) ? extras.custom_notes : [])
    .filter((n) => n && (n.source || n.text))
  if (custom.length) {
    lines.push('## 我的笔记', '')
    for (const n of custom) {
      if (n.kind === 'translation') {
        lines.push('### ' + String(n.title || ('翻译 · 第 ' + (n.page || '?') + ' 页')))
        if (n.source) lines.push('【原文】', String(n.source).trim(), '')
        if (n.text) lines.push('【译文】', String(n.text).trim(), '')
      } else {
        lines.push('### ' + String(n.title || '笔记'))
        lines.push(String(n.text || '').trim(), '')
      }
    }
  }
  const pinned = (extras && Array.isArray(extras.pinned_translations) ? extras.pinned_translations : [])
    .filter((p) => p && p.translation)
  if (pinned.length) {
    lines.push('## 固定译文', '')
    for (const p of pinned) {
      lines.push('- [p.' + (p.page || '?') + '] ' + String(p.source || '').trim()
        + ' → ' + String(p.translation).trim())
    }
    lines.push('')
  }
  return lines.join('\n').trim()
}

function normalizeCustomNotes(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 100).map((n) => {
    const o = n && typeof n === 'object' ? n : {}
    const kind = o.kind === 'translation' ? 'translation' : 'note'
    return {
      id: String(o.id || Date.now() + '-' + Math.random().toString(36).slice(2, 8)).slice(0, 80),
      kind,
      title: String(o.title || '').slice(0, 120),
      page: Math.max(1, parseInt(o.page, 10) || 1),
      source: String(o.source || '').slice(0, 12000),
      text: String(o.text || '').slice(0, 20000),
      created_at: String(o.created_at || new Date().toISOString()),
    }
  }).filter((n) => n.kind === 'translation' ? (n.source || n.text) : (n.title || n.text))
}

function normalizePinnedTranslations(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, 100).map((p) => {
    const o = p && typeof p === 'object' ? p : {}
    return {
      id: String(o.id || Date.now() + '-' + Math.random().toString(36).slice(2, 8)).slice(0, 80),
      page: Math.max(1, parseInt(o.page, 10) || 1),
      source: String(o.source || '').slice(0, 12000),
      translation: String(o.translation || '').slice(0, 20000),
      created_at: String(o.created_at || new Date().toISOString()),
    }
  }).filter((p) => p.translation)
}

function syncMcpDataDir() {
  // Beta build is self-contained: never modify the user's DSH profile patch.
  return false
}

// desktopFiles is not available in every DSH host version: look it up
// optionally at call sites instead of requiring it as an injection.
export const inject = ['connection', 'webServer', 'llm']

// AI classification outcome before any file/DB mutation.  "NONE" is an
// explicit model answer meaning "none of the offered leaves fit"; it is not a
// malformed code and must not be reported as a classification failure.
export function classifyDisposition(value, validCodes, candidateCodes = null) {
  const primary = String(value ?? '').trim()
  if (primary.toUpperCase() === 'NONE') return { primary: 'NONE', state: 'unmatched' }
  const valid = Boolean(primary) && validCodes.has(primary)
  return { primary, state: valid && (!candidateCodes || candidateCodes.has(primary)) ? 'accepted' : 'invalid' }
}

function respond(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json; charset=utf-8')
  res.end(JSON.stringify(payload))
}

async function readBody(req, maxBytes) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) {
      const err = new Error('请求体过大')
      err.status = 413
      throw err
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

const TAG_TYPES = new Set(['topic', 'method', 'model', 'disease', 'technique', 'keyword', 'project', 'custom'])

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return []
  const out = []
  for (const raw of tags) {
    const s = String(raw || '').trim()
    if (!s) continue
    const m = /^([A-Za-z_]+)\s*[:：]\s*(.+)$/.exec(s)
    if (m) {
      const type = m[1].toLowerCase()
      const value = m[2].trim()
      if (value) out.push((TAG_TYPES.has(type) ? type : 'keyword') + ':' + value)
    } else {
      out.push(s)
    }
  }
  return out.slice(0, 8)
}

function parseJsonLoose(text) {
  const s = String(text || '').replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim()
  try { return JSON.parse(s) } catch { /* continue */ }
  const start = s.indexOf('{')
  const end = s.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try { return JSON.parse(s.slice(start, end + 1)) } catch { /* continue */ }
  }
  // AI output may be truncated by maxTokens mid-JSON; salvage completed fields.
  if (start >= 0) {
    const body = s.slice(start + 1)
    const out = {}
    const strRe = /"([A-Za-z0-9_\-]+)"\s*:\s*"((?:\\.|[^"\\])*)"/g
    let m
    while ((m = strRe.exec(body))) {
      out[m[1]] = m[2].replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\')
    }
    const arrRe = /"([A-Za-z0-9_\-]+)"\s*:\s*\[([\s\S]*)$/
    const am = arrRe.exec(body)
    if (am) {
      const items = [...am[2].matchAll(/"((?:\\.|[^"\\])*)"/g)].map((x) => x[1])
      if (items.length) out[am[1]] = items
    }
    if (Object.keys(out).length) return out
  }
  return null
}

function cleanCategoryName(raw) {
  return String(raw || '')
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .trim()
    .replace(/[.\s]+$/, '')
    .slice(0, 40)
}

function flattenNodes(tree) {
  const out = []
  const walk = (items) => {
    for (const n of items || []) {
      out.push({
        code: n.code,
        name: n.name,
        description: n.description || '',
        level: n.level || 1,
        parent: n.parent || '',
      })
      walk(n.children || [])
    }
  }
  walk(tree)
  return out
}

export function apply(ctx, config = {}) {
  let lastRequestHost = ''
  let cachedAuthUrl = ''
  let webScope = null
  try {
    // DSH emits this event on the WebServer's own context (ctx.emit(webServer, ...)),
    // so a plugin-scoped listener would be filtered out; global:true receives it.
    ctx.on('webserver/entry-url', (baseUrl, entries) => {
      if (!Array.isArray(entries)) return
      // Other listeners may be registered after ours; read the shared entries
      // array on the next tick once every contributor has pushed its URL.
      setTimeout(() => {
        const found = entries.find((e) => e && typeof e.url === 'string' && /[?&]token=/.test(e.url))
        if (found && (!cachedAuthUrl || new URL(found.url).origin === new URL(baseUrl).origin)) cachedAuthUrl = found.url
      }, 0)
    }, { global: true })
  } catch { /* entry-url bus may be unavailable in older hosts */ }
  const projectDir = resolve(String(config.projectDir || DEFAULT_PROJECT_DIR))
  const bundledPython = process.platform === 'win32'
    ? join(PACKAGE_DIR, 'runtime', 'python', 'python.exe')
    : join(PACKAGE_DIR, 'runtime', 'python', 'bin', 'python3')
  const dataRoot = process.env.DSH_HOME
    ? join(resolve(String(process.env.DSH_HOME)), 'bio-library-data')
    : join(homedir(), '.dsh', 'bio-library-data')
  const defaultDataDir = resolve(String(config.dataDir || dataRoot))
  let currentDataDir = resolve(String(config.dataDir || loadSavedDataDir() || defaultDataDir))
  // Slim package: the Python/ONNX runtime is downloaded on demand into
  // <dataDir>/_data/runtime/ (never shipped inside the npm tarball).
  function runtimeBaseDir() { return join(currentDataDir, '_data', 'runtime') }
  function resolvePython() {
    if (config.python) return resolve(String(config.python))
    if (process.env.BIOLIT_PYTHON) return resolve(String(process.env.BIOLIT_PYTHON))
    if (existsSync(bundledPython)) return bundledPython
    const dataPython = process.platform === 'win32'
      ? join(runtimeBaseDir(), 'runtime', 'python', 'python.exe')
      : join(runtimeBaseDir(), 'runtime', 'python', 'bin', 'python3')
    if (existsSync(dataPython)) return dataPython
    return resolve(String(join(projectDir, '.venv', 'Scripts', 'python.exe')))
  }
  setRuntimeDir(runtimeBaseDir())
  try {
    mkdirSync(currentDataDir, { recursive: true })
    const userTaxonomy = resolve(String(config.taxonomy || join(currentDataDir, 'taxonomy.yaml')))
    if (!existsSync(userTaxonomy)) copyFileSync(join(PACKAGE_DIR, 'taxonomy.yaml'), userTaxonomy)
    var taxonomy = userTaxonomy
  } catch {
    var taxonomy = resolve(String(config.taxonomy || join(PACKAGE_DIR, 'taxonomy.yaml')))
  }
  const configuredProvider = String(config.llmProvider || '').trim()
  const configuredModel = String(config.llmModel || '').trim()
  const log = (...args) => { try { console.error('[bio-library]', ...args) } catch { /* ignore */ } }

  // ------------------------------------------------------------- settings
  function settingsPath() {
    return join(currentDataDir, '_data', 'settings.json')
  }

  function loadSettings() {
    try {
      const raw = JSON.parse(readFileSync(settingsPath(), 'utf8'))
      const migrated = normalizeSettings(raw)
      // Persist the one-time legacy classifyModel → models.fast migration.
      if (raw && typeof raw === 'object' && raw.classifyModel && !raw.models) {
        try { atomicWriteJson(settingsPath(), migrated) } catch { /* best-effort */ }
      }
      return migrated
    } catch { /* fall through to legacy migration */ }
    try {
      const legacy = JSON.parse(readFileSync(LEGACY_SETTINGS_CONFIG, 'utf8'))
      const migrated = normalizeSettings(legacy)
      try {
        atomicWriteJson(settingsPath(), migrated)
      } catch { /* best-effort migration */ }
      return migrated
    } catch { /* no legacy settings */ }
    return defaultSettings()
  }

  function saveSettings(patch) {
    const cur = loadSettings()
    const p = patch && typeof patch === 'object' ? patch : {}
    const merged = {
      ...cur,
      ...('libraryTitle' in p ? { libraryTitle: cleanLibraryTitle(p.libraryTitle) } : {}),
      ...('theme' in p ? { theme: normalizeTheme(p.theme) } : {}),
      models: {
        fast: { ...cur.models.fast },
        reading: { ...cur.models.reading },
      },
      embedding: { ...cur.embedding },
    }
    const patchModels = p.models && typeof p.models === 'object' ? p.models : null
    if (patchModels) {
      for (const tier of ['fast', 'reading']) {
        const src = patchModels[tier]
        if (src && typeof src === 'object') {
          if (src.provider !== undefined) merged.models[tier].provider = String(src.provider ?? '').trim()
          if (src.model !== undefined) merged.models[tier].model = String(src.model ?? '').trim()
        }
      }
    } else if (p.classifyModel && typeof p.classifyModel === 'object') {
      // Backward-compatible write from older clients: maps to the fast tier.
      if (p.classifyModel.provider !== undefined) merged.models.fast.provider = String(p.classifyModel.provider ?? '').trim()
      if (p.classifyModel.model !== undefined) merged.models.fast.model = String(p.classifyModel.model ?? '').trim()
    }
    if (p.embedding && typeof p.embedding === 'object') {
      const e = p.embedding
      // e.mode is intentionally ignored: local ONNX is pinned.
      if (e.baseUrl !== undefined) merged.embedding.baseUrl = String(e.baseUrl || '').trim().replace(/\/+$/, '')
      if (e.model !== undefined) merged.embedding.model = String(e.model || '').trim()
      if (e.localModel !== undefined) merged.embedding.localModel = String(e.localModel || '').trim() || DEFAULT_LOCAL_MODEL
      if (e.mirrorUrl !== undefined) merged.embedding.mirrorUrl = String(e.mirrorUrl || '').trim() || 'https://hf-mirror.com/'
      if (e.apiKey !== undefined && e.apiKey !== null) {
        const key = String(e.apiKey)
        // Empty or masked input keeps the existing key; clearApiKey removes it.
        if (key && !/^•+/.test(key)) merged.embedding.apiKey = key
      }
      if (e.clearApiKey === true) merged.embedding.apiKey = ''
    }
    if (p.sync && typeof p.sync === 'object') {
      merged.sync = normalizeSync({ ...cur.sync, ...p.sync })
    } else {
      merged.sync = normalizeSync(cur.sync)
    }
    if (p.runtimeSource && typeof p.runtimeSource === 'object') {
      merged.runtimeSource = normalizeRuntimeSource({
        url: 'url' in p.runtimeSource ? p.runtimeSource.url : cur.runtimeSource.url,
        mirrors: 'mirrors' in p.runtimeSource ? p.runtimeSource.mirrors : cur.runtimeSource.mirrors,
      })
    }
    const next = normalizeSettings(merged)
    try {
      atomicWriteJson(settingsPath(), next)
    } catch (err) { log('save settings failed:', (err && err.message) || err) }
    return next
  }

  function maskApiKey(key) {
    const s = String(key || '')
    if (!s) return ''
    if (s.length <= 4) return '••••'
    return '••••••••' + s.slice(-4)
  }

  function publicSettings() {
    const s = loadSettings()
    const hasKey = Boolean(s.embedding.apiKey)
    return {
      libraryTitle: s.libraryTitle,
      theme: s.theme,
      models: {
        fast: { ...s.models.fast },
        reading: { ...s.models.reading },
      },
      embedding: {
        mode: s.embedding.mode,
        baseUrl: s.embedding.baseUrl,
        model: s.embedding.model,
        localModel: s.embedding.localModel,
        mirrorUrl: s.embedding.mirrorUrl,
        apiKey: hasKey ? maskApiKey(s.embedding.apiKey) : '',
        hasApiKey: hasKey,
      },
      sync: {
        serverUrl: s.sync.serverUrl,
        userName: s.sync.userName,
        autoPull: s.sync.autoPull,
        linkCount: Object.keys(s.sync.links).length,
      },
      runtimeSource: {
        url: s.runtimeSource.url,
        mirrors: [...s.runtimeSource.mirrors],
      },
    }
  }

  // ------------------------------------------------------------- worker
  // beta.11: two Python workers — one interactive, one for long background
  // jobs (inbox scanning, lazy full-text extraction). Both share the same
  // SQLite DB (WAL), so a 10-minute batch scan no longer blocks the UI's
  // get_state / reader calls behind a single serialized worker.
  const workerConfig = {
    pythonPath: resolvePython,
    workerScript: WORKER,
    cwd: projectDir,
    getEnv: () => ({
      BIOLIT_DATA_DIR: currentDataDir,
      BIOLIT_TAXONOMY: taxonomy,
      PYTHONPATH: join(PACKAGE_DIR, 'python-lib'),
      SYSTEMROOT: process.env.SYSTEMROOT || 'C:\\Windows',
      TEMP: process.env.TEMP || process.env.TMP || join(defaultDataDir, '_tmp'),
      TMP: process.env.TMP || process.env.TEMP || join(defaultDataDir, '_tmp'),
    }),
    log,
  }
  const workerClient = createWorkerClient(workerConfig)
  const bgWorkerClient = createWorkerClient(workerConfig)
  try {
    ctx.effect(() => () => { workerClient.dispose(); bgWorkerClient.dispose() }, 'bio-library: worker process')
  } catch { /* effect unavailable */ }

  function callWorker(method, args, timeoutMs = 600000, dataDirOverride, opts = {}) {
    const py = resolvePython()
    if (!existsSync(py)) {
      return Promise.reject(new Error('缺少 Python 运行时组件，请在「设置 → 运行时组件」下载安装（约 50 MB）后重试'))
    }
    const env = dataDirOverride
      ? {
          BIOLIT_DATA_DIR: resolve(String(dataDirOverride)),
          BIOLIT_TAXONOMY: join(resolve(String(dataDirOverride)), 'taxonomy.yaml'),
        }
      : null
    const client = opts.background ? bgWorkerClient : workerClient
    return client.request(method, args, {
      timeoutMs, background: !!opts.background, env,
    })
  }

  // beta.12: host-side collaboration sync engine.
  const syncEngine = createSyncEngine({ getSettings: loadSettings, saveSettings, callWorker, log })

  function dataDirInfo() {
    return {
      dataDir: currentDataDir,
      defaultDataDir,
      libraryDir: join(currentDataDir, '10_library'),
      inboxDir: join(currentDataDir, '00_inbox'),
      dbPath: join(currentDataDir, '_data', 'library.db'),
      dbExists: existsSync(join(currentDataDir, '_data', 'library.db')),
    }
  }

  // beta.11: reading state is stored as one file per paper under
  // <dataDir>/_data/reading/<uid>.json instead of one big reading.json.
  // Per-uid files are written atomically and guarded by a per-uid async lock,
  // so concurrent features (summary generation vs. manual edits) can no
  // longer overwrite each other's changes (lost-update bug in beta.10).
  // Implementation lives in reading-store.js so the locking semantics are
  // unit-tested with plain Node (tests/reading_store_test.mjs).
  const readingStore = createReadingStore({
    getDir: () => join(currentDataDir, '_data', 'reading'),
    getLegacyConfig: () => join(currentDataDir, '_data', 'reading.json'),
    onChanged: () => { summariesCache.at = 0 },
    log,
  })
  const loadReadingUid = (uid) => readingStore.load(uid)
  const loadReadingAll = () => readingStore.loadAll()
  const saveReadingUid = (uid, updater) => readingStore.save(uid, updater)

  function currentModelSelection() {
    try {
      if (typeof ctx.get === 'function') {
        const svc = ctx.get('agentDefaultModel')
        if (svc && typeof svc.currentSelection === 'function') {
          const sel = svc.currentSelection()
          if (sel && sel.provider && sel.model) return { provider: sel.provider, model: sel.model }
        }
      }
    } catch { /* service may be unavailable */ }
    return null
  }

  /** Inspect DSH reasoning metadata for one route. */
  async function modelReasoning(provider, model) {
    try {
      if (typeof ctx.llm.resolveModelInfo !== 'function') {
        return { known: false, capable: false, canOff: false, offId: null, defaultEffort: null, name: model, efforts: [] }
      }
      const info = await ctx.llm.resolveModelInfo(provider, model)
      const r = info && info.reasoning
      if (!r || !Array.isArray(r.efforts) || !r.efforts.length) {
        return {
          known: true, capable: false, canOff: false, offId: null, defaultEffort: null,
          name: (info && info.name) || model, efforts: [],
        }
      }
      const efforts = r.efforts.map((e) => ({
        id: String((e && e.id) || ''), name: String((e && e.name) || ''),
      })).filter((e) => e.id)
      const off = efforts.find((e) => {
        const id = e.id.toLowerCase()
        const name = e.name.toLowerCase()
        return id === 'off' || id === 'none' || id === 'disabled' || id === 'no_think' ||
          /关闭|不思考|off|none|disabled/.test(name)
      })
      return {
        known: true, capable: true, canOff: !!off, offId: off ? off.id : null,
        defaultEffort: r.defaultEffort !== undefined && r.defaultEffort !== null ? String(r.defaultEffort) : null,
        name: (info && info.name) || model, efforts,
      }
    } catch {
      return { known: false, capable: false, canOff: false, offId: null, defaultEffort: null, name: model, efforts: [] }
    }
  }

  // beta.11: resolveModelRoute ran a full listModels + per-model
  // resolveModelInfo sweep on EVERY classification (once per paper). Cache
  // reasoning metadata and model lists; invalidate when settings change.
  const REASONING_TTL_MS = 5 * 60 * 1000
  const MODELS_TTL_MS = 60 * 1000
  const reasoningCache = new Map()
  const modelsCache = new Map()

  function resetModelCaches() {
    reasoningCache.clear()
    modelsCache.clear()
  }

  async function modelReasoningCached(provider, model) {
    const key = provider + '\u0000' + model
    const hit = reasoningCache.get(key)
    if (hit && Date.now() - hit.at < REASONING_TTL_MS) return hit.meta
    const meta = await modelReasoning(provider, model)
    reasoningCache.set(key, { at: Date.now(), meta })
    return meta
  }

  async function listModelsCached(provider) {
    const hit = modelsCache.get(provider)
    if (hit && Date.now() - hit.at < MODELS_TTL_MS) return hit.list
    let list = []
    try {
      if (typeof ctx.llm.listModels === 'function') list = (await ctx.llm.listModels(provider)) || []
    } catch { list = [] }
    modelsCache.set(provider, { at: Date.now(), list })
    return list
  }

  function fastRoute(cand, meta) {
    const out = { provider: cand.provider, model: cand.model }
    if (meta && meta.canOff && meta.offId) out.reasoningEffort = meta.offId
    return out
  }

  async function resolveModelRoute(tier = 'reading') {
    const providers = typeof ctx.llm.listProviders === 'function' ? ctx.llm.listProviders() : []
    const ids = providers
      .map((p) => (p && (p.id || p.name || p.provider)) || '')
      .filter(Boolean)
    const available = (c) => !!(c && c.provider && c.model && (!ids.length || ids.includes(c.provider)))
    const settings = loadSettings()
    const explicit = settings.models[tier === 'fast' ? 'fast' : 'reading']
    if (explicit.provider && explicit.model) {
      if (tier !== 'fast') return { provider: explicit.provider, model: explicit.model }
      // Fast tier always disables thinking when the chosen model supports it.
      const meta = await modelReasoningCached(explicit.provider, explicit.model)
      return fastRoute(explicit, meta)
    }
    const current = currentModelSelection()
    const configured = configuredProvider && configuredModel
      ? { provider: configuredProvider, model: configuredModel }
      : null
    if (tier !== 'fast') {
      // Reading tier: follow the DSH current default (including its selected
      // reasoning effort), then the legacy config.
      for (const cand of [current, configured]) {
        if (!available(cand)) continue
        const out = { provider: cand.provider, model: cand.model }
        if (cand.reasoningEffort) out.reasoningEffort = cand.reasoningEffort
        return out
      }
      if (!ids.length) throw new Error('当前 DSH 没有可用的模型提供方')
      throw new Error(
        '找不到可用的精读模型：请在 BioLit 设置里选择「精读模型」，或检查 DSH 当前默认模型是否可用。',
      )
    }

    // Fast tier: prefer a truly non-reasoning model; otherwise a fast-named
    // model whose thinking can be switched off (e.g. deepseek-flash), and pass
    // reasoningEffort=off so it does not inherit the main session's thinking.
    const fastNameRe = /flash|chat|mini|lite|small|fast|turbo|instant|haiku|light|free/i
    const badNameRe = /tts|embed|image|audio|transcribe|video|live|realtime|robotics|computer-use|deep-research/i
    const currentCand = available(current) ? { ...current } : null
    const configuredCand = available(configured) ? { ...configured } : null
    if (currentCand) {
      const meta = await modelReasoningCached(currentCand.provider, currentCand.model)
      if (meta.known && !meta.capable) return { provider: currentCand.provider, model: currentCand.model }
    }
    if (configuredCand) {
      const meta = await modelReasoningCached(configuredCand.provider, configuredCand.model)
      if (meta.known && !meta.capable) return { provider: configuredCand.provider, model: configuredCand.model }
    }
    // Only scan the active provider (and the legacy configured provider) — never
    // silently hop to an unrelated provider that the user has not configured.
    const providerOrder = []
    for (const p of [currentCand && currentCand.provider, configuredCand && configuredCand.provider]) {
      if (p && !providerOrder.includes(p)) providerOrder.push(p)
    }
    const seen = new Set()
    const candidates = []
    for (const provider of providerOrder) {
      const list = await listModelsCached(provider)
      const mapped = (Array.isArray(list) ? list : []).map((m) => ({
        provider,
        model: String((m && (m.id || m.name)) || ''),
        name: String((m && m.name) || ''),
        inputModalities: m && Array.isArray(m.inputModalities) ? m.inputModalities.map(String) : null,
      })).filter((m) => m.model && !badNameRe.test(m.model + ' ' + m.name))
        .filter((m) => !m.inputModalities || !m.inputModalities.length || m.inputModalities.includes('text'))
      mapped.sort((a, b) => Number(fastNameRe.test(b.model + ' ' + b.name)) - Number(fastNameRe.test(a.model + ' ' + a.name)))
      for (const m of mapped) {
        const key = `${m.provider}\u0000${m.model}`
        if (seen.has(key)) continue
        seen.add(key)
        const meta = await modelReasoningCached(m.provider, m.model)
        candidates.push({ ...m, meta, fastNamed: fastNameRe.test(m.model + ' ' + m.name) })
      }
    }
    const pick = candidates.find((c) => c.meta.known && !c.meta.capable)
      || candidates.find((c) => c.meta.canOff && c.fastNamed)
      || candidates.find((c) => c.meta.canOff)
    if (pick) return fastRoute(pick, pick.meta)
    // Fallback: current / configured route, disabling thinking when possible.
    const fallback = []
    for (const cand of [currentCand, configuredCand]) {
      if (!cand) continue
      const meta = await modelReasoningCached(cand.provider, cand.model)
      fallback.push({ ...cand, meta, fastNamed: fastNameRe.test(cand.model + ' ' + (meta.name || '')) })
    }
    fallback.sort((a, b) => Number(b.fastNamed) - Number(a.fastNamed))
    if (fallback.length) {
      const f = fallback[0]
      log('fast model fallback:', f.provider, f.model, f.meta.canOff ? '(thinking off)' : '')
      return fastRoute(f, f.meta)
    }
    if (!ids.length) throw new Error('当前 DSH 没有可用的模型提供方')
    throw new Error(
      '找不到可用的极速模型：请在 BioLit 设置里选择「极速模型」，或检查 DSH 模型列表。',
    )
  }

  async function getLlmOptions() {
    const providers = typeof ctx.llm.listProviders === 'function' ? ctx.llm.listProviders() : []
    const out = []
    for (const p of providers || []) {
      const id = p && (p.id || p.name || p.provider)
      if (!id) continue
      let models = []
      try {
        const list = await listModelsCached(id)
        const rawModels = (Array.isArray(list) ? list : []).map((m) => ({
          id: String((m && (m.id || m.name)) || ''),
          name: String((m && (m.name || m.id)) || ''),
        })).filter((m) => m.id)
        models = await Promise.all(rawModels.slice(0, 60).map(async (m) => {
          const meta = await modelReasoningCached(id, m.id)
          return { ...m, reasoning: meta.capable, reasoningOff: meta.canOff }
        }))
      } catch { /* keep empty */ }
      out.push({ id: String(id), name: String((p && (p.name || p.id)) || id), models })
    }
    const saved = loadSettings().models
    const current = currentModelSelection()
    let currentReasoning = false
    let currentReasoningOff = false
    if (current) {
      const meta = await modelReasoningCached(current.provider, current.model)
      currentReasoning = meta.capable
      currentReasoningOff = meta.canOff
    }
    return {
      providers: out,
      current: current ? { ...current, reasoning: currentReasoning, reasoningOff: currentReasoningOff } : null,
      saved,
    }
  }

  // --------------------------------------------------------- embeddings
  const embedding = createEmbeddingService({
    getSettings: () => loadSettings(),
    getDataDir: () => currentDataDir,
    log,
  })
  let leafVectorCache = { modelId: '', taxonomyHash: '', vectors: new Map() }
  let leafVectorsInFlight = null // { key, promise } — dedupes concurrent first-use builds

  function resetLeafVectorCache() {
    leafVectorCache = { modelId: '', taxonomyHash: '', vectors: new Map() }
    leafVectorsInFlight = null
  }

  async function ensureLeafVectors() {
    const settings = loadSettings()
    const mode = embedding.activeMode(settings)
    if (mode === 'off') return null
    const taxInfo = await callWorker('get_taxonomy_info', {}, 60000)
    const leaves = taxInfo.leaves || []
    if (!leaves.length) throw new Error('分类树为空')
    // embedPassages applies the model-specific E5 prefix itself for E5 models.
    const leafTexts = leaves.map((l) => `${l.code} ${l.path_label}${l.description ? ' ' + l.description : ''}`)
    const modelIdPreview = mode === 'local'
      ? `local:${settings.embedding.localModel}`
      : `byok:${settings.embedding.baseUrl}:${settings.embedding.model}`
    // First try persisted cache.
    if (leafVectorCache.modelId === modelIdPreview && leafVectorCache.taxonomyHash === taxInfo.hash
      && leafVectorCache.vectors.size === leaves.length) {
      return { modelId: leafVectorCache.modelId, vectors: leafVectorCache.vectors, leaves }
    }
    const key = `${modelIdPreview}|${taxInfo.hash}`
    if (leafVectorsInFlight && leafVectorsInFlight.key === key) {
      return leafVectorsInFlight.promise
    }
    const promise = (async () => {
      let persisted = []
      try {
        const cached = await callWorker('embedding_cache_get', {
          model_id: modelIdPreview, taxonomy_hash: taxInfo.hash,
        }, 60000)
        persisted = cached.items || []
      } catch { persisted = [] }
      const vectors = new Map()
      let cacheValid = persisted.length === leaves.length
      if (cacheValid) {
        for (const item of persisted) {
          const idx = leaves.findIndex((l) => l.code === item.code)
          if (idx < 0) { cacheValid = false; break }
          const expectedHash = sha256Text(leafTexts[idx])
          if (item.text_hash && item.text_hash !== expectedHash) { cacheValid = false; break }
          const vec = base64ToVec(item.vector)
          if ((item.dim && vec.length !== item.dim) || !vec.length) { cacheValid = false; break }
          vectors.set(item.code, vec)
        }
      }
      if (!cacheValid) {
        let r
        try {
          r = await embedding.embedPassages(leafTexts)
        } catch (err) {
          const e = new Error(String((err && err.message) || err))
          e.embeddingDegraded = true
          throw e
        }
        vectors.clear()
        leaves.forEach((l, i) => vectors.set(l.code, r.vectors[i]))
        try {
          const items = leaves.map((l, i) => ({
            code: l.code,
            text_hash: sha256Text(leafTexts[i]),
            vector: vecToBase64(r.vectors[i]),
          }))
          await callWorker('embedding_cache_put', {
            model_id: r.modelId, taxonomy_hash: taxInfo.hash, items,
          }, 120000)
        } catch (err) { log('save embedding cache failed:', (err && err.message) || err) }
        leafVectorCache = { modelId: r.modelId, taxonomyHash: taxInfo.hash, vectors }
        return { modelId: r.modelId, vectors, leaves }
      }
      leafVectorCache = { modelId: modelIdPreview, taxonomyHash: taxInfo.hash, vectors }
      return { modelId: modelIdPreview, vectors, leaves }
    })()
    leafVectorsInFlight = { key, promise }
    try {
      return await promise
    } finally {
      if (leafVectorsInFlight && leafVectorsInFlight.key === key && leafVectorsInFlight.promise === promise) {
        leafVectorsInFlight = null
      }
    }
  }

  async function selectCandidateLeaves(paper, abstract) {
    const settings = loadSettings()
    if (embedding.activeMode(settings) === 'off') return null
    const text = `${paper.title || ''}\n${String(abstract || '').slice(0, 2000)}`.trim()
    if (!text) return null
    const leafData = await ensureLeafVectors()
    const q = await embedding.embedQuery(text)
    if (q.dim !== (leafData.vectors.values().next().value || []).length) {
      throw new Error('查询向量与分类向量的维度不一致，请重试或重建缓存')
    }
    const scored = []
    for (const leaf of leafData.leaves) {
      const vec = leafData.vectors.get(leaf.code)
      if (!vec) continue
      scored.push({ leaf, score: cosine(q.vectors[0], vec) })
    }
    scored.sort((a, b) => b.score - a.score)
    return scored.slice(0, 15).map((x) => ({
      code: x.leaf.code,
      path_label: x.leaf.path_label,
      description: x.leaf.description || '',
    }))
  }

  function cancelledError() {
    const e = new Error('已取消')
    e.cancelled = true
    return e
  }

  async function callLlmOnce(input, maxTokens = 2000, opts = {}) {
    const route = opts.route || await resolveModelRoute(opts.tier || 'reading')
    const { provider, model } = route
    const isString = typeof input === 'string'
    const systemText = isString ? '' : String((input && input.system) || '')
    const userText = isString ? input : String((input && input.user) || '')
    const messages = [{ role: 'user', content: [{ type: 'text', text: userText }] }]
    const signal = opts.signal
    if (signal && signal.aborted) throw cancelledError()
    let out = ''
    let finish = null
    let streamError = null
    let usage = null
    const request = { provider, model, maxTokens, messages }
    // DSH one-shot callers pass the system prompt via GenerateOptions.system.
    if (systemText) request.system = systemText
    if (route.reasoningEffort) request.reasoningEffort = route.reasoningEffort
    if (signal) request.signal = signal
    let stream
    try {
      stream = await ctx.llm.stream(request)
    } catch (e) {
      if (signal && signal.aborted) throw cancelledError()
      throw e
    }
    const iterator = stream[Symbol.asyncIterator]()
    const started = Date.now()
    const IDLE_MS = Number(opts.idleMs) > 0 ? Number(opts.idleMs) : 45000
    const TOTAL_MS = Number(opts.totalMs) > 0 ? Number(opts.totalMs) : 75000
    let abortReject = () => {}
    const abortPromise = new Promise((_, rej) => { abortReject = rej })
    const onAbort = () => abortReject(cancelledError())
    if (signal) {
      if (signal.aborted) onAbort()
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    const closeStream = async () => {
      try {
        if (typeof stream.return === 'function') {
          await Promise.race([stream.return(), new Promise((r) => setTimeout(r, 400))])
        }
      } catch { /* best-effort cancel */ }
    }
    try {
      while (true) {
        if (signal && signal.aborted) throw cancelledError()
        let timer = null
        let step
        try {
          step = await Promise.race([
            iterator.next(),
            abortPromise,
            new Promise((_, rej) => {
              timer = setTimeout(() => rej(new Error('AI 流式响应停顿超时')), IDLE_MS)
            }),
          ])
        } catch (e) {
          await closeStream()
          if (signal && signal.aborted) throw cancelledError()
          throw e
        } finally {
          if (timer) clearTimeout(timer)
        }
        if (step.done) break
        const chunk = step.value
        if (chunk && chunk.type === 'text-delta') {
          const text = chunk.text || ''
          out += text
          if (text && typeof opts.onDelta === 'function') {
            try { opts.onDelta(text) } catch { /* listener must not break the call */ }
          }
        }
        if (chunk && chunk.type === 'usage') usage = chunk.usage || usage
        if (chunk && chunk.type === 'finish') finish = chunk.reason || chunk
        if (chunk && chunk.type === 'error') streamError = chunk.error || chunk.message || chunk
        if (Date.now() - started > TOTAL_MS) {
          await closeStream()
          throw new Error(`AI 调用超时（超过 ${Math.round(TOTAL_MS / 1000)} 秒）`)
        }
      }
    } finally {
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const err = (finish && (finish.kind === 'error' ? finish : (finish.error && finish.error.kind === 'error' ? finish.error : null))) || streamError
    if (err) {
      const detail = (err.failure && (err.failure.message || err.failure.code)) || err.message || err.code || 'unknown'
      throw new Error('AI 调用失败：' + detail)
    }
    if (!String(out || '').trim()) {
      throw new Error('AI 返回了空内容（可能超出模型输出上限或请求被限流）')
    }
    const truncated = !!(finish && (finish.kind === 'length' || finish.reason === 'length' || finish.finishReason === 'length'))
    return { text: out, provider, model, truncated, usage }
  }

  // 空输出 / 限流 / 超时多为瞬时抖动：有界退避重试；流内超时会主动关闭，避免悬挂请求堆积。
  // Once a delta was forwarded to a streaming client we never retry (avoids duplicate text).
  async function callLlmCore(input, maxTokens = 2000, opts = {}) {
    let lastErr = null
    let attempts = 0
    const usage = {}
    let emitted = false
    const runOpts = opts.onDelta
      ? {
          ...opts,
          onDelta: (text) => {
            emitted = true
            try { opts.onDelta(text) } catch { /* ignore */ }
          },
        }
      : opts
    for (let attempt = 0; attempt < 2; attempt++) {
      attempts++
      try {
        const r = await callLlmOnce(input, maxTokens, runOpts)
        addUsage(usage, r.usage)
        log('[ai]', opts.feature || 'llm', `${r.provider}/${r.model}`,
          'attempts=' + attempts, 'usage=' + JSON.stringify(usage), 'chars=' + String(r.text || '').length)
        return { ...r, usage, attempts }
      } catch (e) {
        lastErr = e
        if (e && e.cancelled) throw e
        if (opts.signal && opts.signal.aborted) throw cancelledError()
        const msg = String((e && e.message) || e || '')
        const transient = /空内容|限流|rate|429|timeout|超时|停顿|繁忙|busy|overloaded/i.test(msg)
        if (emitted || !transient || attempt === 1) throw e
        await new Promise((r) => setTimeout(r, 700 * (attempt + 1)))
      }
    }
    throw lastErr
  }

  async function callLlm(text, maxTokens = 2000, opts = {}) {
    return callLlmCore(text, maxTokens, opts)
  }

  async function classifyWithLlm(uid, opts = {}) {
    if (!uid) throw new Error('缺少论文编号 uid')
    const context = await callWorker('get_ai_context', { uid }, 60000)
    const paper = context.paper || {}
    const leaves = context.leaves || []
    if (!leaves.length) throw new Error('分类树为空，无法归类')

    let candidates = null
    let warning = ''
    if (opts.useEmbedding !== false) {
      try {
        candidates = await selectCandidateLeaves(paper, context.abstract)
      } catch (err) {
        if (err && err.cancelled) throw err
        warning = '语义预筛不可用，已回退为全分类树：' + String((err && err.message) || err)
        candidates = null
      }
    }

    const validCodes = new Set(leaves.map((l) => l.code))
    const fullSystem = buildClassifySystemPrompt(leaves)
    const rulesSystem = buildClassifyRulesPrompt()
    const stats = { sentChars: 0, calls: 0, usage: {}, retriedFullTree: false }
    const runOnce = async (candList, useFullTree) => {
      const system = useFullTree ? fullSystem : rulesSystem
      const user = buildClassifyUserPrompt(paper, context.abstract, context.first_page, candList)
      const r = await callLlmCore({ system, user }, 2000, {
        signal: opts.signal, tier: 'fast', feature: 'classify',
      })
      stats.sentChars += (system.length + user.length) * (r.attempts || 1)
      stats.calls += r.attempts || 1
      addUsage(stats.usage, r.usage)
      const parsed = parseJsonLoose(r.text)
      if (!parsed || parsed.primary === undefined || parsed.primary === null || String(parsed.primary).trim() === '') {
        throw new Error('AI 未返回有效归类结果：' + String(r.text || '').slice(0, 240))
      }
      const disposition = classifyDisposition(parsed.primary, validCodes, candList ? new Set(candList.map((l) => l.code)) : null)
      const primary = disposition.primary
      if (disposition.state !== 'accepted') {
        return {
          parsed: null, primary, provider: r.provider, model: r.model,
          rawParsed: parsed, noMatch: disposition.state === 'unmatched',
        }
      }
      return { parsed, primary, provider: r.provider, model: r.model }
    }

    let res
    let usedCandidates = Boolean(candidates)
    if (candidates) {
      // Candidate mode: rules-only system prompt + Top-K candidates in the user prompt.
      res = await runOnce(candidates, false)
      if (!res.parsed) {
        // "NONE" or invalid code → retry once with the full taxonomy.
        stats.retriedFullTree = true
        usedCandidates = false
        res = await runOnce(null, true)
      }
    } else {
      res = await runOnce(null, true)
    }
    if (!res.parsed) {
      if (res.noMatch) {
        // The model explicitly abstained after both the candidate pass and
        // the full-taxonomy retry.  That is a valid user-facing outcome: the
        // paper stays in the inbox and the user can classify it manually or
        // add a category.  Keep any metadata suggestions for the manual
        // dialog, but do not move/classify the paper.
        const p = res.rawParsed || {}
        return {
          uid,
          unmatched: true,
          primary: '',
          tags: normalizeTags(p.tags),
          reason: String(p.reason || ''),
          title: p.title ? String(p.title) : '',
          authors: p.authors ? String(p.authors) : '',
          year: p.year ? String(p.year).slice(0, 4) : '',
          venue: p.venue ? String(p.venue) : '',
          doi: p.doi ? String(p.doi) : '',
          provider: res.provider,
          model: res.model,
          usedCandidates,
          warning,
          sentChars: stats.sentChars,
          calls: stats.calls,
          usage: stats.usage,
          retriedFullTree: stats.retriedFullTree,
        }
      }
      throw new Error(`AI 返回了无法识别的分类代码 ${res.primary || '(空)'}，请重试或手动选择分类`)
    }
    const parsed = res.parsed
    return {
      uid,
      primary: String(parsed.primary),
      tags: normalizeTags(parsed.tags),
      reason: String(parsed.reason || ''),
      title: parsed.title ? String(parsed.title) : '',
      authors: parsed.authors ? String(parsed.authors) : '',
      year: parsed.year ? String(parsed.year).slice(0, 4) : '',
      venue: parsed.venue ? String(parsed.venue) : '',
      doi: parsed.doi ? String(parsed.doi) : '',
      provider: res.provider,
      model: res.model,
      usedCandidates,
      warning,
      sentChars: stats.sentChars,
      calls: stats.calls,
      usage: stats.usage,
      retriedFullTree: stats.retriedFullTree,
    }
  }

  async function aiClassify(args, meta = {}) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    return classifyWithLlm(uid, { signal: meta && meta.signal })
  }

  async function aiSuggestCategory(args, meta = {}) {
    const description = String(args.description || '').trim()
    if (!description) throw new Error('请描述你想添加的分类或领域')
    const scope = String(args.scope || 'auto')
    const parentHint = String(args.parentHint || '').trim()
    const state = await callWorker('get_state', {}, 60000)
    const nodes = flattenNodes(state.tree || [])
    const known = new Set(nodes.map((n) => n.code))
    if (scope === 'under' && (!parentHint || !known.has(parentHint))) {
      throw new Error('请选择有效的父分类')
    }

    // Fixed rules + the (static) taxonomy go into GenerateOptions.system so
    // providers with automatic prefix caching can reuse it across calls.
    const system = [
      '你是科研人个人论文知识库 BioLit 的分类体系设计助手。当前分类树以生命科学为基础，同时支持扩展至物理、计算机、经济、人文、艺术、工程等任意学科方向。请根据用户描述，给出最合理的分类新增方案。',
      '规则：',
      '1. parent 必须是候选分类列表中严格存在的 code；如果这是一个独立的新学科/大领域，或与现有顶级领域差异明显，请设 parent 为 ""（新增顶级领域）。',
      '2. 如果用户描述是现有某个分类下的细分主题，优先挂到最贴近的现有分类下（可以是二级或叶子节点，新分类将成为它的子分类）。',
      '3. name 用简洁中文（2-16 字），不要包含 < > : " / \\ | ? * 等字符，也不要以点或空格结尾；不要使用代码编号。',
      '4. description 用一句话说明收录范围，可为空字符串。',
      '5. children 给出 0-6 个建议子分类名称（字符串数组）；新建顶级领域时建议给 3-6 个二级子分类，挂在已有分类下时给 0-4 个。每个名称同样要合法且互不相同。',
      '6. reason 用一两句中文说明放置理由；若建议作为独立顶级领域，请明确解释。',
      '7. 只输出一个 JSON 对象，不要输出 markdown 或解释文字。格式：',
      '{"parent":"","name":"...","description":"...","children":["...","..."],"reason":"..."}',
      '',
      '【现有分类树（缩进表示层级，末尾为说明）】',
      ...nodes.map((n) => '  '.repeat(n.level - 1) + n.code + ' ' + n.name
        + (n.level <= 2 && n.description ? ' — ' + n.description : '')),
    ].join('\n')
    const user = [
      '【用户倾向】',
      scope === 'top' ? '用户明确要求作为顶级领域，parent 必须为 ""。'
        : scope === 'under' ? `用户明确要求挂在 ${parentHint} 下，parent 必须等于 "${parentHint}"。`
          : '由你根据内容判断应作为顶级领域还是挂到现有分类下。',
      '',
      '【用户描述】',
      description.slice(0, 2000),
    ].join('\n')

    const r = await callLlmCore({ system, user }, 1800, {
      signal: meta && meta.signal, tier: 'reading', feature: 'suggestCategory',
    })
    const parsed = parseJsonLoose(r.text)
    if (!parsed || !parsed.name) {
      throw new Error('AI 未返回有效分类方案：' + r.text.slice(0, 240))
    }
    let parent = String(parsed.parent || '').trim()
    if (scope === 'top') parent = ''
    else if (scope === 'under') parent = parentHint
    else if (parent && !known.has(parent)) parent = ''

    const name = cleanCategoryName(parsed.name)
    if (!name) throw new Error('AI 给出的分类名称无效')
    const children = []
    const seen = new Set([name.toLowerCase()])
    for (const raw of Array.isArray(parsed.children) ? parsed.children : []) {
      const c = cleanCategoryName(raw)
      if (c && !seen.has(c.toLowerCase())) {
        seen.add(c.toLowerCase())
        children.push(c)
      }
      if (children.length >= 8) break
    }
    return {
      parent,
      name,
      description: String(parsed.description || '').slice(0, 200),
      children,
      reason: String(parsed.reason || ''),
      provider: r.provider,
      model: r.model,
      usage: r.usage,
    }
  }

  async function aiAddCategory(args) {
    const parent = String(args.parent || '').trim()
    const name = cleanCategoryName(args.name)
    if (!name) throw new Error('分类名称不能为空')
    const description = String(args.description || '').trim()
    const children = []
    const seen = new Set([name.toLowerCase()])
    for (const raw of Array.isArray(args.children) ? args.children : []) {
      const c = cleanCategoryName(raw)
      if (c && !seen.has(c.toLowerCase())) {
        seen.add(c.toLowerCase())
        children.push(c)
      }
      if (children.length >= 10) break
    }
    // One worker call: all taxonomy edits, validation, folder materialization
    // and docs rendering happen once at the end.
    const res = await callWorker('add_categories', {
      parent, name, description, children,
    }, 600000)
    const created = (res.created || []).map((c) => ({ code: c.code, name: c.name, parent: c.parent }))
    for (const err of res.errors || []) created.push({ name: err, error: err })
    return { created, errors: res.errors || [], state: res.state }
  }

  async function openPaperNative(args) {
    const p = await callWorker('get_paper', { uid: args.uid }, 30000)
    const pdf = p.paper
    if (!pdf.pdf_exists) throw new Error('PDF 文件不存在')
    const abs = pdf.pdf_abs
    const errors = []
    try {
      const desktopFiles = typeof ctx.get === 'function' ? ctx.get('desktopFiles') : null
      if (desktopFiles && typeof desktopFiles.open === 'function') {
        const result = await desktopFiles.open({ path: abs, action: 'open' })
        // RemoteResult is often void/undefined on success; only explicit failure counts.
        if (result !== false && !(result && result.ok === false)) {
          return { opened: pdf.uid, method: 'desktopFiles' }
        }
        errors.push('desktopFiles: ' + (result && result.error ? result.error.message : 'declined'))
      }
    } catch (e) { errors.push('desktopFiles: ' + e.message) }
    // Launch from the DSH desktop session via the OS file association.
    try {
      const { spawn } = await import('node:child_process')
      const child = spawn('cmd.exe', ['/c', 'start', '', abs], {
        detached: true, stdio: 'ignore', windowsHide: true,
      })
      child.unref()
      return { opened: pdf.uid, method: 'shell-start', pdf_abs: abs }
    } catch (e) { errors.push('shell-start: ' + e.message) }
    try {
      const r = await callWorker('open_paper', { uid: pdf.uid }, 30000)
      return r
    } catch (e) { errors.push('worker: ' + e.message) }
    throw new Error('无法打开 PDF：' + errors.join('; '))
  }

  function getReaderWindowUrl(args) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    let host = lastRequestHost
    if (!host && cachedAuthUrl) { try { host = new URL(cachedAuthUrl).host } catch {} }
    const baseUrl = 'http://' + (host || '127.0.0.1:55362') + '/'
    let authUrl = cachedAuthUrl
    for (const scope of [ctx, webScope]) {
      if (!scope) continue
      try {
        const entries = []
        scope.emit('webserver/entry-url', baseUrl, entries)
        const found = (entries || []).find((e) => e && typeof e.url === 'string' && /[?&]token=/.test(e.url))
        if (found) { authUrl = found.url; break }
      } catch { /* fall back to cached entry */ }
    }
    let originOk = false
    try { originOk = !!authUrl && new URL(authUrl).origin === new URL(baseUrl).origin } catch {}
    return {
      authUrl: originOk ? authUrl : '',
      readerUrl: ROUTE_PREFIX + '/read/' + encodeURIComponent(uid),
    }
  }

  async function setDataDir(args) {
    const raw = String(args.path || '').trim()
    if (!raw) throw new Error('请填写主文件夹路径')
    const target = resolve(raw)
    if (!/^[A-Za-z]:[\\/]|^\\\\/.test(target)) {
      throw new Error('请填写完整的绝对路径，例如 D:\\BioLit论文库')
    }
    if (target === resolve('/') || /^[A-Za-z]:[\\/]?$/.test(target)) {
      throw new Error('不能把盘符根目录直接作为论文库主文件夹，请选择一个子文件夹')
    }
    mkdirSync(target, { recursive: true })
    const targetTaxonomy = join(target, 'taxonomy.yaml')
    if (!existsSync(targetTaxonomy)) {
      const src = existsSync(taxonomy) ? taxonomy : join(PACKAGE_DIR, 'taxonomy.yaml')
      try { copyFileSync(src, targetTaxonomy) } catch { /* init_data_dir will report */ }
    }
    try {
      const oldSettings = settingsPath()
      const newSettings = join(target, '_data', 'settings.json')
      if (existsSync(oldSettings) && !existsSync(newSettings)) {
        mkdirSync(dirname(newSettings), { recursive: true })
        copyFileSync(oldSettings, newSettings)
      }
    } catch { /* best-effort */ }
    // init is purely additive: creates base dirs, category folders and DB schema.
    const initResult = await callWorker('init_data_dir', { path: target }, 300000, target)
    currentDataDir = target
    setRuntimeDir(runtimeBaseDir())
    taxonomy = targetTaxonomy
    resetLeafVectorCache()
    try {
      atomicWriteJson(DATA_DIR_CONFIG, { dataDir: currentDataDir })
    } catch { /* config persistence is best-effort */ }
    const mcpSynced = syncMcpDataDir(currentDataDir)
    return { ...dataDirInfo(), folderCount: initResult.folder_count, mcpSynced, state: initResult.state }
  }

  async function revealFolder(args) {
    const target = resolve(String(args.path || currentDataDir))
    if (!existsSync(target)) throw new Error('文件夹不存在：' + target)
    const desktopFiles = typeof ctx.get === 'function' ? ctx.get('desktopFiles') : null
    if (desktopFiles && typeof desktopFiles.open === 'function') {
      return desktopFiles.open({ path: target, action: 'reveal' })
    }
    throw new Error('当前 DSH 不支持直接打开文件夹')
  }

  // ------------------------------------------------------- lazy full text
  const fulltextQueue = []
  let fulltextRunning = false

  async function runFulltextLoop() {
    try {
      while (fulltextQueue.length) {
        const uid = fulltextQueue.shift()
        try {
          let done = false
          let guard = 0
          while (!done && guard++ < 400) {
            const r = await callWorker('ensure_fulltext', { uid, max_pages: 8 }, 180000, null, { background: true })
            done = !r || r.done !== false
            if (r && r.skipped === 'scanned') break
          }
        } catch (err) {
          log('background fulltext failed for', uid, (err && err.message) || err)
        }
      }
    } finally {
      fulltextRunning = false
      if (fulltextQueue.length) { fulltextRunning = true; runFulltextLoop() }
    }
  }

  function scheduleFulltext(uids) {
    for (const uid of uids || []) {
      if (uid && !fulltextQueue.includes(uid)) fulltextQueue.push(uid)
    }
    if (fulltextQueue.length && !fulltextRunning) {
      fulltextRunning = true
      runFulltextLoop()
    }
  }

  async function ensureFullTextNow(uid) {
    let done = false
    let guard = 0
    while (!done && guard++ < 40) {
      const r = await callWorker('ensure_fulltext', { uid, max_pages: 12 }, 180000)
      done = !r || r.done !== false
      if (r && r.skipped === 'scanned') break
    }
  }

  // ------------------------------------------------------------ job queue
  const jobs = new Map()
  const JOB_TTL_MS = 30 * 60 * 1000
  const CLASSIFY_CONCURRENCY = 4

  function makeJob(kind, extra = {}) {
    const job = {
      id: randomUUID().slice(0, 8),
      kind,
      phase: 'starting',
      total: 0,
      processed: 0,
      results: [],
      warnings: [],
      errors: [],
      uploaded: [],
      scan: null,
      cancelRequested: false,
      createdAt: Date.now(),
      finishedAt: 0,
      state: null,
      controller: new AbortController(),
      ...extra,
    }
    jobs.set(job.id, job)
    return job
  }

  function addJobWarning(job, text) {
    if (!text) return
    if (!job.warnings.includes(text)) job.warnings.push(text)
  }

  function summarizeJob(job) {
    const totals = { done: 0, unmatched: 0, sentChars: 0, calls: 0, fullTreeRetries: 0, usage: {} }
    for (const r of job.results || []) {
      if (r.status === 'done') totals.done++
      if (r.status === 'unmatched') totals.unmatched++
      totals.sentChars += r.sentChars || 0
      totals.calls += r.calls || 0
      if (r.retriedFullTree) totals.fullTreeRetries++
      addUsage(totals.usage, r.usage)
    }
    return totals
  }

  function jobSnapshot(job) {
    return {
      id: job.id,
      kind: job.kind,
      phase: job.phase,
      total: job.total,
      processed: job.processed,
      results: job.results.map((r) => ({ ...r })),
      totals: summarizeJob(job),
      warnings: job.warnings,
      errors: job.errors,
      uploaded: job.uploaded,
      cancelRequested: job.cancelRequested,
      createdAt: job.createdAt,
      finishedAt: job.finishedAt,
      state: job.state,
    }
  }

  function finishJob(job, phase) {
    job.phase = phase
    job.finishedAt = Date.now()
    const timer = setTimeout(() => { jobs.delete(job.id) }, JOB_TTL_MS)
    if (timer && typeof timer.unref === 'function') timer.unref()
  }

  async function runPool(items, concurrency, worker, shouldStop) {
    let next = 0
    const runners = []
    for (let k = 0; k < Math.min(concurrency, items.length); k++) {
      runners.push((async () => {
        while (true) {
          if (shouldStop && shouldStop()) return
          const idx = next++
          if (idx >= items.length) return
          await worker(items[idx], idx)
        }
      })())
    }
    await Promise.all(runners)
  }

  async function classifyOnePaper(job, paper) {
    const uid = paper.uid
    let entry = job.results.find((r) => r.uid === uid)
    if (!entry) {
      entry = { uid, title: paper.title || '', status: 'pending' }
      job.results.push(entry)
    }
    if (job.cancelRequested || (job.controller.signal && job.controller.signal.aborted)) {
      if (entry.status === 'pending') { entry.status = 'skipped'; entry.error = '已取消' }
      return
    }
    entry.status = 'classifying'
    try {
      const s = await classifyWithLlm(uid, { signal: job.controller.signal })
      if (s.warning) addJobWarning(job, s.warning)
      if (s.unmatched) {
        entry.status = 'unmatched'
        entry.reason = s.reason || ''
        entry.tags = s.tags || []
        entry.usedCandidates = !!s.usedCandidates
        entry.retriedFullTree = !!s.retriedFullTree
        entry.sentChars = s.sentChars || 0
        entry.calls = s.calls || 0
        entry.usage = s.usage || {}
        entry.suggestion = {
          title: s.title || '',
          authors: s.authors || '',
          year: s.year || '',
          venue: s.venue || '',
          doi: s.doi || '',
        }
        return
      }
      const res = await callWorker('classify', {
        uid,
        primary: s.primary,
        tags: s.tags,
        title: s.title,
        authors: s.authors,
        year: s.year,
        venue: s.venue,
        doi: s.doi,
      }, 300000)
      entry.status = 'done'
      entry.primary = s.primary
      entry.title = s.title || entry.title
      entry.reason = s.reason
      entry.tags = s.tags
      entry.usedCandidates = !!s.usedCandidates
      entry.retriedFullTree = !!s.retriedFullTree
      entry.sentChars = s.sentChars || 0
      entry.calls = s.calls || 0
      entry.usage = s.usage || {}
      entry.folder = res && res.folder ? res.folder : ''
    } catch (e) {
      if (e && e.cancelled) {
        entry.status = 'skipped'
        entry.error = '已取消'
      } else {
        entry.status = 'failed'
        entry.error = String((e && e.message) || e)
      }
    } finally {
      job.processed++
    }
  }

  async function finalizeBatchJob(job, uids) {
    job.phase = 'finalizing'
    try { job.state = await callWorker('get_state', {}, 60000) } catch (e) { log('final state refresh failed:', (e && e.message) || e) }
    if (uids && uids.length) scheduleFulltext(uids)
    finishJob(job, job.cancelRequested ? 'canceled' : 'done')
  }

  // beta.11: heavy calls (scan/extract) run on the background worker so the
  // interactive worker stays free for the UI; scans no longer block get_state.
  async function runScanJob(job, autoClassify) {
    try {
      job.phase = 'scanning'
      const before = await callWorker('list_papers', { status: 'inbox', limit: 100000 }, 60000, null, { background: true })
      const beforeUids = new Set((before.papers || []).map((p) => p.uid))
      const scan = await callWorker('scan_inbox', {}, 900000, null, { background: true })
      job.scan = scan
      if (scan && scan.ok === false) {
        job.warnings.push('扫描部分失败：' + String((scan.errors || []).join('; ')).slice(0, 500))
      }
      const after = await callWorker('list_papers', { status: 'inbox', limit: 100000 }, 60000, null, { background: true })
      const fresh = (after.papers || []).filter((p) => !beforeUids.has(p.uid))
      job.total = fresh.length
      job.results = fresh.map((p) => ({ uid: p.uid, title: p.title || '', status: 'pending' }))
      const uids = fresh.map((p) => p.uid)
      if (autoClassify) {
        job.phase = 'classifying'
        await runPool(fresh, CLASSIFY_CONCURRENCY, (p) => classifyOnePaper(job, p), () => job.cancelRequested)
        for (const r of job.results) {
          if (r.status === 'pending' || r.status === 'classifying') {
            r.status = 'skipped'
            if (!r.error) r.error = '已取消'
          }
        }
      } else {
        job.phase = 'scanning'
        for (const r of job.results) r.status = 'scanned'
      }
      await finalizeBatchJob(job, uids)
    } catch (e) {
      job.errors.push(String((e && e.message) || e))
      try { job.state = await callWorker('get_state', {}, 60000) } catch { /* ignore */ }
      finishJob(job, 'failed')
    }
  }

  async function runUploadClassifyJob(job, files, autoClassify) {
    try {
      job.phase = 'uploading'
      const up = await callWorker('write_upload_files', { files }, 600000, null, { background: true })
      job.uploaded = up.written || []
      for (const e of up.errors || []) job.errors.push(e)
      await runScanJob(job, autoClassify)
    } catch (e) {
      job.errors.push(String((e && e.message) || e))
      try { job.state = await callWorker('get_state', {}, 60000) } catch { /* ignore */ }
      finishJob(job, 'failed')
    }
  }

  async function runClassifyUidsJob(job, uids) {
    try {
      job.phase = 'classifying'
      const list = await callWorker('list_papers', { limit: 5000 }, 60000)
      const byUid = new Map((list.papers || []).map((p) => [p.uid, p]))
      job.total = uids.length
      job.results = uids.map((uid) => ({
        uid,
        title: (byUid.get(uid) || {}).title || '',
        status: 'pending',
      }))
      const items = uids.map((uid) => byUid.get(uid) || { uid, title: '' })
      await runPool(items, CLASSIFY_CONCURRENCY, (p) => classifyOnePaper(job, p), () => job.cancelRequested)
      for (const r of job.results) {
        if (r.status === 'pending' || r.status === 'classifying') {
          r.status = 'skipped'
          if (!r.error) r.error = '已取消'
        }
      }
      await finalizeBatchJob(job, uids)
    } catch (e) {
      job.errors.push(String((e && e.message) || e))
      try { job.state = await callWorker('get_state', {}, 60000) } catch { /* ignore */ }
      finishJob(job, 'failed')
    }
  }

  function startUploadClassify(args) {
    const files = Array.isArray(args.files) ? args.files : []
    if (!files.length) throw new Error('没有收到文件')
    const autoClassify = args.autoClassify !== false
    const job = makeJob('upload', { autoClassify })
    runUploadClassifyJob(job, files, autoClassify)
    return { jobId: job.id }
  }

  // beta.11: chunked-upload entry — the client writes files in small batches
  // via write_upload_files, then starts one scan(+classify) job here.
  function startScanClassify(args) {
    const autoClassify = args.autoClassify !== false
    const job = makeJob('scan', { autoClassify })
    runScanJob(job, autoClassify)
    return { jobId: job.id }
  }

  function startClassifyBatch(args) {
    const uids = (Array.isArray(args.uids) ? args.uids : []).map((u) => String(u || '').trim()).filter(Boolean)
    if (!uids.length) throw new Error('没有要归类的论文')
    const job = makeJob('classify')
    runClassifyUidsJob(job, uids)
    return { jobId: job.id }
  }

  function getJob(args) {
    const job = jobs.get(String(args.id || ''))
    if (!job) throw new Error('任务不存在或已过期')
    return jobSnapshot(job)
  }

  function cancelJob(args) {
    const job = jobs.get(String(args.id || ''))
    if (!job) throw new Error('任务不存在或已过期')
    job.cancelRequested = true
    try { job.controller.abort() } catch { /* ignore */ }
    return { ok: true, id: job.id }
  }

  async function uploadAndAutoClassify(args) {
    const job = makeJob('upload', { autoClassify: true })
    await runUploadClassifyJob(job, Array.isArray(args.files) ? args.files : [], true)
    return {
      uploaded: job.uploaded || [],
      errors: job.errors || [],
      scan: job.scan || {},
      results: job.results.map((r) => ({
        uid: r.uid, title: r.title, primary: r.primary || '', reason: r.reason || '',
        folder: r.folder || '', ok: r.status === 'done', error: r.error || '',
      })),
      state: job.state,
    }
  }

  function pickReadingPages(pages, question, maxChars = 20000) {
    const q = String(question || '').toLowerCase()
    const grams = new Set()
    for (let i = 0; i < q.length - 1; i++) {
      const g = q.slice(i, i + 2).replace(/\s+/g, '')
      if (g.length >= 2 && !/[，。、；：,.!?]/.test(g)) grams.add(g)
    }
    const scored = (pages || []).map((p) => {
      const body = String(p.text || '').toLowerCase()
      let score = 0
      grams.forEach((g) => { if (body.includes(g)) score += 1 })
      return { page_no: p.page_no, text: String(p.text || '').slice(0, 4000), score }
    })
    const first = scored.find((p) => p.page_no === 1)
    const rest = scored.filter((p) => p !== first).sort((a, b) => b.score - a.score || a.page_no - b.page_no)
    const chosen = []
    let size = 0
    for (const p of [first, ...rest].filter(Boolean)) {
      const len = p.text.length
      if (size + len > maxChars && chosen.length) break
      chosen.push({ page_no: p.page_no, text: p.text })
      size += len
      if (size >= maxChars) break
    }
    return chosen.sort((a, b) => a.page_no - b.page_no)
  }

  // beta.10: 按章节标题与实验数据信号选页，覆盖 Methods / Results / Figure legends，
  // 不再只机械截取前 N 页（生物医学论文的分组、剂量、抗体货号与图注常在后半段）
  const SECTION_RE = /\b(abstract|methods?|materials?\s+and\s+methods?|results?|discussion|figure\s+legends?|supplementary)\b|实验方法|材料与方法|结果|图注/i
  const DATA_RE = /\b(n\s*=|mice|mouse|rats?|dose|mg\/kg|µg\/|μg\/|ug\/|antibody|cat#|rrid|anova|t-test|sem|sd|wild.?type|knockout|cohort|group|assay|elisa|facs|pcr|rna-seq|sequencing|figure|fig\.|table|p\s*[<>=])\b/i
  const DATA_GLOBAL_RE = new RegExp(DATA_RE.source, 'gi')

  function buildReadingExcerpt(pages, { maxPages = 8, maxChars = 18000, maxPerPage = 2200 } = {}) {
    const scored = (pages || []).map((p) => {
      const text = String(p.text || '')
      const head = text.slice(0, 600)
      let score = 0
      if (SECTION_RE.test(head)) score += 4
      else if (SECTION_RE.test(text)) score += 2
      const hits = (text.match(DATA_GLOBAL_RE) || []).length
      score += Math.min(8, hits)
      if (/\b(?:figure|fig\.|table)\s*\d/i.test(text)) score += 2
      return { page_no: Number(p.page_no) || 1, text, score }
    })
    const first = scored.find((p) => p.page_no === 1)
    const rest = scored.filter((p) => p !== first)
      .sort((a, b) => b.score - a.score || a.page_no - b.page_no)
    const chosen = []
    let size = 0
    for (const p of [first, ...rest].filter(Boolean)) {
      if (chosen.length >= maxPages || size >= maxChars) break
      const slice = p.text.slice(0, maxPerPage)
      if (!slice.trim()) continue
      chosen.push({ page_no: p.page_no, text: slice })
      size += slice.length
    }
    return chosen.sort((a, b) => a.page_no - b.page_no)
      .map((p) => `[第${p.page_no}页] ${p.text}`)
  }

  async function getReading(args) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    const entry = loadReadingUid(uid)
    const note = await callWorker('get_note', { uid }, 60000)
    const manualWorth = ['high', 'medium', 'low'].includes(entry.worth_override) ? entry.worth_override : ''
    const summary = entry.summary
      ? { ...entry.summary, ...(manualWorth ? { worth: manualWorth, aiWorth: entry.summary.worth, worthManual: true } : {}) }
      : (manualWorth ? { worth: manualWorth, aiWorth: '', worthManual: true } : null)
    return {
      uid,
      reading: {
        status: entry.status || '',
        page: entry.page || 1,
        structured: entry.structured || {},
        excerpts: entry.excerpts || [],
        custom_notes: entry.custom_notes || [],
        pinned_translations: entry.pinned_translations || [],
        summary,
        worth_override: manualWorth,
        updated_at: entry.updated_at || '',
      },
      note: note.note || '',
    }
  }

  async function saveReading(args) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    let worthOverrideStatus = undefined
    if (args.worth_override !== undefined) {
      const w = args.worth_override
      if (w === null || w === '' || w === 'auto') worthOverrideStatus = ''
      else if (['high', 'medium', 'low'].includes(String(w))) worthOverrideStatus = String(w)
      else throw new Error('价值评级不合法：' + String(w))
    }
    if (args.status !== undefined && args.status !== null && args.status !== '') {
      const status = String(args.status)
      if (!VALID_READ_STATUS.has(status)) throw new Error('阅读状态不合法：' + status)
      // DB write outside the file lock: reading state itself is guarded below.
      await callWorker('update', { uid, read_status: status }, 120000)
    }
    const next = await saveReadingUid(uid, async (prev) => {
      const entry = { ...prev }
      if (args.status !== undefined && args.status !== null && args.status !== '') {
        entry.status = String(args.status)
      }
      if (args.page !== undefined && args.page !== null) {
        entry.page = Math.max(1, parseInt(args.page, 10) || 1)
      }
      if (args.structured && typeof args.structured === 'object') {
        entry.structured = { ...(prev.structured || {}) }
        for (const [key] of STRUCTURED_FIELDS) {
          if (args.structured[key] !== undefined) {
            entry.structured[key] = String(args.structured[key] || '').slice(0, 20000)
          }
        }
      }
      if (Array.isArray(args.excerpts)) {
        entry.excerpts = args.excerpts.slice(0, 200).map((e) => ({
          id: String((e && e.id) || Date.now() + '-' + Math.random().toString(36).slice(2, 8)),
          page: Math.max(1, parseInt(e && e.page, 10) || 1),
          quote: String((e && e.quote) || '').slice(0, 4000),
          comment: String((e && e.comment) || '').slice(0, 2000),
          created_at: String((e && e.created_at) || new Date().toISOString()),
        })).filter((e) => e.quote || e.comment)
      }
      if (Array.isArray(args.custom_notes)) entry.custom_notes = normalizeCustomNotes(args.custom_notes)
      if (Array.isArray(args.pinned_translations)) entry.pinned_translations = normalizePinnedTranslations(args.pinned_translations)
      if (args.summary !== undefined) entry.summary = args.summary
      if (worthOverrideStatus !== undefined) {
        if (worthOverrideStatus) entry.worth_override = worthOverrideStatus
        else delete entry.worth_override
      }
      entry.updated_at = new Date().toISOString()
      return entry
    })
    if ((args.structured || args.custom_notes || args.pinned_translations) && args.syncNote !== false) {
      try {
        await callWorker('save_note', { uid, text: structuredToMarkdown(next.structured, next.excerpts, next) }, 120000)
      } catch { /* note sync is best-effort */ }
    }
    return { uid, reading: { ...next, worth_override: next.worth_override || '' } }
  }

  async function getReadingList() {
    // beta.11: get_state no longer carries papers, so load the flat list.
    const list = await callWorker('list_papers', { limit: 100000 }, 120000)
    const all = loadReadingAll()
    const active = ['skimming', 'close_reading']
    const out = (list.papers || []).filter((p) => {
      const r = all[p.uid]
      return (r && r.status && active.includes(r.status)) || active.includes(p.read_status)
    }).map((p) => {
      const r = all[p.uid] || {}
      return {
        ...p,
        reading_status: r.status || p.read_status || 'unread',
        reading_page: r.page || 1,
        reading_updated_at: r.updated_at || '',
      }
    }).sort((a, b) => String(b.reading_updated_at || '').localeCompare(String(a.reading_updated_at || '')))
    return { papers: out, total: out.length }
  }

  // beta.10: 速读卡价值判断索引，供主菜单角标与「高价值待读」筛选使用
  // beta.11: TTL cache — reading files are per-uid now, scanning thousands of
  // files on every panel refresh is wasteful; saveReadingUid invalidates.
  let summariesCache = { at: 0, byUid: {} }
  function getReadingSummaries() {
    const now = Date.now()
    if (now - summariesCache.at < 10000) {
      return { byUid: summariesCache.byUid, total: Object.keys(summariesCache.byUid).length }
    }
    const all = loadReadingAll()
    const byUid = {}
    for (const [uid, entry] of Object.entries(all || {})) {
      const s = entry && entry.summary
      const manual = entry && ['high', 'medium', 'low'].includes(entry.worth_override) ? entry.worth_override : ''
      const aiWorth = s && s.worth ? s.worth : ''
      if (!aiWorth && !manual) continue
      byUid[uid] = {
        worth: manual || aiWorth,
        aiWorth,
        worthManual: !!manual,
        verdict: String((s && s.verdict) || '').slice(0, 160),
        key_points: Array.isArray(s && s.key_points) ? s.key_points.slice(0, 3).map(String) : [],
      }
    }
    summariesCache = { at: now, byUid }
    return { byUid, total: Object.keys(byUid).length }
  }

  // beta.10: 缩写 ↔ 全称别名检索（内置术语表，离线生成并传给 worker 扩展 FTS 查询）
  let searchAliasesCache = null
  function buildSearchAliases() {
    if (searchAliasesCache) return searchAliasesCache
    const STOP = new Set(['the', 'of', 'and', 'for', 'in', 'to', 'with', 'a', 'an', 'or', 'by', 'on', 'at'])
    const map = {}
    const add = (a, b) => {
      const ka = String(a || '').trim().toLowerCase()
      const kb = String(b || '').trim().toLowerCase()
      if (!ka || !kb || ka === kb || ka.length < 2 || kb.length < 3) return
      if (!map[ka]) map[ka] = new Set()
      if (!map[kb]) map[kb] = new Set()
      map[ka].add(kb)
      map[kb].add(ka)
    }
    for (const [abbr, entry] of Object.entries(BUILTIN_GLOSSARY || {})) {
      const full = Array.isArray(entry) ? String(entry[0] || '') : String(entry || '')
      add(abbr, full.replace(/\(.*?\)/g, '').trim())
      for (const p of full.match(/\(([^)]{2,24})\)/g) || []) add(abbr, p.slice(1, -1))
    }
    ;[['PF4', 'CXCL4'], ['KL', 'KLOTHO']].forEach(([a, b]) => add(a, b))
    const out = {}
    for (const [k, v] of Object.entries(map)) {
      const list = Array.from(v).filter((x) => {
        const words = x.split(/[\s/\-]+/).filter(Boolean)
        return words.length <= 4 && !words.every((w) => STOP.has(w))
      }).slice(0, 4)
      if (list.length) out[k] = list
    }
    searchAliasesCache = out
    return out
  }

  // ---------------------------------------------------------- AI helpers
  const TRANSLATE_SYSTEM = '把下面论文英文准确、通顺地译成中文，保留段落结构、数字、统计符号与引用序号；只输出译文，不要解释。'

  function pagesUsedFromText(text) {
    return [...new Set((String(text || '').match(/\[p\.(\d+)\]/gi) || [])
      .map((s) => parseInt(s.replace(/\D/g, ''), 10)))].filter(Boolean)
  }

  function sseStart(res) {
    if (!res || res.writableEnded || res.destroyed) return false
    res.statusCode = 200
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8')
    res.setHeader('Cache-Control', 'no-cache, no-transform')
    res.setHeader('Connection', 'keep-alive')
    res.setHeader('X-Accel-Buffering', 'no')
    if (typeof res.flushHeaders === 'function') res.flushHeaders()
    return true
  }

  function sseSend(res, payload) {
    if (!res || res.writableEnded || res.destroyed) return false
    try {
      res.write('data: ' + JSON.stringify(payload) + '\n\n')
      return true
    } catch { return false }
  }

  function sseHeartbeat(res) {
    const timer = setInterval(() => {
      if (!res || res.writableEnded || res.destroyed) { clearInterval(timer); return }
      try { res.write(': ping\n\n') } catch { clearInterval(timer) }
    }, 15000)
    if (timer && typeof timer.unref === 'function') timer.unref()
    return () => clearInterval(timer)
  }

  function aiModelId(route) {
    return `${route.provider}/${route.model}`
  }

  async function aiCacheGet(scope, textHash, mode, route) {
    if (!textHash) return null
    try {
      const r = await callWorker('ai_cache_get', {
        scope, text_hash: textHash, mode, model_id: aiModelId(route),
      }, 30000)
      return r && r.hit && r.item ? r.item : null
    } catch (err) {
      log('ai cache get failed:', (err && err.message) || err)
      return null
    }
  }

  async function aiCachePut(scope, textHash, mode, route, value, meta) {
    if (!textHash || !String(value || '').trim()) return
    try {
      await callWorker('ai_cache_put', {
        scope, text_hash: textHash, mode, model_id: aiModelId(route),
        value: String(value), meta_json: JSON.stringify(meta || {}),
      }, 30000)
    } catch (err) {
      log('ai cache put failed:', (err && err.message) || err)
    }
  }

  // --------------------------------------------------------------- summary
  async function aiReadSummary(args, meta = {}) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    const signal = meta && meta.signal
    await callWorker('ensure_fulltext', { uid, max_pages: 32 }, 180000).catch(() => {})
    const ctxData = await callWorker('get_reading_context', {
      uid, include_related: false, max_pages: 32,
    }, 60000)
    const paper = ctxData.paper || {}
    const abstract = String(ctxData.abstract || paper.abstract || '')
    const pageTexts = buildReadingExcerpt(ctxData.pages, { maxPages: 5, maxChars: 11000, maxPerPage: 2200 })
    const system = [
      '你是个人论文精读台的阅读助手。请基于给定论文元数据与正文，生成一份简洁、可执行的「速读卡」，帮助用户判断是否需要投入时间精读。',
      '规则：不要编造正文没有的信息；不确定处写「未提及」；所有内容用中文；只输出一个完整、合法的 JSON 对象，不要 markdown 或额外解释。',
      '正文节选按章节与实验数据相关性挑选，页码可能不连续；method 与 findings 中涉及具体数字、实验分组或 Figure/Table 时须附 [p.页码] 锚点（页码取自节选的「[第X页]」标记）。',
      '篇幅：每个字符串字段不超过 120 字，key_points 固定 3 条且每条不超过 40 字，务必在回复结束前闭合 JSON。',
      '格式：{"question":"研究要解决什么问题","method":"核心方法/实验设计","findings":"主要发现（含关键数据）","limitations":"局限或值得怀疑之处","worth":"high|medium|low","verdict":"一句话值不值得精读及理由","key_points":["要点1","要点2","要点3"]}',
    ].join('\n')
    const user = [
      `标题：${paper.title || ''}`,
      `作者：${paper.authors || ''} · ${paper.year || ''} · ${paper.venue || ''}`,
      `DOI：${paper.doi || ''}`,
      `摘要：${abstract.slice(0, 2500)}`,
      '',
      '【正文节选】',
      pageTexts.join('\n') || '（暂无抽取正文）',
    ].join('\n')
    const r = await callLlmCore({ system, user }, 3200, {
      signal, tier: 'reading', feature: 'summary',
    })
    const text = r.text
    const parsed = parseJsonLoose(text)
    if (!parsed) throw new Error('AI 未返回有效速读卡：' + text.slice(0, 240))
    const summary = {
      question: String(parsed.question || ''),
      method: String(parsed.method || ''),
      findings: String(parsed.findings || ''),
      limitations: String(parsed.limitations || ''),
      worth: ['high', 'medium', 'low'].includes(parsed.worth) ? parsed.worth : 'medium',
      verdict: String(parsed.verdict || ''),
      key_points: Array.isArray(parsed.key_points) ? parsed.key_points.map(String).slice(0, 6) : [],
      provider: r.provider, model: r.model,
    }
    // beta.10: 速读卡只作独立评估，不预填结构化笔记；
    // 避免 120 字草稿占位后导致「AI 生成结构化笔记」跳过这些字段
    // beta.11: merge under the per-uid lock instead of rewriting the whole
    // reading.json (which could clobber concurrent manual edits).
    await saveReadingUid(uid, (prev) => ({ ...prev, summary, updated_at: new Date().toISOString() }))
    return { uid, summary, provider: r.provider, model: r.model, usage: r.usage }
  }

  // ------------------------------------------------------------- ask/explain
  async function prepareAsk(args) {
    const uid = String(args.uid || '').trim()
    const question = String(args.question || '').trim()
    if (!uid || !question) throw new Error('请填写要提问的内容')
    const mode = String(args.mode || 'ask')
    const ctxData = await callWorker('get_reading_context', { uid, include_related: false }, 60000)
    const paper = ctxData.paper || {}
    const abstract = String(ctxData.abstract || paper.abstract || '')
    const chosen = pickReadingPages(ctxData.pages, question + ' ' + String(args.excerpt || ''))
    if (!chosen.length) throw new Error('这篇论文还没有抽取正文，无法基于全文回答')
    const instruction = mode === 'explain'
      ? '请把指定术语、句子、图表或段落用通俗中文解释清楚，并结合论文上下文说明它为什么重要。'
      : '请严格基于给出的论文正文回答问题，不要臆测正文以外的事实。'
    // Fixed rules + stable paper metadata go in GenerateOptions.system so
    // repeated questions about the same paper share a cacheable prefix.
    const system = [
      '你是个人论文精读台的全文问答助手。',
      instruction,
      '回答要求：中文、结构清晰、尽量简洁；每个关键论断后用 [p.页码] 标注依据（页码对应下方【正文】的「第N页」）；若正文中找不到依据，明确说明「正文中未找到」。',
      '',
      '【当前论文元信息（固定上下文）】',
      `标题：${paper.title || ''}`,
      `作者：${paper.authors || ''} · ${paper.year || ''} · ${paper.venue || ''}`,
      `DOI：${paper.doi || ''}`,
      abstract ? `摘要：${abstract.slice(0, 1500)}` : '',
    ].filter(Boolean).join('\n')
    const user = [
      `问题：${question}`,
      args.excerpt ? `用户选中的内容：${String(args.excerpt).slice(0, 1500)}` : '',
      '',
      '【正文（按页）】',
      chosen.map((p) => `[第${p.page_no}页]\n${p.text}`).join('\n\n'),
    ].filter(Boolean).join('\n')
    const tier = mode === 'explain' ? 'fast' : 'reading'
    const cacheHash = mode === 'explain'
      ? sha256Text([uid, mode, question, String(args.excerpt || '')].join('\n'))
      : ''
    return { uid, question, mode, tier, system, user, chosen, cacheHash }
  }

  async function readAskAnswer(prep, route, r) {
    const used = pagesUsedFromText(r.text)
    if (prep.mode === 'explain' && r.text && String(r.text).trim()) {
      await aiCachePut('explain', prep.cacheHash, 'explain', route,
        JSON.stringify({ answer: r.text, pages_used: used }), { provider: route.provider, model: route.model })
    }
    return { uid: prep.uid, answer: r.text, pages_used: used, provider: r.provider, model: r.model, usage: r.usage, cached: false }
  }

  async function aiReadAsk(args, meta = {}) {
    const prep = await prepareAsk(args)
    const signal = meta && meta.signal
    const route = await resolveModelRoute(prep.tier)
    if (prep.mode === 'explain') {
      const hit = await aiCacheGet('explain', prep.cacheHash, 'explain', route)
      if (hit) {
        let val = {}
        try { val = JSON.parse(hit.value) } catch { val = { answer: hit.value } }
        const answer = String(val.answer || '')
        if (answer) {
          const used = Array.isArray(val.pages_used) ? val.pages_used : pagesUsedFromText(answer)
          return { uid: prep.uid, answer, pages_used: used, provider: route.provider, model: route.model, usage: {}, cached: true }
        }
      }
    }
    const r = await callLlmCore({ system: prep.system, user: prep.user }, 2200, {
      signal, tier: prep.tier, feature: prep.mode === 'explain' ? 'explain' : 'ask', route,
    })
    return readAskAnswer(prep, route, r)
  }

  async function aiReadAskStream(args, meta = {}) {
    const res = meta && meta.res
    if (!res) throw new Error('流式路由缺少响应对象')
    const signal = meta && meta.signal
    sseStart(res)
    const stopHeartbeat = sseHeartbeat(res)
    try {
      const prep = await prepareAsk(args)
      if (signal && signal.aborted) throw cancelledError()
      const route = await resolveModelRoute(prep.tier)
      const feature = prep.mode === 'explain' ? 'explain' : 'ask'
      if (prep.mode === 'explain') {
        const hit = await aiCacheGet('explain', prep.cacheHash, 'explain', route)
        if (hit) {
          let val = {}
          try { val = JSON.parse(hit.value) } catch { val = { answer: hit.value } }
          const answer = String(val.answer || '')
          if (answer) {
            const used = Array.isArray(val.pages_used) ? val.pages_used : pagesUsedFromText(answer)
            sseSend(res, { type: 'meta', feature, provider: route.provider, model: route.model, cached: true })
            const data = { uid: prep.uid, answer, pages_used: used, provider: route.provider, model: route.model, usage: {}, cached: true }
            sseSend(res, { type: 'done', data })
            return data
          }
        }
      }
      sseSend(res, {
        type: 'meta', feature, provider: route.provider, model: route.model, cached: false,
        pages: prep.chosen.map((p) => p.page_no),
      })
      const r = await callLlmCore({ system: prep.system, user: prep.user }, 2200, {
        signal, tier: prep.tier, feature, route,
        onDelta: (text) => { sseSend(res, { type: 'delta', text }) },
      })
      if (signal && signal.aborted) throw cancelledError()
      const data = await readAskAnswer(prep, route, r)
      sseSend(res, { type: 'done', data })
      return data
    } finally {
      stopHeartbeat()
    }
  }

  // ------------------------------------------------------------ translation
  function splitTranslateChunks(text, maxChars) {
    const s = String(text || '').trim()
    if (!s) return []
    const paras = s.split(/\n+/).map((p) => p.trim()).filter(Boolean)
    const out = []
    let buf = ''
    for (const p of paras) {
      if (buf && buf.length + p.length + 1 > maxChars) {
        out.push(buf)
        buf = p
      } else {
        buf = buf ? buf + '\n' + p : p
      }
      while (buf.length > maxChars) {
        out.push(buf.slice(0, maxChars))
        buf = buf.slice(maxChars)
      }
    }
    if (buf) out.push(buf)
    return out
  }

  function translateMaxTokens(text) {
    return Math.max(900, Math.min(3600, Math.round(String(text || '').length * 1.3)))
  }

  async function buildTranslatePlan(args) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    const mode = String(args.mode || 'page')
    const page = Math.max(1, parseInt(args.page, 10) || 1)
    const columns = Array.isArray(args.columns) ? args.columns.map((c) => String(c || '').trim()) : []
    const segments = Array.isArray(args.segments)
      ? args.segments.filter((s) => String((s && s.text) || '').trim())
      : []
    if (mode === 'page' && segments.length) {
      const chunks = []
      segments.forEach((seg, idx) => {
        for (const part of splitTranslateChunks(String(seg.text || '').slice(0, 12000), 1800)) {
          chunks.push({ group: 'seg', segIndex: idx, text: part })
        }
      })
      const assemble = (texts) => {
        const bySeg = []
        chunks.forEach((c, i) => {
          if (!bySeg[c.segIndex]) bySeg[c.segIndex] = []
          bySeg[c.segIndex].push(texts[i] || '')
        })
        return bySeg.map((arr, idx) => '[段' + (idx + 1) + ']\n' + arr.join('\n')).join('\n')
      }
      return {
        uid, mode, page, chunks, assemble,
        cacheSource: JSON.stringify({ mode: 'segments', page, segments: segments.map((s) => String(s.text || '').slice(0, 12000)) }),
      }
    }
    if (columns.length >= 2 && columns.some(Boolean)) {
      const chunks = []
      for (const part of splitTranslateChunks(columns[0].slice(0, 12000), 2600)) {
        chunks.push({ group: 'left', text: part })
      }
      for (const part of splitTranslateChunks(columns[1].slice(0, 12000), 2600)) {
        chunks.push({ group: 'right', text: part })
      }
      const assemble = (texts) => {
        const left = [], right = []
        chunks.forEach((c, i) => { (c.group === 'left' ? left : right).push(texts[i] || '') })
        return '[左栏]\n' + left.join('\n') + '\n[右栏]\n' + right.join('\n')
      }
      return {
        uid, mode, page, chunks, assemble,
        cacheSource: JSON.stringify({ mode: 'columns', page, columns: columns.map((c) => c.slice(0, 12000)) }),
      }
    }
    let source = String(args.text || '').trim()
    if (mode === 'page' && !source && !columns.length) {
      const ctxData = await callWorker('get_reading_context', {
        uid, include_related: false, page_from: page, page_to: page,
      }, 60000)
      const target = (ctxData.pages || []).find((p) => Number(p.page_no) === page)
      if (!target || !String(target.text || '').trim()) {
        throw new Error('第 ' + page + ' 页没有可翻译的正文，请换一页或粘贴英文片段')
      }
      source = String(target.text).slice(0, 6000)
    }
    const single = (columns[0] || source).slice(0, 6000)
    if (!single.trim()) throw new Error('没有可翻译的内容')
    const chunks = splitTranslateChunks(single, 2400).map((text) => ({ group: 'single', text }))
    const assemble = (texts) => texts.join('\n')
    return { uid, mode, page, chunks, assemble, cacheSource: single }
  }

  async function executeTranslate(args, meta = {}) {
    const stream = meta.stream === true
    const res = meta.res
    const outerSignal = meta.signal
    const plan = await buildTranslatePlan(args)
    if (!plan.chunks.length) throw new Error('没有可翻译的内容')
    const route = await resolveModelRoute('fast')
    const textHash = sha256Text(plan.cacheSource)
    const hit = await aiCacheGet('translate', textHash, plan.mode, route)
    if (hit) {
      let translation = ''
      try { translation = JSON.parse(hit.value).translation || '' } catch { translation = hit.value || '' }
      if (String(translation).trim()) {
        const cachedResult = {
          uid: plan.uid, mode: plan.mode, page: plan.page, translation,
          provider: route.provider, model: route.model, usage: {}, cached: true,
        }
        if (stream) {
          sseSend(res, {
            type: 'meta', feature: 'translate', provider: route.provider, model: route.model,
            cached: true, mode: plan.mode, page: plan.page, chunks: plan.chunks.length,
          })
          sseSend(res, { type: 'done', data: cachedResult })
        }
        return cachedResult
      }
    }
    if (outerSignal && outerSignal.aborted) throw cancelledError()
    const ac = new AbortController()
    const onOuterAbort = () => ac.abort()
    if (outerSignal) {
      if (outerSignal.aborted) ac.abort()
      else outerSignal.addEventListener('abort', onOuterAbort, { once: true })
    }
    const totalUsage = {}
    const callChunk = async (chunk, onDelta) => {
      const r = await callLlmCore({ system: TRANSLATE_SYSTEM, user: chunk.text }, translateMaxTokens(chunk.text), {
        signal: ac.signal, tier: 'fast', feature: 'translate', route, onDelta,
      })
      addUsage(totalUsage, r.usage)
      return String(r.text || '').trim()
    }
    try {
      const provider = route.provider
      const model = route.model
      if (stream) {
        sseSend(res, {
          type: 'meta', feature: 'translate', provider, model, cached: false,
          mode: plan.mode, page: plan.page, chunks: plan.chunks.length,
        })
      }
      let texts
      if (plan.chunks.length === 1) {
        texts = [await callChunk(plan.chunks[0],
          stream ? (t) => { sseSend(res, { type: 'delta', text: t }) } : undefined)]
      } else {
        texts = new Array(plan.chunks.length)
        let nextEmit = 0
        const emitReady = () => {
          while (nextEmit < plan.chunks.length && texts[nextEmit] !== undefined) {
            if (stream) sseSend(res, {
              type: 'chunk', index: nextEmit, total: plan.chunks.length, text: texts[nextEmit],
            })
            nextEmit++
          }
        }
        try {
          await runPool(plan.chunks, 4, async (chunk, idx) => {
            texts[idx] = await callChunk(chunk, undefined)
            emitReady()
          }, () => ac.signal.aborted)
        } catch (err) {
          ac.abort()
          throw err
        }
        if (ac.signal.aborted) throw cancelledError()
      }
      if (ac.signal.aborted) throw cancelledError()
      const translation = plan.assemble(texts)
      if (!String(translation).trim()) throw new Error('AI 返回了空译文')
      const result = {
        uid: plan.uid, mode: plan.mode, page: plan.page, translation,
        provider, model, usage: totalUsage, cached: false,
      }
      await aiCachePut('translate', textHash, plan.mode, route,
        JSON.stringify({ translation }), { provider, model, mode: plan.mode, page: plan.page })
      if (stream) sseSend(res, { type: 'done', data: result })
      return result
    } finally {
      if (outerSignal) outerSignal.removeEventListener('abort', onOuterAbort)
    }
  }

  async function aiTranslate(args, meta = {}) {
    return executeTranslate(args, { ...(meta || {}), stream: false, res: null })
  }

  async function aiTranslateStream(args, meta = {}) {
    const res = meta && meta.res
    if (!res) throw new Error('流式路由缺少响应对象')
    sseStart(res)
    const stopHeartbeat = sseHeartbeat(res)
    try {
      return await executeTranslate(args, { ...meta, stream: true, res })
    } finally {
      stopHeartbeat()
    }
  }

  // ------------------------------------------------------------------ notes
  async function aiReadNotes(args, meta = {}) {
    const uid = String(args.uid || '').trim()
    if (!uid) throw new Error('缺少论文编号 uid')
    const overwrite = args.overwrite === true
    const signal = meta && meta.signal
    const prev = loadReadingUid(uid)
    const existing = prev.structured || {}
    if (!overwrite) {
      const missing = STRUCTURED_FIELDS.filter(([key]) => !String(existing[key] || '').trim())
      if (!missing.length) {
        return {
          uid, structured: { ...existing }, filled: [], skipped: true,
          message: '6 个结构化字段都已有内容，未调用 AI；如需重写请使用覆盖模式。',
          provider: '', model: '', usage: {},
        }
      }
    }
    await callWorker('ensure_fulltext', { uid, max_pages: 32 }, 180000).catch(() => {})
    const ctxData = await callWorker('get_reading_context', {
      uid, include_related: false, max_pages: 32,
    }, 60000)
    const paper = ctxData.paper || {}
    const abstract = String(ctxData.abstract || paper.abstract || '')
    const pageTexts = buildReadingExcerpt(ctxData.pages, { maxPages: 8, maxChars: 17600, maxPerPage: 2200 })
    if (!pageTexts.length && !abstract) {
      throw new Error('这篇论文还没有抽取正文，无法生成结构化笔记')
    }
    const system = [
      '你是科研论文精读助手。请基于给定元数据与正文，生成一份可直接用于科研复现与引用的结构化笔记。',
      '正文节选按章节与实验数据相关性挑选（含 Methods / Results / Figure legends），页码可能不连续；data 与 conclusion 中每个具体数字、实验结果或 Figure/Table 必须附 [p.页码] 锚点，页码取自节选的「[第X页]」标记，无法定位时写 [p.?]。',
      '规则：不编造正文没有的信息；不确定处写「未提及」；所有内容用中文；每个字段不超过 220 字；只输出一个完整合法的 JSON 对象，不要 markdown 或额外解释。',
      '格式：{"question":"研究问题","method":"方法设计/实验/模型/数据来源","data":"关键数据与图表结论（含数字、Figure/Table）","conclusion":"主要结论","limitations":"局限与疑问","use":"对我的用处（可迁移的方法、可对照的课题）"}',
    ].join('\n')
    const user = [
      `标题：${paper.title || ''}`,
      `作者：${paper.authors || ''} · ${paper.year || ''} · ${paper.venue || ''}`,
      `DOI：${paper.doi || ''}`,
      `摘要：${abstract.slice(0, 2000)}`,
      '',
      '【正文节选】',
      pageTexts.join('\n'),
    ].join('\n')
    const r = await callLlmCore({ system, user }, 3600, {
      signal, tier: 'reading', feature: 'notes',
    })
    const parsed = parseJsonLoose(r.text)
    if (!parsed) throw new Error('AI 未返回有效笔记：' + r.text.slice(0, 240))
    const filled = []
    for (const [key] of STRUCTURED_FIELDS) {
      const val = String(parsed[key] || '').trim()
      if (val && (overwrite || !String(existing[key] || '').trim())) filled.push(key)
    }
    if (!filled.length) throw new Error('AI 未产出可填入的笔记字段')
    // beta.11: recompute the merge under the per-uid lock so a concurrent
    // manual edit between the AI call and the write is never clobbered.
    const structured = await saveReadingUid(uid, (freshPrev) => {
      const freshStructured = { ...((freshPrev && freshPrev.structured) || {}) }
      for (const [key] of STRUCTURED_FIELDS) {
        const val = String(parsed[key] || '').trim()
        if (val && (overwrite || !String(freshStructured[key] || '').trim())) {
          freshStructured[key] = val
        }
      }
      return { ...freshPrev, structured: freshStructured, updated_at: new Date().toISOString() }
    })
    try {
      await callWorker('save_note', {
        uid, text: structuredToMarkdown(structured.structured, (structured.excerpts) || []),
      }, 120000)
    } catch { /* note sync is best-effort */ }
    return { uid, structured: structured.structured, filled, provider: r.provider, model: r.model, usage: r.usage, skipped: false }
  }

  // Glossary short explanations: generated once (offline dictionary first,
  // then a single batched fast-model call for leftovers) and persisted in
  // SQLite glossary_notes. Opening the dialog again never regenerates them.
  let glossaryFillInFlight = null
  let glossaryFillCooldownUntil = 0
  const glossaryLlmQueue = new Map()

  async function ensureGlossaryExplanations(terms) {
    const toPersist = []
    for (const x of terms) {
      if (x.explanation) continue
      const key = String(x.abbr || '').trim().toUpperCase()
      const builtin = BUILTIN_GLOSSARY[key]
      if (builtin) {
        if (!x.custom) x.full = builtin[0]
        x.explanation = builtin[1]
        x.note_source = 'auto'
        toPersist.push({ abbr: x.abbr, full: builtin[0], explanation: builtin[1], source: 'auto' })
      } else if (String(x.full || '').trim() && glossaryLlmQueue.size < 80) {
        glossaryLlmQueue.set(String(x.abbr), String(x.full).trim().slice(0, 120))
      }
    }
    if (toPersist.length) {
      try {
        await callWorker('save_glossary_notes', { items: toPersist }, 60000)
      } catch (err) { log('save builtin glossary notes failed:', (err && err.message) || err) }
    }
    if (!glossaryLlmQueue.size || Date.now() < glossaryFillCooldownUntil) return
    if (!glossaryFillInFlight) {
      glossaryFillInFlight = (async () => {
        while (glossaryLlmQueue.size && Date.now() >= glossaryFillCooldownUntil) {
          const batch = Array.from(glossaryLlmQueue.entries()).slice(0, 60)
          for (const [a] of batch) glossaryLlmQueue.delete(a)
          const system = '你是生物医学术语助手。根据用户给出的缩写与英文全称，为每一项写一句不超过 20 字的简短中文解释。每行只输出一条，格式为「缩写 | 中文解释」，不要输出编号、表格或其他文字。'
          const user = batch.map(([a, f]) => `${a} | ${f}`).join('\n')
          const r = await callLlmCore({ system, user }, 3200, {
            tier: 'fast', feature: 'glossary-explain', idleMs: 25000, totalMs: 50000,
          })
          const text = String(r.text || '')
          const items = []
          const m = text.trim().match(/\{[\s\S]*\}/)
          if (m) {
            try {
              const obj = JSON.parse(m[0])
              for (const [a] of batch) {
                const v = obj[a] || obj[a.toUpperCase()] || obj[a.toLowerCase()]
                if (typeof v === 'string' && v.trim()) {
                  items.push({ abbr: a, explanation: v.trim().slice(0, 120), source: 'auto' })
                }
              }
            } catch { /* fall through to line parser */ }
          }
          if (!items.length) {
            for (const line of text.split(/\r?\n/)) {
              const mm = line.match(/^\s*[-*]?\s*([A-Za-z0-9_/+.-]{2,24})\s*[:：|｜\t=-]\s*(.+?)\s*$/)
              if (!mm) continue
              if (!batch.some(([k]) => k.toLowerCase() === mm[1].toLowerCase())) continue
              const v = mm[2].replace(/^["'“”]+|["'“”]+$/g, '').trim()
              if (v) items.push({ abbr: mm[1], explanation: v.slice(0, 120), source: 'auto' })
            }
          }
          if (!items.length) throw new Error('术语解释返回格式不正确')
          await callWorker('save_glossary_notes', { items }, 60000)
          const byAbbr = new Map(items.map((i) => [i.abbr.toLowerCase(), i.explanation]))
          for (const x of terms) {
            if (!x.explanation && byAbbr.has(String(x.abbr).toLowerCase())) {
              x.explanation = byAbbr.get(String(x.abbr).toLowerCase())
              x.note_source = 'auto'
            }
          }
        }
      })().catch((err) => {
        glossaryFillCooldownUntil = Date.now() + 15000
        log('generate glossary explanations failed:', (err && err.message) || err)
      }).finally(() => { glossaryFillInFlight = null })
    }
    await glossaryFillInFlight
  }

  // ------------------------------------------------------------ runtime pack
  // Slim npm package: Python + ONNX runtime live in a GitHub Release asset
  // downloaded on demand into <dataDir>/_data/runtime/ (models stay optional).
  function dirSizeBytes(dir) {
    let total = 0
    try {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        let st
        try { st = statSync(p) } catch { continue }
        total += st.isDirectory() ? dirSizeBytes(p) : st.size
      }
    } catch { /* ignore */ }
    return total
  }
  function builtinRuntimeMirrors(primary) {
    const out = []
    const envMirrors = String(process.env.BIOLIT_RUNTIME_MIRRORS || '')
      .split(/[,;\n]/).map((x) => normalizeHttpUrl(x))
    for (const u of envMirrors) out.push(u)
    if (/^https?:\/\/github\.com\//i.test(primary)) {
      for (const prefix of ['https://ghfast.top/', 'https://ghproxy.net/']) {
        out.push(prefix + primary)
      }
    }
    return out
  }

  function runtimeSourceCandidates(args = {}) {
    const saved = loadSettings().runtimeSource || { url: '', mirrors: [] }
    const primary = normalizeHttpUrl(args.url) || normalizeHttpUrl(saved.url)
      || normalizeHttpUrl(process.env.BIOLIT_RUNTIME_URL) || DEFAULT_RUNTIME_URL
    const customMirrors = Array.isArray(args.mirrors) ? args.mirrors : saved.mirrors
    const list = []
    const seen = new Set()
    const push = (u) => {
      const n = normalizeHttpUrl(u)
      if (n && !seen.has(n)) { seen.add(n); list.push(n) }
    }
    push(primary)
    for (const m of customMirrors || []) push(m)
    for (const m of builtinRuntimeMirrors(primary)) push(m)
    return list
  }

  // Live progress for the single in-flight runtime download.  The client
  // polls runtime_status while download_runtime is awaited so the settings
  // dialog can show a real progress bar, current source and fallback state.
  let runtimeDownloadState = null
  function runtimeDownloadSnapshot() {
    if (!runtimeDownloadState) return null
    return { ...runtimeDownloadState, failures: [...(runtimeDownloadState.failures || [])] }
  }

  function runtimeStatus() {
    const base = runtimeBaseDir()
    const py = resolvePython()
    const onnxPath = join(base, 'vendor', 'runtime-1.31.1', 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs')
    let installedAt = ''
    try { installedAt = JSON.parse(readFileSync(join(base, '.installed.json'), 'utf8')).installedAt || '' } catch { /* ignore */ }
    const saved = loadSettings().runtimeSource || { url: '', mirrors: [] }
    const candidates = runtimeSourceCandidates()
    return {
      pythonReady: existsSync(py),
      pythonPath: py,
      onnxReady: existsSync(onnxPath) || existsSync(join(PACKAGE_DIR, 'vendor', 'runtime-1.31.1', 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs')),
      installed: existsSync(join(base, 'runtime', 'python', 'python.exe')) || existsSync(bundledPython),
      installedAt,
      sizeBytes: dirSizeBytes(base),
      downloadUrl: candidates[0] || DEFAULT_RUNTIME_URL,
      mirrorUrls: candidates.slice(1),
      customUrl: saved.url,
      customMirrors: [...(saved.mirrors || [])],
      sha256: DEFAULT_RUNTIME_SHA256,
      download: runtimeDownloadSnapshot(),
    }
  }
  function downloadToFile(url, dest, maxRedirects = 6, onProgress = null, expectedBytes = 0) {
    return new Promise((resolve, reject) => {
      let u
      try { u = new URL(url) } catch { return reject(new Error('运行时下载地址不合法')) }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return reject(new Error('运行时下载地址不合法'))
      const mod = u.protocol === 'https:' ? https : http
      const req = mod.get(u, { headers: { 'User-Agent': 'BioLit-DSH-Plugin' } }, (res) => {
        const code = res.statusCode || 0
        if (code >= 300 && code < 400 && res.headers.location) {
          res.resume()
          if (maxRedirects <= 0) return reject(new Error('运行时包重定向次数过多'))
          return resolve(downloadToFile(new URL(res.headers.location, u).href, dest, maxRedirects - 1, onProgress, expectedBytes))
        }
        if (code !== 200) {
          res.resume()
          return reject(new Error(`下载运行时包失败：HTTP ${code}`))
        }
        const hash = createHash('sha256')
        let bytes = 0
        const declared = Number(res.headers && res.headers['content-length'] || 0)
        const total = Number.isFinite(declared) && declared > 0 ? declared : expectedBytes
        let lastReport = 0
        if (typeof onProgress === 'function') onProgress({ received: 0, total })
        const tee = new Transform({
          transform(chunk, _enc, cb) {
            bytes += chunk.length
            hash.update(chunk)
            if (typeof onProgress === 'function' && (Date.now() - lastReport >= 150 || (total > 0 && bytes >= total))) {
              lastReport = Date.now()
              onProgress({ received: bytes, total })
            }
            cb(null, chunk)
          },
        })
        pipeline(res, tee, createWriteStream(dest)).then(
          () => {
            if (typeof onProgress === 'function') onProgress({ received: bytes, total })
            resolve({ bytes, sha256: hash.digest('hex') })
          },
          reject
        )
      })
      req.setTimeout(600000, () => req.destroy(new Error('下载运行时包超时')))
      req.on('error', reject)
    })
  }
  function shortSourceLabel(url) {
    try { const u = new URL(url); return u.host + u.pathname.slice(-40) } catch { return String(url).slice(0, 60) }
  }

  async function downloadRuntime(args = {}) {
    const candidates = runtimeSourceCandidates(args)
    const expectedSha = String(args.sha256 || process.env.BIOLIT_RUNTIME_SHA256 || DEFAULT_RUNTIME_SHA256).trim().toLowerCase()
    if (runtimeDownloadState && ['connecting', 'downloading', 'verifying', 'extracting'].includes(runtimeDownloadState.state)) {
      throw new Error('运行时正在下载，请稍候')
    }
    const expectedTotal = expectedSha === DEFAULT_RUNTIME_SHA256 ? DEFAULT_RUNTIME_BYTES : 0
    runtimeDownloadState = {
      state: 'connecting', received: 0, total: expectedTotal, percent: 0,
      sourceIndex: 1, sourceCount: candidates.length, sourceLabel: shortSourceLabel(candidates[0] || ''),
      failures: [], startedAt: Date.now(), updatedAt: Date.now(), error: '', lastError: '',
    }
    const base = runtimeBaseDir()
    mkdirSync(base, { recursive: true })
    const tmp = join(base, '.runtime-download.tgz')
    const failures = []
    try {
      let bytes = 0
      let got = ''
      let usedUrl = ''
      for (let ci = 0; ci < candidates.length; ci++) {
        const url = candidates[ci]
        Object.assign(runtimeDownloadState, {
          state: 'connecting', sourceIndex: ci + 1, sourceCount: candidates.length,
          sourceLabel: shortSourceLabel(url), received: 0, percent: 0, updatedAt: Date.now(),
        })
        try {
          const r = await downloadToFile(url, tmp, 6, (p) => {
            if (!runtimeDownloadState) return
            const total = p.total > 0 ? p.total : expectedTotal
            runtimeDownloadState.state = 'downloading'
            runtimeDownloadState.received = p.received
            runtimeDownloadState.total = total
            runtimeDownloadState.percent = total > 0 ? Math.min(100, Math.round(p.received * 1000 / total) / 10) : null
            runtimeDownloadState.updatedAt = Date.now()
          }, expectedTotal)
          Object.assign(runtimeDownloadState, {
            state: 'verifying', received: r.bytes, total: r.bytes, percent: 100, updatedAt: Date.now(),
          })
          if (expectedSha && r.sha256 !== expectedSha) {
            throw new Error(`sha256 校验失败（期望 ${expectedSha.slice(0, 12)}…，实际 ${r.sha256.slice(0, 12)}…）`)
          }
          bytes = r.bytes
          got = r.sha256
          usedUrl = url
          break
        } catch (err) {
          const failure = `${shortSourceLabel(url)}: ${(err && err.message) || String(err)}`
          failures.push(failure)
          Object.assign(runtimeDownloadState, {
            state: 'retrying', received: 0, total: expectedTotal, percent: 0,
            lastError: failure, failures: [...failures], updatedAt: Date.now(),
          })
        }
      }
      if (!usedUrl) {
        throw new Error('全部下载源均失败：' + failures.join('；').slice(0, 800))
      }
      Object.assign(runtimeDownloadState, {
        state: 'extracting', sourceLabel: shortSourceLabel(usedUrl), received: bytes, total: bytes, percent: 100, updatedAt: Date.now(),
      })
      const tarExe = process.platform === 'win32' && existsSync('C:\\Windows\\System32\\tar.exe')
        ? 'C:\\Windows\\System32\\tar.exe' : 'tar'
      await new Promise((ok, fail) => {
        const p = spawn(tarExe, ['-xzf', tmp, '-C', base], { windowsHide: true })
        let errText = ''
        if (p.stderr) p.stderr.on('data', (d) => { errText += String(d) })
        p.on('error', fail)
        p.on('close', (code) => code === 0 ? ok() : fail(new Error('tar 解压失败，退出码 ' + code + '：' + errText.slice(0, 300))))
      })
      writeFileSync(join(base, '.installed.json'), JSON.stringify({
        installedAt: new Date().toISOString(), url: usedUrl, sha256: got, bytes, failures,
      }))
      setRuntimeDir(base)
      Object.assign(runtimeDownloadState, { state: 'done', updatedAt: Date.now() })
      return { ok: true, ...runtimeStatus(), bytes, usedUrl, failures }
    } catch (err) {
      if (runtimeDownloadState) {
        Object.assign(runtimeDownloadState, {
          state: 'error', error: String((err && err.message) || err), updatedAt: Date.now(),
        })
      }
      throw err
    } finally {
      try { rmSync(tmp, { force: true }) } catch { /* ignore */ }
    }
  }

  const ROUTES = {
    get_reading: (args) => getReading(args),
    save_reading: (args) => saveReading(args),
    get_reading_list: () => getReadingList(),
    get_reading_summaries: () => getReadingSummaries(),
    get_reading_context: async (args) => {
      const uid = String((args && args.uid) || '').trim()
      if (uid) {
        try { await ensureFullTextNow(uid) } catch (err) { log('ensure fulltext failed:', (err && err.message) || err) }
      }
      return callWorker('get_reading_context', args, 60000)
    },
    ai_read_summary: (args, meta) => aiReadSummary(args, meta),
    ai_read_ask: (args, meta) => aiReadAsk(args, meta),
    ai_read_ask_stream: (args, meta) => aiReadAskStream(args, meta),
    ai_translate: (args, meta) => aiTranslate(args, meta),
    ai_translate_stream: (args, meta) => aiTranslateStream(args, meta),
    ai_read_notes: (args, meta) => aiReadNotes(args, meta),
    get_settings: () => publicSettings(),
    set_settings: (args) => {
      saveSettings(args || {})
      resetLeafVectorCache()
      resetModelCaches()
      return publicSettings()
    },
    get_llm_options: () => getLlmOptions(),
    get_embedding_status: async () => {
      const localModuleAvailable = await embedding.localModuleAvailable()
      const settings = loadSettings()
      const st = embedding.status()
      return {
        mode: settings.embedding.mode,
        localModuleAvailable,
        local: st.local,
        dataDir: currentDataDir,
      }
    },
    test_embedding: async (args) => {
      const ov = (args && args.embedding) || {}
      const emb = { ...ov }
      if (emb.apiKey && /^•+/.test(emb.apiKey)) delete emb.apiKey
      return embedding.test({ embedding: emb })
    },
    download_local_model: async (args) => {
      const ov = (args && args.embedding) || {}
      const emb = { ...ov }
      if (emb.apiKey && /^•+/.test(emb.apiKey)) delete emb.apiKey
      return embedding.downloadLocalModel({ embedding: emb })
    },
    remove_local_model: async () => {
      const r = await embedding.removeLocalModel()
      resetLeafVectorCache()
      return r
    },
    get_data_dir: () => dataDirInfo(),
    get_beta_info: () => ({
      version: BUNDLE_VERSION,
      platform: process.platform,
      dataDir: currentDataDir,
      python: resolvePython(),
      taxonomy,
    }),
    runtime_status: () => runtimeStatus(),
    download_runtime: (args) => downloadRuntime(args || {}),
    set_data_dir: (args) => setDataDir(args),
    reveal_folder: (args) => revealFolder(args),
    start_upload_classify: (args) => startUploadClassify(args || {}),
    // beta.11: client writes PDFs in ≤48MB chunks via this route before start_scan_classify.
    write_upload_files: (args) => callWorker('write_upload_files', args || {}, 600000, null, { background: true }),
    start_scan_classify: (args) => startScanClassify(args || {}),
    start_classify_batch: (args) => startClassifyBatch(args || {}),
    get_job: (args) => getJob(args || {}),
    cancel_job: (args) => cancelJob(args || {}),
    upload_and_auto_classify: (args) => uploadAndAutoClassify(args),
    get_state: (args) => callWorker('get_state', args, 60000),
    search_papers: (args) => callWorker('search_papers', { ...(args || {}), aliases: buildSearchAliases() }, 60000),
    export_citations: (args) => callWorker('export_citations', args, 60000),
    get_glossary: async (args) => {
      if (glossaryFillInFlight) await glossaryFillInFlight
      const r = await callWorker('get_glossary', args, 60000)
      const terms = r.terms || []
      if (terms.some((x) => !x.explanation)) {
        await ensureGlossaryExplanations(terms)
      }
      return r
    },
    save_glossary: (args) => callWorker('save_glossary', args, 60000),
    save_glossary_note: (args) => callWorker('save_glossary_notes', args, 60000),
    list_projects: (args) => callWorker('list_projects', args, 60000),
    create_project: (args) => callWorker('create_project', args, 60000),
    update_project: (args) => callWorker('update_project', args, 60000),
    delete_project: (args) => callWorker('delete_project', args, 60000),
    add_project_papers: (args) => callWorker('add_project_papers', args, 60000),
    remove_project_paper: (args) => callWorker('remove_project_paper', args, 60000),
    // beta.12: multi-user collaboration sync
    sync_status: () => syncEngine.status(),
    sync_health: (args) => syncEngine.health(args && args.serverUrl),
    sync_use_public_server: () => syncEngine.usePublicServer(),
    sync_login: (args) => syncEngine.login(args || {}),
    sync_logout: () => syncEngine.logout(),
    sync_create_project: (args) => syncEngine.createProject(args || {}),
    sync_join_project: (args) => syncEngine.joinProject(args || {}),
    sync_invite_info: (args) => syncEngine.inviteInfo(args || {}),
    sync_cloud_papers: (args) => syncEngine.cloudPapers(args || {}),
    sync_push_paper: (args) => syncEngine.pushPaper(args.localProjectId, args.uid),
    sync_pull_project: (args) => syncEngine.pullProject(args.localProjectId),
    sync_push_project: (args) => syncEngine.pushProject(args.localProjectId),
    sync_all: () => syncEngine.syncAll(),
    sync_set_auto: (args) => syncEngine.setAutoPull(Boolean(args && args.enabled)),
    sync_set_member_role: (args) => syncEngine.setMemberRole(args || {}),
    sync_remove_member: (args) => syncEngine.removeMember(args || {}),
    sync_regenerate_invite: (args) => syncEngine.regenerateInvite(args || {}),
    sync_comments: (args) => syncEngine.comments(args || {}),
    sync_add_comment: (args) => syncEngine.addComment(args || {}),
    sync_delete_comment: (args) => syncEngine.deleteComment(args || {}),
    sync_toggle_comment_like: (args) => syncEngine.toggleCommentLike(args || {}),
    sync_unlink_project: (args) => syncEngine.unlinkProject((args || {}).localProjectId),
    sync_prune_links: (args) => syncEngine.pruneLinks((args || {}).localProjectIds || []),
    list_papers: (args) => callWorker('list_papers', args, 60000),
    get_paper: (args) => callWorker('get_paper', args, 60000),
    get_ai_context: (args) => callWorker('get_ai_context', args, 60000),
    upload_pdfs: async (args) => {
      const res = await callWorker('upload_pdfs', args, 600000)
      const uids = ((res && res.scan && res.scan.events) || [])
        .filter((e) => e && e.paper_uid && (e.action === 'added' || e.action === 'refreshed'))
        .map((e) => e.paper_uid)
      if (uids.length) scheduleFulltext(uids)
      return res
    },
    ensure_fulltext: (args) => {
      const uid = String((args && args.uid) || '').trim()
      if (!uid) throw new Error('缺少论文编号 uid')
      return ensureFullTextNow(uid)
    },
    add_category: (args) => callWorker('add_category', args, 120000),
    classify: (args) => callWorker('classify', { ...args, tags: normalizeTags(args.tags) }, 300000),
    update: (args) => callWorker('update', { ...args, add_tags: normalizeTags(args.add_tags) }, 120000),
    delete_paper: async (args) => {
      const uid = String((args && args.uid) || '').trim()
      if (!uid) throw new Error('缺少论文编号 uid')
      const busy = [...jobs.values()].some((job) => !['done', 'failed', 'canceled'].includes(job.phase)
        && (job.results || []).some((r) => r.uid === uid && ['pending', 'classifying'].includes(r.status)))
      if (busy) throw new Error('这篇论文正在归类中，请等任务结束后再删除')
      return callWorker('delete_paper', { uid }, 120000)
    },
    get_note: (args) => callWorker('get_note', args, 60000),
    save_note: (args) => callWorker('save_note', args, 120000),
    ai_classify: (args, meta) => aiClassify(args, meta),
    ai_suggest_category: (args, meta) => aiSuggestCategory(args, meta),
    ai_add_category: (args) => aiAddCategory(args),
    open_paper: (args) => openPaperNative(args),
    get_reader_window_url: (args) => getReaderWindowUrl(args),
  }

  return ctx.inject(['connection', 'webServer'], (webCtx) => {
    webScope = webCtx
    return webCtx.effect(() => {
      const dispose = webCtx.webServer.register({
        kind: 'prefix',
        path: ROUTE_PREFIX,
        // Every library route (notes, PDFs, AI calls, file writes) is local-user
        // data: require an authenticated host Peer. DSH >= 0.3 uses the route's
        // `auth` policy (default 'required'); older hosts used
        // connection.requestRejection(req), which 0.3 removed.
        auth: 'required',
        handler: async (req, res) => {
          const ac = new AbortController()
          const onResClose = () => { if (!res.writableEnded) ac.abort() }
          res.on('close', onResClose)
          let activeMethod = ''
          let activeIsSse = false
          try {
            if (req.headers && req.headers.host) lastRequestHost = String(req.headers.host)
            const url = new URL(req.url || '/', 'http://localhost')
            const path = url.pathname
            if (!path.startsWith(ROUTE_PREFIX + '/')) {
              respond(res, 404, { error: 'not found' })
              return
            }
            const method = decodeURIComponent(path.slice(ROUTE_PREFIX.length + 1))
            activeMethod = method
            activeIsSse = method.endsWith('_stream')
            if (method.startsWith('vendor/')) {
              const name = method.slice(7)
              const isFont = /^standard_fonts\/[A-Za-z0-9_.-]+\.pfb$/.test(name)
              if (name !== 'pdf.min.js' && name !== 'pdf.worker.min.js' && !isFont) {
                respond(res, 404, { error: 'not found' })
                return
              }
              const file = join(PACKAGE_DIR, 'vendor', name)
              if (!existsSync(file)) {
                respond(res, 404, { error: 'not found' })
                return
              }
              const body = readFileSync(file)
              res.statusCode = 200
              res.setHeader('Content-Type', isFont ? 'application/octet-stream' : 'application/javascript; charset=utf-8')
              res.setHeader('Content-Length', String(body.length))
              res.setHeader('Cache-Control', 'public, max-age=86400')
              if (req.method === 'HEAD') { res.end(); return }
              res.end(body)
              return
            }
            if (method === 'pdf' || method.startsWith('pdf/')) {
              const uid = method.startsWith('pdf/') ? decodeURIComponent(method.slice(4)) : String(url.searchParams.get('uid') || '')
              const p = await callWorker('get_paper', { uid }, 30000)
              const pdf = p.paper
              if (!pdf.pdf_exists || !pdf.pdf_abs) {
                respond(res, 404, { error: 'PDF 文件不存在' })
                return
              }
              const abs = resolve(pdf.pdf_abs)
              if (!abs.startsWith(currentDataDir + '\\') && !abs.startsWith(currentDataDir + '/')) {
                respond(res, 403, { error: 'forbidden path' })
                return
              }
              const size = statSync(abs).size
              const filename = abs.split(/[\\/]/).pop() || 'paper.pdf'
              res.statusCode = 200
              res.setHeader('Content-Type', 'application/pdf')
              res.setHeader('Content-Length', String(size))
              res.setHeader('Content-Disposition', "inline; filename=\"paper.pdf\"; filename*=UTF-8''" + encodeURIComponent(filename))
              res.setHeader('Cache-Control', 'private, max-age=60')
              if (req.method === 'HEAD') { res.end(); return }
              const { createReadStream } = await import('node:fs')
              const stream = createReadStream(abs)
              stream.on('error', () => { if (!res.writableEnded) respond(res, 500, { error: 'read failed' }) })
              stream.pipe(res)
              return
            }
            if (method === 'read' || method.startsWith('read/')) {
              const uid = method.startsWith('read/')
                ? decodeURIComponent(method.slice(5)) : String(url.searchParams.get('uid') || '')
              const html = readFileSync(READER_HTML, 'utf8')
              res.statusCode = 200
              res.setHeader('Content-Type', 'text/html; charset=utf-8')
              res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate')
              res.setHeader('Pragma', 'no-cache')
              const theme = normalizeTheme(loadSettings().theme)
              res.end(html
                .replace('__INITIAL_UID__', JSON.stringify(uid).replace(/</g, '\\u003c'))
                .replace('__INITIAL_THEME__', theme)
                .replace('__INITIAL_THEME_CSS__', `<style id="biolit-theme">${themeCssReader()}</style>`))
              return
            }
            const fn = Object.hasOwn(ROUTES, method) ? ROUTES[method] : null
            if (!fn) {
              respond(res, 404, { error: `unknown method: ${method}` })
              return
            }
            let args = {}
            if (req.method === 'POST' || req.method === 'PUT') {
              const raw = await readBody(req, MAX_BODY)
              if (raw.length) {
                try { args = JSON.parse(raw) } catch {
                  respond(res, 400, { error: 'invalid JSON body' })
                  return
                }
              }
            }
            const result = await fn(args, { signal: ac.signal, res })
            if (activeIsSse) {
              if (!res.writableEnded) res.end()
              return
            }
            respond(res, 200, result)
          } catch (err) {
            if (err && err.cancelled) {
              if (!res.writableEnded) {
                if (res.headersSent) { try { res.end() } catch { /* ignore */ } }
                else respond(res, 499, { error: '已取消' })
              }
              return
            }
            if (res.headersSent) {
              if (!res.writableEnded) {
                if (activeIsSse) {
                  try {
                    res.write('data: ' + JSON.stringify({
                      type: 'error', message: (err && err.message) || String(err), cancelled: false,
                    }) + '\n\n')
                  } catch { /* ignore */ }
                }
                try { res.end() } catch { /* ignore */ }
              }
              return
            }
            const status = (err && err.status) || 500
            respond(res, status, { error: (err && err.message) || String(err) })
          } finally {
            res.off('close', onResClose)
          }
        },
      })
      // Background warmup: preload the bundled ONNX extractor and build/cache the
      // 204 leaf vectors before the first classification so it starts instantly.
      const warmupTimer = setTimeout(() => {
        ensureLeafVectors().catch((err) => log('embedding warmup skipped:', (err && err.message) || err))
      }, 1500)
      if (typeof warmupTimer.unref === 'function') warmupTimer.unref()
      // beta.12: resume background pull for already-linked projects on startup.
      syncEngine.ensureTimer()
      return () => {
        clearTimeout(warmupTimer)
        syncEngine.dispose()
        if (typeof dispose === 'function') dispose()
      }
    }, 'bio-library: webServer routes')
  })
}
