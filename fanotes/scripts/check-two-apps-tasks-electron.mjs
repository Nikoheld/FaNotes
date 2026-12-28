// The Tasks page open on two computers at once (FN-01, FN-02): two real apps (Electron under Xvfb, temp profiles, made-up
// vaults) with one account on the real fanotes-site/server.mjs, run locally. Each adds a task while the other is offline,
// then one adds, deletes and undoes while the other page stays open. Both pages and files must end the same, without a
// conflict copy; the tasks have a due date, so the calendar is written on both sides as well.
//   TWO_APPS_BASELINE=1   only report, assert nothing (an older build)
// Needs a built renderer (`vite build`), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const has = (tool) => spawnSync('sh', ['-c', `command -v ${tool}`]).status === 0
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`two apps, tasks: skipped (${skip})`); process.exit(77) }
const baseline = process.env.TWO_APPS_BASELINE === '1'
const { ok, failed, count } = createReporter()
const ACCOUNT = `zwei.${Date.now().toString(36)}`
const PASSWORD = 'korrektes pferd batterie'

process.env.FANOTES_FANOTE_MIGRATION = '1'
const profiles = ['a', 'b'].map((name) => createProfile(`two-apps-${name}-`, { experimentalFanoteFormat: true, syncAutomatic: true, syncVaultEnabled: true }))
for (const profile of profiles) fs.writeFileSync(path.join(profile.vault, 'Start.md'), '# Start\n')
const site = await startSite(profiles[0].temporary)
const devices = []
const end = async () => {
  for (const { app, browser, front } of devices) { await stop(app, browser).catch(() => undefined); await front.stop().catch(() => undefined) }
  await site.stop().catch(() => undefined)
  for (const profile of profiles) profile.dispose()
}
let step = 'start'
setTimeout(async () => { console.error(`two apps, tasks: timed out at: ${step}`); await end(); process.exit(1) }, 280_000).unref()

