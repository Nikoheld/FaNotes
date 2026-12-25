// Browser check of "deleted notes in the cloud": the user sees them with name and size, nothing is chosen beforehand, nothing
// is deleted before the second click, and then only what was chosen. An older server without the list shows nothing.
// Usage: node scripts/check-deleted-cloud-notes-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT, FANOTES_SHOT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
const { chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5367) } })
await server.listen()
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, locale: 'de-CH' })
  page.setDefaultTimeout(15_000)
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/scripts/deleted-cloud-notes-harness/index.html`)
  const button = (name) => page.getByRole('button', { name, exact: true })
  const state = () => page.evaluate(() => ({ requests: window.__server.requests, left: window.__server.rows.map((row) => row.id), refreshed: window.__server.refreshed }))
  // An older server: nothing is offered.
  await page.waitForFunction(() => window.__server?.requests.length > 0, null, { timeout: 60_000 })
  await page.waitForTimeout(300)
  assert.equal(await page.locator('#settings-sync-deleted').count(), 0, 'an older server without the list shows nothing')

  // No answer at all: the card stays and can be asked again.
  await page.evaluate(() => window.__open('offline'))
  await button('Anzeigen').waitFor()
  await button('Anzeigen').click()
  await page.locator('#settings-sync-deleted [role=status]').waitFor()

  await page.evaluate(() => window.__open('new'))
  await page.getByText('Gelöscht: 4 · 5249024 B').waitFor()
  assert.equal(await page.getByRole('checkbox').count(), 0, 'the list opens on a click')
  await button('Anzeigen').click()
  await page.getByRole('checkbox').first().waitFor()
  await page.evaluate(() => { window.__server.requests = [] })
  assert.deepEqual(await page.locator('.sync-deleted-list strong').allTextContents(), ['Physik/Alt.md', 'Mathe/Zurück.md', 'Bio/Zelle.fanote', 'Name nicht lesbar'], 'biggest first, a name that cannot be read is said')
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0, 'nothing is chosen beforehand')
  assert.ok(await button('Endgültig löschen …').isDisabled())

  // First click asks, "Abbrechen" and a changed choice take the question back.
  await page.getByRole('checkbox', { name: /Physik\/Alt\.md/u }).check()
  await page.getByRole('checkbox', { name: /Mathe\/Zurück\.md/u }).check()
  await button('Endgültig löschen …').click()
  await page.getByText('Ausgewählt: 2 (5245952 B).').waitFor()
  if (process.env.FANOTES_SHOT) await page.screenshot({ path: `${process.env.FANOTES_SHOT}-wide.png` })
  await page.setViewportSize({ width: 420, height: 800 })
  await page.evaluate(() => { document.body.style.minWidth = '0' })
  if (process.env.FANOTES_SHOT) await page.screenshot({ path: `${process.env.FANOTES_SHOT}-narrow.png` })
  assert.equal(await page.locator('#settings-sync-deleted').evaluate((card) => [...card.querySelectorAll('button, small, strong')].filter((item) => item.getBoundingClientRect().right > card.getBoundingClientRect().right + 1).length), 0, 'fits into a narrow window')
  await button('Abbrechen').click()
  assert.equal(await button('Endgültig löschen').count(), 0)
  await button('Endgültig löschen …').click()
  await page.getByRole('checkbox', { name: /Bio\/Zelle/u }).check()
  assert.equal(await button('Endgültig löschen').count(), 0, 'another choice needs a new yes')
  await page.getByRole('checkbox', { name: /Bio\/Zelle/u }).uncheck()
  assert.deepEqual((await state()).requests, [], 'asking deletes nothing')

  // The yes: exactly the two, with the revision that was shown. One was put back meanwhile and stays.
  await page.evaluate(() => { window.__server.back = ['d4'] })
  await button('Endgültig löschen …').click()
  await button('Endgültig löschen').click()
  await page.getByText('Wieder frei: 5242880 B · Nicht gelöscht, weil inzwischen geändert: 1').waitFor()
  const after = await state()
  assert.deepEqual(after.requests, ['DELETE /files/b2/revisions 7 1', 'DELETE /files/d4/revisions 7 1', 'GET /deleted'])
  assert.deepEqual([after.left, after.refreshed], [['a1', 'c3'], 1], 'what was not chosen stays, the space of the account is read again')
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 0)

  // "Alle auswählen" chooses, but does not delete.
  await button('Alle auswählen').click()
  assert.equal(await page.getByRole('checkbox', { checked: true }).count(), 2)
  assert.deepEqual((await state()).left, ['a1', 'c3'])
  assert.deepEqual(errors, [])
  console.log('deleted-cloud-notes-browser: ok')
} catch (error) {
  console.log(await browser.contexts()[0]?.pages()[0]?.locator('body').innerText().catch(() => ''))
  throw error
} finally {
  await browser.close()
  await server.close()
}
