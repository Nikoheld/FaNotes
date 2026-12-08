// Unit check: a PDF turn started with side pages must not land on another note opened during the board save.
import assert from 'node:assert/strict'
import { rotatePdfTurn } from '../src/lib/pdfRotateTurn.ts'

let shown = 'a.pdf'
const slowSave = () => new Promise((resolve) => setTimeout(() => resolve(true), 10))
// Note switched while the board saved: nothing is turned.
const pending = rotatePdfTurn({ path: 'a.pdf', rotation: 0, beforeTurn: slowSave, currentPath: () => shown })
shown = 'b.pdf'
assert.equal(await pending, null)
// Same note: quarter turn, wrapping at 360.
shown = 'a.pdf'
assert.equal(await rotatePdfTurn({ path: 'a.pdf', rotation: 0, beforeTurn: slowSave, currentPath: () => shown }), 90)
assert.equal(await rotatePdfTurn({ path: 'a.pdf', rotation: 270, beforeTurn: null, currentPath: () => shown }), 0)
// A refused save blocks the turn.
assert.equal(await rotatePdfTurn({ path: 'a.pdf', rotation: 90, beforeTurn: async () => false, currentPath: () => shown }), null)
// A first turn stored while this one waited on the save: this one adds to it instead of repeating it.
let turn = 0
const second = rotatePdfTurn({ path: 'a.pdf', rotation: 0, currentRotation: () => turn, beforeTurn: slowSave, currentPath: () => shown })
turn = 90
assert.equal(await second, 180, 'the turn reads the stored rotation after the save, not the render it was clicked in')
console.log('pdf-rotate-turn: ok')
