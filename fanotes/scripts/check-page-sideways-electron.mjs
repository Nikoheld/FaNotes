// The start of the lines is on the screen (FN-48).
//   1. A sheet wider than the window opens at its left edge, not in its middle.
//   2. Moved sideways in a narrow window (to the end of a line) and made wide again, the page is back where it was.
//   3. A sideways place the user chose stays when the window becomes narrow and wide again.
//   4. A note last seen in a wide window opens at its left edge in a narrow one.
//   5. Ctrl+0 brings a wide sheet back to its start, and it opens there again.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, openFile, quit, sleep, stop } from './lib/desktop-flow.mjs'

const { serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed } = createReporter()
const profile = createProfile('page-sideways-', { experimentalFanoteFormat: false })
const AT = '2026-11-01T08:00:00.000Z'
const text = `# Notiz\n\n${Array.from({ length: 30 }, (_, i) => `Zeile ${i} mit etwas längerem Text, der bis fast an den rechten Rand der Seite reicht und dann umbricht, wenn es eng wird.`).join('\n\n')}\n`
const ink = (width) => ({
  schemaVersion: 1, title: 'Notiz', paperStyle: 'lines', sourceWidth: width, sourceHeight: 2400, createdAt: AT, updatedAt: AT,
  strokes: [{ id: 'a', color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 40 }, (_, k) => ({ x: 0.3 + k * 0.01, y: 0.2, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }],
})
for (const [name, width] of [['Schmal', 900], ['Breit', 1700], ['Breiter', 1800], ['Neu', 900]]) fs.writeFileSync(path.join(profile.vault, `${name}.famd`), serializeFamd(text, { ...emptyFamdPayload(), updatedAt: AT, ink: ink(width), paperStyle: 'lines' }))

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const size = async (width) => { await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false }); await sleep(900) }
  const at = () => page.evaluate(() => {
    const view = document.querySelector('.paper-view')
    const left = view.getBoundingClientRect().left
    const sheet = view.querySelector('.unified-paper').getBoundingClientRect()
    return { pane: view.clientWidth, sheet: Math.round(sheet.width), left: Math.round(sheet.left - left), text: Math.round(view.querySelector('.cm-line').getBoundingClientRect().left - left) }
  })
  const show = (value) => JSON.stringify(value)
  const open = async (name) => { await openFile(page, name); await sleep(2600) }
  /** Moves the narrow window sideways, as following a line to its end does. */
  const toLineEnd = async () => {
    const box = await page.locator('.paper-view').boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + 300)
    await page.mouse.wheel(220, 0)
    await sleep(700)
  }

  await size(1400)
  await open('Breit')
  const opened = await at()
  ok('a sheet wider than the window opens at its left edge', opened.sheet > opened.pane + 100 && Math.abs(opened.left) <= 2 && opened.text > 0, show(opened))

  for (const name of ['Schmal', 'Breit']) {
    await open(name)
    const before = await at()
    await size(700)
    await toLineEnd()
    const narrow = await at()
    ok(`${name}: the narrow window is moved to the end of a line`, narrow.left < before.left - 5, `${show(before)} -> ${show(narrow)}`)
    await size(1000)
    await size(1400)
    const after = await at()
    ok(`${name}: wide again, the page is back where it was`, Math.abs(after.left - before.left) <= 2 && after.text > 0, `${show(before)} -> ${show(after)}`)
  }

  await open('Neu')
  const seen = await page.locator('.paper-view').boundingBox()
  await page.mouse.move(seen.x + seen.width / 2, seen.y + 300)
  await page.mouse.wheel(0, 200)
  await sleep(700)
  await open('Breit')
  await size(700)
  await open('Neu')
  const small = await at()
  ok('a note last seen in a wide window opens at its left edge in a narrow one', small.sheet > small.pane + 100 && Math.abs(small.left) <= 2, show(small))
  await size(1400)

  await open('Breiter')
  const box = await page.locator('.paper-view').boundingBox()
  await page.mouse.move(box.x + box.width / 2, box.y + 300)
  await page.mouse.wheel(260, 0)
  await sleep(700)
  const chosen = await at()
  await size(1000)
  await size(1400)
  const kept = await at()
  ok('a sideways place the user chose stays', chosen.left < -100 && Math.abs(kept.left - chosen.left) <= 2, `${show(chosen)} -> ${show(kept)}`)
  await page.keyboard.press('Control+0')
  await sleep(600)
  const reset = await at()
  ok('Ctrl+0 shows the start of a wide sheet', Math.abs(reset.left) <= 2 && reset.text > 0, show(reset))
  await open('Schmal')
  await open('Breiter')
  const again = await at()
  ok('and it opens there again', Math.abs(again.left) <= 2 && again.text > 0, show(again))
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `page-sideways-electron: ${failed()} failed` : 'page-sideways-electron: ok')
process.exit(failed() ? 1 : 0)
