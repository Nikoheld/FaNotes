'use strict'

// Whether the note under a name is the one a page of handwriting was made on (ink-identity.cjs), and what the versions the
// boards come from know of it. Through the real app: scripts/check-press-while-note-changes-electron.mjs.
const assert = require('node:assert/strict')
const test = require('node:test')
const { judgeInk, proseFacts, sameNote } = require('./ink-identity.cjs')
const { createInkVersions } = require('./ink-versions.cjs')
const { strokesOnOneSpot } = require('./ink-arrival.cjs')

const file = (ino, size = 10, mtimeMs = ino, target = '/v/a.md') => ({ target, ino, size, mtimeMs })
const note = (source, on = file(1), more = {}) => ({ file: on, made: null, ...proseFacts(source), ...more })
const MARK = '\n<!-- fanotes-ink:ink-1 -->\n'
const [DAY1, DAY2] = ['2026-12-01T08:00:00.000Z', '2026-12-05T08:00:00.000Z']
const late = { late: true, sharedSpot: () => false }

test('a newer version of the same note is never another one', () => {
  const page = { note: note(`# Heft\n\nText${MARK}`), made: DAY1 }
  const now = (source, on, made = DAY1, more) => ({ note: note(source, on, more), ink: {}, made })
  assert.equal(judgeInk(page, now(`# Heft\n\nText, weiter${MARK}`, file(9)), late), 'same', 'the sync brought more text')
  assert.equal(judgeInk(page, now(`# Heft\n\nEin alter Stand${MARK}`, file(9), DAY2), late), 'same', 'an older version put back, with an older page')
  assert.equal(judgeInk(page, now('# Heft\n\nText', file(9), DAY2), late), 'same', 'the text without the mark')
  assert.equal(judgeInk({ ...page, note: note('Text', file(1), { made: 'archiv-1' }) }, now('ganz anders', file(9, 5, 5, '/work/x/note.md'), DAY2, { made: 'archiv-1' }), late), 'same', 'the same archive')
  assert.equal(judgeInk(page, now('ganz anders', file(9)), late), 'same', 'its page was begun at the same moment')
  assert.equal(judgeInk(page, { note: page.note, ink: null }, late), 'same', 'the handwriting is gone, the text is the same')
})

test('another note: nothing says that it is the same, and everything differs', () => {
  const page = { note: note(`# Heft\n\nText${MARK}`), made: DAY1 }
  const other = { note: note('# Heft\n\nAnders\n<!-- fanotes-ink:ink-9 -->\n', file(2)), ink: {}, made: DAY2 }
  assert.equal(judgeInk(page, other, late), 'other')
  assert.equal(judgeInk(page, other, { late: false, sharedSpot: () => false }), 'other', 'also for a board that is open')
  assert.equal(judgeInk(page, { ...other, ink: null }, late), 'unsure', 'its handwriting may only be on its way')
  assert.equal(judgeInk(page, { note: null, ink: null }, late), 'unsure', 'a drive that is away decides nothing')
  assert.equal(judgeInk({ made: DAY1 }, other, late), 'unsure', 'nobody knows the old note any more')
})

test('strokes copied from one note into another do not make them one', () => {
  const [mine, theirs] = [{ note: note('Eins'), made: DAY1 }, { note: note('Zwei', file(2)), ink: {}, made: DAY2 }]
  const box = { sourceWidth: 900, sourceHeight: 1200 }
  const stroke = (dy) => ({ color: '#111', baseWidth: 3, textureSeed: 7, points: Array.from({ length: 8 }, (_, at) => ({ x: 0.1 + at / 50, y: 0.2 + dy, t: at * 8, pressure: 0.5 })) })
  const spot = (dy) => () => strokesOnOneSpot({ ...box, strokes: [stroke(0)] }, { ...box, strokes: [stroke(dy)] })
  assert.equal(judgeInk(mine, theirs, { late: true, sharedSpot: spot(0.02) }), 'other', 'pasted: beside where it was copied')
  assert.equal(judgeInk(mine, theirs, { late: true, sharedSpot: spot(0) }), 'unsure', 'on the very same spot it is never `same` either: the page waits')
})

