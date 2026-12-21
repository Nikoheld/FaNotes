// Browser check of the share settings page: the list of editors is fetched once, not on every re-render of the parent, and a
// link that is not updated any more says so.
// Usage: node scripts/check-share-settings-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('share-settings-browser: skipped (no playwright-core)'); process.exit(0) }
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5355) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${origin}/scripts/share-settings-harness/index.html`)
  await page.getByText('Gemeinsame Notiz').first().waitFor()
  await page.waitForTimeout(300)
  const first = await page.evaluate(() => window.__requests)
  assert.ok(first >= 1, 'the editors of the open share are read once')
  for (let index = 0; index < 5; index += 1) await page.locator('#rerender').click()
  await page.waitForTimeout(300)
  const after = await page.evaluate(() => window.__requests)
  // StrictMode may run the first effect twice; re-rendering the parent must add nothing.
  assert.ok(after <= first, `re-rendering the parent refetched the shares: ${first} -> ${after} requests`)
  const lines = await page.locator('[data-share-paused]').evaluateAll((nodes) => nodes.map((node) => `${node.parentElement.querySelector('b').textContent}: ${node.textContent}`))
  assert.deepEqual(lines.sort(), ['Anderswo: Wird nicht aktualisiert: gehört nicht zum geöffneten Vault.', 'Verschwunden: Wird nicht aktualisiert: nicht mehr gefunden. Der letzte Stand bleibt geteilt.'])
  assert.deepEqual(errors, [])
  console.log('share-settings-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
