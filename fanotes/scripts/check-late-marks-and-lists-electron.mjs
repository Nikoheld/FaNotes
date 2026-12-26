// Real Electron check: marks in a PDF, the links and backups of a note and the files of a story are written as a whole. Another
// device (the sync), another window or another program can change the same file since this window read it, also right before the
// write begins. Whatever they added, and the handwriting, must still be there afterwards, beside what was done here.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_LATE_ONLY=<text> runs only the cases whose title has it (several: a|b).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { charBox, dragBetween, findSpan, storedMarks } from './lib/pdf-mark-drag.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'

const skip = (why) => { console.log(`late-marks-and-lists: skipped (${why})`); process.exit(0) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
if (!fs.existsSync(electronBinary)) skip('no electron')
const only = process.env.FANOTES_LATE_ONLY || ''
const { ok, failed, count } = createReporter()
const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')

const AT = '2026-11-24T10:00:00.000Z'
const profile = createProfile('late-lists-', { autosaveDelay: 300, experimentalNoteBackup: true })
const at = (name) => path.join(profile.vault, name)
const stroke = (y, color) => ({ id: `s-${color.slice(1)}`, tool: 'pen', color, size: 3, points: [0.2, 0.3, 0.4, 0.5].map((x) => ({ x, y, pressure: 0.5, t: 0 })) })
const inkOf = (...strokes) => ({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes })
const OURS = '#111827'
const THEIRS = '#b91c1c'
const linkTo = (note, target, y) => ({ id: `nl-${target.toLowerCase()}`, sourcePath: `${note}.md`, targetPath: `${target}.md`, page: 1, x: 0.5, y, style: 'symbol', label: target })
const backupOf = (note, id, minute) => ({ id: `nb-${id}`, notePath: `${note}.md`, createdAt: `2026-11-24T10:0${minute}:00.000Z`, content: `Stand ${id}` })

fs.mkdirSync(at('Deutsch'))
fs.writeFileSync(at('Deutsch/Aufsatz.md'), '# Aufsatz\n')
for (const name of ['Start', 'Eins', 'Zwei']) fs.writeFileSync(at(`${name}.md`), `# ${name}\n\nErste Zeile.\n`)
const LISTS = ['Links offen', 'Links gleich', 'Stil offen', 'Stil gleich', 'Backups offen', 'Backups gleich', 'Zwei Links', 'Zwei Backups']
for (const name of LISTS) {
  const id = name.replace(' ', '-').toLowerCase()
  const text = `# ${name}\n\nErste Zeile.\n\n<!-- fanotes-ink:${id} -->\n`
  fs.writeFileSync(at(`${name}.md`), text)
  fs.writeFileSync(at(`${name}.famd`), serializeFamd(text, { ...emptyFamdPayload(AT), ink: inkOf(stroke(0.3, OURS)), noteLinks: [linkTo(name, 'Eins', 0.1)], noteBackups: [backupOf(name, 'erstes', 1)] }, 'v1'))
}
const FRESH = 'Skript neu'
fs.writeFileSync(at(`${FRESH}.pdf`), await plainPdf())
const PDFS = ['Skript Vorlage', 'Skript zu', 'Skript offen', 'Skript gleich', 'Skript Programm']
for (const name of PDFS) {
  fs.writeFileSync(at(`${name}.pdf`), await plainPdf())
  fs.writeFileSync(at(`${name}.famd`), serializeFamd('', { ...emptyFamdPayload(AT), pdfFrame: 2, ink: inkOf(stroke(0.6, OURS)) }, 'v1'))
}

const [holdWrite, heldWrite, holdCall, heldCall] = ['hold-write', 'held-write', 'hold-call', 'held-call'].map((word) => `${profile.dialogs}.${word}`)
let app = null
let browser = null
let page = null
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('late-marks-and-lists: timed out'); await end(); process.exit(1) }, 420_000).unref()

