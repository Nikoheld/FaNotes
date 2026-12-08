// An unchanged note must produce no diff rows, even when it repeats lines (blank lines, rules).
import { createServer } from 'vite'
import assert from 'node:assert/strict'

const server = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' })
try {
  const { diffNoteLines } = await server.ssrLoadModule('/src/lib/markdownDiff.ts')
  const same = 'a\n\nb\n\nc\n---\nd\n---\n'
  assert.deepEqual(diffNoteLines(same, same), [], 'identical note with repeated lines shows no change')
  assert.deepEqual(diffNoteLines('x\n\ny', 'x\n\n\ny'), [{ kind: 'added', text: '' }], 'one extra blank line is one added row')
  assert.deepEqual(diffNoteLines('x\n\n\ny', 'x\n\ny'), [{ kind: 'removed', text: '' }], 'one blank line fewer is one removed row')
  assert.deepEqual(diffNoteLines('alt\n', 'neu\n'), [{ kind: 'removed', text: 'alt' }, { kind: 'added', text: 'neu' }])
  assert.deepEqual(diffNoteLines('a\r\nb', 'a\nb'), [], 'CRLF equals LF')
  console.log('check-markdown-diff-repeats ok')
} finally {
  await server.close()
}
