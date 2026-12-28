// Browser check of the homework board's save queue: two quick edits keep their undo steps, and a task
// that arrives from another device while the page is open is shown and survives the next edit here.
// Usage: node scripts/check-homework-board-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('homework-board-browser: skipped (no playwright-core)'); process.exit(77) }
// Its own package cache: a check that ran before leaves a half one, and the page then loads with two copies of React.
const cacheDir = mkdtempSync(join(tmpdir(), 'fanotes-homework-vite-'))
const server = await createServer({ cacheDir, logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5354) } })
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

  // Another device's task lands in the file while the page is open: first told to the page, then behind its back.
  const listed = () => page.evaluate(() => { const text = window.__files.get('Hausaufgaben.md'); return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) })
  const arrive = (id, title, told) => page.evaluate(([id, title, told]) => {
    const text = window.__files.get('Hausaufgaben.md')
    const [start, end] = [text.indexOf('{'), text.lastIndexOf('}') + 1]
    const list = JSON.parse(text.slice(start, end))
    list.tasks.push({ ...list.tasks[0], id, title })
    const next = text.slice(0, start) + JSON.stringify(list) + text.slice(end)
    if (told) window.__arrive('Hausaufgaben.md', next)
    else window.__files.set('Hausaufgaben.md', next)
  }, [id, title, told])
  await arrive('other-1', 'Chemie vom Tablet', true)
  await page.getByText('Chemie vom Tablet').first().waitFor({ timeout: 5000 })
  await arrive('other-2', 'Bio vom Tablet', false)
  await done.nth(0).click()
  await page.getByText('Bio vom Tablet').first().waitFor({ timeout: 5000 })
  const kept = await listed()
  assert.equal(kept.tasks.length, 5, 'both tasks of the other device stay in the file')
  assert.equal(kept.tasks.filter((task) => task.done).length, 1, 'and the edit made here is stored')

  // Deleting leaves a mark, so the file of another device cannot bring the task back.
  await page.getByRole('button', { name: /Eintrag löschen|Delete entry/ }).first().click()
  await page.waitForFunction(() => /"deletedTasks"/.test(window.__files.get('Hausaufgaben.md')))
  const after = await listed()
  assert.deepEqual([after.tasks.length, after.deletedTasks.length], [4, 1])

  // Opened again after a restart: the filter is remembered, what was typed and not saved is not, and every task is there.
  const title = page.locator('.homework-composer input[required]')
  const filter = (name) => page.locator('.homework-filters button', { hasText: name })
  await filter(/^(Erledigt|Done)$/).click()
  await title.fill('Halb getippt')
  await page.reload()
  await title.waitFor()
  assert.equal(await title.inputValue(), '', 'the form starts empty')
  assert.match(await filter(/^(Erledigt|Done)$/).getAttribute('class') ?? '', /is-active/, 'the filter is remembered')
  assert.equal(await done.count(), 0, 'no open task under "done"')
  await filter(/^(Offen|Open)$/).click()
  await done.first().waitFor({ timeout: 5000 })
  assert.equal(await done.count(), 3, 'every open task is shown')
  assert.deepEqual(errors, [])
  console.log('homework-board-browser: ok')
} finally {
  await browser.close()
  await server.close()
  rmSync(cacheDir, { recursive: true, force: true })
}
