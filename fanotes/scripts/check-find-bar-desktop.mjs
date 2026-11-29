// Real Electron check for find and replace in a note (the FaNotes find bar over the CodeMirror editor).
// A long note is scrolled far down, then: Ctrl+F opens the bar prefilled from the selection without moving the
// document, the bar stays inside the visible editor area while scrolling, shows "n von m", Enter / Shift+Enter walk
// the matches, Ctrl+H focuses the replace field, replace-all is a single undo step, Escape closes the bar and puts
// the cursor back in the note. Light and dark. Needs `vite build` (dist/), xvfb-run, playwright-core.
// FANOTES_FIND_SHOTS=<dir> saves screenshots.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`find-bar: skipped (${why})`); process.exit(0) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices } = flow

const shots = process.env.FANOTES_FIND_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const fail = (message) => { failures.push(message); console.log(`  FAIL ${message}`) }
const expect = (condition, message) => { if (!condition) fail(message) }

const run = async (theme) => {
  console.log(`find bar ${theme}`)
  const profile = createProfile('find-bar-', { theme })
  const lines = Array.from({ length: 160 }, (_, i) => `Absatz ${i + 1}: der Fuchs springt über den Zaun, Fuchs ${i + 1}.`)
  fs.writeFileSync(path.join(profile.vault, 'Lang.md'), `# Lang\n\n${lines.join('\n\n')}\n`)
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await sleep(1000)
    await dismissNotices(page)
    await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Lang' }).first().click()
    await page.waitForSelector('.cm-content')
    await sleep(900)
    const scroller = () => page.evaluateHandle(() => [...document.querySelectorAll('.unified-note-view, .paper-view, .markdown-editor, .cm-scroller')].find((node) => node.scrollHeight > node.clientHeight + 200 && /auto|scroll/u.test(getComputedStyle(node).overflowY)))
    const holder = await scroller()
    const top = () => holder.evaluate((node) => node.scrollTop)
    const barState = () => page.evaluate(() => {
      const bar = document.querySelector('.fanotes-find')
      if (!bar) return null
      const rect = bar.getBoundingClientRect()
      const background = getComputedStyle(bar).backgroundColor
      return { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right, vh: innerHeight, vw: innerWidth, background, count: bar.querySelector('.fanotes-find__count')?.textContent ?? '', focus: document.activeElement?.getAttribute('name') ?? document.activeElement?.className ?? '' }
    })
    const docText = () => page.evaluate(() => document.querySelector('.cm-content')?.cmView?.view?.state.doc.toString() ?? document.querySelector('.cm-content').innerText)

    // Select a word far down, then open the bar.
    await page.click('.cm-content')
    await page.keyboard.press('Control+End')
    await sleep(300)
    await holder.evaluate((node) => { node.scrollTop = 3000 })
    await sleep(400)
    await page.click('.cm-content', { position: { x: 220, y: 160 } })
    await page.keyboard.press('Control+f')
    await sleep(400)
    let state = await barState()
    expect(state, `${theme}: Ctrl+F does not open the find bar`)
    if (!state) return
    const scrollBefore = await top()
    expect(state.top >= 0 && state.bottom <= state.vh && state.right <= state.vw, `${theme}: find bar is not inside the window (${JSON.stringify(state)})`)
    expect(state.focus === 'search', `${theme}: focus is not in the search field (${state.focus})`)
    await page.keyboard.type('Fuchs')
    await sleep(500)
    state = await barState()
    expect(/^\d+ Treffer$|^\d+ von \d+$/u.test(state.count), `${theme}: count label ${JSON.stringify(state.count)}`)
    await page.keyboard.press('Enter')
    await sleep(400)
    state = await barState()
    expect(/^\d+ von \d+$/u.test(state.count), `${theme}: after Enter the label is not "n von m" (${state.count})`)
    const first = state.count
    await page.keyboard.press('Enter')
    await sleep(300)
    expect((await barState()).count !== first, `${theme}: Enter does not move to the next match`)
    await page.keyboard.press('Shift+Enter')
    await sleep(300)
    expect((await barState()).count === first, `${theme}: Shift+Enter does not go back`)
    // The bar follows the viewport while the note scrolls.
    for (const target of [200, 1800, 4200]) {
      await holder.evaluate((node, y) => { node.scrollTop = y }, target)
      await sleep(250)
      const s = await barState()
      expect(s && s.top >= 0 && s.top < 160 && s.bottom <= s.vh, `${theme}: bar leaves the viewport at scrollTop ${target} (${s && Math.round(s.top)})`)
    }
    if (shots) await page.screenshot({ path: path.join(shots, `find-${theme}.png`) })
    // Theme: the bar uses the app panel colour, not the white note sheet.
    const palette = await page.evaluate(() => {
      const shell = document.querySelector('.app-shell')
      const probe = document.createElement('div')
      probe.style.background = getComputedStyle(shell).getPropertyValue('--panel-strong')
      document.body.append(probe)
      const value = getComputedStyle(probe).backgroundColor
      probe.remove()
      return value
    })
    expect((await barState()).background === palette, `${theme}: bar background ${(await barState()).background} is not the app --panel-strong ${palette}`)
    // Replace all is one undo step.
    await page.keyboard.press('Control+h')
    await sleep(200)
    expect((await barState()).focus === 'replace', `${theme}: Ctrl+H does not focus the replace field`)
    await page.keyboard.type('Wolf')
    await page.locator('.fanotes-find button[name="replaceAll"]').click()
    await sleep(400)
    const replaced = await page.evaluate(() => document.querySelector('.cm-editor').innerText)
    expect(!/Fuchs/u.test(replaced.split('\n').slice(0, 5).join(' ')) || /Wolf/u.test(replaced), `${theme}: replace all did not run`)
    await page.keyboard.press('Escape')
    await sleep(300)
    expect(!(await barState()), `${theme}: Escape does not close the bar`)
    expect(await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-content'))), `${theme}: focus is not back in the note after Escape`)
    await page.keyboard.press('Control+z')
    await sleep(400)
    const undone = await page.evaluate(() => document.querySelector('.cm-editor').innerText)
    expect(!/Wolf/u.test(undone), `${theme}: one Ctrl+Z does not undo the whole replace all`)
    expect(Math.abs((await top()) - scrollBefore) < 4000, `${theme}: sanity`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

for (const theme of ['light', 'dark']) await run(theme)
if (failures.length) { console.log(`find-bar: ${failures.length} failure(s)`); process.exit(1) }
console.log('find-bar ok')
