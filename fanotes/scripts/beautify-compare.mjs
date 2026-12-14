// Pictures and numbers of handwriting: raw, medium, strong, one block per sample, painted with the app's own stroke renderer
// (lib/inkStrokePaint.ts in headless Chromium) into $BEAUTIFY_COMPARE/beautify-compare.png; the table gives the numbers for every level.
// Samples: real handwriting from the fixtures (the IAM-OnDB line whole and in two halves; the ScaDS.AI lines are traced fragments of 2 to 6 points
// per stroke, too coarse for this) and the desktop text-to-handwriting engine with a messy hand (labelled synthetic).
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


const readCases = () => JSON.parse(fs.readFileSync(path.join(appRoot, 'scripts', 'fixtures', 'ink-recognition-cases.json'), 'utf8'))
const toInk = (real, strokes) => ({ width: real.sourceWidth, height: real.sourceHeight, strokes, real: true })
const asStroke = (pts, index) => ({ id: `r${index}`, points: pts.map(([x, y], t) => ({ x, y, t: t * 8, pressure: 0.5 })) })
/** The real IAM-OnDB line, or the part of it between two shares of its width. */
const realIam = (from, to) => {
  const real = readCases().find((c) => c.name.startsWith('iam'))
  const strokes = real.strokes.filter((pts) => { const mid = pts.reduce((a, p) => a + p[0], 0) / pts.length; return mid >= from * 1 * Math.max(...real.strokes.flat().map((p) => p[0])) && mid <= to * Math.max(...real.strokes.flat().map((p) => p[0])) + 1e-9 })
  // The halves are scaled like the whole line, so the letters have the same size in all three.
  return { ...toInk(real, strokes.map(asStroke)), sizeFrom: real.strokes.map(asStroke) }
}


// Real pen letters of many writers (UJI Pen Characters v2, UCI repository, CC BY 4.0; 100 units per mm), set into words per writer.
// Not part of the repository: pass the path of ujipenchars2.txt in UJI_PENCHARS (the file stays in a scratch folder).
const ujiSamples = () => {
  const file = process.env.UJI_PENCHARS
  if (!file || !fs.existsSync(file)) return []
  const letters = new Map()
  let current = null
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const word = line.match(/^WORD (\S) (?:trn|tst)_(?:UJI|UPV)_(W\d+)-(\d+)/)
    if (word) { current = { ch: word[1], writer: word[2], trial: Number(word[3]), strokes: [] }; if (current.trial === 1) letters.set(`${current.writer}:${current.ch}`, current); else current = null; continue }
    const pts = line.match(/^\s*POINTS (\d+) # (.*)$/)
    if (pts && current) {
      const nums = pts[2].trim().split(/\s+/).map(Number)
      const out = []
      for (let i = 0; i + 1 < nums.length; i += 2) { const q = [nums[i], nums[i + 1]]; if (!out.length || out.at(-1)[0] !== q[0] || out.at(-1)[1] !== q[1]) out.push(q) }
      if (out.length > 1) current.strokes.push(out)
    }
  }
  const text = process.env.UJI_TEXT || 'Maria mag Wasser'
  const writers = (process.env.UJI_WRITERS || 'W01,W05,W09,W14,W22,W31,W40,W55').split(',')
  const result = []
  for (const writer of writers) {
    const chars = [...text].filter((c) => c !== ' ')
    if (chars.some((c) => !letters.has(`${writer}:${c}`))) continue
    const xLetters = [...'acemnorsuvwxz'].map((c) => letters.get(`${writer}:${c}`)).filter(Boolean)
    const heights = xLetters.map((l) => { const ys = l.strokes.flat().map((p) => p[1]); return Math.max(...ys) - Math.min(...ys) }).sort((a, b) => a - b)
    const xh = heights[heights.length >> 1] || 1
    const k = 3.6 / (xh / 100) // mm per unit * scale: the x-height of the writer becomes 3.6 mm
    const strokes = []
    let penX = 6
    let n = 0
    for (const ch of text) {
      if (ch === ' ') { penX += 4.2; continue }
      const l = letters.get(`${writer}:${ch}`)
      const all = l.strokes.flat()
      const x0 = Math.min(...all.map((p) => p[0])); const y0 = Math.min(...all.map((p) => p[1])); const y1 = Math.max(...all.map((p) => p[1])); const x1 = Math.max(...all.map((p) => p[0]))
      const descender = 'gjpqy'.includes(ch)
      const dy = descender ? -(y0 - (xh * 0)) : -y1 // bottom (or, for a descender, top) goes to the baseline (the top of the x-height for a descender)
      // The letters of a writer were written one by one on the same line; their baseline drifts a little (about 0.25 mm) when they are set into a word.
      const drift = (((n * 7919 + writer.charCodeAt(2) * 31) % 100) / 100 - 0.5) * 0.9
      const baseY = 20 + drift + (descender ? -3.6 : 0)
      for (const stroke of l.strokes) {
        strokes.push({ id: `u${n += 1}`, points: stroke.map(([x, y], t) => ({ x: (penX + (x - x0) * k / 100 * 1) / 210, y: (baseY + (y + dy) * k / 100) / (210 * 0.25), t: t * 8, pressure: 0.5 })) })
      }
      penX += (x1 - x0) * k / 100 + 1.0 + ((letters.size + n) % 5) * 0.12
    }
    result.push({ id: `${writer} (real pen letters)`, make: () => ({ width: 2100, height: 525, strokes, real: true, sizeFrom: strokes }) })
  }
  return result
}

