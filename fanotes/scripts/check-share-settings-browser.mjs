// Browser check of the share settings page: the list of editors is fetched once, not on every re-render of the parent, and a
// link that is not updated any more says so, and can be taken up again by a yes to what is there now.
// Usage: node scripts/check-share-settings-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('share-settings-browser: skipped (no playwright-core)'); process.exit(77) }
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
  const select = page.getByLabel('Notiz oder Ordner')
  const hint = page.getByText('Dieses PDF wird ohne Handschrift geteilt.')
  await select.selectOption('X.pdf')
  await hint.waitFor()
  await select.selectOption('X.md')
  await hint.waitFor({ state: 'hidden' })
  const other = 'Wird nicht aktualisiert: Unter diesem Namen liegt vielleicht eine andere Notiz. Der letzte Stand bleibt geteilt.'
  const lines = async () => (await page.locator('[data-share-paused]').evaluateAll((nodes) => nodes.map((node) => `${node.parentElement.querySelector('b').textContent}: ${node.textContent}`))).sort()
  const paused = await lines()
  for (const line of ['Anderswo: Wird nicht aktualisiert: gehört nicht zum geöffneten Vault.', 'Verschwunden: Wird nicht aktualisiert: nicht mehr gefunden. Der letzte Stand bleibt geteilt.', `Ordner: ${other}`, `Einzeln: ${other}`]) assert.ok(paused.includes(line), `${line} | ${paused.join(' | ')}`)
  assert.ok(!paused.some((line) => /^(?:Aktuell|Alte Kopie|Beendet):/u.test(line)), paused.join(' | '))

  // "Wieder aktualisieren": only a live link of the open vault that stands still because of a doubt.
  const FOLDER = 'live000000000005'
  const NOTE = 'live000000000006'
  const buttons = () => page.locator('[data-share-renew]').evaluateAll((nodes) => nodes.map((node) => node.dataset.shareRenew).sort())
  const button = (id) => page.locator(`[data-share-renew="${id}"]`)
  const question = (id) => page.locator(`[data-share-renewal="${id}"]`)
  const yes = (id) => page.locator(`[data-share-renew-yes="${id}"]`)
  const plan = (next) => page.evaluate((value) => Object.assign(window.__renewal, value), next)
  const accepted = () => page.evaluate(() => window.__renewal.accepted)
  assert.deepEqual(await buttons(), [FOLDER, NOTE])
  // The page of the app is at least 940 px wide; the list in the settings is not.
  const narrow = async () => { await page.setViewportSize({ width: 420, height: 800 }); await page.evaluate(() => { document.body.style.minWidth = '0' }) }
  await button(FOLDER).click()
  await question(FOLDER).waitFor()
  assert.match((await question(FOLDER).textContent()).replace(/\s+/gu, ' '), /Dort liegt jetzt: Schule\/Bio \(3 Notizen\).*Soll der Link ab jetzt das zeigen\?/u)
  if (process.env.FANOTES_SHOT) {
    await question(FOLDER).scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${process.env.FANOTES_SHOT}-wide.png` })
    await narrow()
    await question(FOLDER).scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${process.env.FANOTES_SHOT}-narrow.png` })
  }
  await narrow()
  const outside = await question(FOLDER).evaluate((node) => { const row = node.closest('li').getBoundingClientRect(); return [...node.closest('li').querySelectorAll('button, small')].filter((item) => { const box = item.getBoundingClientRect(); return box.right > row.right + 1 || box.left < row.left - 1 }).length })
  assert.equal(outside, 0, 'the question fits into a narrow window')
  await page.setViewportSize({ width: 1000, height: 800 })
  await question(FOLDER).getByRole('button', { name: 'Abbrechen' }).click()
  assert.equal(await question(FOLDER).count(), 0)
  assert.deepEqual(await accepted(), [], 'asking and cancelling sends nothing')

  await plan({ found: null })
  await button(NOTE).click()
  await page.getByText('Dort liegt gerade nichts, was sich teilen lässt.').waitFor()
  await plan({ found: 1, answer: 'changed' })
  await button(FOLDER).click()
  await plan({ found: 4 })
  await yes(FOLDER).click()
  await page.getByText('Dort hat sich inzwischen etwas geändert. Bitte prüfe es noch einmal.').waitFor()
  assert.match((await question(FOLDER).textContent()).replace(/\s+/gu, ' '), /\(4 Notizen\)/u, 'the question shows what is there now')
  assert.deepEqual(await accepted(), [], 'something else than what was shown is not sent')
  await plan({ answer: 'ok' })
  await yes(FOLDER).click()
  await question(FOLDER).waitFor({ state: 'detached' })
  assert.deepEqual([await accepted(), await buttons()], [[FOLDER], [NOTE]])
  assert.ok(!(await lines()).some((line) => line.startsWith('Ordner:')), 'the link is no longer shown as standing still')
  await plan({ answer: 'later', path: 'Schule/Plan (2).md', title: 'Wochenplan für die lange Reise nach Süden' })
  await button(NOTE).click()
  await question(NOTE).waitFor()
  assert.match((await question(NOTE).textContent()).replace(/\s+/gu, ' '), /Dort liegt jetzt: Schule\/Plan \(2\)\.md · Wochenplan für die lange Reise nach Süden/u, 'the note that is really sent, with its first line')
  assert.doesNotMatch(await question(NOTE).textContent(), /Notizen/u, 'a single note is not counted')
  await yes(NOTE).click()
  await page.getByText('Der Link konnte nicht aktualisiert werden. Bitte später noch einmal versuchen.').waitFor()
  assert.deepEqual([await accepted(), await buttons(), await question(NOTE).count()], [[FOLDER], [], 1], 'not sent: the link stands still, and the same yes can be tried again')
  await plan({ answer: 'large' })
  await yes(NOTE).click()
  await page.getByText('Die Notiz ist für eine Freigabe zu groß und wurde nicht geteilt.').waitFor()
  assert.deepEqual([await accepted(), await buttons(), await question(NOTE).count()], [[FOLDER], [NOTE], 0], 'too large: the link stands still')
  await plan({ answer: 'ok', title: '' })
  await button(NOTE).click()
  await question(NOTE).getByText('Diese Notiz hat keinen getippten Text.').waitFor()
  await yes(NOTE).click()
  await question(NOTE).waitFor({ state: 'detached' })
  assert.deepEqual([await accepted(), await buttons()], [[FOLDER, NOTE], []])
  assert.deepEqual(errors, [])
  console.log('share-settings-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