/** Puts a file in place at once, as the sync and careful programs do; `told`: the sync tells the window. */
const arrive = async (name, content, told = true) => {
  const temporary = path.join(profile.temporary, 'arriving')
  fs.writeFileSync(temporary, content)
  fs.renameSync(temporary, at(name))
  if (told) await page.evaluate((written) => window.__injectRemoteChange({ written: [written], removed: [] }), name)
}
const payloadOf = (name) => parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8')).payload
/** The note as another device has it: `change` alters its payload, and it has a stroke more. */
const theirNote = (name, change, body) => {
  const { markdown, payload } = parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8'))
  return serializeFamd(body ?? markdown, { ...payload, ...change(payload), updatedAt: new Date().toISOString(), ink: { ...payload.ink, updatedAt: new Date().toISOString(), strokes: [...payload.ink.strokes, stroke(0.8, THEIRS)] } }, 'v1')
}
/** `start` makes FaNotes write; `meanwhile` runs while that write is asked for and has not begun. */
const during = async (call, start, meanwhile) => {
  const [hold, held] = call === 'write-file' ? [holdWrite, heldWrite] : [holdCall, heldCall]
  fs.writeFileSync(hold, call)
  await start()
  await until(() => fs.existsSync(held), `${call} is held`, 20_000)
  await meanwhile()
  await sleep(600)
  fs.rmSync(held)
  await sleep(2500)
}
const check = async (title, body) => {
  if (only && !only.split('|').some((part) => title.includes(part))) return
  try { await body(title) } catch (error) { ok(title, false, error.message) }
  for (const file of [holdWrite, heldWrite, holdCall, heldCall]) fs.rmSync(file, { force: true })
  await page.keyboard.press('Escape')
  await sleep(300)
}
const inkIsThere = (title, name) => {
  const colors = payloadOf(name).ink?.strokes.map(({ color }) => color) ?? []
  ok(`${title}: the handwriting of both is there`, colors.includes(OURS) && colors.includes(THEIRS), colors.join(' '))
}

// ── PDF marks ──
const openPdf = async (name) => {
  await openFile(page, name)
  await waitPdfRendered(page)
  await sleep(1200)
}
const mark = async (needle, length) => {
  const found = await until(() => findSpan(page, 1, needle).catch(() => null), `"${needle}" on the page`)
  await dragBetween(page, await charBox(page, 1, found.index, found.at, found.at + 1), await charBox(page, 1, found.index, found.at + length - 1, found.at + length))
  await page.keyboard.press('Control+Shift+H')
}
const quotes = (name) => storedMarks(fs, at(`${name}.famd`)).map(({ quote }) => quote)
const markSaved = (name, quote) => until(() => quotes(name).includes(quote), `the mark "${quote}" is saved`, 8000)
/** The body of the PDF's .famd with one mark more. */
const theirMark = (name) => {
  const { markdown } = parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8'))
  const [mine] = storedMarks(fs, at(`${name}.famd`))
  return markdown.replace('"marks": [', `"marks": [${JSON.stringify({ ...mine, id: 'fremd', quote: 'Elektrische', pre: undefined, post: undefined, nth: 0 })},`)
    .replace('"marks":[', `"marks":[${JSON.stringify({ ...mine, id: 'fremd', quote: 'Elektrische', pre: undefined, post: undefined, nth: 0 })},`)
}
const pdfCase = (how, name, body) => check(`PDF marks, ${how}`, async (title) => {
  await openPdf(name)
  await mark('Energie bleibt', 7)
  await markSaved(name, 'Energie')
  await sleep(800)
  const other = theirNote(name, () => ({}), theirMark(name))
  await body(name, other)
  await sleep(1500)
  const now = quotes(name)
  ok(`${title}: the first mark is there`, now.includes('Energie'), now.join(' | '))
  ok(`${title}: the mark of the others is there`, now.includes('Elektrische'), now.join(' | '))
  ok(`${title}: the mark made last is there`, now.includes('Die'), now.join(' | '))
  inkIsThere(title, name)
})

// ── Links and backups ──
const confirm = () => page.locator('[role="alertdialog"] button').filter({ hasText: /Entfernen|Ja|OK|Bestätigen/u }).first().click({ timeout: 5000 })
const link = (label) => page.locator(`.note-link-marker[aria-label="${label}"]`)
const linksOf = (name) => (payloadOf(name).noteLinks ?? []).map(({ targetPath, style }) => `${targetPath}:${style}`)
const removeLink = async () => { await link('Eins').click({ button: 'right' }); await page.locator('.toolbar-button.note-link-remove').click({ timeout: 5000 }); await confirm() }
const styleLink = async () => { await link('Eins').click({ button: 'right' }); await page.locator('.note-link-styles button').nth(1).click() }
const secondLink = (name) => theirNote(name, (payload) => ({ noteLinks: [...payload.noteLinks, linkTo(name, 'Zwei', 0.2)] }))
const openList = async (name, ready) => { await openFile(page, name); await ready(); await sleep(900) }
const backupsOf = (name) => (payloadOf(name).noteBackups ?? []).map(({ id }) => id)
const makeBackup = async () => { await page.locator('.note-backup-control > button').click(); await page.locator('.note-backup-menu button').first().click() }
const secondBackup = (name) => theirNote(name, (payload) => ({ noteBackups: [...payload.noteBackups, backupOf(name, 'zweites', 2)] }))

