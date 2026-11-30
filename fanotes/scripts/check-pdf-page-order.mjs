import assert from 'node:assert/strict'
import { PDFDocument, degrees } from 'pdf-lib'
import { movePage, buildPdfWithPages, buildPdfFromEntries, rotateEntry, insertAfter, moveEntry } from '../src/lib/pdfPageOrder.ts'

assert.deepEqual(movePage([1, 2, 3, 4], 0, 2), [2, 3, 1, 4])
assert.deepEqual(movePage([1, 2, 3], 2, 0), [3, 1, 2])
assert.deepEqual(movePage([1, 2], 0, 5), [1, 2])

const source = await PDFDocument.create()
for (const width of [100, 200, 300, 400]) source.addPage([width, 50])
const bytes = await source.save()
const out = await PDFDocument.load(await buildPdfWithPages(bytes, [3, 1]))
assert.equal(out.getPageCount(), 2)
assert.deepEqual(out.getPages().map((page) => page.getWidth()), [300, 100])
await assert.rejects(() => buildPdfWithPages(bytes, []))
await assert.rejects(() => buildPdfWithPages(bytes, [9]))

const entries = [{ id: 1, src: 1, rot: 0 }, { id: 2, src: 3, rot: 0 }]
assert.equal(rotateEntry(entries, 1, 90)[1].rot, 90)
assert.equal(rotateEntry(entries, 1, -90)[1].rot, 270)
assert.equal(rotateEntry(entries, 9, 90), entries)
assert.deepEqual(insertAfter(entries, 0, { id: 3, src: 0, rot: 0 }).map((e) => e.id), [1, 3, 2])
assert.deepEqual(insertAfter(entries, -1, { id: 3, src: 0, rot: 0 }).map((e) => e.id), [3, 1, 2])
assert.deepEqual(moveEntry(entries, 0, 1).map((e) => e.id), [2, 1])
const built = await PDFDocument.load(await buildPdfFromEntries(bytes, [
  { id: 1, src: 2, rot: 90 }, { id: 2, src: 2, rot: 0 }, { id: 3, src: 0, rot: 0, blank: 'grid' }, { id: 4, src: 0, rot: 0, blank: 'lined' },
]))
assert.equal(built.getPageCount(), 4)
assert.equal(built.getPage(0).getRotation().angle, 90)
assert.equal(built.getPage(1).getRotation().angle, 0)
assert.deepEqual([built.getPage(2).getWidth(), built.getPage(3).getWidth()], [200, 200])
await assert.rejects(() => buildPdfFromEntries(bytes, [{ id: 1, src: 9, rot: 0 }]))
await assert.rejects(() => buildPdfFromEntries(bytes, []))
// A blank page after a /Rotate page keeps that page's orientation (the media box alone says portrait for a turned page).
const turned = await PDFDocument.create()
turned.addPage([200, 100]).setRotation(degrees(90))
turned.addPage([200, 100])
const turnedBytes = await turned.save()
const afterTurned = await PDFDocument.load(await buildPdfFromEntries(turnedBytes, [
  { id: 1, src: 1, rot: 0 }, { id: 2, src: 0, rot: 0 }, { id: 3, src: 1, rot: 90 }, { id: 4, src: 0, rot: 0 }, { id: 5, src: 2, rot: 0 }, { id: 6, src: 0, rot: 90 },
]))
assert.deepEqual(afterTurned.getPages().map((page) => page.getRotation().angle), [90, 90, 180, 180, 0, 90])
const leading = await PDFDocument.load(await buildPdfFromEntries(turnedBytes, [{ id: 1, src: 0, rot: 0 }, { id: 2, src: 1, rot: 0 }]))
assert.equal(leading.getPage(0).getRotation().angle, 90)
console.log('pdf page order: ok')
