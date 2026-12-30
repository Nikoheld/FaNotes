// Closing FaNotes when a note cannot be saved (real Electron under Xvfb). Windows diagnostics 2026-12-12: nine aborted quits
// in 2.5 minutes, because every failed save cancelled the close and only a toast said so. Now one dialog asks, the app can
// always be closed, and the content waits in the profile until the next start puts it back (electron/unsaved-work.cjs).
// Every section compares the bytes on disk: recovered text is complete, and a file changed meanwhile is never overwritten.
// Windows' session end is simulated with its event; the signal route is the real one.
// QUIT_ONLY=vault,story runs some sections; QUIT_SHOTS=<dir> saves pictures of the dialogs. Needs `vite build`, xvfb-run and
// playwright-core (PLAYWRIGHT_CORE). Synthetic data only.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { connect, createProfile, createReporter, describeApp, dismissNotices, launch, makePdf, NO_REAL_SYNC_HOST, openFile, root, routeSyncTo, sleep, startSite, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { vaultFiles } from './lib/vault-files.mjs'

const require = createRequire(import.meta.url)
const { parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { convertFixtureVault, readNoteBytes, readNoteText } = await import('./lib/fanote-fixture.mjs')
const { ok, failed, count } = createReporter()
const only = new Set((process.env.QUIT_ONLY || '').split(',').filter(Boolean))
const shots = process.env.QUIT_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const DIALOG = '.dialog-frame:has(#fanotes-unsaved-title), [aria-labelledby="fanotes-unsaved-title"]'
const RECOVERY = '.dialog-frame:has(#fanotes-unsaved-recovery-title), [aria-labelledby="fanotes-unsaved-recovery-title"]'
const sections = []
const section = (name, run) => sections.push({ name, run })
const soon = (check, what, timeout = 20_000) => until(check, what, timeout, 100).catch(() => false)

// ---- Helpers ----
const start = async (profile, args = []) => {
  const app = launch(profile, args)
  const { browser, page } = await connect(app)
  return { app, browser, page }
}
/** The Electron main process (launch() starts xvfb-run around it). */
const mainPid = (app) => {
  const rows = execFileSync('ps', ['-eo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 64 << 20 }).split('\n').map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line)).filter(Boolean)
  const own = new Set([app.child.pid])
  for (let grown = true; grown;) { grown = false; for (const [, pid, ppid] of rows) if (own.has(Number(ppid)) && !own.has(Number(pid))) { own.add(Number(pid)); grown = true } }
  return Number(rows.find(([, pid, , args]) => own.has(Number(pid)) && args.includes('--remote-debugging-port') && !args.includes('--type=') && !args.includes('xvfb-run') && !args.startsWith('/bin/sh'))?.[1])
}
const command = (profile, name) => fs.appendFileSync(`${profile.dialogs}.commands`, `${name}\n`)
/** Milliseconds until the app is gone, or false when it is still there after `timeout`. */
const gone = async (app, timeout = 15_000) => {
  app.ending = true
  const began = Date.now()
  const done = await soon(() => app.child.exitCode !== null || app.child.signalCode !== null, 'exit', timeout)
  return done ? Date.now() - began : false
}
const dialogShown = (page, timeout = 20_000) => page.locator(DIALOG).first().waitFor({ state: 'visible', timeout }).then(() => true, () => false)
/** Waits for the question. Without it nobody can get on: says whether the app can be closed at all, and ends the section. */
const asks = async (label, { app, page }, profile) => {
  const shown = await dialogShown(page)
  ok(`${label}: the dialog asks`, shown)
  if (shown) return
  for (let attempt = 0; attempt < 2 && app.child.exitCode === null; attempt += 1) { command(profile, 'close'); await sleep(4000) }
  const toasts = await page.locator('.toast').allInnerTexts().catch(() => [])
  ok(`${label}: the app can be closed`, app.child.exitCode !== null, `still open after three attempts; on screen: ${toasts.join(' | ')}`)
  throw new Error('no dialog')
}
const button = (page, scope, name) => page.locator(scope).first().getByRole('button', { name, exact: true })
/** Opens the text note and waits until it is there to type in: every section starts from an open note. */
const openNotiz = async (page) => {
  await openFile(page, 'Notiz')
  await page.locator('.cm-content', { hasText: 'Erster Satz äöü.' }).first().waitFor({ timeout: 30_000 })
}
const type = async (page, text) => {
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
  await soon(() => page.locator('.cm-content').first().textContent().then((content) => content.includes(text)), 'typed text')
}
/**
 * A pen stroke across the visible middle of `target`; `row` moves it down so that strokes never overlap. `justBefore` runs
 * with the pen in place, right before it touches the paper, `halfway` in the middle of the stroke.
 */
const draw = async (page, target, row = 0, justBefore = () => {}, halfway = null) => {
  if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  // The pen layer needs a moment after it opens. A second stroke comes at once: the app soon notices that the file is gone
  // and takes the pen away.
  if (!row) await sleep(800)
  const box = await page.locator(target).first().boundingBox()
  const size = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }))
  const left = Math.max(box.x, 300)
  const x = left + (Math.min(box.x + box.width, size.width) - left) * 0.3
  const y = Math.max(box.y, 120) + 230 + row * 60
  await page.mouse.move(x, y)
  justBefore()
  await page.mouse.down()
  for (let step = 1; step <= 14; step += 1) {
    await page.mouse.move(x + step * 14, y + (step % 3))
    if (step === 7) await halfway?.()
  }
  await page.mouse.up()
}
const unplug = (profile) => fs.renameSync(profile.vault, `${profile.vault}-weg`)
const plugIn = (profile) => fs.renameSync(`${profile.vault}-weg`, profile.vault)
const read = (profile, relative) => { try { return fs.readFileSync(path.join(profile.vault, ...relative.split('/')), 'utf8') } catch { return null } }
const batches = (profile) => { try { return fs.readdirSync(path.join(profile.userData, 'unsaved')).filter((name) => fs.existsSync(path.join(profile.userData, 'unsaved', name, 'batch.json'))) } catch { return [] } }
/** What a stored batch holds, for messages of failed checks. */
const storedItems = (profile, id) => JSON.parse(fs.readFileSync(path.join(profile.userData, 'unsaved', id, 'batch.json'), 'utf8')).items.map(({ kind, path: notePath, context }) => `${kind} ${notePath}${context ? ' (context)' : ''}`)
const quitKeeping = async (app, page) => {
  app.ending = true
  // The window may be gone before Playwright has finished its click; whether the app ended is what counts.
  await button(page, DIALOG, 'Ohne Speichern beenden').click().catch((error) => { if (!/has been closed/u.test(error.message)) throw error })
  return gone(app)
}
const restoreAll = async (page) => {
  await page.locator(RECOVERY).first().waitFor({ state: 'visible', timeout: 30_000 })
  await button(page, RECOVERY, 'Wiederherstellen').click()
  return page.locator(RECOVERY).first().waitFor({ state: 'hidden', timeout: 30_000 }).then(() => true, () => false)
}
const shoot = async (page, name) => { if (shots) { await sleep(500); await page.screenshot({ path: path.join(shots, `${name}.png`) }) } }
/** A profile with one text note; `run` gets it and stop() happens whatever the result. */
const withProfile = async (name, files, run, settings = {}) => {
  const profile = createProfile(`quit-${name}-`, settings)
  for (const [relative, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(profile.vault, relative)), { recursive: true })
    fs.writeFileSync(path.join(profile.vault, relative), content)
  }
  const apps = []
  const open = async () => { const session = await start(profile); apps.push(session); return session }
  try { await run(profile, open) } catch (error) {
    if (apps.length) console.log(`diagnostics: ${describeApp(apps.at(-1).app)}`)
    throw error
  } finally {
    for (const { app, browser } of apps) await stop(app, browser)
    profile.dispose()
  }
}
const ORIGINAL = '# Notiz\n\nErster Satz äöü.\n'
const ADDED = 'Ungespeichert: ß und 12 Wörter.'
// The caret goes to the end of the last line, before its line break.
const EXPECTED = `${ORIGINAL.trimEnd()}${ADDED}`
// Byte for byte, apart from the one line break that a save may add at the end.
const sameText = (left, right) => left === right || left === `${right}\n`