const samples = [
  { id: 'iam (real)', make: () => realIam(0, 1) },
  { id: 'iam right half (real)', make: () => realIam(0.5, 1) },
]

samples.push(...ujiSamples())
const strengths = ['raw', 'subtle', 'medium', 'strong']
const painted = ['raw', 'medium', 'strong']
const med = (v) => { const a = [...v].sort((x, y) => x - y); return a.length ? a[a.length >> 1] : 0 }
const mad = (v) => { const m = med(v); return 1.4826 * med(v.map((x) => Math.abs(x - m))) }
/** How even a text is: baseline scatter (mm), x-height spread (%), slant spread (degrees), gap spread inside words (% of the letter height). */
const evenness = (strokes, ink, mm, refCore = null) => {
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
  // The strokes that count are chosen on the raw writing and stay the same for every level.
  const core = refCore ? refCore.map((index) => items[index]) : items.filter((i) => i.y1 - i.y0 >= 0.6 * h && i.y1 - i.y0 <= 1.4 * h && i.x1 - i.x0 < 3 * h)
  if (!refCore) core.forEach((c) => { c.ref = true })
  const cx = core.map((i) => (i.x0 + i.x1) / 2); const by = core.map((i) => i.y1)
  const sl = []; for (let i = 0; i < cx.length; i += 1) for (let j = i + 1; j < cx.length; j += 1) if (Math.abs(cx[j] - cx[i]) > 1e-6) sl.push((by[j] - by[i]) / (cx[j] - cx[i]))
  const slope = med(sl); const icpt = med(by.map((b, i) => b - slope * cx[i]))
  const baseline = mad(by.map((b, i) => b - (icpt + slope * cx[i]))) / mm
  const height = (mad(core.map((i) => i.y1 - i.y0)) / Math.max(1e-6, med(core.map((i) => i.y1 - i.y0)))) * 100
  const slants = core.filter((i) => i.slant !== null && i.stem > 0.5 * h).map((i) => (Math.atan(i.slant) * 180) / Math.PI)
  const order = [...core].sort((a, b) => a.x0 - b.x0); const gaps = []
  for (let i = 1; i < order.length; i += 1) { const g = order[i].x0 - order[i - 1].x1; if (g > -0.3 * h && g < 0.6 * h) gaps.push(g) }
  return { core: items.map((i, index) => (i.ref ? index : -1)).filter((i) => i >= 0), baseline: +baseline.toFixed(2), height: +height.toFixed(1), slant: +mad(slants).toFixed(1), gap: gaps.length > 2 ? +((mad(gaps) / h) * 100).toFixed(0) : null }
}
/** Wobble: how far the turning angle (steps of 0.4 mm along the strokes) differs from its local average over 7 steps, in degrees; corners (over 40 degrees) left out. A smooth curve or a straight line scores 0. */
const roughness = (strokes, ink, pageWidth) => {
  const mmPx = (pageWidth / 210) * (ink.width / pageWidth)
  const step = 0.4 * mmPx
  let sum = 0; let count = 0
  for (const stroke of strokes) {
    // The samples are joined by a smooth (Catmull-Rom) curve, as the renderer shows them, so sparse samples do not count as wobble.
    const rawX = stroke.points.map((p) => p.x * ink.width); const rawY = stroke.points.map((p) => p.y * ink.height)
    const xs = []; const ys = []
    for (let i = 0; i < rawX.length - 1; i += 1) {
      const i0 = Math.max(0, i - 1); const i2 = i + 1; const i3 = Math.min(rawX.length - 1, i + 2)
      for (let k = 0; k < 8; k += 1) {
        const t = k / 8; const t2 = t * t; const t3 = t2 * t
        xs.push(0.5 * ((2 * rawX[i]) + (-rawX[i0] + rawX[i2]) * t + (2 * rawX[i0] - 5 * rawX[i] + 4 * rawX[i2] - rawX[i3]) * t2 + (-rawX[i0] + 3 * rawX[i] - 3 * rawX[i2] + rawX[i3]) * t3))
        ys.push(0.5 * ((2 * rawY[i]) + (-rawY[i0] + rawY[i2]) * t + (2 * rawY[i0] - 5 * rawY[i] + 4 * rawY[i2] - rawY[i3]) * t2 + (-rawY[i0] + 3 * rawY[i] - 3 * rawY[i2] + rawY[i3]) * t3))
      }
    }
    xs.push(rawX.at(-1)); ys.push(rawY.at(-1))
    const cum = [0]; for (let i = 1; i < xs.length; i += 1) cum.push(cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1]))
    const total = cum.at(-1); if (total < 6 * step) continue
    const m = Math.floor(total / step); const path = []; let seg = 1
    for (let k = 0; k <= m; k += 1) {
      const sPos = k * step; while (seg < xs.length - 1 && cum[seg] < sPos) seg += 1
      const span = cum[seg] - cum[seg - 1]; const t = span > 1e-9 ? (sPos - cum[seg - 1]) / span : 0
      path.push([xs[seg - 1] + (xs[seg] - xs[seg - 1]) * t, ys[seg - 1] + (ys[seg] - ys[seg - 1]) * t])
    }
    const turns = []
    for (let k = 1; k < path.length - 1; k += 1) {
      const ux = path[k][0] - path[k - 1][0]; const uy = path[k][1] - path[k - 1][1]; const vx = path[k + 1][0] - path[k][0]; const vy = path[k + 1][1] - path[k][1]
      turns.push((Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * 180) / Math.PI)
    }
    for (let k = 3; k < turns.length - 3; k += 1) {
      let local = 0; for (let j = -3; j <= 3; j += 1) local += turns[k + j]
      if (Math.abs(turns[k]) < 40) { sum += Math.abs(turns[k] - local / 7); count += 1 }
    }
  }
  return count ? +(sum / count).toFixed(2) : 0
}
const movement = (before, after, ink, pageWidth) => {
  const mmPx = (pageWidth / 210) * (ink.width / pageWidth)
  let sum = 0; let count = 0
  before.forEach((s, i) => s.points.forEach((p, j) => { const q = after[i].points[j]; sum += Math.hypot((q.x - p.x) * ink.width, (q.y - p.y) * ink.height) / mmPx; count += 1 }))
  return +(sum / Math.max(1, count)).toFixed(2)
}

