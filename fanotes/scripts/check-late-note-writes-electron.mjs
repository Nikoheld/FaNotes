// Real Electron check: what FaNotes writes into a note that is not open (an entry of the quick capture, the heading after a
// rename, an imported worksheet, a picture brought back by "undo", the conversion to the current standard, an add-on) was made
// from the text read before. Each of these writes is held right before it begins, and a newer version of the note lands
// meanwhile: typed in the main window, marked in a window of its own, or written from outside as the sync does it. The newer
// text and handwriting must be in the note afterwards.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_LATE_ONLY=<text> runs only the cases whose title has it (several with |).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, openFileTab, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = (why) => { console.log(`late-note-writes: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
const only = process.env.FANOTES_LATE_ONLY || ''
const { ok, failed, count } = createReporter()

// The same once more with the notes as `.fanote` archives.
const ARCHIVES = process.argv.includes('--fanote')
if (ARCHIVES) process.env.FANOTES_FANOTE_MIGRATION = '1'
const { core } = createRequire(import.meta.url)('../electron/fanote-store.cjs')

const profile = createProfile('late-writes-', { autosaveDelay: 300, experimentalFanoteFormat: ARCHIVES })
const inVault = (name) => path.join(profile.vault, name)
const archive = (name) => inVault(name.replace(/\.md$/u, '.fanote'))
const there = (name) => fs.existsSync(ARCHIVES ? archive(name) : inVault(name))
/** The note's text as FaNotes reads it. */
const read = (name) => (ARCHIVES ? page.evaluate((note) => window.fanotes.readFile(note), name) : fs.readFileSync(inVault(name), 'utf8'))
const write = (name, text) => fs.writeFileSync(inVault(name), text)
write('Start.md', '# Start\n\nHier beginnt es.\n')
write('Inbox.md', '# Inbox\n\nErste Zeile.\n')
for (const letter of ['A', 'B', 'C']) write(`Unbenannte Notiz ${letter}.md`, `# Unbenannte Notiz ${letter}\n\nErste Zeile.\n`)
for (const title of ['Blatt', 'Blatt 2']) write(`${title}.md`, `# ${title}\n\nErste Zeile.\n`)
write('Unbenannte Notiz D.md', '# Unbenannte Notiz D\n\nErste Zeile.\n')
write('Voll.md', '# Voll\n\nErste Zeile.\n')
write('Zusatz.md', '# Zusatz\n\nErste Zeile.\n')
write('Zusatz 2.md', '# Zusatz 2\n\nErste Zeile.\n')
for (const what of ['text', 'ink']) write(`Alt ${what}.md`, `# Alt ${what}\n\nErste Zeile.\n`)

// A picture in a note, for the undo of its removal.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const PICTURE = '<!-- fanotes-worksheet:altes-bild -->'
const sheets = inVault('.fanotes/worksheets')
fs.mkdirSync(sheets, { recursive: true })
fs.writeFileSync(path.join(sheets, 'altes-bild.png'), PNG)
fs.writeFileSync(path.join(sheets, 'altes-bild.json'), JSON.stringify({
  schemaVersion: 1, id: 'altes-bild', title: 'Skizze', kind: 'image', mimeType: 'image/png',
  sourceRelativePath: '.fanotes/worksheets/altes-bild.png', dataRelativePath: '.fanotes/worksheets/altes-bild.json',
  createdAt: '2026-11-24T10:00:00.000Z', updatedAt: '2026-11-24T10:00:00.000Z', textBoxes: [], highlights: [],
}))
for (const title of ['Bild', 'Bild 2']) write(`${title}.md`, `# ${title}\n\nErste Zeile.\n\n${PICTURE}\n`)
const sheet = path.join(profile.temporary, 'Arbeitsblatt.pdf')
fs.writeFileSync(sheet, makePdf(['[0 0 595 842]']))
profile.answerDialogs({ open: [sheet] })

