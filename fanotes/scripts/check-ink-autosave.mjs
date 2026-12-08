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
  const { autosaveDelayMs, INK_AUTOSAVE_QUIET_MS, INK_AUTOSAVE_MAX_WAIT_MS } = await server.ssrLoadModule('/src/lib/inkAutosave.ts')
  assert.equal(autosaveDelayMs(5_000, null), INK_AUTOSAVE_QUIET_MS, 'a fresh page waits for the pen to rest')
  assert.equal(autosaveDelayMs(5_000, 4_000), INK_AUTOSAVE_QUIET_MS, 'a recently dirty page waits for the pen to rest')
  // Writing without a pause: every change restarts the quiet time, the cap still arrives.
  const dirtySince = 1_000
  let now = dirtySince
  let fired = false
  while (now < dirtySince + 10 * 60_000) {
    const delay = autosaveDelayMs(now, dirtySince)
    if (delay < INK_AUTOSAVE_QUIET_MS) { fired = true; break }
    now += 500 // a stroke every half second re-arms the timer before it fires
  }
  assert.ok(fired, 'the cap fires')
  assert.ok(now - dirtySince <= INK_AUTOSAVE_MAX_WAIT_MS, 'within the max wait')
  assert.equal(autosaveDelayMs(dirtySince + INK_AUTOSAVE_MAX_WAIT_MS + 5_000, dirtySince), 0, 'past the cap the write is due at once')

  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
  assert.match(board, /autosaveDelayMs\(performance\.now\(\), dirtySinceRef\.current\)/, 'the autosave timer uses the capped delay')
  assert.match(board, /dirtySinceRef\.current \?\?= performance\.now\(\)/, 'dirty time is recorded once per write')
  assert.match(board, /dirtySinceRef\.current = null\n\s*const result = await writeInkPage\(payload\)/, 'a write starts a new wait')
  console.log('ink autosave ok')
} finally {
  await server.close()
}
