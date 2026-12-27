// End to end: an editable link share edited live by two real desktop apps (Electron under Xvfb, temp profiles,
// synthetic vaults) and watched in the browser page, all against fanotes-site run locally with temp data.
//   1. The owner's app starts with a share made by an older version (revision 17, never live, text stuck at the
//      start of the dialogue) while the local note already holds the full dialogue: only much alike, so nothing is sent until
//      the note was the very same text once. Then the full dialogue goes out.
//   2. A second person opens the share from the link (fanotes://share/<id> delivered to the running app as a
//      second instance), has no username yet, sets one (claimed on the server), picks a folder, gets the note.
//   3. Typing in one app appears in the other and in the browser page within about a second; both typing at the
//      same moment in different places keeps both; the owner's file on disk ends with the merged text.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && PLAYWRIGHT_CORE=… node scripts/check-public-share-live-e2e.mjs
// FANOTES_COLLAB_SHOTS=<dir> writes the screenshot pair (owner and joiner window).
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, launch, openFile, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const shots = process.env.FANOTES_COLLAB_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'collab-e2e-'))
// A synthetic id: requests the app makes before the test routes it to the local site must not touch a real share.
const ID = Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const NOTE = 'Französisch/Hotel.md'
const START = "# À l'hôtel: faire une réservation\n\nA) Bonjour, je voudrais réserver une chambre.\nB) Pour combien de nuits ?"
const FULL = `${START}\nA) Pour trois nuits, s'il vous plaît.\nB) Très bien. Une chambre double ?\nA) Oui, avec salle de bains.\nB) C'est noté. Bonne journée !\nA) Au revoir.`
const OWNER_ID = 'ab'.repeat(16)

const site = await startSite(base)
const remote = async () => {
  const response = await fetch(`${site.origin}/api/v1/share/${ID}`)
  return response.ok ? (await response.json()).notes?.[0]?.content ?? '' : ''
}
// Server side: the share as an older version left it, and the owner's claimed username.
fs.writeFileSync(path.join(site.data, 'shares', `${ID}.json`), JSON.stringify({
  schemaVersion: 1, id: ID, mode: 'edit', kind: 'note', rootPath: NOTE, title: "À l'hôtel: faire une réservation",
  notes: [{ path: NOTE, title: "À l'hôtel: faire une réservation", content: START }],
  updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors: [{ name: 'fabio' }], present: [], revision: 17,
  history: [13, 14, 15, 16].map((revision) => ({ revision, notes: [{ path: NOTE, title: 'x', content: START.slice(0, 40 + revision) }] })),
}))
fs.mkdirSync(path.join(site.data, 'profiles', 'names'), { recursive: true })
fs.mkdirSync(path.join(site.data, 'profiles', 'owners'), { recursive: true })
fs.writeFileSync(path.join(site.data, 'profiles', 'names', 'fabio.json'), JSON.stringify({ username: 'fabio', ownerId: OWNER_ID, joinedAt: '2026-11-01T00:00:00.000Z', public: false }))
fs.writeFileSync(path.join(site.data, 'profiles', 'owners', OWNER_ID), 'fabio')

const owner = createProfile('collab-owner-', {
  profileUsername: 'fabio',
  profileOwnerId: OWNER_ID,
  shareRecent: JSON.stringify({ shares: [{ id: ID, link: `https://fanotes.fasrv.ch/share/?id=${ID}`, title: "À l'hôtel: faire une réservation", rootPath: NOTE, mode: 'edit', kind: 'note', createdAt: '2026-11-24T11:00:00.000Z', stopped: false }] }),
})
fs.mkdirSync(path.join(owner.vault, 'Französisch'), { recursive: true })
fs.writeFileSync(path.join(owner.vault, NOTE), FULL)
const joiner = createProfile('collab-joiner-')
fs.writeFileSync(path.join(joiner.vault, 'Willkommen.md'), '# Willkommen\n')

