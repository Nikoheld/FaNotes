// Browser check of the homework board's save queue: two quick edits keep their undo steps.
// Usage: node scripts/check-homework-board-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('homework-board-browser: skipped (no playwright-core)'); process.exit(77) }
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5354) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${origin}/scripts/homework-harness/index.html`)
  const done = page.getByRole('button', { name: /Als erledigt markieren|Mark as done/ })
  await done.first().waitFor()
  assert.equal(await done.count(), 3)
  const undo = page.locator('.homework-undo')
  assert.equal(await undo.count(), 0, 'no undo before an edit')

  // Two edits in quick succession (the first save is still running when the second is asked for).
  await done.nth(0).click()
  await done.nth(1).click()
  await page.waitForFunction(() => window.__writes >= 1)
  await page.waitForTimeout(600)
  const stored = await page.evaluate(() => window.__files.get('Hausaufgaben.md'))
  assert.equal((stored.match(/"done":\s*true/g) ?? []).length, 2, `both edits are stored:\n${stored}`)
  assert.equal(await undo.count(), 1, 'the undo button stays after two quick edits ' + (await page.locator('.homework-stats').innerText()).replace(/\n/g, ' '))

  // Undo steps back one edit at a time.
  await undo.click()
  await page.waitForTimeout(500)
  assert.equal(await done.count(), 2, 'first undo reopens one task')
  assert.equal(await undo.count(), 1, 'a second undo step is left')
  await undo.click()
  await page.waitForTimeout(500)
  assert.equal(await done.count(), 3, 'second undo reopens the other task')
  assert.deepEqual(errors, [])
  console.log('homework-board-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
