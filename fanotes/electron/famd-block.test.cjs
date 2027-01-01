'use strict'

// The handwriting inside an old `.md` (docs/FANOTE_FORMAT.md 11.7): a save of the text and a write of the sync never lose it.
// With the cases of scripts/fixtures/famd-block-cases.json, and more of the same kind. All content is made up.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { emptyFamdPayload, parseFamd, serializeFamd, stripFamdPayload } = require('./famd.cjs')
const { composeMarkdownSave } = require('./markdown-save.cjs')
const { createKeepBeforeSync, dropsBlock } = require('./keep-before-sync.cjs')
const pool = require('./famdOpenPool.cjs')
const { blockCases, withRawPayload } = require('../scripts/lib/famd-block-cases.mjs')

const AT = '2026-03-02T08:00:00.000Z'
const OLD = '# Zellen\n\nDie Zelle hat einen Kern.\n'
const NEW = '# Zellen\n\nDie Zelle hat einen Kern und eine Wand.\n'
const STROKES = { a: 0.2, b: 0.3, c: 0.4 }
const stroke = (y) => ({ color: '#2457d6', baseWidth: 2, pressureEnabled: false, points: [{ x: 0.2, y, t: 0, pressure: 0.5 }, { x: 0.3, y, t: 8, pressure: 0.5 }] })
const BOX = { id: 'box-1', page: 1, x: 0.1, y: 0.4, width: 0.3, text: 'Kern', fontSize: 16 }
const LINK = { id: 'l-1', sourcePath: 'A.md', targetPath: 'B.md', style: 'symbol', page: 1, x: 0.2, y: 0.2, color: '#2457d6', createdAt: AT }
const STATS = { createdAt: AT, modifiedAt: AT, lastOpenedAt: AT, dwellMs: 5000, openCount: 1 }
/** A note with a block, as the apps wrote it. `damaged`: 20 characters are missing at its end; `newer`: of a later format. */
const note = (text, { ink = [], page = 1273, damaged = false, newer = false, ...rest } = {}, encoding = 'v1') => {
  const strokes = ink.map((item) => (typeof item === 'string' ? stroke(STROKES[item]) : item))
  let whole = serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Biologie', sourceWidth: 900, sourceHeight: page, strokes }, ...rest }, encoding)
  if (newer) whole = whole.replace(/fanotes-famd:v[12]/u, 'fanotes-famd:v3').replace(/fanotes-famd-v[12]/u, 'fanotes-famd-v3')
  return damaged ? whole.slice(0, -20) : whole
}
/** Everything behind the text, from the line breaks before the header on. */
const blockIn = (source) => source.slice(source.slice(0, source.lastIndexOf('<!-- fanotes-famd:')).trimEnd().length)
const copies = (source, part) => source.split(part.trim()).length - 1
const KEPT = {
  strokes: { ink: ['a'] },
  'damaged block alone': { ink: ['a'], damaged: true },
  'block of a newer format': { ink: ['a'], newer: true },
  'a damaged one of a newer format': { ink: ['a'], newer: true, damaged: true },
  'text boxes without a stroke': { textFields: [BOX] },
  'links without a stroke': { noteLinks: [LINK] },
  'backups without a stroke': { noteBackups: [{ id: 'nb-1', notePath: 'A.md', createdAt: AT, content: 'Alt' }] },
}

