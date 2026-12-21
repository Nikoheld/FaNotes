// Drives every sharing entry of the desktop app for every kind of note and prints a table (ROW|kind|route|result).
// Routes: sidebar context menu (Kopie, Live, Gemeinsam, Mit FaNotes-Benutzer teilen), the settings page "Teilen", a whole folder.
// Kinds: converted or loose .md, PDF note, handwriting page, note in a linked folder, note just created, note renamed and
// moved while its working copy is open. FANOTES_SHARE_ENTRIES_FLAG=0 keeps the notes in the old format (loose files).
// Electron under Xvfb, temp profiles, local site. Not in CI. Needs `npx vite build` first.
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const flag = process.env.FANOTES_SHARE_ENTRIES_FLAG !== '0'
const label = process.env.FANOTES_SHARE_ENTRIES_LABEL || (flag ? 'converted' : 'loose')
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'share-entries-'))
const PASSWORD = 'correct horse battery staple'
const site = await startSite(base)
const owner = createProfile('se-owner-', { experimentalFanoteFormat: flag })
const friend = createProfile('se-friend-', { experimentalFanoteFormat: false })
const write = (file, text) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, text) }
write(path.join(owner.vault, 'Mathe', 'Vektoren.md'), '# Vektoren\n\nSkalarprodukt\n')
write(path.join(owner.vault, 'Mathe', 'Skizze.famd'), '# Skizze\n\nParabel\n')
write(path.join(owner.vault, 'Mathe', 'Alt.md'), '# Alt\n\nvor dem Umbenennen\n')
write(path.join(owner.vault, 'Mathe', 'Sub', 'Platzhalter.md'), '# P\n')
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
const external = path.join(owner.temporary, 'extern', 'Physik')
write(path.join(external, 'Kraft.md'), '# Kraft\n\nF = m a\n')
fs.mkdirSync(path.join(owner.vault, 'Physik'), { recursive: true })
fs.writeFileSync(path.join(owner.userData, 'folder-locations.json'), JSON.stringify({ version: 1, vaults: { [path.resolve(owner.vault)]: { Physik: [external] } } }))
if (flag) owner.answerDialogs({ message: [0] })
const apps = []
const rows = []
const row = (kind, route, result) => { rows.push({ kind, route, result }); console.log(`ROW|${label}|${kind}|${route}|${result}`) }
const registerAccount = async (page, name) => {
  await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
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
const texts = async (page, selector) => (await page.locator(selector).allInnerTexts().catch(() => [])).join(' / ').replace(/\s+/gu, ' ')
const visibleRow = (page, name, kind) => page.locator(`.file-tree__row${kind ? `[data-kind="${kind}"]` : ''}`, { hasText: name }).first()
const reveal = async (page, name, folders = []) => {
  if (await visibleRow(page, name).isVisible().catch(() => false)) return
  for (const folder of folders) {
    if (await visibleRow(page, name).isVisible().catch(() => false)) return
    await visibleRow(page, folder, 'folder').click().catch(() => undefined)
    await sleep(500)
  }
}
const openMenu = async (page, name, kind) => {
  const target = visibleRow(page, name, kind)
  await target.waitFor({ state: 'visible', timeout: 15_000 })
  await target.click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
}
const closeAll = async (page) => { for (let i = 0; i < 3; i += 1) { await page.keyboard.press('Escape'); await sleep(150) } }
const linkRoute = async (page, name, folders, mode, kind) => {
  try {
    await reveal(page, name, folders)
    await openMenu(page, name, kind)
    await page.locator('.file-tree__share-choice', { hasText: new RegExp(`^\\s*${mode}`, 'u') }).first().click()
    await sleep(4500)
    const dialog = await texts(page, '[role="dialog"]')
    const toast = await texts(page, '.toast, [role="status"], [role="alert"]')
    return /Die Freigabe wurde erstellt/u.test(dialog) ? 'ok: link created' : `NO LINK. dialog="${dialog.slice(0, 160)}" toast="${toast.slice(0, 200)}"`
  } catch (error) {
    return `SCRIPT ERROR ${String(error).split('\n')[0].slice(0, 160)}`
  } finally { await closeAll(page) }
}
const userRoute = async (page, name, folders, kind) => {
  try {
    await reveal(page, name, folders)
    await openMenu(page, name, kind)
    await page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
    await page.locator('.share-user-dialog input[type=text]').fill('ben.k')
    await sleep(1800)
    await page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
    await sleep(4000)
    const dialog = await texts(page, '.share-user-dialog')
    const toast = await texts(page, '.toast, [role="alert"]')
    const state = /wartet auf Annahme|hat die Freigabe/u.test(dialog) ? 'ok: share created' : 'NO SHARE'
    const problem = /nicht gefunden|Fehler|nicht geklappt/u.test(dialog + toast) ? ` ERROR dialog="${dialog.slice(0, 200)}" toast="${toast.slice(0, 200)}"` : ''
    return state + problem
  } catch (error) {
    return `SCRIPT ERROR ${String(error).split('\n')[0].slice(0, 160)}`
  } finally { await closeAll(page) }
}
const settingsRoute = async (page, relative) => {
  try {
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav nav button[aria-label="Teilen"]').first().click()
    await sleep(800)
    await page.locator('select[aria-label="Notiz oder Ordner"]').selectOption(relative)
    await page.locator('.settings-content button', { hasText: 'Link erstellen' }).click()
    await sleep(4500)
    const text = await texts(page, '.settings-content')
    return /Die Freigabe wurde erstellt/u.test(text) ? 'ok: link created' : `NO LINK. ${text.slice(-220)}`
  } catch (error) {
    return `SCRIPT ERROR ${String(error).split('\n')[0].slice(0, 160)}`
  } finally { await closeAll(page) }
}

try {
  const frontO = await startSyncFront(site, base)
  const frontF = await startSyncFront(site, base)
  const appF = launch(friend, frontF.args)
  apps.push(appF)
  const pageF = (await connect(appF)).page
  await dismissNotices(pageF)
  await registerAccount(pageF, 'ben.k')
  const appO = launch(owner, frontO.args)
  apps.push(appO)
  const page = (await connect(appO)).page
  await dismissNotices(page)
  await registerAccount(page, 'anna.f')
  if (flag) await until(() => fs.existsSync(path.join(owner.vault, 'Mathe', 'Vektoren.fanote')), 'converted', 90_000).catch(() => console.log('NOT CONVERTED'))
  console.log('DISK', JSON.stringify(fs.readdirSync(path.join(owner.vault, 'Mathe'))))
  await visibleRow(page, 'Mathe', 'folder').click().catch(() => undefined)
  await sleep(600)

  // A note created now, and one renamed + moved while its working copy is open.
  const created = await page.evaluate(() => window.fanotes.createNote('Mathe', 'Neu').then((result) => result.relativePath ?? result.path ?? JSON.stringify(result)))
  await sleep(1500)
  console.log('CREATED', created)
  await reveal(page, 'Alt', ['Mathe'])
  await visibleRow(page, 'Alt').click()
  await sleep(2500)
  const moved = await page.evaluate(async () => { const renamed = await window.fanotes.renameEntry('Mathe/Alt.md', 'Neuname.md'); return window.fanotes.moveEntry(renamed, 'Mathe/Sub') })
  console.log('MOVED', moved)
  await sleep(2000)

  const kinds = [
    ['note 1 (.md, ' + label + ')', 'Vektoren', ['Mathe'], null],
    ['PDF note', 'Blatt', ['Mathe'], null],
    ['handwriting page', 'Skizze', ['Mathe'], null],
    ['note in linked folder', 'Kraft', ['Physik'], null],
    ['note created just now', 'Neu', ['Mathe'], null],
    ['renamed+moved, was open', 'Neuname', ['Mathe', 'Sub'], null],
    ['whole folder Mathe', 'Mathe', [], 'folder'],
  ]
  for (const [kind, name, folders, entryKind] of kinds) {
    for (const mode of ['Kopie', 'Live', 'Gemeinsam']) row(kind, `sidebar ${mode}`, await linkRoute(page, name, folders, mode, entryKind))
    row(kind, 'sidebar with user', await userRoute(page, name, folders, entryKind))
  }
  for (const [kind, relative] of [['note 1', 'Mathe/Vektoren.md'], ['PDF note', 'Mathe/Blatt.pdf']]) row(kind, 'settings page Teilen', await settingsRoute(page, relative))
  ok('table printed', rows.length > 0)
  await quit(appF, pageF)
  await quit(appO, page)
} catch (error) {
  console.log('ERROR', error?.stack || error)
  ok('script ran to the end', false, String(error).slice(0, 300))
} finally {
  for (const app of apps) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  owner.dispose()
  friend.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