// ---- Vault folder gone: X, cancel, Ctrl+Q, quit, reconnect, restore ----
section('vault', () => withProfile('vault', { 'Notiz.md': ORIGINAL, 'Andere.md': '# Andere\n' }, async (profile, open) => {
  const first = await open()
  await openNotiz(first.page)
  unplug(profile)
  await type(first.page, ADDED)
  command(profile, 'close')
  await asks('X with the vault gone', first, profile)
  const dialog = first.page.locator(DIALOG).first()
  const text = await dialog.innerText()
  ok('the dialog names the note, the reason and the folder', text.includes('Notiz') && text.includes('Der Vault-Ordner ist nicht erreichbar') && text.includes(profile.vault), text.replace(/\s+/gu, ' '))
  ok('its buttons stand in one row', (await dialog.locator('.confirm-dialog-actions button').evaluateAll((nodes) => new Set(nodes.map((node) => Math.round(node.getBoundingClientRect().top))).size)) === 1)
  ok('trying again has the focus, quitting without saving has not', await soon(() => first.page.evaluate(() => document.activeElement?.textContent?.includes('Erneut versuchen')), 'focus', 3000))
  ok('there is one dialog and no error toast beside it', await first.page.locator('[role="dialog"], [role="alertdialog"]').count() === 1 && await first.page.locator('.toast.error').count() === 0)
  ok('the content is stored before anything is decided', batches(profile).length === 1)
  await shoot(first.page, 'dialog-dark')
  await button(first.page, DIALOG, 'Erneut versuchen').click()
  ok('a failed retry says so', await soon(() => dialog.innerText().then((value) => value.includes('Auch der neue Versuch ist fehlgeschlagen')), 'retry message'))
  await dialog.getByRole('button', { name: 'Abbrechen' }).last().click()
  await first.page.locator(DIALOG).first().waitFor({ state: 'hidden', timeout: 5000 })
  ok('cancel keeps the app and the typed text', first.app.child.exitCode === null && (await first.page.locator('.cm-content').first().textContent()).includes(ADDED))
  command(profile, 'quit')
  ok('Ctrl+Q (app.quit): the dialog asks again', await dialogShown(first.page))
  ok('quitting without saving ends the app', await quitKeeping(first.app, first.page))
  ok('the missing vault folder was not created again', !fs.existsSync(profile.vault))
  ok('the content waits in the profile', batches(profile).length === 1, batches(profile).join())

  plugIn(profile)
  ok('the file is still the old one', read(profile, 'Notiz.md') === ORIGINAL)
  const second = await open()
  ok('the next start offers the changes', await second.page.locator(RECOVERY).first().waitFor({ state: 'visible', timeout: 30_000 }).then(() => true, () => false))
  await shoot(second.page, 'recovery-dark')
  ok('restoring finishes', await restoreAll(second.page))
  ok('the note holds exactly the typed text', sameText(read(profile, 'Notiz.md'), EXPECTED), JSON.stringify(read(profile, 'Notiz.md')))
  ok('no copy was made and the store is empty', fs.readdirSync(profile.vault).filter((name) => name.endsWith('.md')).length === 2 && batches(profile).length === 0)
  ok('the open note shows it', await soon(() => second.page.locator('.cm-content').first().textContent().then((value) => value.includes(ADDED)), 'editor text'))
  command(profile, 'close')
  ok('closing afterwards asks nothing', await gone(second.app))
  ok('closing afterwards changed nothing', sameText(read(profile, 'Notiz.md'), EXPECTED))
}, { theme: 'dark' }))

// ---- The drive is unplugged: its mount point stays as an empty folder, which is not the vault ----
section('mountpoint', () => withProfile('mountpoint', { 'Notiz.md': ORIGINAL, 'Andere.md': '# Andere\n' }, async (profile, open) => {
  const first = await open()
  await openNotiz(first.page)
  unplug(profile)
  fs.mkdirSync(profile.vault)
  await type(first.page, ADDED)
  await first.page.locator('.external-banner.is-deleted').first().waitFor({ timeout: 15_000 }).catch(() => {})
  // The app checks the vault anew every five seconds. Reads that make their own folder must not slip in right after it.
  for (const end = Date.now() + 6500; Date.now() < end; await sleep(60)) {
    await first.page.evaluate(() => Promise.allSettled([window.fanotes.readAccountStats(), window.fanotes.readToolbarProfiles()]))
  }
  ok('empty mount point: reading makes no folder in it', fs.readdirSync(profile.vault).length === 0, fs.readdirSync(profile.vault, { recursive: true }).join(', '))
  command(profile, 'close')
  await asks('empty mount point', first, profile)
  const said = await first.page.locator(DIALOG).first().innerText()
  ok('empty mount point: the dialog says that the folder is not reachable', said.includes('Der Vault-Ordner ist nicht erreichbar'), said.replace(/\s+/gu, ' '))
  ok('empty mount point: the app can be left', await quitKeeping(first.app, first.page))
  ok('empty mount point: nothing was written into it', fs.readdirSync(profile.vault).length === 0, fs.readdirSync(profile.vault, { recursive: true }).join(', '))
  ok('empty mount point: the text waits in the profile', batches(profile).length === 1)
  fs.rmdirSync(profile.vault)
  plugIn(profile)
  const second = await open()
  ok('empty mount point: restoring finishes', await restoreAll(second.page))
  ok('empty mount point: the note holds exactly the typed text', sameText(read(profile, 'Notiz.md'), EXPECTED), JSON.stringify(read(profile, 'Notiz.md')))
}))

