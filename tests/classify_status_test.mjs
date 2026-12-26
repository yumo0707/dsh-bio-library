/** Offline unit tests for classification disposition (run with plain Node):
 *
 *     node tests/classify_status_test.mjs
 *
 * Regression coverage for treating model answer "NONE" as an unmatched result,
 * not as a malformed code / red classification failure.
 */
import { classifyDisposition } from '../index.js'

const failures = []
function check(name, cond, detail = '') {
  if (cond) console.log('  ok  ' + name)
  else { failures.push(name); console.log('FAIL  ' + name + (detail ? '  (' + detail + ')' : '')) }
}
const valid = new Set(['01.01.01', '01.01.02', '01.01.03'])
const cand = new Set(['01.01.03', '07.02.01'])

console.log('== 1. NONE is an explicit unmatched outcome ==')
for (const value of ['NONE', 'NONE ', ' none ', '\tNone\n']) {
  const d = classifyDisposition(value, valid, cand)
  check('unmatched ' + JSON.stringify(value), d.state === 'unmatched' && d.primary === 'NONE', JSON.stringify(d))
}

console.log('== 2. valid candidate is accepted ==')
{
  const d = classifyDisposition('01.01.03', valid, cand)
  check('candidate accepted', d.state === 'accepted' && d.primary === '01.01.03', JSON.stringify(d))
}

console.log('== 3. valid leaf outside candidates is invalid here (full-tree retry) ==')
{
  const d = classifyDisposition('01.01.01', valid, cand)
  check('non-candidate invalid for candidate pass', d.state === 'invalid' && d.primary === '01.01.01', JSON.stringify(d))
}

console.log('== 4. unknown code stays an error-worthy invalid answer ==')
for (const value of ['99.99.99', '', null, undefined, '01.01']) {
  const d = classifyDisposition(value, valid, cand)
  check('invalid ' + JSON.stringify(value), d.state === 'invalid', JSON.stringify(d))
}

if (failures.length) {
  console.log('\n' + failures.length + ' FAILURES: ' + failures.join(', '))
  process.exit(1)
}
console.log('\nALL CLASSIFY STATUS TESTS PASSED')
