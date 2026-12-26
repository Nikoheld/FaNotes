// Real Electron check (Xvfb) for the "Was ist neu" card, with the fake version set through FANOTES_QA_VERSION (dev builds only).
//   upgrade (last seen 2026.11.5 -> 2026.11.6): the card opens once after the first paint; the close X and "Überspringen" are
//     visible, fully opaque and hit-testable in the very first frame and on every page, at 1440x1000, 800x600 and 400x300
//     (= 800x600 at 200 % UI zoom), where the content scrolls inside the card; keyboard (arrows, Enter, Tab trap, Escape);
//     the seen version is stored; a restart shows nothing (never twice).
//   dark theme, reduced motion (app setting), beta build and fresh install (onboarding) behave as the rules say.
// FANOTES_WHATS_NEW_SHOTS=<dir> saves screenshots. Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_SKIP_BROWSER=1 skips.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`whats-new-desktop: skipped (${why})`); process.exit(77) }
if (process.env.FANOTES_SKIP_BROWSER === '1') skip('FANOTES_SKIP_BROWSER=1')
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, dismissNotices } = flow
const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const chromium = playwright.chromium ?? playwright.default.chromium

const shots = process.env.FANOTES_WHATS_NEW_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const failures = []
const fail = (message) => { failures.push(message); console.log(`  FAIL ${message}`) }
const CARD = '[data-testid="whats-new"]'

const chromeState = (page) => page.evaluate(() => {
  const read = (selector) => {
    const el = document.querySelector(selector)
    if (!el) return null
    const r = el.getBoundingClientRect()
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    let opacity = 1
    for (let n = el; n; n = n.parentElement) opacity *= parseFloat(getComputedStyle(n).opacity)
    const visible = getComputedStyle(el).visibility === 'visible' && r.width > 8 && r.height > 8
    return { inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, hit: Boolean(hit && el.contains(hit)), opacity: Number(opacity.toFixed(2)), visible, animated: getComputedStyle(el).animationName !== 'none' }
  }
  return { close: read('[data-testid="whats-new-close"]'), skip: read('[data-testid="whats-new-skip"]'), primary: read('[data-testid="whats-new-primary"]') }
})
const verifyChrome = async (page, label, state) => {
  state ??= await chromeState(page)
  for (const key of ['close', 'skip']) {
    const s = state[key]
    if (!s) { fail(`${label}: ${key} button missing`); continue }
    if (!s.visible || s.opacity < 0.99) fail(`${label}: ${key} not fully visible (opacity ${s.opacity})`)
    if (!s.inView) fail(`${label}: ${key} is outside the window`)
    if (!s.hit) fail(`${label}: ${key} is covered, not clickable`)
    if (s.animated) fail(`${label}: ${key} is animated`)
  }
}
const shot = async (page, name, full = false) => {
  if (!shots) return
  const clip = full ? undefined : await page.evaluate((sel) => { const r = document.querySelector(sel)?.getBoundingClientRect(); return r ? { x: Math.max(0, r.left - 16), y: Math.max(0, r.top - 16), width: Math.min(innerWidth, r.width + 32), height: Math.min(innerHeight, r.height + 32) } : null }, CARD)
  await page.screenshot({ path: path.join(shots, `${name}.png`), ...(clip ? { clip } : {}) }).catch(() => {})
}

/** Own connect: the first-run shell has no file tree, so the page is found by the preload API only. */
const connectAny = async (app) => {
  let browser = null
  for (let i = 0; i < 300 && !browser; i += 1) { try { browser = await connectApp(chromium, app.port) } catch { await sleep(300) } }
  if (!browser) throw new Error('no debugging port')
  for (let i = 0; i < 300; i += 1) {
    for (const page of browser.contexts().flatMap((c) => c.pages())) {
      if (await page.evaluate(() => Boolean(window.fanotes) && !/(ocr-host|recognition|writing)\.html/u.test(location.href)).catch(() => false)) return { browser, page }
    }
    await sleep(300)
  }
  throw new Error('no renderer page')
}

const savedVersion = (profile) => { try { return JSON.parse(fs.readFileSync(path.join(profile.userData, 'config.json'), 'utf8')).settings?.whatsNewSeenVersion ?? '' } catch { return '' } }

const only = process.env.FANOTES_WHATS_NEW_ONLY || ''
const run = async (name, { version, seen, theme = 'light', reduceMotion = false, fresh = false, profile: existing = null }, body) => {
  if (only && !name.includes(only)) return existing
  console.log(name)
  const profile = existing ?? createProfile('whats-new-', { theme, reduceMotion, whatsNewSeenVersion: seen })
  if (fresh && !existing) {
    const file = path.join(profile.userData, 'config.json')
    const config = JSON.parse(fs.readFileSync(file, 'utf8'))
    config.onboarding = { version: 1, completed: false }
    fs.writeFileSync(file, JSON.stringify(config))
  }
  process.env.FANOTES_QA_VERSION = version
  const app = launch(profile)
  let browser = null
  try {
    const connected = fresh ? await connectAny(app) : await connect(app)
    browser = connected.browser
    const { page } = connected
    await page.setViewportSize({ width: 1440, height: 940 })
    if (!fresh) await dismissNotices(page)
    await body(page, profile)
  } catch (error) { fail(`${name}: ${String(error).slice(0, 300)}`) } finally { await stop(app, browser) }
  return profile
}

