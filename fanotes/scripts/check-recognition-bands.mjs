// Page conversion building blocks, in Node: the bands a big page is read in, the cooperative gate (yield + cancel) and the
// cache fingerprint of a line. Run: node --experimental-strip-types scripts/check-recognition-bands.mjs
import assert from 'node:assert/strict'
import { classicBands, CLASSIC_CHUNK_THRESHOLD, recognitionBands } from '../src/lib/recognitionBands.ts'
import { createRecognitionGate, RecognitionCancelled } from '../src/lib/recognitionGate.ts'

const height = 2000
/** A text-like line of `count` strokes, each 20 px high, at pixel row `top`. */
const line = (top, count) => Array.from({ length: count }, (_, k) => ({ points: [{ x: k / count, y: top / height }, { x: k / count + 0.01, y: (top + 20) / height }] }))
const page = (lines, perLine) => lines.flatMap((top) => line(top, perLine))
const all = (strokes) => strokes.map((_, index) => index)

// A small page is one band, untouched.
{
  const strokes = page([100, 160, 220], 10)
  const bands = recognitionBands(strokes, all(strokes), height, 1500)
  assert.equal(bands.length, 1)
  assert.deepEqual(bands[0], all(strokes))
}
// A big page is cut at gaps between lines, never inside a line; every stroke is in exactly one band.
{
  const strokes = page(Array.from({ length: 40 }, (_, k) => 40 + k * 40), 30)
  const bands = recognitionBands(strokes, all(strokes), height, 300)
  assert.ok(bands.length >= 4, `bands ${bands.length}`)
  assert.equal(bands.flat().length, strokes.length)
  assert.equal(new Set(bands.flat()).size, strokes.length)
  for (const band of bands) {
    assert.ok(band.length <= 300 + 30, 'a band stays near the limit')
    assert.deepEqual(band, [...band].sort((a, b) => a - b), 'ascending indexes')
    const rows = new Set(band.map((index) => Math.round(strokes[index].points[0].y * height)))
    for (const row of rows) assert.ok(band.filter((index) => Math.round(strokes[index].points[0].y * height) === row).length === 30, 'a line is never split')
  }
}
// A detached i-dot (a gap smaller than most of a letter above the line) stays with its line.
{
  const strokes = [...page(Array.from({ length: 20 }, (_, k) => 100 + k * 60), 20), { points: [{ x: 0.5, y: (100 + 10 * 60 - 12) / height }, { x: 0.5, y: (100 + 10 * 60 - 10) / height }] }]
  const dot = strokes.length - 1
  const bands = recognitionBands(strokes, all(strokes), height, 100)
  assert.equal(bands.flat().length, strokes.length)
  const bandOfDot = bands.find((band) => band.includes(dot))
  assert.ok(bandOfDot.length > 1, 'the dot is not alone')
  assert.ok(bandOfDot.some((index) => Math.round(strokes[index].points[0].y * height) === 700), 'the dot is with the line below it')
}
// A page without any gap stays whole (nothing to cut at).
{
  const strokes = Array.from({ length: 500 }, (_, k) => ({ points: [{ x: 0.1, y: k / 600 }, { x: 0.2, y: k / 600 + 0.05 }] }))
  assert.equal(recognitionBands(strokes, all(strokes), height, 100).length, 1)
}
// classicBands: small pages are one call; big pages are cut.
{
  const small = page([100, 160], 20)
  assert.equal(classicBands(small, height).length, 1)
  const big = page(Array.from({ length: 30 }, (_, k) => 40 + k * 50), 20)
  assert.ok(big.length > CLASSIC_CHUNK_THRESHOLD)
  const bands = classicBands(big, height)
  assert.ok(bands.length > 5 && bands.every((band) => band.length <= 100))
  assert.equal(bands.flat().length, big.length)
}
// The gate yields after its slice, and a cancelled run throws at the next gate.
{
  let clock = 0
  let slept = 0
  let cancelled = false
  const gate = createRecognitionGate({ isCancelled: () => cancelled, sliceMs: 8, pauseMs: 3, now: () => clock, sleep: async (ms) => { slept += ms } })
  await gate()
  assert.equal(gate.yields(), 0, 'no yield inside the slice')
  clock += 9
  await gate()
  assert.equal(gate.yields(), 1)
  assert.equal(slept, 3)
  cancelled = true
  await assert.rejects(gate(), RecognitionCancelled)
}
console.log('recognition bands: ok')
