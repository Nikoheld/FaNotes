const assert = require('node:assert/strict')
const test = require('node:test')
const { serializeFamd } = require('./famd.cjs')
const { composeSidePages, readSidePages } = require('./side-pages-save.cjs')

/** A stroke on a page, `x` and `y` in fractions of it. `width`: px of the layout it was written in. */
const stroke = (name, x, y, { width = 3, color = '#111111' } = {}) => ({ id: name, color, brush: 'pen', opacity: 1, baseWidth: width, points: Array.from({ length: 6 }, (_, at) => ({ x: x + at * 0.02, y, pressure: 0.5, t: 1000 * (1 + x) + at * 8 })) })
const page = (number, strokes, sourceWidth = 820) => ({ page: number, width: 595, height: 842, ink: { schemaVersion: 1, paperStyle: 'blank', sourceWidth, sourceHeight: sourceWidth * 842 / 595, strokes } })
const file = (...pages) => serializeFamd('', { updatedAt: '2026-12-01T08:00:00.000Z', ink: { schemaVersion: 1, kind: 'fanotes-pdf-side-pages', pdf: 'a.pdf', updatedAt: '2026-12-01T08:00:00.000Z', ink: pages }, worksheets: [] }, 'v1')
const names = (text) => readSidePages(text).ink.ink.map((entry) => `${entry.page}:${entry.ink.strokes.map((one) => one.id).join('')}`).join(' ')
const [A, B, C, D] = [stroke('A', 0.1, 0.1), stroke('B', 0.1, 0.2), stroke('C', 0.1, 0.3), stroke('D', 0.5, 0.4)]

test('the file is what the board started from: its pages are written as they are', () => {
  const known = file(page(1, [A]))
  const source = file(page(1, [A, B]))
  assert.deepEqual(composeSidePages({ existing: known, source, known }), { text: source, changed: true, arrived: false })
  assert.deepEqual(composeSidePages({ existing: null, source, known: null }), { text: source, changed: true, arrived: false })
  // The file has gone since: nothing is there that could be newer.
  assert.equal(composeSidePages({ existing: null, source, known }).text, source)
})

test('a late save never takes away what another board has written since', () => {
  const next = composeSidePages({ existing: file(page(1, [A, C]), page(2, [D])), source: file(page(1, [A, B])), known: file(page(1, [A])) })
  assert.equal(names(next.text), '1:ABC 2:D')
  assert.equal(next.arrived, true)
  assert.equal(names(composeSidePages({ existing: file(page(1, [C])), source: file(page(1, [B])), known: null }).text), '1:BC')
})

test('what was erased on either side goes, and what was changed on the other stays', () => {
  const known = file(page(1, [A, B]), page(2, [D]))
  assert.equal(names(composeSidePages({ existing: file(page(1, [A, B, C]), page(2, [D])), source: file(page(1, [B])), known }).text), '1:BC')
  assert.equal(names(composeSidePages({ existing: file(page(1, [A])), source: file(page(1, [A, B, C]), page(2, [D])), known }).text), '1:AC')
  const moved = stroke('B', 0.4, 0.6)
  assert.equal(names(composeSidePages({ existing: file(page(1, [A])), source: file(page(1, [A, moved]), page(2, [D])), known }).text), '1:AB')
  // Both gave it a new colour: both stay.
  const two = composeSidePages({ existing: file(page(1, [A, { ...stroke('B', 0.1, 0.2, { color: '#ff0000' }) }]), page(2, [D])), source: file(page(1, [A, stroke('B', 0.1, 0.2, { color: '#0000ff' })]), page(2, [D])), known })
  assert.equal(names(two.text), '1:ABB 2:D')
})

test('the same strokes written in another layout are the same strokes', () => {
  // A window half as wide: line widths are px of it, positions have been there and back.
  const narrow = (one) => ({ ...one, baseWidth: one.baseWidth / 2, points: one.points.map((point) => ({ ...point, x: point.x * 410 / 410 + 1e-9, y: point.y })) })
  const known = file(page(1, [A, B]))
  const next = composeSidePages({ existing: file(page(1, [A, B, C])), source: file(page(1, [narrow(A), narrow(B), narrow(D)], 410)), known })
  assert.equal(names(next.text), '1:ABDC')
  const widths = readSidePages(next.text).ink.ink[0].ink.strokes.map((one) => one.baseWidth)
  assert.deepEqual(widths, [1.5, 1.5, 1.5, 1.5], 'the one from the file is as thick as the others')
})

test('a save that got through although nobody heard of it doubles nothing', () => {
  const [known, source] = [file(page(1, [A])), file(page(1, [A, B]))]
  assert.deepEqual(composeSidePages({ existing: file(page(1, [A, B])).replace('08:00:00', '09:00:00'), source, known }).changed, false)
  assert.equal(names(composeSidePages({ existing: file(page(1, [A, B, C])), source, known }).text), '1:ABC')
  // Drawn twice at one place is two strokes.
  assert.equal(names(composeSidePages({ existing: file(page(1, [A, C])), source: file(page(1, [A, B, B])), known }).text), '1:ABBC')
})

test('an opacity or a width that changed on the board is written', () => {
  const known = file(page(1, [A, B]))
  for (const changed of [{ ...A, opacity: 0.4 }, { ...A, baseWidth: 9 }]) {
    const next = composeSidePages({ existing: file(page(1, [A, B, C])), source: file(page(1, [changed, B])), known })
    assert.equal(next.changed, true)
    assert.ok(readSidePages(next.text).ink.ink[0].ink.strokes.some((one) => one.opacity === changed.opacity && one.baseWidth === changed.baseWidth))
  }
})

test('a file that cannot be read is never replaced', () => {
  for (const existing of ['', 'nur Text', '<!-- fanotes-famd:v1 {"ink":']) assert.throws(() => composeSidePages({ existing, source: file(page(1, [A])), known: null }), /nicht gelesen/u)
})
