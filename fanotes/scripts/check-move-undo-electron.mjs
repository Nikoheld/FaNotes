// The real desktop app (Electron under Xvfb, temp profile, made-up vault): taking back a move when something came in between.
//   1. the old name is taken by then (made in the app, arrived from outside, a PDF with its ink): nothing is replaced, the notice says the name
//   2. the old folder was renamed (the note goes back into it) or is gone (the note stays, no folder is made)
//   3. the note is open: what is typed or drawn right before, during and right after the way back is in it, once, and there is one file
//   4. renamed, moved again or replaced meanwhile: another note is never touched
//   5. one of several cannot go back: the others do, and the notice names it
//   7. Ctrl+Z in the text never takes back a move; in the list only the last one, and nothing twice
//   8. a name taken at the destination: undo also restores the name, or refuses if it is taken again
// (6, two devices with sync: check-move-undo-sync-electron.mjs.) Needs `vite build`, xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`move undo: skipped (${skip})`); process.exit(77) }
const require = createRequire(import.meta.url)
const history = require('../electron/note-history.cjs')
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const profile = createProfile('move-undo-')
const inVault = (name) => path.join(profile.vault, name)
const there = (name) => fs.existsSync(inVault(name))
const read = (name) => (there(name) ? fs.readFileSync(inVault(name), 'utf8') : 'no file')
const put = (name, data) => { fs.mkdirSync(path.dirname(inVault(name)), { recursive: true }); fs.writeFileSync(inVault(name), data) }
const TEXT = (name) => `# ${name}\n\n${name} beginnt so.\n`
const OTHER = '# Eine andere Notiz\n\nSie bleibt, wie sie ist.\n'
/** Every file with this word in its name, anywhere in the vault. */
const files = (word) => fs.readdirSync(profile.vault, { recursive: true }).filter((name) => name.includes(word) && !name.startsWith('.') && fs.statSync(inVault(name)).isFile()).sort().join(', ')
const strokesIn = (name) => (there(name) ? parseFamd(read(name)).payload?.ink?.strokes?.length ?? 0 : -1)
const famd = (id) => serializeFamd('', { ...emptyFamdPayload('2026-12-01T08:00:00.000Z'), ink: { schemaVersion: 1, title: id, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: '2026-12-01T08:00:00.000Z', updatedAt: '2026-12-01T08:00:00.000Z', strokes: [{ id, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting', points: [0, 1, 2, 3].map((n) => ({ x: 0.2 + n * 0.02, y: 0.7, t: n * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }] } }, 'v2')

for (const name of ['Eins', 'Anders', 'Post', 'Vier', 'Fuenf', 'Tausch', 'Sechs', 'Sieben', 'Reihe A', 'Reihe B', 'Reihe C', 'Text', 'Liste A', 'Liste B', 'Fach/Zwei', 'Alt/Drei', 'Draussen/Acht', 'Garten/Rose', 'Ziel/Punkt']) put(`${name}.md`, TEXT(path.basename(name)))
for (const name of ['Blatt', 'Skizze']) { put(`${name}.pdf`, await plainPdf()); put(`${name}.famd`, famd(name)) }

const store = require('../electron/fanote-store.cjs')
const archive = async (text) => (await store.core.writeFanote({
  kind: 'markdown', title: 'Archiv', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z',
  generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: { 'note.md': new TextEncoder().encode(text), 'preview.pdf': store.placeholderPreviewPdf() },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
put('Archiv.fanote', await archive(TEXT('Archiv')))
put('Ziel/Archiv.fanote', await archive(OTHER))
for (const name of ['Feder', 'Belegt', 'Band', 'Mappe/Inhalt']) {
  put(`${name}.md`, TEXT(name))
  put(`Ziel/${name}.md`, OTHER)
}
put('Feder.famd', famd('own'))
put('Ziel/Feder.famd', famd('other'))
await history.recordNoteHistorySnapshot(profile.vault, 'Feder.md', 'Erste Fassung')
const hasVersion = async (name) => (await history.listNoteHistory(profile.vault, name)).length > 0

const sign = (word) => `${profile.dialogs}.${word}`
const hold = (word, how = '1') => fs.writeFileSync(sign(`hold-${word}`), how)
const held = (word) => until(() => fs.existsSync(sign(`held-${word}`)), `${word} is held`, 10_000, 5)
const go = (word) => fs.rmSync(sign(`held-${word}`))
const soon = (check, timeout = 8000) => until(check, 'it', timeout, 50).then(() => true, () => false)

const app = launch(profile)
let browser = null
setTimeout(async () => { console.error('move undo: timed out'); await stop(app, browser).catch(() => undefined); profile.dispose(); process.exit(1) }, 280_000).unref()
try {
  let page
  ({ browser, page } = await connect(app))
  page.setDefaultTimeout(12_000)
  await dismissNotices(page)
  const only = process.env.MOVE_UNDO_ONLY?.split(',')
  const step = async (name, action) => {
    if (only && !only.includes(name[0])) return
    try { await action() } catch (error) { ok(name, false, String(error).split('\n')[0]) }
    for (const word of ['move', 'gone']) for (const state of ['hold', 'held']) fs.rmSync(sign(`${state}-${word}`), { force: true })
    await page.keyboard.press('Escape')
    // A notice of this step is not one of the next.
    await until(async () => await page.locator('.toast').count() === 0, 'no notice', 15_000)
  }
  const entry = (name) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first()
  const notices = async () => (await page.locator('.toast').allInnerTexts()).map((text) => text.replace(/\s+/gu, ' ').trim())
  const says = (text) => soon(async () => (await notices()).some((notice) => notice.includes(text)), 5000)
  const menu = async (name, label) => {
    await entry(name).click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: label }).first().click()
  }
  const rename = async (name, to) => {
    await menu(name, 'Umbenennen')
    await page.locator('.file-tree__rename-input').fill(to)
    await page.locator('.file-tree__rename-input').press('Enter')
  }
  /** Moves an entry with the dialog and waits for the notice with the way back. */
  const move = async (name, folder, finalName = path.basename(name)) => {
    await menu(name, 'Verschieben nach')
    const field = page.locator('.move-to-dialog__search input, input.move-to-dialog__search').first()
    await field.fill(folder)
    await page.locator('.move-to-dialog__list [role=option]', { hasText: folder }).first().waitFor()
    await field.press('Enter')
    await until(() => there(`${folder}/${finalName}`), `${name} in ${folder}`)
    await undoOf(`„${finalName.replace(/\.\w+$/u, '')}“ nach „${folder}“`).first().waitFor()
  }
  const undoOf = (word) => page.locator('.toast', { hasText: word }).locator('button', { hasText: 'Rückgängig' })
  const undoWithButton = (word = 'verschoben') => undoOf(word).last().click()
  const open = async (name) => {
    const [stem, folder] = name.replace(/\.[^.]+$/u, '').split('/').reverse()
    await openFile(page, stem, folder)
    await page.locator('.note-tab.active').filter({ hasText: stem }).first().waitFor()
    if (name.endsWith('.pdf')) await waitPdfRendered(page)
    else await until(async () => (await page.locator('.cm-content').first().innerText()).includes('beginnt so.'), `${name} is open`)
    await sleep(800)
  }
  /** The window has followed the note to this place. */
  const tabIs = (name) => page.waitForFunction((title) => document.querySelector('.note-tab.active')?.title === title, name, { polling: 5 })
  const toEnd = () => page.evaluate(() => {
    const editor = document.querySelector('.cm-content')
    editor.focus()
    document.getSelection().selectAllChildren(editor.lastElementChild)
    document.getSelection().collapseToEnd()
  })
  /** One folder is open at the start: a click would close it. */
  const unfold = async (folder, name) => {
    if (!await entry(`${folder}/${name}`).count()) await entry(folder).click()
    await entry(`${folder}/${name}`).waitFor()
  }

  await step('1. the old name is taken by a note of the app', async () => {
    await move('Eins.md', 'Garten')
    await rename('Anders.md', 'Eins')
    // A rename also gives the note its new heading.
    await until(() => read('Eins.md') === TEXT('Anders').replace('# Anders', '# Eins'), 'the other note has the name')
    const other = read('Eins.md')
    await undoWithButton()
    await soon(() => !there('Garten/Eins.md'))
    ok('1. a note of the app has the name: it is not replaced', read('Eins.md') === other, read('Eins.md'))
    ok('1. the moved one is back beside it, whole', read('Eins 2.md') === TEXT('Eins') && files('Eins') === 'Eins 2.md, Eins.md', files('Eins'))
    ok('1. and the notice says its name now', await says('„Eins“ ist zurück und heisst jetzt „Eins 2“') && !(await notices()).some((text) => text.includes('Wieder am alten Ort')), (await notices()).join(' | '))
  })
  await step('1. the old name is taken by an arrival', async () => {
    await move('Post.md', 'Garten')
    put('Post.md', OTHER)
    await undoWithButton()
    await soon(() => !there('Garten/Post.md'))
    ok('1. a file arrived under the name and the list may not show it yet: it is not replaced', read('Post.md') === OTHER && read('Post 2.md') === TEXT('Post') && files('Post') === 'Post 2.md, Post.md', files('Post'))
    ok('1. the notice says the name', await says('heisst jetzt „Post 2“'), (await notices()).join(' | '))
  })
  await step('1. a PDF with its ink', async () => {
    await move('Blatt.pdf', 'Garten')
    const own = read('Garten/Blatt.famd')
    put('Blatt.pdf', Buffer.concat([await plainPdf(), Buffer.from('\n% other\n')])); put('Blatt.famd', famd('fremd'))
    const [pdf, ink] = [read('Blatt.pdf'), read('Blatt.famd')]
    await undoWithButton()
    await soon(() => !there('Garten/Blatt.pdf') && !there('Garten/Blatt.famd'))
    ok('1. PDF and ink that arrived under the name are not replaced', read('Blatt.pdf') === pdf && read('Blatt.famd') === ink)
    ok('1. the moved PDF is back with its own ink', there('Blatt 2.pdf') && read('Blatt 2.famd').includes('"Blatt"') && own.includes('"Blatt"') && files('Blatt') === 'Blatt 2.famd, Blatt 2.pdf, Blatt.famd, Blatt.pdf', files('Blatt'))
  })

  await step('2. the old folder has another name', async () => {
    await unfold('Alt', 'Drei.md')
    await move('Alt/Drei.md', 'Garten')
    await rename('Alt', 'Neu')
    await until(() => there('Neu'), 'the folder has its new name')
    await undoWithButton()
    ok('2. folder renamed in the app: the note goes back into it', await soon(() => there('Neu/Drei.md')) && files('Drei') === 'Neu/Drei.md' && !there('Alt'), `${files('Drei')}; Alt: ${there('Alt')}`)
    ok('2. and the notice says so', await says('Wieder am alten Ort.'), (await notices()).join(' | '))
  })
  await step('2. the old folder is in the trash', async () => {
    await unfold('Fach', 'Zwei.md')
    await move('Fach/Zwei.md', 'Garten')
    await menu('Fach', 'In Papierkorb')
    await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
    await until(() => !there('Fach'), 'the folder is gone')
    await undoWithButton('nach „Garten“')
    ok('2. folder deleted: the notice says it and where the note is', await says('„Zwei“ bleibt in „Garten“, den alten Ordner „Fach“ gibt es nicht mehr.'), (await notices()).join(' | '))
    ok('2. the note stays, and no folder is made', read('Garten/Zwei.md') === TEXT('Zwei') && files('Zwei') === 'Garten/Zwei.md' && !there('Fach'), files('Zwei'))
  })
  await step('2. the old folder is gone from outside', async () => {
    await unfold('Draussen', 'Acht.md')
    await move('Draussen/Acht.md', 'Garten')
    fs.renameSync(inVault('Draussen'), inVault('Woanders'))
    await undoWithButton()
    ok('2. folder renamed by another program: the notice says it', await says('den alten Ordner „Draussen“ gibt es nicht mehr.'), (await notices()).join(' | '))
    ok('2. the note stays, and no folder is made again', files('Acht') === 'Garten/Acht.md' && !there('Draussen'), files('Acht'))
  })

  await step('3. typing', async () => {
    await open('Vier.md')
    await toEnd(); await page.keyboard.type(' Vor.')
    await move('Vier.md', 'Garten')
    await toEnd(); await page.keyboard.type(' Kurz davor.')
    hold('gone')
    await undoWithButton()
    await held('gone')
    await toEnd(); await page.keyboard.type(' Mittendrin.')
    await sleep(1500)
    go('gone')
    await tabIs('Vier.md')
    await toEnd(); await page.keyboard.type(' Gleich danach.')
    const wanted = `${TEXT('Vier').trimEnd()} Vor. Kurz davor. Mittendrin. Gleich danach.`
    await soon(() => read('Vier.md').trimEnd() === wanted, 12_000)
    ok('3. every word typed before, during and after is in the note, once and in order', read('Vier.md').trimEnd() === wanted, JSON.stringify(read('Vier.md')))
    await sleep(1800)
    ok('3. one file, no copy, nothing left in the folder', files('Vier') === 'Vier.md', files('Vier'))
    ok('3. the tab is the same note', (await page.locator('.note-tab.active').first().getAttribute('title')) === 'Vier.md' && await page.locator('.note-tab', { hasText: 'Vier' }).count() === 1)
  })
  await step('3. ink on a PDF', async () => {
    await open('Skizze.pdf')
    await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator('button[data-ink-tool="write"]').first().click()
    await page.locator('.lw-drawing-board.is-input-active').first().waitFor()
    await sleep(1200)
    const cdp = await page.context().newCDPSession(page)
    const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
    const view = await page.locator('.paper-view').first().boundingBox()
    let lane = 0
    const downs = []
    const stroke = async () => {
      const before = await page.evaluate(() => window.__inkDropTrace?.length ?? 0)
      const [x, y] = [view.x + 200, view.y + 300 + 50 * lane]
      lane += 1
      await pen('mousePressed', x, y)
      for (let n = 1; n <= 10; n += 1) { await pen('mouseMoved', x + n * 12, y + (n % 2 ? 9 : 0)); await sleep(6) }
      await pen('mouseReleased', x + 120, y)
      downs.push(await page.evaluate((from) => (window.__inkDropTrace ?? []).slice(from).join('+') || 'no press', before))
    }
    await page.evaluate(() => { window.__inkDropTrace = []; window.__inkSaveTrace = [] })
    await stroke()
    await move('Skizze.pdf', 'Garten')
    await stroke()
    hold('gone')
    await undoWithButton()
    await held('gone')
    await stroke()
    await sleep(600)
    go('gone')
    await tabIs('Skizze.pdf')
    await stroke()
    await soon(() => strokesIn('Skizze.famd') === 5, 15_000)
    ok('3. PDF: the ink of before and the strokes right before, during and after are in its file', strokesIn('Skizze.famd') === 5, `${strokesIn('Skizze.famd')} of 5; ${await page.evaluate(() => JSON.stringify(window.__inkSaveTrace.map(({ board, writes }) => `${board} > ${writes}`)))}; presses ${downs.join(', ')}; heights in the file ${there('Skizze.famd') ? parseFamd(read('Skizze.famd')).payload.ink.strokes.map((stroke) => Math.round(stroke.points[0].y * 1000)).join() : ''}`)
    await sleep(1800)
    ok('3. PDF: one PDF with one ink file, no copy', files('Skizze') === 'Skizze.famd, Skizze.pdf', files('Skizze'))
    await page.locator('button[aria-label="Stift"]').first().click()
  })

  await step('4. renamed after the move', async () => {
    await move('Fuenf.md', 'Garten')
    await rename('Garten/Fuenf.md', 'Fuenf neu')
    const own = TEXT('Fuenf').replace('# Fuenf', '# Fuenf neu')
    await until(() => read('Garten/Fuenf neu.md') === own, 'renamed')
    put('Garten/Fuenf.md', OTHER)
    await undoWithButton()
    await soon(() => there('Fuenf neu.md') || there('Fuenf.md'))
    ok('4. the renamed note goes back with its new name', read('Fuenf neu.md') === own && !there('Garten/Fuenf neu.md'), files('Fuenf'))
    ok('4. another one with the name of before stays where it is', read('Garten/Fuenf.md') === OTHER && !there('Fuenf.md'), files('Fuenf'))
  })
  await step('4. moved again', async () => {
    await move('Sechs.md', 'Garten')
    await move('Garten/Sechs.md', 'Ziel')
    put('Garten/Sechs.md', OTHER)
    ok('4. moved twice: only the second notice has a button', await undoOf('verschoben').count() === 1, (await notices()).join(' | '))
    if (await undoOf('nach „Garten“').count()) await undoWithButton('nach „Garten“')
    await sleep(500)
    ok('4. the first way back does not take another note', read('Garten/Sechs.md') === OTHER && !there('Sechs.md'), files('Sechs'))
    await undoWithButton()
    await soon(() => !there('Ziel/Sechs.md'))
    ok('4. the second one brings the note to where it was before, beside the other', read('Garten/Sechs 2.md') === TEXT('Sechs') && read('Garten/Sechs.md') === OTHER, files('Sechs'))
  })
  await step('4. another note in its place', async () => {
    await move('Sieben.md', 'Garten')
    fs.renameSync(inVault('Garten/Sieben.md'), inVault('Ziel/Sieben.md'))
    fs.appendFileSync(sign('commands'), 'focus\n')
    await until(async () => await entry('Garten/Sieben.md').count() === 0, 'the list has seen it', 6000, 50)
    put('Garten/Sieben.md', OTHER)
    await undoWithButton()
    ok('4. gone from outside and another one in its place: the notice says it', await says('„Sieben“ liegt nicht mehr in „Garten“.'), (await notices()).join(' | '))
    ok('4. neither is touched', read('Garten/Sieben.md') === OTHER && read('Ziel/Sieben.md') === TEXT('Sieben') && !there('Sieben.md'), files('Sieben'))
  })

  await step('5. one of several', async () => {
    const names = ['Reihe A', 'Reihe B', 'Reihe C']
    for (const name of names) await entry(`${name}.md`).click({ modifiers: ['Control'] })
    await entry('Reihe C.md').dragTo(entry('Garten'))
    await until(() => names.every((name) => there(`Garten/${name}.md`)), 'all in the folder')
    await undoOf('3 Einträge').waitFor()
    const order = ['Reihe C', 'Reihe B', 'Reihe A']
    hold('move', 'refuse')
    await undoWithButton()
    await held('move'); go('move')
    await soon(() => there('Reihe A.md') && there('Reihe B.md'))
    ok('5. one fails: the others are back all the same', order.slice(1).every((name) => read(`${name}.md`) === TEXT(name) && !there(`Garten/${name}.md`)), files('Reihe'))
    ok('5. that one is whole where it was', read('Garten/Reihe C.md') === TEXT('Reihe C') && !there('Reihe C.md'), files('Reihe'))
    ok('5. the notice says which one and that the others are back', await says('Nicht zurück: „Reihe C“ bleibt in „Garten“.') && await says('Die anderen sind wieder am alten Ort.'), (await notices()).join(' | '))
  })

  await step('7. in the text', async () => {
    await open('Text.md')
    await move('Text.md', 'Garten')
    await toEnd(); await page.keyboard.type(' Nur Text')
    await page.keyboard.press('Control+z')
    await sleep(700)
    const text = await page.locator('.cm-content').first().innerText()
    ok('7. Ctrl+Z in the text takes back the typing, not the move', there('Garten/Text.md') && !there('Text.md') && !text.includes('Nur Text'), `${files('Text')}: ${JSON.stringify(text)}`)
    for (let n = 0; n < 4; n += 1) await page.keyboard.press('Control+z')
    await sleep(500)
    ok('7. also when there is nothing left to take back in the text', there('Garten/Text.md') && !there('Text.md'), files('Text'))
  })
  await step('7. in the list', async () => {
    await move('Liste A.md', 'Garten')
    await move('Liste B.md', 'Garten')
    await entry('Garten').focus()
    await page.keyboard.press('Control+z'); await page.keyboard.press('Control+z')
    await soon(() => there('Liste B.md'))
    await sleep(900)
    ok('7. Ctrl+Z twice in the list takes back the last move only', there('Liste B.md') && !there('Liste A.md') && files('Liste') === 'Garten/Liste A.md, Liste B.md', files('Liste'))
    await undoOf('„Liste A“').dblclick({ timeout: 3000 }).catch(() => undefined)
    await soon(() => there('Liste A.md'))
    await page.keyboard.press('Control+z')
    await sleep(900)
    ok('7. the button of the first one still works, a double click counts once', files('Liste') === 'Liste A.md, Liste B.md' && (await notices()).filter((text) => text.includes('Nicht zurück')).length === 0, `${files('Liste')}; ${(await notices()).join(' | ')}`)
  })
  await step('8. drag a note and take it back from the list', async () => {
    await entry('Band.md').dragTo(entry('Ziel'))
    await undoOf('Band 2').waitFor()
    await entry('Ziel').focus()
    await page.keyboard.press('Control+z')
    ok('8. Ctrl+Z restores the original filename', await soon(() => read('Band.md') === TEXT('Band')) && read('Ziel/Band.md') === OTHER && !there('Ziel/Band 2.md'), files('Band'))
  })
  await step('8. drag a folder onto a folder with a namesake', async () => {
    await entry('Mappe').dragTo(entry('Ziel'))
    await until(() => there('Ziel/Mappe 2/Inhalt.md'), 'folder moved with a new name')
    await undoWithButton('Mappe 2')
    ok('8. both folders have their original contents', await soon(() => read('Mappe/Inhalt.md') === TEXT('Mappe/Inhalt')) && read('Ziel/Mappe/Inhalt.md') === OTHER && !there('Ziel/Mappe 2'), files('Mappe'))
  })
  await step('8. move an archive from the menu', async () => {
    // Both archives can change on startup. Compare the bytes just before the move.
    const bytes = (name) => fs.readFileSync(inVault(name))
    const ownArchive = bytes('Archiv.fanote')
    const otherArchive = bytes('Ziel/Archiv.fanote')
    await move('Archiv.md', 'Ziel', 'Archiv 2.fanote')
    ok('8. the destination archive is untouched after the move', bytes('Ziel/Archiv.fanote').equals(otherArchive))
    await undoWithButton('Archiv 2')
    await until(() => there('Archiv.fanote'), 'archive restored')
    ok('8. the moved archive is back byte for byte', bytes('Archiv.fanote').equals(ownArchive) && !there('Ziel/Archiv 2.fanote'), files('Archiv'))
    ok('8. the other archive is untouched', bytes('Ziel/Archiv.fanote').equals(otherArchive))
  })
  await step('8. the old name is taken again', async () => {
    await move('Belegt.md', 'Ziel', 'Belegt 2.md')
    put('Belegt.md', 'Neu')
    await undoWithButton('Belegt 2')
    ok('8. refusal leaves all three notes in place', await says('„Belegt 2“ bleibt in „Ziel“') && read('Belegt.md') === 'Neu' && read('Ziel/Belegt.md') === OTHER && read('Ziel/Belegt 2.md') === TEXT('Belegt') && !there('Belegt 2.md'), files('Belegt'))
  })
  await step('8. an open note with ink', async () => {
    await entry('Feder.md').click()
    await tabIs('Feder.md')
    const ink = read('Feder.famd')
    const otherInk = read('Ziel/Feder.famd')
    await move('Feder.md', 'Ziel', 'Feder 2.md')
    await tabIs('Ziel/Feder 2.md')
    ok('8. history follows the renamed note', await hasVersion('Ziel/Feder 2.md') && !await hasVersion('Feder.md'))
    await undoWithButton('Feder 2')
    await tabIs('Feder.md')
    ok('8. the open note and its ink are back under the old name', read('Feder.md') === TEXT('Feder') && read('Feder.famd') === ink && !there('Ziel/Feder 2.md') && !there('Ziel/Feder 2.famd'), files('Feder'))
    ok('8. history returns with the note', await hasVersion('Feder.md') && !await hasVersion('Ziel/Feder 2.md'))
    ok('8. the other note and its ink are untouched', read('Ziel/Feder.md') === OTHER && read('Ziel/Feder.famd') === otherInk)
  })
  await quit(app, page)
} catch (error) {
  console.error(error)
  ok('move undo ran', false, String(error).slice(0, 300))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`move undo: ${count() - failed()}/${count()} passed`)
process.exit(failed() ? 1 : 0)
