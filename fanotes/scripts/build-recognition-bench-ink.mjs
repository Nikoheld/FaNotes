// Builds scripts/fixtures/recognition-bench-ink.json: the pen strokes of twelve writers of UJI Pen Characters v2
// (CC BY 4.0, DOI 10.24432/C5FG8S), the letters the recognition benchmark composes its pages from.
//   node scripts/build-recognition-bench-ink.mjs /path/to/ujipenchars2.txt
// Six writers belong to the pages used for tuning, six others to the pages kept aside (see recognition-bench-pages.mjs).
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { BENCH_WRITERS } from './lib/recognition-bench-pages.mjs'

const source = process.argv[2]
assert.ok(source, 'usage: node scripts/build-recognition-bench-ink.mjs <ujipenchars2.txt>')
const target = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'recognition-bench-ink.json')
const wanted = new Set([...BENCH_WRITERS.tune, ...BENCH_WRITERS.held])
const CHARS = /^[A-Za-z0-9üÜ!"%'(),\-.:;<>?]$/u
const DESCENDER = /^[fgjpqy,;()]$/u
const FREE = /^[!"%'(),\-.:;<>?]$/u

const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]
/** Ramer-Douglas-Peucker: the same path with fewer points (tolerance in 1/100 mm). */
const simplify = (points, tolerance) => {
  if (points.length < 3) return points
  const [ax, ay] = points[0]
  const [bx, by] = points.at(-1)
  const length = Math.hypot(bx - ax, by - ay)
  let worst = 0
  let at = 0
  for (let index = 1; index < points.length - 1; index += 1) {
    const [x, y] = points[index]
    const distance = length < 1e-6 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length
    if (distance > worst) { worst = distance; at = index }
  }
  if (worst <= tolerance) return [points[0], points.at(-1)]
  return [...simplify(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(points.slice(at), tolerance)]
}

const writers = new Map()
const lines = fs.readFileSync(source, 'utf8').split(/\r?\n/u)
for (let cursor = 0; cursor < lines.length; cursor += 1) {
  const header = /^WORD\s+(\S+)\s+(\S+)-0[12]$/u.exec(lines[cursor].trim())
  if (!header || !wanted.has(header[2]) || !CHARS.test(header[1])) continue
  const count = Number(/^NUMSTROKES\s+(\d+)$/u.exec(lines[++cursor].trim())[1])
  const strokes = []
  for (let index = 0; index < count; index += 1) {
    const values = /^POINTS\s+\d+\s+#\s+(.+)$/u.exec(lines[++cursor].trim())[1].trim().split(/\s+/u).map(Number)
    const points = []
    for (let at = 0; at < values.length; at += 2) points.push([values[at], values[at + 1]])
    strokes.push(simplify(points, 4))
  }
  const writer = writers.get(header[2]) ?? {}
  ;(writer[header[1]] ??= []).push(strokes)
  writers.set(header[2], writer)
}

const out = {
  note: 'Pen strokes of twelve writers of UJI Pen Characters v2 (F. Prat et al., CC BY 4.0, DOI 10.24432/C5FG8S), path-simplified and aligned to one baseline by scripts/build-recognition-bench-ink.mjs. Units: 1000 = the x-height of the writer; y grows downwards, 0 is the baseline. Benchmark data only, never shipped.',
  writers: {},
}
for (const name of wanted) {
  const writer = writers.get(name)
  assert.ok(writer, `writer ${name} is not in the data set`)
  const extent = (strokes, axis) => {
    const values = strokes.flat().map((point) => point[axis])
    return [Math.min(...values), Math.max(...values)]
  }
  const all = (chars, pick) => [...chars].flatMap((char) => (writer[char] ?? []).map((strokes) => pick(extent(strokes, 1))))
  const baseline = median(all('acemnorsuvwxz', (range) => range[1]))
  const xHeight = median(all('acemnorsuvwxz', (range) => range[1] - range[0]))
  const glyphs = {}
  for (const [char, variants] of Object.entries(writer)) {
    glyphs[char] = variants.map((strokes) => {
      const [left, right] = extent(strokes, 0)
      const [, bottom] = extent(strokes, 1)
      // The letters were written one by one into boxes: a letter that stands on the line is put on it, with a third of
      // the writer's own wobble; descenders and marks keep the height they were written at.
      const base = DESCENDER.test(char) || FREE.test(char) ? baseline : bottom - (bottom - baseline) * 0.33
      const scale = 1000 / xHeight
      return {
        w: Math.round((right - left) * scale),
        s: strokes.map((stroke) => stroke.flatMap(([x, y]) => [Math.round((x - left) * scale), Math.round((y - base) * scale)])),
      }
    })
  }
  out.writers[name] = glyphs
}
fs.writeFileSync(target, `${JSON.stringify(out)}\n`)
console.log(`${path.basename(target)}: ${wanted.size} writers, ${(fs.statSync(target).size / 1024).toFixed(0)} KiB`)
