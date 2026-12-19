// The Android recognition host (src/recognitionHost) and the tablet's Kotlin side agree on the
// bridge encoding: float32 arrays as base64 of their little-endian bytes. The same vector is
// asserted in android/core RecognitionCoreTest.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const { float32ToBase64, base64ToFloat32 } = await server.ssrLoadModule('/src/recognitionHost/codec.ts')
  const values = new Float32Array([1, -2.5, 0.1, 3.4028234663852886e38])
  assert.equal(float32ToBase64(values), 'AACAPwAAIMDNzMw9//9/fw==')
  assert.deepEqual(Array.from(base64ToFloat32('AACAPwAAIMDNzMw9//9/fw==')), Array.from(values))
  assert.throws(() => base64ToFloat32('AAA='), /unvollständig/u)
  // A whole line image (64 × 2048) survives the round trip, also past the 32 KiB chunk size.
  const image = new Float32Array(64 * 2048).map((_, index) => (index % 97) / 96)
  assert.deepEqual(base64ToFloat32(float32ToBase64(image)), image)
  // The bundle entry and the app's pinned model manifest stay in place.
  assert.match(fs.readFileSync('recognition.html', 'utf8'), /src\/recognitionHost\/main\.ts/u)
  assert.equal(
    fs.readFileSync('../android/app/src/main/assets/recognition/fanotes-ink-manifest.json', 'utf8'),
    fs.readFileSync('public/ocr/fanotes-ink/manifest.json', 'utf8'),
  )
  // A whole page goes to the glyph recognizer in bands, never as one call over thousands of strokes (the call's cost
  // grows with the square of its strokes: minutes for a page, past the host's 120 s limit).
  const { recognizeClassicPage } = await server.ssrLoadModule('/src/lib/pageRecognition.ts')
  const { createRecognitionGate } = await server.ssrLoadModule('/src/lib/recognitionGate.ts')
  const calls = []
  const engine = {
    recognizeExpression: (band) => { calls.push(band.length); return band.map((_, index) => ({ id: `t${index}`, char: 'a', isLayout: false, confidence: 90, alternatives: [] })) },
    recognizedSentence: (tokens) => tokens.map((token) => token.char).join(''),
  }
  const row = (top) => Array.from({ length: 20 }, (_, k) => ({ points: [{ x: k / 20, y: top }, { x: k / 20 + 0.01, y: top + 0.01 }] }))
  const page = Array.from({ length: 40 }, (_, index) => row(0.02 + index * 0.024)).flat()
  const result = await recognizeClassicPage(engine, { model: [], labels: [], layoutExamples: [] }, page, 2000, 'text', 'de', 'text', createRecognitionGate({ sliceMs: Infinity }))
  assert.ok(calls.length >= 8 && Math.max(...calls) <= 100 && calls.reduce((sum, count) => sum + count, 0) === page.length, `bands ${calls}`)
  assert.equal(new Set(result.tokens.map((token) => token.id)).size, page.length, 'token ids stay unique across bands')
  assert.equal(result.value.split('\n').length, calls.length)
  calls.length = 0
  await recognizeClassicPage(engine, { model: [], labels: [], layoutExamples: [] }, page.slice(0, 60), 2000, 'text', 'de', 'text', createRecognitionGate({ sliceMs: Infinity }))
  assert.deepEqual(calls, [60], 'a small page is one call, as before')
  console.log('Android-Erkennungshost erfolgreich: Brückenkodierung und Modellmanifest geprüft.')
} finally {
  await server.close()
}
