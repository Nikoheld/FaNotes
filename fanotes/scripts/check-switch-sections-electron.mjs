// Tab switch speed and collapsible sections, in the real desktop app (Electron under Xvfb), on .fanote notes.
//
// 1. Switching between open notes (a long typed note, an ink-heavy note, a PDF note) shows the target within a time
//    budget once the notes have been open (SWITCH_BUDGET_MS, default 200 ms for text and PDF; SWITCH_INK_BUDGET_MS,
//    default 120 ms for 3000 strokes: the note's picture, lib/tabSnapshot, is on screen while the live board paints,
//    which takes 300-450 ms under Xvfb's software rendering). The picture must equal the live note, never receive
//    input and never be shown after an edit. SWITCH_BENCH=1 prints every timing.
// 2. Collapsible sections open and close in keyboard mode, pen mode and touch: <details> blocks and ink section
//    bands, with the mouse, with Enter and Space on the focused arrow, and without moving the caret.
// Needs a built renderer (`vite build`), Xvfb and playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it.
// Set SWITCH_SHOTS=<dir> to keep screenshots. Synthetic vaults only.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CALIBRATION, REFERENCE_MS, median, speedFactor } from './lib/runner-speed.mjs'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { convertFixtureVault } = await import('./lib/fanote-fixture.mjs')
const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v Xvfb'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no Xvfb'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`switch sections: skipped (${missing})`)
  process.exit(77)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const shots = process.env.SWITCH_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-switch-sections-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, timeout = 20_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { if (await check()) return true; await sleep(150) }
  return false
}
const results = []
const ok = (name, pass, detail = '') => { results.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 240)}` : ''}`) }
const paragraph = (title, n) => `${title} Absatz ${n}: Der schnelle braune Fuchs springt über den faulen Hund und läuft weiter über die ganze Seite.`


