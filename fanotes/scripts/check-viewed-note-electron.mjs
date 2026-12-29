// A note that was only looked at is no changed note. The app writes the page statistics of a note that was on the screen for more
// than 3 s; nothing else may change with that, whatever the end of its text looks like. In the real app, signed in to a local
// fanotes-site, for every kind of note (.md without and with a .famd, a .famd alone, PDF; with FANOTES_E2E_ARCHIVES=1 all of them as .fanote):
//   - the text is the same to the last byte (no last line ending, blank lines at the end, CRLF, spaces, a byte order mark), and the
//     handwriting part differs by the page statistics alone; no paper style, no other time, no file that was not there
//   - the text file is not written and the note is not uploaded again
//   - an edit at the very end of the text is saved, also when the note is left at once, and stays when the note is looked at again
//   - another program changes the text while the note is open, 3 s or right before it is left: its text stays, no conflict copy
// FANOTES_VIEW_REPORT=1 prints the table and never fails (for a run against an older build).
// Needs `vite build`, xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFileTab, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { archivesMode, convertFixtureVault, readNoteBytes, writeNoteText } from './lib/fanote-fixture.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl'
  : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`viewed note: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('viewed note: skipped (no playwright-core)'); process.exit(77) }

// The account is converted to .fanote as in a released version.
if (archivesMode) process.env.FANOTES_FANOTE_MIGRATION = '1'
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 500, previewIdleMs: 900_000, previewRetryMs: 900_000, closeCleanAfterMs: 600_000 })
const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok, failed, count } = createReporter()
const REPORT = process.env.FANOTES_VIEW_REPORT === '1'
const AT = '2026-11-01T08:00:00.000Z'
const OLD = new Date(AT)
const PASSWORD = 'correct horse battery staple'
const profile = createProfile('viewed-note-', { experimentalFanoteFormat: archivesMode, syncAutomatic: true, syncVaultEnabled: true })
const file = (name) => path.join(profile.vault, name)
const ink = { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [{ id: 's1', color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.3 + k / 100, y: 0.4, t: k * 8, pressure: 0.5 })) }] }
const companion = (text) => famd.serializeFamd(text, { updatedAt: AT, ink })
/** The same as another program writes it: other blank lines, the fields in another order. */
const foreign = (text) => {
  const { schema, ...rest } = JSON.parse(companion('').split('\n')[1])
  const json = JSON.stringify({ ...Object.fromEntries(Object.entries(rest).reverse()), schema })
  return `${text}\n\n\n<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n`
}
const body = (name) => `# ${name}\n\nErster Absatz von ${name}.\n\nLetzte Zeile`

const NOTES = [
  { name: 'Text gewoehnlich', kind: '.md', end: '\n' },
  { name: 'Text ohne Ende', kind: '.md', end: '' },
  { name: 'Text Leerzeilen', kind: '.md', end: '\n\n\n' },
  { name: 'Text Windows', kind: '.md', end: '\n\n', crlf: true },
  { name: 'Text BOM Leerschlag', kind: '.md', end: '  \n', bom: true },
  { name: 'Tinte gewoehnlich', kind: '.md + .famd', end: '\n' },
  { name: 'Tinte Leerzeilen', kind: '.md + .famd', end: '\n\n' },
  { name: 'Tinte Windows', kind: '.md + .famd', end: '\n\n', crlf: true },
  { name: 'Allein', kind: '.famd', end: '\n\n' },
  { name: 'Allein vom Tablet', kind: '.famd', end: '\n', foreign: true },
  { name: 'Blatt mit Tinte', kind: 'PDF + .famd' },
  { name: 'Blatt vom Tablet', kind: 'PDF + .famd', foreign: true },
  { name: 'Blatt nackt', kind: 'PDF' },
]
const FOREIGN = ['Fremd Text', 'Fremd Tinte', 'Fremd knapp Text', 'Fremd knapp Tinte']
for (const note of NOTES) {
  let text = `${body(note.name)}${note.end ?? ''}`
  if (note.crlf) text = text.replaceAll('\n', '\r\n')
  if (note.bom) text = `\uFEFF${text}`
  if (note.kind.startsWith('.md')) fs.writeFileSync(file(`${note.name}.md`), text)
  if (note.kind === '.md + .famd' || note.kind === '.famd') fs.writeFileSync(file(`${note.name}.famd`), (note.foreign ? foreign : companion)(text.replaceAll('\r\n', '\n')))
  if (note.kind.startsWith('PDF')) fs.writeFileSync(file(`${note.name}.pdf`), makePdf(['[0 0 595 842]'], note.name))
  if (note.kind === 'PDF + .famd') fs.writeFileSync(file(`${note.name}.famd`), (note.foreign ? foreign : companion)(''))
}
/** What somebody does at the end of the text, and the last line after it. The editor does not show blank lines a file ends with. */
const EDITED = {
  'Ende Wort': { type: ' mehr', last: 'Letzte Zeile mehr' }, 'Ende Wort knapp': { type: ' mehr', last: 'Letzte Zeile mehr', soon: true }, 'Ende Wort Tinte': { type: ' mehr', last: 'Letzte Zeile mehr' },
  'Ende kuerzer': { keys: ['Backspace', 'Backspace', 'Backspace'], last: 'Letzte Ze' }, 'Ende Absatz': { keys: ['Enter', 'Enter'], type: 'Neu', last: 'Letzte Zeile\n\nNeu' },
  // Blank lines typed at the end are never stored: a typed save ends the text with one line ending.
  'Ende leer': { keys: ['Enter', 'Enter', 'Enter'], last: 'Letzte Zeile' },
}
for (const name of Object.keys(EDITED)) {
  fs.writeFileSync(file(`${name}.md`), `${body(name)}\n\n\n\n`)
  if (name.endsWith('Tinte')) fs.writeFileSync(file(`${name}.famd`), companion(body(name)))
}
for (const name of FOREIGN) {
  fs.writeFileSync(file(`${name}.md`), `${body(name)}\n\n`)
  if (name.endsWith('Tinte')) fs.writeFileSync(file(`${name}.famd`), companion(`${body(name)}\n\n`))
}
fs.writeFileSync(file('Andere.md'), '# Andere\n\nandere Seite\n')
if (archivesMode) await convertFixtureVault(profile.vault)
for (const name of fs.readdirSync(profile.vault)) if (fs.statSync(file(name)).isFile()) fs.utimesSync(file(name), OLD, OLD)

