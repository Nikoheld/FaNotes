// The real desktop app (Electron under Xvfb, temp profile, made-up notes): the note chosen last stays, however long the
// handwriting of the note before it takes to save. A note clicked first used to come seconds after the user had gone back: the
// page changed without a click, and what was written then went into that other note.
// Every note has a stroke of its own, both files are counted, and every note that is on the screen for a moment is written down.
//   formats:  .md with .famd, .famd, .fanote and PDF, there and back while the save is held
//   moments:  a short delay, an answer that comes late, a late read; the pen on the sheet as the save ends; several times to
//             and fro; the same note twice; typed text; the second pane; Ctrl+digit; tabs brought back;
//             a picture converted again with two clicks; closed and killed
// PART=formats or PART=moments runs one half, CASE=<word> one moment (`only` below). Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, openFileTab, quit, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'
import { plainPdf } from './lib/pdf-mark-fixtures.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`last chosen note: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const profile = createProfile('last-chosen-', { diagnosticsNoticeSeen: true })
process.env.NODE_OPTIONS = `${process.env.NODE_OPTIONS ?? ''} --require=${path.join(root, 'scripts', 'lib', 'slow-ink-writes.cjs')}`.trim()
process.env.FANOTES_TEST_INK_WRITES = '1'
process.env.FANOTES_TEST_READ_DELAY = path.join(profile.temporary, 'read-delay')

