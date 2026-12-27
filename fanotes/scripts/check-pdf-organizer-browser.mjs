// Browser check of the PDF page organizer dialog: keyboard contract and unsaved edits.
// Usage: node scripts/check-pdf-organizer-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

// FANOTES_CHROMIUM, else /usr/bin/chromium, else the browser playwright-core downloaded itself.
const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('pdf-organizer-browser: skipped (no playwright-core)'); process.exit(77) }

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5340) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 980, height: 800 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${origin}/scripts/pdf-organizer-harness/index.html`)
  const open = async () => { await page.locator('#opener').click(); await page.getByRole('dialog', { name: 'Seiten verwalten' }).waitFor() }
  const closedCount = () => page.evaluate(() => window.__closed)
  const dialog = page.getByRole('dialog', { name: 'Seiten verwalten' })
  const tiles = () => page.locator('.pdf-organizer__tile').count()

  // 1. Focus enters the dialog, Tab wraps inside it, Escape closes an untouched dialog and focus returns to the opener.
  await open()
  assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true, 'focus moves into the dialog')
  for (let index = 0; index < 60; index += 1) {
    await page.keyboard.press('Tab')
    assert.equal(await dialog.evaluate((node) => node.contains(document.activeElement)), true, `Tab ${index} stays inside the dialog`)
  }
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'detached' })
  assert.equal(await page.evaluate(() => document.activeElement?.id), 'opener', 'focus returns to the opener')

  // 2. With unsaved page edits Escape asks first instead of dropping them.
  await open()
  await page.getByRole('button', { name: 'Seite löschen' }).first().click()
  assert.equal(await tiles(), 3)
  await page.keyboard.press('Escape')
  assert.equal(await dialog.count(), 1, 'Escape keeps the dialog with unsaved edits')
  const alert = dialog.getByRole('alertdialog')
  await alert.getByRole('button', { name: 'Weiter bearbeiten' }).click()
  assert.equal(await tiles(), 3, 'edits survive "keep editing"')
  await page.getByRole('button', { name: 'Schließen' }).click()
  await dialog.getByRole('button', { name: 'Verwerfen' }).click()
  await dialog.waitFor({ state: 'detached' })

  // 3. Undo steps back exactly one edit per click (StrictMode must not duplicate history entries).
  await open()
  await page.getByRole('button', { name: 'Seite löschen' }).first().click()
  await page.getByRole('button', { name: 'Rückgängig' }).click()
  assert.equal(await tiles(), 4)
  assert.equal(await page.getByRole('button', { name: 'Rückgängig' }).isDisabled(), true, 'one edit, one undo step')
  await page.getByRole('button', { name: 'Schließen' }).click()
  await dialog.waitFor({ state: 'detached' })
  assert.deepEqual(errors, [])
  console.log('pdf-organizer-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