// ---- The vault is opened through a linked folder, and the folder behind the link goes away ----
section('linkedvault', () => withProfile('linkedvault', { 'Notiz.md': ORIGINAL, 'Andere.md': '# Andere\n' }, async (profile, open) => {
  const real = `${profile.vault}-echt`
  fs.renameSync(profile.vault, real)
  fs.symlinkSync(real, profile.vault)
  const first = await open()
  await openNotiz(first.page)
  await type(first.page, ' Durch den Link.')
  const saved = `${ORIGINAL.trimEnd()} Durch den Link.`
  for (let left = 60; left && !sameText(read(profile, 'Notiz.md'), saved); left -= 1) await sleep(250)
  ok('linked vault: a save arrives in the folder behind the link', sameText(fs.readFileSync(path.join(real, 'Notiz.md'), 'utf8'), saved))
  fs.renameSync(real, `${real}-weg`)
  await type(first.page, ADDED)
  command(profile, 'close')
  await asks('linked vault away', first, profile)
  ok('linked vault away: the app can be left', await quitKeeping(first.app, first.page))
  ok('linked vault away: the folder behind the link was not created again', !fs.existsSync(real) && fs.lstatSync(profile.vault).isSymbolicLink())
  ok('linked vault away: the text waits in the profile', batches(profile).length === 1)
  fs.renameSync(`${real}-weg`, real)
  const second = await open()
  ok('linked vault: restoring finishes', await restoreAll(second.page))
  ok('linked vault: the note holds exactly the typed text', sameText(read(profile, 'Notiz.md'), `${saved}${ADDED}`), JSON.stringify(read(profile, 'Notiz.md')))
}))

// ---- The drive comes back while the note is still open: its text is saved, and nothing newer is overwritten ----
section('mountback', () => withProfile('mountback', { 'Notiz.md': ORIGINAL, 'Andere.md': '# Andere\n' }, async (profile, open) => {
  const { app, page } = await open()
  await openNotiz(page)
  const away = () => { unplug(profile); fs.mkdirSync(profile.vault) }
  const back = () => {
    const left = fs.readdirSync(profile.vault, { recursive: true })
    fs.rmSync(profile.vault, { recursive: true })
    plugIn(profile)
    return left
  }
  let text = ORIGINAL.trimEnd()
  // Before the autosave, around it and after it. The window never gets the focus: the watcher has to notice it.
  for (const delay of [0, 500, 900, 1500]) {
    const typed = ` Nach ${delay}.`
    await type(page, typed)
    text += typed
    await sleep(delay)
    away()
    await sleep(2500)
    const left = back()
    ok(`drive back (${delay} ms): the text is saved`, await soon(() => sameText(read(profile, 'Notiz.md'), text), 'saved', 40_000), JSON.stringify([read(profile, 'Notiz.md'), left]))
    await soon(async () => await page.locator('.external-banner').count() === 0, 'unlocked', 40_000)
  }
  // Another computer wrote the note while the drive was away from here.
  const newer = '# Notiz\n\nGanz neu von einem anderen Gerät.\n'
  await type(page, ' Zuletzt hier.')
  away()
  await sleep(1500)
  fs.writeFileSync(path.join(`${profile.vault}-weg`, 'Notiz.md'), newer)
  back()
  await sleep(4000)
  command(profile, 'close')
  if (await dialogShown(page, 15_000)) await quitKeeping(app, page)
  else ok('newer file: the app closes', await gone(app))
  ok('newer file: its text is still there', read(profile, 'Notiz.md').includes('Ganz neu von einem anderen Gerät.'), read(profile, 'Notiz.md'))
  const everywhere = [...fs.readdirSync(profile.vault).filter((name) => name.endsWith('.md')).map((name) => read(profile, name)), ...batches(profile).map((id) => fs.readFileSync(path.join(profile.userData, 'unsaved', id, 'batch.json'), 'utf8'))]
  ok('newer file: the typed text is kept as well', everywhere.some((content) => content.includes('Zuletzt hier.')))
}))

// ---- Read-only note: retry works, and leaving it keeps the content as a copy ----
section('readonly', () => withProfile('readonly', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  if (process.getuid?.() === 0) { console.log('SKIP read-only section (root ignores file modes)'); return }
  const file = path.join(profile.vault, 'Notiz.md')
  const first = await open()
  await openNotiz(first.page)
  fs.chmodSync(file, 0o444)
  await type(first.page, ADDED)
  command(profile, 'close')
  await asks('read-only note', first, profile)
  const text = await first.page.locator(DIALOG).first().innerText()
  ok('the reason is the write protection', text.includes('Die Datei ist schreibgeschützt.'), text.replace(/\s+/gu, ' '))
  await shoot(first.page, 'dialog-light')
  fs.chmodSync(file, 0o644)
  await button(first.page, DIALOG, 'Erneut versuchen').click()
  ok('a retry that succeeds closes without another question', await gone(first.app))
  ok('the note is saved completely', sameText(read(profile, 'Notiz.md'), EXPECTED), JSON.stringify(read(profile, 'Notiz.md')))
  ok('nothing is left in the store', batches(profile).length === 0)
  const second = await open()
  await sleep(2500)
  ok('the next start offers nothing', await second.page.locator(RECOVERY).count() === 0)
}, { theme: 'light' }))

// ---- The file changed meanwhile: a copy, never an overwrite ----
section('newer', () => withProfile('newer', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const first = await open()
  await openNotiz(first.page)
  unplug(profile)
  await type(first.page, ADDED)
  command(profile, 'close')
  await asks('vault gone', first, profile)
  ok('left without saving', await quitKeeping(first.app, first.page))
  plugIn(profile)
  const newer = `${ORIGINAL}Auf einem anderen Gerät weitergeschrieben.\n`
  fs.writeFileSync(path.join(profile.vault, 'Notiz.md'), newer)
  const second = await open()
  ok('restoring finishes', await restoreAll(second.page))
  ok('the newer file is byte for byte untouched', read(profile, 'Notiz.md') === newer)
  const copy = fs.readdirSync(profile.vault).find((name) => /^Notiz \(wiederhergestellt .*\)\.md$/u.test(name))
  ok('the unsaved text is a copy beside it', Boolean(copy) && sameText(read(profile, copy), EXPECTED), copy)
  ok('the store is empty', batches(profile).length === 0)
}))

// ---- Save a copy elsewhere ----
section('copy', () => withProfile('copy', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const first = await open()
  await openNotiz(first.page)
  unplug(profile)
  await type(first.page, ADDED)
  profile.answerDialogs({})
  command(profile, 'close')
  await asks('vault gone', first, profile)
  await button(first.page, DIALOG, 'Kopie speichern …').click()
  await sleep(1000)
  ok('a cancelled folder choice keeps the dialog', await first.page.locator(DIALOG).count() > 0 && first.app.child.exitCode === null)
  profile.answerDialogs({ open: [profile.downloads] })
  await button(first.page, DIALOG, 'Kopie speichern …').click()
  ok('saving a copy closes the app', await gone(first.app))
  const folder = fs.readdirSync(profile.downloads)[0]
  const copied = folder ? fs.readFileSync(path.join(profile.downloads, folder, 'Notiz.md'), 'utf8') : null
  ok('the copy holds exactly the typed text', sameText(copied, EXPECTED), JSON.stringify(copied))
  ok('the content still waits for the next start', batches(profile).length === 1)
}))

