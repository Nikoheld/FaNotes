// The zoom of a PDF is kept however soon the PDF is left (FN-54): by key, wheel, menu and button; to another note, by closing
// the tab, and after a restart. A page that was not zoomed still opens fitted to the width.
// Real Electron under Xvfb, temp profile. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile, quit, sleep, stop, waitPdfRendered } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const profile = createProfile('pdf-zoom-', {})
const NAMES = ['Taste', 'Rad', 'Menue', 'Knopf', 'Schliessen', 'Unberuehrt']
for (const name of NAMES) fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), makePdf(['[0 0 595 842]', '[0 0 595 842]', '[0 0 595 842]'], name))
fs.writeFileSync(path.join(profile.vault, 'Text.md'), '# Text\n')
let app = launch(profile)
let browser = null
try {
  let connected = await connect(app)
  browser = connected.browser
  let { page } = connected
  await dismissNotices(page)
  const open = async (name) => { await openFile(page, name); await waitPdfRendered(page); await sleep(1800) }
  const zoom = () => page.evaluate(() => Number.parseFloat(document.querySelector('.paper-sheet-plane')?.style.zoom || '1'))
  /**
   * The last step of a zoom and leaving the note, in one go: nothing the app does a moment later can save the zoom first.
   * `act`: clicks on what the selector finds, or turns of the wheel with Ctrl. `close` closes the tab instead of switching.
   */
  const actAndLeave = (act, close = false) => page.evaluate(({ act: { click, times = 1, wheel = 0 }, close: closing }) => {
    for (let i = 0; click && i < times; i += 1) [...document.querySelectorAll(click)].find((entry) => !click.includes('menu') || entry.textContent.includes('200')).click()
    const sheet = document.querySelector('.paper-sheet-plane')
    const box = document.querySelector('.paper-view').getBoundingClientRect()
    for (let i = 0; i < wheel; i += 1) sheet.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.top + 300 }))
    const tab = closing ? document.querySelector('.note-tab.active .tab-close') : [...document.querySelectorAll('.note-tab-main')].find((entry) => entry.textContent.includes('Text'))
    tab.click()
  }, { act, close })
  const menu = async (close) => { await page.locator('.pdf-zoom-button').first().click(); await page.locator('.pdf-zoom-menu button').first().waitFor(); await actAndLeave({ click: '.pdf-zoom-menu button' }, close) }
  const steps = {
    Taste: async () => { for (let i = 0; i < 3; i += 1) await page.keyboard.press('Control+='); await actAndLeave({}) },
    Rad: () => actAndLeave({ wheel: 5 }),
    Menue: () => menu(false),
    Knopf: () => actAndLeave({ click: 'button[aria-label="Vergrößern"]', times: 2 }),
    Schliessen: () => menu(true),
  }
  const left = {}
  await openFile(page, 'Text')
  await open('Unberuehrt')
  left.Unberuehrt = await zoom()
  for (const name of NAMES.slice(0, 5)) {
    await open(name)
    const before = await zoom()
    await steps[name]()
    await sleep(700)
    await open(name)
    const after = await zoom()
    left[name] = after
    ok(`${name}: the zoom is kept`, after > before + 0.1, `${before} -> ${after}`)
  }
  await quit(app, page)
  await stop(app, browser)
  app = launch(profile)
  connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await dismissNotices(page)
  for (const name of ['Menue', 'Unberuehrt']) {
    await open(name)
    const now = await zoom()
    ok(`${name}: the same after a restart`, Math.abs(now - left[name]) < 0.02, `${left[name]} -> ${now}`)
  }
  await quit(app, page)
} catch (error) {
  ok('the check ran to its end', false, error?.stack ?? error)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `pdf-zoom-kept-electron: ${failed()} failed` : 'pdf-zoom-kept-electron: ok')
process.exit(failed() ? 1 : 0)
