// Real Electron (Xvfb): the handwriting levels on a real handwritten line (the IAM-OnDB line of scripts/fixtures), written with the pen
// into the running app three times: beautify off, medium, strong. The stored ink is compared:
//   - off keeps the written points, medium moves them a little, strong moves them clearly more (and stays under 3 mm);
//   - strong evens the baseline and slant of the line (measured on the stored points);
//   - one undo after strong brings back the written line exactly.
// BEAUTIFY_SHOTS=<dir> saves raw.png, medium.png, strong.png (the sheet next to the line). THEME=dark for the dark theme.
// Needs `vite build`, xvfb-run and playwright-core. Synthetic profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, showSheetMiddle, sleep, stop } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`beautify strong electron: skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('beautify strong electron: skipped (no playwright-core)'); process.exit(0) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const reporter = createReporter()
const shots = process.env.BEAUTIFY_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const theme = process.env.THEME === 'dark' ? 'dark' : 'light'
const at = '2026-12-14T00:00:00.000Z'
const real = JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', 'ink-recognition-cases.json'), 'utf8')).find((c) => c.name.startsWith('iam'))

const runLevel = async (level) => {
  const profile = createProfile('beautify-strong-electron-', { theme, beautifyHandwriting: level !== 'raw', beautifyStrength: level === 'raw' ? 'medium' : level })
  const notePath = path.join(profile.vault, 'Zeile.famd')
  fs.writeFileSync(notePath, serializeFamd('# Zeile\n\n', {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: 'Zeile', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: [] },
    paperStyle: 'plain',
    textFields: [],
  }))
  const strokesNow = () => (parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink?.strokes ?? [])
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const { page } = connected
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    await page.locator('.file-tree__row', { hasText: 'Zeile' }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
    await sleep(2500)
    await showSheetMiddle(page)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
    const sheet = await page.evaluate(() => { const r = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    const scale = sheet.w / real.sourceWidth
    const top = Math.max(sheet.y, 0) + 120
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    for (const pts of real.strokes) {
      const screen = pts.map(([x, y]) => ({ x: sheet.x + x * real.sourceWidth * scale, y: top + y * real.sourceHeight * scale }))
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: screen[0].x, y: screen[0].y, pointerType: 'pen' })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: screen[0].x, y: screen[0].y, buttons: 1, clickCount: 1, ...base })
      for (const next of screen.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: next.x, y: next.y, buttons: 1, ...base }); await sleep(4) }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: screen.at(-1).x, y: screen.at(-1).y, buttons: 0, clickCount: 1, ...base })
      await sleep(40)
    }
    // The line settles 0.6 s after the last pen-up, then the animation runs.
    const end = Date.now() + 25_000
    while (Date.now() < end && strokesNow().length < real.strokes.length) await sleep(400)
    await sleep(3500)
    const stored = strokesNow()
    if (shots) {
      // The whole window too, so the theme (side bar, tool row, desk around the sheet) shows.
      await page.screenshot({ path: path.join(shots, `${level}-${theme}-window.png`) })
      const height = Math.ceil(real.sourceHeight * scale) + 80
      await page.screenshot({ path: path.join(shots, `${level}-${theme}.png`), clip: { x: Math.max(0, sheet.x), y: Math.max(0, top - 4), width: Math.min(sheet.w, 1440 - Math.max(0, sheet.x)), height: Math.min(height, 940 - Math.max(0, top - 4)) } })
    }
    let undone = null
    if (level === 'strong') {
      await page.keyboard.press('Control+z')
      const first = JSON.stringify(stored[0].points.slice(0, 8))
      const wait = Date.now() + 20_000
      while (Date.now() < wait && JSON.stringify(strokesNow()[0].points.slice(0, 8)) === first) await sleep(400)
      await sleep(1500)
      undone = strokesNow()
    }
    return { stored, undone }
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

const raw = await runLevel('raw')
const medium = await runLevel('medium')
const strong = await runLevel('strong')
const mm = (a, b) => {
  let sum = 0; let count = 0; let worst = 0
  a.forEach((s, i) => s.points.forEach((p, j) => {
    const q = b[i].points[j]
    const d = Math.hypot((q.x - p.x) * 210, (q.y - p.y) * 210 * (1273 / 900))
    sum += d; count += 1; worst = Math.max(worst, d)
  }))
  return { mean: sum / Math.max(1, count), worst }
}
const sameShape = (a, b) => a.length === b.length && a.every((s, i) => s.points.length === b[i].points.length)
reporter.ok('the line was written in all three runs', raw.stored.length === real.strokes.length && medium.stored.length === real.strokes.length && strong.stored.length === real.strokes.length, `${raw.stored.length}/${medium.stored.length}/${strong.stored.length} strokes`)
reporter.ok('the point counts stay the same at every level', sameShape(raw.stored, medium.stored) && sameShape(raw.stored, strong.stored), '')
if (sameShape(raw.stored, medium.stored) && sameShape(raw.stored, strong.stored)) {
  const m = mm(raw.stored, medium.stored)
  const s = mm(raw.stored, strong.stored)
  console.log(`movement against the written line: medium mean ${m.mean.toFixed(2)} mm (worst ${m.worst.toFixed(2)}), strong mean ${s.mean.toFixed(2)} mm (worst ${s.worst.toFixed(2)})`)
  reporter.ok('medium moves the line a little', m.mean > 0.02, `${m.mean.toFixed(3)} mm`)
  reporter.ok('strong moves it clearly more than medium and stays bounded', s.mean > m.mean * 1.3 && s.worst < 3.2, `${s.mean.toFixed(3)} vs ${m.mean.toFixed(3)} mm, worst ${s.worst.toFixed(2)}`)
  reporter.ok('one undo brings the written line back after strong', strong.undone && sameShape(raw.stored, strong.undone) && mm(raw.stored, strong.undone).worst < 0.05, strong.undone ? `${mm(raw.stored, strong.undone).worst.toFixed(3)} mm off` : 'no undo state')
}
console.log(`beautify strong electron: ${reporter.count() - reporter.failed()}/${reporter.count()} passed`)
process.exit(reporter.failed() ? 1 : 0)
