// Taking back a move with sync on: two real devices (Electron under Xvfb, temp profiles, made-up vault), fanotes-site run locally.
//   quick    : moved and taken back before a sync                         -> both have the note once, at the old place
//   synced   : the other device has the move already                      -> the same, with the ink
//   written  : the other device has written into the moved note meanwhile -> the same, with those words
//   taken    : the other device has made a new note with the old name     -> nothing is replaced, on either device
//   elsewhere: the other device has renamed the moved note                -> it stays as that device has it, and the notice says so
// The notice with the way back stands longer here than for a person: the syncs between the two take a while.
// Needs `vite build`, xvfb-run and playwright-core. Not in CI (two apps).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`move undo sync: skipped (${skip})`); process.exit(77) }
const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const PASSWORD = 'correct horse battery staple'
const ACCOUNT = 'move.undo'
const AT = '2026-12-01T08:00:00.000Z'
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'move-undo-sync-'))
const site = await startSite(base)
const devices = [createProfile('move-undo-a-', { syncVaultEnabled: true }), createProfile('move-undo-b-', { syncVaultEnabled: true })]
const running = []
const end = async () => {
  for (const { app, browser } of running) await stop(app, browser).catch(() => undefined)
  await site.stop().catch(() => undefined)
  for (const profile of devices) profile.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
let last = 'start'
const step = (text) => { last = text; console.log(`STEP ${text}`) }
setTimeout(async () => { console.error('move undo sync: timed out; last step:', last); await end(); process.exit(1) }, 560_000).unref()

const TEXT = (name) => `# ${name}\n\n${name} beginnt so.\n`
const NEW = '# Neu von B\n\nEine neue Notiz mit dem alten Namen.\n'
const [vaultA, vaultB] = devices.map((profile) => profile.vault)
for (const name of ['Schnell', 'Text', 'Belegt', 'Fort', 'Garten/Rose']) { fs.mkdirSync(path.dirname(path.join(vaultA, name)), { recursive: true }); fs.writeFileSync(path.join(vaultA, `${name}.md`), TEXT(path.basename(name))) }
const ink = { schemaVersion: 1, title: 'Tinte', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [{ id: 'eigen', color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: [0, 1, 2, 3].map((n) => ({ x: 0.2 + n * 0.02, y: 0.3, t: n * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }] }
fs.writeFileSync(path.join(vaultA, 'Tinte.famd'), serializeFamd('# Tinte\n', { ...emptyFamdPayload(AT), ink, paperStyle: 'plain' }, 'v2'))

const files = (vault, word) => fs.readdirSync(vault, { recursive: true }).filter((name) => name.includes(word) && !name.startsWith('.') && fs.statSync(path.join(vault, name)).isFile()).sort().join(', ')
const both = (word) => `A: ${files(vaultA, word)} | B: ${files(vaultB, word)}`
const read = (vault, name) => { try { return fs.readFileSync(path.join(vault, name), 'utf8') } catch { return 'no file' } }
const strokes = (vault) => { try { return (parseFamd(read(vault, 'Tinte.famd')).payload.ink.strokes).map((stroke) => stroke.id).join() } catch { return 'no file' } }
const yes = (promise) => promise.then(() => true, () => false)

const openSettings = async (page) => {
  if (!(await page.locator('.settings-nav').count())) {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  }
  await page.locator('.settings-nav nav button[aria-label="Konto & Sync"]').first().click()
  await sleep(400)
}
const closeSettings = async (page) => { await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => undefined); await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined) }
const syncNow = async (page) => {
  await openSettings(page)
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click()
  await sleep(2500)
  await closeSettings(page)
}
const start = async (profile, mode) => {
  const app = launch(profile)
  const entry = { app, browser: null }
  running.push(entry)
  const { browser, page } = await connect(app, mode === 'login' ? 'body' : undefined)
  entry.browser = browser
  await routeSyncTo(page, site)
  await dismissNotices(page)
  await page.evaluate(() => { const real = window.setTimeout; window.setTimeout = (run, ms, ...rest) => real(run, ms === 9000 ? 180_000 : ms, ...rest) })
  await openSettings(page)
  await page.locator('.sync-mode-switch button', { hasText: mode === 'register' ? 'Konto erstellen' : 'Anmelden' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(ACCOUNT)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  if (mode === 'register') await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)) === ACCOUNT, `${mode} done`, 90_000)
  const toggle = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await toggle.waitFor({ timeout: 15_000 })
  if ((await toggle.getAttribute('aria-checked')) !== 'true') { await toggle.click(); await sleep(800) }
  await closeSettings(page)
  return page
}
/** Syncs both, one after the other, until `done` (or for good after a few rounds). */
const rounds = async (order, done) => {
  for (let n = 0; n < 4; n += 1) {
    for (const page of order) await syncNow(page)
    if (n && await yes(until(done, 'both agree', 3000))) return true
  }
  return done()
}
const undoOf = (page, name) => page.locator('.toast', { hasText: `„${name}“ nach` }).locator('button', { hasText: 'Rückgängig' })
const move = async (page, name, folder) => {
  await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first().click({ button: 'right' })
  await page.locator('.file-tree__context-menu button', { hasText: 'Verschieben nach' }).first().click()
  const field = page.locator('.move-to-dialog__search input, input.move-to-dialog__search').first()
  await field.fill(folder)
  await page.locator('.move-to-dialog__list [role=option]', { hasText: folder }).first().waitFor()
  await field.press('Enter')
  await undoOf(page, name.replace(/\.\w+$/u, '')).waitFor({ timeout: 10_000 })
}
const undo = (page, name) => undoOf(page, name).click({ timeout: 5000 })
const notices = async (page) => (await page.locator('.toast').allInnerTexts()).map((text) => text.replace(/\s+/gu, ' ').trim()).join(' | ')

try {
  step('two devices with the same notes')
  const a = await start(devices[0], 'register')
  await syncNow(a)
  const b = await start(devices[1], 'login')
  const received = await rounds([a, b], () => ['Schnell.md', 'Text.md', 'Belegt.md', 'Fort.md', 'Tinte.famd', 'Garten/Rose.md'].every((name) => fs.existsSync(path.join(vaultB, name))))
  ok('B has the notes', received, files(vaultB, ''))

  step('quick, synced, written')
  await move(a, 'Schnell.md', 'Garten')
  await undo(a, 'Schnell')
  await until(() => files(vaultA, 'Schnell') === 'Schnell.md', 'taken back').catch(() => undefined)
  await move(a, 'Tinte.famd', 'Garten')
  await move(a, 'Text.md', 'Garten')
  ok('the move is on both devices', await rounds([a, b], () => files(vaultB, 'Tinte') === 'Garten/Tinte.famd' && files(vaultB, 'Text') === 'Garten/Text.md'), `${both('Tinte')}; ${both('Text')}`)
  fs.appendFileSync(path.join(vaultB, 'Garten/Text.md'), '\nWorte von B.\n')
  ok('the words of B are on A', await rounds([b, a], () => read(vaultA, 'Garten/Text.md').includes('Worte von B.')))
  await undo(a, 'Tinte')
  await until(() => files(vaultA, 'Tinte') === 'Tinte.famd', 'Tinte is back').catch(() => undefined)
  await undo(a, 'Text')
  await until(() => files(vaultA, 'Text') === 'Text.md', 'Text is back').catch(() => undefined)
  await rounds([a, b], () => files(vaultB, 'Tinte') === 'Tinte.famd' && files(vaultB, 'Text') === 'Text.md')
  // Once more round: nothing comes back from the other side.
  await syncNow(b); await syncNow(a)
  ok('quick: once on both, at the old place', both('Schnell') === 'A: Schnell.md | B: Schnell.md' && read(vaultA, 'Schnell.md') === TEXT('Schnell') && read(vaultB, 'Schnell.md') === TEXT('Schnell'), both('Schnell'))
  ok('synced: once on both, at the old place, with its ink', both('Tinte') === 'A: Tinte.famd | B: Tinte.famd' && strokes(vaultA) === 'eigen' && strokes(vaultB) === 'eigen', `${both('Tinte')} ${strokes(vaultA)} ${strokes(vaultB)}`)
  ok('written: once on both, at the old place, with the words of B', both('Text') === 'A: Text.md | B: Text.md' && [vaultA, vaultB].every((vault) => read(vault, 'Text.md').split('Worte von B.').length === 2), both('Text'))

  step('taken, elsewhere')
  await move(a, 'Belegt.md', 'Garten')
  await move(a, 'Fort.md', 'Garten')
  ok('the move is on both devices', await rounds([a, b], () => files(vaultB, 'Belegt') === 'Garten/Belegt.md' && files(vaultB, 'Fort') === 'Garten/Fort.md'), `${both('Belegt')}; ${both('Fort')}`)
  fs.writeFileSync(path.join(vaultB, 'Belegt.md'), NEW)
  fs.renameSync(path.join(vaultB, 'Garten/Fort.md'), path.join(vaultB, 'Garten/Umbenannt.md'))
  ok('what B did is on A', await rounds([b, a], () => read(vaultA, 'Belegt.md') === NEW && read(vaultA, 'Garten/Umbenannt.md') === TEXT('Fort') && files(vaultA, 'Fort') === ''), `${both('Belegt')}; ${both('Fort')}; ${both('Umbenannt')}`)
  await undo(a, 'Belegt')
  await until(() => !fs.existsSync(path.join(vaultA, 'Garten/Belegt.md')), 'Belegt is back').catch(() => undefined)
  ok('taken: the notice says the new name', await yes(until(async () => (await notices(a)).includes('heisst jetzt „Belegt 2“'), 'said', 4000)), await notices(a))
  await undo(a, 'Fort')
  ok('elsewhere: the notice says that it is not there any more', await yes(until(async () => (await notices(a)).includes('„Fort“ liegt nicht mehr in „Garten“.'), 'said', 4000)), await notices(a))
  await rounds([a, b], () => files(vaultB, 'Belegt') === 'Belegt 2.md, Belegt.md')
  await syncNow(b); await syncNow(a)
  ok('taken: both have the new note and the moved one beside it', both('Belegt') === 'A: Belegt 2.md, Belegt.md | B: Belegt 2.md, Belegt.md' && [vaultA, vaultB].every((vault) => read(vault, 'Belegt.md') === NEW && read(vault, 'Belegt 2.md') === TEXT('Belegt')), both('Belegt'))
  ok('elsewhere: both have the note once, as B named it', both('Umbenannt') === 'A: Garten/Umbenannt.md | B: Garten/Umbenannt.md' && both('Fort') === 'A:  | B: ', `${both('Umbenannt')}; ${both('Fort')}`)
  ok('no conflict copy anywhere', !/Konflikt/u.test(`${files(vaultA, '')} ${files(vaultB, '')}`), both('Konflikt'))
} catch (error) {
  ok('the run finished', false, error instanceof Error ? error.stack : String(error))
} finally { await end() }
console.log(`move undo sync: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