// ---- Handwriting in a text note and on a PDF ----
const inkSection = (name, note, target, companion) => section(name, () => withProfile(name, { [note]: note.endsWith('.pdf') ? makePdf() : ORIGINAL }, async (profile, open) => {
  const strokes = () => { const source = read(profile, companion); return source ? parseFamd(source)?.payload?.ink?.strokes ?? [] : [] }
  const first = await open()
  await openFile(first.page, note.replace(/\.\w+$/u, ''))
  if (note.endsWith('.pdf')) { await waitPdfRendered(first.page); await sleep(1200) }
  await draw(first.page, target)
  ok(`${name}: the first stroke is saved`, await soon(() => strokes().length === 1, 'first stroke'), strokes().length)
  const before = read(profile, companion)
  await draw(first.page, target, 1, () => unplug(profile))
  // The app notices that the file is gone and pauses the note: the stroke just drawn must stay in it.
  await soon(() => first.page.locator('.external-banner.is-deleted').count(), 'paused', 8000)
  await shoot(first.page, `${name}-paused`)
  command(profile, 'close')
  await asks(name, first, profile)
  ok(`${name}: the app can be left`, await quitKeeping(first.app, first.page))
  const stored = batches(profile).flatMap((id) => {
    const directory = path.join(profile.userData, 'unsaved', id)
    return JSON.parse(fs.readFileSync(path.join(directory, 'batch.json'), 'utf8')).items.map((item) => [item.kind, item.path, item.base, item.kind === 'ink' ? JSON.parse(JSON.parse(fs.readFileSync(path.join(directory, item.file), 'utf8')).drawingJson).strokes.length : item.context ? 'context' : 'unsaved'])
  })
  ok(`${name}: the second stroke is stored`, stored.some(([kind, , , strokeCount]) => kind === 'ink' && strokeCount === 2), JSON.stringify(stored))
  plugIn(profile)
  ok(`${name}: the file is still the old one`, read(profile, companion) === before)
  const second = await open()
  ok(`${name}: restoring finishes`, await restoreAll(second.page))
  if (strokes().length !== 2) console.log('diagnostics: vault holds', fs.readdirSync(profile.vault).join(', '), '; stored were', JSON.stringify(stored))
  ok(`${name}: the second stroke is in the file`, await soon(() => strokes().length === 2, 'second stroke', 8000), strokes().length)
  ok(`${name}: the note beside it is complete`, note.endsWith('.pdf') ? fs.readFileSync(path.join(profile.vault, note)).equals(makePdf()) : (read(profile, note) ?? read(profile, companion)).includes('Erster Satz äöü.'))
  ok(`${name}: the store is empty`, batches(profile).length === 0)
  command(profile, 'close')
  ok(`${name}: closing afterwards asks nothing`, await gone(second.app))
  ok(`${name}: both strokes are still there`, strokes().length === 2, strokes().length)
}))
inkSection('ink', 'Notiz.md', '.unified-paper', 'Notiz.famd')
inkSection('pdf', 'Blatt.pdf', '[data-pdf-page="1"]', 'Blatt.famd')

// ---- The save of a stroke hangs, more is drawn, and the app is left without waiting ----
// `hanging`: .md, then what the vault may hold at the next start: the page from before, the page of the save that hung (it went
// through after all), a page of another device (also one that comes between the look at the file and the
// restoring save), no such note, the note under another name. `hanging-pdf`, `hanging-fanote`: only the first of these.
/** The text and the page of `Notiz` both name its handwriting: the second save that a first stroke brings is over. */
const handwritingNamed = (profile) => ['Notiz.md', 'Notiz.famd'].every((file) => read(profile, file)?.includes('<!-- fanotes-ink:'))
const hangingSection = (name, note, target, companion, { variants = [], undo = false } = {}) => section(name, () => withProfile(name, { [note]: note.endsWith('.pdf') ? makePdf() : ORIGINAL }, async (profile, open) => {
  const archive = name === 'hanging-fanote'
  if (archive) await convertFixtureVault(profile.vault)
  const options = process.env.NODE_OPTIONS
  Object.assign(process.env, { FANOTES_TEST_INK_WRITES: '1', NODE_OPTIONS: `${options ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim() })
  const order = path.join(profile.configHome, 'ink-writes.json')
  const strokesOf = async (file) => { const source = await readNoteBytes(profile.vault, file).then((bytes) => bytes?.toString('utf8'), () => null); return source ? parseFamd(source)?.payload?.ink?.strokes?.length ?? 0 : 0 }
  const holds = async (file, want) => { for (const end = Date.now() + 12_000; Date.now() < end; await sleep(200)) if (await strokesOf(file) === want) return true; return false }
  const restored = () => fs.readdirSync(profile.vault).filter((entry) => /wiederhergestellt|Konflikt/u.test(entry))
  const temporaries = () => fs.readdirSync(path.join(profile.vault, '.fanotes'), { recursive: true }).map((entry) => path.join(profile.vault, '.fanotes', String(entry))).filter((file) => file.endsWith('.tmp'))
  /** The page with one more stroke, as another device saves it. */
  const ofOther = (markdown, payload) => serializeFamd(markdown, { ...payload, ink: { ...payload.ink, updatedAt: new Date().toISOString(), strokes: [...payload.ink.strokes, { ...payload.ink.strokes[0], points: payload.ink.strokes[0].points.map((point) => ({ ...point, y: point.y / 2 })) }] } })
  const typed = !note.endsWith('.pdf') && !undo
  try {
    const first = await open()
    if (typed) await openNotiz(first.page); else await openFile(first.page, note.replace(/\.\w+$/u, ''))
    if (note.endsWith('.pdf')) { await waitPdfRendered(first.page); await sleep(1200) }
    await draw(first.page, target)
    if (undo) await draw(first.page, target, 1)
    const saved = undo ? 2 : 1
    ok(`${name}: what was drawn first is saved`, await holds(companion, saved), await strokesOf(companion))
    // Until the save after the first stroke is over: a `.md` names its handwriting then. The other notes show nothing of the kind.
    if (typed && !archive) ok(`${name}: both files name the handwriting`, await soon(() => handwritingNamed(profile), 'the name'))
    else await sleep(2500)
    fs.writeFileSync(order, JSON.stringify({ delay: true, most: 90_000 }))
    await draw(first.page, target, saved)
    // The autosave of this stroke is on its way now, and does not come back.
    await sleep(2000)
    if (undo) for (let step = 0; step < 2; step += 1) { await first.page.keyboard.press('Control+z'); await sleep(300) }
    else await draw(first.page, target, saved + 1)
    if (typed) { await first.page.locator('button[aria-label="Tastatur"]').first().click(); await type(first.page, ADDED) }
    const want = undo ? 1 : 3
    profile.answerDialogs({ message: [1] })
    command(profile, 'close')
    // 12 s until the question; an open archive gets 15 s more to be packed.
    ok(`${name}: after a while FaNotes asks, and it can be left`, await gone(first.app, 40_000))
    ok(`${name}: the save of the page really hung`, fs.existsSync(path.join(profile.configHome, 'ink-held.log')))
    ok(`${name}: the file is still the old one`, await strokesOf(companion) === saved, await strokesOf(companion))
    const held = temporaries()[0]
    const page = held && JSON.parse(fs.readFileSync(held, 'utf8'))
    const [vault, store] = [`${profile.vault}-danach`, path.join(profile.userData, 'unsaved')]
    fs.cpSync(profile.vault, vault, { recursive: true })
    fs.cpSync(store, `${store}-danach`, { recursive: true })
    fs.rmSync(order)
    profile.answerDialogs({})
    for (const now of ['before', ...variants]) {
      if (now !== 'before') {
        fs.rmSync(profile.vault, { recursive: true })
        fs.cpSync(vault, profile.vault, { recursive: true })
        fs.rmSync(store, { recursive: true, force: true })
        fs.cpSync(`${store}-danach`, store, { recursive: true })
        const file = path.join(profile.vault, companion)
        const { markdown, payload } = parseFamd(fs.readFileSync(file, 'utf8'))
        if (now === 'through') fs.writeFileSync(file, serializeFamd(markdown, { ...payload, ink: page }))
        if (now === 'other') fs.writeFileSync(file, ofOther(markdown, payload))
        if (now === 'deleted') for (const gonePath of [note, companion]) fs.rmSync(path.join(profile.vault, gonePath))
        if (now === 'renamed') for (const old of [note, companion]) fs.renameSync(path.join(profile.vault, old), path.join(profile.vault, old.replace('Notiz', 'Umbenannt')))
      }
      const say = `${name}, ${{ before: 'the note as it was', through: 'the hanging save went through after all', other: 'another device wrote on the page', deleted: 'the note is gone', renamed: 'the note has another name', meanwhile: 'another device writes while it is restored' }[now]}`
      const [before, other] = [companion, 'Umbenannt.famd'].map((entry) => read(profile, entry))
      const next = await open()
      if (now === 'meanwhile') {
        fs.writeFileSync(order, JSON.stringify({ delay: true, most: 90_000 }))
        const known = new Set(temporaries())
        const done = restoreAll(next.page)
        // The file was looked at; the first write of the page waits, before the save reads the file again.
        ok(`${say}: the restoring save is under way`, await soon(() => temporaries().some((file) => !known.has(file)), 'the held write'))
        const { markdown, payload } = parseFamd(read(profile, companion))
        fs.writeFileSync(path.join(profile.vault, companion), ofOther(markdown, payload))
        fs.rmSync(order)
        ok(`${say}: restoring finishes`, await done)
        ok(`${say}: its stroke and all of the note's own are on the page`, await holds(companion, want + 1), `${await strokesOf(companion)} of ${want + 1}`)
      } else ok(`${say}: restoring finishes`, await restoreAll(next.page))
      if (now === 'meanwhile') ok(`${say}: no second note is made`, restored().length === 0, restored().join())
      else if (now === 'before') {
        ok(`${say}: every stroke is on its page`, await holds(companion, want), `${await strokesOf(companion)} of ${want}`)
        ok(`${say}: no second note is made`, restored().length === 0, restored().join())
        const text = typed ? await readNoteText(profile.vault, 'Notiz.md') : ''
        if (typed) ok(`${say}: the typed words are there`, text.replace(/<!-- fanotes-ink:[^>]*-->|\n/gu, '') === EXPECTED.replace(/\n/gu, ''), JSON.stringify(text))
      } else {
        const copy = restored().find((entry) => entry.endsWith('.famd'))
        ok(`${say}: every stroke is in one copy beside it`, Boolean(copy) && await holds(copy, want) && restored().filter((entry) => entry.endsWith('.famd')).length === 1, `${restored().join()}: ${copy ? await strokesOf(copy) : 0} of ${want}`)
        ok(`${say}: the typed words are in the copy`, Boolean(copy) && read(profile, copy.replace(/famd$/u, 'md')).includes(ADDED))
        ok(`${say}: ${before === null ? 'it is not made again' : 'its page is not touched'}`, read(profile, companion) === before && read(profile, 'Umbenannt.famd') === other)
      }
      ok(`${say}: the store is empty`, batches(profile).length === 0)
      command(profile, 'close')
      ok(`${say}: closing afterwards asks nothing`, await gone(next.app, 25_000))
      ok(`${say}: closing keeps nothing for later`, batches(profile).length === 0)
    }
  } finally {
    delete process.env.FANOTES_TEST_INK_WRITES
    if (options === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = options
  }
}, name === 'hanging-fanote' ? { experimentalFanoteFormat: true } : {}))
hangingSection('hanging', 'Notiz.md', '.unified-paper', 'Notiz.famd', { variants: ['through', 'other', 'meanwhile', 'deleted', 'renamed'] })
hangingSection('hanging-pdf', 'Blatt.pdf', '[data-pdf-page="1"]', 'Blatt.famd')
hangingSection('hanging-fanote', 'Notiz.md', '.unified-paper', 'Notiz.famd')
hangingSection('hanging-undo', 'Notiz.md', '.unified-paper', 'Notiz.famd', { undo: true })