for (const encoding of ['v1', 'v2']) {
  for (const [name, block] of Object.entries(KEPT)) {
    test(`${encoding}, ${name}: saving the text writes the block back byte for byte`, () => {
      const before = note(OLD, block, encoding)
      const kept = blockIn(before)
      // With the statistics every save of the window brings, and without.
      for (const sent of [NEW, serializeFamd(NEW, { ...emptyFamdPayload(AT), pageStats: STATS })]) {
        let after = composeMarkdownSave(before, sent)
        assert.equal(after, `${NEW.trimEnd()}${kept}`)
        for (let round = 0; round < 3; round += 1) after = composeMarkdownSave(after, sent)
        assert.equal(after, `${NEW.trimEnd()}${kept}`, 'saved again it does not double')
      }
      assert.equal(composeMarkdownSave(before, OLD), before, 'the same text: the same bytes')
      const empty = composeMarkdownSave(before, '')
      assert.equal(empty, kept, 'an empty text')
      assert.equal(composeMarkdownSave(empty, NEW), `${NEW.trimEnd()}${kept}`, 'and a text again')
    })

    test(`${encoding}, ${name}: line endings and the byte order mark stay`, () => {
      const lf = note(OLD, block, encoding)
      for (const crlfBlock of [false, true]) {
        const kept = crlfBlock ? blockIn(lf).replace(/\n/gu, '\r\n') : blockIn(lf)
        const before = `\uFEFF${OLD.trimEnd().replace(/\n/gu, '\r\n')}${kept}`
        assert.equal(composeMarkdownSave(before, NEW), `\uFEFF${NEW.trimEnd().replace(/\n/gu, '\r\n')}${kept}`)
        assert.equal(composeMarkdownSave(before, OLD), before)
      }
      // The block is all there is in the file.
      const alone = `\uFEFF${blockIn(lf).trimStart()}`
      assert.equal(composeMarkdownSave(alone, ''), alone)
      const typed = composeMarkdownSave(alone, NEW)
      assert.equal(typed, `\uFEFF${NEW.trimEnd()}\n\n${alone.slice(1)}`)
      assert.equal(composeMarkdownSave(typed, NEW), typed)
    })
  }

  test(`${encoding}: a block the window shows as text comes back with it and is there once`, () => {
    const before = note(OLD, { ink: ['a'], newer: true }, encoding)
    const kept = blockIn(before)
    const shown = stripFamdPayload(before)
    assert.ok(shown.includes('fanotes-famd:v3'), 'a later format is shown')
    assert.equal(composeMarkdownSave(before, shown.replace('Kern.', 'Kern und eine Wand.')), `${NEW.trimEnd()}${kept}`)
    const crlf = `${OLD.trimEnd().replace(/\n/gu, '\r\n')}${kept.replace(/\n/gu, '\r\n')}`
    assert.equal(composeMarkdownSave(crlf, stripFamdPayload(crlf).replace(/\r\n/gu, '\n')), crlf)
    const behind = composeMarkdownSave(before, `${shown}\n\nNoch ein Satz.`)
    assert.equal(copies(behind, kept), 1)
    assert.match(behind, /Noch ein Satz\.\n$/u)
  })

  test(`${encoding}: handwriting that comes with the text leaves the block there`, () => {
    for (const block of [{ ink: ['a'] }, { ink: ['a'], damaged: true }]) {
      const before = note(OLD, block, encoding)
      assert.equal(composeMarkdownSave(before, note(NEW, { ink: ['b'] }, encoding)), `${NEW.trimEnd()}${blockIn(before)}`)
    }
  })

  test(`${encoding}, statistics only: they may go`, () => {
    assert.equal(composeMarkdownSave(note(OLD, { pageStats: STATS }, encoding), NEW), NEW)
  })

  test(`${encoding}: a block of 2,000 strokes, also in the worker`, async () => {
    const ink = Array.from({ length: 2000 }, (_, at) => ({ ...stroke(0.1), points: Array.from({ length: 40 }, (_unused, step) => ({ x: step / 50, y: at / 2500, t: step * 8, pressure: 0.5 })) }))
    const before = note(OLD, { ink }, encoding)
    const expected = `${NEW.trimEnd()}${blockIn(before)}`
    const started = performance.now()
    assert.equal(composeMarkdownSave(before, NEW), expected)
    assert.ok(performance.now() - started < 1500, 'no slow way through a large page')
    assert.equal(await pool.composeMarkdown(before, NEW), expected)
    assert.equal(parseFamd(expected).payload.ink.strokes.length, 2000)
    // One stroke of them is missing in what arrives.
    const kept = []
    let asked = 0
    const keep = createKeepBeforeSync({ read: async () => before, snapshot: async (_name, how) => { kept.push(how) }, dropsBlockOffThread: (...both) => { asked += 1; return pool.dropsBlock(...both) } })
    await keep('N.md', Buffer.from(note(NEW, { ink: ink.slice(1) }, encoding)))
    await keep('N.md', Buffer.from(expected))
    assert.deepEqual([kept.map(({ strict }) => strict), asked], [[true, false], 2])
  })
}

