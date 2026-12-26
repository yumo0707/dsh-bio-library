/** Host-side embedding service for the optional semantic prefilter.
 *
 * Modes:
 *   - off:   no embedding at all (default)
 *   - byok:  any OpenAI-compatible /embeddings endpoint (base URL + key + model)
 *   - local: @huggingface/transformers (ONNX, no PyTorch) with a cached
 *            multilingual-e5-small q8 model under <dataDir>/_data/models/
 *
 * @huggingface/transformers is an optional dependency and is imported lazily;
 * when it is missing or the model cannot be loaded the caller degrades to
 * full-taxonomy classification automatically.
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGE_DIR = dirname(fileURLToPath(import.meta.url))
const VENDORED_RUNTIME_DIR = join(PACKAGE_DIR, 'vendor', 'runtime-1.31.1')
const VENDORED_TRANSFORMERS = join(
  VENDORED_RUNTIME_DIR, 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs',
)
/** Model weights shipped inside the package (or in the on-demand runtime pack). */
const BUNDLED_MODELS_DIR = join(PACKAGE_DIR, 'vendor', 'models')
let EXTRA_RUNTIME_DIR = ''

/** Slim package: point to <dataDir>/_data/runtime where runtime/model packs are installed. */
export function setRuntimeDir(dir) {
  EXTRA_RUNTIME_DIR = dir ? String(dir) : ''
}

function candidateTransformers() {
  const out = [VENDORED_TRANSFORMERS]
  if (EXTRA_RUNTIME_DIR) {
    out.push(join(EXTRA_RUNTIME_DIR, 'vendor', 'runtime-1.31.1', 'node_modules', '@huggingface', 'transformers', 'dist', 'transformers.node.mjs'))
  }
  return out
}

/** Prefer the bundled or on-demand downloaded Node runtime (no npm build
 * scripts / no install-time network); fall back to a normal package import. */
async function importTransformers() {
  for (const file of candidateTransformers()) {
    if (existsSync(file)) return import(pathToFileURL(file).href)
  }
  return import('@huggingface/transformers')
}

export function sha256Text(text) {
  return createHash('sha256').update(String(text || ''), 'utf8').digest('hex')
}

export function normalizeVec(input) {
  const v = input instanceof Float32Array ? input : Float32Array.from(input || [])
  let norm = 0
  for (let i = 0; i < v.length; i++) norm += v[i] * v[i]
  norm = Math.sqrt(norm)
  if (norm > 0) for (let i = 0; i < v.length; i++) v[i] /= norm
  return v
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return -1
  let s = 0
  for (let i = 0; i < a.length; i++) s += a[i] * b[i]
  return s
}

export function vecToBase64(vec) {
  const f = vec instanceof Float32Array ? vec : Float32Array.from(vec || [])
  return Buffer.from(f.buffer, f.byteOffset, f.byteLength).toString('base64')
}

export function base64ToVec(b64) {
  const buf = Buffer.from(String(b64 || ''), 'base64')
  // Copy into an aligned buffer before viewing as Float32Array.
  const aligned = new ArrayBuffer(buf.length - (buf.length % 4))
  new Uint8Array(aligned).set(buf.subarray(0, aligned.byteLength))
  return new Float32Array(aligned)
}

function dirSize(dir) {
  let total = 0
  try {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name)
      let st
      try { st = statSync(p) } catch { continue }
      if (st.isDirectory()) total += dirSize(p)
      else total += st.size
    }
  } catch { /* ignore */ }
  return total
}

function isE5(model) {
  return /e5/i.test(String(model || ''))
}

async function fetchJsonWithTimeout(url, init, timeoutMs) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs || 30000)
  try {
    const res = await fetch(url, { ...init, signal: controller.signal })
    const text = await res.text()
    let body = null
    try { body = text ? JSON.parse(text) : null } catch { /* non-JSON error page */ }
    return { ok: res.ok, status: res.status, body, text }
  } finally {
    clearTimeout(timer)
  }
}

