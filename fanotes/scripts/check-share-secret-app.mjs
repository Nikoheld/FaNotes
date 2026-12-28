// The real desktop app with links made by an earlier version (the share list plain in config.json), against fanotes-site
// run locally with temp data: the list moves into its protected form, nothing readable stays behind, and the links keep
// working after restarts (a live link follows the note, stopping one and making a new one work).
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && PLAYWRIGHT_CORE=… node scripts/check-share-secret-app.mjs
// With a real keyring (never yours: HOME and XDG_DATA_HOME of the daemon must be temporary): FANOTES_KEYRING=1 under
// dbus-run-session after `gnome-keyring-daemon --unlock --components=secrets`.
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, launch, openFile, quit, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const keyring = process.env.FANOTES_KEYRING === '1'
// Nothing of this run may reach a real server, not even before the test routes the site.
const ARGS = ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', ...(keyring ? ['--password-store=gnome-libsecret'] : [])]
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'share-secret-app-'))
const site = await startSite(base)

const made = ['Alpha', 'Beta', 'Gamma'].map((name) => ({ name, id: randomBytes(16).toString('hex'), ownerKey: randomBytes(32).toString('base64url'), text: `# ${name}\n\nSynthetischer Text ${name}.` }))
const [alpha, beta, gamma] = made
for (const share of made) {
  const response = await fetch(`${site.origin}/api/v1/share/${share.id}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-FaNotes-Share': '1', 'X-FaNotes-Share-Owner': share.ownerKey },
    body: JSON.stringify({ schemaVersion: 1, id: share.id, mode: 'live', kind: 'note', rootPath: `${share.name}.md`, title: share.name, notes: [{ path: `${share.name}.md`, title: share.name, content: share.text }], updatedAt: '2026-12-01T10:00:00.000Z' }),
  })
  if (!response.ok) throw new Error(`seeding a share failed: ${response.status}`)
}
const remote = async (share) => {
  const response = await fetch(`${site.origin}/api/v1/share/${share.id}`)
  return { status: response.status, text: response.ok ? (await response.json()).notes?.[0]?.content ?? '' : '' }
}
const record = (share) => ({ id: share.id, link: `https://fanotes.fasrv.ch/share/?id=${share.id}`, title: share.name, rootPath: `${share.name}.md`, mode: 'live', kind: 'note', createdAt: '2026-12-01T10:00:00.000Z', stopped: false, ownerKey: share.ownerKey })
const plain = JSON.stringify({ shares: made.map(record) })

const profile = createProfile('share-secret-', { shareRecent: plain })
for (const share of made) fs.writeFileSync(path.join(profile.vault, `${share.name}.md`), share.text)
fs.writeFileSync(path.join(profile.vault, 'Delta.md'), '# Delta\n\nNoch nicht geteilt.')
const configPath = path.join(profile.userData, 'config.json')
const damaged = `${configPath}.corrupt-2026-12-01T09-00-00-000Z`
const interrupted = path.join(profile.userData, `.fanotes-999999.${'ab'.repeat(10)}.tmp`)
fs.writeFileSync(damaged, `${fs.readFileSync(configPath, 'utf8')},,`)
fs.copyFileSync(configPath, interrupted)
const past = new Date(Date.now() - 3_600_000)
fs.utimesSync(interrupted, past, past)

const sealedValue = () => { try { return JSON.parse(fs.readFileSync(configPath, 'utf8')).settings.shareRecent } catch { return '' } }
const prefix = keyring ? /^fanotes-secret-v1:/u : /^fanotes-secret(-file)?-v1:/u
/** Files of the profile that contain one of the owner keys (the ids of shares also appear in Chromium's caches). */
const readable = (directory = profile.userData) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
  const file = path.join(directory, entry.name)
  if (entry.isDirectory()) return readable(file)
  if (!entry.isFile()) return []
  let bytes
  try { bytes = fs.readFileSync(file) } catch { return [] }
  const named = /^(config\.json|\.fanotes-)/u.test(entry.name)
  return made.some((share) => bytes.includes(share.ownerKey) || (named && bytes.includes(share.id))) ? [path.relative(profile.userData, file)] : []
})