test.after(() => pool.close())

test('text that only looks like a header is text', () => {
  for (const typed of [
    'Der Kopf heisst `<!-- fanotes-famd:v2` und steht am Ende.',
    'Siehe <!-- fanotes-famd:v1 --> im Text',
    '<!-- fanotes-famd:v3 chars=12 -->\nDamit beginnt ein Block.',
    '```\n<!-- fanotes-famd:v3 chars=7 -->\n{"a":1}\n```',
    'fanotes-famd-v1',
  ]) {
    assert.equal(composeMarkdownSave(`${typed}\n`, NEW), NEW, typed)
    assert.equal(composeMarkdownSave(`${typed}\n`, `${typed}\n`), `${typed}\n`)
  }
})

test('the sync keeps the version whose block does not come along whole, and is refused when it cannot', async () => {
  const full = { ink: ['a', 'b'], textFields: [BOX], noteLinks: [LINK] }
  const cases = [
    ['a version without a block', full, null, true],
    ['the block that arrives lacks a stroke', full, { ...full, ink: ['b'] }, true],
    ['one of its strokes is another one', full, { ...full, ink: ['a', 'c'] }, true],
    ['the block that arrives has everything and more', full, { ...full, ink: ['a', 'b', 'c'] }, false],
    ['the block that arrives lacks a text box', full, { ...full, textFields: [] }, true],
    ['its text box says something else', full, { ...full, textFields: [{ ...BOX, text: 'Wand' }] }, true],
    ['the block that arrives lacks a link', full, { ...full, noteLinks: [] }, true],
    ['the same strokes on a page of another size', full, { ...full, page: 2000 }, true],
    ['the block here is damaged', { ...full, damaged: true }, null, true],
    ['damaged here, whole there', { ...full, damaged: true }, full, true],
    ['the block that arrives is damaged', full, { ...full, damaged: true }, true],
    ['of a newer format here', { ...full, newer: true }, full, true],
    ['of a newer format there', full, { ...full, newer: true }, true],
    ['the same block, damaged', { ...full, damaged: true }, { ...full, damaged: true }, false],
    ['the same block, newer', { ...full, newer: true }, { ...full, newer: true }, false],
    ['statistics only', { pageStats: STATS }, null, false],
  ]
  for (const extension of ['md', 'markdown']) for (const [there, here] of [['v1', 'v1'], ['v2', 'v2']]) for (const [name, before, after, forced] of cases) {
    const asked = []
    let broken = false
    const keep = createKeepBeforeSync({ read: async () => note(OLD, before, here), snapshot: async (_name, how) => { asked.push(how); if (broken) throw new Error('ENOSPC') } })
    const arriving = Buffer.from(after ? note(NEW, after, there) : NEW)
    await keep(`Biologie.${extension}`, arriving)
    assert.equal(asked[0].strict, forced, `${here}: ${name}`)
    if (!forced) continue
    assert.equal(asked[0].force, true)
    broken = true
    await assert.rejects(keep(`Biologie.${extension}`, arriving), /SYNC_STALE/u, name)
  }
})

test('a worker that does not answer: the version is kept', async () => {
  const asked = []
  const long = note('x'.repeat(300_000), { ink: ['a'] })
  const keep = createKeepBeforeSync({ read: async () => long, snapshot: async (_name, how) => { asked.push(how) }, dropsBlockOffThread: async () => { throw new Error('gone') } })
  await keep('N.md', Buffer.from(note('x'.repeat(300_001), { ink: ['a'] })))
  assert.equal(asked[0].strict, true)
})

