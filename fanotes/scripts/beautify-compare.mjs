// Pictures of handwriting: raw, subtle, medium, strong, one block per sample (SVG in $BEAUTIFY_COMPARE, default tmp).
// Samples: the desktop text-to-handwriting engine with a messy hand (uneven baseline, size and slant per letter) and real IAM-OnDB lines.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const outDir = process.env.BEAUTIFY_COMPARE ?? os.tmpdir()
const esbuild = await import('esbuild')
const workDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-beautify-compare-'))
const bundlePath = path.join(workDir, 'harness.mjs')
await esbuild.build({
  entryPoints: [path.join(appRoot, 'scripts', 'fixtures', 'ink-eval-harness.ts')],
  bundle: true, format: 'esm', platform: 'neutral', target: 'es2022', outfile: bundlePath, logLevel: 'error',
  loader: { '.json': 'json' }, mainFields: ['module', 'main'],
})
globalThis.window = globalThis
globalThis.document = { baseURI: 'file:///', documentElement: { dataset: {} } }
const harness = await import(pathToFileURL(bundlePath).href)

let seed = 21
const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 - 0.5 }
const PAGE = { width: 1800, height: 1273 }

/** A messy hand: each letter gets its own baseline offset, size, slant and a little wobble. */
const messy = (ink, amount = 1) => {
  const W = ink.width
  const H = ink.height
  const em = 34
  return {
    ...ink,
    strokes: ink.strokes.map((stroke) => {
      const xs = stroke.points.map((p) => p.x * W)
      const ys = stroke.points.map((p) => p.y * H)
      const cx = (Math.min(...xs) + Math.max(...xs)) / 2
      const by = Math.max(...ys)
      const dy = rnd() * 0.22 * em * amount
      const dx = rnd() * 0.12 * em * amount
      const scale = 1 + rnd() * 0.3 * amount
      const shear = rnd() * 0.42 * amount
      const w1 = rnd() * 6.28
      return {
        ...stroke,
        points: stroke.points.map((p, i) => {
          const x = p.x * W
          const y = p.y * H
          const sx = cx + (x - cx) * scale + shear * (by - y) + dx
          const sy = by + (y - by) * scale + dy
          return { ...p, x: (sx + 0.5 * Math.sin(i / 3 + w1) + rnd() * 0.7) / W, y: (sy + 0.5 * Math.cos(i / 4 + w1) + rnd() * 0.7) / H }
        }),
      }
    }),
  }
}

const samples = [
  { id: 'print', make: () => messy(harness.synthesizeCase('Das Haus am See ist schön', { connect: false, variation: 0.9, seed: 5, slant: 0.08, wave: 0.12, drift: 0.2 })) },
  { id: 'cursive', make: () => messy(harness.synthesizeCase('Wir fahren morgen nach Hause', { connect: true, variation: 0.9, seed: 9, slant: 0.2, wave: 0.1 }), 0.6) },
  { id: 'print-2', make: () => messy(harness.synthesizeCase('Montag Hausaufgaben lernen 45', { connect: false, variation: 0.8, seed: 13, slant: -0.05, wave: 0.18, drift: -0.3 })) },
  { id: 'iam', make: () => {
    const real = JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', 'ink-recognition-cases.json'), 'utf8')).find((c) => c.name.startsWith('iam'))
    return { width: real.sourceWidth, height: real.sourceHeight, strokes: real.strokes.map((pts, index) => ({ id: `r${index}`, points: pts.map(([x, y], t) => ({ x, y, t: t * 8, pressure: 0.5 })) })), real: true }
  } },
]

