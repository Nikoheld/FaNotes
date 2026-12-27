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
fs.writeFileSync(path.join(profile.vault, 'Weit.pdf'), makePdf(Array.from({ length: 12 }, () => '[0 0 595 842]'), 'Weit'))
fs.writeFileSync(path.join(profile.vault, 'Lang.md'), `# Lang\n\n${Array.from({ length: 260 }, (_, n) => `Absatz ${n + 1}: ein Satz, der lang genug ist, damit er im Blatt mehr als eine Zeile braucht, und noch ein wenig weiter geht.`).join('\n\n')}\n`)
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
  // The last choice wins: a file chosen while Text is still being read would leave it without a tab, and every step goes there.
  await page.locator('.note-tab-main', { hasText: 'Text' }).waitFor()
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
  // Left while the remembered place is still being put back: the place that is remembered stays (a note and a PDF).
  // In the note the paragraph counts: the height of the text above it is an estimate until it was on screen once.
  const paragraph = () => page.evaluate(() => {
    const y = document.querySelector('.unified-note-view').getBoundingClientRect().top + 300
    const lines = [...document.querySelectorAll('.unified-note-view .cm-line')].filter((line) => /^Absatz \d+/u.test(line.textContent))
    const near = (line) => { const box = line.getBoundingClientRect(); return Math.max(0, box.top - y, y - box.bottom) }
    return Number(lines.sort((a, b) => near(a) - near(b))[0]?.textContent.match(/\d+/u)[0] ?? -1)
  })
  const sheetSpot = () => page.evaluate(() => {
    const sheet = document.querySelector('.unified-paper').getBoundingClientRect()
    const view = document.querySelector('.unified-note-view').getBoundingClientRect()
    return Math.round((view.top + 300 - sheet.top) / Number.parseFloat(document.querySelector('.paper-sheet-plane')?.style.zoom || '1'))
  })
  /** Opens the note and leaves it in the first frame of the restore; `wheel`: with one zoom step before it. */
  const openAndLeave = (name, wheel) => page.evaluate(({ title, turns }) => new Promise((resolve) => {
    const tab = (text) => [...document.querySelectorAll('.note-tab-main')].find((entry) => entry.textContent.includes(text))
    const until = performance.now() + 15_000
    const look = () => {
      const view = document.querySelector('.unified-note-view[data-camera-restoring]')
      if (!view || !document.querySelector('.note-tab.active')?.textContent.includes(title)) {
        if (performance.now() > until) resolve('never restored')
        else requestAnimationFrame(look)
        return
      }
      const box = view.getBoundingClientRect()
      const top = view.scrollTop
      for (let i = 0; i < turns; i += 1) document.querySelector('.paper-sheet-plane').dispatchEvent(new WheelEvent('wheel', { deltaY: -120, ctrlKey: true, bubbles: true, cancelable: true, clientX: box.left + box.width / 2, clientY: box.top + 300 }))
      tab('Text').click()
      resolve(`left at ${Math.round(top)} of ${view.scrollHeight}`)
    }
    tab(title).click()
    requestAnimationFrame(look)
  }), { title: name, turns: wheel })
  for (const [name, spot, least, most] of [['Lang', paragraph, 40, 2], ['Weit', sheetSpot, 2500, 160]]) {
    await openFile(page, name)
    await sleep(2500)
    await page.mouse.move(700, 500)
    for (let i = 0; i < 12; i += 1) { await page.mouse.wheel(0, 500); await sleep(60) }
    await sleep(900)
    const before = await spot()
    let zoomed = await zoom()
    const again = async () => { await sleep(900); await openFile(page, name); await sleep(2500); return spot() }
    await openFile(page, 'Text')
    const calm = await again()
    ok(`${name}: left in peace, it opens at the same place`, before > least && Math.abs(calm - before) <= most, `${before} -> ${calm}`)
    await openFile(page, 'Text')
    await sleep(900)
    for (const wheel of [0, 0, 1, 1]) {
      const how = await openAndLeave(name, wheel)
      const after = await again()
      ok(`${name}: left at once${wheel ? ' after a zoom step' : ''}, it opens at the same place`, how.startsWith('left') && Math.abs(after - before) <= most, `${before} -> ${after}, ${how}`)
      const now = await zoom()
      ok(`${name}: left at once${wheel ? ' after a zoom step, the step is kept' : ', the zoom stays'}`, wheel ? now > zoomed + 0.05 : Math.abs(now - zoomed) < 0.02, `${zoomed} -> ${now}`)
      zoomed = now
      await openFile(page, 'Text')
      await sleep(900)
    }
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