const hash = (bytes) => (bytes === null ? null : createHash('sha256').update(bytes).digest('hex').slice(0, 12))
/** The parts of a note as they are stored: text (or PDF), handwriting part without the statistics, the date a reader is shown. */
const stateOf = async ({ name, kind }) => {
  const text = await readNoteBytes(profile.vault, `${name}.${kind.startsWith('PDF') ? 'pdf' : 'md'}`)
  const part = (await readNoteBytes(profile.vault, `${name}.famd`))?.toString('utf8') ?? null
  const shown = file(`${name}.${kind.startsWith('PDF') ? 'pdf' : 'md'}`)
  const modified = archivesMode ? (await store.readFanoteFile(file(`${name}.fanote`))).archive.manifest.modified : fs.existsSync(shown) ? fs.statSync(shown).mtime.toISOString() : null
  // Which part of an archive is another one. The preview is a picture the app makes of the note by itself: here it takes the place
  // of the converter's placeholder once, and the sync sends that. Everything else has to be the
  // same, but for the name of the program that wrote the archive.
  const parts = {}
  if (archivesMode) {
    const { archive } = await store.readFanoteFile(file(`${name}.fanote`))
    for (const entry of archive.names) parts[entry] = hash(Buffer.from(await archive.read(entry)))
    const { preview: _preview, generator: _writer, entries: { 'preview.pdf': _picture, ...entries } = {}, ...manifest } = archive.manifest
    parts.manifest = JSON.stringify({ ...manifest, entries })
  }
  const { markdown = null, payload = null } = part === null ? {} : famd.parseFamd(part)
  const { pageStats, ...fields } = payload ?? {}
  const rest = Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)))
  return { text: hash(text), part: payload && JSON.stringify([markdown, rest]), rest, dwell: pageStats?.dwellMs ?? 0, modified, parts }
}
const historyOf = (name) => {
  const folder = file('.fanotes/history')
  if (!fs.existsSync(folder)) return 0
  return fs.readdirSync(folder).map((entry) => { try { return JSON.parse(fs.readFileSync(path.join(folder, entry, 'index.json'), 'utf8')) } catch { return null } })
    .filter((index) => index && path.posix.parse(String(index.path)).name === name).reduce((sum, index) => sum + index.snapshots.length, 0)
}
/** What the sync knows of a file on the server: another entry means it was uploaded again. */
const syncEntries = () => {
  const found = new Map()
  const walk = (value) => {
    if (!value || typeof value !== 'object') return
    for (const [key, item] of Object.entries(value)) {
      if (/\.(?:md|famd|fanote|pdf)$/u.test(key) && item && typeof item === 'object') found.set(key, item)
      else walk(item)
    }
  }
  const look = (folder) => { for (const entry of fs.readdirSync(folder, { withFileTypes: true })) { const at = path.join(folder, entry.name); if (entry.isDirectory()) look(at); else if (/^state-[0-9a-f]+\.json$/u.test(entry.name)) walk(JSON.parse(fs.readFileSync(at, 'utf8'))) } }
  look(profile.userData)
  return found
}
const sentOf = (entries, name) => ['md', 'famd', 'fanote', 'pdf'].map((extension) => { const entry = entries.get(`${name}.${extension}`); return entry ? `${extension}@${entry.revision ?? entry.rev ?? entry.version ?? JSON.stringify(entry).length}` : '' }).join(' ').trim()

