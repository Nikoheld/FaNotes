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

/**
 * Every kind of note against what can be under its name when the strokes come. `late`: their board is gone; `open`: it is on the
 * screen, where `unsure` makes the window take in what is there and ask again (`noteTaken`), and sets the page apart in the end.
 */
test('the table: which note, what is there now, and what that means for a late page and for an open board', () => {
  const other = (id) => `\n<!-- fanotes-ink:${id} -->\n`
  const TITLE = '# Heft\n\n'
  const pdf = (stamp, more = {}, on = file(1)) => ({ file: on, made: null, stamp, head: `h-${stamp}`, docId: `id-${stamp}`, ...more })
  const archive = (source, made, ino) => note(source, file(ino, 10, ino, `/work/${made}/note.md`), { made })
  const bare = (one) => ({ note: one, made: null, bare: true })
  const inked = (one, made = DAY1) => ({ note: one, made })
  const has = (one, made = DAY2) => ({ note: one, ink: {}, made, inkMark: one.marker ?? null })
  const none = (one) => ({ note: one, ink: null })
  const rows = [
    // [the note that was seen, what is there now, late, open]
    ['title only, nothing changed', bare(note(TITLE)), none(note(TITLE)), 'same', 'same'],
    ['title only, a new blank note of the same name', bare(note(TITLE)), none(note(TITLE, file(2))), 'other', 'same'],
    ['title only, another note with handwriting', bare(note(TITLE)), has(note(`${TITLE}${other('ink-9')}`, file(2))), 'other', 'unsure'],
    ['title only, words were added', bare(note(TITLE)), none(note(`${TITLE}Text`, file(2))), 'other', 'same'],
    ['title only with handwriting, another note of the same name with its own', inked(note(`${TITLE}${MARK}`)), has(note(`${TITLE}${other('ink-9')}`, file(2))), 'other', 'other'],
    ['title only with handwriting, words were added by another device', inked(note(`${TITLE}${MARK}`)), has(note(`${TITLE}Text${MARK}`, file(2)), DAY1), 'same', 'same'],
    ['title only with handwriting, a blank note without any', inked(note(`${TITLE}${MARK}`)), none(note(TITLE, file(2))), 'unsure', 'unsure'],
    ['no text, nothing changed', bare(note('')), none(note('')), 'same', 'same'],
    ['no text, another note with handwriting', bare(note('')), has(note(other('ink-9'), file(2))), 'other', 'unsure'],
    ['no text with handwriting, another note without text with its own', inked(note(MARK)), has(note(other('ink-9'), file(2))), 'other', 'other'],
    ['changed text, no handwriting yet', bare(note(`${TITLE}Ein langer Satz.`)), none(note(`${TITLE}Ein langer Satz. Und noch einer.`, file(2))), 'other', 'same'],
    ['changed text, no handwriting yet, and by now it has some', bare(note(`${TITLE}Ein langer Satz.`)), has(note(`${TITLE}Ein langer Satz. Und.${other('ink-9')}`, file(2))), 'other', 'unsure'],
    ['changed text with the same mark', inked(note(`${TITLE}Alt${MARK}`)), has(note(`${TITLE}Ganz neu${MARK}`, file(2))), 'same', 'same'],
    ['same text by another program', bare(note(`${TITLE}Text`)), none(note(`${TITLE}Text`, file(2))), 'same', 'same'],
    ['same text, another mark, another page (a template)', inked(note(`${TITLE}Vorlage${MARK}`)), has(note(`${TITLE}Vorlage${other('ink-9')}`, file(2))), 'other', 'other'],
    ['another text, no handwriting on either', bare(note(`${TITLE}Text`)), none(note(`${TITLE}Etwas ganz anderes`, file(2))), 'other', 'unsure'],
    ['another text, the handwriting is not there', inked(note(`${TITLE}Text${MARK}`)), none(note(`${TITLE}Anders`, file(2))), 'unsure', 'unsure'],
    ['no mark on either, another text and another page', inked(note(`${TITLE}Text`)), has(note(`${TITLE}Anders`, file(2))), 'other', 'other'],
    ['no mark on either, only a title, another page', inked(note(TITLE)), has(note(TITLE, file(2))), 'other', 'other'],
    ['no mark there yet, the same page', inked(note(`${TITLE}Text${MARK}`)), has(note(`${TITLE}Anders`, file(2)), DAY1), 'same', 'same'],
    ['the mark of a duplicate', inked(note(`${TITLE}Text${MARK}`)), has(note(`${TITLE}Text, anders${other('ink-9')}`, file(2)), DAY1), 'unsure', 'unsure'],
    ['PDF, nothing changed', inked(pdf('1')), has(pdf('1'), DAY1), 'same', 'same'],
    ['PDF, the same document with somebody else\'s handwriting', inked(pdf('1')), has(pdf('1', {}, file(2))), 'other', 'same'],
    ['PDF, another document with its own handwriting', inked(pdf('1')), has(pdf('2', {}, file(2))), 'other', 'other'],
    ['PDF without handwriting, another document', bare(pdf('1')), none(pdf('2', {}, file(2))), 'other', 'unsure'],
    ['PDF without handwriting, another document with some', bare(pdf('1')), has(pdf('2', {}, file(2))), 'other', 'unsure'],
    ['PDF without handwriting, written on by another program', bare(pdf('1')), none(pdf('3', { head: 'h-1' }, file(2))), 'other', 'same'],
    ['subject book, another edition under the name, nothing written in it', inked(pdf('1')), none(pdf('2', {}, file(2))), 'unsure', 'unsure'],
    ['.fanote, the same archive with another text', inked(archive('Eins', 'a-1', 1)), has(archive('Ganz anders', 'a-1', 2)), 'same', 'same'],
    ['.fanote, another archive with only a title', inked(archive(`${TITLE}${MARK}`, 'a-1', 1)), has(archive(`${TITLE}${other('ink-9')}`, 'a-2', 2)), 'other', 'other'],
    ['.fanote without handwriting, another archive', bare(archive(TITLE, 'a-1', 1)), has(archive(`${TITLE}${other('ink-9')}`, 'a-2', 2)), 'other', 'unsure'],
    ['.fanote with a PDF, another archive of the same one', inked(pdf('1', { made: 'a-1' })), has(pdf('1', { made: 'a-2' }, file(2))), 'other', 'same'],
    ['the note cannot be read', inked(note('Text')), { note: null, ink: null }, 'unsure', 'unsure'],
    ['nobody knows which note was seen', { note: null, made: null }, has(note('Text')), 'unsure', 'unsure'],
  ]
  for (const [name, page, now, whenLate, whenOpen] of rows) {
    assert.equal(judgeInk(page, now, late), whenLate, `late: ${name}`)
    assert.equal(judgeInk(page, now, { late: false, sharedSpot: () => false }), whenOpen, `open: ${name}`)
    // A common spot is only a doubt: it never makes another note the same one.
    if (whenLate === 'other' && !page.bare && !now.note.stamp) assert.equal(judgeInk(page, now, { late: true, sharedSpot: () => true }) === 'other', false, `common spot: ${name}`)
  }
})

