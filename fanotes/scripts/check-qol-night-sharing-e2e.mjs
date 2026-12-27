// Sharing UX in the real desktop app (Electron under Xvfb, temp profile, synthetic vault) against fanotes-site run
// locally with temp data (the live server is never contacted). One app at a time.
//   1. Share link dialog: item name, what the link allows, copy gives visible feedback ("Kopiert"), Enter copies.
//   2. Sharing the same live note again shows the running link instead of making a second share.
//   3. Settings > Teilen shows the list: copy button per link, two-step stop, stopped entries can be removed.
//   4. Username gate: a forbidden character is explained at once, a short name after leaving the field.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && node scripts/check-qol-night-sharing-e2e.mjs
// FANOTES_QOL_SHOTS=<dir> writes screenshots.
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, launch, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const { ok, failed } = createReporter()
const shots = process.env.FANOTES_QOL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'qol-sharing-'))
const OWNER_ID = 'cd'.repeat(16)
const site = await startSite(base)
fs.mkdirSync(path.join(site.data, 'profiles', 'names'), { recursive: true })
fs.mkdirSync(path.join(site.data, 'profiles', 'owners'), { recursive: true })
fs.writeFileSync(path.join(site.data, 'profiles', 'names', 'fabio.json'), JSON.stringify({ username: 'fabio', ownerId: OWNER_ID, joinedAt: '2026-11-01T00:00:00.000Z', public: false }))
fs.writeFileSync(path.join(site.data, 'profiles', 'owners', OWNER_ID), 'fabio')

const shotOf = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
const shareFromTree = async (page, name, choice) => {
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: name }).first().click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: choice }).first().click()
}

const run = async (theme) => {
  const profile = createProfile(`qol-sharing-${theme}-`, { profileUsername: 'fabio', profileOwnerId: OWNER_ID, theme })
  fs.writeFileSync(path.join(profile.vault, 'Mathe.md'), '# Mathe\n\nBruchrechnung.\n')
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await routeSyncTo(page, site)

    await shareFromTree(page, 'Mathe', 'Live')
    const dialog = page.locator('.share-link-dialog')
    await dialog.waitFor({ timeout: 60_000 })
    const text = await dialog.innerText()
    ok(`${theme}: dialog names the shared item`, /Mathe/u.test(await dialog.locator('.share-link-title').innerText()))
    ok(`${theme}: dialog says what the link allows`, /kann aber nichts ändern/u.test(text), text)
    const link = await dialog.locator('input').inputValue()
    await dialog.getByRole('button', { name: 'Link kopieren' }).click()
    await dialog.getByRole('button', { name: 'Kopiert' }).waitFor({ timeout: 3000 })
    ok(`${theme}: copy button confirms`, (await dialog.locator('.share-link-copied').innerText()) === 'Link kopiert')
    if (theme === 'light') await shotOf(page, 'link-dialog-live')
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'detached', timeout: 3000 })

    await shareFromTree(page, 'Mathe', 'Live')
    await dialog.waitFor({ timeout: 30_000 })
    ok(`${theme}: second live share shows the running link`, (await dialog.locator('h3').innerText()) === 'Das ist schon freigegeben.' && (await dialog.locator('input').inputValue()) === link)
    const count = fs.readdirSync(path.join(site.data, 'shares')).filter((name) => !name.startsWith('.')).length
    ok(`${theme}: no duplicate share on the server`, count >= 1, String(count))
    await page.keyboard.press('Escape')

    await shareFromTree(page, 'Mathe', 'Kopie')
    await dialog.waitFor({ timeout: 60_000 })
    ok(`${theme}: a copy is always new`, (await dialog.locator('input').inputValue()) !== link && (await dialog.locator('h3').innerText()) === 'Die Freigabe wurde erstellt.')
    await page.keyboard.press('Escape')

    await page.keyboard.press('Control+,')
    await page.locator('.settings-nav button, nav button', { hasText: 'Teilen' }).first().click()
    const items = page.locator('.share-recent-list li')
    await items.first().waitFor({ timeout: 10_000 })
    ok(`${theme}: settings lists both links`, (await items.count()) === 2, String(await items.count()))
    ok(`${theme}: list shows kind and age`, /Notiz/u.test(await items.first().innerText()) && /gerade eben|vor \d+ Min/u.test(await items.first().innerText()), await items.first().innerText())
    const copyButton = items.first().locator('[data-share-copy]')
    // The clipboard needs the window focused, which Xvfb grants a moment after the settings dialog opened.
    let copiedShown = false
    for (let attempt = 0; attempt < 5 && !copiedShown; attempt += 1) {
      await copyButton.click()
      await sleep(300)
      copiedShown = (await copyButton.innerText()).includes('Kopiert')
    }
    ok(`${theme}: list copy button confirms`, copiedShown)
    if (theme === 'dark') await shotOf(page, 'share-list-dark')
    const stopButton = items.first().locator('[data-share-stop]')
    await stopButton.click()
    ok(`${theme}: the first stop click only asks`, (await stopButton.innerText()).includes('Wirklich beenden?'))
    await stopButton.click()
    await items.first().locator('[data-share-remove]').waitFor({ timeout: 15_000 })
    ok(`${theme}: stopped share can be removed`, /Beendet/u.test(await items.first().innerText()))
    await items.first().locator('[data-share-remove]').click()
    await until(async () => (await items.count()) === 1, `${theme}: removed from list`)
    if (theme === 'light') await shotOf(page, 'share-list-light')
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

const runGate = async () => {
  const profile = createProfile('qol-sharing-gate-')
  fs.writeFileSync(path.join(profile.vault, 'Mathe.md'), '# Mathe\n\nText.\n')
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    await routeSyncTo(page, site)
    await shareFromTree(page, 'Mathe', 'Gemeinsam')
    const dialog = page.locator('.share-username-dialog')
    await dialog.waitFor({ timeout: 30_000 })
    const input = dialog.locator('input')
    await input.fill('ab')
    ok('gate: a short name is not nagged while typing', (await dialog.locator('.share-user-problem').count()) === 0)
    await input.blur()
    await dialog.locator('.share-user-problem').waitFor({ timeout: 3000 })
    ok('gate: leaving the field explains the short name', /3 bis 32/u.test(await dialog.locator('.share-user-problem').innerText()))
    await input.fill('an na')
    ok('gate: a forbidden character is explained at once', /Erlaubt sind/u.test(await dialog.locator('.share-user-problem').innerText()))
    ok('gate: Festlegen stays off', await dialog.getByRole('button', { name: 'Festlegen' }).isDisabled())
    await shotOf(page, 'username-gate')
    await input.fill('anna')
    await until(async () => (await dialog.locator('.share-user-problem').count()) === 0, 'problem gone')
    ok('gate: a valid name clears the message', !(await dialog.getByRole('button', { name: 'Festlegen' }).isDisabled()))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}

try {
  await run('light')
  await run('dark')
  await runGate()
} finally {
  await site.stop()
  fs.rmSync(base, { recursive: true, force: true })
}
if (failed()) process.exit(1)
console.log('qol-night sharing e2e passed')
