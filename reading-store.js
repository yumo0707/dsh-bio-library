/** Per-uid reading-state store (beta.11).
 *
 * One JSON file per paper under <dataDir>/_data/reading/<uid>.json, written
 * atomically (tmp + rename) and guarded by a per-uid async lock so concurrent
 * features (summary generation vs. manual edits) cannot overwrite each other.
 *
 * Extracted from index.js so the locking semantics are unit-testable with
 * plain Node (tests/reading_store_test.mjs) — beta.11 shipped a bug where the
 * first save handed `undefined` to the updater; the lock chain now always
 * reloads the on-disk entry first.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

export function atomicWriteJson(path, data) {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = path + '.tmp-' + process.pid + '-' + randomUUID().slice(0, 8)
  writeFileSync(tmp, JSON.stringify(data, null, 2), 'utf8')
  renameSync(tmp, path)
}

export function createReadingStore({ getDir, getLegacyConfig, onChanged, log = () => {} }) {
  const locks = new Map()
  let migratedDir = ''

  function fileFor(uid) {
    const safe = String(uid).replace(/[^A-Za-z0-9._-]/g, '_') || '_'
    return join(getDir(), safe + '.json')
  }

  /** One-time split of the legacy merged reading.json into per-uid files. */
  function migrate() {
    const dir = getDir()
    if (migratedDir === dir) return
    migratedDir = dir
    const legacy = getLegacyConfig()
    if (!existsSync(legacy)) return
    try {
      const all = JSON.parse(readFileSync(legacy, 'utf8'))
      if (all && typeof all === 'object') {
        mkdirSync(dir, { recursive: true })
        for (const [uid, entry] of Object.entries(all)) {
          if (!entry || typeof entry !== 'object') continue
          try {
            atomicWriteJson(fileFor(uid), entry)
          } catch (err) { log('migrate reading entry failed:', (err && err.message) || err) }
        }
      }
      try { renameSync(legacy, legacy + '.bak') } catch (err) { log('migrate rename failed:', (err && err.message) || err) }
    } catch (err) { log('migrate reading files failed:', (err && err.message) || err) }
  }

  function load(uid) {
    migrate()
    try {
      const raw = JSON.parse(readFileSync(fileFor(uid), 'utf8'))
      return raw && typeof raw === 'object' ? raw : {}
    } catch { return {} }
  }

  function loadAll() {
    migrate()
    const out = {}
    try {
      for (const name of readdirSync(getDir())) {
        if (!name.endsWith('.json')) continue
        try {
          const raw = JSON.parse(readFileSync(join(getDir(), name), 'utf8'))
          if (raw && typeof raw === 'object') out[name.slice(0, -5)] = raw
        } catch { /* skip unreadable entry */ }
      }
    } catch { /* directory missing */ }
    return out
  }

  function save(uid, updater) {
    // Serialize per-uid read-modify-write. The chain always reloads the
    // current on-disk entry before calling the updater — a first save or a
    // previously failed save must never hand `undefined` to the updater.
    const chain = (locks.get(uid) || Promise.resolve())
      .then(() => {}, () => {})
      .then(() => load(uid))
      .then(updater)
    locks.set(uid, chain.then(() => {}, () => {}))
    return chain.then((result) => {
      if (result === undefined) return load(uid)
      if (result !== null && typeof result === 'object') atomicWriteJson(fileFor(uid), result)
      try { onChanged() } catch { /* listener must not break the save */ }
      return result
    })
  }

  return { load, loadAll, save, fileFor }
}
