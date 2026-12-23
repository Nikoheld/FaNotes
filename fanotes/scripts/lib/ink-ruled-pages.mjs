// Pages of ruled lines, tables and dots for check-ink-line-repair.mjs: no line on them tells how tall the writing is.
//   node scripts/lib/ink-ruled-pages.mjs <fanotes folder> <scene>     groups one page with the code of that folder
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startInkRecognition } from './ink-recognition-runtime.mjs'

const [WIDTH, HEIGHT] = [900, 1273]
/** A straight stroke of 30 samples, in page pixels. */
const line = (x1, y1, x2, y2) => Array.from({ length: 30 }, (_, at) => [x1 + ((x2 - x1) * at) / 29, y1 + ((y2 - y1) * at) / 29])
const flat = (count, rise = 0) => Array.from({ length: count }, (_, at) => line(100, 100 + at * 40, 500, 100 + at * 40 + rise))
const upright = (count) => Array.from({ length: count }, (_, at) => line(100 + at * 40, 100, 100 + at * 40, 600))
const slanted = line(600, 100, 660, 160)
const table = [...flat(12), ...Array.from({ length: 5 }, (_, at) => line(100 + at * 100, 100, 100 + at * 100, 540))]
const dots = Array.from({ length: 40 }, (_, at) => [[100 + (at % 8) * 60, 100 + Math.floor(at / 8) * 60]])

export const scenes = {
  '12 flat lines and a slanted one': [...flat(12), slanted],
  'only flat lines': flat(12),
  'only upright lines': upright(12),
  'upright lines and a slanted one': [...upright(12), slanted],
  'a drawn table': table,
  'a drawn table and a slanted line': [...table, slanted],
  'single dots': dots,
  'single dots and a slanted line': [...dots, slanted],
  'lines that rise by 0.01 pixels and a slanted one': [...flat(12, 0.01), slanted],
  'lines that rise by half a pixel and a slanted one': [...flat(12, 0.5), slanted],
  'flat lines and a point far outside the page': [...flat(12), slanted, line(100, 700, 1e300, 1e300)],
  'broken points beside flat lines': [...flat(12), slanted, [[100, 700], [Number.NaN, 700], [Infinity, 720]]],
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [, , source, name] = process.argv
  const runtime = await startInkRecognition({ source: path.resolve(source), entry: `export { groupInkLines } from './src/lib/inkRecognition'
export { figureStrokes } from './src/lib/inkLineRepair'
export { loadRecogWasm } from './src/lib/recogCore'` })
  await runtime.app.loadRecogWasm()
  const drawn = scenes[name]
  const strokes = drawn.map((points, at) => ({ id: `s${at}`, tool: 'pen', color: '#000', width: 2, points: points.map(([x, y], step) => ({ x: x / WIDTH, y: y / HEIGHT, t: at * 1_000 + step * 5, pressure: 0.5 })) }))
  const started = performance.now()
  const drawing = []
  const read = runtime.app.groupInkLines(strokes, WIDTH, HEIGHT, drawing).flatMap((entry) => entry.strokes)
  const ms = performance.now() - started
  const usable = drawn.flatMap((points, at) => (points.flat().every(Number.isFinite) ? [at] : []))
  const seen = [...read, ...drawing].sort((first, second) => first - second)
  if (JSON.stringify(seen) !== JSON.stringify(usable)) throw new Error(`strokes ${seen} instead of ${usable}`)
  // Any height a caller may come up with ends as well.
  const sound = drawn.filter((points) => points.flat().every(Number.isFinite)).map((points) => points.map(([x, y]) => ({ x, y })))
  const boxes = sound.map((points) => ({
    left: Math.min(...points.map((point) => point.x)), right: Math.max(...points.map((point) => point.x)),
    top: Math.min(...points.map((point) => point.y)), bottom: Math.max(...points.map((point) => point.y)),
  }))
  for (const height of [0, 1e-300, 0.01, 1, 2, 35, Infinity, Number.NaN]) runtime.app.figureStrokes(sound, boxes, height)
  runtime.stop()
  if (ms > 1_000) throw new Error(`${Math.round(ms)} ms`)
  process.exit(0)
}
