// Unit check: a PDF loaded while the view waits for the note's frame is destroyed when the view is torn down first.
import assert from 'node:assert/strict'
import { createAdoptHold } from '../src/lib/pdfAdoptHold.ts'

const task = () => ({ destroyed: 0, destroy() { this.destroyed += 1; return Promise.resolve() } })
// Torn down while waiting: destroyed once, never adopted.
let adopted = 0
let leaked = task()
let hold = createAdoptHold()
hold.hold(leaked, () => { adopted += 1 })
hold.discard()
hold.discard()
assert.equal(leaked.destroyed, 1)
assert.equal(adopted, 0)
// Frame known first: adopted, and a later teardown does not destroy the adopted document.
const kept = task()
hold = createAdoptHold()
hold.hold(kept, () => { adopted += 1 })
hold.release()
hold.discard()
assert.equal(adopted, 1)
assert.equal(kept.destroyed, 0)
// A destroy that throws or rejects never escapes.
hold = createAdoptHold()
hold.hold({ destroy: () => { throw new Error('x') } }, () => {})
hold.discard()
hold.hold({ destroy: () => Promise.reject(new Error('y')) }, () => {})
hold.discard()
await new Promise((resolve) => setTimeout(resolve, 5))
console.log('pdf-adopt-hold: ok')
// Wiring contract (source level; the real-app open path is covered by the pdf desktop checks): the viewer's open
// effect holds a waiting document and discards it on teardown, and rotating re-checks the note after the save.
import fs from 'node:fs'
const view = fs.readFileSync(new URL('../src/components/PdfNoteView.tsx', import.meta.url), 'utf8')
assert.match(view, /createAdoptHold\(\)/u)
assert.match(view, /waiting\.hold\(task,/u)
assert.match(view, /alive = false\n\s+waiting\.discard\(\)/u)
assert.match(view, /rotatePdfTurn\(\{/u)