const table = []
const blocks = []
for (const sample of samples) {
  const ink = sample.make()
  let pageWidth = ink.width
  let pageHeight = ink.height
  if (ink.real) {
    const heights = (ink.sizeFrom ?? ink.strokes).map((stroke) => { const ys = stroke.points.map((p) => p.y * ink.height); return Math.max(...ys) - Math.min(...ys) }).sort((a, b) => a - b)
    const allY = ink.strokes.flatMap((stroke) => stroke.points.map((p) => p.y * ink.height))
    const lambda = ink.fit === 'line'
      ? ((Math.max(...allY) - Math.min(...allY)) * 210) / (11 * ink.width)
      : ((heights[heights.length >> 1] || 1) * 210) / (3.5 * ink.width)
    pageWidth *= lambda
    pageHeight *= lambda
  }
  const xs = ink.strokes.flatMap((s) => s.points.map((p) => p.x * ink.width))
  const ys = ink.strokes.flatMap((s) => s.points.map((p) => p.y * ink.height))
  const x0 = Math.min(...xs); const y0 = Math.min(...ys)
  const boxW = Math.max(...xs) - x0; const boxH = Math.max(...ys) - y0
  const rows = {}
  let refCore = null
  for (const strength of strengths) {
    let strokes = ink.strokes
    if (strength !== 'raw') {
      const result = harness.beautifyInk(
        ink.strokes.map((s) => ({ points: s.points, pressureEnabled: true, purpose: 'handwriting', brush: 'fineliner' })),
        { pageWidth, pageHeight, strength, paperStep: null },
      )
      strokes = ink.strokes.map((s, i) => (result.points[i] ? { ...s, points: result.points[i] } : s))
    }
    table.push({ sample: sample.id, strength, move_mm: movement(ink.strokes, strokes, ink, pageWidth), rough_deg: roughness(strokes, ink, pageWidth), ...(() => { const { core, ...rest } = evenness(strokes, { width: ink.width, height: ink.height }, pageWidth / 210 * (ink.width / pageWidth), refCore); if (!refCore) refCore = core; return rest })() })
    rows[strength] = strokes.map((s) => s.points.map((p) => [(p.x * ink.width - x0) / boxW, (p.y * ink.height - y0) / boxW, p.pressure]))
  }
  blocks.push({ id: sample.id, aspect: boxH / boxW, rows })
}