const strengths = ['raw', 'subtle', 'medium', 'strong']
const med = (v) => { const a = [...v].sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 0 }
const mad = (v) => { const m = med(v); return 1.4826 * med(v.map((x) => Math.abs(x - m))) }
/** How even a text is: baseline scatter (mm), x-height spread (%), slant spread (degrees), gap spread inside words (% of the letter height). */
const evenness = (strokes, ink, mm) => {
  const items = strokes.map((s) => {
    const xs = s.points.map((p) => p.x * ink.width); const ys = s.points.map((p) => p.y * ink.height)
    let up = 0; const slants = []
    for (let i = 1; i < s.points.length; i += 1) {
      const dx = xs[i] - xs[i - 1]; const dy = ys[i] - ys[i - 1]
      if (Math.abs(dy) > Math.abs(dx) && Math.abs(dy) > 0.02 * mm) { slants.push({ v: -dx / dy, w: Math.abs(dy) }); up += Math.abs(dy) }
    }
    const sorted = slants.sort((a, b) => a.v - b.v); let acc = 0; let slant = null
    for (const it of sorted) { acc += it.w; if (acc >= up / 2) { slant = it.v; break } }
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys), slant, stem: up }
  })
  const h = med(items.map((i) => i.y1 - i.y0))
  const core = items.filter((i) => i.y1 - i.y0 >= 0.6 * h && i.y1 - i.y0 <= 1.4 * h && i.x1 - i.x0 < 3 * h)
  const cx = core.map((i) => (i.x0 + i.x1) / 2); const by = core.map((i) => i.y1)
  const sl = []; for (let i = 0; i < cx.length; i += 1) for (let j = i + 1; j < cx.length; j += 1) if (Math.abs(cx[j] - cx[i]) > 1e-6) sl.push((by[j] - by[i]) / (cx[j] - cx[i]))
  const slope = med(sl); const icpt = med(by.map((b, i) => b - slope * cx[i]))
  const baseline = mad(by.map((b, i) => b - (icpt + slope * cx[i]))) / mm
  const height = (mad(core.map((i) => i.y1 - i.y0)) / Math.max(1e-6, med(core.map((i) => i.y1 - i.y0)))) * 100
  const slants = core.filter((i) => i.slant !== null && i.stem > 0.5 * h).map((i) => (Math.atan(i.slant) * 180) / Math.PI)
  const order = [...core].sort((a, b) => a.x0 - b.x0); const gaps = []
  for (let i = 1; i < order.length; i += 1) { const g = order[i].x0 - order[i - 1].x1; if (g > -0.3 * h && g < 0.6 * h) gaps.push(g) }
  return { baseline: +baseline.toFixed(2), height: +height.toFixed(1), slant: +mad(slants).toFixed(1), gap: gaps.length > 2 ? +((mad(gaps) / h) * 100).toFixed(0) : null }
}
const table = []
let svg = ''
let top = 0
const label = { raw: 'raw', subtle: 'subtle', medium: 'medium', strong: 'strong' }
for (const sample of samples) {
  const ink = sample.make()
  let pageWidth = ink.width
  let pageHeight = ink.height
  if (ink.real) {
    const heights = ink.strokes.map((stroke) => { const ys = stroke.points.map((p) => p.y * ink.height); return Math.max(...ys) - Math.min(...ys) }).sort((a, b) => a - b)
    const lambda = ((heights[heights.length >> 1] || 1) * 210) / (3.5 * ink.width)
    pageWidth *= lambda
    pageHeight *= lambda
  }
  const xs = ink.strokes.flatMap((s) => s.points.map((p) => p.x * ink.width))
  const ys = ink.strokes.flatMap((s) => s.points.map((p) => p.y * ink.height))
  const x0 = Math.min(...xs)
  const y0 = Math.min(...ys)
  const boxW = Math.max(...xs) - x0
  const boxH = Math.max(...ys) - y0
  const k = 1100 / boxW
  const blockH = boxH * k + 36
  for (const strength of strengths) {
    let strokes = ink.strokes
    if (strength !== 'raw') {
      const result = harness.beautifyInk(
        ink.strokes.map((s) => ({ points: s.points, pressureEnabled: true, purpose: 'handwriting', brush: 'fineliner' })),
        { pageWidth, pageHeight, strength, paperStep: null },
      )
      strokes = ink.strokes.map((s, i) => (result.points[i] ? { ...s, points: result.points[i] } : s))
    }
    table.push({ sample: sample.id, strength, ...evenness(strokes, { width: ink.width, height: ink.height }, pageWidth / 210 * (ink.width / pageWidth)) })
    const paths = strokes.map((s) => `<polyline fill="none" stroke="#1f2937" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${s.points.map((p) => `${((p.x * ink.width - x0) * k + 90).toFixed(1)},${((p.y * ink.height - y0) * k + top + 26).toFixed(1)}`).join(' ')}"/>`).join('')
    svg += `<text x="8" y="${top + 24}" font-size="13" font-family="sans-serif" fill="#6b7280">${label[strength]}</text>${paths}`
    top += blockH
  }
  top += 24
}
fs.writeFileSync(path.join(outDir, 'beautify-compare.svg'), `<svg xmlns="http://www.w3.org/2000/svg" width="1220" height="${Math.ceil(top)}"><rect width="100%" height="100%" fill="#fff"/>${svg}</svg>`)
fs.rmSync(workDir, { recursive: true, force: true })
console.table(table)
console.log(`${path.join(outDir, 'beautify-compare.svg')} height ${Math.ceil(top)}`)
