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
  // 1. A tap that decides on release leaves no listener behind, lift or cancel.
  const { watchPointerLift } = await server.ssrLoadModule('/src/lib/tapLift.ts')
  const fake = () => {
    const listeners = new Map()
    return {
      listeners,
      addEventListener: (type, fn) => listeners.set(`${type}:${listeners.size}`, { type, fn }),
      removeEventListener: (type, fn) => {
        for (const [key, entry] of listeners) if (entry.type === type && entry.fn === fn) listeners.delete(key)
      },
      fire: (type, event) => { for (const entry of [...listeners.values()]) if (entry.type === type) entry.fn(event) },
    }
  }
  let target = fake()
  let lifts = []
  watchPointerLift(target, 7, (event) => lifts.push(event.pointerId))
  assert.equal(target.listeners.size, 2)
  target.fire('pointerup', { pointerId: 3 })
  assert.deepEqual(lifts, [], 'another pointer does not end the wait')
  assert.equal(target.listeners.size, 2)
  target.fire('pointerup', { pointerId: 7 })
  assert.deepEqual(lifts, [7])
  assert.equal(target.listeners.size, 0, 'a lift removes the pointerup and the pointercancel listener')

  target = fake()
  lifts = []
  watchPointerLift(target, 7, (event) => lifts.push(event.pointerId))
  target.fire('pointercancel', { pointerId: 7 })
  assert.equal(target.listeners.size, 0, 'a cancel removes both listeners')
  assert.deepEqual(lifts, [], 'a cancel is not a tap')

  target = fake()
  const stop = watchPointerLift(target, 7, () => lifts.push(0))
  stop()
  assert.equal(target.listeners.size, 0, 'the disposer removes both listeners')

  // 2. Lifecycle contracts of the board (source guards: the behaviour needs a mounted board).
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
  assert.ok(!board.includes("addEventListener('pointercancel', () => window.removeEventListener('pointerup', lift"), 'the tap lift uses watchPointerLift')

  // A dot waiting out the math solver's double-tap window survives a note switch or app close.
  const unmount = board.indexOf('useEffect(() => () => {\n    const tap = pendingSolverTapRef.current')
  const unmountSave = board.indexOf('useEffect(() => () => {\n    if (saveRetryTimerRef.current !== null)')
  assert.ok(unmount > 0 && unmount < unmountSave, 'the pending dot joins the strokes before the unmount save runs')
  const unmountBody = board.slice(unmount, board.indexOf('}, [])', unmount))
  assert.match(unmountBody, /strokesRef\.current\.push\(tap\.stroke\)/)
  assert.match(unmountBody, /dirtyRef\.current = true/)
  const flushStart = board.indexOf('flush: async () => {')
  const flushBody = board.slice(flushStart, board.indexOf('refreshTraining:', flushStart))
  assert.match(flushBody, /commitPendingSolverTap\(\)/, 'flush writes a dot that is still pending')
  assert.ok(flushBody.indexOf('commitPendingSolverTap()') < flushBody.indexOf('writeInkPage('), 'the dot is committed before the write')

  // A deferred beautify flush must not touch a closed board.
  const beautify = board.slice(board.indexOf('const flushBeautify = useCallback('))
  assert.match(beautify.slice(0, 400), /if \(!mountedRef\.current\) return/)
  assert.match(board, /useEffect\(\(\) => \(\) => \{\n    if \(inkMoveFrameRef\.current !== null\) cancelAnimationFrame\(inkMoveFrameRef\.current\)\n    inkMoveFrameRef\.current = null\n  \}, \[\]\)/, 'a queued selection move is cancelled at unmount')

  // The math tools read the page size from state: a stale width put the solver's answer and the line grouping on
  // the old page. Source guard (the closure only goes stale in a mounted board that grew sideways).
  for (const name of ['openMathSolverAtPoint', 'analyzeMathCorrectionSelection', 'runMathSolverAction']) {
    const start = board.indexOf(`const ${name} = useCallback(`)
    assert.ok(start > 0, `${name} exists`)
    const end = board.indexOf('\n  }, [', start)
    const deps = board.slice(end, board.indexOf('])', end))
    assert.match(board.slice(start, end), /\bsourceWidth\b/, `${name} reads sourceWidth`)
    assert.match(deps, /\bsourceWidth\b/, `${name} lists sourceWidth as a dependency`)
  }

  // A finger-pan fling is cancelled when the board goes away.
  assert.match(board, /useEffect\(\(\) => cancelFingerPanFling, \[cancelFingerPanFling\]\)/, 'the fling stops at unmount')
  // The pen is refused while an export borrows the sheet: restoreModel puts the saved strokes back and would drop a new one.
  const pointerDown = board.indexOf('const handlePointerDown = useCallback(')
  const guard = board.indexOf('exportingCanvasRef.current || restoringCanvasRef.current', pointerDown)
  assert.ok(guard > pointerDown, 'handlePointerDown refuses input during an export')
  // Before the press is buffered for a replay while the page restores, and before anything else acts on it.
  const buffering = board.indexOf('kept.push(Object.assign(keepGesture(', pointerDown)
  assert.ok(buffering > guard, 'the press buffer is found (a gesture queue)')
  assert.ok(guard < buffering, 'an export refuses a press before it is buffered for a replay')
  assert.ok(guard < board.indexOf('detailsArrowAt(event.clientX', pointerDown), 'the export guard runs before the press acts on anything')
  console.log('board lifecycle ok')
} finally {
  await server.close()
}