export function createEmbeddingService({ getSettings, getDataDir, log = () => {} }) {
  let extractor = null
  let extractorKey = ''
  let loadPromise = null
  let loadKey = ''
  let transformersMod = null
  let progress = { state: 'idle', progress: 0, file: '', error: '', model: '' }

  function embedSettings() {
    return (getSettings().embedding || {})
  }
  function modelsDir() {
    return join(getDataDir(), '_data', 'models')
  }
  function defaultModel() {
    return String(embedSettings().localModel || 'Xenova/multilingual-e5-small')
  }
  function modelKey(model, dtype) {
    return `local:${model}|${dtype || 'q8'}`
  }
  function markerPath() {
    return join(modelsDir(), '.installed.json')
  }
  function bundledModelDir(model) {
    const name = String(model || defaultModel())
    const bases = [BUNDLED_MODELS_DIR]
    if (EXTRA_RUNTIME_DIR) bases.push(join(EXTRA_RUNTIME_DIR, 'vendor', 'models'))
    for (const base of bases) {
      const p = join(base, name)
      if (existsSync(join(p, 'config.json')) && existsSync(join(p, 'onnx', 'model_quantized.onnx'))) return p
    }
    return ''
  }
  function installedInfo() {
    const bundled = bundledModelDir(defaultModel())
    if (bundled) {
      return { installed: true, bundled: true, model: defaultModel(), sizeBytes: dirSize(bundled) }
    }
    try {
      const raw = JSON.parse(readFileSync(markerPath(), 'utf8'))
      if (raw && raw.model) {
        return { installed: true, bundled: false, model: raw.model, sizeBytes: dirSize(modelsDir()) }
      }
    } catch { /* not installed */ }
    return { installed: false, bundled: false, model: defaultModel(), sizeBytes: existsSync(modelsDir()) ? dirSize(modelsDir()) : 0 }
  }
  async function localModuleAvailable() {
    try {
      if (!transformersMod) transformersMod = await importTransformers()
      return true
    } catch (err) {
      log('local embedding module unavailable:', (err && err.message) || err)
      return false
    }
  }

  async function loadLocal(settings, { onProgress } = {}) {
    const emb = (settings && settings.embedding) || embedSettings()
    const model = String(emb.localModel || defaultModel())
    const dtype = 'q8'
    const key = modelKey(model, dtype)
    if (extractor && extractorKey === key) return extractor
    if (loadPromise && loadKey === key) return loadPromise
    loadKey = key
    progress = { state: 'loading', progress: 0, file: '', error: '', model }
    loadPromise = (async () => {
      const mod = await importTransformers()
      transformersMod = mod
      const env = mod.env
      const bundled = bundledModelDir(model)
      mkdirSync(modelsDir(), { recursive: true })
      env.allowLocalModels = true
      env.useFSCache = true
      env.cacheDir = modelsDir()
      if (bundled) {
        // transformers.js resolves local files under env.localModelPath/<repo_id>/...
        // Point it at the bundled weights and disable remote access completely:
        // zero network requests at install or first classification.
        env.localModelPath = BUNDLED_MODELS_DIR.replace(/\\/g, '/') + '/'
        env.allowRemoteModels = false
      } else {
        const mirror = String(emb.mirrorUrl || 'https://hf-mirror.com/').trim() || 'https://hf-mirror.com/'
        env.remoteHost = mirror.endsWith('/') ? mirror : mirror + '/'
      }
      let lastPct = -1
      const pipe = await mod.pipeline('feature-extraction', model, {
        dtype,
        progress_callback: (p) => {
          if (!p || typeof p !== 'object') return
          if (p.status === 'progress' && typeof p.progress === 'number') {
            const pct = Math.round(p.progress)
            progress = { state: 'downloading', progress: pct, file: p.file || progress.file || '', error: '', model }
            if (typeof onProgress === 'function' && pct !== lastPct) { lastPct = pct; onProgress(pct, p) }
          } else if (p.status === 'initiate' || p.status === 'downloading') {
            progress = { ...progress, state: 'downloading', file: p.file || progress.file || '' }
          }
        },
      })
      await pipe.ready
      extractor = pipe
      extractorKey = key
      progress = { state: 'ready', progress: 100, file: '', error: '', model }
      try {
        writeFileSync(markerPath(), JSON.stringify({
          model, dtype, key, updatedAt: new Date().toISOString(),
        }, null, 2), 'utf8')
      } catch { /* best-effort marker */ }
      return pipe
    })().catch((err) => {
      progress = { state: 'error', progress: 0, file: '', error: String((err && err.message) || err), model }
      loadPromise = null
      loadKey = ''
      transformersMod = null
      extractor = null
      extractorKey = ''
      throw err
    })
    return loadPromise
  }

  async function embedLocal(texts, { asQuery = false, settings, onProgress } = {}) {
    const emb = (settings && settings.embedding) || embedSettings()
    const model = String(emb.localModel || defaultModel())
    const pipe = await loadLocal(settings || { embedding: emb }, { onProgress })
    const prefix = isE5(model) ? (asQuery ? 'query: ' : 'passage: ') : ''
    const inputs = texts.map((t) => prefix + String(t || ''))
    const vectors = []
    const CHUNK = 16
    let dim = 0
    for (let i = 0; i < inputs.length; i += CHUNK) {
      const batch = inputs.slice(i, i + CHUNK)
      const out = await pipe(batch, { pooling: 'mean', normalize: true })
      const arr = typeof out.tolist === 'function' ? out.tolist() : out
      const rows = Array.isArray(arr) && Array.isArray(arr[0]) ? arr : [arr]
      for (const row of rows) {
        if (!dim) dim = row.length
        vectors.push(normalizeVec(Float32Array.from(row)))
      }
    }
    return { vectors, dim, modelId: `local:${model}`, model }
  }

  async function embedByok(texts, { asQuery = false, settings } = {}) {
    const emb = (settings && settings.embedding) || embedSettings()
    const base = String(emb.baseUrl || '').trim().replace(/\/+$/, '')
    const model = String(emb.model || '').trim()
    if (!base) throw new Error('请填写 Embedding Base URL')
    if (!model) throw new Error('请填写 Embedding 模型名')
    const prefix = isE5(model) ? (asQuery ? 'query: ' : 'passage: ') : ''
    const inputs = texts.map((t) => prefix + String(t || ''))
    const vectors = []
    let dim = 0
    const CHUNK = 16
    for (let i = 0; i < inputs.length; i += CHUNK) {
      const batch = inputs.slice(i, i + CHUNK)
      const headers = { 'Content-Type': 'application/json' }
      if (emb.apiKey) headers.Authorization = 'Bearer ' + emb.apiKey
      let r
      try {
        r = await fetchJsonWithTimeout(base + '/embeddings', {
          method: 'POST', headers,
          body: JSON.stringify({ model, input: batch, encoding_format: 'float' }),
        }, 30000)
      } catch (err) {
        throw new Error('Embedding API 请求失败：' + ((err && err.message) || err))
      }
      if (!r.ok) {
        throw new Error(`Embedding API HTTP ${r.status}: ${String(r.text || '').slice(0, 200)}`)
      }
      const body = r.body || {}
      const data = Array.isArray(body.data) ? body.data.slice() : []
      data.sort((a, b) => (Number(a && a.index) || 0) - (Number(b && b.index) || 0))
      if (data.length !== batch.length) throw new Error('Embedding API 返回的向量数量不匹配')
      for (const item of data) {
        const vec = item && item.embedding
        if (!Array.isArray(vec) || !vec.length) throw new Error('Embedding API 返回的向量无效')
        if (!dim) dim = vec.length
        else if (vec.length !== dim) throw new Error('Embedding API 返回的向量维度不一致')
        vectors.push(normalizeVec(Float32Array.from(vec)))
      }
    }
    return { vectors, dim, modelId: `byok:${base}:${model}`, model }
  }

  function activeMode(settings) {
    const mode = String(((settings || embedSettings()).embedding || {}).mode || 'off')
    return ['off', 'byok', 'local'].includes(mode) ? mode : 'off'
  }

  async function embedPassages(texts, opts = {}) {
    const settings = opts.settings || { embedding: embedSettings() }
    const mode = activeMode(settings)
    if (mode === 'byok') return embedByok(texts, { ...opts, asQuery: false, settings })
    if (mode === 'local') return embedLocal(texts, { ...opts, asQuery: false, settings })
    throw new Error('语义预筛未启用')
  }

  async function embedQuery(text, opts = {}) {
    const settings = opts.settings || { embedding: embedSettings() }
    const mode = activeMode(settings)
    if (mode === 'byok') return embedByok([text], { ...opts, asQuery: true, settings })
    if (mode === 'local') return embedLocal([text], { ...opts, asQuery: true, settings })
    throw new Error('语义预筛未启用')
  }

  async function test(settingsOverride) {
    const base = getSettings()
    const emb = { ...(base.embedding || {}), ...((settingsOverride && settingsOverride.embedding) || {}) }
    if (settingsOverride && settingsOverride.embedding && !settingsOverride.embedding.apiKey) {
      emb.apiKey = (base.embedding && base.embedding.apiKey) || ''
    }
    const settings = { ...base, embedding: emb }
    const mode = activeMode(settings)
    if (mode === 'off') return { ok: false, message: '当前为关闭模式' }
    const started = Date.now()
    try {
      const r = await embedQuery('test connection', { settings })
      return {
        ok: true, dim: r.dim, modelId: r.modelId, latencyMs: Date.now() - started,
        message: `连接成功 · 维度 ${r.dim} · ${Date.now() - started} ms`,
      }
    } catch (err) {
      return { ok: false, message: String((err && err.message) || err) }
    }
  }

  async function downloadLocalModel(settingsOverride) {
    const base = getSettings()
    const emb = {
      ...(base.embedding || {}),
      ...((settingsOverride && settingsOverride.embedding) || {}),
      mode: 'local',
    }
    const settings = { ...base, embedding: emb }
    const r = await embedPassages(['test connection'], { settings })
    return { ok: true, dim: r.dim, modelId: r.modelId, installed: installedInfo() }
  }

  async function removeLocalModel() {
    if (bundledModelDir(defaultModel())) {
      return { removed: false, bundled: true }
    }
    try {
      if (extractor && typeof extractor.dispose === 'function') await extractor.dispose()
    } catch { /* ignore */ }
    extractor = null
    extractorKey = ''
    loadPromise = null
    loadKey = ''
    try {
      rmSync(modelsDir(), { recursive: true, force: true })
    } catch (err) {
      throw new Error('删除本地模型失败：' + ((err && err.message) || err))
    }
    progress = { state: 'idle', progress: 0, file: '', error: '', model: defaultModel() }
    return { removed: true }
  }

  function status() {
    return {
      localModule: Boolean(transformersMod),
      local: { ...installedInfo(), download: progress, model: defaultModel() },
    }
  }

  return {
    activeMode,
    embedPassages,
    embedQuery,
    test,
    downloadLocalModel,
    removeLocalModel,
    localModuleAvailable,
    installedInfo,
    status,
    modelsDir,
  }
}