const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const at = '2026-11-01T00:00:00.000Z'
const strokesOf = (count, from = 0.02, span = 0.95) => Array.from({ length: count }, (_, i) => ({
  color: '#1d4ed8', baseWidth: 3, pressureEnabled: false, brush: 'fineliner',
  points: Array.from({ length: 40 }, (_, k) => ({ x: 0.1 + (k / 40) * 0.7, y: from + (i / count) * span + Math.sin(k / 4) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
}))
const inkNote = (count, sections) => ({
  ...emptyFamdPayload(at),
  paperStyle: 'lines',
  ink: {
    schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 3600, createdAt: at, updatedAt: at,
    strokes: strokesOf(count), ...(sections ? { sections } : {}),
  },
})
const section = (id, top, bodyTop, extra = {}) => ({ id, top, bodyTop, collapsed: false, hidden: null, ...extra })
const makePdf = (pages = 30) => {
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${Array.from({ length: pages }, (_, i) => `${3 + i * 2} 0 R`).join(' ')}] /Count ${pages} >>`]
  for (let i = 0; i < pages; i += 1) {
    const text = `BT /F1 24 Tf 40 60 Td (Seite ${i + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${4 + i * 2} 0 R /Resources << /Font << /F1 ${3 + pages * 2} 0 R >> >> >>`)
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  }
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
const detailsText = (title) => `# ${title}\n\n${paragraph(title, 1)}\n\n<details>\n<summary>Klappe eins</summary>\n\nVerborgener Inhalt eins.\n\n</details>\n\n${paragraph(title, 2)}\n\n<details open>\n<summary>Klappe zwei</summary>\n\nSichtbarer Inhalt zwei.\n\n</details>\n\n${Array.from({ length: 30 }, (_, i) => paragraph(title, i + 3)).join('\n\n')}\n`

const display = `:${700 + Math.floor(Math.random() * 90)}`
const display_ = spawn(xvfb, [display, '-screen', '0', '1440x900x24', '-nolisten', 'tcp'], { stdio: 'ignore' })
const children = []
const stopAll = () => {
  for (const child of children) { try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ } }
  try { display_.kill('SIGKILL') } catch { /* gone */ }
}
process.on('exit', stopAll)
await sleep(800)

async function makeProfile(label, extra) {
  const dir = path.join(temporary, label)
  const profile = { dir, home: path.join(dir, 'home'), configHome: path.join(dir, 'config'), runtime: path.join(dir, 'runtime'), vault: path.join(dir, 'home', 'Notizen') }
  profile.userData = path.join(profile.configHome, 'FaNotes')
  for (const directory of [profile.home, profile.configHome, profile.runtime, profile.vault, profile.userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
  extra(profile)
  await convertFixtureVault(profile.vault)
  fs.writeFileSync(path.join(profile.userData, 'config.json'), `${JSON.stringify({
    version: 3,
    vaultPath: profile.vault,
    settings: { uiLanguage: 'de', experimentalFanoteFormat: true, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, diagnosticsSettingsVersion: 1, diagnosticsNoticeSeen: true, reduceMotion: true },
    onboarding: { version: 1, completed: true },
  }, null, 2)}\n`, { mode: 0o600 })
  return profile
}
const envFor = (profile) => ({ ...process.env, DISPLAY: display, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime })
async function launch(profile) {
  const port = 19_700 + Math.floor(Math.random() * 250)
  const child = spawn(executable, [root, `--remote-debugging-port=${port}`, '--no-sandbox'], { env: envFor(profile), stdio: ['ignore', 'pipe', 'pipe'] })
  children.push(child)
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  let browser = null
  const deadline = Date.now() + 60_000
  while (Date.now() < deadline && !browser) {
    try { browser = await connectApp(chromium, port) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-500)}`)
  }
  assert.ok(browser, 'Electron did not open a debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const quit = async () => {
    await browser.close().catch(() => {})
    try { process.kill(child.pid, 'SIGTERM') } catch { /* gone */ }
    await until(() => child.exitCode !== null || child.signalCode !== null, 15_000)
    try { process.kill(child.pid, 'SIGKILL') } catch { /* gone */ }
  }
  return { page, quit }
}
const shot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
const openFromTree = async (page, stem) => {
  await page.locator('.file-tree__row', { hasText: stem }).first().locator('.file-tree__entry-button').dblclick()
  await page.locator('.note-tab.active .note-tab-main', { hasText: stem }).waitFor({ timeout: 20_000 })
  await sleep(2500)
}
const isPen = (page) => page.evaluate(() => Boolean(document.querySelector('.editor-toolbar.is-ink')))
const setMode = async (page, pen) => {
  if ((await isPen(page)) !== pen) { await page.keyboard.press('Control+d'); await sleep(900) }
  assert.equal(await isPen(page), pen, 'mode switch')
}

// ---- Tab switch timing -------------------------------------------------------------------------------------------
// Time from the pointerdown on the tab to the first frame in which the target note's content is on screen.
//
// Runner speed: the verdict is the MEDIAN of several samples, not the worst one. The first samples after the notes opened
// are cold (first paint, font and glyph caches: in CI the first sample of a stem was 240 ms and the next ones 180/170),
// so SWITCH_WARMUP_ROUNDS rounds are discarded. The budget is multiplied by the measured speed of the runner (see
// lib/runner-speed.mjs, at most 3x). A real regression still fails: a switch that is slower than the budget on the
// median, or any single switch slower than 3x the scaled budget, or a note that never shows (-1).
const SWITCH_BUDGET_MS = Number(process.env.SWITCH_BUDGET_MS || 200)
const SWITCH_INK_BUDGET_MS = Number(process.env.SWITCH_INK_BUDGET_MS || 120)
const timeSwitch = (page, stem, kind) => page.evaluate(({ stem: target, kind: noteKind }) => new Promise((resolve) => {
  const tab = [...document.querySelectorAll('.note-tab-main')].find((button) => (button.textContent ?? '').includes(target))
  const ready = () => {
    // The tab snapshot is the target note on screen (text and ink) in the first frame; the live board paints underneath.
    if (noteKind === 'ink' && document.querySelector('.tab-snapshot')) return true
    const active = document.querySelector('.note-tab.active .note-tab-main')
    if (!active || !(active.textContent ?? '').includes(target)) return false
    if (noteKind === 'text') return (document.querySelector('.cm-content')?.textContent ?? '').includes(`${target} Absatz`)
    if (noteKind === 'ink') {
      const canvas = [...document.querySelectorAll('.lw-drawing-board canvas')].find((candidate) => candidate.width > 100)
      if (!canvas || !(document.querySelector('.cm-content')?.textContent ?? '').includes(`${target} Absatz`)) return false
      // One thin row through the strokes (cheap): the canvas shows ink once any pixel in it is drawn.
      const sample = canvas.getContext('2d')?.getImageData(0, Math.floor(canvas.height * 0.3), canvas.width, 4).data
      if (!sample) return true
      for (let i = 3; i < sample.length; i += 4) if (sample[i] !== 0) return true
      return false
    }
    const painted = [...document.querySelectorAll('.pdf-note-view canvas, .pdf-page canvas, [class*="pdf"] canvas')].find((canvas) => canvas.width > 100 && canvas.getBoundingClientRect().height > 50)
    return Boolean(painted)
  }
  let start = 0
  tab.addEventListener('pointerdown', () => { start = performance.now(); window.__down = start }, { once: true, capture: true })
  const poll = () => {
    if (start && ready()) { resolve(Math.round(performance.now() - start)); return }
    if (start && performance.now() - start > 8000) { resolve(-1); return }
    requestAnimationFrame(poll)
  }
  requestAnimationFrame(poll)
}), { stem, kind })
const bench = !!process.env.SWITCH_BENCH

try {
  // ---------- 1. Tab switch speed ----------
  if (process.env.SWITCH_PART !== 'sections') {
  const p1 = await makeProfile('speed', (profile) => {
    fs.writeFileSync(path.join(profile.vault, 'Lang.md'), `# Lang\n\n${Array.from({ length: 400 }, (_, i) => `${paragraph('Lang', i + 1)} Mit **fett**, *kursiv*, \`Code\` und [Link](https://example.org).`).join('\n\n')}\n`)
    fs.writeFileSync(path.join(profile.vault, 'Tinte.famd'), serializeFamd(`# Tinte\n\n${Array.from({ length: 12 }, (_, i) => paragraph('Tinte', i + 1)).join('\n\n')}\n\n<!-- fanotes-ink:tinte-fixture -->\n`, inkNote(Number(process.env.SWITCH_STROKES || 3000))))
    fs.writeFileSync(path.join(profile.vault, 'Buch.pdf'), makePdf(40))
  })
  const app1 = await launch(p1)
  const page1 = app1.page
  
  for (const stem of ['Lang', 'Tinte', 'Buch']) await openFromTree(page1, stem)
  const kinds = { Lang: 'text', Tinte: 'ink', Buch: 'pdf' }
  const samples = { Lang: [], Tinte: [], Buch: [] }
  const calibrations = []
  const SWITCH_WARMUP_ROUNDS = Number(process.env.SWITCH_WARMUP_ROUNDS || 2)
  const SWITCH_ROUNDS = SWITCH_WARMUP_ROUNDS + Number(process.env.SWITCH_SAMPLES || 5)
  for (let round = 0; round < SWITCH_ROUNDS; round += 1) {
    for (const stem of ['Lang', 'Tinte', 'Buch']) {
      if (round >= SWITCH_WARMUP_ROUNDS) calibrations.push(await page1.evaluate(CALIBRATION))
      const pending = timeSwitch(page1, stem, kinds[stem])
      await sleep(30)
      await page1.locator('.note-tab-main', { hasText: stem }).first().click()
      const ms = await pending
      // Long enough for the note to settle and be photographed (the tab snapshot). For the ink note the real signal is the
      // snapshot itself (`data-tab-snapshots` counts the stored pictures; only the ink note has one): a fixed 3.2 s was not
      // enough on a slow runner, so the next switch had no picture (614 ms instead of 30 ms, and the snapshot assertions below failed).
      await sleep(kinds[stem] === 'ink' ? 1500 : 3200)
      if (kinds[stem] === 'ink') await until(async () => Number(await page1.evaluate(() => document.documentElement.dataset.tabSnapshots || 0)) >= 1, 20_000)
      if (round >= SWITCH_WARMUP_ROUNDS) samples[stem].push(ms)
    }
  }
  const factor = speedFactor(calibrations)
  console.log(`runner speed: calibration median ${Math.round(median(calibrations))} ms (reference ${REFERENCE_MS}), budget factor ${factor.toFixed(2)}`)
  for (const stem of Object.keys(samples)) {
    const list = samples[stem]
    const worst = Math.max(...list)
    const budget = Math.round((kinds[stem] === 'ink' ? SWITCH_INK_BUDGET_MS : SWITCH_BUDGET_MS) * factor)
    if (bench) console.log(`BENCH ${stem}: ${list.join(' ')} ms`)
    ok(`tab switch to ${stem} (${kinds[stem]}) within ${budget} ms (median)`, list.every((value) => value >= 0) && median(list) <= budget && worst <= budget * 3, `${list.join(' ')} ms`)
  }
  // ---- The snapshot is the note: no visible change when the live board takes over; input never goes to the picture.
  const overlayCount = () => page1.evaluate(() => document.querySelectorAll('.tab-snapshot').length)
  const waitOverlay = async (present, timeout = 8000) => until(async () => ((await overlayCount()) > 0) === present, timeout)
  const viewClip = () => page1.evaluate(() => { const r = document.querySelector('.paper-view').getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } })
  const differing = (a, b) => page1.evaluate(async ([first, second]) => {
    const load = async (data) => createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))], { type: 'image/png' }))
    const [x, y] = await Promise.all([load(first), load(second)])
    const draw = (bitmap) => { const canvas = new OffscreenCanvas(bitmap.width, bitmap.height); const context = canvas.getContext('2d'); context.drawImage(bitmap, 0, 0); return context.getImageData(0, 0, bitmap.width, bitmap.height).data }
    const one = draw(x); const two = draw(y)
    if (one.length !== two.length) return 1
    let count = 0
    for (let i = 0; i < one.length; i += 4) if (Math.abs(one[i] - two[i]) + Math.abs(one[i + 1] - two[i + 1]) + Math.abs(one[i + 2] - two[i + 2]) > 90) count += 1
    return count / (one.length / 4)
  }, [a.toString('base64'), b.toString('base64')])
  const hold = (on) => page1.evaluate((value) => { if (value) document.documentElement.setAttribute('data-tab-snapshot-hold', ''); else document.documentElement.removeAttribute('data-tab-snapshot-hold') }, on)
  const goTo = async (stem, dwell) => { await page1.locator('.note-tab-main', { hasText: stem }).first().click(); await sleep(dwell) }
  // 1. Held picture versus the live note.
  await goTo('Lang', 3500)
  ok('snapshot: the ink note was photographed', await until(async () => Number(await page1.evaluate(() => document.documentElement.dataset.tabSnapshots || 0)) >= 1, 20_000))
  await hold(true)
  await goTo('Tinte', 0)
  const pictureShown = (await overlayCount()) === 1
  ok('snapshot: the note comes back as a picture', pictureShown)
  const clip = await viewClip()
  await sleep(2500)
  const withPicture = await page1.screenshot({ clip })
  await hold(false)
  ok('snapshot: the picture goes once the live note has painted', await waitOverlay(false))
  await sleep(500)
  const live = await page1.screenshot({ clip })
  const changed = await differing(withPicture, live)
  ok('snapshot: the live note looks like the picture (no visible change on swap)', pictureShown && changed < 0.01, `${(changed * 100).toFixed(2)}% of the pixels differ`)
  await shot(page1, '1b-live-after-snapshot')
  // 2. Input never reaches the picture: the first press removes it and lands on the live note.
  // Where a user clicks to type: on a line of the note's text. The ink note's sheet is tall and its text sits at the top; the camera
  // is wherever it was left, so the old fixed point (200, 200 in the view) landed on bare ink on CI: a plain click there puts no
  // caret into the text, focus stayed on the page body and the typing below went nowhere (jobs 147615110148, 147690655302).
  // So: bring the text into view with the wheel, as a user would, and aim at a line of text.
  const viewCentre = await page1.evaluate(() => { const r = document.querySelector('.paper-view').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })
  await page1.mouse.move(viewCentre.x, viewCentre.y)
  await page1.mouse.wheel(0, -8000)
  await sleep(300)
  await page1.mouse.wheel(0, 560)
  await sleep(500)
  const textLine = await page1.evaluate(() => {
    const view = document.querySelector('.paper-view').getBoundingClientRect()
    const line = [...document.querySelectorAll('.cm-line')].find((node) => { const b = node.getBoundingClientRect(); return (node.textContent ?? '').length > 40 && b.y > view.y + 60 && b.bottom < view.bottom - 60 })
    const b = line?.getBoundingClientRect()
    return b ? { x: b.x + 80, y: b.y + b.height / 2 } : null
  })
  ok('snapshot: a line of the ink note\'s text is on screen to click', Boolean(textLine))
  // The scroll dropped the note's picture; it is photographed again after the note was quiet.
  await sleep(2500)
  await until(async () => Number(await page1.evaluate(() => document.documentElement.dataset.tabSnapshots || 0)) >= 1, 20_000)
  await goTo('Lang', 3500)
  await hold(true)
  await goTo('Tinte', 0)
  const shownAgain = (await overlayCount()) === 1
  // The picture is held, so the live note mounts and paints underneath. Press only once it is ready: a click that lands while the
  // editor is still being mounted gives a caret that the mount then drops, and the typing below goes nowhere (seen on loaded runners).
  await until(async () => page1.evaluate(() => Boolean(document.querySelector('.cm-content')) && Boolean(document.querySelector('.lw-drawing-board.is-inline[data-ink-painted-at]'))), 20_000)
  await sleep(1200)
  const hit = await page1.evaluate(({ x, y }) => { const e = document.elementFromPoint(x, y); const chain = []; for (let n = e; n && chain.length < 5; n = n.parentElement) chain.push(`${n.tagName}.${String(n.className).slice(0, 30)}`); const c = document.querySelector('.cm-content')?.getBoundingClientRect(); return `${chain.join(' < ')}; .cm-content ${c ? [c.x, c.y, c.width, c.height].map(Math.round).join(',') : 'none'}` }, textLine ?? { x: clip.x + 200, y: clip.y + 200 })
  await page1.mouse.click((textLine ?? { x: clip.x + 200 }).x, (textLine ?? { y: clip.y + 200 }).y)
  await hold(false)
  ok('snapshot: a press removes the picture at once', shownAgain && (await overlayCount()) === 0)
  await sleep(1500)
  // 3. A stale picture is never shown: after typing, the next return paints live.
  const focusState = () => page1.evaluate(() => { const a = document.activeElement; return `${a?.tagName}.${String(a?.className).slice(0, 40)} editor=${Boolean(a?.closest?.('.cm-content'))} overlays=${document.querySelectorAll('.tab-snapshot').length}` })
  // The press above puts the caret into the note (waited for, not assumed): typing must then land in the note.
  await until(async () => page1.evaluate(() => Boolean(document.activeElement?.closest?.('.cm-content'))), 5000)
  const focusBefore = await focusState()
  await page1.keyboard.type('QQ')
  await sleep(300)
  const typed = (await page1.locator('.cm-content').innerText()).includes('QQ')
  await goTo('Lang', 500)
  await hold(true)
  await goTo('Tinte', 0)
  const staleShown = (await overlayCount()) > 0
  await hold(false)
  await sleep(1500)
  ok('snapshot: after an edit the note returns live, not as a picture', typed && !staleShown, `typed=${typed} staleShown=${staleShown} focus before typing: ${focusBefore}; press hit: ${hit}`)
  const finalText = await page1.locator('.cm-content').innerText()
  ok('snapshot: the edit is in the note', finalText.includes('QQ'), `typed=${typed}, text starts: ${JSON.stringify(finalText.slice(0, 60))}, has QQ now=${finalText.includes('QQ')}`)
  ok('snapshot: memory stays bounded', Number(await page1.evaluate(() => document.documentElement.dataset.tabSnapshots)) <= 5)
  await shot(page1, '1-after-switches')
  await app1.quit()
  }

  // ---------- 2. Collapsible sections in every input mode ----------
  if (process.env.SWITCH_PART !== 'speed') {
  const p2 = await makeProfile('sections', (profile) => {
    fs.writeFileSync(path.join(profile.vault, 'Klappe.md'), detailsText('Klappe'))
    const sections = [section('s1', 0.08, 0.12), section('s2', 0.4, 0.44), section('s3', 0.7, 0.74, { parentId: 's2', width: 0.6, left: 0.2 })]
    fs.writeFileSync(path.join(profile.vault, 'Bereiche.famd'), serializeFamd(`${detailsText('Bereiche')}\n\n<!-- fanotes-ink:bereiche-fixture -->\n`, inkNote(60, sections)))
  })
  const app2 = await launch(p2)
  const page2 = app2.page
  const caretOf = (page) => page.evaluate(() => {
    const selection = window.getSelection()
    const active = document.activeElement
    return JSON.stringify({ text: selection?.anchorNode?.textContent?.slice(0, 40) ?? '', a: selection?.anchorOffset ?? -1, f: selection?.focusOffset ?? -1, collapsed: selection?.isCollapsed ?? null, editor: Boolean(active?.closest?.('.cm-content')) })
  })
  const placeCaret = async (page, text) => {
    const line = page.locator('.cm-line', { hasText: text }).first()
    await line.scrollIntoViewIfNeeded()
    const box = await line.boundingBox()
    await page.mouse.click(box.x + 60, box.y + box.height / 2)
    await sleep(300)
  }
  // A real mouse click at the element's centre: whatever sits on top there receives it, as for a user (no actionability shortcuts).
  const clickAt = async (locator, fromRight = 0) => {
    await locator.scrollIntoViewIfNeeded()
    const box = await locator.boundingBox()
    await locator.page().mouse.click(fromRight ? box.x + box.width - fromRight : box.x + box.width / 2, box.y + box.height / 2)
  }
  const ARROW = 18 // the chevron of a <details> summary sits this far from the right edge
  const detailsOpen = (page, index) => page.evaluate((i) => document.querySelectorAll('.cm-live-details')[i]?.open ?? null, index)
  const modes = [['keyboard', false], ['pen', true]]

  // 2a. <details> blocks, in a typed note and in a note with ink (the ink board lies over the text).
  for (const stem of ['Klappe', 'Bereiche']) {
    await openFromTree(page2, stem)
    await page2.evaluate(() => { document.querySelector('.paper-view').scrollTop = 0 })
    await page2.locator('.cm-live-details > summary').first().waitFor({ timeout: 15_000 })
    await sleep(400)
    for (const [name, pen] of modes) {
      const label = `details in ${stem} (${name} mode)`
      await setMode(page2, pen)
      await placeCaret(page2, `${stem} Absatz 3`)
      const caret = await caretOf(page2)
      const summary = page2.locator('.cm-live-details > summary').first()
      const before = await detailsOpen(page2, 0)
      await clickAt(summary, ARROW)
      await sleep(300)
      ok(`${label}: clicking the arrow toggles it`, (await detailsOpen(page2, 0)) === !before, `${before} -> ${await detailsOpen(page2, 0)}`)
      ok(`${label}: the click leaves the caret alone`, (await caretOf(page2)) === caret, `${caret} vs ${await caretOf(page2)}`)
      await shot(page2, `2-details-${stem}-${name}-after-click`)
      await summary.focus()
      const beforeEnter = await detailsOpen(page2, 0)
      await page2.keyboard.press('Enter')
      await sleep(250)
      ok(`${label}: Enter on the focused summary toggles it`, (await detailsOpen(page2, 0)) === !beforeEnter)
      await page2.keyboard.press('Space')
      await sleep(250)
      ok(`${label}: Space on the focused summary toggles it`, (await detailsOpen(page2, 0)) === beforeEnter)
      const second = page2.locator('.cm-live-details > summary').nth(1)
      const secondBefore = await detailsOpen(page2, 1)
      await clickAt(second, ARROW)
      await sleep(250)
      ok(`${label}: the second block toggles too`, (await detailsOpen(page2, 1)) === !secondBefore)
      // Back to the start state for the next mode.
      if ((await detailsOpen(page2, 0)) !== false) { await clickAt(summary, ARROW); await sleep(200) }
      if ((await detailsOpen(page2, 1)) !== true) { await clickAt(second, ARROW); await sleep(200) }
    }
  }
  // Touch on a <details> arrow, in both modes (real touch events at the chevron).
  {
    const touch = await page2.context().newCDPSession(page2)
    for (const [name, pen] of modes) {
      await setMode(page2, pen)
      const summary = page2.locator('.cm-live-details > summary').first()
      await summary.scrollIntoViewIfNeeded()
      const box = await summary.boundingBox()
      const point = { x: box.x + box.width - ARROW, y: box.y + box.height / 2, id: 1 }
      const before = await detailsOpen(page2, 0)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
      await sleep(60)
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await sleep(500)
      ok(`details in Bereiche (touch, ${name} mode): a tap on the arrow toggles it`, (await detailsOpen(page2, 0)) === !before, `${before} -> ${await detailsOpen(page2, 0)}`)
      if ((await detailsOpen(page2, 0)) !== before) { await clickAt(summary, ARROW); await sleep(300) }
    }
  }
  // 2b. Ink section bands.
  await openFromTree(page2, 'Bereiche')
  const toggles = page2.locator('.lw-ink-section-toggle')
  const expandedOf = (index) => toggles.nth(index).getAttribute('aria-expanded')
  for (const [name, pen] of modes) {
    await setMode(page2, pen)
    ok(`ink sections (${name} mode): the bands are there`, (await toggles.count()) === 3, String(await toggles.count()))
    if (!pen) await placeCaret(page2, 'Bereiche Absatz 3')
    const caret = await caretOf(page2)
    for (const index of [0, 1, 2]) {
      const before = await expandedOf(index)
      await clickAt(toggles.nth(index))
      await sleep(500)
      const after = await expandedOf(index)
      ok(`ink sections (${name} mode): section ${index + 1} toggles by click`, after !== before, `${before} -> ${after}`)
      await shot(page2, `3-ink-${name}-section-${index + 1}`)
      await clickAt(toggles.nth(index))
      await sleep(400)
    }
    if (!pen) ok(`ink sections (${name} mode): the clicks leave the caret alone`, (await caretOf(page2)) === caret, `${caret} vs ${await caretOf(page2)}`)
    await toggles.nth(0).focus()
    const kb = await expandedOf(0)
    await page2.keyboard.press('Enter')
    await sleep(400)
    const afterEnter = await expandedOf(0)
    ok(`ink sections (${name} mode): Enter on the focused arrow toggles`, afterEnter !== kb)
    await page2.keyboard.press('Space')
    await sleep(400)
    ok(`ink sections (${name} mode): Space on the focused arrow toggles`, (await expandedOf(0)) !== afterEnter)
  }
  // Touch: a tap on the arrow (real touch events) in keyboard mode and in pen mode.
  const cdp = await page2.context().newCDPSession(page2)
  const tap = async (locator) => {
    const box = await locator.boundingBox()
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2, id: 1 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
    await sleep(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(500)
  }
  for (const [name, pen] of modes) {
    await setMode(page2, pen)
    await toggles.nth(1).scrollIntoViewIfNeeded()
    const before = await expandedOf(1)
    await tap(toggles.nth(1))
    ok(`ink sections (touch, ${name} mode): a tap on the arrow toggles`, (await expandedOf(1)) !== before, `${before} -> ${await expandedOf(1)}`)
    await tap(toggles.nth(1))
  }

  // 2c. A press held near the edge of the page. A drag of selected text scrolls along there; a press on a section
  // button or with the pen does not: it moved the caret away, or selected text that the next letter then replaced.
  const editor = () => page2.evaluate(() => {
    const node = document.querySelector('.cm-content')
    const view = node?.cmTile?.view ?? node?.cmTile?.root?.view ?? node?.cmView?.view ?? node?.cmView?.rootView?.view
    if (!view) return null
    const { anchor, head } = view.state.selection.main
    return { anchor, head, text: view.state.doc.toString(), top: Math.round(document.querySelector('.paper-view').scrollTop) }
  })
  const places = ({ anchor, head, top }) => JSON.stringify({ anchor, head, top })
  // Puts the element's top this far below the upper edge of the page and waits until it stands still.
  const nearEdge = async (locator, gap) => {
    await locator.evaluate((node, distance) => {
      const paper = document.querySelector('.paper-view')
      paper.scrollTop += node.getBoundingClientRect().top - paper.getBoundingClientRect().top - distance
    }, gap)
    let box = await locator.boundingBox()
    for (let calm = 0, turn = 0; calm < 4 && turn < 60; turn += 1) {
      await sleep(50)
      const next = await locator.boundingBox()
      calm = Math.abs(next.y - box.y) < 0.5 ? calm + 1 : 0
      box = next
    }
    return box
  }
  const line = (n) => page2.locator('.cm-line', { hasText: `Bereiche Absatz ${n}:` }).first()
  const HOLD_MS = 250
  await setMode(page2, false)
  await page2.evaluate(() => { document.querySelector('.paper-view').scrollTop = 0 })
  await sleep(300)
  for (const index of [0, 1, 2]) if ((await expandedOf(index)) !== 'true') { await clickAt(toggles.nth(index)); await sleep(500) }
  for (const edge of ['upper', 'lower']) {
    const label = `press near the ${edge} edge`
    const textBox = await nearEdge(line(3), 300)
    await page2.mouse.click(textBox.x + 60, textBox.y + 12)
    await sleep(300)
    const high = await page2.evaluate(() => document.querySelector('.paper-view').clientHeight)
    const heldBox = await nearEdge(toggles.nth(0), edge === 'upper' ? 30 : high - 60)
    const [x, y] = [heldBox.x + heldBox.width / 2, heldBox.y + heldBox.height / 2]
    const start = await editor()
    ok(`${label}: the caret is in paragraph 3`, Boolean(start) && start.anchor === start.head && start.text.slice(start.text.lastIndexOf('\n', start.head - 1) + 1).startsWith('Bereiche Absatz 3:'), start && places(start))
    await page2.mouse.move(x, y)
    ok(`${label}: the pointer is on the section button`, await page2.evaluate(([px, py]) => Boolean(document.elementFromPoint(px, py)?.closest('.lw-ink-section-toggle')), [x, y]))
    await page2.mouse.down()
    await sleep(HOLD_MS)
    const held = await editor()
    ok(`${label}: holding a section button moves neither page nor caret`, places(held) === places(start), `${places(start)} -> ${places(held)}`)
    await shot(page2, `4-${edge}-edge-button-held`)
    await page2.mouse.up()
    await sleep(500)
    ok(`${label}: the section folds`, (await expandedOf(0)) === 'false')
    if ((await expandedOf(0)) === 'false') { await clickAt(toggles.nth(0)); await sleep(500) }
    await page2.keyboard.type('Q')
    await sleep(200)
    const typed = await editor()
    ok(`${label}: a letter typed after it replaces no text`, typed.text === `${start.text.slice(0, start.head)}Q${start.text.slice(start.head)}`, `${start.text.length} -> ${typed.text.length} characters`)
    await page2.keyboard.press('Control+z')
    await sleep(200)
    ok(`${label}: Ctrl+Z brings the text back`, (await editor()).text === start.text, `${(await editor()).text.length} characters`)
  }
  // The drag of selected text itself still scrolls along.
  const dragBox = await nearEdge(line(6), 200)
  const beforeDrag = await editor()
  const paperTop = await page2.evaluate(() => document.querySelector('.paper-view').getBoundingClientRect().top)
  await page2.mouse.move(dragBox.x + 60, dragBox.y + 12)
  await page2.mouse.down()
  await page2.mouse.move(dragBox.x + 60, paperTop + 60, { steps: 5 })
  await page2.mouse.move(dragBox.x + 60, paperTop + 12, { steps: 3 })
  await sleep(500)
  const dragged = await editor()
  await page2.mouse.up()
  ok('drag of text to the edge: the page scrolls along and the text is selected', dragged.top < beforeDrag.top && dragged.head < dragged.anchor, `${places(beforeDrag)} -> ${places(dragged)}`)
  // With the pen: a stroke that starts near the edge.
  await clickAt(line(6), 0)
  await setMode(page2, true)
  await nearEdge(toggles.nth(1), 300)
  const beforePen = await editor()
  await page2.mouse.move(700, paperTop + 30)
  await page2.mouse.down()
  await page2.mouse.move(720, paperTop + 34, { steps: 3 })
  await sleep(HOLD_MS)
  const penHeld = await editor()
  await page2.mouse.up()
  ok('press near the edge with the pen: neither page nor caret moves', places(penHeld) === places(beforePen), `${places(beforePen)} -> ${places(penHeld)}`)
  await app2.quit()
  }
} catch (error) {
  console.error(error)
  ok('check ran without an error', false, error?.message)
}
process.exitCode = results.every(Boolean) ? 0 : 1
console.log(`switch sections: ${results.filter(Boolean).length}/${results.length} passed`)
stopAll()
process.exit(process.exitCode)
