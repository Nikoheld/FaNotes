// Browser checks of small older components: MarginTranscript editing and FlashcardReview keyboard handling.
// Usage: node scripts/check-small-components-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('small-components-browser: skipped (no playwright-core)'); process.exit(77) }
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5357) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  const open = async (name) => { await page.goto(`${origin}/scripts/small-components-harness/index.html?c=${name}`) }

  // MarginTranscript: a word that occurs twice in a line opens one input, which takes the focus.
  await open('margin')
  await page.getByRole('button', { name: 'Hallo' }).first().click()
  assert.equal(await page.getByLabel('Wort korrigieren').count(), 1, 'one input for one clicked word')
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Wort korrigieren', 'the input has the focus')
  await page.keyboard.type('Hi')
  await page.keyboard.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.__log), ['Hallo>Hi@0#0'])
  await page.getByRole('button', { name: 'Hallo' }).nth(1).click()
  assert.equal(await page.getByLabel('Wort korrigieren').count(), 1)
  await page.keyboard.press('Escape')
  assert.equal(await page.getByLabel('Wort korrigieren').count(), 0, 'Escape leaves the edit')

  // FlashcardReview: Space/Enter on a focused button activates that button instead of revealing the answer.
  await open('flash')
  await page.getByText('Frage eins').first().waitFor()
  const undoOrClose = page.getByRole('button', { name: /schließen|close/i })
  await undoOrClose.focus()
  await page.keyboard.press('Enter')
  assert.ok((await page.evaluate(() => window.__log)).includes('close'), 'Enter on the close button closes')
  assert.equal(await page.getByText('Antwort eins').count(), 0, 'the answer was not revealed by that Enter')
  await open('flash')
  await page.getByText('Frage eins').first().waitFor()
  await page.locator('body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Space')
  await page.getByText('Antwort eins').first().waitFor()
  // CommandPalette: the Enter that confirms an IME composition must not run the selected command.
  await open('palette')
  const input = page.getByLabel('Befehl suchen')
  await input.waitFor()
  await input.evaluate((node) => node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', isComposing: true, bubbles: true, cancelable: true })))
  assert.deepEqual(await page.evaluate(() => window.__log), [], 'Enter during composition runs nothing')
  await input.press('Enter')
  assert.deepEqual(await page.evaluate(() => window.__log), ['close', 'run-a'], 'a normal Enter runs the command')
  assert.deepEqual(errors, [])
  console.log('small-components-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
