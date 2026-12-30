// Browser check of the sidebar FileTree: per-vault folder memory and re-render cost on a 5000-note vault.
// Usage: node scripts/check-file-tree-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT, FANOTES_TREE_REPORT=1.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('file-tree-browser: skipped (no playwright-core)'); process.exit(77) }

const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5352) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 980, height: 800 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`${origin}/scripts/file-tree-harness/index.html`)
  await page.waitForFunction(() => Boolean(window.__tree))

  // 1. A vault switch must not write the old vault's open folders under the new vault's key.
  await page.evaluate(() => {
    localStorage.setItem('tree-a', JSON.stringify(['Ordner 0']))
    localStorage.setItem('tree-b', JSON.stringify(['Ordner 1']))
    window.__writes = []
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function patched(key, value) { window.__writes.push([key, value]); return original.call(this, key, value) }
  })
  await page.reload()
  await page.waitForFunction(() => Boolean(window.__tree))
  await page.evaluate(() => {
    window.__writes = []
    const original = Storage.prototype.setItem
    Storage.prototype.setItem = function patched(key, value) { window.__writes.push([key, value]); return original.call(this, key, value) }
    window.__tree.setKey('tree-b')
  })
  await page.waitForTimeout(100)
  const writesToB = await page.evaluate(() => window.__writes.filter(([key]) => key === 'tree-b').map(([, value]) => JSON.parse(value)))
  assert.ok(writesToB.every((folders) => !folders.includes('Ordner 0')), `old vault folders leaked into the new key: ${JSON.stringify(writesToB)}`)
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('tree-b'))), ['Ordner 1'], 'new vault keeps its own folders')
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('tree-a'))), ['Ordner 0'], 'old vault keeps its own folders')

  // 2. Re-render cost on 5000 notes (50 folders x 100), all folders open.
  const measure = async (label, action) => {
    await page.evaluate(() => { window.__tree.commits.count = 0; window.__tree.commits.duration = 0 })
    const wall = await page.evaluate(async (source) => { const t = performance.now(); await (0, eval)(`(async()=>{${source}})()`); return performance.now() - t }, action)
    const { count, duration } = await page.evaluate(() => window.__tree.commits)
    const row = { label, wallMs: Math.round(wall), renderMs: Math.round(duration), commits: count }
    if (process.env.FANOTES_TREE_REPORT === '1') console.log(JSON.stringify(row))
    return row
  }
  await page.evaluate(() => { localStorage.removeItem('tree-big'); window.__tree.setKey('tree-big'); window.__big = window.__tree.makeVault(50, 100); window.__tree.setEntries(window.__big) })
  await page.getByRole('button', { name: /Alle Ordner aufklappen/ }).click().catch(() => undefined)
  const rows = await page.locator('.file-tree__row').count()
  const results = {}
  results.expand = await measure('expand one folder', "document.querySelector('.file-tree__row [data-path=\"Ordner 3\"]')?.click()")
  results.sync = await measure('sync update (entries replaced, same content)', "window.__tree.setEntries(window.__big.map((e) => ({ ...e })))")
  results.filter = await measure('filter typing "Notiz 1"', "for (const q of ['N','No','Not','Noti','Notiz','Notiz ','Notiz 1']) window.__tree.setFilter(q); window.__tree.setFilter('')")
  // Row behaviour through the memoised rows: open, multi-select, context menu, folder toggle.
  const note = (name) => page.locator(`[data-path="${name}"]`)
  await note('Ordner 4/Notiz 4-1.md').click()
  assert.deepEqual(await page.evaluate(() => window.__opened), ['Ordner 4/Notiz 4-1.md'], 'a click opens the note')
  await note('Ordner 4/Notiz 4-2.md').click({ modifiers: ['Control'] })
  await note('Ordner 4/Notiz 4-3.md').click({ modifiers: ['Control'] })
  assert.equal(await page.locator('.file-tree__row.is-selected').count(), 2, 'Ctrl+click selects rows')
  await note('Ordner 4/Notiz 4-3.md').locator('xpath=ancestor::div[contains(@class,"file-tree__row")]').getByRole('button', { name: /Aktionen für/ }).click()
  assert.ok(await page.getByRole('menu').first().isVisible(), 'the actions button opens the menu')
  await page.getByRole('menuitem', { name: 'Oben anheften', exact: true }).click()
  const first = () => page.locator('[data-path^="Ordner 4/"]').first().getAttribute('data-path')
  assert.equal(await first(), 'Ordner 4/Notiz 4-2.md')
  await page.locator('button[aria-label^="Sortierung:"]').click()
  assert.equal(await first(), 'Ordner 4/Notiz 4-3.md', 'the newer of the two pins comes first')
  await page.locator('button[aria-label^="Sortierung:"]').click()
  await page.keyboard.press('Escape')
  await note('Ordner 4').click()
  assert.equal(await note('Ordner 4/Notiz 4-1.md').count(), 0, 'a folder click collapses it')
  results.select = await measure('ctrl-click selection', "document.querySelector('[data-path=\"Ordner 5/Notiz 5-1.md\"]')?.dispatchEvent(new MouseEvent('click', { bubbles: true, ctrlKey: true }))")
  console.log(`file-tree-browser: ${rows} rows`, JSON.stringify(results))
  assert.deepEqual(errors, [])
  console.log('file-tree-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
