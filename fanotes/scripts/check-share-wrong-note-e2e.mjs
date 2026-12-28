// The real desktop app (Electron under Xvfb, temp profile, synthetic vault, fanotes-site run locally): a live link of a
// converted note never publishes another note that gets its old name, the settings say when a share is paused, and the
// link goes on once the shared note is back. A full handwritten page goes out with all its strokes, a damaged one is not
// sent, and "Ordner duplizieren" gives every copied note an identity of its own. The rule itself, with every other case: check-share-wrong-note.mjs.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && node scripts/check-share-wrong-note-e2e.mjs
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_000, previewIdleMs: 600_000 })
const { ok, failed } = createReporter()
const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const { peekFanote, readFanoteFile } = require('../electron/fanote-store.cjs')
/** Synthetic handwriting; from 8,000 points on the main process hands the points over apart from the drawing. */
const strokes = (count, points) => Array.from({ length: count }, (_, index) => ({
  id: `s${index}`, color: '#20222b', width: 3, points: Array.from({ length: points }, (_, at) => ({ x: ((index * 7 + at) % 900) / 1000, y: ((index * 13 + at * 3) % 900) / 1000, pressure: 0.5 })),
}))
const now = '2026-03-01T10:00:00.000Z'
const inkPage = (list) => famd.serializeFamd('', { updatedAt: now, ink: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, strokes: list, createdAt: now, updatedAt: now } })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'wrong-note-'))
const site = await startSite(base)
const profile = createProfile('wn-', { experimentalFanoteFormat: true })
const at = (name) => path.join(profile.vault, 'Mathe', name)
const inVault = () => fs.readdirSync(path.join(profile.vault, 'Mathe')).sort()
fs.mkdirSync(path.join(profile.vault, 'Mathe'), { recursive: true })
fs.writeFileSync(at('X.md'), '# Vektoren\n\nSkalarprodukt\nKreuzprodukt\nBetrag\n')
fs.writeFileSync(at('Andere.md'), '# Andere\n\nText\n')
fs.writeFileSync(at('Voll.md'), '# Voll\n\n<!-- fanotes-ink:synthetic-ink -->\n')
fs.writeFileSync(at('Voll.famd'), inkPage(strokes(900, 80)))
profile.answerDialogs({ message: [0] })
/** What the server holds for a link, from its file: asking as often as this check looks would run into the server's limit. */
const stored = (id) => { try { return JSON.parse(fs.readFileSync(path.join(site.data, 'shares', `${id}.json`), 'utf8')) } catch { return null } }
/** Every text the page of the link ever showed. */
const seen = []
let shareId = ''
const look = async () => {
  if (!shareId) return ''
  const text = (stored(shareId)?.notes ?? []).map((note) => note.content).join('\n')
  if (text && text !== seen.at(-1)) seen.push(text)
  return text
}
const watch = setInterval(() => { void look() }, 200)
let app = null
try {
  const front = await startSyncFront(site, base)
  app = launch(profile, front.args)
  let { page } = await connect(app)
  await dismissNotices(page)
  await until(() => fs.existsSync(at('X.fanote')) && fs.existsSync(at('Andere.fanote')) && fs.existsSync(at('Voll.fanote')), 'the notes are converted', 90_000)
  const row = (name, kind) => page.locator(`.file-tree__row${kind ? `[data-kind="${kind}"]` : ''}`, { hasText: name }).first()
  if (!await row('Andere').isVisible().catch(() => false)) await row('Mathe', 'folder').click()
  await row('X').waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('.file-tree__row', { hasText: /^\s*X\s*$/u }).first().click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: /^\s*Live/u }).first().click()
  const settings = () => page.evaluate(() => window.fanotes.bootstrap().then((data) => JSON.parse(data.settings.shareRecent || '{"shares":[]}').shares))
  await until(async () => { shareId = (await settings())[0]?.id ?? ''; return Boolean(shareId) }, 'the live link', 20_000)
  for (let count = 0; count < 3; count += 1) { await page.keyboard.press('Escape'); await sleep(150) }
  ok('the link shows the shared note', (await look()).includes('Skalarprodukt'))
  ok('the share remembers its archive', (await settings())[0].source?.archive === 'Mathe/X.fanote', JSON.stringify((await settings())[0].source))

  /** Typing in another note is what sends every live link. */
  const typeElsewhere = async (text) => {
    await row('Andere').click()
    const editor = page.locator('.cm-content').first()
    await editor.waitFor({ state: 'visible', timeout: 15_000 })
    await editor.click()
    await page.keyboard.press('Control+End')
    await page.keyboard.type(text)
    await sleep(4_500)
  }
  const pausedLine = async () => {
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav nav button[aria-label="Teilen"]').first().click()
    await sleep(1_500)
    const line = await page.locator('[data-share-paused]').first().innerText({ timeout: 1_000 }).catch(() => '')
    for (let count = 0; count < 2; count += 1) { await page.keyboard.press('Escape'); await sleep(200) }
    await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5_000 }).catch(() => undefined)
    return line
  }

  // The reported case: another X.md arrives; the converter gives it a conflict name.
  fs.writeFileSync(at('X.md'), '# Tagebuch\n\nGEHEIM eins\n')
  await typeElsewhere(' eins')
  await until(() => !fs.existsSync(at('X.md')), 'the other note is converted', 60_000).catch(() => undefined)
  await typeElsewhere(' zwei')
  ok('another X.md arrived: nothing of it was ever on the page', seen.every((text) => !text.includes('GEHEIM')), inVault().join())

  // The shared note gets another name outside the app, another one takes its name.
  fs.renameSync(at('X.fanote'), at('Umbenannt.fanote'))
  await sleep(2_500)
  fs.writeFileSync(at('X.md'), '# Tagebuch\n\nGEHEIM zwei\n')
  await typeElsewhere(' drei')
  await until(() => fs.existsSync(at('X.fanote')), 'the new note took the name', 60_000).catch(() => undefined)
  await typeElsewhere(' vier')
  ok('another note took the name: nothing of it was ever on the page', seen.every((text) => !text.includes('GEHEIM')) && (await look()).includes('Skalarprodukt'), inVault().join())
  const line = await pausedLine()
  ok('the settings say that the share is paused', line.startsWith('Wird nicht aktualisiert'), line)

  // The shared note comes back under its name.
  fs.renameSync(at('X.fanote'), at('Tagebuch.fanote'))
  await sleep(1_500)
  fs.renameSync(at('Umbenannt.fanote'), at('X.fanote'))
  await sleep(3_500)
  await typeElsewhere(' fuenf')
  const after = await pausedLine()
  ok('the note is back: the share is no longer paused', after === '', after)
  ok('and still nothing of the other notes was on the page', seen.length > 0 && seen.every((text) => !text.includes('GEHEIM')))

  // Written without a connection: it goes out when the connection is back, with nothing typed or saved then.
  await page.context().setOffline(true)
  await page.locator('.file-tree__row', { hasText: /^\s*X\s*$/u }).first().click()
  await page.locator('.cm-content', { hasText: 'Skalarprodukt' }).first().waitFor({ state: 'visible', timeout: 15_000 })
  await page.locator('.cm-content').first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' ohneNetz')
  await until(async () => (await settings())[0].unsent === true, 'the edit is owed', 20_000).catch(() => undefined)
  ok('written offline: the page is as before, the link itself is fine and owes the edit', (await settings())[0].unsent === true && !(await look()).includes('ohneNetz') && !(await settings())[0].paused, JSON.stringify((await settings())[0].paused))
  await page.context().setOffline(false)
  await until(async () => (await look()).includes('ohneNetz'), 'the edit arrives', 30_000).catch(() => undefined)
  ok('back online: it arrives by itself', (await look()).includes('ohneNetz'))
  // The mark goes a moment later, with the next save of the settings.
  await until(async () => !(await settings())[0].unsent, 'the mark goes', 10_000).catch(() => undefined)
  ok('back online: nothing is owed any more', !(await settings())[0].unsent)

  // The book's own window stays open while the shared note is renamed, and saves its old copy of the settings.
  await page.evaluate(() => window.fanotes.openSubjectBookPopout('Mathe/Buch.pdf'))
  let book = null
  await until(async () => { book = page.context().pages().find((item) => item.url().includes('#subject-book=')) ?? null; return book && book.evaluate(() => document.documentElement.dataset.window === 'subject-book').catch(() => false) }, 'the book window', 20_000)
  ok('the window of a book does not run the app', await book.locator('.file-tree').count() === 0)
  const old = await book.evaluate(() => window.fanotes.bootstrap().then((data) => data.settings))
  await page.bringToFront()
  await page.locator('.file-tree__row', { hasText: /^\s*X\s*$/u }).first().click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Umbenennen' }).click()
  await page.locator('.file-tree__rename-input').fill('Vektorplan')
  await page.keyboard.press('Enter')
  await until(async () => fs.existsSync(at('Vektorplan.fanote')) && (await settings())[0].source?.archive === 'Mathe/Vektorplan.fanote', 'the renamed link', 20_000)
  const stale = JSON.parse(old.shareRecent)
  stale.shares[0] = { ...stale.shares[0], source: { gone: true }, paused: 'missing', noteLog: [...stale.shares[0].noteLog ?? [], 'l-a', 'l-b', 'l-c', 'l-d'], noteRev: 99 }
  await book.evaluate((next) => window.fanotes.saveSettings(next, { secretsLoaded: true }), { ...old, shareRecent: JSON.stringify(stale) })
  const renamed = (await settings())[0]
  ok('the book window saves an old copy: the link keeps the renamed note', renamed.rootPath === 'Mathe/Vektorplan.md' && renamed.source?.archive === 'Mathe/Vektorplan.fanote' && !renamed.paused, JSON.stringify(renamed))
  await book.evaluate(() => window.fanotes.closeSubjectBookPopout()).catch(() => undefined)

  // A change that began in another vault (a copy with the same names) is refused by the desktop.
  const refused = await page.evaluate(async () => {
    const other = 'f'.repeat(32)
    const calls = [() => window.fanotes.renameEntry('Mathe/Vektorplan.md', 'Weg', other), () => window.fanotes.moveEntry('Mathe/Vektorplan.md', '', other), () => window.fanotes.trashEntry('Mathe/Vektorplan.md', other)]
    return Promise.all(calls.map((call) => call().then(() => 'done', (error) => String(error?.message ?? error))))
  })
  ok('a rename, a move and a deletion for another vault: refused, the note stays', refused.every((text) => text.includes('Vault wurde gewechselt')) && fs.existsSync(at('Vektorplan.fanote')), refused.join(' | '))

  // Handwriting: all of it, or nothing.
  const inkOf = async () => {
    const id = (await settings()).find((item) => item.rootPath === 'Mathe/Voll.md')?.id
    const body = id ? stored(id) : null
    if (!body?.notes) return null
    return { text: body.notes[0].content, strokes: body.notes[0].ink?.strokes.length ?? 0, points: (body.notes[0].ink?.strokes ?? []).reduce((sum, stroke) => sum + stroke.points.length, 0) }
  }
  await row('Voll').click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: /^\s*Live/u }).first().click()
  await until(async () => Boolean(await inkOf()), 'the live link of the handwritten note', 20_000)
  for (let count = 0; count < 3; count += 1) { await page.keyboard.press('Escape'); await sleep(150) }
  const full = await inkOf()
  ok('a full handwritten page (72,000 points) goes out with every stroke and point', full.strokes === 900 && full.points === 72_000, JSON.stringify(full))
  const whole = fs.readFileSync(at('Voll.fanote'))
  const damaged = Buffer.from(whole)
  damaged[damaged.indexOf('note.famd') + 400] ^= 0xff
  const restart = async (change) => {
    await quit(app, page)
    await stop(app, null).catch(() => undefined)
    change()
    app = launch(profile, front.args)
    page = (await connect(app)).page
    await dismissNotices(page)
    if (!await row('Andere').isVisible().catch(() => false)) await row('Mathe', 'folder').click()
    await row('Andere').waitFor({ state: 'visible', timeout: 15_000 })
  }
  // Damaged while the app has the note: it goes on with its own whole copy, and so does the link.
  fs.writeFileSync(at('Voll.fanote'), damaged)
  await sleep(2_000)
  await typeElsewhere(' sechs')
  ok('its file is damaged under the open app: the page keeps every stroke', (await inkOf()).strokes === 900, JSON.stringify(await inkOf()))
  await restart(() => fs.writeFileSync(at('Voll.fanote'), damaged))
  await typeElsewhere(' sechs')
  const record = (await settings()).find((item) => item.rootPath === 'Mathe/Voll.md')
  ok('its handwriting is damaged when the app starts: nothing is sent, the share says so', (await inkOf()).strokes === 900 && record.paused === 'unreadable', `${JSON.stringify(await inkOf())} ${record.paused}`)
  fs.writeFileSync(at('Voll.fanote'), whole)
  // Nothing is typed: the app looks again by itself, once a minute.
  await until(async () => !(await settings()).find((item) => item.rootPath === 'Mathe/Voll.md').paused, 'the share goes on', 100_000).catch(() => undefined)
  ok('whole again: the notice goes by itself', !(await settings()).find((item) => item.rootPath === 'Mathe/Voll.md').paused)

  // "Ordner duplizieren".
  const { relativePath: copied } = await page.evaluate(() => window.fanotes.duplicateFolder('Mathe'))
  const names = inVault().filter((name) => name.endsWith('.fanote'))
  const created = async (directory) => Promise.all(names.map(async (name) => (await peekFanote(path.join(profile.vault, directory, name))).created))
  const [originals, copies] = [await created('Mathe'), await created(copied)]
  ok('a duplicated folder: every note in it has an identity of its own', names.length >= 4 && new Set([...copies, ...originals]).size === new Set(originals).size + names.length, `${originals.join()} | ${copies.join()}`)
  const text = async (directory) => Buffer.from(await (await readFanoteFile(path.join(profile.vault, directory, 'Vektorplan.fanote'))).archive.read('note.md')).toString()
  ok('a duplicated folder: the notes are the same', await text('Mathe') === await text(copied))

  // A shared folder: converted by the app, edited, then emptied and filled with other notes as the sync does it.
  const bio = (name) => path.join(profile.vault, 'Bio', name)
  fs.mkdirSync(bio(''))
  for (const name of ['Zelle', 'Kern', 'Membran']) fs.writeFileSync(bio(`${name}.md`), `# ${name}\n\nNotiz ${name}\n`)
  await row('Bio', 'folder').waitFor({ state: 'visible', timeout: 30_000 })
  await row('Bio', 'folder').click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: /^\s*Live/u }).first().click()
  const folder = async () => (await settings()).find((item) => item.rootPath === 'Bio')
  await until(async () => Boolean(await folder()), 'the live link of the folder', 30_000)
  const onPage = async () => (stored((await folder()).id)?.notes ?? []).map((note) => note.content).join('\n')
  for (let count = 0; count < 3; count += 1) { await page.keyboard.press('Escape'); await sleep(150) }
  await until(() => ['Zelle', 'Kern', 'Membran'].every((name) => fs.existsSync(bio(`${name}.fanote`)) && !fs.existsSync(bio(`${name}.md`))), 'the folder is converted', 90_000)
  await typeElsewhere(' sieben')
  await until(async () => /^\w{12}\.\w{12}( \w{12}\.\w{12}){2}$/u.test((await folder()).source?.held ?? ''), 'the folder is remembered', 20_000).catch(() => undefined)
  ok('a shared folder that was converted goes on and remembers its three archives', /^\w{12}\.\w{12}( \w{12}\.\w{12}){2}$/u.test((await folder()).source?.held ?? '') && !(await folder()).paused, JSON.stringify(await folder()))
  for (const name of ['Zelle', 'Kern']) fs.rmSync(bio(`${name}.fanote`))
  await sleep(1_500)
  fs.rmSync(bio('Membran.fanote'))
  fs.writeFileSync(bio('Tagebuch.md'), '# Tagebuch\n\nGEHEIM drei\n')
  await typeElsewhere(' acht')
  await until(async () => (await folder()).paused === 'other', 'the folder stands still', 90_000).catch(() => undefined)
  ok('other notes in the place of the shared folder: nothing is sent, the share says so', (await folder()).paused === 'other' && !(await onPage()).includes('GEHEIM') && (await onPage()).includes('Notiz Kern'), `${(await folder()).paused} ${await onPage()}`)
  // The person says that the link means what is there now.
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button[aria-label="Teilen"]').first().click()
  const { id: folderId } = await folder()
  await page.locator(`[data-share-renew="${folderId}"]`).click({ timeout: 15_000 })
  const question = page.locator(`[data-share-renewal="${folderId}"]`)
  await question.waitFor({ timeout: 15_000 })
  const asked = (await question.innerText()).replace(/\s+/gu, ' ')
  ok('"Wieder aktualisieren" names the folder and how many notes go out, and sends nothing yet', /Bio \(1 Notiz\)/u.test(asked) && !(await onPage()).includes('GEHEIM'), asked)
  await page.locator(`[data-share-renew-yes="${folderId}"]`).click()
  // The page first; the list is saved when the server has taken it.
  await until(async () => (await onPage()).includes('GEHEIM drei') && !(await folder()).paused, 'the page and the list show the new folder', 30_000).catch(() => undefined)
  ok('yes: the same link shows the notes that are there now', (await onPage()).includes('GEHEIM drei') && !(await onPage()).includes('Notiz Kern') && !(await folder()).paused && (await folder()).id === folderId, `${(await folder()).paused} ${await onPage()}`)
  for (let count = 0; count < 2; count += 1) { await page.keyboard.press('Escape'); await sleep(200) }
  fs.writeFileSync(bio('Neu.md'), '# Neu\n\nspäter dazu\n')
  await typeElsewhere(' neun')
  await until(async () => (await onPage()).includes('später dazu'), 'the link goes on', 60_000).catch(() => undefined)
  ok('and it goes on with what comes into that folder', (await onPage()).includes('später dazu') && (await onPage()).includes('GEHEIM drei') && !(await folder()).paused, `${(await folder()).paused} ${await onPage()}`)
  await quit(app, page)
  app = null
} catch (error) {
  ok('script ran to the end', false, String(error?.stack || error).slice(0, 500))
} finally {
  clearInterval(watch)
  if (app) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  profile.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