// Only words are typed, and the write of the handwriting file that goes with every save of the text hangs. The text does not wait for it.
// `hanging-text-early`: the write that hangs is the one right after the first stroke, which names the handwriting in both files.
// Words typed after that wait for it. The app keeps them, and the next start puts note, words and stroke into a copy beside it.
for (const early of [false, true]) section(early ? 'hanging-text-early' : 'hanging-text', () => withProfile('hanging-text', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const options = process.env.NODE_OPTIONS
  Object.assign(process.env, { FANOTES_TEST_INK_WRITES: '1', NODE_OPTIONS: `${options ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim() })
  const order = path.join(profile.configHome, 'ink-writes.json')
  const say = early ? 'hanging-text-early' : 'hanging-text'
  const strokes = (page = 'Notiz.famd') => { const source = read(profile, page); return source ? parseFamd(source).payload?.ink?.strokes?.length ?? 0 : 0 }
  try {
    const first = await open()
    await openNotiz(first.page)
    await draw(first.page, '.unified-paper')
    ok(`${say}: the stroke is saved`, await soon(() => strokes() === 1, 'the stroke'), strokes())
    if (!early) ok(`${say}: both files name the handwriting`, await soon(() => handwritingNamed(profile), 'the name'))
    fs.writeFileSync(order, JSON.stringify({ delay: true, most: 90_000 }))
    if (early) ok(`${say}: the write that names the handwriting hangs`, await soon(() => fs.existsSync(path.join(profile.configHome, 'ink-held.log')), 'the write'))
    await first.page.locator('button[aria-label="Tastatur"]').first().click()
    await type(first.page, ADDED)
    if (!early) ok('hanging-text: the words are in the note while the write of its handwriting hangs', await soon(() => read(profile, 'Notiz.md')?.includes(ADDED), 'the words', 8000))
    profile.answerDialogs({ message: [1] })
    command(profile, 'close')
    ok(`${say}: after a while FaNotes asks, and it can be left`, await gone(first.app, 40_000))
    ok(`${say}: the write of its handwriting really hung`, fs.existsSync(path.join(profile.configHome, 'ink-held.log')))
    if (!early) ok('hanging-text: the words and the stroke are in the note', read(profile, 'Notiz.md').includes(ADDED) && strokes() === 1, strokes())
    fs.rmSync(order)
    profile.answerDialogs({})
    const next = await open()
    if (batches(profile).length) ok(`${say}: restoring finishes`, await restoreAll(next.page))
    if (early) {
      const copies = fs.readdirSync(profile.vault).filter((entry) => /wiederhergestellt|Konflikt/u.test(entry)).sort()
      const [page, text] = copies
      ok(`${say}: one copy beside the note, its text and its page`, copies.length === 2 && page.endsWith('.famd') && text === page.replace(/famd$/u, 'md'), copies.join())
      ok(`${say}: every word is in the copy once, in both files`, copies.length === 2 && copies.every((file) => read(profile, file).split(ADDED).length === 2 && read(profile, file).startsWith(ORIGINAL.trimEnd())), copies.map((file) => JSON.stringify(read(profile, file).slice(0, 200))).join())
      ok(`${say}: the stroke is in the copy`, Boolean(page) && strokes(page) === 1)
      ok(`${say}: the note itself is as it was, with its stroke`, read(profile, 'Notiz.md').startsWith(ORIGINAL.trimEnd()) && !read(profile, 'Notiz.md').includes(ADDED) && strokes() === 1, strokes())
      ok(`${say}: nothing is left to restore`, batches(profile).length === 0)
    } else ok('hanging-text: the words are in the note once, the stroke is there, no second note', read(profile, 'Notiz.md').split(ADDED).length === 2 && strokes() === 1 && !fs.readdirSync(profile.vault).some((entry) => /wiederhergestellt|Konflikt/u.test(entry)), fs.readdirSync(profile.vault).join(' '))
    command(profile, 'close')
    ok(`${say}: closing afterwards asks nothing`, await gone(next.app, 25_000))
  } finally {
    delete process.env.FANOTES_TEST_INK_WRITES
    if (options === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = options
  }
}))

// ---- The note's file goes away while the pen is on the sheet ----
section('midstroke', () => withProfile('midstroke', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const { app, page } = await open()
  await openNotiz(page)
  await draw(page, '.unified-paper')
  ok('mid-stroke: the first stroke is saved', await soon(() => read(profile, 'Notiz.famd'), 'first stroke'))
  await sleep(1500)
  await draw(page, '.unified-paper', 1, () => {}, async () => {
    for (const name of ['Notiz.md', 'Notiz.famd']) fs.renameSync(path.join(profile.vault, name), path.join(profile.home, name))
    // The folder watcher can miss a file that goes away right after the app's own save; coming back to the window looks again.
    await sleep(1000)
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    ok('mid-stroke: the pen is put away while it draws', await soon(async () => !await page.locator('.lw-drawing-board.is-input-active').count(), 'pen away'))
  })
  command(profile, 'close')
  await asks('mid-stroke', { app, page }, profile)
  const strokes = batches(profile).flatMap((id) => {
    const directory = path.join(profile.userData, 'unsaved', id)
    return JSON.parse(fs.readFileSync(path.join(directory, 'batch.json'), 'utf8')).items.filter((item) => item.kind === 'ink')
      .map((item) => JSON.parse(JSON.parse(fs.readFileSync(path.join(directory, item.file), 'utf8')).drawingJson).strokes.map((stroke) => stroke.points.length))
  })
  ok('mid-stroke: what was drawn until then is kept', strokes.length === 1 && strokes[0].length === 2 && strokes[0][1] >= 5, JSON.stringify(strokes))
  ok('mid-stroke: the app can be left', await quitKeeping(app, page))
}))

// ---- .fanote archive ----
section('fanote', () => withProfile('fanote', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  await convertFixtureVault(profile.vault)
  const first = await open()
  await openNotiz(first.page)
  await sleep(1500)
  unplug(profile)
  await type(first.page, ADDED)
  command(profile, 'close')
  await asks('.fanote', first, profile)
  ok('.fanote: the app can be left', await quitKeeping(first.app, first.page))
  plugIn(profile)
  const second = await open()
  ok('.fanote: restoring finishes', await restoreAll(second.page))
  command(profile, 'close')
  ok('.fanote: closing afterwards asks nothing', await gone(second.app, 25_000))
  const saved = await readNoteText(profile.vault, 'Notiz.md')
  ok('.fanote: the archive holds exactly the typed text', sameText(saved, EXPECTED), JSON.stringify(saved))
}, { experimentalFanoteFormat: true }))

// ---- Story (writing mode) ----
section('story', () => withProfile('story', { 'Deutsch/Notiz.md': ORIGINAL }, async (profile, open) => {
  const directory = path.join(profile.vault, 'Deutsch', 'Neue Geschichte.story')
  const scenes = () => { try { return fs.readdirSync(path.join(directory, 'scenes')).map((name) => fs.readFileSync(path.join(directory, 'scenes', name), 'utf8')).join('\n') } catch { return '' } }
  const first = await open()
  const folder = first.page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first()
  await folder.hover()
  await folder.locator('button[aria-haspopup="menu"]').click({ force: true })
  await first.page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click()
  await first.page.locator('.wm-page').first().waitFor({ timeout: 60_000 })
  await sleep(800)
  await first.page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
  await first.page.keyboard.type('Erster Absatz.')
  ok('story: the first paragraph is saved', await soon(() => scenes().includes('Erster Absatz.'), 'scene saved'))
  unplug(profile)
  await first.page.keyboard.press('Enter')
  await first.page.keyboard.type('Zweiter Absatz äöü.')
  command(profile, 'close')
  await asks('story', first, profile)
  ok('story: the dialog names the story', (await first.page.locator(DIALOG).first().innerText()).includes('Neue Geschichte'))
  ok('story: the app can be left', await quitKeeping(first.app, first.page))
  plugIn(profile)
  ok('story: the scene is still the old one', !scenes().includes('Zweiter Absatz'))
  const second = await open()
  ok('story: restoring finishes', await restoreAll(second.page))
  ok('story: both paragraphs are in the scene file', await soon(() => scenes().includes('Erster Absatz.') && scenes().includes('Zweiter Absatz äöü.'), 'scene restored', 8000))
  ok('story: the store is empty', batches(profile).length === 0)
}, { storiesEnabled: true }))

// ---- The OS ends the session: no dialog, no hang, nothing lost ----
for (const route of ['sigterm', 'session-end']) section(route, () => withProfile(route, { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const end = (app) => (route === 'sigterm' ? process.kill(mainPid(app), 'SIGTERM') : command(profile, 'session-end'))
  const saved = await open()
  await openNotiz(saved.page)
  await type(saved.page, ADDED)
  end(saved.app)
  ok(`${route}: a vault that works is saved and the app ends`, await gone(saved.app, 9000))
  ok(`${route}: the text is on disk`, sameText(read(profile, 'Notiz.md'), EXPECTED), JSON.stringify(read(profile, 'Notiz.md')))
  ok(`${route}: nothing was stored for later`, batches(profile).length === 0)

  fs.writeFileSync(path.join(profile.vault, 'Notiz.md'), ORIGINAL)
  const first = await open()
  await openNotiz(first.page)
  unplug(profile)
  await type(first.page, ADDED)
  end(first.app)
  const took = await gone(first.app, 9000)
  ok(`${route}: with the vault gone the app still ends by itself`, took, `${took} ms`)
  ok(`${route}: the content is stored`, batches(profile).length === 1)
  plugIn(profile)
  const second = await open()
  ok(`${route}: restoring finishes`, await restoreAll(second.page))
  ok(`${route}: the note holds exactly the typed text`, sameText(read(profile, 'Notiz.md'), EXPECTED), JSON.stringify(read(profile, 'Notiz.md')))

  // The question is already on screen when the session ends.
  unplug(profile)
  await type(second.page, ' Noch etwas.')
  command(profile, 'close')
  await dialogShown(second.page)
  end(second.app)
  ok(`${route}: an open dialog does not hold up the end`, await gone(second.app, 9000))
  const kept = batches(profile)
  ok(`${route}: its content is stored`, kept.length === 1, `${kept.length} batches: ${JSON.stringify(kept.map((id) => storedItems(profile, id)))}`)
  // A new, almost empty folder in its place would hide the real vault once the drive is back.
  ok(`${route}: the missing vault folder is not created again`, !fs.existsSync(profile.vault), fs.existsSync(profile.vault) ? fs.readdirSync(profile.vault).join(', ') : '')
}))

// ---- A window that hangs ----
section('hung', () => withProfile('hung', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const hang = async (page) => { void page.evaluate(() => { setTimeout(() => { for (;;) { /* hung */ } }, 50) }).catch(() => {}); await sleep(600) }
  const file = path.join(profile.vault, 'Notiz.md')
  const TYPED = `${EXPECTED} Danach.`
  const first = await open()
  await openNotiz(first.page)
  unplug(profile)
  await type(first.page, ADDED)
  // The tab is paused because its file is gone; its text goes to the main process a second after the last key.
  await first.page.locator('.external-banner.is-deleted').first().waitFor({ timeout: 20_000 })
  // Keys pressed now wait for the locked note: they are in no tab yet, and belong to the text all the same.
  await first.page.keyboard.type(' Danach.')
  await sleep(2500)
  await hang(first.page)
  process.kill(mainPid(first.app), 'SIGTERM')
  const took = await gone(first.app, 9000)
  ok('hung window: a session end still ends the app', took, `${took} ms`)
  ok('hung window: the text of the paused tab is stored', batches(profile).length === 1)
  plugIn(profile)
  const second = await open()
  ok('hung window: restoring finishes', await restoreAll(second.page))
  ok('hung window: the note holds exactly the typed text', sameText(read(profile, 'Notiz.md'), TYPED), JSON.stringify(read(profile, 'Notiz.md')))

  // X on a hung window whose autosave failed before: the native question comes after its 12 s, and the app can be left.
  if (process.getuid?.() === 0) return
  fs.chmodSync(file, 0o444)
  await type(second.page, ' Und mehr.')
  await second.page.locator('.toast.error').first().waitFor({ timeout: 20_000 })
  await hang(second.page)
  profile.answerDialogs({ message: [1] })
  command(profile, 'close')
  ok('hung window: X asks natively after a while and the app can be left', await gone(second.app, 25_000))
  fs.chmodSync(file, 0o644)
  ok('hung window: the last failed save is stored', batches(profile).length === 1)
  const third = await open()
  ok('hung window: restoring finishes again', await restoreAll(third.page))
  // Nobody can say any more what the note held before that edit, so it comes back as a copy.
  const copy = fs.readdirSync(profile.vault).find((name) => /wiederhergestellt/u.test(name))
  ok('hung window: that text is a copy beside the untouched note', Boolean(copy) && sameText(read(profile, copy), `${TYPED} Und mehr.`) && sameText(read(profile, 'Notiz.md'), TYPED), copy ? JSON.stringify(read(profile, copy)) : 'no copy')
}))

// ---- Restart into an update ----
section('update', () => withProfile('update', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  process.env.FANOTES_TEST_UPDATER = path.join(profile.temporary, 'install.txt')
  try {
    const first = await open()
    await openNotiz(first.page)
    unplug(profile)
    await type(first.page, ADDED)
    await first.page.evaluate(() => window.fanotes.installUpdate())
    await asks('update', first, profile)
    ok('update: nothing is installed before the answer', !fs.existsSync(process.env.FANOTES_TEST_UPDATER))
    await first.page.locator(DIALOG).first().getByRole('button', { name: 'Abbrechen' }).last().click()
    command(profile, 'close')
    await dialogShown(first.page)
    await first.page.locator(DIALOG).first().getByRole('button', { name: 'Abbrechen' }).last().click()
    ok('update: cancel installs nothing', !fs.existsSync(process.env.FANOTES_TEST_UPDATER) && first.app.child.exitCode === null)
    await first.page.evaluate(() => window.fanotes.installUpdate())
    await dialogShown(first.page)
    ok('update: leaving without saving ends the app', await quitKeeping(first.app, first.page))
    ok('update: the new version is installed and started', fs.existsSync(process.env.FANOTES_TEST_UPDATER) && fs.readFileSync(process.env.FANOTES_TEST_UPDATER, 'utf8') === 'relaunch\n')
    ok('update: the content waits for it', batches(profile).length === 1)
  } finally { delete process.env.FANOTES_TEST_UPDATER }
}))

// ---- One of several windows: the subject book in its own window ----
section('popout', () => withProfile('popout', { 'Mathe/Buch.pdf': makePdf(), 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const first = await open()
  await first.page.evaluate(() => window.fanotes.writeSubjectBooks([{ subjectPath: 'Mathe', bookPath: 'Mathe/Buch.pdf', lastPage: 1 }]))
  await first.page.evaluate(() => window.fanotes.openSubjectBookPopout('Mathe/Buch.pdf'))
  const popout = await until(() => first.browser.contexts().flatMap((context) => context.pages()).find((page) => !page.isClosed() && page.url().includes('#subject-book=')), 'pop-out window', 20_000)
  await waitPdfRendered(popout)
  await sleep(1200)
  const stroke = async (row = 0) => {
    if (!await popout.locator('.lw-drawing-board.is-input-active').count()) await popout.locator('button[title="Notizen im Buch"]').click()
    await popout.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
    await sleep(800)
    const box = await popout.locator('[data-pdf-page="1"]').first().boundingBox()
    const y = box.y + 160 + row * 60
    await popout.mouse.move(box.x + box.width * 0.3, y)
    await popout.mouse.down()
    for (let step = 1; step <= 10; step += 1) await popout.mouse.move(box.x + box.width * (0.3 + step * 0.03), y + (step % 3))
    await popout.mouse.up()
  }
  const strokes = () => { const source = read(profile, 'Mathe/Buch.famd'); return source ? parseFamd(source)?.payload?.ink?.strokes?.length ?? 0 : 0 }
  await stroke()
  ok('pop-out: a stroke is saved', await soon(() => strokes() === 1, 'pop-out stroke'), strokes())
  unplug(profile)
  await stroke(1)
  await popout.evaluate(() => { window.fanotes.requestClose() })
  ok('pop-out: closing it asks in its own window', await dialogShown(popout))
  ok('pop-out: the main window shows no dialog', await first.page.locator(DIALOG).count() === 0)
  await button(popout, DIALOG, 'Ohne Speichern schliessen').click().catch(() => {})
  ok('pop-out: it closes, the app stays', await soon(() => popout.isClosed(), 'pop-out closed', 8000) && first.app.child.exitCode === null)
  command(profile, 'close')
  ok('pop-out: the main window closes without a question', await gone(first.app))
  plugIn(profile)
  const second = await open()
  ok('pop-out: the next start restores the ink', await restoreAll(second.page) && await soon(() => strokes() === 2, 'ink restored', 8000), strokes())
}))

// ---- A live-shared note (two profiles, local fanotes-site) ----
section('live', async () => {
  const alice = createProfile('quit-live-a-')
  const bob = createProfile('quit-live-b-')
  fs.writeFileSync(path.join(alice.vault, 'Gemeinsam.md'), ORIGINAL)
  const site = await startSite(alice.temporary)
  const apps = []
  const open = async (profile) => { const session = await start(profile, [NO_REAL_SYNC_HOST]); apps.push(session); await routeSyncTo(session.page, site); await dismissNotices(session.page); return session }
  const openSync = async (page) => {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  }
  const register = async (page, name) => {
    await openSync(page)
    await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill(name)
    for (const index of [0, 1]) await form.locator('input[type=password]').nth(index).fill('correct horse battery staple')
    await form.locator('button[type=submit]').click()
    await until(() => page.locator('#settings-sync-account .sync-account-name').first().innerText().then((value) => value === name, () => false), `${name} signed in`, 120_000)
    await page.keyboard.press('Escape')
    await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 8000 })
  }
  try {
    const a = await open(alice)
    const b = await open(bob)
    await Promise.all([register(a.page, 'alice.quit'), register(b.page, 'bob.quit')])
    await a.page.locator('.file-tree__row', { hasText: 'Gemeinsam' }).first().click({ button: 'right' })
    const shareItem = a.page.locator('[role=menuitem]', { hasText: 'Mit FaNotes-Benutzer teilen' }).first()
    if (!await shareItem.isVisible()) await a.page.getByRole('menuitem', { name: 'Teilen', exact: true }).click()
    await shareItem.click()
    await a.page.locator('.share-user-dialog input[type=text]').fill('bob.quit')
    await a.page.locator('.share-user-status strong', { hasText: 'bob.quit' }).waitFor({ timeout: 20_000 })
    await a.page.locator('.share-user-dialog label', { hasText: 'Bearbeiten' }).locator('input').check()
    await a.page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
    await a.page.locator('.share-user-list li', { hasText: 'bob.quit' }).first().waitFor({ timeout: 20_000 })
    await until(async () => {
      await b.page.keyboard.press('Control+p')
      // The list loads when it is first opened: keys typed before that are lost, and Enter would run its first command.
      await b.page.locator('.command-palette input').fill('Jetzt synchronisieren')
      await b.page.locator('.command-palette button.selected', { hasText: 'Jetzt synchronisieren' }).waitFor({ timeout: 10_000 })
      await b.page.keyboard.press('Enter')
      await sleep(1200)
      const head = b.page.locator('.shared-with-me__head').first()
      if (await head.count() && (await head.getAttribute('aria-expanded')) !== 'true') await head.click()
      return b.page.locator('.shared-with-me__request').count()
    }, 'bob sees the share', 60_000, 200)
    await b.page.locator('.shared-with-me__request button', { hasText: 'Annehmen' }).first().click()
    const relative = await until(() => vaultFiles(bob.vault).find((name) => path.basename(name) === 'Gemeinsam.md'), 'accepted note on disk', 60_000)
    await b.page.locator('.shared-with-me__item').first().click()
    const row = b.page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Gemeinsam' }).first()
    for (const folder of relative.split('/').slice(0, -1)) {
      if (await row.isVisible()) break
      await b.page.locator('.file-tree__row[data-kind="folder"]', { hasText: folder }).last().click()
      await row.waitFor({ state: 'visible', timeout: 2500 }).catch(() => {})
    }
    await row.click()
    await until(() => b.page.locator('.cm-content').first().textContent().then((value) => value.includes('Erster Satz')), 'shared note shown', 20_000)
    await until(() => b.page.evaluate(() => document.querySelector('.cm-content')?.getAttribute('contenteditable') === 'true'), 'live note ready', 30_000)
    await sleep(1500)
    unplug(bob)
    await type(b.page, ADDED)
    command(bob, 'close')
    await asks('live-shared', b, bob)
    ok('live-shared: the app can be left', await quitKeeping(b.app, b.page))
    ok('live-shared: the content is stored', batches(bob).length === 1)
    plugIn(bob)
    const again = await open(bob)
    // The server may hand the text back first; then there is nothing left to offer.
    const offered = await again.page.locator(RECOVERY).first().waitFor({ state: 'visible', timeout: 12_000 }).then(() => true, () => false)
    if (offered) ok('live-shared: restoring finishes', await restoreAll(again.page))
    ok('live-shared: the text is on disk exactly once', await soon(() => sameText(read(bob, relative), EXPECTED), 'live text', 20_000), JSON.stringify(read(bob, relative)))
    command(bob, 'close')
    ok('live-shared: closing afterwards asks nothing', await gone(again.app))
    ok('live-shared: the text is still complete', sameText(read(bob, relative), EXPECTED), JSON.stringify(read(bob, relative)))
    const aliceText = fs.readFileSync(path.join(alice.vault, 'Gemeinsam.md'), 'utf8')
    ok('live-shared: alice loses nothing', aliceText.startsWith(ORIGINAL.trimEnd()))
    // The edit reached her through the live session as well: once, like on bob's side (it stood there twice, CI 2026-12-14).
    ok('live-shared: alice has the sentence at most once', aliceText.split(ADDED).length <= 2, JSON.stringify(aliceText))
  } catch (error) {
    if (shots) for (const [index, { page }] of apps.entries()) await page.screenshot({ path: path.join(shots, `live-failure-${index}.png`) }).catch(() => {})
    throw error
  } finally {
    for (const { app, browser } of apps) await stop(app, browser)
    await site.stop()
    alice.dispose()
    bob.dispose()
  }
})

// ---- The normal case stays silent ----
section('normal', () => withProfile('normal', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const first = await open()
  await openNotiz(first.page)
  let asked = false
  const watch = setInterval(() => { void first.page.locator(DIALOG).count().then((value) => { asked ||= value > 0 }).catch(() => {}) }, 60)
  await type(first.page, ADDED)
  command(profile, 'close')
  ok('normal close: the app ends', await gone(first.app))
  clearInterval(watch)
  ok('normal close: no dialog, everything on disk, nothing stored', !asked && sameText(read(profile, 'Notiz.md'), EXPECTED) && batches(profile).length === 0)
  const second = await open()
  await openNotiz(second.page)
  await sleep(1500)
  unplug(profile)
  command(profile, 'close')
  ok('a note that was only read closes without a question even with the vault gone', await gone(second.app))
  ok('nothing is stored then', batches(profile).length === 0)
}))

section('normal-ink', () => withProfile('normal-ink', { 'Notiz.md': ORIGINAL }, async (profile, open) => {
  const strokes = () => { const source = read(profile, 'Notiz.famd'); return source ? parseFamd(source)?.payload?.ink?.strokes?.length ?? 0 : 0 }
  const { app, page } = await open()
  await openNotiz(page)
  for (const row of [0, 1]) await draw(page, '.unified-paper', row)
  command(profile, 'close')
  const took = await gone(app)
  ok('normal close right after a stroke: the app ends', took, `${took} ms`)
  ok('normal close right after a stroke: it is saved, nothing is stored', strokes() === 2 && batches(profile).length === 0, `${strokes()} of 2, ${batches(profile).length} stored`)
}))

let broken = 0
for (const { name, run } of sections) {
  if (only.size && !only.has(name)) continue
  console.log(`== ${name}`)
  try { await run() } catch (error) { broken += 1; ok(`section ${name} ran to its end`, false, error?.stack ?? error) }
}
console.log(`quit-save-failed: ${count() - failed()}/${count()} passed${broken ? `, ${broken} section(s) aborted` : ''} (${os.platform()}, ${path.basename(root)})`)
process.exit(failed() ? 1 : 0)