test('a note without handwriting: the same text is the same note, two blank ones prove nothing', () => {
  const now = (source, on) => ({ note: note(source, on), ink: null })
  const bare = (source) => ({ note: note(source), made: null, bare: true })
  assert.equal(judgeInk(bare('Text'), now('Text', file(2)), late), 'same')
  assert.equal(judgeInk(bare('Text'), now('Anders', file(2)), late), 'other')
  assert.equal(judgeInk(bare(''), now('', file(2)), late), 'other')
  assert.equal(judgeInk(bare(''), now('', file(1)), late), 'same', 'the very file')
  assert.equal(judgeInk(bare(''), now('', file(2)), { late: false }), 'same', 'a first page of an open board joins as before')
  assert.equal(sameNote(note(''), note('', file(2))), false)
})

test('the same PDF with the handwriting of somebody else is another note, with a common stroke or none of its own it is not', () => {
  const pdf = (more = {}) => ({ file: file(1), made: null, stamp: '10:abc', ...more })
  const page = { note: pdf(), made: DAY1 }
  assert.equal(judgeInk(page, { note: pdf(), ink: {}, made: DAY2 }, late), 'other')
  assert.equal(judgeInk(page, { note: pdf(), ink: {}, made: DAY2 }, { late: true, sharedSpot: () => true }), 'same', 'two first pages the sync has put together')
  assert.equal(judgeInk(page, { note: pdf(), ink: {}, made: DAY1 }, late), 'same')
  assert.equal(judgeInk(page, { note: pdf(), ink: null }, late), 'same')
  assert.equal(judgeInk({ note: pdf(), made: null, bare: true }, { note: pdf(), ink: {}, made: DAY2 }, late), 'same', 'the first strokes of two devices')
  assert.equal(judgeInk(page, { note: pdf(), ink: {}, made: DAY2 }, { late: false, sharedSpot: () => false }), 'same', 'an open board joins as before')
  assert.equal(judgeInk({ note: pdf({ made: 'archiv' }), made: DAY1 }, { note: pdf({ made: 'archiv' }), ink: {}, made: DAY2 }, late), 'same')
})

test('a duplicate has the page of its original, but a mark of its own: it is never taken for it', () => {
  const page = { note: note(`Text${MARK}`), made: DAY1 }
  assert.equal(judgeInk(page, { note: note('Anders\n<!-- fanotes-ink:ink-2 -->\n', file(2)), ink: {}, made: DAY1 }, late), 'unsure')
})

test('the versions follow the app\'s own writes and moves, and a page that had to go still knows its note', () => {
  const versions = createInkVersions({ maxCount: 1 })
  const before = file(1), after = file(5)
  const bare = versions.addBare(note('', before))
  const first = versions.add('/v/a.famd', { ino: 1, size: 1, mtimeMs: 1 }, 'x', DAY1)
  versions.describe(first, note('', before))
  versions.add('/v/b.famd', { ino: 2, size: 2, mtimeMs: 2 }, 'y', DAY1)
  versions.noteWritten('/v/a.md', before, note('Jetzt mit Text', after))
  for (const name of [bare, first]) assert.equal(versions.judge(name, { note: note('Jetzt mit Text', file(7)), ink: null }, late), 'same', 'known through the write of the app')
  versions.moved('/v', '/w')
  assert.equal(versions.noteOf(bare).file.target, '/w/a.md')
  assert.equal(versions.judge(versions.addBare(note('', after)), { note: note('Fremd', file(8)), ink: null }, late), 'other')
  // The first page saved on it keeps what is known of the note.
  assert.equal(versions.noteOf(versions.saved(bare, '/w/a.famd', null, 'z', DAY2)).file.target, '/w/a.md')
})

test('a page whose handwriting was never read knows its note, and nothing of what is in the file', () => {
  const versions = createInkVersions()
  const name = versions.addUnread(note(`Text${MARK}`))
  assert.equal(versions.judge(name, { note: note(`Mehr Text${MARK}`, file(4)), ink: {}, made: DAY1 }, late), 'same')
  assert.equal(versions.judge(name, { note: note('Anders', file(4)), ink: {}, made: DAY1 }, late), 'unsure', 'without its page nobody can say that it is another one')
  assert.equal(versions.isBare(name), false)
  assert.equal(versions.fileOf(name), null, 'never: there was no page')
  assert.equal(versions.get(name, '/v/a.famd').apart, true, 'whatever the file has stays')
  versions.moved('/v', '/w')
})