let running = null
const start = async () => {
  const app = launch(profile, ARGS)
  running = { app }
  const { page, browser } = await connect(app)
  running = { app, page, browser }
  await routeSyncTo(page, site)
  await page.waitForFunction(() => Boolean(document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  return page
}
const end = async () => {
  await quit(running.app, running.page)
  await stop(running.app, running.browser)
  running = null
}
const type = async (page, name, words) => {
  await openFile(page, name)
  await page.locator('.cm-content').waitFor({ timeout: 20_000 })
  await sleep(1200)
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(words, { delay: 20 })
}
const follows = async (share, words) => until(async () => (await remote(share)).text.includes(words), `${share.name} follows`, 30_000).then(() => true, () => false)
const listed = async (page) => JSON.parse((await page.evaluate(() => window.fanotes.loadSecureSettings())).shareRecent || '{"shares":[]}').shares
const openShares = async (page) => {
  await page.keyboard.press('Control+,')
  await page.locator('.settings-modal, [role="dialog"]').first().waitFor({ timeout: 20_000 })
  await page.getByRole('button', { name: /^Teilen/u }).first().click()
  await page.locator('#settings-share-recent').waitFor({ timeout: 20_000 })
}

try {
  let page = await start()
  ok('the plain list moved into its protected form', await until(() => prefix.test(sealedValue()), 'sealed', 30_000).then(() => true, () => false), sealedValue().slice(0, 24))
  ok('no readable owner key in config.json, its damaged copy, temporary files or anywhere else in the profile', await until(() => readable().length === 0, 'scrubbed', 20_000).then(() => true, () => false), readable().join(', '))
  ok('the interrupted write is gone, the damaged copy is kept', !fs.existsSync(interrupted) && fs.existsSync(damaged))
  // A link without a vault id is claimed once at the start, by asking the server: again, now that it is the local one.
  await page.reload()
  await page.waitForFunction(() => Boolean(document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  ok('the links are claimed for this vault', await until(async () => (await listed(page)).every((entry) => entry.vaultId), 'claimed', 30_000).then(() => true, () => false))
  await type(page, 'Alpha', ' eins')
  ok('first session: the live link follows the note', await follows(alpha, 'eins'))
  await end()

  page = await start()
  // Settings were not opened: only the load right after the start can have told the window about the links.
  await type(page, 'Beta', ' zwei')
  ok('after a restart the live link follows the note', await follows(beta, 'zwei'))
  const second = await listed(page)
  ok('all links are there, with their owner keys', made.every((share) => second.some((entry) => entry.id === share.id && entry.ownerKey === share.ownerKey && !entry.stopped)), `${second.length} entries`)
  await openShares(page)
  const rows = page.locator('#settings-share-recent li')
  ok('the Teilen page lists them', (await rows.count()) === 3, await rows.count())
  const row = rows.filter({ hasText: 'Gamma' })
  await row.locator('.share-stop').click()
  await row.locator('.share-stop', { hasText: 'Wirklich' }).click()
  ok('stopping a link works (the server takes the owner key)', await until(async () => (await remote(gamma)).status !== 200 || (await fetch(`${site.origin}/api/v1/share/${gamma.id}`).then((response) => response.json())).stopped === true, 'stopped', 20_000).then(() => true, () => false))
  await page.locator('#settings-share select').selectOption('Delta.md')
  await page.locator('#settings-share').getByRole('button', { name: 'Link erstellen' }).click()
  ok('a new link joins the list', await until(async () => (await rows.count()) === 4, 'four rows', 30_000).then(() => true, () => false), await rows.count())
  await sleep(1500)
  ok('still protected after saving', prefix.test(sealedValue()) && readable().length === 0, readable().join(', '))
  await end()

  page = await start()
  const third = await until(async () => { const entries = await listed(page); return entries.length === 4 ? entries : null }, 'four links', 20_000).catch(() => [])
  ok('after another restart: four links, the stopped one stays stopped, keys unchanged', third.length === 4
    && third.find((entry) => entry.id === gamma.id)?.stopped === true
    && made.every((share) => third.find((entry) => entry.id === share.id)?.ownerKey === share.ownerKey), JSON.stringify(third.map((entry) => [entry.title, entry.stopped])))
  await end()

  // The stored list cannot be read for one start (a locked keyring). A note renamed meanwhile stays the note of its link,
  // and a new one that takes its old name is not sent.
  const lockList = (value) => {
    const config = JSON.parse(fs.readFileSync(configPath, 'utf8'))
    config.settings.shareRecent = value
    fs.writeFileSync(configPath, JSON.stringify(config))
  }
  const good = sealedValue()
  lockList(`fanotes-secret-v1:${Buffer.from('v10 not to be opened').toString('base64')}`)
  page = await start()
  await sleep(1500)
  ok('locked: the app has no list', (await listed(page)).length === 0)
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Alpha' }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Umbenennen' }).click()
  await page.locator('.file-tree__rename-input').fill('Umbenannt')
  await page.keyboard.press('Enter')
  await until(() => fs.existsSync(path.join(profile.vault, 'Umbenannt.md')), 'the rename', 15_000)
  await sleep(1500)
  fs.writeFileSync(path.join(profile.vault, 'Alpha.md'), '# Alpha\n\nGEHEIM: eine andere Notiz.')
  await sleep(1500)
  ok('locked: the stored list is untouched', sealedValue().startsWith('fanotes-secret-v1:'))
  await end()
  lockList(good)
  page = await start()
  await type(page, 'Beta', ' drei')
  ok('readable again: the other links follow', await follows(beta, 'drei'))
  await type(page, 'Umbenannt', ' vier')
  ok('the link follows the note renamed while the list was locked', await follows(alpha, 'vier'), (await remote(alpha)).text)
  await type(page, 'Alpha', ' fuenf')
  await sleep(4000)
  ok('the new note of the old name is never sent', !(await remote(alpha)).text.includes('GEHEIM'), (await remote(alpha)).text)
  const last = (await listed(page)).find((entry) => entry.id === alpha.id)
  ok('the record knows the new place', last?.rootPath === 'Umbenannt.md' && last.source?.file === true && last.ownerKey === alpha.ownerKey, JSON.stringify({ ...last, ownerKey: undefined }))
  await end()
} catch (error) {
  ok('flow finished', false, error instanceof Error ? error.stack?.slice(0, 600) : String(error))
} finally {
  if (running) await stop(running.app, running.browser).catch(() => undefined)
  await site.stop().catch(() => undefined)
  profile.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
