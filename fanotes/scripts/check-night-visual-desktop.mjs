// Real Electron check (Xvfb) for four layout bugs of the night visual round:
//   V1  with the "Was ist neu" card open, global shortcuts (Ctrl+P, Ctrl+Shift+F, Ctrl+,) must not open surfaces hidden behind it;
//       they work again once the card is closed.
//   V2  a long share peer name wraps inside the share dialog list; "Widerrufen" stays inside the dialog.
//   V3  the PDF find bar row wraps in a narrow note area (400x300 = 800x600 at 200 % UI zoom) instead of overflowing.
//   V4  the settings navigation rail uses 44px rows in a window narrower than 761px (the compact 32px rule used to win).
// FANOTES_NIGHT_VISUAL_SHOTS=<dir> saves screenshots. Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_SKIP_BROWSER=1 skips.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`night-visual-desktop: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices, makePdf, openFile, waitPdfRendered } = flow

const shots = process.env.FANOTES_NIGHT_VISUAL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const fail = (message) => { failures.push(message); console.log(`  FAIL ${message}`) }

const profile = createProfile('night-visual-')
fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf())
fs.writeFileSync(path.join(profile.vault, 'Text.md'), '# Text\n\nHallo\n')
const app = launch(profile)
let browser
try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const size = async (width, height, scale = 1) => { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false }); await sleep(400) }
  const shot = (name) => shots ? page.screenshot({ path: path.join(shots, `${name}.png`) }).catch(() => {}) : Promise.resolve()
  const surfaces = () => page.evaluate(() => ({ palette: Boolean(document.querySelector('.command-palette')), settings: Boolean(document.querySelector('.settings-modal')), card: Boolean(document.querySelector('.wn-backdrop')) }))
  const closeCard = async () => { for (let i = 0; i < 4 && (await page.locator('.wn-backdrop').count()); i += 1) { await page.keyboard.press('Escape'); await sleep(300) } }

  // V1
  await size(800, 600)
  await closeCard()
  await page.keyboard.press('Control+p')
  await page.waitForSelector('.command-palette', { timeout: 10_000 })
  await page.keyboard.type('Was ist neu')
  await sleep(300)
  await page.keyboard.press('Enter')
  await page.waitForSelector('.wn-backdrop', { timeout: 10_000 })
  await sleep(600)
  for (const [keys, key] of [['Control+p', 'palette'], ['Control+,', 'settings']]) {
    await page.keyboard.press(keys)
    await sleep(500)
    const state = await surfaces()
    if (state[key] || !state.card) fail(`V1: ${keys} with the card open changed the surfaces ${JSON.stringify(state)}`)
  }
  await shot('v1-card-ctrl-p')
  await closeCard()
  await page.keyboard.press('Control+p')
  await sleep(500)
  if (!(await surfaces()).palette) fail('V1: Ctrl+P does not open the palette after the card is closed')
  await page.keyboard.press('Escape')
  await sleep(300)

  // V3 (the PDF is opened at 800x600, where the sidebar is shown)
  await openFile(page, 'Blatt')
  await waitPdfRendered(page)
  for (const [width, height, scale, name] of [[800, 600, 1, '800x600'], [400, 300, 2, 'z200']]) {
    await size(width, height, scale)
    await page.locator('[data-pdf-page="1"]').first().click({ position: { x: 20, y: 20 }, timeout: 3000 }).catch(() => {})
    await page.keyboard.press('Control+f')
    await sleep(600)
    const m = await page.evaluate(() => {
      const bar = document.querySelector('.fanotes-find')
      if (!bar) return null
      const row = bar.querySelector('.fanotes-find__row')
      const host = document.querySelector('.fanotes-find-host').getBoundingClientRect()
      const past = [...row.children].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && (r.right > host.right + 1 || r.left < host.left - 1) }).length
      return { overflow: row.scrollWidth - row.clientWidth, past, hostW: Math.round(host.width) }
    })
    if (!m) fail(`V3 ${name}: Ctrl+F did not open the PDF find bar`)
    else if (m.overflow > 0 || m.past > 0) fail(`V3 ${name}: find bar row overflows (${JSON.stringify(m)})`)
    await shot(`v3-${name}`)
    await page.keyboard.press('Escape')
    await sleep(300)
  }

  // V2 (real app CSS, the markup of ShareWithUserDialog's list)
  await size(800, 600)
  const v2 = await page.evaluate(() => {
    const host = document.createElement('div')
    host.className = 'modal-backdrop'
    host.id = 'nv-share'
    host.innerHTML = `<div class="confirm-dialog share-user-dialog" style="padding:20px"><ul class="share-user-list"><li><span>${'W'.repeat(32)}</span><small>wartet auf Annahme</small><button type="button" class="secondary-button">Widerrufen</button></li></ul></div>`
    document.body.append(host)
    const dialog = host.querySelector('.share-user-dialog').getBoundingClientRect()
    const button = host.querySelector('button').getBoundingClientRect()
    return { dialogRight: Math.round(dialog.right), buttonRight: Math.round(button.right), inside: button.right <= dialog.right + 1 }
  })
  await sleep(200)
  await shot('v2-share')
  await page.evaluate(() => document.getElementById('nv-share')?.remove())
  if (!v2.inside) fail(`V2: "Widerrufen" leaves the share dialog ${JSON.stringify(v2)}`)

  // V4
  for (const [width, height, scale, name, expected] of [[700, 900, 1, '700x900', 44], [1100, 900, 1, '1100x900', 32]]) {
    await size(width, height, scale)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-modal', { timeout: 8000 })
    await sleep(400)
    const heights = await page.evaluate(() => [...new Set([...document.querySelectorAll('.settings-nav nav .settings-nav-group button')].map((b) => Math.round(b.getBoundingClientRect().height)))])
    if (heights.length !== 1 || heights[0] !== expected) fail(`V4 ${name}: settings nav rows are ${JSON.stringify(heights)}px, expected ${expected}`)
    await shot(`v4-${name}`)
    await page.keyboard.press('Escape')
    await sleep(400)
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error))
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failures.length) { console.log(`night-visual-desktop: ${failures.length} failure(s)`); process.exit(1) }
console.log('night-visual-desktop: ok')