// ── Story ──
const STORY = 'Neue Geschichte.story'

try {
  app = launch(profile)
  ;({ browser, page } = await connect(app))
  await sleep(800)
  await dismissNotices(page)
  await page.evaluate(() => { window.__beautifyTest = true })
  await openFile(page, 'Start')
  await sleep(500)

  await pdfCase('changed by the sync before', 'Skript offen', async (name, other) => { await arrive(`${name}.famd`, other); await sleep(1500); await mark('Die Energie', 3) })
  await pdfCase('changed by another program before', 'Skript Programm', async (name, other) => { await arrive(`${name}.famd`, other, false); await sleep(3500); await mark('Die Energie', 3) })
  await pdfCase('changed right before the write', 'Skript gleich', async (name, other) => { await during('write-file', () => mark('Die Energie', 3), () => arrive(`${name}.famd`, other)) })

  await check('the first mark in a PDF, whose first .famd the sync brings right before the write', async (title) => {
    await openPdf('Skript Vorlage')
    await mark('Energie bleibt', 7)
    await markSaved('Skript Vorlage', 'Energie')
    // Only the mark of the others and their stroke: the PDF opened next has the same pages and nothing beside it yet.
    const { payload } = parseFamd(fs.readFileSync(at('Skript Vorlage.famd'), 'utf8'))
    const body = parseFamd(fs.readFileSync(at('Skript Vorlage.famd'), 'utf8')).markdown.replaceAll('Energie', 'Elektrische').replace(/"id": ?"[^"]+"/u, '"id": "fremd"')
    await openPdf(FRESH)
    ok(`${title}: the PDF had no .famd`, !fs.existsSync(at(`${FRESH}.famd`)))
    await during('write-file', () => mark('Energie bleibt', 7), () => arrive(`${FRESH}.famd`, serializeFamd(body, { ...payload, ink: inkOf(stroke(0.8, THEIRS)) }, 'v1')))
    await sleep(1500)
    const now = quotes(FRESH)
    ok(`${title}: the mark of the others is there`, now.includes('Elektrische'), now.join(' | '))
    ok(`${title}: the mark made here is there`, now.includes('Energie'), now.join(' | '))
    ok(`${title}: the handwriting of the others is there`, payloadOf(FRESH).ink?.strokes.some(({ color }) => color === THEIRS))
  })

  // Closing writes the reading time of a PDF that was open for some seconds: from the text the tab knows.
  await check('a PDF only looked at, its text changed by another program, then closed', async (title) => {
    const name = 'Skript zu'
    await openPdf(name)
    await arrive(`${name}.famd`, theirNote(name, () => ({}), 'Von nebenan.\n'), false)
    await sleep(4000)
    const tab = page.locator('.note-tab', { hasText: name })
    await tab.locator('button').last().click()
    await sleep(2500)
    ok(`${title}: the tab is closed`, await tab.count() === 0)
    ok(`${title}: the newer text stays`, parseFamd(fs.readFileSync(at(`${name}.famd`), 'utf8')).markdown.includes('Von nebenan.'))
    inkIsThere(title, name)
  })

  for (const [how, name] of [['before', 'Links offen'], ['right before the write', 'Links gleich']]) await check(`a link removed, one added elsewhere ${how}`, async (title) => {
    await openList(name, () => link('Eins').waitFor({ timeout: 10_000 }))
    const added = () => arrive(`${name}.famd`, secondLink(name))
    if (how === 'before') { await added(); await sleep(1500); await removeLink(); await sleep(1500) } else await during('write-note-links', removeLink, added)
    const now = linksOf(name)
    ok(`${title}: the link of the others is there`, now.some((entry) => entry.startsWith('Zwei')), now.join(' | '))
    ok(`${title}: the removed link is gone`, !now.some((entry) => entry.startsWith('Eins')), now.join(' | '))
    inkIsThere(title, name)
  })
  for (const [how, name] of [['before', 'Stil offen'], ['right before the write', 'Stil gleich']]) await check(`a link restyled, one added elsewhere ${how}`, async (title) => {
    await openList(name, () => link('Eins').waitFor({ timeout: 10_000 }))
    const added = () => arrive(`${name}.famd`, secondLink(name))
    if (how === 'before') { await added(); await sleep(1500); await styleLink(); await sleep(1500) } else await during('write-note-links', styleLink, added)
    const now = linksOf(name)
    ok(`${title}: both links are there`, now.length === 2, now.join(' | '))
    ok(`${title}: the new look is there`, now.includes('Eins.md:text'), now.join(' | '))
  })
  for (const [how, name] of [['before', 'Backups offen'], ['right before the write', 'Backups gleich']]) await check(`a backup made, one made elsewhere ${how}`, async (title) => {
    await openList(name, () => page.locator('.note-backup-control > button[aria-haspopup]').waitFor({ timeout: 10_000 }))
    const added = () => arrive(`${name}.famd`, secondBackup(name))
    if (how === 'before') { await added(); await sleep(1500); await makeBackup(); await sleep(1500) } else await during('write-note-backups', makeBackup, added)
    const now = backupsOf(name)
    ok(`${title}: the backup of the others is there`, now.includes('nb-zweites'), now.join(' | '))
    ok(`${title}: the first and the new one are there`, now.includes('nb-erstes') && now.length === 3, now.join(' | '))
    inkIsThere(title, name)
  })

  await check('two link changes at once, the first one fails', async (title) => {
    const name = 'Zwei Links'
    await openList(name, () => link('Eins').waitFor({ timeout: 10_000 }))
    const place = page.locator('.toolbar-button[aria-label="Verlinkung setzen"]').first()
    fs.writeFileSync(holdCall, `write-note-links ${name}\nrefuse`)
    await place.click()
    await page.locator('.note-link-layer.is-placing').click({ position: { x: 260, y: 420 } })
    await until(() => fs.existsSync(heldCall), 'the new link is on its way', 15_000)
    await place.click()
    await styleLink()
    await until(() => linksOf(name).includes('Eins.md:text'), 'the second change is saved', 8000)
    ok(`${title}: the new link stays on the screen`, await page.locator('.note-link-marker').count() === 2)
    fs.rmSync(heldCall)
    await sleep(2000)
    const now = linksOf(name)
    ok(`${title}: both are saved`, now.length === 2 && now.includes('Eins.md:text'), now.join(' | '))
    ok(`${title}: both are on the screen`, await page.locator('.note-link-marker').count() === 2)
  })
  await check('two backups at once', async (title) => {
    const name = 'Zwei Backups'
    await openList(name, () => page.locator('.note-backup-control > button[aria-haspopup]').waitFor({ timeout: 10_000 }))
    await during(`write-note-backups ${name}`, makeBackup, makeBackup)
    const now = backupsOf(name)
    ok(`${title}: both are stored`, now.length === 3 && now.includes('nb-erstes'), now.join(' | '))
    await page.locator('.note-backup-control > button').click()
    await page.locator('.note-backup-menu button').nth(1).click()
    await sleep(1200)
    ok(`${title}: both are shown`, await page.locator('.bb-entry .bb-pill.is-accent').count() === 3, String(await page.locator('.bb-entry .bb-pill.is-accent').count()))
  })

  // Nothing in the app opens the annotations for editing at the moment: the write itself.
  await check('annotations written, one added elsewhere right before the write', async (title) => {
    const note = (id) => ({ id, kind: 'callout', page: 1, x: 0.2, y: 0.2, lx: 0.4, ly: 0.4, text: id, color: '#b91c1c' })
    const write = (list, base) => page.evaluate(([entries, known]) => { void window.fanotes.writeNoteAnnotations('Start.md', entries, known) }, [list, base])
    const stored = () => (payloadOf('Start').annotations ?? []).map(({ id }) => id).sort().join(' ')
    await write([note('eins')], [])
    await until(() => fs.existsSync(at('Start.famd')) && stored() === 'eins', 'the first one is saved', 8000)
    const [first] = payloadOf('Start').annotations
    const theirs = parseFamd(fs.readFileSync(at('Start.famd'), 'utf8'))
    await during('write-note-annotations', () => write([first, note('zwei')], [first]), () => arrive('Start.famd', serializeFamd(theirs.markdown, { ...theirs.payload, annotations: [first, note('drei')] }, 'v1')))
    ok(`${title}: all are there`, stored() === 'drei eins zwei', stored())
    await write([], undefined)
    await sleep(1000)
    ok(`${title}: a caller that does not say what it knew removes none`, stored() === 'drei eins zwei', stored())
  })

  // The writing mode, last: it takes the window.
  await check('a story scene, changed right before the write', async (title) => {
    const folder = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first()
    await folder.waitFor({ timeout: 15_000 })
    await folder.hover()
    await folder.locator('button[aria-haspopup="menu"]').click({ force: true })
    await page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click()
    await page.locator('.wm-page').first().waitFor({ timeout: 60_000 })
    await sleep(800)
    await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
    await page.keyboard.type('Hier geschrieben.')
    const folderOf = `Deutsch/${STORY}`
    const file = await until(() => { const dir = at(`${folderOf}/scenes`); const [first] = fs.existsSync(dir) ? fs.readdirSync(dir) : []; return first && fs.readFileSync(path.join(dir, first), 'utf8').includes('Hier geschrieben.') ? `${folderOf}/scenes/${first}` : null }, 'the scene is saved', 20_000).catch(async (error) => { throw new Error(`${error.message}; ${await page.locator('.wm-save').innerText().catch(() => '')} ${await page.locator('.wm-save').getAttribute('title').catch(() => '')}`) })
    await sleep(800)
    // Another device added a paragraph.
    const theirs = () => {
      const scene = JSON.parse(fs.readFileSync(at(file), 'utf8'))
      const first = scene.paragraphs[0]
      scene.paragraphs.push({ ...first, id: 'fremdabsatz01', runs: [{ text: 'Vom Tablet.' }], v: { geraet02: 1 }, key: `${first.key}z` })
      return `${JSON.stringify(scene)}\n`
    }
    await during('story-write scenes/', () => page.keyboard.type(' Und weiter.'), () => arrive(file, theirs(), false))
    await sleep(1500)
    const now = fs.readFileSync(at(file), 'utf8')
    ok(`${title}: the paragraph of the others is there`, now.includes('Vom Tablet.'), now.slice(0, 260))
    ok(`${title}: what was written here is there`, now.includes('Und weiter.'))

    const part = 'a story manifest, changed right before the write'
    const manifest = `${folderOf}/story.json`
    const read = (name) => JSON.parse(fs.readFileSync(at(name), 'utf8'))
    const nodes = read(manifest).binder.length
    await during('story-write story.json', () => page.locator('.wm-icon[title="Neue Szene"]').first().click({ force: true }), () => {
      const other = read(manifest)
      return arrive(manifest, JSON.stringify({ ...other, updatedAt: new Date().toISOString(), binder: [...other.binder, { id: 'fremdkapitel1', kind: 'folder', title: 'Vom Tablet', children: [] }] }), false)
    })
    const binder = JSON.stringify(read(manifest).binder)
    ok(`${part}: the chapter of the others is there`, binder.includes('Vom Tablet'), binder)
    ok(`${part}: the new scene is there`, (binder.match(/"kind":"scene"/gu) ?? []).length === 2, `${nodes} nodes before; ${binder}`)

    await page.locator('[role="tab"][aria-label="Figuren"]').click()
    await page.locator('.wm-bible aside button.secondary-button').click()
    const figure = await until(() => { const dir = at(`${folderOf}/bible/characters`); const [first] = fs.existsSync(dir) ? fs.readdirSync(dir) : []; return first ? `${folderOf}/bible/characters/${first}` : null }, 'the character is saved', 10_000)
    const role = page.locator('.wm-sheet-row input').first()
    for (const [how, number] of [['before', 1], ['right before the write', 2]]) {
      const label = `a character of a story, changed ${how}`
      const theirsNow = () => arrive(figure, JSON.stringify({ ...read(figure), [number === 1 ? 'when' : 'notes']: `Anderes Programm ${number}.` }), false)
      const typeRole = async () => { await role.click(); await page.keyboard.press('End'); await page.keyboard.type(` Rolle${number}`) }
      if (number === 1) { await theirsNow(); await sleep(800); await typeRole(); await sleep(2000) } else await during('story-write bible/', typeRole, theirsNow)
      const entry = fs.readFileSync(at(figure), 'utf8')
      ok(`${label}: the change of the others is there`, entry.includes(`Anderes Programm ${number}.`), entry.slice(0, 260))
      ok(`${label}: what was typed here is there`, entry.includes(`Rolle${number}`))
    }
    ok('a character of a story: the sheet shows the change of the others', (await page.locator('.wm-sheet-notes textarea').inputValue()).includes('Anderes Programm 2.'))
  })
} catch (error) {
  ok('the check ran through', false, error.stack)
} finally {
  await end()
}
console.log(failed() ? `late-marks-and-lists: ${failed()} of ${count()} failed` : `late-marks-and-lists ok (${count()})`)
process.exit(failed() ? 1 : 0)
