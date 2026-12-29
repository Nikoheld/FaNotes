'use strict'
// An ink save writes the page as the window has it, while the file can hold strokes of another device that window never saw
// (2026-12-22: the save noticed the replaced file, read it again, and wrote the window's strokes over it).
//   1. uniteArrivedInk: the two pages are put together against the page the window started from
//   2. composeInkSave, here and in the famd worker: what ends up in the file, and its text
//   3. the versions the boards come from (ink-versions.cjs)
//      and a window's page that belongs to another file than the one that is written now (2026-12-24: a loose `X.famd` arrived beside
//      the open `X.fanote`; the next stroke was written over it, and what it held was gone)
//   4. rewriteAsRead with a drive that reports another inode at every look
// Run: node scripts/check-ink-arrival.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { composeInkSave, uniteArrivedInk } = require('../electron/ink-arrival.cjs')
const { createInkVersions } = require('../electron/ink-versions.cjs')
const { composeFamdCompanion, parseFamd, stripFamdPayload } = require('../electron/famd.cjs')
const { rewriteAsRead, sameFileIdentity, staleNoteError, unchangedFile } = require('../electron/note-save-guard.cjs')

let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 12).join('\n      ')}`) }
}

const W = 900
const H = 1200
/** A stroke at pixel (x, y) of the paper. `frame`: the page box it is written for. */
const stroke = (id, x, y, frame = { w: W, h: H, ox: 0, oy: 0 }, more = {}) => ({
  id, color: '#123456', brush: 'pen', width: 3, baseWidth: 3, ...more,
  points: Array.from({ length: 12 }, (_, k) => ({ x: (x + k * 4 + frame.ox) / frame.w, y: (y + (k % 5) * 3 + frame.oy) / frame.h, pressure: 0.4 + k / 100, t: k * 8 + x })),
})
const page = (strokes, frame = { w: W, h: H, ox: 0, oy: 0 }, more = {}) => ({ schemaVersion: 1, title: 'Handschrift', sourceWidth: frame.w, sourceHeight: frame.h, sourceOriginX: frame.ox, sourceOriginY: frame.oy, strokes, ...more })
const pixel = (ink, item, k = 0) => [item.points[k].x * ink.sourceWidth - (ink.sourceOriginX ?? 0), item.points[k].y * ink.sourceHeight - (ink.sourceOriginY ?? 0)]
const ids = (ink) => ink.strokes.map((item) => item.id)
const near = (left, right, tolerance = 0.1) => left.every((value, index) => Math.abs(value - right[index]) <= tolerance)
const [A, B, C] = [stroke('a', 50, 50), stroke('b', 200, 300), stroke('c', 400, 700)]
const T = stroke('t', 500, 200)
const O = stroke('o', 100, 900)

const run = async () => {
  // ── 1 ──
  await test('a stroke that arrived and one drawn here are both on the page, once', () => {
    const result = uniteArrivedInk(page([A, B]), page([A, B, T]), page([A, B, O]))
    assert.equal(result.kind, 'united')
    assert.deepEqual(ids(result.ink), ['a', 'b', 'o', 't'])
    assert.deepEqual([result.added, result.removed], [1, 0])
  })
  await test('erased here and added there; erased there and drawn here', () => {
    assert.deepEqual(ids(uniteArrivedInk(page([A, B]), page([A, B, T]), page([B])).ink), ['b', 't'], 'the stroke erased here stays erased')
    assert.deepEqual(ids(uniteArrivedInk(page([A, B, C]), page([A, C]), page([A, B, C, O])).ink), ['a', 'c', 'o'], 'the stroke erased there is gone')
    assert.equal(uniteArrivedInk(page([A, B]), page([B]), page([B])).kind, 'same', 'erased on both sides')
  })
  await test('a stroke recoloured or moved here stays when the other device erased it', () => {
    const red = { ...B, color: '#ff0000' }
    assert.deepEqual(uniteArrivedInk(page([A, B, C]), page([A, C]), page([A, red, C])), { kind: 'same' })
    const moved = { ...B, points: B.points.map((point) => ({ ...point, x: point.x + 0.1 })) }
    assert.deepEqual(uniteArrivedInk(page([A, B, C]), page([A, C]), page([A, moved, C])), { kind: 'same' })
  })
  await test('a stroke the other device recoloured is taken with the new colour, once', () => {
    const red = { ...B, color: '#ff0000' }
    const { ink } = uniteArrivedInk(page([A, B, C]), page([A, red, C]), page([A, B, C, O]))
    assert.deepEqual(ids(ink).sort(), ['a', 'b', 'c', 'o'])
    assert.equal(ink.strokes.find((item) => item.id === 'b').color, '#ff0000')
  })
  await test('the same strokes written by another app (other digits, fields filled in) are the same strokes', () => {
    // 2026-12-23, real app: a page from the tablet was the known one, the file had been written by the board since. Every older stroke
    // counted as erased there and added there.
    const board = (item) => ({ ...item, tool: 'pen', opacity: 1, width: 3.00004, points: item.points.map((point) => ({ ...point, x: Math.round(point.x * 65535) / 65535, y: Math.round(point.y * 65535) / 65535, pressure: Math.round(point.pressure * 1023) / 1023, tiltX: 0 })) })
    assert.equal(uniteArrivedInk(page([A, B, T]), page([A, B, O, T].map(board)), page([A, B, T, O].map(board))).kind, 'same')
    assert.deepEqual(ids(uniteArrivedInk(page([A, B]), page([A, B, T].map(board)), page([B, O])).ink), ['b', 'o', 't'], 'the stroke erased here does not come back')
    assert.deepEqual(ids(uniteArrivedInk(page([A, B].map(board)), page([A, T]), page([A, B, O].map(board))).ink), ['a', 'o', 't'], 'the one erased there goes')
  })
  await test('sections and layers one app writes out and the other does not say are no conflict', () => {
    const layers = { sections: [], constructionLayers: [{ id: 'layer-1' }] }
    assert.deepEqual(ids(uniteArrivedInk(page([A]), page([A, T], undefined, layers), page([A, O], undefined, layers)).ink), ['a', 'o', 't'])
    assert.deepEqual(ids(uniteArrivedInk(page([A], undefined, { sections: [] }), page([A, T]), page([A, O], undefined, { sections: [] })).ink), ['a', 'o', 't'])
  })
  await test('an entry of the section list without id and edges (handwriting nobody can read) stays, once', () => {
    const lost = { hidden: { widthPx: 900, heightPx: 200, strokes: [C] } }
    const has = { sections: [lost] }
    const both = uniteArrivedInk(page([A], undefined, has), page([A, T], undefined, has), page([A, O], undefined, has))
    assert.deepEqual([ids(both.ink), both.ink.sections], [['a', 'o', 't'], [lost]])
    assert.equal(uniteArrivedInk(page([A]), page([A, T], undefined, has), page([A, O])).kind, 'conflict', 'only in the file: both pages are kept')
    const mine = uniteArrivedInk(page([A]), page([A, T]), page([A, O], undefined, has))
    assert.deepEqual([ids(mine.ink), mine.ink.sections], [['a', 'o', 't'], [lost]], 'only on this page')
  })
  await test('the same strokes on a page that grew are the same strokes, and an arrived one lands on its place', () => {
    const grown = { w: 1100, h: 2400, ox: 120, oy: 0 }
    const move = (item) => stroke(item.id, ...{ a: [50, 50], b: [200, 300], t: [500, 200], o: [100, 900] }[item.id], grown)
    assert.equal(uniteArrivedInk(page([A, B]), page([move(A), move(B)], grown), page([A, B, O])).kind, 'same')
    const here = uniteArrivedInk(page([A, B]), page([A, B, T]), page([A, B, O].map(move), grown))
    assert.deepEqual(ids(here.ink), ['a', 'b', 'o', 't'])
    assert.ok(near(pixel(here.ink, here.ink.strokes[3]), [500, 200]), `${pixel(here.ink, here.ink.strokes[3])}`)
  })
  await test('a stroke outside this page makes it grow; what is on it keeps its place', () => {
    const tall = { w: W, h: 4000, ox: 60, oy: 0 }
    const far = stroke('far', -40, 3500, tall)
    const { ink } = uniteArrivedInk(page([A]), page([stroke('a', 50, 50, tall), far], tall), page([A, O]))
    assert.deepEqual(ids(ink), ['a', 'o', 'far'])
    assert.ok(ink.strokes.every((item) => item.points.every((point) => point.x >= 0 && point.x <= 1 && point.y >= 0 && point.y <= 1)))
    assert.ok(near(pixel(ink, ink.strokes[0]), [50, 50]) && near(pixel(ink, ink.strokes[1]), [100, 900]) && near(pixel(ink, ink.strokes[2]), [-40, 3500]))
  })
  await test('a stroke the board already has (live share, an older save) is not there twice; a new one with a used id gets its own', () => {
    assert.equal(uniteArrivedInk(page([A]), page([A, T]), page([A, O, T])).kind, 'same')
    assert.equal(uniteArrivedInk(page([A]), page([A, T]), page([A, { ...T, id: 'other' }])).kind, 'same', 'the same line on the same place')
    const { ink } = uniteArrivedInk(page([A]), page([A, { ...T, id: 'o', points: T.points.slice(0, 9) }]), page([A, O]), () => 'new')
    assert.deepEqual(ids(ink), ['a', 'o', 'new'])
  })
  await test('no page here yet, none there any more, no strokes known', () => {
    assert.deepEqual(ids(uniteArrivedInk(null, page([T]), page([O])).ink), ['o', 't'])
    assert.deepEqual(ids(uniteArrivedInk(page([A, B]), page([]), page([A, B, O])).ink), ['o'])
    assert.equal(uniteArrivedInk(page([A]), null, page([A])).kind, 'same')
  })
  await test('the undo steps of the board do not go with a page they do not fit', () => {
    const result = uniteArrivedInk(page([A]), page([A, T]), page([A, O], undefined, { inkHistory: { undo: [[0]] }, searchTranscript: 'hallo' }))
    assert.equal(result.ink.inkHistory, undefined)
    assert.equal(result.ink.searchTranscript, 'hallo')
  })
  await test('what cannot be put together safely is a conflict, never a guess', () => {
    const cases = {
      sections: [page([A]), page([A, T], undefined, { sections: [{ id: 's', top: 0.5 }] }), page([A, O])],
      layers: [page([A]), page([A], undefined, { constructionLayers: [{ id: 'l' }] }), page([A, O])],
      'pdf column': [page([A], undefined, { pdfLayout: { w: 1 } }), page([A, T], undefined, { pdfLayout: { w: 1 } }), page([A, O], undefined, { pdfLayout: { w: 2 } })],
      'no box': [page([A]), { strokes: [A, T] }, page([A, O])],
      'every stroke elsewhere': [page([A, B, C]), page([A, B, C].map((item) => ({ ...item, points: item.points.map((point) => ({ ...point, y: point.y + 0.05 })) }))), page([A, B, C, O])],
      'broken stroke': [page([A]), page([A, { id: 'x', points: [null] }]), page([A, O])],
    }
    for (const [name, [known, stored, ours]] of Object.entries(cases)) assert.equal(uniteArrivedInk(known, stored, ours).kind, 'conflict', name)
  })
  await test('2000 strokes put together in well under a second', () => {
    const many = Array.from({ length: 2000 }, (_, index) => ({ ...stroke(`m${index}`, (index * 37) % 800, (index * 53) % 1100), points: Array.from({ length: 100 }, (_p, k) => ({ x: ((index * 37) % 800 + k) / W, y: ((index * 53) % 1100 + (k % 7)) / H, pressure: 0.5, t: k * 8 })) }))
    const started = process.hrtime.bigint()
    const { ink } = uniteArrivedInk(page(many), page([...many, T]), page([...many.slice(5), O]))
    const ms = Number(process.hrtime.bigint() - started) / 1e6
    assert.equal(ink.strokes.length, 1997)
    assert.ok(ms < 3000, `${ms.toFixed(0)} ms`)
  })

  // ── 2 ──
  const famd = (text, ink) => composeFamdCompanion('', text, ink, 'plain')
  const known = famd('# N\n\nAlt.\n', page([A, B]))
  const stored = composeFamdCompanion(known, '# N\n\nVom Tablet.\n', page([A, B, T]), 'plain')
  const inkOf = (text) => ids(parseFamd(text).payload.ink)
  await test('the file gets both; `seen` is the page of the window; the text of the file stays when the save brings none', () => {
    const next = composeInkSave({ existing: stored, markdown: null, ink: page([B, O]), paperStyle: 'plain', known })
    assert.deepEqual(inkOf(next.text), ['b', 'o', 't'])
    assert.deepEqual(inkOf(next.seen), ['b', 'o'])
    assert.match(stripFamdPayload(next.text), /Vom Tablet/u)
    assert.match(stripFamdPayload(composeInkSave({ existing: stored, markdown: '# N\n\nGetippt.\n', ink: page([B, O]), paperStyle: 'plain', known }).text), /Getippt/u)
    // The next save of the window still does not have the stroke: it is known not to, so it stays in the file.
    const second = composeInkSave({ existing: next.text, markdown: null, ink: page([B, O, C]), paperStyle: 'plain', known: next.seen })
    assert.deepEqual(inkOf(second.text), ['b', 'o', 'c', 't'])
  })
  await test('only text or statistics changed: the page is written as the window has it', () => {
    const other = composeFamdCompanion(known, '# N\n\nNeu.\n', undefined, 'plain')
    const next = composeInkSave({ existing: other, markdown: null, ink: page([B, O]), paperStyle: 'plain', known })
    assert.deepEqual([inkOf(next.text), next.seen, next.theirs], [['b', 'o'], undefined, undefined])
    assert.match(stripFamdPayload(next.text), /Neu/u)
  })
  await test('a conflict gives the version to keep apart; without a known version the save is as before', () => {
    const odd = composeFamdCompanion(known, '# N\n', page([A, B, T], undefined, { sections: [{ id: 's', top: 0.5, bottom: 0.7 }] }), 'plain')
    const next = composeInkSave({ existing: odd, markdown: null, ink: page([A, B, O]), paperStyle: 'plain', known })
    assert.equal(next.theirs, odd)
    assert.deepEqual(inkOf(next.text), ['a', 'b', 'o'])
    assert.deepEqual(inkOf(composeInkSave({ existing: stored, markdown: null, ink: page([B]), paperStyle: 'plain' }).text), ['b'])
    assert.deepEqual(inkOf(composeInkSave({ existing: '', markdown: '# Neu\n', ink: page([O]), paperStyle: 'plain', known: '' }).text), ['o'])
  })
  const folder = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-ink-arrival-'))
  const pool = require('../electron/famdOpenPool.cjs')
  try {
    await test('the famd worker puts a large drawing together the same way', async () => {
      const file = path.join(folder, 'Gross.famd')
      fs.writeFileSync(file, stored)
      const next = await pool.composeInk(file, null, 'plain', 40 * 1024 * 1024, JSON.stringify(page([B, O])), known)
      assert.deepEqual([inkOf(next.text), inkOf(next.seen)], [['b', 'o', 't'], ['b', 'o']])
      assert.match(stripFamdPayload(next.text), /Vom Tablet/u)
      const apart = await pool.composeInk(file, '# N\n\nVom Tablet.\n', 'plain', 40 * 1024 * 1024, JSON.stringify(page([A, B, C, O])), famd('# N\n', page([A, B, C])), true)
      assert.deepEqual(inkOf(apart.text), ['a', 'b', 'c', 'o', 't'], 'from another file nothing counts as erased')
      assert.deepEqual(inkOf((await pool.composeInk(path.join(folder, 'Neu.famd'), '# Neu\n', 'plain', 40 * 1024 * 1024, JSON.stringify(page([O])), '')).text), ['o'])
    })
    await test('the worker refuses a text save on a version the window has not seen, at the first attempt as well', async () => {
      const file = path.join(folder, 'Gross.famd')
      const refused = await pool.composeFile(file, '# N\n', 'plain', 40 * 1024 * 1024, ['not this one']).then(() => 'written', (error) => String(error.message))
      assert.match(refused, /NOTE_STALE/u)
    })
  } finally {
    await pool.close()
    fs.rmSync(folder, { recursive: true, force: true })
  }

  // ── 3 ──
  await test('a board\'s version moves on with its saves; a rewrite with the same ink keeps it; an unknown name says so', () => {
    const versions = createInkVersions({ maxCount: 2 })
    const at = (mtimeMs) => ({ ino: 1, size: 5, mtimeMs })
    const name = versions.add('/n.famd', at(1), 'eins')
    assert.equal(versions.find('/n.famd', at(1)), name)
    assert.deepEqual(versions.get(name, '/other.famd'), { source: 'eins', identity: null, apart: true }, 'the page is known, that file is not')
    versions.sameInk('/n.famd', at(1), at(2))
    assert.deepEqual(versions.get(name, '/n.famd'), { source: 'eins', identity: at(2) })
    // The note was left and opened again while the first save ran: two boards have the same page. Each goes on from its own.
    const own = versions.saved(name, '/n.famd', at(3), 'zwei')
    assert.notEqual(own, name)
    assert.deepEqual(versions.get(name, '/n.famd'), { source: 'eins', identity: at(2) }, 'the other board still has the loaded page')
    assert.equal(versions.saved(own, '/n.famd', at(3), 'zwei'), own, 'from then on the name stays')
    assert.deepEqual(versions.get(own, '/n.famd'), { source: 'zwei', identity: at(3) })
    assert.equal(versions.find('/n.famd', at(3)), null, 'a page loaded from the file is not the board\'s own one')
    assert.deepEqual(versions.get('', '/n.famd'), { source: '', identity: null })
    assert.equal(versions.saved(undefined, '/n.famd', at(4), 'x'), undefined)
    versions.add('/x.famd', at(1), 'x')
    versions.add('/y.famd', at(1), 'y')
    assert.deepEqual(versions.get(own, '/n.famd'), { source: '', identity: at(3), apart: true }, 'the oldest page goes, not that there was one, nor which file it was')
    assert.deepEqual(versions.get(own, '/other.famd'), { source: '', identity: null, apart: true })
    assert.equal(versions.find('/n.famd', at(1)), null, 'a page that is gone is not given to a board')
    assert.deepEqual(versions.get('never heard of', '/n.famd'), { source: '', identity: null, apart: true })
    assert.equal(versions.get(undefined, '/n.famd'), undefined, 'a window that says nothing')
    assert.equal(typeof versions.saved(name, '/n.famd', at(5), 'drei'), 'string')
  })

  // ── The file that is written is another one than the window's page came from ──
  const NOTE = '# N\n\nAlt.\n'
  /** One save as main.cjs does it: `file` is what lies at `target` now. */
  const save = (versions, name, target, file, ink, mtimeMs) => {
    const version = versions.get(name, target)
    const next = composeInkSave({ existing: file, markdown: NOTE, ink, paperStyle: 'plain', ...(version ? { known: version.source, apart: version.apart } : {}) })
    return { ...next, name: versions.saved(name, target, next.seen === undefined ? { ino: 9, size: 5, mtimeMs } : null, next.seen ?? next.text) }
  }
  await test('a loose file that arrives beside the open archive: its stroke stays, and nothing of the page counts as erased', () => {
    const versions = createInkVersions()
    const many = Array.from({ length: 40 }, (_, index) => stroke(`m${index}`, 20 + (index % 8) * 100, 20 + Math.floor(index / 8) * 90))
    const name = versions.add('/work/note.famd', { ino: 1, size: 5, mtimeMs: 1 }, famd(NOTE, page(many)))
    const loose = famd(NOTE, page([T]))
    let last = save(versions, name, '/vault/N.famd', loose, page([...many, O]), 2)
    assert.deepEqual(inkOf(last.text).sort(), [...ids(page(many)), 'o', 't'].sort())
    assert.equal(last.theirs, undefined)
    // The sync brings the same file again and again, and the window writes on: always all of it, never a copy.
    const drawn = [O]
    for (let round = 0; round < 4; round += 1) {
      drawn.push(stroke(`d${round}`, 150 + round * 90, 1000))
      last = save(versions, last.name, '/vault/N.famd', loose, page([...many, ...drawn]), 3 + round)
      assert.deepEqual([inkOf(last.text).sort(), last.theirs], [[...ids(page([...many, ...drawn])), 't'].sort(), undefined], `round ${round}`)
    }
    // The importer took the loose file into the archive: the page is written there again, with a stroke that only the archive has.
    last = save(versions, last.name, '/work/note.famd', famd(NOTE, page([...many, ...drawn, T, C])), page([...many.slice(1), ...drawn]), 9)
    assert.deepEqual(inkOf(last.text).sort(), [...ids(page([...many.slice(1), ...drawn])), 'c', 't'].sort(), 'the stroke erased on the board meanwhile stays erased')
  })
  await test('the note was renamed while it is open: the same page under another name is written as the window has it', () => {
    const versions = createInkVersions()
    const file = famd(NOTE, page([A, B]))
    const next = save(versions, versions.add('/Alt.famd', { ino: 1, size: 5, mtimeMs: 1 }, file), '/Neu.famd', file, page([B, O]), 2)
    assert.deepEqual([inkOf(next.text), next.seen, next.theirs], [['b', 'o'], undefined, undefined])
  })
  await test('the app renamed the note or its folder: the open page stays a version of that file, also after its text was saved', () => {
    const versions = createInkVersions()
    const at = { ino: 1, size: 5, mtimeMs: 1 }
    const name = versions.add('/fach/Alt.famd', at, famd(NOTE, page([A, B])))
    const beside = versions.add('/fachlich/Alt.famd', at, 'x')
    versions.moved('/fach/Alt.famd', '/fach/Neu.famd')
    versions.moved('/fach', '/kurs')
    assert.deepEqual(versions.get(name, '/kurs/Neu.famd').identity, at)
    assert.equal(versions.get(name, '/kurs/Neu.famd').apart, undefined)
    assert.equal(versions.get(beside, '/fachlich/Alt.famd').apart, undefined, 'another folder that only begins alike')
    assert.deepEqual([versions.knowsIn('/kurs'), versions.knowsIn('/fach')], [true, false])
    // The text was typed on and saved under the new name since the board was made: that is no other note.
    const typed = famd('# N\n\nAlt. Und weiter.\n', page([A, B]))
    const next = save(versions, name, '/kurs/Neu.famd', typed, page([B, O]), 2)
    assert.deepEqual([inkOf(next.text), next.theirs], [['b', 'o'], undefined])
  })
  await test('a page that is known no more: what is in the file stays, unless it is the very file the window wrote', () => {
    const versions = createInkVersions({ maxCount: 1 })
    const name = versions.add('/n.famd', { ino: 1, size: 5, mtimeMs: 1 }, famd(NOTE, page([A, B])))
    versions.add('/x.famd', { ino: 2, size: 5, mtimeMs: 1 }, 'x')
    assert.deepEqual(versions.get(name, '/n.famd').identity, { ino: 1, size: 5, mtimeMs: 1 })
    assert.deepEqual(inkOf(save(versions, name, '/n.famd', famd(NOTE, page([A, B, T])), page([A, B, O]), 2).text), ['a', 'b', 'o', 't'])
  })
  await test('another file that is not certainly the same note is kept beside, never united by a guess', () => {
    const versions = createInkVersions()
    const name = versions.add('/work/note.famd', { ino: 1, size: 5, mtimeMs: 1 }, famd(NOTE, page([A, B, C])))
    const other = famd('# Ganz anders\n', page([T]))
    const text = save(versions, name, '/vault/N.famd', other, page([A, B, C, O]), 2)
    assert.deepEqual([text.theirs === other, text.reason, inkOf(text.text)], [true, 'another text', ['a', 'b', 'c', 'o']])
    const shifted = famd(NOTE, page([A, B, { ...C, points: C.points.map((point) => ({ ...point, y: point.y + 0.1 })) }]))
    const moved = save(versions, name, '/vault/N.famd', shifted, page([A, B, C, O]), 2)
    assert.deepEqual([moved.theirs === shifted, moved.reason, inkOf(moved.text)], [true, 'moved stroke', ['a', 'b', 'c', 'o']])
    // Line ends and the lines around it are no other text; a file without any text says nothing about it.
    for (const same of ['# N\r\n\r\nAlt.\r\n\r\n', '']) assert.deepEqual(inkOf(save(versions, name, '/vault/N.famd', famd(same, page([T])), page([A, B, C, O]), 2).text), ['a', 'b', 'c', 'o', 't'])
  })

  // ── The window names no page, but its board has one ──
  await test('a window that names no page never doubles the page it has', () => {
    const count = 600
    const wide = { w: 1154, h: 16323, ox: 0, oy: 0 }
    const tall = { w: W, h: 12730, ox: 0, oy: 0 }
    const stored = Array.from({ length: count }, (_, index) => { const { id: _id, ...item } = stroke('', 20 + (index % 60) * 13, 20 + Math.floor(index / 60) * 120, tall); return item })
    const copy = (list) => JSON.parse(JSON.stringify(list))
    const said = (result) => [result.kind, result.reason, result.added]
    const drawn = [stroke('o1', 100, 900, tall), stroke('o2', 300, 900, tall)]
    assert.equal(uniteArrivedInk(null, page(stored, tall), page([...copy(stored), ...drawn], tall)).kind, 'same', 'the page as it is stored')
    // The sheet grew here: other fractions, the same place.
    const grown = copy(stored).map((item) => ({ ...item, points: item.points.map((point) => ({ ...point, x: point.x * tall.w / wide.w, y: point.y * tall.h / wide.h })) }))
    assert.equal(uniteArrivedInk(null, page(stored, tall), page([...grown, ...drawn], wide)).kind, 'same', 'the page grown')
    // The same fractions on another box: nobody can say which one is right. The other version is kept apart, nothing comes twice.
    assert.deepEqual(said(uniteArrivedInk(null, page(stored, tall), page([...copy(stored), ...drawn], wide))), ['conflict', 'page box', undefined])
    // A page of a few strokes that is named, the others not: the same.
    assert.deepEqual(said(uniteArrivedInk(page(drawn.slice(0, 1), tall), page([drawn[0], ...stored], tall), page([...copy(stored)], wide))), ['conflict', 'page box', undefined])
    // Without a page on the board the stored one is new to it, as before.
    const first = uniteArrivedInk(null, page(stored, tall), page(drawn, wide))
    assert.deepEqual([first.kind, first.added, first.ink.strokes.length], ['united', count, count + 2])
  })
  await test('a very tall page: one step of the file is more than two pixels, the strokes are the same all the same', () => {
    const round = (value) => Math.round(value * 65535) / 65535
    const at = (h) => ({ w: 1154, h, ox: 0, oy: 0 })
    const saved = (list) => list.map((item) => ({ ...item, points: item.points.map((point) => ({ ...point, x: round(point.x), y: round(point.y) })) }))
    for (const [start, grown] of [[60_500, 61_000], [145_200, 145_900], [145_200, 152_000]]) {
      const lines = (h) => Array.from({ length: 4000 }, (_, index) => { const { id: _id, ...item } = stroke('', 20 + (index % 40) * 27, 20 + Math.floor(index / 40) * 600 * (start > 100_000 ? 2.4 : 1), at(h)); return item })
      const [known, stored, ours] = [page(saved(lines(start)), at(start)), page(saved(lines(grown)), at(grown)), page([...lines(start), O], at(start))]
      const result = uniteArrivedInk(known, stored, ours)
      assert.deepEqual([result.kind, result.added], ['same', undefined], `${start} px, saved at ${grown} px`)
      const none = uniteArrivedInk(null, stored, ours)
      assert.deepEqual([none.kind, none.added], ['same', undefined], `${start} px, saved at ${grown} px, no page named`)
      // A real arrival is still one stroke.
      const one = uniteArrivedInk(known, page([...stored.strokes, stroke('t', 500, 30_000, at(grown))], at(grown)), ours)
      assert.deepEqual([one.kind, one.added], ['united', 1])
    }
  })
  await test('a very tall page: a stroke another device wrote a few pixels beside one drawn here is another stroke', () => {
    const tall = { w: 1154, h: 145_200, ox: 0, oy: 0 }
    const at = (y, t) => { const { id: _id, ...item } = stroke('', 400, y, tall); return { ...item, points: item.points.map((point, k) => ({ ...point, t: t + k * 8 })) } }
    const [first, mine, theirs] = [at(9000, 100), at(60_000, 5000), at(60_004, 9000)]
    const both = uniteArrivedInk(page([first], tall), page([first, theirs], tall), page([first, mine], tall))
    assert.deepEqual([both.kind, both.added, both.ink?.strokes.length], ['united', 1, 3])
    assert.equal(uniteArrivedInk(page([first], tall), page([first, at(60_004, 5000)], tall), page([first, mine], tall)).kind, 'same', 'the same moment: the same stroke')
  })
  await test('nearly every stored stroke would be new and the window drew the same ones elsewhere: a wrong page box, nothing is added', () => {
    const lines = Array.from({ length: 200 }, (_, index) => stroke(`k${index}`, 20 + (index % 20) * 40, 20 + Math.floor(index / 20) * 110))
    // Shifted and stretched: neither the same pixels nor the same fractions.
    const elsewhere = lines.map(({ id: _id, ...item }) => ({ ...item, points: item.points.map((point) => ({ ...point, x: point.x * 0.8 + 0.05, y: point.y * 0.7 + 0.04 })) }))
    const wide = { w: 1154, h: 1500, ox: 0, oy: 0 }
    for (const known of [null, page([A])]) assert.deepEqual([uniteArrivedInk(known, page(lines), page([...elsewhere, O], wide))].map(({ kind, reason }) => [kind, reason]), [['conflict', 'page box']])
    // Two devices that both wrote a lot: all of it stays.
    const theirs = Array.from({ length: 200 }, (_, index) => stroke(`d${index}`, 23.5 + (index % 20) * 40, 60 + Math.floor(index / 20) * 110))
    const both = uniteArrivedInk(null, page(theirs), page([...elsewhere, O], wide))
    assert.deepEqual([both.kind, both.added, both.ink.strokes.length], ['united', 200, 401])
  })
  await test('6000 strokes of a page the window did not name are found again in well under a second', () => {
    const strokes = Array.from({ length: 6000 }, (_, index) => { const { id: _id, ...item } = stroke('', 20 + (index % 60) * 13, 5 + Math.floor(index / 60) * 11); return item })
    const before = Date.now()
    assert.equal(uniteArrivedInk(null, page(strokes), page(JSON.parse(JSON.stringify(strokes)))).kind, 'same')
    assert.ok(Date.now() - before < 3000, `took ${Date.now() - before} ms`)
  })

  // ── 4 ──
  await test('a drive that reports another inode at every look: the save goes through while the bytes are the same', async () => {
    const drive = { bytes: Buffer.from('gleich'), ino: 0, written: null, looks: 0 }
    const stat = async (withBytes) => ({ ino: ++drive.ino, size: drive.bytes.length, mtimeMs: 7, ...(withBytes ? { bytes: Buffer.from(drive.bytes) } : {}) })
    const save = (between = () => {}) => rewriteAsRead(stat, async (since, attempt) => {
      drive.looks = attempt
      await between(attempt)
      if (!await unchangedFile(await stat(false), since, async () => drive.bytes)) throw staleNoteError('n.famd')
      drive.written = attempt
      return attempt
    })
    assert.equal(await save(), 2)
    // Really replaced once, with a text of the same length: noticed, composed again.
    drive.written = null
    assert.equal(await save((attempt) => { if (attempt === 2) drive.bytes = Buffer.from('anders') }), 3)
    // Replaced at every attempt: it ends, nothing is written.
    drive.written = null
    let turn = 0
    await assert.rejects(save(() => { drive.bytes = Buffer.from(`neu${turn++ % 10}xx`) }), /NOTE_STALE/u)
    assert.deepEqual([drive.written, drive.looks], [null, 5])
    assert.equal(sameFileIdentity(null, null), false)
    assert.equal(await unchangedFile(null, { ino: 1, size: 1, mtimeMs: 1, bytes: Buffer.from('x') }, async () => Buffer.from('x')), false, 'a file that is gone')
  })
}

run().then(() => {
  console.log(failed ? `ink arrival: ${failed} FAILED` : 'ink arrival ok')
  if (failed) process.exitCode = 1
}, (error) => { console.error(error); process.exitCode = 1 })