/** Records the pinned chrome in the very first frame the card exists (before it is painted). */
const armFirstFrame = (page) => page.evaluate(() => {
  window.__wnFirst = null
  const observer = new MutationObserver(() => {
    const card = document.querySelector('[data-testid="whats-new"]')
    if (!card || window.__wnFirst) return
    const read = (selector) => {
      const el = document.querySelector(selector)
      const r = el.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      let opacity = 1
      for (let n = el; n; n = n.parentElement) opacity *= parseFloat(getComputedStyle(n).opacity)
      return { inView: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, hit: Boolean(hit && el.contains(hit)), opacity: Number(opacity.toFixed(2)), visible: r.width > 8 && r.height > 8, animated: getComputedStyle(el).animationName !== 'none' }
    }
    window.__wnFirst = { close: read('[data-testid="whats-new-close"]'), skip: read('[data-testid="whats-new-skip"]') }
  })
  observer.observe(document.body, { childList: true, subtree: true })
})
const noCard = async (page, label, ms = 5000) => { await sleep(ms); if (await page.locator(CARD).count()) fail(`${label}: the card opened`) }

// 1. Upgrade, light, animations on.
const profile = await run('upgrade 2026.11.5 -> 2026.11.6 (light)', { version: '2026.11.6', seen: '2026.11.5' }, async (page, profile) => {
  await armFirstFrame(page)
  await page.waitForSelector(CARD, { timeout: 30_000 })
  await shot(page, 'mid-animation', true)
  const first = await page.evaluate(() => window.__wnFirst)
  if (!first) fail('first frame: not recorded')
  else await verifyChrome(page, 'first frame', first)
  await sleep(2200)
  const facts = await page.evaluate(() => {
    const card = document.querySelector('[data-testid="whats-new"]')
    return { title: document.querySelector('.wn-title')?.textContent, items: document.querySelectorAll('.wn-item').length, dots: document.querySelectorAll('.wn-dot').length, labelled: Boolean(document.getElementById(card.getAttribute('aria-labelledby'))), modal: card.getAttribute('aria-modal'), radius: getComputedStyle(card).borderRadius, focusInside: card.contains(document.activeElement), rect: JSON.stringify(card.getBoundingClientRect()) }
  })
  if (!facts.title?.includes('2026.11.6')) fail(`title: ${facts.title}`)
  if (facts.items < 5) fail(`only ${facts.items} highlights`)
  if (facts.dots !== 2) fail(`expected 2 progress dots (highlights + one spotlight), got ${facts.dots}`)
  if (!facts.labelled || facts.modal !== 'true') fail('dialog is not labelled / modal')
  if (facts.radius !== '18px') fail(`radius ${facts.radius}`)
  if (!facts.focusInside) fail('focus is not inside the card')
  await verifyChrome(page, 'page 1')
  await shot(page, 'light-highlights')
  // keyboard: arrows move between pages, Enter acts like the primary button.
  await page.keyboard.press('ArrowRight')
  await sleep(700)
  if ((await page.getAttribute(CARD, 'data-page')) !== '1') fail('ArrowRight does not open the spotlight page')
  await verifyChrome(page, 'page 2')
  await shot(page, 'light-spotlight')
  for (const [width, height, label] of [[800, 600, '800x600'], [400, 300, '200pct-zoom (400x300)']]) {
    await page.setViewportSize({ width, height })
    if ((await page.getAttribute(CARD, 'data-page')) !== '1') { await page.keyboard.press('ArrowRight'); await sleep(300) }
    await sleep(1600)
    await verifyChrome(page, `${label} page 2`)
    const fit = await page.evaluate(() => { const r = document.querySelector('[data-testid="whats-new"]').getBoundingClientRect(); const s = document.querySelector('.wn-scroll'); return { fits: r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth, scrolls: s.scrollHeight > s.clientHeight, overflowX: s.scrollWidth > s.clientWidth + 1 } })
    if (!fit.fits) fail(`${label}: card leaves the window`)
    if (fit.overflowX) fail(`${label}: horizontal overflow`)
    await shot(page, `small-${width}x${height}-spotlight`, true)
    await page.keyboard.press('ArrowLeft')
    await sleep(1600)
    await verifyChrome(page, `${label} page 1`)
    await page.evaluate(() => { const s = document.querySelector('.wn-scroll'); s.scrollTop = s.scrollHeight })
    await verifyChrome(page, `${label} page 1 scrolled to the end`)
    if (width === 400 && !(await page.evaluate(() => { const s = document.querySelector('.wn-scroll'); return s.scrollHeight > s.clientHeight }))) fail('200% zoom: the content should scroll inside the card')
    await shot(page, `small-${width}x${height}-highlights`, true)
    await page.keyboard.press('ArrowRight')
    await sleep(300)
    await page.keyboard.press('ArrowLeft')
    await sleep(300)
  }
  await page.setViewportSize({ width: 1440, height: 940 })
  await sleep(300)
  // focus trap
  for (let i = 0; i < 14; i += 1) {
    await page.keyboard.press(i % 4 === 3 ? 'Shift+Tab' : 'Tab')
    if (!(await page.evaluate(() => document.querySelector('[data-testid="whats-new"]').contains(document.activeElement)))) { fail('Tab leaves the card'); break }
  }
  // Enter walks forward and closes on the last page.
  await page.locator('[data-testid="whats-new-primary"]').focus()
  await page.keyboard.press('Enter')
  await sleep(500)
  if ((await page.getAttribute(CARD, 'data-page')) !== '1') fail('Enter on "Weiter" does not advance')
  if ((await page.locator('[data-testid="whats-new-primary"]').textContent())?.trim() !== 'Los geht’s') fail('last page primary button is not "Los geht’s"')
  await page.keyboard.press('Enter')
  await sleep(500)
  if (await page.locator(CARD).count()) fail('the card did not close with "Los geht’s"')
  await sleep(1800)
  if (savedVersion(profile) !== '2026.11.6') fail(`seen version not stored (${savedVersion(profile)})`)
})

