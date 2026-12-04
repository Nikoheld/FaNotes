// Night QoL round, PDF notes: zoom presets, page-jump history, answer-box Tab order, keyboard wiring.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, appType: 'spa', logLevel: 'error', server: { middlewareMode: true }, optimizeDeps: { noDiscovery: true, include: [] } })
try {
  const nav = await server.ssrLoadModule('/src/lib/pdfNavigation.ts')
  const fieldsLib = await server.ssrLoadModule('/src/lib/noteTextField.ts')

  // Zoom presets stay inside the reachable range.
  assert.deepEqual(nav.pdfZoomPresetsWithin(0.5, 2.5), [0.5, 0.75, 1, 1.25, 1.5, 2])
  assert.deepEqual(nav.pdfZoomPresetsWithin(0.1, 4), [0.5, 0.75, 1, 1.25, 1.5, 2, 3])

  // Jump history: neighbours are reading, far pages are jumps; back and forward walk the same trail.
  let h = nav.EMPTY_PDF_JUMP_HISTORY
  assert.equal(nav.recordPdfJump(h, 3, 4), h)
  h = nav.recordPdfJump(h, 1, 12)
  h = nav.recordPdfJump(h, 14, 30)
  assert.deepEqual(h.back, [1, 14])
  const back = nav.stepPdfJumpBack(h, 30)
  assert.equal(back.page, 14)
  const back2 = nav.stepPdfJumpBack(back.history, 14)
  assert.equal(back2.page, 1)
  assert.equal(nav.stepPdfJumpBack(back2.history, 1), null)
  const fwd = nav.stepPdfJumpForward(back2.history, 1)
  assert.equal(fwd.page, 14)
  assert.equal(nav.recordPdfJump(fwd.history, 14, 40).forward.length, 0, 'a new jump clears the forward trail')
  let long = nav.EMPTY_PDF_JUMP_HISTORY
  for (let i = 0; i < 100; i += 1) long = nav.recordPdfJump(long, i * 3, i * 3 + 50)
  assert.ok(long.back.length <= nav.PDF_JUMP_HISTORY_MAX)

  // Answer boxes: Tab order is page, top to bottom, left to right; no wrap.
  const box = (id, page, x, y) => ({ id, page, x, y, width: 0.3, text: '', fontSize: 14 })
  const boxes = [box('c', 2, 0.1, 0.1), box('b', 1, 0.6, 0.4), box('a', 1, 0.1, 0.4), box('z', 1, 0.5, 0.1)]
  const walk = (start, dir) => { const out = [start]; let cur = start; for (;;) { const n = fieldsLib.adjacentNoteTextField(boxes, cur, dir); if (!n) return out; out.push(n.id); cur = n.id } }
  assert.deepEqual(walk('z', 1), ['z', 'a', 'b', 'c'])
  assert.deepEqual(walk('c', -1), ['c', 'b', 'a', 'z'])
  assert.equal(fieldsLib.adjacentNoteTextField(boxes, 'nope', 1), null)

  // Wiring in the view and the layer.
  const view = readFileSync(join(root, 'src/components/PdfNoteView.tsx'), 'utf8')
  for (const needle of ["event.key === 'ArrowLeft'", "event.key === ' '", "event.key === '0'", "pdf-zoom-button", 'markSelectionRef.current()', 'recordPdfJump']) {
    assert.ok(view.includes(needle), `PdfNoteView lost: ${needle}`)
  }
  // Shift guards: Ctrl+F/H must not swallow Ctrl+Shift+F (vault search) or Ctrl+Shift+H (mark).
  assert.ok(view.includes("!event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'f'"), 'PDF Ctrl+F lost its shift guard')
  assert.ok(view.includes("!event.shiftKey && !event.altKey && keyOf(event).toLowerCase() === 'h'"), 'PDF Ctrl+H lost its shift guard')
  const layer = readFileSync(join(root, 'src/components/NoteTextFieldLayer.tsx'), 'utf8')
  assert.ok(layer.includes("event.key === 'Tab'") && layer.includes('adjacentNoteTextField'))
  console.log('check-qol-night-pdf: ok')
} finally {
  await server.close()
}
