// Inserted text boxes ("Textfeld einfügen") never flicker or vanish while the sheet is zoomed
// (wheel and pinch): every animation frame of the zoom is sampled and each box must be present,
// visible (opacity, display, size) and inside the viewport.
// Drives the real app (Electron under Xvfb) with a synthetic vault.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core; FANOTES_SKIP_BROWSER=1 skips it.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')

const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`text field zoom: skipped (${missing})`)
  process.exit(77)
}

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tf-zoom-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })

const buildPdf = (count) => {
  const objs = []
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>'
  objs[2] = `<< /Type /Pages /Kids [${Array.from({ length: count }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] /Count ${count} >>`
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  for (let i = 0; i < count; i += 1) {
    const stream = `BT /F1 24 Tf 60 760 Td (Seite ${i + 1}) Tj ET`
    objs[4 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`
    objs[5 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`
  }
  let out = '%PDF-1.4\n'
  const offsets = []
  for (let i = 1; i < objs.length; i += 1) {
    offsets[i] = out.length
    out += `${i} 0 obj\n${objs[i]}\nendobj\n`
  }
  const xref = out.length
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n${offsets.slice(1).map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const at = '2026-11-01T00:00:00.000Z'
const paragraph = (n) => `Absatz ${n}: Der schnelle braune Fuchs springt über den faulen Hund.`
const ink = (page) => ({
  schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, ...page,
  strokes: Array.from({ length: 12 }, (_, i) => ({
    color: '#202333', baseWidth: 3, pressureEnabled: true, brush: 'fineliner',
    points: Array.from({ length: 40 }, (_, k) => ({ x: 0.6 + (k / 40) * 0.25, y: 0.1 + i * 0.035 + Math.sin(k / 3) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
  })),
})
// Boxes sit on top of typed lines and of the ink.
const boxes = (name) => [
  { id: `tf-${name}-1`, page: 1, x: 0.1, y: 0.09, width: 0.4, fontSize: 18, text: 'Erstes Textfeld über dem Text' },
  { id: `tf-${name}-2`, page: 1, x: 0.62, y: 0.16, width: 0.25, fontSize: 16, text: 'Zweites über der Tinte' },
  { id: `tf-${name}-3`, page: 1, x: 0.2, y: 0.34, width: 0.3, fontSize: 16, text: 'Drittes weiter unten' },
]
const notes = {
  // A handwriting page: the ink page is taller than the typed text.
  Notiz: { style: 'lines', body: `# Notiz\n\n${Array.from({ length: 8 }, (_, i) => paragraph(i + 1)).join('\n\n')}\n`, ink: ink({}) },
  // Typed text taller than the ink page: the sheet's height follows the text.
  Lang: { style: 'lines', body: `# Lang\n\n${Array.from({ length: 40 }, (_, i) => paragraph(i + 1)).join('\n\n')}\n`, ink: ink({}) },
  Zwei: { style: 'squares', body: `# Zwei\n\n${Array.from({ length: 10 }, (_, i) => paragraph(i + 1)).join('\n\n')}\n`, ink: ink({}) },
}
fs.writeFileSync(path.join(vault, 'Blatt.pdf'), buildPdf(3))
fs.writeFileSync(path.join(vault, 'Blatt.famd'), serializeFamd('', { ...emptyFamdPayload(at), textFields: [
  { id: 'tf-Blatt-1', page: 1, x: 0.1, y: 0.2, width: 0.4, fontSize: 18, text: 'Erstes Feld' },
  { id: 'tf-Blatt-2', page: 1, x: 0.5, y: 0.5, width: 0.3, fontSize: 16, text: 'Zweites Feld' },
  { id: 'tf-Blatt-3', page: 2, x: 0.2, y: 0.3, width: 0.3, fontSize: 16, text: 'Drittes Feld' },
] }))
fs.writeFileSync(path.join(vault, 'Anfang.md'), '# Anfang\n\nDie Notiz, die beim Start offen ist.\n')
for (const [name, note] of Object.entries(notes)) {
  fs.writeFileSync(path.join(vault, `${name}.famd`), serializeFamd(note.body, { ...emptyFamdPayload(at), ink: note.ink, paperStyle: note.style, textFields: boxes(name) }))
}
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let child = null
let browser = null
let page = null
let output = ''
const pageErrors = []

const launch = async () => {
  const port = 19_300 + Math.floor(Math.random() * 600)
  output = ''
  child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x900x24', executable, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  browser = null
  for (let tries = 0; tries < 240 && !browser; tries += 1) {
    try { browser = await connectApp(playwright.chromium, port) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-600)}`)
  }
  assert.ok(browser, 'Electron did not open a debugging port')
  page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  await sleep(1200)
  await page.locator('button', { hasText: /^OK$/ }).first().click({ timeout: 2000 }).catch(() => {})
}
const quit = async () => {
  try { await browser?.close() } catch {}
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  await sleep(1500)
}

const openNote = async (name) => {
  await page.locator(`.file-tree__entry-button[data-path="${name}.famd"]`).first().click()
  await page.locator('.cm-content', { hasText: 'Absatz' }).waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => document.querySelectorAll('.note-text-field').length >= 3 && [...document.querySelectorAll('.note-text-field')].every((f) => getComputedStyle(f).opacity !== '0'), null, { timeout: 30_000 })
  await sleep(1200)
}


// Samples every animation frame in the page while `run` drives the zoom.
const sampleFrames = async (label, run) => {
  await page.evaluate(() => {
    window.__tfFrames = []
    window.__tfSampling = true
    const tick = () => {
      if (!window.__tfSampling) return
      const view = document.querySelector('.paper-view')
      const fields = [...(view?.querySelectorAll('.note-text-field') ?? [])].map((field) => {
        const rect = field.getBoundingClientRect()
        const style = getComputedStyle(field)
        const shown = field.querySelector('.note-text-field-render, textarea')
        return { id: field.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field'), opacity: Number(style.opacity), display: style.display, visibility: style.visibility, w: rect.width, h: rect.height, x: rect.left, y: rect.top, shown: Boolean(shown) }
      })
      const sheet = view?.querySelector('.unified-paper')
      window.__tfFrames.push({ t: performance.now(), sheet: sheet ? (({ left, top, width }) => [left, top, width])(sheet.getBoundingClientRect()) : null, zoom: sheet ? sheet.getBoundingClientRect().width / sheet.offsetWidth : 0, fields })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  })
  await run()
  await sleep(600)
  const frames = await page.evaluate(() => { window.__tfSampling = false; return window.__tfFrames })
  if (process.env.TF_DUMP) fs.writeFileSync(process.env.TF_DUMP + label.replace(/\W/g, '_') + '.json', JSON.stringify(frames))
  const zooms = frames.map((frame) => frame.zoom)
  const spread = Math.max(...zooms) / Math.min(...zooms)
  console.log(`  ${label}: ${frames.length} frames, zoom x${spread.toFixed(2)}`)
  assert.ok(frames.length > 15, `${label}: frames were sampled`)
  assert.ok(spread > 1.15, `${label}: the sheet really zoomed`)
  frames.forEach((frame, index) => {
    assert.equal(frame.fields.length, 3, `${label}: frame ${index} has all 3 boxes`)
    for (const field of frame.fields) {
      assert.ok(field.opacity > 0.99 && field.display !== 'none' && field.visibility !== 'hidden' && field.w > 1 && field.h > 1, `${label}: frame ${index} box ${field.id} is visible (opacity ${field.opacity}, ${field.w.toFixed(0)}x${field.h.toFixed(0)})`)
    }
  })
  // A box moves with its sheet: its place and width, as a share of the sheet's width, never jump between two frames
  // (a measure taken in the middle of the gesture used to send PDF boxes across the page for a few frames).
  frames.slice(1).forEach((frame, index) => {
    const before = frames[index]
    frame.fields.forEach((field, i) => {
      const was = before.fields[i]
      const share = (f, snap) => [(f.x - snap.sheet[0]) / snap.sheet[2], (f.y - snap.sheet[1]) / snap.sheet[2], f.w / snap.sheet[2]]
      const [a, b] = [share(field, frame), share(was, before)]
      a.forEach((value, k) => assert.ok(Math.abs(value - b[k]) < 0.12, `${label}: frame ${index + 1} box ${field.id} jumped (${['x', 'y', 'width'][k]} ${b[k].toFixed(3)} -> ${value.toFixed(3)} of the sheet)`))
    })
  })
  return frames
}

let failure = null
try {
  await launch()
  await page.locator('.file-tree__entry-button[data-path="Anfang.md"]').first().click()
  await page.locator('.cm-content', { hasText: 'beim Start offen' }).waitFor({ timeout: 30_000 })
  for (const name of ['Notiz', 'Lang', 'Blatt']) {
    if (name === 'Blatt') {
      await page.locator('.file-tree__entry-button[data-path="Blatt.pdf"]').first().click()
      await page.waitForFunction(() => document.querySelectorAll('.note-text-field').length >= 3 && [...document.querySelectorAll('.note-text-field')].every((f) => getComputedStyle(f).opacity !== '0'), null, { timeout: 30_000 })
      await sleep(1500)
    } else await openNote(name)
    const centre = await page.evaluate(() => { const r = document.querySelector('.paper-view').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 3 } })
    await page.mouse.move(centre.x, centre.y)
    const cdp = await page.context().newCDPSession(page)
    const wheel = async (deltaY, steps) => { for (let i = 0; i < steps; i += 1) { await page.keyboard.down('Control'); await page.mouse.wheel(0, deltaY); await page.keyboard.up('Control'); await sleep(40) } }
    await sampleFrames(`${name} wheel in`, () => wheel(-120, 8))
    await sampleFrames(`${name} wheel out`, () => wheel(120, 16))
    // Pinch: two touches moving apart, then together.
    const pinch = async (from, to) => {
      const point = (gap) => [{ x: centre.x - gap, y: centre.y, id: 1 }, { x: centre.x + gap, y: centre.y, id: 2 }]
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: point(from) })
      for (let i = 1; i <= 20; i += 1) { await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: point(from + (to - from) * i / 20) }); await sleep(25) }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await sampleFrames(`${name} pinch in`, () => pinch(60, 220))
    await sampleFrames(`${name} pinch out`, () => pinch(220, 60))
  }
  console.log('text field zoom: ok')
} catch (error) {
  failure = error
  console.error(failure)
} finally {
  await quit()
  fs.rmSync(temporary, { recursive: true, force: true })
}
if (failure) process.exit(1)