const open = async (profile, mode) => {
  const front = await startSyncFront(site, profile.temporary)
  const app = launch(profile, front.args)
  const device = { profile, front, app, browser: null, page: null }
  devices.push(device)
  Object.assign(device, await connect(app))
  const { page } = device
  await dismissNotices(page)
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 20_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await page.locator('.sync-mode-switch button', { hasText: mode === 'register' ? 'Konto erstellen' : 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(ACCOUNT)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  if (mode === 'register') await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await cloud.waitFor({ timeout: 60_000 })
  await sleep(1500)
  if ((await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await sleep(1500)
  await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => page.keyboard.press('Escape'))
  await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 10_000 })
  return device
}
const openTasks = async ({ page }) => {
  await page.getByRole('button', { name: /Aufgaben: Hausaufgaben/u }).click()
  await page.waitForSelector('.homework-composer', { timeout: 20_000 })
}
const add = async ({ page }, title) => {
  await page.locator('.homework-composer input[required]').fill(title)
  await page.locator('.homework-chips button', { hasText: 'Morgen' }).click()
  await page.locator('.homework-composer textarea').focus()
  await page.keyboard.press('Control+Enter')
  await until(() => shown({ page }, title), `${title} on its own page`)
}
const shown = ({ page }, title) => page.locator('.homework-card', { hasText: title }).count().then((number) => number === 1)
const files = async ({ page }) => page.evaluate(async () => {
  const list = async (name, key) => {
    const text = await window.fanotes.readFile(name).catch(() => '')
    try { return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))[key].map((entry) => entry.title.replace(/^\W+/u, '')).sort() } catch { return ['unreadable'] }
  }
  return JSON.stringify([await list('Hausaufgaben.md', 'tasks'), await list('Kalender.md', 'events')])
})
const copies = ({ profile }) => vaultFiles(profile.vault, { hidden: true, folders: true }).filter((name) => /\(Konflikt/u.test(name))
const holds = async (name, check, timeout = 45_000) => {
  step = name
  let last = ''
  const done = await until(async () => { const value = await check(); last = value === true ? '' : String(value || ''); return value === true }, name, timeout).then(() => true, () => false)
  ok(name, done, last)
  if (!done) for (const [index, { page }] of devices.entries()) console.log(`computer ${index + 1} shows: ${await page.evaluate(() => JSON.stringify({ page: document.querySelector('.homework-board, .calendar-view, .safe-boundary, .fatal-screen')?.className ?? 'a note or nothing', tabs: [...document.querySelectorAll('.note-tab')].map((tab) => tab.textContent), cards: [...document.querySelectorAll('.homework-card strong')].map((card) => card.textContent), alert: document.querySelector('.homework-error, .safe-boundary')?.textContent ?? null })).catch(String)}, its files: ${await files({ page }).catch(String)}`)
  // TWO_APPS_KEEP=<empty folder>: both vaults and app data as they are at the first failure (made-up data).
  if (!done && process.env.TWO_APPS_KEEP && !fs.readdirSync(process.env.TWO_APPS_KEEP).length) {
    for (const [index, profile] of profiles.entries()) fs.cpSync(path.dirname(profile.vault), path.join(process.env.TWO_APPS_KEEP, `computer-${index + 1}`), { recursive: true, filter: (source) => !/Cache|Singleton|\.sock|blob_storage/u.test(source) })
  }
}
/** Both pages show exactly these tasks, and both files hold them, in the task list and in the calendar. */
const both = (name, titles, gone = []) => holds(name, async () => {
  for (const device of devices) {
    for (const title of titles) if (!await shown(device, title)) return `${title} is not on ${device === devices[0] ? 'A' : 'B'}`
    for (const title of gone) if (await shown(device, title)) return `${title} is still on ${device === devices[0] ? 'A' : 'B'}`
  }
  const [a, b] = await Promise.all(devices.map(files))
  const wanted = JSON.stringify([[...titles].sort(), [...titles].sort()])
  return a === wanted && b === wanted ? true : `files: ${a} | ${b}`
})

let broken = false
try {
  step = 'sign in on both'
  const a = await open(profiles[0], 'register')
  await until(() => fs.existsSync(path.join(profiles[0].vault, 'Start.fanote')), 'A is on the new note format', 90_000)
  const b = await open(profiles[1], 'login')
  await until(() => fs.existsSync(path.join(profiles[1].vault, 'Start.fanote')), 'B is on the new note format', 90_000)
  await Promise.all([openTasks(a), openTasks(b)])
  await add(a, 'Gemeinsam')
  await both('a task added on A shows up on the open page of B', ['Gemeinsam'])
  step = 'both offline'
  for (const { front } of devices) front.setOnline(false)
  await add(a, 'Mathe vom Laptop')
  await add(b, 'Physik vom Büro')
  await sleep(1000)
  for (const { front } of devices) front.setOnline(true)
  for (const { page } of devices) await page.evaluate(() => { window.dispatchEvent(new Event('online')); window.dispatchEvent(new Event('focus')) })
  await both('both tasks added offline are on both pages and in both files', ['Gemeinsam', 'Mathe vom Laptop', 'Physik vom Büro'], [])
  await add(b, 'Chemie danach')
  await both('the next save on B keeps what came from A', ['Gemeinsam', 'Mathe vom Laptop', 'Physik vom Büro', 'Chemie danach'])
  await a.page.locator('.homework-card', { hasText: 'Physik vom Büro' }).getByRole('button', { name: 'Eintrag löschen' }).click()
  await both('a task deleted on A leaves the page of B', ['Gemeinsam', 'Mathe vom Laptop', 'Chemie danach'], ['Physik vom Büro'])
  await add(b, 'Bio zuletzt')
  await both('and the next save on B does not bring it back', ['Gemeinsam', 'Mathe vom Laptop', 'Chemie danach', 'Bio zuletzt'], ['Physik vom Büro'])
  ok('no conflict copy on either computer', devices.every((device) => !copies(device).length), devices.flatMap(copies).join(', '))
} catch (error) {
  broken = true
  console.error(`two apps, tasks: ${step}: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `two apps, tasks: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `two apps, tasks: ${count()} checks passed`)
process.exit(!baseline && (broken || failed()) ? 1 : 0)
