'use strict'
// The encoders must refuse a payload the readers would reject (over the cap),
// and a refusal has to happen before any write so the old file stays intact.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const famd = require('./famd.cjs')
const v2 = require('./famdV2.mjs')

const CAP = v2.MAX_PAYLOAD_CHARS
const inkWith = (filler) => ({ strokes: [], filler })

// Builds an ink value so that the payload JSON is `delta` chars away from the cap.
const sizedInk = (encoding, delta) => {
  const probe = famd.serializeFamd('', { ink: inkWith('') , updatedAt: 'T', worksheets: [] }, encoding)
  const chars = Number(/chars=(\d+)/u.exec(probe)[1])
  return inkWith('x'.repeat(CAP - chars + delta))
}
const payloadOf = (ink) => ({ ink, updatedAt: 'T', worksheets: [] })

test('reader and writer share one cap', () => {
  assert.equal(famd.MAX_FAMD_JSON_CHARS, CAP)
  assert.equal(CAP, 32 * 1024 * 1024)
  assert.ok(famd.FamdTooLargeError === v2.FamdTooLargeError)
})

for (const encoding of ['v1', 'v2']) {
  test(`${encoding}: exactly at the cap is written and read back`, () => {
    const ink = sizedInk(encoding, 0)
    const text = famd.serializeFamd('note', payloadOf(ink), encoding)
    assert.match(text, new RegExp(`famd:${encoding} chars=${CAP}\\b`, 'u'))
    const parsed = famd.parseFamd(text)
    assert.ok(parsed.payload, 'a payload at the cap stays readable')
  })

  test(`${encoding}: one char over the cap throws the typed error`, () => {
    const ink = sizedInk(encoding, 1)
    assert.throws(() => famd.serializeFamd('note', payloadOf(ink), encoding), (error) => {
      assert.ok(error instanceof v2.FamdTooLargeError)
      assert.equal(error.code, 'FAMD_TOO_LARGE')
      assert.equal(error.chars, CAP + 1)
      assert.match(error.message, /zu groß/u)
      return true
    })
  })
}

test('a refused save leaves the file on disk untouched', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'famd-limit-'))
  try {
    const target = path.join(dir, 'note.famd')
    const original = famd.serializeFamd('hello', payloadOf(inkWith('small')), 'v2')
    fs.writeFileSync(target, original)
    // Same shape as the main-process save paths: serialize first, write second.
    const save = async (ink) => {
      const text = famd.serializeFamd('hello', payloadOf(ink), 'v2')
      await fs.promises.writeFile(`${target}.tmp`, text)
      await fs.promises.rename(`${target}.tmp`, target)
    }
    await assert.rejects(save(sizedInk('v2', 1)), { code: 'FAMD_TOO_LARGE' })
    assert.equal(fs.readFileSync(target, 'utf8'), original)
    assert.deepEqual(fs.readdirSync(dir), ['note.famd'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a v1 note whose page outgrew v1 is written as v2 and reads back', () => {
  // About 2,000 chars per stroke in v1, about 1,100 packed: a page between the two caps.
  const strokes = Array.from({ length: 6_500 }, (_, i) => ({
    color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner',
    points: Array.from({ length: 60 }, (_, k) => ({ x: (i % 50) / 60 + k * 1e-4, y: 0.01 + Math.floor(i / 50) * 1e-3, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
  }))
  const ink = { schemaVersion: 1, title: 'Seite', strokes }
  assert.ok(JSON.stringify(ink).length > CAP, 'fixture: too large for v1')
  const text = famd.serializeFamd('note', payloadOf(ink), 'v1')
  assert.match(text, /fanotes-famd:v2 /u, 'written as v2')
  assert.equal(famd.famdEncodingForSave(text), 'v2')
  const parsed = famd.parseFamd(text)
  assert.equal(parsed.payload.ink.strokes.length, strokes.length)
  assert.equal(parsed.payload.ink.strokes.at(-1).points.length, 60)
})
