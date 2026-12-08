'use strict'

const assert = require('node:assert/strict')
const test = require('node:test')
const { assertWorksheetId, createWorksheetValidation, decodePngDataUrl } = require('./worksheet-document.cjs')

const formats = new Map([
  ['.png', { kind: 'image', mimeType: 'image/png' }],
  ['.jpg', { kind: 'image', mimeType: 'image/jpeg' }],
  ['.pdf', { kind: 'pdf', mimeType: 'application/pdf' }],
  ['.html', { kind: 'html', mimeType: 'text/html' }],
])
const { validateWorksheetBytes, validateWorksheetDocument } = createWorksheetValidation({ formats, internalDirectory: '.fanotes', legacyInternalDirectory: '.lernwerk' })
const ID = 'abc_123-XYZ'

const document = (extra = {}) => ({
  schemaVersion: 1, id: ID, title: '  Blatt  ', kind: 'image', mimeType: 'image/png',
  sourceRelativePath: `.fanotes/worksheets/${ID}.png`, dataRelativePath: `.fanotes/worksheets/${ID}.json`,
  createdAt: '2026-01-02T03:04:05Z', updatedAt: '2026-01-02T03:04:06Z', textBoxes: [], ...extra,
})

test('worksheet ids are plain tokens', () => {
  assert.equal(assertWorksheetId(ID), ID)
  for (const bad of ['', '../x', 'a b', 'a'.repeat(97), 5, null]) assert.throws(() => assertWorksheetId(bad))
})

test('file signatures must match the extension', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])
  validateWorksheetBytes(png, '.png')
  validateWorksheetBytes(Buffer.from('%PDF-1.7'), '.pdf')
  validateWorksheetBytes(Buffer.from([0xff, 0xd8, 0xff, 0xe0]), '.jpeg')
  validateWorksheetBytes(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]), '.webp')
  validateWorksheetBytes(Buffer.from('GIF89a..'), '.gif')
  assert.throws(() => validateWorksheetBytes(Buffer.from('%PDF-1.7'), '.png'), /stimmt nicht/u)
  assert.throws(() => validateWorksheetBytes(Buffer.alloc(2), '.pdf'))
  assert.throws(() => validateWorksheetBytes(Buffer.from('<html>'), '.html'), 'html has no signature check and is refused here')
})

test('a valid document is normalised, a legacy-folder one is moved to the current folder', () => {
  const clean = validateWorksheetDocument(document())
  assert.equal(clean.title, 'Blatt')
  assert.equal(clean.createdAt, '2026-01-02T03:04:05.000Z')
  assert.deepEqual(clean.highlights, [])
  const legacy = validateWorksheetDocument(document({ sourceRelativePath: `.lernwerk/worksheets/${ID}.png`, dataRelativePath: `.lernwerk/worksheets/${ID}.json` }), ID)
  assert.equal(legacy.sourceRelativePath, `.fanotes/worksheets/${ID}.png`)
  assert.equal(legacy.dataRelativePath, `.fanotes/worksheets/${ID}.json`)
})

test('documents with a wrong id, path, kind, title or time are refused', () => {
  const bad = [
    document({ id: 'other' }), document({ schemaVersion: 2 }), document({ title: '' }), document({ title: 'a\nb' }),
    document({ sourceRelativePath: '../evil.png' }), document({ sourceRelativePath: `.fanotes/worksheets/${ID}.png`, dataRelativePath: 'x.json' }),
    document({ kind: 'pdf' }), document({ mimeType: 'image/jpeg' }), document({ createdAt: 'nope' }), document({ textBoxes: 'x' }),
  ]
  for (const candidate of bad) assert.throws(() => validateWorksheetDocument(candidate, ID), JSON.stringify(candidate).slice(0, 60))
  assert.throws(() => validateWorksheetDocument(null, ID))
})

test('text boxes and highlights are checked and cleaned, a placement is clamped', () => {
  const ok = validateWorksheetDocument(document({
    textBoxes: [{ id: 't1', page: 1, x: 0.1, y: 0.2, width: 0.5, fontSize: 12, text: 'Hi', extra: 'dropped' }],
    highlights: [{ id: 'h1', page: 2, x: 0, y: 0, width: 0.5, height: 0.1, color: '#ABCDEF' }, { id: 'h2', page: 2, x: 0, y: 0, width: 0.5, height: 0.1, color: 'red' }],
    placement: { x: 5, y: 99999, width: 0.01, page: 3, side: true }, aspect: 100,
  }))
  assert.deepEqual(ok.textBoxes[0], { id: 't1', page: 1, x: 0.1, y: 0.2, width: 0.5, text: 'Hi', fontSize: 12 })
  assert.deepEqual(ok.highlights.map((mark) => mark.color), ['#abcdef', '#ffe566'])
  assert.deepEqual(ok.placement, { width: 0.08, x: 0.92, y: 2000, page: 3, side: true })
  assert.equal(ok.aspect, 50)
  for (const box of [{ id: 't', page: 0, x: 0, y: 0, width: 0.5, fontSize: 12, text: '' }, { id: 't', page: 1, x: 2, y: 0, width: 0.5, fontSize: 12, text: '' }, { id: 't', page: 1, x: 0, y: 0, width: 0.5, fontSize: 12, text: 'a\0b' }, { id: 'bad id', page: 1, x: 0, y: 0, width: 0.5, fontSize: 12, text: '' }]) {
    assert.throws(() => validateWorksheetDocument(document({ textBoxes: [box] }), ID))
  }
  assert.throws(() => validateWorksheetDocument(document({ highlights: [{ id: 'h', page: 1, x: 0, y: 0, width: 0.001, height: 0.1 }] }), ID))
})

test('OneNote html pages need a sane page size and keep a valid hash only', () => {
  const html = (extra) => document({ kind: 'html', mimeType: 'text/html', sourceRelativePath: `.fanotes/worksheets/${ID}.html`, pageWidth: 800.4, pageHeight: 1200, ...extra })
  const ok = validateWorksheetDocument(html({ htmlSha256: 'a'.repeat(64) }), ID)
  assert.equal(ok.pageWidth, 800)
  assert.equal(ok.htmlSha256, 'a'.repeat(64))
  assert.equal(validateWorksheetDocument(html({ htmlSha256: 'xyz' }), ID).htmlSha256, undefined)
  assert.throws(() => validateWorksheetDocument(html({ pageWidth: 10 }), ID))
  assert.throws(() => validateWorksheetDocument(html({ pageHeight: 99999 }), ID))
})

test('PNG data URLs are decoded strictly', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4])
  const url = `data:image/png;base64,${png.toString('base64')}`
  assert.deepEqual(decodePngDataUrl(url, 1024), png)
  assert.throws(() => decodePngDataUrl(url, 4), /zu groß/u)
  assert.throws(() => decodePngDataUrl(`data:image/png;base64,${Buffer.from('not a png!').toString('base64')}`, 1024), /gültige PNG/u)
  assert.throws(() => decodePngDataUrl('data:image/jpeg;base64,AAAA', 1024))
  assert.throws(() => decodePngDataUrl(5, 1024))
})
