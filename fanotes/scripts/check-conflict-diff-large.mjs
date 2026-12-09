// A one-line edit in a long note must show one removed and one added row, not the whole file as changed.
import assert from 'node:assert/strict'
import { diffLines } from '../src/lib/sync/markdownConflict.ts'

const lines = Array.from({ length: 1000 }, (_, index) => `line ${index}`)
const edited = lines.slice()
edited[500] = 'changed'
const rows = diffLines(lines.join('\n'), edited.join('\n'))
const changed = rows.filter((row) => row.kind !== 'same').sort((a, b) => a.kind.localeCompare(b.kind))
assert.deepEqual(changed, [{ kind: 'added', text: 'changed' }, { kind: 'removed', text: 'line 500' }], 'one edited line in 1000 lines')
assert.equal(rows.filter((row) => row.kind !== 'added').length, 1000, 'rows replay the original')
assert.equal(rows.filter((row) => row.kind !== 'removed').map((row) => row.text).join('\n'), edited.join('\n'), 'rows replay the copy')

const crlf = diffLines(`${lines.join('\r\n')}\r\n`, `${lines.join('\n')}\n`)
assert.ok(crlf.every((row) => row.kind === 'same'), 'CRLF equals LF in a long note')

assert.deepEqual(diffLines('a\nb\n', 'a\nc\n').filter((row) => row.kind !== 'same').map((row) => row.text).sort(), ['b', 'c'])
assert.deepEqual(diffLines('', 'x').map((row) => row.kind).sort(), ['added', 'removed'])
console.log('check-conflict-diff-large ok')
