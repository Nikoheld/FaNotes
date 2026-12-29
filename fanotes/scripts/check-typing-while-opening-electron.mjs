// What is typed while a note opens belongs to the note that was chosen (real Electron under Xvfb, real key and mouse events).
// A note with much handwriting takes a moment to open. The keys typed meanwhile used to go into the old note or nowhere. Now
// every one of them is in the chosen note, in order and as one step for undo; what cannot get there is named in a notice and
// is in no other note. The list keeps its keyboard, a field keeps its keys.
// Needs `vite build` (or VITE_DEV_SERVER_URL), Xvfb and playwright-core (PLAYWRIGHT_CORE). TYPING_CPU sets the slowdown (default 4).
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import JSZip from 'jszip'
import { makePdf } from './lib/desktop-flow.mjs'
import { sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const { serializeFamd, emptyFamdPayload } = createRequire(import.meta.url)('../electron/famd.cjs')
const at = '2026-11-01T00:00:00.000Z'
const strokes = (count) => Array.from({ length: count }, (_, i) => ({ color: '#1d4ed8', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 40 }, (_, k) => ({ x: 0.1 + (k / 40) * 0.7, y: 0.02 + (i / count) * 0.95 + Math.sin(k / 4) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }))
const inkNote = (title) => serializeFamd(`# ${title}\n\nText.\n`, { ...emptyFamdPayload(at), paperStyle: 'lines', ink: { schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 3600, createdAt: at, updatedAt: at, strokes: strokes(5000) } })
const wordFile = async (line) => {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', `<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${line}</w:t></w:r></w:p></w:body></w:document>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}
const app = await startTextBoxApp({ settings: { storiesEnabled: true }, label: 'typing while a note opens', notes: {}, md: {
  'Klein.md': '# Klein\n\nText\n', 'Zwei.md': '# Zwei\n\nText\n', 'Weg.md': '# Weg\n\nText\n', 'Buch.pdf': makePdf(Array.from({ length: 30 }, () => '[0 0 595 842]')),
  'Tinte.famd': inkNote('Tinte'), 'Liste.famd': inkNote('Liste'),
  'Seite.html': '<!doctype html><title>Seite</title><p>Eine Seite.</p>', 'Bild.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'),
  'Brief.docx': await wordFile('Ein Brief.'),
} })
if (!app) process.exit(77)
const { page } = app
const cdp = await page.context().newCDPSession(page)
const CPU = Number(process.env.TYPING_CPU || 4)
const slow = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate })
let failed = 0
const ok = (name, pass, detail) => { if (!pass) failed += 1; console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${pass ? '' : `\n      ${JSON.stringify(detail).slice(0, 400)}`}`) }
const text = () => page.evaluate(() => document.querySelector('.cm-content')?.cmTile?.view?.state.doc.toString() ?? null)
const row = (name) => page.locator(`.file-tree__entry-button[data-path="${name}"]`).first()
const tab = (name) => page.locator('.note-tab', { hasText: name }).first()
const active = (name) => page.locator('.note-tab.active', { hasText: name }).waitFor({ timeout: 30_000 })
const notices = () => page.evaluate(() => [...document.querySelectorAll('.toast')].map((toast) => toast.innerText.replace(/\s+/gu, ' ')).filter((entry) => entry.includes('Nicht übernommen')))
const until = async (test, ms = 25_000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) if (await test()) return true; return false }
/** Opens a note in a tab that stays (a single click would take the place of the last one). */
const read = async (name) => { await row(name).dblclick(); await active(name.replace(/\.\w+$/u, '')); await sleep(900); return text() }

const key = (type, name, code, extra = {}) => cdp.send('Input.dispatchKeyEvent', { type, key: name, code, ...extra })
const digit = async (name) => {
  const index = await page.evaluate((title) => [...document.querySelectorAll('.note-tab')].findIndex((entry) => entry.innerText.includes(title)) + 1, name)
  const extra = { windowsVirtualKeyCode: 48 + index, modifiers: 2 }
  return () => [key('rawKeyDown', String(index), `Digit${index}`, extra), key('keyUp', String(index), `Digit${index}`, extra)]
}
const click = async (locator, inset = 40) => {
  const box = await locator.boundingBox()
  const send = (type) => cdp.send('Input.dispatchMouseEvent', { type, x: box.x + inset, y: box.y + box.height / 2, button: 'left', clickCount: 1 })
  return () => [send('mousePressed'), send('mouseReleased')]
}
const SPECIAL = { '\n': ['Enter', 'Enter', 13, '\r'], '\b': ['Backspace', 'Backspace', 8] }
/** Chooses a note and types on at once: nothing here waits for the app, like a person's hands. */
const chooseAndType = async (choose, typed, gap = 40) => {
  const sent = [...choose()]
  const start = Date.now()
  for (const [index, letter] of [...typed].entries()) {
    const wait = start + index * gap - Date.now()
    if (wait > 0) await sleep(wait)
    const [name, code, number, given] = SPECIAL[letter] ?? [letter, `Key${letter.toUpperCase()}`, letter.toUpperCase().charCodeAt(0), letter]
    sent.push(key('keyDown', name, code, { windowsVirtualKeyCode: number, ...(given ? { text: given } : {}) }), key('keyUp', name, code, { windowsVirtualKeyCode: number }))
  }
  await Promise.all(sent)
}
/** The caret at the end of the small note: the person is typing there. */
const typingInKlein = async () => { await slow(1); await row('Klein.md').dblclick(); await active('Klein'); await sleep(900); if (await page.locator('.editor-toolbar.is-ink').count()) { await page.keyboard.press('Control+d'); await sleep(500) } await page.locator('.cm-content').first().click(); await page.keyboard.press('Control+End'); await sleep(150) }
/** Takes typed text back, whatever number of steps it made. */
const undoTo = async (wanted) => { for (let step = 0; step < 12 && (await text()) !== wanted; step += 1) { await page.keyboard.press('Control+z'); await sleep(150) } }
const letters = (count, first = 0) => Array.from({ length: count }, (_, index) => String.fromCharCode(97 + ((first + index) % 26))).join('')
const without = (whole, part) => whole?.includes(part) ? whole.replace(part, '') : null

try {
  let klein = await read('Klein.md')
  // Every way to choose the note, 60 keys each.
  const word = letters(60)
  for (const [how, target, choose] of [
    ['a click in the list (first time)', 'Tinte.famd', () => click(row('Tinte.famd'))],
    ['a click on the tab', 'Tinte.famd', () => click(tab('Tinte'))],
    ['Ctrl+digit', 'Tinte.famd', () => digit('Tinte')],
    ['Ctrl+digit, small note', 'Zwei.md', () => digit('Zwei')],
  ]) {
    if (target === 'Zwei.md') await read('Zwei.md')
    const seen = how.includes('first') ? '# Tinte\n\nText.' : await read(target)
    await typingInKlein()
    const choice = await choose()
    await slow(CPU)
    await chooseAndType(choice, word)
    await until(async () => (await text())?.includes(word.slice(-5)))
    await slow(1); await sleep(300)
    const now = await text()
    ok(`${how}: all 60 letters are in the chosen note, in one piece`, without(now, word) === seen, { now: now?.slice(0, 160) })
    // The kept ones are one step; what is typed once the editor is there is ordinary typing with steps of its own.
    await undoTo(seen)
    ok(`${how}: undo takes them back and nothing else`, (await text()) === seen, { now: (await text())?.slice(0, 160) })
    ok(`${how}: none is in the old note`, (await read('Klein.md')) === klein, { old: (await text())?.slice(0, 160) })
  }

  // Enter and Backspace keep their place in the order; it is still one undo.
  const before = await read('Tinte.famd')
  await typingInKlein()
  let choice = await digit('Tinte')
  await slow(CPU)
  // Fast, so that all of it is typed before the editor is there.
  await chooseAndType(choice, 'abx\bc\nd', 3)
  await until(async () => /\nd/u.test(await text()))
  await slow(1); await sleep(300)
  ok('Backspace and Enter wait in their place', without(await text(), 'abc\nd') === before, { now: await text() })
  await page.keyboard.press('Control+z'); await sleep(200)
  ok('and one undo takes all of it back', (await text()) === before, { now: await text() })
  await undoTo(before)

  // A character that comes whole (dead key, emoji panel) while the old note is still on the screen.
  await typingInKlein()
  choice = await digit('Tinte')
  await slow(CPU)
  await Promise.all([...choice(), cdp.send('Input.insertText', { text: 'ê' }), cdp.send('Input.insertText', { text: 'ü' })])
  await until(async () => (await text())?.includes('êü'))
  await slow(1); await sleep(300)
  ok('ê and ü arrive whole', without(await text(), 'êü') === before, { now: await text() })
  await undoTo(before)
  ok('and none is in the old note', (await read('Klein.md')) === klein, { old: await text() })

  // The quick switcher.
  await typingInKlein()
  await page.keyboard.press('Control+o'); await page.locator('.command-palette input').waitFor(); await page.keyboard.type('Tinte'); await sleep(300)
  await slow(CPU)
  await chooseAndType(() => [key('rawKeyDown', 'Enter', 'Enter', { windowsVirtualKeyCode: 13 }), key('keyUp', 'Enter', 'Enter', { windowsVirtualKeyCode: 13 })], letters(30))
  await until(async () => (await text())?.includes(letters(30).slice(-5)))
  await slow(1); await sleep(300)
  ok('quick switcher: all letters are in the chosen note', without(await text(), letters(30)) === before, { now: await text() })
  await undoTo(before)
  ok('quick switcher: none is in the old note', (await read('Klein.md')) === klein, { old: await text() })

  // Another note is chosen before the first one could take the letters: a notice names them, no note has them.
  const zwei = await read('Zwei.md')
  await typingInKlein()
  choice = await digit('Tinte')
  const other = await digit('Zwei')
  await slow(CPU)
  await chooseAndType(() => [...choice()], 'verloren', 5)
  await chooseAndType(() => [...other()], 'neu', 5)
  await until(async () => (await text())?.includes('neu'))
  const said = await notices()
  await slow(1); await sleep(300)
  ok('another note chosen meanwhile: the notice names what was not taken', said.length === 1 && said[0].includes('„verloren“'), said)
  ok('another note chosen meanwhile: it has only its own letters', without(await text(), 'neu') === zwei, { now: await text() })
  await undoTo(zwei)
  ok('the first note has none of them', (await read('Tinte.famd')) === before, { now: await text() })
  ok('the old note has none of them', (await read('Klein.md')) === klein, { old: await text() })

  // The file is gone: the notice comes, the old note stays as it is.
  await typingInKlein()
  choice = await click(row('Weg.md'))
  await slow(CPU)
  for (const name of fs.readdirSync(app.vault)) if (name.startsWith('Weg.')) fs.rmSync(path.join(app.vault, name))
  await chooseAndType(choice, 'umsonst', 5)
  await until(async () => (await notices()).some((entry) => entry.includes('umsonst')), 20_000)
  ok('a note that does not open: the notice names what was not taken', (await notices()).some((entry) => entry.includes('„umsonst')), await notices())
  await slow(1)
  ok('a note that does not open: the old note has none of it', (await read('Klein.md')) === klein, { old: await text() })

  // A PDF has no text to type into: the old note does not get the letters.
  await read('Buch.pdf').catch(() => null)
  await typingInKlein()
  choice = await digit('Buch')
  await slow(CPU)
  await chooseAndType(choice, letters(30))
  await active('Buch'); await slow(1); await sleep(800)
  ok('a PDF: no letter is in the old note', (await read('Klein.md')) === klein, { old: await text() })

  // The old note stays on the screen, with the keyboard, until the window has drawn the file that was chosen. Here every drawing is
  // held back for a moment, so that letters fall into that gap on any machine: from the switch on for a PDF, else from the choice.
  await page.evaluate(() => {
    const post = MessagePort.prototype.postMessage
    MessagePort.prototype.postMessage = function postMessage(...message) {
      const wait = (window.__drawAt ?? 0) - performance.now()
      if (wait <= 0) return post.apply(this, message)
      setTimeout(() => post.apply(this, message), wait)
      return undefined
    }
  })
  const LATE_MS = 1500
  /** `converted`: the file is made into a PDF first. The old note stays in use until that PDF is opened, and keeps what is typed. */
  const gap = async (how, choose, { shown, pdf = false, keyboardStays = false, converted = false }) => {
    const kept = converted ? 'waehrend' : ''
    let old = klein
    // A notice of the case before would count as this one's.
    await until(async () => (await notices()).length === 0)
    await page.evaluate(([late, atSwitch]) => {
      window.__switched = !atSwitch
      window.__drawAt = atSwitch ? 0 : performance.now() + late
      const trace = []
      trace.push = (line) => {
        if (window.__switched || !/ms switch to /u.test(line)) return 0
        window.__switched = true
        window.__drawAt = performance.now() + late
        return 0
      }
      window.__handoffTrace = trace
    }, [LATE_MS, pdf])
    await Promise.all(choose())
    // A menu or dialog that closes gives the keyboard back to the note it was opened from.
    if (keyboardStays) await page.evaluate(() => document.querySelector('.cm-content')?.focus())
    if (converted) {
      await chooseAndType(() => [], kept)
      await sleep(300)
      old = await text()
      ok(`${how}: all letters typed while it is converted are in the old note`, without(old, kept) === klein && await page.evaluate(() => !window.__switched), { old })
      await until(() => page.evaluate(() => window.__switched))
    }
    let inGap = 0
    for (let index = 0; index < 60 && inGap < 8; index += 1) {
      const letter = letters(1, index)
      if (await page.evaluate(() => window.__switched && performance.now() < window.__drawAt)) inGap += 1
      await Promise.all([key('keyDown', letter, `Key${letter.toUpperCase()}`, { windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0), text: letter }), key('keyUp', letter, `Key${letter.toUpperCase()}`, { windowsVirtualKeyCode: letter.toUpperCase().charCodeAt(0) })])
      await sleep(40)
    }
    const stillOld = await text()
    await page.evaluate(() => { window.__handoffTrace = undefined })
    await shown()
    await sleep(400)
    ok(`${how}: letters were typed before it was drawn`, inGap >= 5, { inGap })
    ok(`${how}: none${converted ? ' typed after that' : ''} is in the old note`, (stillOld === null || stillOld === old), { stillOld })
    if (converted) {
      const saved = await read('Klein.md')
      ok(`${how}: the old note has exactly the letters typed until then, also when it is opened again`, without(saved, kept) === klein, { saved })
      await typingInKlein()
      for (const letter of saved.slice(klein.length)) if (letter) await page.keyboard.press('Backspace')
      await sleep(900)
    }
    return (await notices()).length === 1
  }
  const back = async (how) => { const now = await read('Klein.md'); ok(`${how}: the old note is as it was, also when it is opened again`, now === klein, { now }) ; if (now !== klein) await undoTo(klein) }
  for (const [how, choose] of [
    ['a PDF, Ctrl+digit', () => digit('Buch')],
    ['a PDF, its tab', () => click(tab('Buch'))],
    ['a PDF, the list', () => click(row('Buch.pdf'))],
  ]) {
    await typingInKlein()
    const told = await gap(how, await choose(), { shown: () => active('Buch'), pdf: true })
    if (how.includes('digit')) ok(`${how}: a notice names what was not taken`, told, await notices())
    await back(how)
  }
  {
    await read('Buch.pdf').catch(() => null); await typingInKlein()
    const how = 'a PDF, back in the history'
    await gap(how, () => [key('rawKeyDown', 'ArrowLeft', 'ArrowLeft', { windowsVirtualKeyCode: 37, modifiers: 1 }), key('keyUp', 'ArrowLeft', 'ArrowLeft', { windowsVirtualKeyCode: 37 })], { shown: () => active('Buch'), pdf: true })
    await back(how)
  }
  {
    const how = 'a web page'
    await typingInKlein()
    await gap(how, await click(row('Seite.html')), { shown: () => active('Seite'), keyboardStays: true })
    await back(how)
  }
  {
    // Files that become a PDF first. The first time it asks; from then on they open as their PDF.
    const convertedLate = 3000
    await row('Bild.png').click()
    await page.locator('[role="dialog"] button, [role="alertdialog"] button', { hasText: 'PDF-Notiz anlegen' }).click()
    await active('Bild'); await sleep(900)
    for (const [how, file, title] of [['a Word file, converted for the first time', 'Brief.docx', 'Brief'], ['a picture', 'Bild.png', 'Bild']]) {
      await typingInKlein()
      await app.answerLate('fanotes:import-office-document', convertedLate)
      await gap(how, await click(row(file)), { shown: () => active(title), pdf: true, keyboardStays: true, converted: true })
      await app.answerLate('fanotes:import-office-document', 0)
      await back(how)
    }
  }
  {
    const how = 'a story'
    await page.keyboard.press('Control+p'); await page.locator('.command-palette input').waitFor(); await page.keyboard.type('Neue Geschichte'); await sleep(300); await page.keyboard.press('Enter')
    await page.locator('.wm-scroll').waitFor({ timeout: 30_000 }); await sleep(600)
const leave = async () => { await page.locator('.wm-icon[title="Zurück zu den Notizen"]').first().click(); await page.locator('.wm-root').waitFor({ state: 'detached' }) }
    await leave()
    const story = page.locator('.file-tree__entry-button[data-path$=".story"]').first()
    await story.waitFor({ timeout: 20_000 })
    await typingInKlein()
    await gap(how, await click(story), { shown: () => page.locator('.wm-scroll').waitFor({ timeout: 30_000 }), keyboardStays: true })
    await leave()
    await back(how)
  }

  // The note that is on the screen, chosen once more: it has its editor, nothing waits.
  for (const [how, choose] of [['in the list', () => click(row('Klein.md'))], ['on its tab', () => click(tab('Klein'))]]) {
    await typingInKlein()
    const again = await choose()
    await chooseAndType(again, 'gleich')
    await sleep(700)
    ok(`the open note clicked again ${how}: the letters are in it at once`, without(await text(), 'gleich') === klein, { now: await text() })
    await undoTo(klein)
  }

  // The pen tools are out: nobody is typing, a letter is one of their shortcuts and waits for no note. The letters come close
  // together over the whole opening, so that some fall between the switch and the new editor.
  {
    await typingInKlein()
    await page.keyboard.press('Control+d'); await page.locator('.editor-toolbar.is-ink').waitFor(); await sleep(400)
    const pen = await click(tab('Tinte'))
    await page.evaluate(() => { window.__handoffTrace = [] })
    await slow(CPU)
    await chooseAndType(pen, 'k'.repeat(300), 8)
    await active('Tinte'); await slow(1); await sleep(1200)
    const waited = await page.evaluate(() => window.__handoffTrace.filter((entry) => entry.includes('held k')).length)
    ok('with the pen tools out, a note chosen on its tab: no letter waits for it', waited === 0, { waited })
    for (let step = 0; step < 40 && (await text()) !== before; step += 1) await page.keyboard.press('Control+z')
  }

  // The calendar is opened in front while the note is still being opened: no editor follows, so nothing waits any more.
  {
    await typingInKlein()
    const note = await digit('Tinte')
    await slow(CPU)
    const calendar = await click(page.locator('button[aria-label="Kalender öffnen"]'), 10)
    await Promise.all([...note(), ...calendar()])
    await until(() => page.evaluate(() => !document.querySelector('.paper-view')))
    await slow(1); await sleep(2500)
    // A click on a free place of the page: nothing has the focus.
    await page.evaluate(() => { document.activeElement?.blur(); window.__reached = []; window.addEventListener('keydown', (event) => window.__reached.push([event.key, event.target.tagName])) })
    await page.keyboard.press('q'); await page.keyboard.press(' ')
    const reached = await page.evaluate(() => window.__reached)
    ok('another page opened in front of the note: its keys reach it', reached.length === 2, { reached, active: await page.evaluate(() => document.querySelector('.note-tab.active')?.innerText) })
    await sleep(300)
    ok('and nothing is typed into the note behind it', (await read('Tinte.famd')) === before, { now: (await text())?.slice(0, 80) })
  }

  // A field keeps its keys, and the keyboard stays there when the note appears.
  await typingInKlein()
  const field = page.locator('.sidebar-search input').first()
  if (await field.isVisible()) {
    const first = await click(row('Liste.famd'))
    const second = await click(field)
    await slow(CPU)
    await chooseAndType(() => [...first(), ...second()], 'suche')
    await active('Liste'); await slow(1); await sleep(1200)
    // The search opens its own field over the list; what counts is the field that has the keyboard.
    const focused = await page.evaluate(() => ({ tag: document.activeElement?.tagName, value: document.activeElement?.value ?? null }))
    ok('a field the person goes to keeps its keys and the keyboard', focused.tag === 'INPUT' && focused.value === 'suche', focused)
    if (process.env.FANOTES_SHOT_DIR) { fs.mkdirSync(process.env.FANOTES_SHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(process.env.FANOTES_SHOT_DIR, 'field.png') }) }
    await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); await page.keyboard.press('Escape'); await sleep(500)
    ok('and the note that opened has none of them', (await read('Liste.famd')) === '# Liste\n\nText.', { now: await text() })
  } else ok('the sidebar has a search field', false, null)

  // Walking the list with the keyboard: a letter jumps to a name, nothing is kept for a note.
  await row('Klein.md').click(); await active('Klein'); await sleep(900)
  await row('Klein.md').focus()
  await page.keyboard.press('ArrowDown')
  const walked = await page.evaluate(() => document.activeElement?.getAttribute('data-path'))
  await row('Klein.md').focus()
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('z')
  const jumped = await page.evaluate(() => document.activeElement?.getAttribute('data-path'))
  ok('arrows and letters still walk the list', walked !== 'Klein.md' && walked !== null && jumped === 'Zwei.md', { walked, jumped })
  await slow(CPU)
  await chooseAndType(() => [key('keyDown', 'Enter', 'Enter', { windowsVirtualKeyCode: 13, text: '\r' }), key('keyUp', 'Enter', 'Enter', { windowsVirtualKeyCode: 13 }), key('keyDown', 'k', 'KeyK', { windowsVirtualKeyCode: 75, text: 'k' })], '')
  await active('Zwei'); await slow(1); await sleep(900)
  ok('a letter typed on the list after Enter is not typed into the note that opens', (await text()) === zwei, { now: await text() })
  klein = await read('Klein.md')
  ok('no page error', app.pageErrors.length === 0, app.pageErrors)
} catch (error) { failed += 1; console.log('FAIL ', error) } finally { await app.quit(); app.cleanup() }
console.log(failed ? `${failed} failed` : 'typing while a note opens: ok')
process.exit(failed ? 1 : 0)