test('the open tab takes in the text that is there: its pages are on that version, one with a waiting stroke only after an edit', () => {
  const versions = createInkVersions()
  const [clean, waits, edited] = [versions.addBare(note('Alt')), versions.addBare(note('Alt')), versions.addBare(note('Ein langer Satz.'))]
  versions.noteTaken({ note: note('Etwas ganz anderes', file(2)), ink: null }, [clean])
  const now = { note: note('Etwas ganz anderes', file(2)), ink: null }
  assert.equal(versions.judge(clean, now, late), 'same', 'what is drawn from here on is drawn on the new text')
  assert.equal(versions.judge(waits, now, late), 'other', 'this stroke was made on the old one')
  versions.noteTaken({ note: note('Ein langer Satz. Mit mehr.', file(3)), ink: null }, [])
  assert.equal(versions.judge(edited, { note: note('Ein langer Satz. Mit mehr.', file(3)), ink: null }, late), 'same', 'an edit takes everything along')
  // Another note's handwriting is there: the text alone does not make it this one.
  const inked = versions.addBare(note('Neu', file(3)))
  versions.noteTaken({ note: note('Neu, anders', file(4)), ink: {}, made: DAY2 }, [inked])
  assert.notEqual(versions.judge(inked, { note: note('Neu, anders', file(4)), ink: {}, made: DAY2 }, late), 'same')
})