const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
const app = launch(profile, front.args)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const settings = async () => {
    if (!await page.locator('.settings-nav').count()) { await page.evaluate(() => document.activeElement?.blur()); await page.keyboard.press('Control+,'); await page.waitForSelector('.settings-nav', { timeout: 15_000 }) }
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  }
  const closeSettings = async () => { await page.keyboard.press('Escape'); await page.waitForSelector('.settings-nav', { state: 'detached', timeout: 5000 }) }
  await settings()
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill('nur.gelesen')
  for (const index of [0, 1]) await form.locator('input[type=password]').nth(index).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(() => page.evaluate(() => document.querySelector('#settings-sync-account .sync-account-name')?.innerText === 'nur.gelesen'), 'signed in', 90_000)
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  await cloud.waitFor({ timeout: 15_000 })
  // A new account starts with it off; that is set a moment after the name is there.
  await until(async () => {
    if (await cloud.getAttribute('aria-checked') !== 'true') { await cloud.click(); await sleep(1200) } else await sleep(1200)
    return await cloud.getAttribute('aria-checked') === 'true'
  }, 'cloud sync is on', 20_000)
  /** Asks for a sync and waits until it has looked at everything. */
  const sync = async () => {
    await settings()
    const button = page.locator('button', { hasText: 'Jetzt synchronisieren' }).first()
    for (let round = 0; round < 2; round += 1) {
      await until(() => button.isEnabled(), 'the sync is free', 90_000)
      await button.click()
      await sleep(300)
      await until(() => button.isEnabled(), 'the sync is through', 90_000)
    }
    await closeSettings()
  }
  const files = fs.readdirSync(profile.vault).filter((name) => /\.(?:md|famd|fanote|pdf)$/u.test(name))
  await sync()
  // An account takes .fanote files once it was converted: by itself, or with the button on its page.
  if (archivesMode) {
    await settings()
    await page.locator('.sync-problem button', { hasText: 'Umwandeln' }).click({ timeout: 5000 }).catch(() => undefined)
    await closeSettings().catch(() => undefined)
    await sleep(2000)
    await sync()
  }
  await until(() => { const known = syncEntries(); return files.every((name) => known.has(name)) }, 'every note is uploaded', 60_000).catch(async (error) => { await settings(); await sleep(500); throw new Error(`${error.message}: ${files.filter((name) => !syncEntries().has(name)).length} missing; ${await page.evaluate(() => document.querySelector('.sync-page, .settings-modal')?.innerText.replace(/\s+/gu, ' ').slice(0, 700))}`) })
  if (process.env.FANOTES_VIEW_DEBUG) console.log(JSON.stringify([...syncEntries()][0]).slice(0, 600))

  const view = async (name, during = async () => sleep(4500)) => {
    await openFileTab(page, name)
    await during()
    await openFileTab(page, 'Andere')
  }
  const before = new Map()
  const uploads = syncEntries()
  for (const note of NOTES) before.set(note.name, { ...await stateOf(note), history: historyOf(note.name), sent: sentOf(uploads, note.name) })
  const others = new Set(fs.readdirSync(profile.vault))
  for (const note of NOTES) await view(note.name)
  await sleep(2500)
  await sync()
  const after = syncEntries()
  for (const note of NOTES) {
    const label = `${note.kind}${archivesMode ? ' as .fanote' : ''}, ${note.name}`
    const was = before.get(note.name)
    const now = { ...await stateOf(note), history: historyOf(note.name), sent: sentOf(after, note.name) }
    const keys = [...new Set([...Object.keys(was.rest), ...Object.keys(now.rest)])].filter((key) => JSON.stringify(was.rest[key]) !== JSON.stringify(now.rest[key]))
    console.log(`VIEWED ${label}: text ${was.text === now.text ? 'same' : 'CHANGED'}, handwriting part ${was.part === now.part ? 'same' : `CHANGED (${keys.join(', ') || 'text'})`}, date ${was.modified === now.modified ? 'same' : 'NEW'}, versions ${was.history} -> ${now.history}, on the server ${was.sent} -> ${now.sent}, seconds seen ${Math.round(now.dwell / 1000)}`)
    ok(`${label}: only the page statistics are new`, was.text === now.text && was.part === now.part)
    const other = [...new Set([...Object.keys(was.parts), ...Object.keys(now.parts)])].filter((key) => was.parts[key] !== now.parts[key])
    ok(`${label}: the same date, no upload`, was.modified === now.modified && (was.sent === now.sent || other.join() === 'preview.pdf'), other.map((key) => `${key}: ${was.parts[key]} -> ${now.parts[key]}`).join(' | '))
    // The history may take the note as it is, to be there before a later change; never a second time for the same visit.
    ok(`${label}: at most one version in the history, of this very text`, now.history <= was.history + 1)
    // Otherwise the check looks at a save that never came. Statistics alone do not make the app pack a .fanote, and a .md or a
    // PDF without a .famd has them elsewhere: there the version in the history shows the save.
    if (note.kind !== 'PDF') ok(`${label}: the statistics were saved`, archivesMode || note.kind === '.md' ? now.history > was.history : now.dwell > 3000, now.dwell)
  }
  const added = fs.readdirSync(profile.vault).filter((name) => !others.has(name))
  ok('looking makes no new file', added.length === 0, added.join(', '))

  // Somebody writes at the end of the text and nowhere else.
  const textNow = async (name) => (await readNoteBytes(profile.vault, `${name}.md`)).toString('utf8')
  for (const [name, edit] of Object.entries(EDITED)) {
    const wanted = `${body(name).replace(/Letzte Zeile$/u, '')}${edit.last}\n`
    await view(name, async () => {
      await page.waitForFunction((title) => document.querySelector('.unified-paper .cm-content')?.textContent.includes(title), name, { timeout: 20_000 })
      await page.locator('.unified-paper .cm-line', { hasText: 'Letzte Zeile' }).first().click()
      await page.keyboard.press('Control+End')
      for (const key of edit.keys ?? []) await page.keyboard.press(key)
      if (edit.type) await page.keyboard.type(edit.type)
      if (!edit.soon) await sleep(4500)
    })
    ok(`${name}: the edit at the end is saved`, await until(async () => await textNow(name) === wanted, 'the edit is in the file', 15_000).then(() => true, () => false), JSON.stringify((await textNow(name)).slice(-24)))
    await view(name)
    await sleep(2500)
    ok(`${name}: and stays when the note is looked at again`, await textNow(name) === wanted, JSON.stringify((await textNow(name)).slice(-24)))
  }

  // Another program (the sync client of a folder, an editor) replaces the text while the note is on the screen.
  for (const name of FOREIGN) {
    const theirs = `${body(name)}\n\nVon einem anderen Programm.\n\n\n`
    await view(name, async () => {
      if (!name.includes('knapp')) await sleep(3000)
      else await sleep(5500)
      if (archivesMode) await writeNoteText(profile.vault, `${name}.md`, theirs)
      else {
        const temporary = path.join(profile.temporary, 'fremd.new')
        fs.writeFileSync(temporary, theirs)
        fs.renameSync(temporary, file(`${name}.md`))
      }
      if (!name.includes('knapp')) await sleep(3000)
    })
    await sleep(2500)
    const there = (await readNoteBytes(profile.vault, `${name}.md`)).toString('utf8')
    ok(`${name}: the text of the other program stays to the last byte`, there === theirs, JSON.stringify(there.slice(-50)))
    await openFileTab(page, name)
    ok(`${name}: and is on the screen`, await until(() => page.evaluate(() => document.querySelector('.unified-paper .cm-content')?.textContent.includes('Von einem anderen Programm.')), 'their text is shown', 10_000).then(() => true, () => false))
    await openFileTab(page, 'Andere')
  }
  const copies = fs.readdirSync(profile.vault).filter((name) => /Konflikt|conflict/iu.test(name))
  ok('no conflict copy', copies.length === 0, copies.join(', '))
} catch (error) {
  console.log(String(error?.stack ?? error))
  ok('the check went through', false, error?.message ?? error)
} finally {
  await stop(app, browser)
  await front.stop()
  await site.stop()
  profile.dispose()
}
console.log(`\nviewed note: ${count() - failed()}/${count()} passed`)
process.exit(failed() && !REPORT ? 1 : 0)
