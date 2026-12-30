// The real desktop app (Electron under Xvfb, temp profile, made-up vault): a note is renamed, moved or put in the trash, and
// something is saved after its file has gone to the new place and before the window has heard so. That happens on a slow
// computer or network drive; here the answer is held back.
//   1. what is typed, marked or drawn then is in the file at the new place without another key, and nothing comes back at the old one
//   2. the statistics of a note that was only read make no file under the old name either
//   3. into the trash: what was typed last goes along, and nothing stays behind
//   4. a rename that fails: the words are saved under the old name
//      and one where a side step of the window fails after the file has moved: the tab follows all the same
//   5. a rename that hangs: the folder and the window can still be left, and the words are not lost
// Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { charBox, dragBetween, findSpan, storedMarks } from './lib/pdf-mark-drag.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`save follows rename: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const profile = createProfile('save-follows-')
const trashed = (name) => path.join(profile.home, '.local', 'share', 'Trash', 'files', name)
const inVault = (name) => path.join(profile.vault, name)
const there = (name) => fs.existsSync(inVault(name))
const AT = '2026-12-01T08:00:00.000Z'
const TEXT = (name) => `# Mein Titel\n\n${name} beginnt so.\n`
const put = (name, data) => { fs.mkdirSync(path.dirname(inVault(name)), { recursive: true }); fs.writeFileSync(inVault(name), data) }
for (const name of ['Mathe', 'Latein', 'Fach/Physik', 'Weg', 'Fort', 'Hinaus', 'Bleibt', 'Haengt', 'Zuletzt', 'Merker']) put(`${name}.md`, TEXT(path.basename(name)))
fs.mkdirSync(inVault('Sprachen'))
put('Archiv.fanote', (await store.core.writeFanote({
  kind: 'markdown', title: 'Archiv', created: AT, modified: AT, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: { 'note.md': new TextEncoder().encode(TEXT('Archiv')), 'preview.pdf': store.placeholderPreviewPdf() },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes)
const MARK = { id: 'm0', kind: 'highlight', page: 1, quote: 'Impuls' }
const marked = () => serializeFamd(`<!-- fanotes-pdf-marks-v1\n${JSON.stringify({ marks: [MARK] }, null, 2)}\n-->\n`, emptyFamdPayload(AT), 'v2')
for (const name of ['Blatt', 'Gelesen', 'Zeichen']) { put(`${name}.pdf`, await plainPdf()); put(`${name}.famd`, marked()) }
put('Skizze.pdf', await plainPdf())
const textOf = async (name) => {
  if (!there(name)) return ''
  if (!name.endsWith('.fanote')) return fs.readFileSync(inVault(name), 'utf8')
  const { archive } = await store.readFanoteFile(inVault(name))
  return archive.readText('note.md')
}
const strokesIn = (name) => (there(name) ? parseFamd(fs.readFileSync(inVault(name), 'utf8')).payload?.ink?.strokes?.length ?? 0 : 0)

const sign = (word) => `${profile.dialogs}.${word}`
let app = null
let browser = null
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('save follows rename: timed out'); await end(); process.exit(1) }, 240_000).unref()
try {
  app = launch(profile)
  let page
  ({ browser, page } = await connect(app))
  await dismissNotices(page)
  const row = (name) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first()
  const shown = () => page.locator('.cm-content').first().innerText()
  const open = async (name) => {
    const [stem, folder] = name.replace(/\.[^.]+$/u, '').split('/').reverse()
    await openFile(page, stem, folder)
    await page.locator('.note-tab.active').filter({ hasText: stem }).first().waitFor({ timeout: 10_000 })
    if (name.endsWith('.pdf')) await waitPdfRendered(page)
    else await until(async () => (await shown()).includes('beginnt so.'), `${name} is open`)
    await sleep(800)
  }
  const menu = async (name, label) => {
    await row(name).click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: label }).first().click()
  }
  const rename = async (name, to) => {
    await menu(name, 'Umbenennen')
    await page.locator('.file-tree__rename-input').fill(to)
    await page.locator('.file-tree__rename-input').press('Enter')
  }
  const move = async (name, folder) => {
    await menu(name, 'Verschieben nach')
    const field = page.locator('.move-to-dialog__search input, input.move-to-dialog__search').first()
    await field.fill(folder)
    await page.locator('.move-to-dialog__list [role=option]', { hasText: folder }).first().waitFor()
    await field.press('Enter')
  }
  const trash = async (name) => {
    await menu(name, 'In Papierkorb')
    await page.locator('.confirm-dialog button', { hasText: 'Verschieben' }).click()
  }
  /** The next one is held: `gone` after the file has moved, `move` before that, `write` a save of text. */
  const hold = (word, how = '1') => fs.writeFileSync(sign(`hold-${word}`), how)
  const held = (word) => until(() => fs.existsSync(sign(`held-${word}`)), `${word} is held`, 10_000, 5)
  const go = (word) => fs.rmSync(sign(`held-${word}`))
  /** At the end of the note, in one step. */
  const type = async (words) => {
    await page.evaluate(() => {
      const editor = document.querySelector('.cm-content')
      editor.focus()
      document.getSelection().selectAllChildren(editor.lastElementChild)
      document.getSelection().collapseToEnd()
    })
    await page.keyboard.insertText(words)
  }
  /** The statistics are saved every 90 seconds and whenever the window is covered: this is the second. */
  const cover = () => page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true })
    document.dispatchEvent(new Event('visibilitychange'))
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
  })
  /** Longer than the app waits before it saves. */
  const AUTOSAVE = 1600
  /** What is said about files that vanished or cannot be saved. Asked and forgotten. */
  await page.evaluate(() => {
    window.__said = []
    new MutationObserver((changes) => { for (const change of changes) for (const node of change.addedNodes) if (node.nodeType === 1 && (node.matches?.('.toast') || node.querySelector?.('.toast'))) window.__said.push(node.textContent) }).observe(document.body, { childList: true, subtree: true })
  })
  const alarms = async () => (await page.evaluate(() => window.__said.splice(0))).filter((text) => /ausserhalb|fehlgeschlagen|nicht (?:vollständig )?gespeichert/u.test(text))

  // ---- 1. text -------------------------------------------------------------------------------------------------------
  for (const [name, to, how, act] of [
    ['Mathe.md', 'Algebra.md', 'a note renamed', () => rename('Mathe.md', 'Algebra')],
    ['Archiv.fanote', 'Ablage.fanote', 'a .fanote renamed', () => rename('Archiv.md', 'Ablage')],
    ['Latein.md', 'Sprachen/Latein.md', 'a note moved', () => move('Latein.md', 'Sprachen')],
    ['Fach/Physik.md', 'Kurs/Physik.md', 'its folder renamed', () => rename('Fach', 'Kurs')],
  ]) {
    await open(name)
    const words = ` Mitten im Umzug von ${name.split('.')[0]}.`
    hold('gone')
    await act()
    await held('gone')
    await type(words)
    await cover()
    await sleep(AUTOSAVE)
    ok(`${how}: the file is at its new place, the window does not know yet`, there(to) && !there(name) && (await shown()).includes(words))
    go('gone')
    const saved = await until(async () => (await textOf(to)).includes(words), 'the words in the file', 12_000).then(() => true, () => false)
    await sleep(600)
    const text = await textOf(to)
    ok(`${how}: what was typed is in the file at the new place, once, after the text before it`, saved && text.trimEnd() === `${TEXT(path.basename(name).split('.')[0]).trimEnd()}${words}`, JSON.stringify(text))
    ok(`${how}: nothing is at the old place`, !there(name) && !there(name.replace(/\.\w+$/u, '.famd')))
    const said = await alarms()
    ok(`${how}: and nothing is said about a file that vanished`, said.length === 0, said.join(' | '))
  }

  /** Marks "Elektrische" on the open PDF. */
  const highlight = async () => {
    const span = await findSpan(page, 1, 'Elektrische Energie', 0)
    await dragBetween(page, await charBox(page, 1, span.index, span.at, span.at + 1), await charBox(page, 1, span.index, span.at + 10, span.at + 11), 'x')
    await page.keyboard.press('Control+Shift+H')
  }
  const quotes = (name) => (there(name) ? storedMarks(fs, inVault(name)).map((mark) => mark.quote).sort().join() : 'no file')

  // ---- 1. a PDF: a mark, and the first stroke ------------------------------------------------------------------------
  await open('Blatt.pdf')
  hold('gone')
  await rename('Blatt.pdf', 'Bogen')
  await held('gone')
  await highlight()
  await sleep(AUTOSAVE)
  await cover()
  await sleep(400)
  go('gone')
  await until(() => there('Bogen.famd') && storedMarks(fs, inVault('Bogen.famd')).length === 2, 'the mark in the file', 12_000).catch(() => undefined)
  ok('a PDF renamed: the text marked meanwhile is in the file of the new name, beside the mark before it', there('Bogen.famd') && storedMarks(fs, inVault('Bogen.famd')).map((mark) => mark.quote).sort().join() === 'Elektrische,Impuls', there('Bogen.famd') ? JSON.stringify(storedMarks(fs, inVault('Bogen.famd'))) : 'no file')
  ok('a PDF renamed: no file under the old name', !there('Blatt.famd'), fs.readdirSync(profile.vault).join(', '))

  await open('Skizze.pdf')
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('button[data-ink-tool="write"]').first().click()
  await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 15_000 })
  await sleep(1200)
  hold('gone')
  await rename('Skizze.pdf', 'Zeichnung')
  await held('gone')
  await page.evaluate(() => { window.__inkDropTrace = []; window.__inkSaveTrace = [] })
  const cdp = await page.context().newCDPSession(page)
  const pen = (kind, x, y) => cdp.send('Input.dispatchMouseEvent', { type: kind, x, y, button: 'left', buttons: kind === 'mouseReleased' ? 0 : 1, clickCount: kind === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: kind === 'mouseReleased' ? 0 : 0.4 })
  // On the sheet, right of the sidebar; the page itself is wider than its view.
  const view = await page.locator('.paper-view').first().boundingBox()
  const [x, y] = [view.x + 200, view.y + 450]
  await pen('mousePressed', x, y)
  for (let step = 1; step <= 10; step += 1) { await pen('mouseMoved', x + step * 12, y + (step % 2 ? 9 : 0)); await sleep(8) }
  await pen('mouseReleased', x + 120, y)
  ok('a PDF without ink renamed: the pen reaches the page', (await page.evaluate(() => window.__inkDropTrace.join())) === 'down')
  if (process.env.FANOTES_SHOTS) await page.screenshot({ path: path.join(process.env.FANOTES_SHOTS, 'stroke.png') })
  await sleep(AUTOSAVE)
  await cover()
  await sleep(400)
  go('gone')
  await until(() => strokesIn('Zeichnung.famd') === 1, 'the stroke in the file', 15_000).catch(() => undefined)
  await sleep(AUTOSAVE)
  ok('a PDF without ink renamed: the first stroke, drawn meanwhile, is under the new name', strokesIn('Zeichnung.famd') === 1, `${strokesIn('Zeichnung.famd')} strokes; ${await page.evaluate(() => JSON.stringify({ pen: window.__inkDropTrace.slice(-4), saves: window.__inkSaveTrace.slice(-4) }))}`)
  ok('a PDF without ink renamed: no file under the old name', !there('Skizze.famd'))
  await page.locator('button[aria-label="Stift"]').first().click()

  // ---- 2. only read --------------------------------------------------------------------------------------------------
  await open('Gelesen.pdf')
  await sleep(3500)
  hold('gone')
  await rename('Gelesen.pdf', 'Lektüre')
  await held('gone')
  await cover()
  await sleep(AUTOSAVE)
  ok('a PDF that was only read, renamed: its statistics make no file under the old name', !there('Gelesen.famd') && there('Lektüre.famd'))
  go('gone')
  await until(async () => (await page.locator('.note-tab.active').first().innerText()).includes('Lektüre'), 'the tab follows', 10_000)
  await cover()
  await sleep(1000)
  ok('and it keeps its mark under the new one', !there('Gelesen.famd') && storedMarks(fs, inVault('Lektüre.famd')).length === 1)
  await alarms()

  // ---- 3. the trash --------------------------------------------------------------------------------------------------
  // The save that is held can be the one the app makes by itself, begun before the trash was asked for (a slow computer). The
  // trash then does not wait for it and locks the note, and nothing typed after that is taken. That is right, but it is not this
  // scene: it is played again with another note, up to three tries.
  const lock = (name) => page.evaluate((note) => {
    const editor = document.querySelector('.cm-content')
    const tab = document.querySelector('.note-tab.active')?.innerText.trim() ?? ''
    const listed = [...document.querySelectorAll('.file-tree__entry-button')].some((entry) => entry.dataset.path === `${note}.md`)
    return { open: tab.includes(note) && Boolean(editor?.isContentEditable), taken: Boolean(editor?.innerText.includes(' Letztes.')), says: `${editor?.isContentEditable ? 'open' : 'locked'}, ${listed ? 'in' : 'gone from'} the list, tab "${tab}"` }
  }, name)
  const tabCloses = (name) => until(async () => !(await page.locator('.note-tab').allInnerTexts()).some((title) => title.trim() === name), 'the tab closes', 10_000)
  const textInTrash = (name) => (fs.existsSync(trashed(`${name}.md`)) ? fs.readFileSync(trashed(`${name}.md`), 'utf8') : '')
  const locks = []
  let away = ''
  for (const name of ['Weg', 'Fort', 'Hinaus']) {
    await open(`${name}.md`)
    hold('write')
    await type(' Vorletztes.')
    // The trash stops before the window hears of it, whichever save is held: the tab is still there to look at.
    hold('gone')
    await trash(`${name}.md`)
    await held('write')
    // Its text is being written, nothing is locked yet.
    const before = await lock(name)
    if (before.open) await type(' Letztes.')
    const after = await lock(name)
    // Taken by the editor, or refused by a note that is open: this is the scene, and the words have to be in the trash.
    const taken = before.open && (after.open || after.taken)
    locks.push(`${name}: ${before.says}; then ${after.says}`)
    if (taken) { away = name; break }
    console.log(`     into the trash: the note was locked before the last word (try ${locks.length} of 3): ${locks.at(-1)}`)
    go('write')
    await held('gone')
    go('gone')
    await tabCloses(name)
    await sleep(AUTOSAVE)
    ok(`into the trash, locked early: what was typed before is in the note there (${name})`, textInTrash(name).trimEnd() === `${TEXT(name).trimEnd()} Vorletztes.` && !there(`${name}.md`) && !there(`${name}.famd`), JSON.stringify(textInTrash(name)))
    await alarms()
  }
  ok('into the trash: the note can still be written in while its text is saved', away !== '', locks.join(' | '))
  if (away) {
    go('write')
    await held('gone')
    await cover()
    await sleep(AUTOSAVE)
    ok('into the trash: nothing comes back at the old place', !there(`${away}.md`) && !there(`${away}.famd`))
    go('gone')
    await tabCloses(away)
    await sleep(AUTOSAVE)
    const inTrash = textInTrash(away)
    ok('into the trash: what was typed last is in the note there', inTrash.trimEnd() === `${TEXT(away).trimEnd()} Vorletztes. Letztes.`, `${JSON.stringify(inTrash)}; ${locks.at(-1)}`)
    ok('into the trash: and still nothing at the old place', !there(`${away}.md`) && !there(`${away}.famd`))
    await alarms()
  }

  // ---- 4. a rename that fails ----------------------------------------------------------------------------------------
  await open('Bleibt.md')
  hold('move', 'refuse')
  await rename('Bleibt.md', 'Anders')
  await held('move')
  await type(' Trotzdem getippt.')
  await sleep(AUTOSAVE)
  go('move')
  await until(async () => (await textOf('Bleibt.md')).includes(' Trotzdem getippt.'), 'the words in the file', 8000).catch(() => undefined)
  ok('a rename that fails: what was typed is saved under the old name', (await textOf('Bleibt.md')).trimEnd() === `${TEXT('Bleibt').trimEnd()} Trotzdem getippt.` && !there('Anders.md'), JSON.stringify(await textOf('Bleibt.md')))
  await type(' Und weiter.')
  await until(async () => (await textOf('Bleibt.md')).includes(' Und weiter.'), 'later words in the file', 8000).catch(() => undefined)
  ok('and what is typed after it', (await textOf('Bleibt.md')).includes(' Und weiter.'))
  await page.locator('.file-tree__rename-input').press('Escape')
  await alarms()

  // The file has moved and something the window does next throws. Both places are hit once, by the name that only they use so then.
  await open('Merker.md')
  hold('gone')
  await rename('Merker.md', 'Gemerkt')
  await held('gone')
  await type(' Dazwischen.')
  await sleep(AUTOSAVE)
  await page.evaluate(() => {
    const { delete: forget } = Map.prototype
    Map.prototype.delete = function trapped(key) {
      if (key !== 'Gemerkt.md') return forget.call(this, key)
      Map.prototype.delete = forget
      window.__trapped = 'remap'
      throw new Error('test: a remap failed')
    }
  })
  go('gone')
  await until(async () => (await textOf('Gemerkt.md')).includes(' Dazwischen.'), 'the words in the file', 8000).catch(() => undefined)
  ok('what the window remembers for a note cannot be moved: what was typed meanwhile is under the new name', await page.evaluate(() => window.__trapped === 'remap') && (await textOf('Gemerkt.md')).includes(' Dazwischen.'), JSON.stringify(await textOf('Gemerkt.md')))
  await type(' Danach.')
  await until(async () => (await textOf('Gemerkt.md')).includes(' Danach.'), 'later words in the file', 8000).catch(() => undefined)
  ok('and so are later words, with nothing under the old name', (await textOf('Gemerkt.md')).trimEnd() === `${TEXT('Merker').trimEnd()} Dazwischen. Danach.` && !there('Merker.md') && !there('Merker.famd'), JSON.stringify(await textOf('Gemerkt.md')))

  await alarms()

  await open('Zeichen.pdf')
  hold('gone')
  await rename('Zeichen.pdf', 'Gezeichnet')
  await held('gone')
  await page.evaluate(() => {
    const { split } = String.prototype
    String.prototype.split = function trapped(...args) {
      // The sync is told first of all that the old name is gone.
      if (String(this) !== 'Zeichen.pdf' || args[0] !== '/' || !/^\s+at .*\n\s+at .*markGone|\.mark/mu.test(new Error().stack)) return split.apply(this, args)
      String.prototype.split = split
      window.__trapped = 'sync'
      throw new Error('test: the mark failed')
    }
  })
  // Its save comes a moment after the failure, and before the watcher would lead the tab to the new place.
  await highlight()
  go('gone')
  await until(() => page.evaluate(() => window.__trapped === 'sync'), 'the sync could not take note of it', 8000).catch(() => undefined)
  await sleep(AUTOSAVE)
  await until(() => quotes('Gezeichnet.famd') === 'Elektrische,Impuls', 'the mark in the file', 8000).catch(() => undefined)
  ok('the sync cannot take note of a renamed PDF: a mark made right then is under the new name, and no file under the old one', await page.evaluate(() => window.__trapped === 'sync') && quotes('Gezeichnet.famd') === 'Elektrische,Impuls' && !there('Zeichen.famd'), `${await page.evaluate(() => window.__trapped)}; ${quotes('Gezeichnet.famd')}; old: ${quotes('Zeichen.famd')}`)
  // Left to the watcher, the tab would follow a moment later or be called deleted, by chance.
  const lost = await alarms()
  ok('and the app did not take its own rename for one from outside', lost.length === 0, lost.join(' | '))
  if (await page.locator('.file-tree__rename-input').count()) await page.locator('.file-tree__rename-input').press('Escape')
  await alarms()

  // ---- 5. a rename that hangs ----------------------------------------------------------------------------------------
  await open('Haengt.md')
  hold('move')
  await rename('Haengt.md', 'Geschafft')
  await held('move')
  await type(' Beim Warten getippt.')
  const elsewhere = path.join(profile.home, 'Andere')
  fs.mkdirSync(elsewhere)
  profile.answerDialogs({ open: [elsewhere] })
  await page.keyboard.press('Control+,')
  await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  await page.locator('.settings-nav nav button', { hasText: /Dateien|Speicherort/u }).first().click()
  await page.evaluate(() => { window.__said = [] })
  await page.locator('.vault-path button').first().click()
  const answered = await until(() => page.evaluate(() => window.__said.some((text) => /Wechsel abgebrochen/u.test(text))), 'the app says that it stays', 15_000).then(() => true, () => false)
  ok('a rename that hangs: changing the folder does not wait for ever, it says that not everything is saved', answered && (await page.locator('.vault-path code').innerText()) === profile.vault)
  for (let press = 0; press < 4 && await page.locator('.settings-nav').count(); press += 1) { await page.keyboard.press('Escape'); await sleep(400) }
  go('move')
  await until(async () => (await textOf('Geschafft.md')).includes(' Beim Warten getippt.'), 'the words in the file', 12_000).catch(() => undefined)
  ok('when it goes on after all, the words are under the new name', (await textOf('Geschafft.md')).trimEnd() === `${TEXT('Haengt').trimEnd()} Beim Warten getippt.` && !there('Haengt.md'), JSON.stringify(await textOf('Geschafft.md')))

  await open('Zuletzt.md')
  hold('move')
  await rename('Zuletzt.md', 'Nie')
  await held('move')
  await type(' Vor dem Schliessen getippt.')
  await sleep(300)
  fs.appendFileSync(sign('commands'), 'close\n')
  const asked = await page.locator('.unsaved-dialog').first().waitFor({ timeout: 20_000 }).then(() => true, () => false)
  ok('closing the window meanwhile: it asks, and names the note', asked && /Zuletzt/u.test(await page.locator('.unsaved-dialog').first().innerText()), asked ? '' : 'no question')
  app.ending = true
  if (asked) await page.locator('.unsaved-dialog__quit').first().click()
  const closed = await until(() => app.child.exitCode !== null, 'the app is closed', 20_000).then(() => true, () => false)
  ok('and closes when told to', closed)
  await stop(app, browser).catch(() => undefined)
  for (const word of ['held-move', 'hold-move']) fs.rmSync(sign(word), { force: true })
  app = launch(profile);
  ({ browser, page } = await connect(app))
  const offered = await page.locator('.unsaved-dialog').first().waitFor({ timeout: 20_000 }).then(() => true, () => false)
  ok('the next start offers the words that could not be saved', offered && /Zuletzt/u.test(await page.locator('.unsaved-dialog').first().innerText()))
} catch (error) {
  const [open] = browser?.contexts()[0]?.pages().filter((candidate) => candidate.url().includes('index.html') && !candidate.url().includes('#')) ?? []
  if (process.env.FANOTES_SHOTS) await open?.screenshot({ path: path.join(process.env.FANOTES_SHOTS, 'end.png') }).catch(() => undefined)
  ok('the check ran to its end', false, error instanceof Error ? error.stack : String(error))
}
await end()
if (failed()) { console.error(`save follows rename: ${failed()} failed`); process.exit(1) }
console.log(`save follows rename: ${count()} checks passed`)
process.exit(0)
