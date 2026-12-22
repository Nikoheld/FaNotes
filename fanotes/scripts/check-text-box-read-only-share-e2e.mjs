// A note shared with another FaNotes user for reading only: its text boxes can be read there, not changed.
// The real desktop app (Electron under Xvfb, two temp profiles, synthetic vaults) against fanotes-site run locally with temp data.
// Not in CI (needs Xvfb and a vite build): npx vite build && node scripts/check-text-box-read-only-share-e2e.mjs
// FANOTES_SHOT_DIR=<dir> writes screenshots.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_SHOT_DIR || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'box-share-e2e-'))
const PASSWORD = 'correct horse battery staple'
const site = await startSite(base)
const owner = createProfile('bs-owner-', { experimentalFanoteFormat: false })
const friend = createProfile('bs-friend-', { experimentalFanoteFormat: false })
const at = '2026-11-01T00:00:00.000Z'
const TEXT = 'Kasten von Anna\n\n- [ ] Aufgabe'
fs.writeFileSync(path.join(owner.vault, 'Tafel.famd'), serializeFamd('# Tafel\n\nText der Notiz\n', {
  ...emptyFamdPayload(at), paperStyle: 'lines', textFields: [{ id: 'tf-anna', page: 1, x: 0.2, y: 0.3, width: 0.4, fontSize: 16, text: TEXT, updatedAt: 1000, aspect: 1 }],
}))
fs.writeFileSync(path.join(owner.vault, 'Andere.md'), '# Andere\n')
const apps = []
const pages = []
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }).catch(() => undefined) }
const register = async (page, name) => {
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(500)
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(name)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 1000 }).catch(() => null)) === name, `account ${name}`, 90_000)
  await page.keyboard.press('Escape')
  await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }).catch(() => undefined)
}
const start = async (profile, name) => {
  const front = await startSyncFront(site, base)
  const app = launch(profile, front.args)
  apps.push(app)
  const { page } = await connect(app)
  await dismissNotices(page)
  await register(page, name)
  pages.push(page)
  return page
}
const friendFiles = () => {
  const out = []
  const walk = (directory) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) { const full = path.join(directory, entry.name); if (entry.isDirectory()) walk(full); else out.push(full) } }
  walk(friend.vault)
  return out.filter((file) => /Tafel\.famd$/u.test(file))
}
/** The text boxes of every note on the friend's device, copies included. */
const friendTexts = () => {
  const out = []
  const walk = (directory) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) { const full = path.join(directory, entry.name); if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.famd')) out.push(...(parseFamd(fs.readFileSync(full, 'utf8')).payload?.textFields ?? []).map((item) => item.text)) } }
  walk(friend.vault)
  return out
}
const storedBoxes = () => friendFiles().flatMap((file) => parseFamd(fs.readFileSync(file, 'utf8')).payload?.textFields ?? [])