// Painting: the app's own stroke renderer (drawInkStroke) in headless Chromium, one canvas, the levels below each other.
const bundle = await esbuild.build({ entryPoints: [path.join(appRoot, 'src', 'lib', 'inkStrokePaint.ts')], bundle: true, format: 'iife', globalName: 'paint', platform: 'browser', write: false, logLevel: 'error' })
const { chromium } = (await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')).default ?? (await import(process.env.PLAYWRIGHT_CORE || 'playwright-core'))
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  await page.setContent('<body style="margin:0"><canvas id="c"></canvas></body>')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const dataUrl = await page.evaluate(({ blocks: list, levels }) => {
    const CW = 1240; const PAD = 90; const INNER = CW - PAD - 30
    const heightOf = (b) => Math.ceil(b.aspect * INNER) + 34
    const total = list.reduce((sum, b) => sum + heightOf(b) * levels.length + 14, 0)
    const canvas = document.getElementById('c'); canvas.width = CW; canvas.height = total
    const ctx = canvas.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, CW, total)
    let top = 0
    for (const b of list) {
      for (const level of levels) {
        ctx.fillStyle = '#6b7280'; ctx.font = '13px sans-serif'; ctx.fillText(level === 'raw' ? `${b.id}: raw` : level, 8, top + 26)
        for (const pts of b.rows[level]) {
          const stroke = { points: pts.map(([x, y, pressure]) => ({ x: (PAD + x * INNER) / CW, y: (top + 20 + y * INNER) / total, pressure })), baseWidth: 2.3, pressureEnabled: true, color: '#1f2937', purpose: 'handwriting', brush: 'fineliner' }
          window.paint.drawInkStroke(ctx, stroke, CW, total, 0.68, 1, CW, CW, stroke.points.length)
        }
        top += heightOf(b)
      }
      top += 14
    }
    return canvas.toDataURL('image/png')
  }, { blocks, levels: painted })
  fs.writeFileSync(path.join(outDir, 'beautify-compare.png'), Buffer.from(dataUrl.split(',')[1], 'base64'))
} finally { await browser.close() }
fs.rmSync(workDir, { recursive: true, force: true })
console.table(table)
console.log(path.join(outDir, 'beautify-compare.png'))