const apps = []
let web = null
/** The editor's rendered lines without the remote cursors' name tags (y-codemirror widgets). */
const editorText = (page) => page.evaluate(() => [...document.querySelectorAll('.cm-content .cm-line')].map((line) => {
  const copy = line.cloneNode(true)
  for (const widget of copy.querySelectorAll('.cm-ySelectionInfo, .cm-ySelectionCaret, .cm-ySelectionCaretDot')) widget.remove()
  return copy.textContent.replace(/[\u200b-\u200d\u2060\ufeff]/gu, '')
}).join('\n'))
try {
  // 1. The owner's app takes the stuck share up again.
  const ownerApp = launch(owner)
  apps.push(ownerApp)
  const ownerConnected = await connect(ownerApp)
  const ownerPage = ownerConnected.page
  await routeSyncTo(ownerPage, site)
  // The adoption runs on start; the route is set right after connect, so nudge it once more by reloading.
  await ownerPage.reload()
  await ownerPage.waitForFunction(() => Boolean(document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  // The page is behind the note, and the share is so old that it knows neither its vault nor its note: much alike is no proof, so
  // it stands still. With the text the page has it is certain, and goes on from there.
  await sleep(8_000)
  ok('stuck share: a note that is only much like the page is not uploaded', (await remote()) === START, (await remote()).slice(-60))
  fs.writeFileSync(path.join(owner.vault, NOTE), START)
  await sleep(6_000)
  fs.writeFileSync(path.join(owner.vault, NOTE), FULL)
  ok('stuck share: once it was the very same text, the owner\'s full dialogue is uploaded', await until(async () => (await remote()) === FULL, 'owner upload', 30_000).then(() => true, () => false), (await remote()).slice(-60))

  // 2. The second person opens the link: the running app gets it as a second instance.
  const joinerApp = launch(joiner)
  apps.push(joinerApp)
  const joinerConnected = await connect(joinerApp)
  const joinerPage = joinerConnected.page
  await routeSyncTo(joinerPage, site)
  const second = launch(joiner, [`fanotes://share/${ID}`])
  apps.push(second)
  const dialog = joinerPage.locator('.share-username-dialog')
  ok('no username yet: the app asks for one', await dialog.waitFor({ timeout: 30_000 }).then(() => true, () => false))
  // Signed out: the name stays on this device (no server claim), so a clash only shows when joining.
  await dialog.locator('input').fill('an')
  ok('a name that is too short is refused', await dialog.getByRole('button', { name: 'Festlegen' }).isDisabled())
  await dialog.locator('input').fill('anna')
  await dialog.getByRole('button', { name: 'Festlegen' }).click()
  await joinerPage.getByRole('button', { name: 'Oberste Ebene' }).click({ timeout: 15_000 })
  const joinedFile = () => fs.readdirSync(joiner.vault).find((name) => /r.servation.*\.md$/u.test(name))
  await until(() => Boolean(joinedFile()), 'joined file', 20_000).catch(() => undefined)
  const joinedPath = path.join(joiner.vault, joinedFile() ?? 'missing.md')
  ok('the shared note is in the joiner\'s vault with the full dialogue', await until(() => fs.existsSync(joinedPath) && fs.readFileSync(joinedPath, 'utf8').trimEnd() === FULL, 'joined text', 20_000).then(() => true, () => false), `${fs.readdirSync(joiner.vault).join(', ')}: ${fs.existsSync(joinedPath) ? JSON.stringify(fs.readFileSync(joinedPath, 'utf8').slice(-50)) : ''}`)
  ok('the device username is saved locally (nothing claimed on the server)', await until(async () => (await joinerPage.evaluate(() => window.fanotes.bootstrap().then((data) => data.settings.deviceUsername))) === 'anna', 'username saved', 10_000).then(() => true, () => false))
  await joinerPage.locator('.cm-content').waitFor({ timeout: 20_000 })
  await until(async () => (await editorText(joinerPage)).includes('Au revoir'), 'joiner editor shows the note', 20_000)

  // 3. The browser page (view) follows live too.
  const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
  const chromium = playwright.chromium ?? playwright.default.chromium
  web = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
  const webPage = await web.newPage({ viewport: { width: 1100, height: 900 } })
  await webPage.goto(`${site.origin}/share/?id=${ID}`)
  await webPage.locator('[data-share-choice="view"]').click({ timeout: 15_000 })
  const webText = () => webPage.locator('#share-view').innerText().catch(() => '')
  await until(async () => (await webText()).includes('Au revoir'), 'web page shows the note', 15_000)

  // The owner opens the note and types: the joiner's editor and the browser show it within about a second.
  await openFile(ownerPage, 'Hotel', 'Französisch')
  await ownerPage.locator('.cm-content').waitFor({ timeout: 20_000 })
  await until(async () => (await editorText(ownerPage)).includes('Au revoir'), 'owner editor shows the note', 20_000)
  await sleep(1500)
  await ownerPage.locator('.cm-content').click()
  await ownerPage.keyboard.press('Control+End')
  const typedAt = Date.now()
  await ownerPage.keyboard.type(' fabio42x', { delay: 15 })
  const typedDone = Date.now()
  await until(async () => (await editorText(joinerPage)).includes('fabio42x'), 'owner typing in the joiner editor', 10_000)
  const joinerMs = Date.now() - typedDone
  await until(async () => (await webText()).includes('fabio42x'), 'owner typing in the browser', 10_000)
  const webMs = Date.now() - typedDone
  ok(`typing appears in the other app within about a second (${joinerMs} ms after the last key, ${typedDone - typedAt} ms typing)`, joinerMs < 1500)
  ok(`typing appears in the browser page within about a second (${webMs} ms)`, webMs < 2000)

  // Both type at the same moment in different places.
  await joinerPage.locator('.cm-content').click()
  await joinerPage.keyboard.press('Control+Home')
  await joinerPage.keyboard.press('End')
  await Promise.all([
    joinerPage.keyboard.type(' anna77y', { delay: 25 }),
    ownerPage.keyboard.type(' fabio99z', { delay: 25 }),
  ])
  const both = (text) => text.includes('anna77y') && text.includes('fabio99z') && text.includes('fabio42x')
  ok('concurrent edits: both survive in the owner\'s editor', await until(async () => both(await editorText(ownerPage)), 'owner both', 10_000).then(() => true, () => false))
  ok('concurrent edits: both survive in the joiner\'s editor', await until(async () => both(await editorText(joinerPage)), 'joiner both', 10_000).then(() => true, () => false))
  ok('concurrent edits: both in the browser page', await until(async () => both(await webText()), 'web both', 10_000).then(() => true, () => false))
  // The live preview shows "# " only on the line with the local cursor, which differs between the two apps.
  const shown = async (page) => (await editorText(page)).replace(/^#+\s*/gmu, '')
  ok('both editors show the same text', await until(async () => (await shown(ownerPage)) === (await shown(joinerPage)), 'same text', 10_000).then(() => true, () => false))
  const ownerFile = path.join(owner.vault, NOTE)
  const settled = async () => {
    const record = (await remote()).trimEnd()
    return both(record) && fs.readFileSync(ownerFile, 'utf8').trimEnd() === record && fs.readFileSync(joinedPath, 'utf8').trimEnd() === record
  }
  ok('the owner\'s file, the joiner\'s file and the share record all hold the merged text', await until(settled, 'files and record', 20_000).then(() => true, () => false),
    JSON.stringify([fs.readFileSync(ownerFile, 'utf8').slice(-40), fs.readFileSync(joinedPath, 'utf8').slice(-40), (await remote()).slice(-40)]))
  const merged = fs.readFileSync(ownerFile, 'utf8').trimEnd()
  ok('the heading line got the joiner\'s edit, the last line the owner\'s', merged.split('\n')[0].endsWith('anna77y') && merged.endsWith('fabio42x fabio99z'), JSON.stringify([merged.slice(0, 50), merged.slice(-30)]))
  ok('nothing else changed in the owner\'s text', merged === `${FULL.split('\n')[0]} anna77y\n${FULL.split('\n').slice(1).join('\n')} fabio42x fabio99z`, JSON.stringify(merged.slice(-80)))
  // Presence: the joiner's app shows the owner's coloured cursor with the name.
  ok('the joiner sees the owner\'s named cursor', await until(async () => (await joinerPage.locator('.cm-ySelectionInfo').allInnerTexts()).includes('fabio'), 'remote cursor', 10_000).then(() => true, () => false))
  ok('the browser page lists who is editing', /fabio/u.test(await webText()) && /anna/u.test(await webText()))
  if (shots) {
    await ownerPage.screenshot({ path: path.join(shots, 'owner-fabio.png') })
    await joinerPage.screenshot({ path: path.join(shots, 'joiner-anna.png') })
  }
} catch (error) {
  ok('flow finished', false, error instanceof Error ? error.stack?.slice(0, 600) : String(error))
} finally {
  await web?.close().catch(() => undefined)
  for (const app of apps.reverse()) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  owner.dispose()
  joiner.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