try {
  const pageO = await start(owner, 'anna.f')
  const pageF = await start(friend, 'ben.k')
  await pageO.locator('.file-tree__row', { hasText: 'Tafel' }).first().click({ button: 'right' })
  await pageO.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await pageO.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await pageO.locator('.share-user-dialog input[type=text]').fill('ben.k')
  await sleep(1500)
  // The default is reading only.
  await pageO.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await sleep(2500)
  await pageO.keyboard.press('Escape')
  if (await pageF.locator('.shared-with-me__head[aria-expanded="false"]').count()) await pageF.locator('.shared-with-me__head').click()
  await until(async () => (await pageF.locator('.shared-with-me__request').count()) > 0, 'request', 90_000)
  await pageF.locator('.shared-with-me__request .primary-button').first().click()
  await until(async () => (await pageF.locator('.shared-with-me__item').count()) > 0, 'shared note', 60_000)
  await pageF.locator('.shared-with-me__item').first().click()
  const field = pageF.locator('.note-text-field').first()
  await field.locator('.note-text-field-render').waitFor({ timeout: 60_000 })
  // Live: the note's own text cannot be typed in either.
  ok('the note is joined read-only', await until(async () => pageF.evaluate(() => document.querySelector('.cm-content')?.getAttribute('contenteditable') === 'false'), 'read-only text', 60_000).then(() => true, () => false))
  ok('the box of the owner is shown', (await field.innerText()).includes('Kasten von Anna'), await field.innerText())
  await shoot(pageF, 'reader-box.png')
  const before = JSON.stringify(storedBoxes())
  await field.locator('.note-text-field-render p').first().click()
  await sleep(600)
  await pageF.keyboard.type('XYZ')
  await sleep(400)
  await shoot(pageF, 'reader-box-open.png')
  ok('an open box has no handles either', (await field.getAttribute('class')).includes('is-selected') && !(await field.locator('.note-text-field-move').isVisible()) && !(await field.locator('.note-text-field-resize').isVisible()))
  await pageF.keyboard.press('Escape')
  ok('Escape closes the open box', await until(async () => field.locator('.note-text-field-render').isVisible(), 'closed box', 5_000).then(() => true, () => false))
  ok('typing in a box changes nothing', !(await pageF.locator('.note-text-layer').innerText()).includes('XYZ'))
  await field.locator('.note-text-md-check').click()
  await sleep(400)
  ok('a task cannot be ticked', (await field.locator('.note-text-md-check').getAttribute('aria-checked')) === 'false')
  await field.hover()
  ok('no handles to move or widen it', !(await field.locator('.note-text-field-move').isVisible()) && !(await field.locator('.note-text-field-resize').isVisible()))
  await pageF.keyboard.press('Alt+Shift+T')
  await sleep(500)
  const said = (await pageF.locator('.toast, [role="status"], [role="alert"]').allInnerTexts()).join(' ')
  ok('a new box is refused with a reason', said.includes('Diese geteilte Notiz kannst du nur lesen.') && !(await pageF.locator('.note-text-layer.is-placing').count()), said)
  await shoot(pageF, 'reader-new-box.png')
  await sleep(2500)
  ok('the boxes on this device are the owner\'s', JSON.stringify(storedBoxes()) === before && storedBoxes().every((item) => item.text === TEXT), JSON.stringify(storedBoxes()))

  // The owner allows editing while the note is open, then takes it back while the reader is typing.
  const setRight = async (label) => {
    await pageO.keyboard.press('Control+,')
    await pageO.waitForSelector('.settings-nav', { timeout: 15_000 })
    await pageO.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
    await pageO.locator('.sync-page-list [data-sync-page="shares"]').click({ timeout: 15_000 })
    await pageO.locator('#settings-sync-shares button', { hasText: label }).first().click({ timeout: 30_000 })
    await sleep(500)
    // The first Escape may only lead back from the page of the shares.
    for (let tries = 0; tries < 4 && await pageO.locator('.settings-nav').count(); tries += 1) { await pageO.keyboard.press('Escape'); await sleep(400) }
  }
  await setRight('Bearbeiten erlauben')
  ok('with the right to edit the box follows', await until(async () => !(await pageF.locator('.note-text-layer.is-read-only').count()), 'editable', 120_000).then(() => true, () => false))
  await field.locator('.note-text-field-render p').first().click()
  await pageF.locator('.note-text-field .cm-content').first().waitFor({ timeout: 10_000 })
  await pageF.keyboard.press('Control+End')
  await pageF.keyboard.type(' von Ben')
  ok('typing works', await until(async () => storedBoxes().some((item) => item.text.includes('von Ben')), 'typed', 20_000).then(() => true, () => false), JSON.stringify(storedBoxes()))
  const back = setRight('Nur lesen')
  // Goes on typing until the box is read-only.
  let typed = 0
  const locked = () => pageF.locator('.note-text-layer.is-read-only').count()
  for (; typed < 1200 && !(await locked()); typed += 1) { await pageF.keyboard.type('n'); await sleep(60) }
  await back
  const shown = (await pageF.locator('.note-text-field .cm-content').first().innerText().catch(() => field.innerText()))
  const told = await until(async () => (await pageF.locator('.toast, [role="status"], [role="alert"]').allInnerTexts()).join(' ').includes('jetzt nur noch lesen'), 'message', 5_000).then(() => true, () => false)
  ok('the change of the right is said', Boolean(await locked()) && told)
  const kept = (/von Ben(n*)/u.exec(shown) ?? ['', ''])[1].length
  await shoot(pageF, 'reader-right-taken.png')
  await sleep(3000)
  const texts = () => fs.readdirSync(path.dirname(friendFiles()[0])).filter((name) => name.endsWith('.famd')).flatMap((name) => parseFamd(fs.readFileSync(path.join(path.dirname(friendFiles()[0]), name), 'utf8')).payload?.textFields ?? []).map((item) => item.text)
  ok('every key typed until then is on this device', kept > 0 && texts().some((text) => text.includes(`von Ben${'n'.repeat(kept)}`)), `${kept} shown; ${JSON.stringify(texts())}`)
  await pageF.keyboard.type('XYZ')
  await sleep(1500)
  ok('from then on nothing can be typed', !texts().some((text) => text.includes('XYZ')))
  // The owner writes on: what the reader typed last is still on the reader's device, in the note or in a copy beside it.
  await pageF.keyboard.press('Escape')
  await pageO.locator('.file-tree__row', { hasText: 'Tafel' }).first().click()
  await pageO.locator('.cm-line', { hasText: 'Text der Notiz' }).first().click()
  await pageO.keyboard.press('End')
  await pageO.keyboard.type(' geht weiter')
  const box = pageO.locator('.note-text-field').first()
  await box.locator('.note-text-field-render p').first().click()
  await pageO.locator('.note-text-field .cm-content').first().waitFor({ timeout: 10_000 })
  await pageO.keyboard.press('Control+Home')
  await pageO.keyboard.type('Neu: ')
  await pageO.keyboard.press('Escape')
  await sleep(1500)
  await shoot(pageO, 'owner-changed.png')
  // Boxes travel with the file, and the file of a note open on both sides waits: both go to another note.
  await pageO.locator('.file-tree__row', { hasText: 'Andere' }).first().click()
  await pageF.locator('.file-tree__row', { hasText: 'Erste Notiz' }).first().click()
  const vaultText = () => friendTexts().join('\n')
  ok('the owner\'s next change arrives', await until(async () => vaultText().includes('Neu: Kasten'), 'owner change', 120_000).then(() => true, () => false))
  await sleep(4000)
  ok('and the reader\'s last keys are still there', vaultText().includes(`von Ben${'n'.repeat(kept)}`), vaultText().slice(0, 600))
  await shoot(pageF, 'reader-after-owner.png')
} catch (error) {
  ok('the run', false, error?.stack ?? error)
  // The end of a click's log names what was in the way.
  console.log(String(error?.message ?? '').slice(-900))
  for (const [index, page] of pages.entries()) await shoot(page, `failure-${index ? 'reader' : 'owner'}.png`)
} finally {
  for (const app of apps) await stop(app).catch(() => undefined)
  await site.stop().catch(() => undefined)
  owner.dispose()
  friend.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