test('the app composes a `.md` with a large page inside in the worker', () => {
  const main = fs.readFileSync(path.join(__dirname, 'main.cjs'), 'utf8')
  assert.match(main, /\(existingMd\?\.length \?\? 0\) >= FAMD_ASYNC_CHARS \|\| content\.length >= FAMD_ASYNC_CHARS/u)
})

const COMMON = blockCases(serializeFamd)
assert.ok(COMMON.filter(({ kind }) => kind === 'arrive').length >= 18 && COMMON.filter(({ kind }) => kind === 'save-text').length >= 18, 'the cases were found')
for (const { name, kind, before, next, after, keeps, refused } of COMMON) {
  test(`case: ${name}`, async () => {
    if (kind === 'save-text') {
      if (after !== null) assert.equal(composeMarkdownSave(before, next), after)
      else assert.equal(stripFamdPayload(composeMarkdownSave(before, next)), next.trimEnd())
      return
    }
    const asked = []
    const keep = createKeepBeforeSync({ read: async () => before, snapshot: async (_name, how) => { asked.push(how); if (refused) throw new Error('ENOSPC') } })
    const written = await keep('Biologie.md', Buffer.from(next)).then(() => true, (error) => { assert.match(error.message, /SYNC_STALE/u); return false })
    assert.deepEqual([asked[0].strict, written], [keeps, !refused])
  })
}

test('every field of the block that arrives otherwise, or not at all, keeps the version', () => {
  const fields = {
    sourceWidth: (p) => { p.ink.sourceWidth = 901 },
    'no sourceHeight': (p) => { delete p.ink.sourceHeight },
    sourceOriginX: (p) => { delete p.ink.sourceOriginX },
    sourceOriginY: (p) => { p.ink.sourceOriginY = 7 },
    'ink.sections': (p) => { delete p.ink.sections },
    'a title in ink.sections': (p) => { p.ink.sections[0].title = 'Anders' },
    'an unknown key in ink': (p) => { delete p.ink.futureField },
    'an unknown key in the payload': (p) => { delete p.futureField },
    'its value': (p) => { p.futureField.deep.b = 3 },
    paperStyle: (p) => { delete p.paperStyle },
    pdfFrame: (p) => { p.pdfFrame = 1 },
  }
  for (const encoding of ['v1', 'v2']) {
    const here = withRawPayload(note(OLD, { ink: ['a'] }, encoding), (p) => {
      Object.assign(p, { futureField: { kind: 'made-up', deep: { a: 1, b: 2 } }, paperStyle: 'grid', pdfFrame: 2, pageStats: STATS })
      Object.assign(p.ink, { sourceOriginX: 3, sourceOriginY: 4, sections: [{ id: 's-1', title: 'Kern', folded: true }], futureField: [1], updatedAt: AT })
    })
    for (const [name, change] of Object.entries(fields)) assert.equal(dropsBlock(here, withRawPayload(here, change)), true, `${encoding}: ${name}`)
    for (const [name, change] of Object.entries({
      'more than here': (p) => { p.another = 1; p.ink.another = 1 },
      'what never counts': (p) => { p.updatedAt = p.ink.updatedAt = '2026-04-04T00:00:00.000Z'; delete p.pageStats; p.worksheets = ['w-1'] },
      'another order of the keys': (p) => { p.futureField = { deep: { b: 2, a: 1 }, kind: 'made-up' } },
    })) assert.equal(dropsBlock(here, withRawPayload(here, change)), false, `${encoding}: ${name}`)
    const origin = withRawPayload(here, (p) => { delete p.ink.sourceOriginX })
    assert.equal(dropsBlock(origin, here), true, `${encoding}: an origin in one of the two only`)
  }
})
