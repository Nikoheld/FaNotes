// scripts/local-check.mjs repeats a check and says whether a planted bug was found. A wrong word there would be believed:
// a check that never ran must not count as passed, and one that was only stopped must not count as "found the bug".
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { judge, partsOf } from './lib/check-parts.mjs'

const verdicts = (planted) => Object.fromEntries([0, 1, 75, 77, 124, 137, null].map((status) => [status, judge(status, planted).verdict]))
assert.deepEqual(verdicts(false), { 0: 'good', 1: 'bad', 75: 'none', 77: 'none', 124: 'bad', 137: 'bad', null: 'bad' }, 'a normal run')
assert.deepEqual(verdicts(true), { 0: 'bad', 1: 'good', 75: 'none', 77: 'none', 124: 'none', 137: 'none', null: 'none' }, 'a run with a planted bug')

assert.deepEqual(partsOf('// QUIET_CASES=a,b picks cases\nconst cases = process.env.QUIET_CASES\nconst only = process.env.ONLY ?? ""\nprocess.env.HOME\nprocess.env.READONLY_DIR'), [
  { name: 'ONLY', about: 'const only = process.env.ONLY ?? ""' },
  { name: 'QUIET_CASES', about: 'QUIET_CASES=a,b picks cases' },
])
const real = (name) => partsOf(readFileSync(new URL(name, import.meta.url), 'utf8')).map((part) => part.name)
assert.ok(real('check-quiet-save-desktop.mjs').includes('QUIET_SAVE_CASES'), 'the longest check that is often repeated')
assert.ok(real('check-note-insert-ink-desktop.mjs').includes('NOTE_INSERT_INK_CASES'))
console.log('local-check: verdicts and part variables ok')
