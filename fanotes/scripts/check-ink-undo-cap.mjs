import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const { INK_HISTORY_LIMIT, pushInkUndoStep } = await server.ssrLoadModule('/src/lib/inkHistory.ts')
  const stack = []
  for (let step = 0; step < INK_HISTORY_LIMIT + 25; step += 1) pushInkUndoStep(stack, step)
  assert.equal(stack.length, INK_HISTORY_LIMIT, 'the stack keeps at most the history limit')
  assert.equal(stack[0], 25, 'the oldest steps are dropped first')
  assert.equal(stack.at(-1), INK_HISTORY_LIMIT + 24, 'the newest step is kept')

  // A stack that already grew past the limit (older code) is cut back in one push.
  const grown = Array.from({ length: 500 }, (_, index) => index)
  pushInkUndoStep(grown, 500)
  assert.equal(grown.length, INK_HISTORY_LIMIT)
  assert.equal(grown.at(-1), 500)

  // Every undo step in the board must go through the capped helper.
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
  const rawPushes = board.split('\n').filter((line) => line.includes('undoRef.current.push('))
  // Redo pushes the entry it just took off the redo stack, and a refused undo puts its step back: both stay bounded.
  assert.ok(rawPushes.length <= 3, `uncapped undoRef.current.push calls left: ${rawPushes.length}`)
  assert.ok(!/length > 80\) undoRef\.current\.shift/.test(board), 'no hand-rolled cap left')
  console.log('ink undo cap ok')
} finally {
  await server.close()
}