const inVault = (name) => path.join(profile.vault, name)
const AT = '2026-12-01T08:00:00.000Z'
const text = (stem) => `# ${stem}\n\n${stem} beginnt so.\n`
const ink = (y) => ({ ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Tinte', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [{ id: `alt-${y}`, tool: 'pen', color: '#111111', width: 3, opacity: 1, points: Array.from({ length: 12 }, (_, at) => ({ x: 0.15 + at * 0.01, y, pressure: 0.5, time: at * 8 })) }] } })
const put = async (name, y) => {
  const stem = name.replace(/\.[^.]+$/u, '')
  if (name.endsWith('.fanote')) {
    fs.writeFileSync(inVault(name), (await store.core.writeFanote({
      kind: 'markdown', title: stem, created: AT, modified: AT, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
      entries: { 'note.md': new TextEncoder().encode(text(stem)), 'note.famd': new TextEncoder().encode(serializeFamd(text(stem), ink(y))), 'preview.pdf': store.placeholderPreviewPdf() },
      preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
    })).bytes)
    return
  }
  if (name.endsWith('.pdf')) fs.writeFileSync(inVault(name), await plainPdf())
  if (name.endsWith('.md')) fs.writeFileSync(inVault(name), text(stem))
  fs.writeFileSync(inVault(`${stem}.famd`), serializeFamd(name.endsWith('.pdf') ? '' : text(stem), ink(y)))
}
const PAIRS = [['Mathe.md', 'Physik.md'], ['Chemie.famd', 'Bio.famd'], ['Heft.fanote', 'Block.fanote'], ['Blatt.pdf', 'Karte.pdf']]
for (const [at, name] of [...PAIRS.flat(), 'Musik.md'].entries()) await put(name, 0.15 + at * 0.02)

fs.copyFileSync(path.join(root, 'build/icon.png'), inVault('Bild.png'))

const stemOf = (name) => name.replace(/\.[^.]+$/u, '')
const inkText = async (name) => (name.endsWith('.fanote') ? (await store.readFanoteFile(inVault(name))).archive.readText('note.famd') : fs.readFileSync(inVault(`${stemOf(name)}.famd`), 'utf8'))
const strokesIn = async (name) => { try { return parseFamd(await inkText(name)).payload.ink.strokes.length } catch { return -1 } }
const orders = path.join(profile.configHome, 'ink-writes.json')
const slow = (order) => (order ? fs.writeFileSync(orders, JSON.stringify(order)) : fs.rmSync(orders, { force: true }))

let app = null
let browser = null
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('last chosen note: timed out'); await end(); process.exit(1) }, 280_000).unref()
try {
  let page
  let cdp
  const start = async () => {
    app = launch(profile)
    ;({ browser, page } = await connect(app))
    page.setDefaultTimeout(15_000)
    await dismissNotices(page)
    cdp = await page.context().newCDPSession(page)
    // Every note that gets on the screen, also for a moment.
    await page.evaluate(() => {
      window.__shown = []
      const look = () => {
        const name = document.querySelector('.note-tab.active .note-tab-main')?.textContent?.trim() ?? ''
        if (name && window.__shown.at(-1) !== name) window.__shown.push(name)
      }
      look()
      new MutationObserver(look).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] })
    })
  }
  await start()
  const active = async () => (await page.locator('.note-tab.active').first().innerText()).trim()
  const isActive = (name) => page.locator('.note-tab.active').filter({ hasText: stemOf(name) }).first().waitFor()
  const open = async (name) => {
    await openFileTab(page, stemOf(name))
    await isActive(name)
    if (name.endsWith('.pdf')) await waitPdfRendered(page)
    else await page.locator('.cm-content').first().waitFor()
  }
  const ACTIVE = '.lw-drawing-board.is-input-active'
  const pen = async () => {
    if (!await page.locator(ACTIVE).count()) await page.locator('button[aria-label="Stift"]').first().click()
    await page.locator(ACTIVE).first().waitFor()
    await page.waitForFunction(() => {
      const surface = document.querySelector('.lw-drawing-board .lw-canvas-surface')
      return surface && getComputedStyle(surface).visibility === 'visible' && !document.querySelector('.paper-view[data-camera-restoring]')
    })
  }
  const lines = new Map()
  /** A stroke across the page; `meanwhile` happens while the pen is down. */
  const draw = async (meanwhile = null) => {
    const pointer = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.4 })
    const view = await page.locator('.paper-view').first().boundingBox()
    const note = await active()
    lines.set(note, (lines.get(note) ?? 0) + 1)
    const [x, y] = [view.x + Math.min(220, view.width / 3), view.y + 250 + 26 * (lines.get(note) % 18)]
    await pointer('mousePressed', x, y)
    for (let step = 1; step <= 20; step += 1) {
      await pointer('mouseMoved', x + step * 6, y + (step % 2 ? 5 : 0))
      await sleep(6)
      if (step === 8) await meanwhile?.()
    }
    await pointer('mouseReleased', x + 120, y)
  }
  const shown = () => page.evaluate(() => window.__shown.splice(0, window.__shown.length - 1))
  const comes = async (name, want) => until(async () => await strokesIn(name) === want, `${want} strokes in ${name}`, 15_000, 40).then(() => true, () => false)
  /** Both notes have their tabs; the first is on the screen with the pen, and both files are counted. */
  const ready = async (home, other) => {
    await open(other)
    await open(home)
    await pen()
    await shown()
    return { had: await strokesIn(home), otherHad: await strokesIn(other) }
  }
  /** The click there and the click back while the stroke is being saved. */
  const thereAndBack = async (home, other, go = () => openFile(page, stemOf(other))) => {
    await go()
    await sleep(200)
    await openFile(page, stemOf(home))
  }
  /** Long enough for the note clicked first to come if it still wants to. */
  const settled = async (home, other, had, otherHad, drawn, label) => {
    ok(`${label}: the strokes drawn before are in their note`, await comes(home, had + drawn), `${await strokesIn(home)} of ${had + drawn}`)
    await sleep(1500)
    const names = await page.evaluate(() => window.__shown)
    ok(`${label}: the note chosen last stays, the other one never shows`, (await active()).includes(stemOf(home)) && !names.some((name) => name.includes(stemOf(other))), names.join(' > '))
    await pen()
    await draw()
    ok(`${label}: what is written afterwards is in it`, await comes(home, had + drawn + 1), `${await strokesIn(home)} of ${had + drawn + 1}`)
    ok(`${label}: and the other note has nothing of it`, await strokesIn(other) === otherHad, `${await strokesIn(other)} of ${otherHad}`)
  }

  if (process.env.PART !== 'moments') {
    for (const [home, other] of PAIRS) {
      const { had, otherHad } = await ready(home, other)
      slow({ delay: true, archive: true })
      await draw()
      await thereAndBack(home, other)
      slow(null)
      await settled(home, other, had, otherHad, 1, path.extname(home))
    }
  }

  if (process.env.PART !== 'formats') {
    const [home, other] = PAIRS[0]
    const only = (label) => !process.env.CASE || label.includes(process.env.CASE)
    for (const [label, order] of [['a write 150 ms late', { delay: 150 }], ['a write 1.5 s late', { delay: 1500 }], ['an answer 1.5 s late', { after: 1500 }], ['a page read 0.8 s late', { delay: 600, read: 800 }]]) {
      if (!only(label)) continue
      const { had, otherHad } = await ready(home, other)
      slow(order)
      await draw()
      await thereAndBack(home, other)
      await settled(home, other, had, otherHad, 1, label)
      slow(null)
    }
    if (only('pen down')) {
      const { had, otherHad } = await ready(home, other)
      slow({ delay: true })
      await draw()
      await thereAndBack(home, other)
      await draw(async () => { slow(null); await comes(home, had + 1); await sleep(400) })
      await settled(home, other, had, otherHad, 2, 'the pen on the sheet as the save ends')
    }
    if (only('to and fro')) {
      const { had, otherHad } = await ready(home, other)
      slow({ delay: true })
      await draw()
      for (let turn = 0; turn < 3; turn += 1) { await thereAndBack(home, other); await draw() }
      slow(null)
      await settled(home, other, had, otherHad, 4, 'three times there and back, a stroke each time')
    }
    if (only('digit')) {
      const { had, otherHad } = await ready(home, other)
      const tabs = await page.locator('.note-tab').allInnerTexts()
      const digit = tabs.findIndex((name) => name.includes(stemOf(other))) + 1
      slow({ delay: true })
      await draw()
      await thereAndBack(home, other, () => page.keyboard.press(`Control+${digit}`))
      slow(null)
      await settled(home, other, had, otherHad, 1, `Ctrl+${digit} and a click back`)
    }
    if (only('third')) {
      // Another note is chosen instead of the first: that one comes, and only that one.
      await open('Musik.md')
      const { had } = await ready(home, other)
      slow({ delay: true })
      await draw()
      await openFile(page, stemOf(other))
      await sleep(200)
      await openFile(page, 'Musik')
      slow(null)
      await isActive('Musik.md')
      await sleep(1000)
      const names = await page.evaluate(() => window.__shown)
      ok('a third note chosen: it opens, the one before it never shows', (await active()).includes('Musik') && !names.some((name) => name.includes(stemOf(other))), names.join(' > '))
      ok('a third note chosen: the stroke is in its note', await comes(home, had + 1))
    }
    if (only('twice')) {
      const { had } = await ready(home, other)
      slow({ delay: true })
      await draw()
      await openFile(page, stemOf(other))
      await sleep(400)
      await openFile(page, stemOf(other))
      slow(null)
      await isActive(other)
      ok('the same note clicked twice while the save runs: it opens', await comes(home, had + 1) && (await active()).includes(stemOf(other)))
    }
    if (only('typed')) {
      // The pen is put away; the words belong to the note that was chosen last.
      const { had, otherHad } = await ready(home, other)
      slow({ delay: true })
      await draw()
      await page.locator('button[aria-label="Tastatur"]').first().click()
      await page.waitForFunction((wanted) => !document.querySelector(wanted), ACTIVE)
      await thereAndBack(home, other)
      await page.locator('.cm-content').first().click()
      await page.keyboard.press('Control+End')
      await page.keyboard.type(' Eins', { delay: 20 })
      slow(null)
      await comes(home, had + 1)
      await page.keyboard.type(' zwei drei vier fuenf sechs sieben acht neun zehn.', { delay: 30 })
      const read = (name) => fs.readFileSync(inVault(name), 'utf8')
      const typed = await until(() => read(home).split(' Eins zwei drei vier fuenf sechs sieben acht neun zehn.').length === 2 && read(home).startsWith(text(stemOf(home)).trimEnd()), 'the words', 8000).then(() => true, () => false)
      ok('typed on after going back: every word is in the note chosen last', typed, JSON.stringify(read(home).slice(-120)))
      ok('typed on after going back: the other note has none of it, no word and no stroke', read(other) === text(stemOf(other)) && await strokesIn(other) === otherHad, JSON.stringify(read(other).slice(-120)))
    }
    if (only('second pane')) {
      const { had, otherHad } = await ready(home, other)
      await page.locator('.file-tree__entry-button[data-path="Physik.md"]').first().click({ modifiers: ['Shift'] })
      await page.locator('.split-pane').first().waitFor()
      await sleep(600)
      await pen()
      slow({ delay: true })
      await draw()
      await thereAndBack(home, other)
      slow(null)
      const kept = await comes(home, had + 1)
      await sleep(1500)
      const second = await page.locator('.split-pane-head strong').first().innerText()
      ok('the note of the second pane clicked, then the first one again: the panes stay as they are', kept && second.includes(stemOf(other)) && await strokesIn(other) === otherHad, `second pane: ${second}`)
      await page.locator('button[aria-label="Teilung schließen"]').first().click()
    }
    if (only('tabs')) {
      // Tabs brought back are the app's work; a note chosen meanwhile stays on the screen, and the others get their tabs all the same.
      for (const name of [home, other, 'Musik.md']) await open(name)
      await page.locator('.tabs-close-all').first().click()
      await until(async () => await page.locator('.note-tab').count() === 0, 'every tab is closed')
      fs.writeFileSync(process.env.FANOTES_TEST_READ_DELAY, 'hold')
      await shown()
      await page.keyboard.press('Control+Shift+T')
      await sleep(300)
      ok('tabs brought back while another note is chosen: none was there yet at that click', await page.locator('.note-tab').count() === 0)
      await openFile(page, 'Bio')
      await sleep(300)
      fs.rmSync(process.env.FANOTES_TEST_READ_DELAY, { force: true })
      await isActive('Bio.famd').catch(() => undefined)
      await until(async () => (await page.locator('.note-tab').allInnerTexts()).filter((name) => /Mathe|Physik|Musik/u.test(name)).length === 3, 'the tabs are back', 15_000).catch(() => undefined)
      await sleep(1000)
      const tabs = (await page.locator('.note-tab').allInnerTexts()).map((name) => name.trim())
      const names = await page.evaluate(() => window.__shown)
      ok('tabs brought back while another note is chosen: that note stays, and every tab is there', names.slice(names.findIndex((name) => name.includes('Bio'))).length === 1 && (await active()).includes('Bio') && ['Mathe', 'Physik', 'Musik'].every((name) => tabs.some((tab) => tab.includes(name))), `${names.join(' > ')}; ${tabs.join(', ')}`)
    }
    if (only('converted')) {
      // "Neu umwandeln" clicked twice: the second click is refused while the first still works, and takes nothing from it.
      await open(home)
      const [held, hold] = [`${profile.dialogs}.held-call`, `${profile.dialogs}.hold-call`]
      fs.writeFileSync(hold, 'import-office-document')
      const again = async () => {
        await page.locator('.file-tree__entry-button[data-path="Bild.png"]').first().click({ button: 'right' })
        await page.getByRole('menuitem', { name: /Neu umwandeln/u }).click()
      }
      await again()
      await until(() => fs.existsSync(held), 'the conversion has begun')
      await again()
      await sleep(300)
      fs.rmSync(held)
      ok('"Neu umwandeln" clicked twice: the new PDF note opens', await isActive('Bild.pdf').then(() => true, () => false), await active())
    }
    if (only('made')) {
      // A new note is asked for and takes a moment; another note is chosen meanwhile. It is made all the same, in a tab behind.
      await open(home)
      await page.locator('button[aria-label="Tastatur"]').first().click()
      await page.waitForFunction((wanted) => !document.querySelector(wanted), ACTIVE)
      const before = (await page.locator('.note-tab').allInnerTexts()).length
      const [held, hold] = [`${profile.dialogs}.held-call`, `${profile.dialogs}.hold-call`]
      fs.writeFileSync(hold, 'create-note')
      await page.keyboard.press('Control+n')
      await until(() => fs.existsSync(held), 'the new note is asked for')
      await page.keyboard.type('Weg', { delay: 20 })
      await openFile(page, 'Bio')
      await isActive('Bio.famd')
      await shown()
      fs.rmSync(held)
      const tabs = () => page.locator('.note-tab').allInnerTexts()
      await until(async () => (await tabs()).length > before, 'the new note has its tab').catch(() => undefined)
      await sleep(1000)
      const names = await page.evaluate(() => window.__shown)
      const made = (await tabs()).map((name) => name.trim()).at(-1)
      ok('a new note that takes a moment, another one clicked meanwhile: that one stays, the new one has a tab', names.length === 1 && names[0].includes('Bio') && (await tabs()).length > before, `${names.join(' > ')}; ${(await tabs()).join(', ')}`)
      ok('and what was typed for the new note is not in the clicked one', !fs.readFileSync(inVault('Bio.famd'), 'utf8').includes('Weg') && !(await page.locator('.cm-content').first().innerText()).includes('Weg'))
      await page.locator('.note-tab').filter({ hasText: made }).first().click()
      await isActive(`${made}.md`)
      ok('and the new note opens with a click on its tab', await page.locator('.cm-content').first().waitFor().then(() => true, () => false), made)
      // Two new notes, the second asked for while the first is being made: the second is the one on the screen, with the typing.
      fs.writeFileSync(hold, 'create-note')
      await page.keyboard.press('Control+n')
      await until(() => fs.existsSync(held), 'the first of two is asked for')
      await page.keyboard.press('Control+n')
      await page.keyboard.type('Zweite', { delay: 20 })
      fs.rmSync(held)
      const typed = await until(() => fs.readdirSync(profile.vault).some((name) => /\.(?:md|famd)$/u.test(name) && fs.readFileSync(inVault(name), 'utf8').includes('Zweite')), 'the typing', 8000).then(() => true, () => false)
      ok('two new notes asked for at once: what is typed is in one of them', typed && (await page.locator('.cm-content').first().innerText()).includes('Zweite'), await active())
    }
    for (const how of ['closed', 'killed'].filter(only)) {
      const { had, otherHad } = await ready(home, other)
      slow({ delay: 1500 })
      await draw()
      await thereAndBack(home, other)
      await comes(home, had + 1)
      slow(null)
      await sleep(300)
      await pen()
      await draw()
      if (how === 'closed') { await quit(app, page); await until(() => app.exit, 'the app ends', 15_000) }
      else { await comes(home, had + 2); app.ending = true; process.kill(-app.child.pid, 'SIGKILL') }
      ok(`${how} right after it: both strokes are in their note, none in the other`, await strokesIn(home) === had + 2 && await strokesIn(other) === otherHad, `${await strokesIn(home)} of ${had + 2}, ${await strokesIn(other)} of ${otherHad}`)
      await stop(app, browser).catch(() => undefined)
      if (how === 'closed' && only('killed')) await start()
    }
  }
} catch (error) {
  ok('ran to its end', false, String(error?.stack ?? error).slice(0, 600))
} finally {
  await end()
}
console.log(`last chosen note: ${count() - failed()}/${count()} passed`)
process.exit(failed() || !count() ? 1 : 0)