// An add-on that reads a note when "Los A" is there and writes its own version of it when "Los B" is there.
const ADDON = `
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const there = async (path) => { while (!(await fanotes.notes.exists(path))) await wait(300) }
const job = async (note, a, b, answer) => {
  await there(a)
  const text = await fanotes.notes.read(note)
  await fanotes.notes.create({ name: answer + ' gelesen' })
  await there(b)
  const said = await fanotes.notes.write(note, text + 'Vom Add-on.\\n').then(() => 'geschrieben', (error) => 'abgelehnt: ' + error.message)
  await fanotes.notes.create({ name: answer, content: said })
}
export function activate() {
  void job('Zusatz.md', 'Los A.md', 'Los B.md', 'Antwort 1')
  void job('Zusatz 2.md', 'Los A.md', 'Los B2.md', 'Antwort 2')
}
`
const addons = path.join(profile.userData, 'addons')
fs.mkdirSync(path.join(addons, 'spaet'), { recursive: true })
const manifest = { id: 'spaet', name: 'Spaet', version: '1.0.0', description: 'Test', author: 'Test', permissions: ['notes:read', 'notes:write'] }
fs.writeFileSync(path.join(addons, 'spaet', 'main.js'), ADDON)
fs.writeFileSync(path.join(addons, 'spaet', 'manifest.json'), JSON.stringify(manifest))
fs.writeFileSync(path.join(addons, 'addons.json'), JSON.stringify([{ id: 'spaet', manifest, enabled: true, installedAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', source: 'local', path: '', mainSha256: null, origin: 'local' }]))

// The note that takes over after a close can be made slow to get ready.
process.env.FANOTES_TEST_INK_WRITES = '1'
const slow = path.join(profile.configHome, 'ink-writes.json')
const hold = `${profile.dialogs}.hold-write`
const held = `${profile.dialogs}.held-write`
let app = null
let browser = null
let page = null
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('late-note-writes: timed out'); await end(); process.exit(1) }, 290_000).unref()

/** `start` makes FaNotes write; `meanwhile` runs while that write is asked for and has not begun. */
const during = async (start, meanwhile) => {
  fs.writeFileSync(hold, '1')
  await start()
  await until(() => fs.existsSync(held), 'the write is held', 20_000)
  await meanwhile()
  fs.rmSync(held)
  await sleep(1500)
}
const tabs = () => page.evaluate(() => [...document.querySelectorAll('.note-tab-main > span:first-of-type')].map((node) => node.textContent))
const closeTabs = async () => { for (let left = 0; left < 10 && (await tabs()).length; left += 1) { await page.keyboard.press('Control+W'); await sleep(300) } }
/** The user opens the note in the main window and types; it is saved by itself. */
const typeInto = (title, name = `${title}.md`) => async () => {
  await openFile(page, title)
  await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().click()
  await page.keyboard.press('End')
  await page.keyboard.type(' Neu getippt.')
  await until(async () => (await read(name)).includes('Neu getippt.'), 'the typing is saved', 8000)
}
/** Another device's version, as the sync brings it: the whole file is renamed into place and the window is told. */
const fromOutside = (name) => async () => {
  const file = ARCHIVES ? archive(name) : inVault(name)
  let next
  if (ARCHIVES) {
    const old = core.openFanote(fs.readFileSync(file))
    const entries = Object.fromEntries(await Promise.all(old.names.filter((entry) => entry !== 'preview.pdf').map(async (entry) => [entry, await old.read(entry)])))
    entries['note.md'] = new TextEncoder().encode(new TextDecoder().decode(entries['note.md']).replace('Erste Zeile.', 'Erste Zeile. Neu vom Sync.'))
    const { kind, title, created } = old.manifest
    next = (await core.writeFanote({ kind, title, created, modified: new Date().toISOString(), generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries })).bytes
  } else next = (await read(name)).replace('Erste Zeile.', 'Erste Zeile. Neu vom Sync.')
  fs.writeFileSync(path.join(profile.temporary, 'arriving'), next)
  fs.renameSync(path.join(profile.temporary, 'arriving'), file)
  await page.evaluate((written) => window.__injectRemoteChange({ written: [written], removed: [] }), path.basename(file))
  await until(async () => (await read(name)).includes('Neu vom Sync.'), 'the other version is there', 8000)
}
const check = async (title, body) => {
  if (only && !only.split('|').some((part) => title.includes(part))) return
  try { await body(title) } catch (error) { ok(title, false, error.message) }
  for (const file of [hold, held, slow]) fs.rmSync(file, { force: true })
  for (const win of browser.contexts().flatMap((context) => context.pages()).filter((candidate) => !candidate.isClosed() && candidate.url().includes('#note-popout='))) await win.evaluate(() => window.close()).catch(() => undefined)
  await page.keyboard.press('Escape')
  await closeTabs().catch(() => undefined)
}
const holds = async (title, name, wanted) => { const text = await read(name); for (const part of wanted) ok(`${title}: "${part}" is in the note`, text.includes(part), JSON.stringify(text)) }

const capture = (text) => async () => {
  await page.keyboard.press('Control+Shift+N')
  await page.locator('.quick-capture__text').fill(text)
  await page.keyboard.press('Control+Enter')
}

try {
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await sleep(800)
  await dismissNotices(page)
  await page.evaluate(() => { window.__beautifyTest = true })
  if (ARCHIVES) await until(() => there('Zusatz 2.md') && !fs.readdirSync(profile.vault).some((name) => name.endsWith('.md')), 'the vault is on the new note format', 60_000)
  await openFile(page, 'Start')
  await sleep(500)

  await check('quick capture, the sync meanwhile', async (title) => {
    await during(capture('Brot kaufen'), fromOutside('Inbox.md'))
    await holds(title, 'Inbox.md', ['Neu vom Sync.', 'Brot kaufen'])
  })
  const rename = (from, to) => async () => {
    await page.locator('.file-tree__row', { hasText: from }).first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: 'Umbenennen' }).first().click()
    const input = page.locator('.file-tree input').first()
    await input.waitFor({ timeout: 5000 })
    await input.fill(to)
    await page.keyboard.press('Enter')
  }
  await check('heading after a rename, the sync meanwhile', async (title) => {
    await during(rename('Unbenannte Notiz A', 'Physik'), fromOutside('Physik.md'))
    await holds(title, 'Physik.md', ['Neu vom Sync.', '# Physik'])
  })
  await check('heading after a rename, typed meanwhile', async (title) => {
    await during(rename('Unbenannte Notiz B', 'Chemie'), typeInto('Chemie'))
    await holds(title, 'Chemie.md', ['Neu getippt.', '# Chemie'])
    ok(`${title}: it is on the screen too`, (await page.evaluate(() => [...document.querySelectorAll('.cm-line')].map((line) => line.textContent).join(' '))).includes('Neu getippt.'))
  })
  await check('heading after a rename, marked in a window of its own meanwhile', async (title) => {
    await during(rename('Unbenannte Notiz C', 'Biologie'), async () => {
      await openFile(page, 'Biologie')
      await page.locator('.note-tab.active', { hasText: 'Biologie' }).waitFor({ timeout: 8000 })
      await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().waitFor({ timeout: 8000 })
      await sleep(500)
      await page.locator('.note-tab', { hasText: 'Biologie' }).first().click({ button: 'right' })
      await page.locator('.tab-context-menu button', { hasText: 'In eigenem Fenster öffnen' }).click()
      const win = await until(async () => browser.contexts().flatMap((context) => context.pages()).find((candidate) => !candidate.isClosed() && candidate.url().includes('#note-popout=')), 'the window')
      await until(() => win.locator('.cm-line', { hasText: 'Erste Zeile.' }).count(), 'its text')
      await sleep(500)
      await win.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().dblclick({ position: { x: 12, y: 8 } })
      await win.locator('.note-popout button[aria-label="Auswahl markieren"]').click()
      await until(async () => /==|<mark/u.test(await read('Biologie.md')), 'the mark is saved', 8000)
    })
    ok(`${title}: the mark is in the note`, /==|<mark/u.test(await read('Biologie.md')), JSON.stringify(await read('Biologie.md')))
    await holds(title, 'Biologie.md', ['# Biologie'])
  })

  await check('imported worksheet', async (title) => {
    await openFileTab(page, 'Start')
    await openFile(page, 'Blatt')
    await sleep(800)
    await page.keyboard.press('Control+Shift+I')
    await page.waitForSelector('.worksheet-import-options', { timeout: 10_000 })
    const wish = `${profile.dialogs}.hold-sheet`
    fs.writeFileSync(wish, '1')
    await during(async () => {
      await page.locator('.worksheet-import-options button', { hasText: 'aktuelle Notiz' }).click()
      await until(() => fs.existsSync(`${profile.dialogs}.held-sheet`), 'the import is through')
      await page.keyboard.press('Control+W')
      await until(async () => !(await tabs()).includes('Blatt'), 'the note is closed')
      fs.rmSync(`${profile.dialogs}.held-sheet`)
    }, fromOutside('Blatt.md'))
    await holds(title, 'Blatt.md', ['Neu vom Sync.', 'fanotes-worksheet:'])
  })

  const takePictureOut = async (title) => {
    await openFileTab(page, 'Start')
    await openFile(page, title)
    const picture = page.locator('[data-worksheet-id="altes-bild"], .worksheet-layer, .sheet-image').first()
    await picture.waitFor({ timeout: 10_000 })
    await sleep(800)
    // The first click after opening may still belong to the note that is settling.
    await until(async () => {
      if (await picture.count()) { 
        await picture.click({ force: true, timeout: 2000 }).catch(() => undefined)
        // Never into the text.
        if (!await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-content')))) await page.keyboard.press('Delete')
      }
      await sleep(900)
      return !(await read(`${title}.md`)).includes('altes-bild')
    }, 'the picture is taken out', 12_000)
  }
  await check('picture brought back into a closed note', async (title) => {
    await takePictureOut('Bild')
    await page.keyboard.press('Control+W')
    await until(async () => !(await tabs()).includes('Bild'), 'the note is closed')
    // The other device starts from the note without the picture: the archive has to hold that, or both versions are kept.
    if (ARCHIVES) await until(async () => !(await core.openFanote(fs.readFileSync(archive('Bild.md'))).readText('note.md')).includes('altes-bild'), 'the archive is written', 9000)
    await during(() => page.locator('.toast button', { hasText: 'Rückgängig' }).first().click(), fromOutside('Bild.md'))
    await holds(title, 'Bild.md', ['Neu vom Sync.', 'altes-bild'])
  })

  // Typed, and closed at once: the closing save is still under way when the writer comes.
  const typeLast = async (text = ' Zuletzt getippt.') => {
    await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().click()
    await page.keyboard.press('End')
    fs.writeFileSync(hold, '1')
    await page.keyboard.type(text)
  }
  const typeAndClose = async (title) => {
    if (title) { await openFileTab(page, 'Start'); await openFile(page, title); await sleep(900) }
    await typeLast()
    await page.keyboard.press('Control+W')
  }
  const both = async (title, name, added) => {
    await until(async () => { const text = await read(name); return text.includes('Zuletzt getippt.') && text.includes(added) }, 'both', 8000).catch(() => undefined)
    await holds(title, name, ['Zuletzt getippt.', added])
  }
  await check('closing save under way, quick capture', async (title) => {
    await during(() => typeAndClose('Inbox'), async () => { await capture('Milch kaufen')(); await sleep(700) })
    await both(title, 'Inbox.md', 'Milch kaufen')
  })
  await check('closing save under way, heading after a rename', async (title) => {
    await during(() => typeAndClose('Unbenannte Notiz D'), async () => { await rename('Unbenannte Notiz D', 'Deutsch')(); await sleep(700) })
    await until(() => there('Deutsch.md'), 'the note has its new name', 8000)
    await both(title, 'Deutsch.md', '# Deutsch')
  })
  await check('closing save under way, imported worksheet', async (title) => {
    await openFileTab(page, 'Start')
    await openFile(page, 'Blatt 2')
    await sleep(800)
    await page.keyboard.press('Control+Shift+I')
    await page.waitForSelector('.worksheet-import-options', { timeout: 10_000 })
    fs.writeFileSync(`${profile.dialogs}.hold-sheet`, '1')
    await page.locator('.worksheet-import-options button', { hasText: 'aktuelle Notiz' }).click()
    await until(() => fs.existsSync(`${profile.dialogs}.held-sheet`), 'the import is through')
    await during(() => typeAndClose(), async () => { fs.rmSync(`${profile.dialogs}.held-sheet`); await sleep(1000) })
    await both(title, 'Blatt 2.md', 'fanotes-worksheet:')
  })
  await check('closing save under way, picture brought back', async (title) => {
    await takePictureOut('Bild 2')
    await during(() => typeAndClose(), async () => { await page.locator('.toast button', { hasText: 'Rückgängig' }).first().click(); await sleep(700) })
    await both(title, 'Bild 2.md', 'altes-bild')
  })
  const typeWhileClosing = async (title, text, meanwhile = () => undefined) => {
    await openFileTab(page, 'Start')
    await openFile(page, title)
    await sleep(900)
    await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().click()
    await page.keyboard.press('End')
    fs.writeFileSync(slow, JSON.stringify({ companion: 3000, of: 'Start' }))
    await page.keyboard.press('Control+W')
    meanwhile()
    await page.keyboard.type(text)
  }
  const isOpen = async (title) => (await tabs()).includes(title)
  const closes = async (title, name) => {
    await page.keyboard.press('Control+W')
    ok(`${title}: closed again, the tab goes`, await until(async () => !await isOpen(name), 'the tab goes', 8000).catch(() => false))
  }
  await check('typed while the closing waits for the next note, quick capture', async (title) => {
    await typeWhileClosing('Inbox', ' Im letzten Moment.', () => fs.writeFileSync(hold, '1'))
    await until(() => fs.existsSync(held), 'its save is held', 8000)
    await sleep(700)
    await capture('Eier kaufen')()
    await sleep(700)
    fs.rmSync(held)
    fs.rmSync(slow)
    await sleep(2500)
    await holds(title, 'Inbox.md', ['Im letzten Moment.', 'Eier kaufen'])
    if (await isOpen('Inbox')) await closes(title, 'Inbox')
  })
  // A file that cannot be written: the tab stays with its text, nothing hangs, and it closes once the file takes it.
  if (!ARCHIVES) await check('typed while the closing waits for the next note, its saves fail', async (title) => {
    await typeWhileClosing('Voll', ' Bleibt hier.', () => fs.chmodSync(inVault('Voll.md'), 0o444))
    await sleep(2500)
    fs.rmSync(slow)
    for (let round = 0; round < 2; round += 1) { await page.keyboard.press('Control+W'); await sleep(600) }
    ok(`${title}: the tab stays, with the text`, await isOpen('Voll') && (await page.evaluate(() => document.querySelector('.cm-content')?.textContent ?? '')).includes('Bleibt hier.'))
    await openFile(page, 'Start')
    ok(`${title}: another note opens as usual`, await until(() => page.evaluate(() => document.querySelector('.note-tab.active')?.textContent.includes('Start')), 'Start', 5000).catch(() => false))
    fs.chmodSync(inVault('Voll.md'), 0o644)
    await openFile(page, 'Voll')
    await sleep(500)
    await closes(title, 'Voll')
    await holds(title, 'Voll.md', ['Bleibt hier.'])
  })
  await check('closing all tabs right after the last word', async (title) => {
    for (const name of ['Start', 'Voll', 'Inbox']) await openFile(page, name)
    await sleep(900)
    await page.locator('.cm-line', { hasText: 'Erste Zeile.' }).first().click()
    await page.keyboard.press('End')
    await page.keyboard.type(' Alles zu.')
    await page.keyboard.press('Control+Shift+W')
    ok(`${title}: every tab goes`, await until(async () => !(await tabs()).length, 'no tab left', 8000).catch(() => false), (await tabs()).join())
    await holds(title, 'Inbox.md', ['Alles zu.'])
  })

  const stroke = (id, y) => ({ id, color: '#222222', baseWidth: 5, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 12 }, (_, step) => ({ x: 0.2 + step * 0.02, y, t: step * 8, pressure: 0.5 })) })
  const page_ = (strokes) => JSON.stringify({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', overlayQuality: 1, strokes, createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z' })
  const draw = (note, strokes) => page.evaluate((payload) => window.fanotes.saveDrawing(payload), { id: `late-${note.replace(/\W/gu, '')}`, title: 'Handschrift', noteRelativePath: note, drawingJson: page_(strokes) })
  const inkOf = async (note) => (await page.evaluate(async (name) => { const ink = await window.fanotes.readFamdInk(name); return JSON.parse(ink.drawingJson).strokes.map((item) => item.id) }, note)).sort().join()
  const convert = async () => {
    await page.keyboard.press('Control+,')
    await page.locator('button', { hasText: 'Stift & Erkennung' }).first().click({ timeout: 5000 })
    const button = page.locator('.setting-row', { hasText: 'Alte Notizen auf den aktuellen Standard' }).locator('button')
    await button.first().scrollIntoViewIfNeeded()
    await button.first().click()
  }
  for (const [what, newer, wanted] of [
    ['newer text', (name) => fromOutside(name)(), 'text'],
    ['newer handwriting', (name) => draw(name, [stroke('alt', 0.2), stroke('neu', 0.3)]), 'ink'],
  ]) {
    await check(`conversion to the current standard, ${what}`, async (title) => {
      const name = `Alt ${wanted}.md`
      await draw(name, [stroke('alt', 0.2)])
      await sleep(800)
      await during(convert, () => newer(name))
      await page.keyboard.press('Escape')
      if (wanted === 'text') await holds(title, name, ['Neu vom Sync.'])
      const ids = await inkOf(name)
      ok(`${title}: the handwriting is whole`, ids === (wanted === 'ink' ? 'alt,neu' : 'alt'), ids)
    })
  }

  await check('add-on', async () => {
    write('Los A.md', '')
    await until(() => there('Antwort 1 gelesen.md') && there('Antwort 2 gelesen.md'), 'the add-on read both notes', 30_000)
    await openFile(page, 'Zusatz')
    await typeInto('Zusatz')()
    write('Los B.md', '')
    await until(async () => there('Antwort 1.md') && (await read('Antwort 1.md')).trim(), 'the add-on is through', 20_000)
    await sleep(1200)
    await holds('add-on, typed since it read the note', 'Zusatz.md', ['Neu getippt.'])
    ok('add-on, typed since it read the note: it is told', /abgelehnt: .*nichts überschrieben/u.test(await read('Antwort 1.md')), await read('Antwort 1.md'))
    await closeTabs()
    await during(async () => { write('Los B2.md', '') }, fromOutside('Zusatz 2.md'))
    await until(async () => there('Antwort 2.md') && (await read('Antwort 2.md')).trim(), 'the add-on is through', 20_000)
    await holds('add-on, the sync while it writes', 'Zusatz 2.md', ['Neu vom Sync.'])
    ok('add-on, the sync while it writes: it is told', /abgelehnt: .*nichts überschrieben/u.test(await read('Antwort 2.md')), await read('Antwort 2.md'))
  })
  ok('no conflict copies', !fs.readdirSync(profile.vault).some((name) => /Konflikt|Kopie/u.test(name)), fs.readdirSync(profile.vault).join())
} catch (error) {
  ok('the check runs through', false, error.stack)
}
await end()
console.log(failed() ? 'late-note-writes: FAILED' : `late-note-writes: ok (${typeof count === 'function' ? count() : ''})`)
process.exit(failed() ? 1 : 0)
