// Browser check: a model download that finishes while another setting was changed must not undo that change.
// Usage: node scripts/check-settings-write-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('settings-write-browser: skipped (no playwright-core)'); process.exit(77) }
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5384) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1300, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${origin}/scripts/settings-write-harness/index.html`)
  const install = page.getByRole('button', { name: 'Lizenz akzeptieren & laden' })
  await install.waitFor()
  const before = await page.evaluate(() => window.__settings.keepDrawingAfterInsert)
  await install.click()
  await page.getByRole('button', { name: /Wird geprüft und geladen/ }).waitFor()
  // While the model downloads, another setting is changed.
  await page.getByRole('switch', { name: 'Zeichnung behalten' }).click()
  const during = await page.evaluate(() => window.__settings.keepDrawingAfterInsert)
  assert.notEqual(during, before, 'the toggle changed the setting while the download ran')
  await page.evaluate(() => window.__finishInstall())
  await page.waitForFunction(() => window.__settings.enhancedMathRecognition === true, null, { timeout: 5000 })
  const after = await page.evaluate(() => ({ keep: window.__settings.keepDrawingAfterInsert, licence: window.__settings.enhancedMathLicenseAccepted }))
  assert.equal(after.licence, true)
  assert.equal(after.keep, during, 'the finished download keeps the setting changed meanwhile')
  assert.deepEqual(errors, [])
  console.log('settings-write-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
