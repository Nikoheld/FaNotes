// Times the shipped wasm hot paths on synthetic data, so a change to the Rust crates can show
// its effect where the app runs it (the wasm built by `npm run build:rust-wasm`).
//
//   node scripts/bench-rust-wasm.mjs [runs]
//
// - recognition: `inkDecode` (CTC prefix beam search with the German character model).
// - raster: `InkRaster` cold tile render, warm paint and the RGBA hand-over on a dense page.
// Prints median and best wall time per step and a checksum of the output, which must not change
// when only speed changed.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const appRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const runs = Number(process.argv[2]) || 15

const recog = await import(path.join(appRoot, 'src/lib/recogWasm/fanotes_recog_wasm.js'))
recog.initSync({ module: readFileSync(path.join(appRoot, 'src/lib/recogWasm/fanotes_recog_wasm_bg.wasm')) })
const raster = await import(path.join(appRoot, 'src/lib/rasterWasm/fanotes_raster_wasm.js'))
const { RASTER_WASM_BASE64 } = await import(path.join(appRoot, 'src/lib/rasterWasm/bytes.ts'))
raster.initSync({ module: Buffer.from(RASTER_WASM_BASE64, 'base64') })

const checksum = (bytes) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < bytes.length; index += 7) hash = Math.imul(hash ^ bytes[index], 0x01000193)
  return (hash >>> 0).toString(16).padStart(8, '0')
}
const rng = (seed) => () => {
  seed ^= seed << 13
  seed ^= seed >>> 17
  seed ^= seed << 5
  return (seed >>> 0) / 4294967296
}
const timed = (label, work, count = runs) => {
  const times = []
  let result
  for (let run = 0; run < count; run += 1) {
    const start = performance.now()
    result = work()
    times.push(performance.now() - start)
  }
  times.sort((left, right) => left - right)
  console.log(`${label.padEnd(30)} median ${times[times.length >> 1].toFixed(2).padStart(8)} ms  best ${times[0].toFixed(2).padStart(8)} ms  ${result}`)
}

// Recognition.
{
  const model = readFileSync(path.join(appRoot, 'public/ocr/fanotes-ink/de.fnlm'))
  recog.setInkLanguageModel('de', model)
  recog.setInkExactWords('de', readFileSync(path.join(appRoot, 'public/spell/de.words'), 'utf8').split('\n').filter(Boolean).map((word) => word.toLowerCase()))
  // The alphabet is stored in the model: bytes 4 + 2 + 1 + 1 + 4, then `n` UTF-8 characters.
  const length = model.readUInt32LE(8)
  const alphabet = [...model.subarray(12, 12 + length).toString('utf8')]
  const classes = alphabet.length + 1
  const text = 'Das wird nie enden, sagte der Lehrer und schloss das Heft. Die Olympischen Spiele dauern lange. Am 31. Dezember 2023 war alles anders als gedacht.'
  const next = rng(0x2545f491)
  const logits = []
  for (const character of text) {
    const index = alphabet.indexOf(character) + 1
    for (let repeat = 0; repeat < 3; repeat += 1) {
      const target = repeat === 2 ? 0 : index
      for (let cls = 0; cls < classes; cls += 1) {
        logits.push(next() * 3 + (cls === (index + 1) % classes ? 2.5 : 0) + (cls === target ? 6 : 0))
      }
    }
  }
  const input = Float32Array.from(logits)
  timed('inkDecode (146 chars)', () => {
    const json = recog.inkDecode(input, classes, alphabet.join(''), 'de', '')
    return `${JSON.parse(json).text.length} chars, hash ${checksum(Buffer.from(json))}`
  })
}

// Raster.
{
  const count = 6000
  const [width, height] = [1600, 9000]
  const next = rng(0x9e3779b9)
  const header = []
  const points = []
  const stroke = (pointCount, build) => {
    header.push(pointCount, 2.4, 1, 0x202333, 0, -1, 0, NaN, NaN, -1, 0)
    for (let index = 0; index < pointCount; index += 1) points.push(...build(index))
  }
  for (let index = 0; index < count; index += 1) {
    const x = next() * (width - 80)
    const y = next() * (height - 80)
    const dx = next() * 3 - 1.5
    const dy = next() * 3 - 1.5
    stroke(30, (t) => [(x + t * dx * 1.2 + Math.sin(t * 0.7) * 4) / width, (y + t * dy * 1.2 + Math.cos(t * 0.5) * 4) / height, 0.4 + 0.3 * Math.abs(Math.sin(t * 0.2))])
  }
  for (let index = 0; index < count / 40; index += 1) {
    const x = next() * 200
    const y = next() * (height - 200)
    stroke(400, (t) => [(x + t * 3.6) / width, (y + Math.sin(t * 0.05) * 20 + t * 0.3) / height, 0.5])
  }
  const scene = new raster.InkRaster()
  scene.setScene(width, height, 0.5, Float64Array.from(header), Float64Array.from(points))
  let band = 0
  timed('setScene (6150 strokes)', () => scene.setScene(width, height, 0.5, Float64Array.from(header), Float64Array.from(points)), 5)
  timed('cold paint 1600x1100', () => {
    band += 1
    const bytes = scene.paint(1, 1, 0, 700 * band, 0, 0, 1600, 1100)
    return `${scene.lastTilesRendered()} tiles, hash ${checksum(bytes)}`
  }, 6)
  timed('warm paint 1600x1100', () => `hash ${checksum(scene.paint(1, 1, 0, 700 * band, 0, 0, 1600, 1100))}`, runs * 3)
}