// 2. Restart with the stored version: never twice.
await run('restart (same profile)', { version: '2026.11.6', profile }, async (page) => { await noCard(page, 'second launch', 6000) })

// 3. Dark theme + Escape + skip button.
await run('upgrade (dark)', { version: '2026.11.6', seen: '2026.11.5', theme: 'dark' }, async (page, p) => {
  await page.waitForSelector(CARD, { timeout: 30_000 })
  await sleep(2200)
  await verifyChrome(page, 'dark page 1')
  await shot(page, 'dark-highlights')
  await page.keyboard.press('ArrowRight')
  await sleep(700)
  await verifyChrome(page, 'dark page 2')
  await shot(page, 'dark-spotlight')
  await page.locator('[data-testid="whats-new-skip"]').click()
  await sleep(400)
  if (await page.locator(CARD).count()) fail('"Überspringen" did not close the card')
  await sleep(1800)
  if (savedVersion(p) !== '2026.11.6') fail('dark: seen version not stored')
})

// 3b. Escape, command palette entry.
await run('Escape and command palette', { version: '2026.11.6', seen: '2026.11.5' }, async (page) => {
  await page.waitForSelector(CARD, { timeout: 30_000 })
  await sleep(800)
  await page.keyboard.press('Escape')
  await sleep(400)
  if (await page.locator(CARD).count()) fail('Escape did not close the card')
  await page.keyboard.press('Control+P')
  await sleep(500)
  await page.keyboard.type('Was ist neu')
  await sleep(500)
  await page.keyboard.press('Enter')
  await sleep(1500)
  if (!(await page.locator(CARD).count())) fail('the command palette entry "Was ist neu" did not open the card')
  await page.keyboard.press('Escape')
})

// 4. Reduced motion via the app setting: only fades.
await run('reduced motion', { version: '2026.11.6', seen: '2026.11.5', reduceMotion: true }, async (page) => {
  await page.waitForSelector(CARD, { timeout: 30_000 })
  const names = await page.evaluate(() => ({ backdrop: document.querySelector('.wn-backdrop').classList.contains('wn-reduced'), card: getComputedStyle(document.querySelector('.wn-card')).animationName, item: getComputedStyle(document.querySelector('.wn-item')).animationName, delay: getComputedStyle(document.querySelector('.wn-item')).animationDelay }))
  if (!names.backdrop || names.card !== 'none' || names.item !== 'wn-fade' || parseFloat(names.delay) !== 0) fail(`reduced motion still animates: ${JSON.stringify(names)}`)
  await verifyChrome(page, 'reduced motion')
})

// 5. Beta build: nothing.
await run('beta build', { version: '2026.11.6-beta.1', seen: '2026.11.5' }, async (page, p) => { await noCard(page, 'beta', 6000); if (savedVersion(p) !== '2026.11.5') fail(`beta changed the seen version to ${savedVersion(p)}`) })

// 6. Fresh install (onboarding pending): nothing, the version is recorded.
await run('fresh install', { version: '2026.11.6', seen: '', fresh: true }, async (page, p) => {
  await page.waitForSelector('.first-run-shell', { timeout: 30_000 }).catch(() => fail('first-run shell did not appear'))
  await noCard(page, 'fresh install (setup open)', 3000)
  await page.locator('.first-run-continue').click()
  await page.waitForSelector('.file-tree__row, .file-tree', { timeout: 30_000 }).catch(() => fail('onboarding did not finish'))
  await noCard(page, 'fresh install (after setup)', 5000)
  if (savedVersion(p) !== '2026.11.6') fail(`fresh install did not record the version (${savedVersion(p)})`)
})

if (failures.length) { console.log(`whats-new-desktop: ${failures.length} failure(s)`); process.exit(1) }
console.log('whats-new-desktop: ok')
