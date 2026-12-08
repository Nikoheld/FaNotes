// Pure checks for the beta8 editor fixes: note diff past line 400, worksheet removal whitespace, live-math pairing,
// autosave survival after a bulk rewrite, homework save bookkeeping and the recognition box unstretch.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { diffNoteLines } = await server.ssrLoadModule('/src/lib/markdownDiff.ts')
  const lines = Array.from({ length: 500 }, (_, index) => `line ${index}`)
  const edited = [...lines]
  edited[449] = 'changed'
  assert.deepEqual(diffNoteLines(lines.join('\n'), edited.join('\n')), [{ kind: 'removed', text: 'line 449' }, { kind: 'added', text: 'changed' }], '#24 an edit past line 400 shows in the diff')

  const { detachWorksheet } = await server.ssrLoadModule('/src/lib/detachWorksheet.ts')
  assert.equal(detachWorksheet('a\n\n\n\nb\n<!-- fanotes-worksheet:abc -->\n', 'abc'), 'a\n\n\n\nb\n', '#22 unrelated blank lines stay')
  assert.equal(detachWorksheet('```\nx\n\n\n\ny\n```\n\n<!-- fanotes-worksheet:abc -->\n', 'abc'), '```\nx\n\n\n\ny\n```\n', '#22 code block blank lines stay')
  assert.equal(detachWorksheet('<!-- fanotes-worksheet:abc -->\ntext\n', 'abc'), 'text\n', 'marker at the start is removed')
  assert.equal(detachWorksheet('a\n\n<!-- fanotes-worksheet:abc -->\n\nb', 'abc'), 'a\nb', 'marker in the middle joins both sides')
  assert.equal(detachWorksheet('\n\nkeep\n<!-- fanotes-worksheet:abc -->', 'abc'), '\n\nkeep\n', 'leading newlines of the note are not trimmed')

  const { liveMathPairs } = await server.ssrLoadModule('/src/lib/noteEveryday.ts')
  assert.deepEqual(liveMathPairs(['```latex', '$$', 'x^2', '$$', '```']), [], '#13 $$ inside a code fence is not math')
  assert.deepEqual(liveMathPairs(['$$', 'prose', 'more', '$$', 'E=mc^2']), [[0, 3]], 'ordinary pairing is unchanged')
  assert.deepEqual(liveMathPairs(['$$', '$$', 'E=mc^2', '$$']), [[1, 3]], '#13 a stray opener directly before the next $$ is dropped')
  assert.deepEqual(liveMathPairs(['a', '$$', 'E=mc^2', '$$', 'b']), [[1, 3]])
  assert.deepEqual(liveMathPairs(['$$', 'x', '```', '$$', '```', '$$']), [], 'a fence between the lines drops the opener')

  const { shouldKeepAutosaveAfterRewrite } = await server.ssrLoadModule('/src/lib/noteStandard.ts')
  assert.equal(shouldKeepAutosaveAfterRewrite('old', 'old', 'old'), false, '#18 nothing newer: drop the timer')
  assert.equal(shouldKeepAutosaveAfterRewrite('old', undefined, 'old'), false)
  assert.equal(shouldKeepAutosaveAfterRewrite('old', 'old + typed', 'old + typed'), true, '#18 typed during the write: keep the timer')
  assert.equal(shouldKeepAutosaveAfterRewrite('old', undefined, 'old + typed'), true)

  const { createHomeworkPersistTracker } = await server.ssrLoadModule('/src/lib/homeworkPersistState.ts')
  const tracker = createHomeworkPersistTracker()
  tracker.reset('base')
  const a = tracker.begin('A')
  const b = tracker.begin('A+B')
  assert.equal(tracker.written(a, 'A'), false, 'superseded write is not shown')
  assert.deepEqual(tracker.failed(b), { rollbackTo: 'A' }, '#21 a failing newer write rolls back to the superseded write that reached the disk')
  assert.equal(tracker.pending(), 'A', '#21 the next edit builds from A, not from the pre-A list')
  const c = tracker.begin('A+C')
  assert.equal(tracker.written(c, 'A+C'), true)
  assert.equal(tracker.committed(), 'A+C')

  const { boxUnstretchFor } = await server.ssrLoadModule('/src/lib/inkRecognition.ts')
  assert.equal(boxUnstretchFor({ stretchX: 1 }), 1, '#26 a stretch-1 image needs no unstretch')
  assert.ok(Math.abs(boxUnstretchFor({ stretchX: 0.82 }) - 1 / 0.82) < 1e-9)
  console.log('check-editor-data-fixes ok')
} finally {
  await server.close()
}
