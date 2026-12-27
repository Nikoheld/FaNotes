// Real Electron check for the settings sidebar (Xvfb, temp profile, synthetic vault).
// At 1366x768, in Hell and Dunkel: every page row is one compact line (no visible subtitle, no category header text),
// every page is reachable by click and by keyboard, the active row is highlighted and aria-current, the whole list fits
// without scrolling (settings search field on top) and the search filter still finds and opens a page's option. FANOTES_SETTINGS_NAV_SHOTS=<dir> saves screenshots, and the row count and
// nav height are printed. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`settings-nav: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices } = flow

const shots = process.env.FANOTES_SETTINGS_NAV_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const fail = (message) => { failures.push(message); console.log(`  FAIL ${message}`) }
const MAX_ROW = 36

const measure = (page) => page.evaluate(() => {
  const nav = document.querySelector('.settings-nav nav')
  const rows = [...nav.querySelectorAll('button')].filter((node) => node.getClientRects().length)
  const rects = rows.map((node) => node.getBoundingClientRect())
  const searchBox = document.querySelector('.settings-search')?.getBoundingClientRect()
  return {
    count: rows.length,
    labels: rows.map((node) => node.getAttribute('aria-label')),
    maxRow: Math.max(...rects.map((rect) => rect.height)),
    navClient: nav.clientHeight,
    navScroll: nav.scrollHeight,
    listHeight: rects.length ? rects[rects.length - 1].bottom - rects[0].top : 0,
    searchTop: searchBox ? searchBox.top : null,
    visibleHeaders: [...nav.querySelectorAll('.settings-nav-group > small')].filter((node) => node.getBoundingClientRect().width > 2 && node.getBoundingClientRect().height > 2).length,
    visibleSubtitles: rows.filter((node) => [...node.querySelectorAll('small')].some((small) => small.getBoundingClientRect().width > 2 && small.getBoundingClientRect().height > 2)).length,
    lastBottom: rects.length ? rects[rects.length - 1].bottom : 0,
    navBottom: nav.getBoundingClientRect().bottom,
    viewport: { width: innerWidth, height: innerHeight },
  }
})

const run = async (theme, coarse = false) => {
  const name = `${theme}${coarse ? ' touch-large' : ''}`
  console.log(`app ${name}`)
  const profile = createProfile('settings-nav-', { theme })
  fs.writeFileSync(path.join(profile.vault, 'Notiz.md'), '# Notiz\n\nText.\n')
  const app = launch(profile)
  let browser
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await page.setViewportSize({ width: 1366, height: 768 })
    await sleep(1200)
    await dismissNotices(page)
    // The "What's new" card opens once on a fresh profile; close it so it never covers the dialog.
    for (let tries = 0; tries < 6 && await page.locator('.wn-backdrop').count(); tries += 1) { await page.keyboard.press('Escape'); await sleep(400) }
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav nav button', { timeout: 15_000 })
    await sleep(500)
    const m = await measure(page)
    console.log(`  ${name}: ${m.count} rows, list ${Math.round(m.listHeight)} px, nav ${m.navClient} px (scroll ${m.navScroll}), tallest row ${Math.round(m.maxRow)} px`)
    if (shots) await page.screenshot({ path: path.join(shots, `settings-nav-${theme}${coarse ? '-touch' : ''}.png`) })
    if (m.count < 12) fail(`${name}: only ${m.count} page rows`)
    if (!coarse && m.maxRow > MAX_ROW) fail(`${name}: a row is ${m.maxRow}px high, max ${MAX_ROW}`)
    if (m.visibleHeaders) fail(`${name}: ${m.visibleHeaders} category headers are still visible`)
    if (m.visibleSubtitles) fail(`${name}: ${m.visibleSubtitles} rows still show a subtitle`)
    if (!coarse && m.navScroll > m.navClient + 1) fail(`${name}: the nav scrolls at 1366x768 (${m.navScroll} > ${m.navClient})`)
    if (!coarse && m.lastBottom > m.navBottom + 1) fail(`${name}: the last row is cut off`)
    // Every page: click opens it, the row is active, the header names it.
    for (const label of m.labels) {
      await page.locator('.settings-nav nav button', { has: page.locator('b', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u') }) }).first().click()
      await sleep(120)
      const state = await page.evaluate(() => ({ title: document.querySelector('.settings-content h2')?.textContent, current: document.querySelector('.settings-nav nav button[aria-current="page"]')?.getAttribute('aria-label'), described: Boolean(document.querySelector('.settings-content header p')?.textContent?.trim()) }))
      if (state.title !== label || state.current !== label) fail(`${name}: page ${label} opened ${JSON.stringify(state)}`)
      if (!state.described) fail(`${name}: page ${label} has no description in its header`)
    }
    // Tooltip carries the old subtitle.
    const titles = await page.evaluate(() => [...document.querySelectorAll('.settings-nav nav button')].filter((node) => !node.title).length)
    if (titles) fail(`${name}: ${titles} rows have no tooltip`)
    // Keyboard: Tab moves from the search field through the rows in order, Enter opens.
    await page.locator('.settings-search input').focus()
    await page.keyboard.press('Tab')
    const firstFocus = await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))
    if (firstFocus !== m.labels[0]) fail(`${name}: Tab from search reached ${firstFocus}, expected ${m.labels[0]}`)
    await page.keyboard.press('Tab'); await page.keyboard.press('Enter'); await sleep(150)
    const second = await page.evaluate(() => document.querySelector('.settings-nav nav button[aria-current="page"]')?.getAttribute('aria-label'))
    if (second !== m.labels[1]) fail(`${name}: keyboard Enter opened ${second}, expected ${m.labels[1]}`)
    // Search still filters and deep-links, also on subtitle-like words.
    await page.locator('.settings-search input').fill('Rechtschreibung')
    await page.waitForSelector('.settings-search-results button', { timeout: 5000 })
    await page.locator('.settings-search-results button', { hasText: 'Rechtschreibprüfung' }).first().click()
    await sleep(500)
    if (!(await page.locator('#settings-editor').count())) fail(`${name}: search result did not open the Editor page`)
    if (shots && !coarse) {
      await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
      await page.screenshot({ path: path.join(shots, `settings-nav-${theme}-sync.png`) })
    }
  } catch (error) {
    fail(`${name}: ${error instanceof Error ? error.message : error}`)
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

await run('light', false)
await run('dark', false)
if (failures.length) { console.log(`settings-nav: ${failures.length} failure(s)`); process.exit(1) }
console.log('settings-nav: ok')
