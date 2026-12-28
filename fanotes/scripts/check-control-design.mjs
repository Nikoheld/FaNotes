// No control may fall back to the browser's own look (grey inset text box, 13.33px font, grey "buttonface").
// Opens the web build in the dark theme, walks every settings section and every command-palette entry, and
// fails on any visible input, select, textarea or button that still renders with user-agent styling.
// Skipped with FANOTES_SKIP_BROWSER=1 or when Playwright/Chromium is not installed.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { preview } from 'vite'

let chromium
try {
  ({ chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE ?? 'playwright'))
} catch {
  for (const load of [() => createRequire('/opt/node-tools/')('playwright'), () => createRequire(import.meta.url)('playwright-core')]) {
    if (!chromium) try { ({ chromium } = load()) } catch { /* not installed */ }
  }
}
if (process.env.FANOTES_SKIP_BROWSER === '1' || !chromium) {
  console.log('control design check skipped (no playwright)')
  process.exit(77)
}
const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// The built app, as people get it. The dev server finds more packages while the app runs when its cache is empty, and
// loads the page again each time: the open settings were gone then.
assert.ok(existsSync(join(root, 'dist', 'index.html')), 'run "npx vite build" first')
const server = await preview({ root, logLevel: 'error', preview: { host: '127.0.0.1', port: 5394, strictPort: false } })
const browser = await chromium.launch(process.env.FANOTES_CHROMIUM ? { executablePath: process.env.FANOTES_CHROMIUM } : {})
let failed = false
try {
  const page = await (await browser.newContext({ viewport: { width: 1400, height: 900 }, locale: 'de-CH' })).newPage()
  page.on('dialog', (dialog) => dialog.dismiss().catch(() => {}))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/?web`, { waitUntil: 'domcontentloaded' })
  await page.waitForSelector('.first-run-continue, .pdf-import-button', { timeout: 120_000 })
  for (let step = 0; step < 6 && await page.locator('.first-run-continue').count(); step += 1) {
    await page.locator('.first-run-continue').first().click()
    await page.waitForTimeout(800)
  }
  const openSettings = page.getByRole('button', { name: 'Einstellungen öffnen' }).first()
  await openSettings.click({ timeout: 90_000 })
  await page.locator('.settings-nav nav button', { hasText: 'Darstellung' }).first().click()
  await page.locator('.theme-choice', { hasText: 'Dunkel' }).first().click()

  const found = new Map()
  const scan = async (where) => {
    const hits = await page.evaluate(() => {
      const out = []
      for (const el of document.querySelectorAll('input, select, textarea, button')) {
        const rect = el.getBoundingClientRect()
        if (!rect.width || !rect.height) continue
        if (el.tagName === 'INPUT' && ['checkbox', 'radio', 'range', 'color', 'file', 'hidden', 'image'].includes(el.type)) continue
        const cs = getComputedStyle(el)
        if (cs.visibility === 'hidden') continue
        const reasons = []
        if (/inset|outset/u.test(cs.borderTopStyle)) reasons.push(`border ${cs.borderTopStyle}`)
        if (cs.fontSize === '13.3333px') reasons.push('browser font size')
        if (el.tagName === 'BUTTON' && /^rgb\((239, 239, 239|107, 107, 107)\)$/u.test(cs.backgroundColor)) reasons.push('browser button face')
        if (reasons.length) out.push(`${el.tagName.toLowerCase()} "${el.getAttribute('aria-label') ?? el.getAttribute('placeholder') ?? el.textContent.trim().slice(0, 30)}" in .${el.parentElement?.className}: ${reasons.join(', ')}`)
      }
      return out
    })
    for (const hit of hits) if (!found.has(hit)) found.set(hit, where)
  }

  const sections = await page.locator('.settings-nav nav button').count()
  for (let index = 0; index < sections; index += 1) {
    const button = page.locator('.settings-nav nav button').nth(index)
    await button.scrollIntoViewIfNeeded()
    await button.click()
    await page.evaluate(() => document.querySelectorAll('.settings-modal details').forEach((details) => { details.open = true }))
    await page.waitForTimeout(150)
    await scan(`settings: ${(await button.textContent()).trim()}`)
  }
  await page.keyboard.press('Escape')
  await page.locator('.settings-modal').waitFor({ state: 'detached' })
  await page.waitForTimeout(300)

  await page.keyboard.press('Control+p')
  await page.waitForSelector('.palette-search input')
  const labels = await page.evaluate(() => [...document.querySelectorAll('.palette-results button')].map((button) => button.querySelector('strong, b, span')?.textContent?.trim() || button.textContent.trim()).filter(Boolean))
  assert.ok(labels.length > 20, `${labels.length} palette commands`)
  const destructive = /löschen|zurücksetzen|beenden|neu laden|abmelden|schliessen|schließen|vollbild|drucken|export/iu
  for (const label of labels) {
    if (destructive.test(label)) continue
    try {
      await page.keyboard.press('Escape')
      await page.keyboard.press('Escape')
      await page.keyboard.press('Control+p')
      await page.waitForSelector('.palette-search input', { timeout: 3000 })
      await page.fill('.palette-search input', label)
      await page.keyboard.press('Enter')
      await page.waitForTimeout(700)
      await scan(`command: ${label}`)
    } catch { /* a command that needs a note or a desktop API: nothing to scan */ }
  }
  assert.deepEqual([...found].map(([hit, where]) => `${where} | ${hit}`), [], 'controls with browser default styling')
  console.log(`control design ok (${sections} settings sections, ${labels.length} commands)`)
} catch (error) {
  failed = true
  console.error(error)
} finally {
  await browser.close()
  await server.close()
}
process.exit(failed ? 1 : 0)
