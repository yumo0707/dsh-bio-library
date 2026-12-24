/** Offline unit tests for reading-store.js (run with plain Node):
 *
 *     node tests/reading_store_test.mjs
 *
 * Regression coverage for the beta.11 "Cannot read properties of undefined
 * (reading 'structured')" bug: the first save used to hand `undefined` to the
 * updater, and one failed save poisoned every later save of the same uid.
 */
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createReadingStore, atomicWriteJson } from '../reading-store.js'

const failures = []
function check(name, cond, detail = '') {
  if (cond) console.log('  ok  ' + name)
  else { failures.push(name); console.log('FAIL  ' + name + (detail ? '  (' + detail + ')' : '')) }
}

const tmp = mkdtempSync(join(tmpdir(), 'biolit-reading-'))
const dir = join(tmp, 'reading')
const legacy = join(tmp, 'reading.json')
const log = () => {}

console.log('== 1. regression: first save must not see undefined ==')
const store = createReadingStore({ getDir: () => dir, getLegacyConfig: () => legacy, onChanged: () => {}, log })
let saw = 'unset'
const r1 = await store.save('BL-000001', (prev) => {
  saw = prev
  return { ...prev, structured: { question: 'q' } }
})
check('updater received an object', saw !== null && typeof saw === 'object', String(saw))
check('entry written', r1 && r1.structured && r1.structured.question === 'q')

console.log('== 2. concurrent saves merge (no lost update) ==')
await Promise.all([
  store.save('BL-000001', (prev) => ({ ...prev, excerpts: [{ page: 1 }], updated_at: 't1' })),
  store.save('BL-000001', (prev) => ({ ...prev, pinned_translations: [{ page: 2 }], updated_at: 't2' })),
  store.save('BL-000001', (prev) => ({ ...prev, status: 'skimming' })),
])
const merged = store.load('BL-000001')
check('all three updates survived',
  Array.isArray(merged.excerpts) && Array.isArray(merged.pinned_translations)
  && merged.status === 'skimming' && merged.structured.question === 'q',
  JSON.stringify(merged))

console.log('== 3. a failed save must not poison later saves ==')
let failOnce = true
try {
  await store.save('BL-000002', () => {
    if (failOnce) { failOnce = false; throw new Error('boom') }
    return { structured: { method: 'm' } }
  })
  check('failed save rejected', false, 'expected rejection')
} catch (e) {
  check('failed save rejected', String(e.message) === 'boom', String(e.message))
}
const after = await store.save('BL-000002', (prev) => {
  return { ...prev, structured: { ...(prev.structured || {}), conclusion: 'c' } }
})
check('later save still works and sees disk state',
  after && after.structured && after.structured.conclusion === 'c', JSON.stringify(after))

console.log('== 4. legacy merged reading.json migration ==')
const store2 = createReadingStore({ getDir: () => dir, getLegacyConfig: () => legacy, onChanged: () => {}, log })
writeFileSync(legacy, JSON.stringify({
  'BL-000010': { status: 'close_reading', page: 4 },
  'BL-000011': { structured: { use: 'u' } },
}))
// force a fresh store so migrate() runs again
const store3 = createReadingStore({
  getDir: () => dir,
  getLegacyConfig: () => legacy,
  onChanged: () => {},
  log,
})
const all = store3.loadAll()
check('legacy entries migrated', all['BL-000010'] && all['BL-000010'].page === 4
  && all['BL-000011'].structured.use === 'u', JSON.stringify(Object.keys(all)))
check('legacy renamed to .bak', existsSync(legacy + '.bak'))
check('legacy gone', !existsSync(legacy))

console.log('== 5. atomic write leaves no tmp files ==')
atomicWriteJson(join(tmp, 'x.json'), { a: 1 })
check('atomic json written', JSON.parse(readFileSync(join(tmp, 'x.json'), 'utf8')).a === 1)
check('no tmp leftovers', !readdirSync(tmp).some((n) => n.includes('.tmp-')))

console.log('== 6. updater returning undefined = no write ==')
const r6 = await store.save('BL-000003', () => undefined)
check('returns current disk state', r6 !== null && typeof r6 === 'object', String(r6))
check('no file created', !existsSync(join(dir, 'BL-000003.json')))

if (failures.length) {
  console.error(`\n${failures.length} FAILURES: ${failures.join(', ')}`)
  process.exit(1)
}
console.log('\nREADING STORE TESTS PASSED')
