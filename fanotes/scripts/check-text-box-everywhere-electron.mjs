// The text of the boxes on a sheet is the note's text: it is found by the search through all notes, and it is in every export.
//   - a word that stands only in a box is found; the hit opens the note with that box on screen, also on a far page of a PDF note
//   - the ZIP of a folder has them too; a note whose boxes cannot be read is named as skipped, and its own export says why it stops
//   - a PDF note without ink has them in its PDF and its Word file
//   - the boxes on the blank pages next to a PDF are exported while those pages are shown; hidden, the message says they are left out
//   - boxes a closed browser tab kept come back although the note could not be read when it was opened
//   - a typed note exported as Markdown, LaTeX, Word and PDF has its boxes at the line they stand at, tables as tables
// Drives the real app (Electron under Xvfb) over CDP with a synthetic vault. Needs a built renderer (`vite build`), xvfb-run and
// playwright-core (PLAYWRIGHT_CORE). FANOTES_SHOT_DIR=<dir> saves screenshots and the exported files.
import './lib/test-run.cjs'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { captureDownload } from './lib/desktop-flow.mjs'
import { paragraph, sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const require = createRequire(import.meta.url)
const JSZip = require('jszip')
const long = Array.from({ length: 40 }, (_, i) => paragraph(i + 1)).join('\n\n')
const box = (key, x, y, width, text) => ({ id: `tf-${key}`, page: 1, x, y, width, fontSize: 16, text, updatedAt: 1000, aspect: 1 })
const app = await startTextBoxApp({
  label: 'text boxes everywhere',
  notes: {
    Physik: {
      body: `# Physik\n\n${long}\n`,
      boxes: [
        box('oben', 0.55, 0.25, 0.4, '| Größe | Einheit |\n| --- | ---: |\n| Kraft | Newton |\n\n- [ ] Formel lernen\n- [x] Heft kaufen'),
        box('unten', 0.55, 1.9, 0.4, 'Das **Zauberwort** heisst Drehimpuls.'),
      ],
    },
    // Boxes that are neither on screen at the top of the note nor where a long note first opens (further down).
    Oben: { body: `# Oben\n\n${long}\n`, boxes: [box('hoch', 0.55, 0.42, 0.4, 'Hier oben steht Hochsprung.')] },
    Sprung: { body: `# Sprung\n\n${long}\n`, boxes: [box('sprung', 0.55, 0.42, 0.4, 'Weiter oben steht Sprungziel.')] },
    // No line of text at all: only boxes, one of them with a picture of the vault.
    Kasten: { body: '', boxes: [box('nur', 0.1, 0.2, 0.5, 'Nur im Kasten\n\n![Punkt](punkt.png)'), box('tief', 0.1, 1.2, 0.5, 'Weit unten')] },
  },
})
if (!app) process.exit(77)
const { page } = app
fs.writeFileSync(path.join(app.vault, 'punkt.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP8z4APMOGVHbHSAEEsAROxCnMTAAAAAElFTkSuQmCC', 'base64'))
// A PDF note of 12 pages with a box on page 9.
const { PDFDocument } = await import('pdf-lib')
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const pdfDoc = await PDFDocument.create()
for (let number = 1; number <= 12; number += 1) pdfDoc.addPage([595, 842]).drawText(`Seite ${number}`, { x: 60, y: 760, size: 20 })
fs.writeFileSync(path.join(app.vault, 'Skript.famd'), serializeFamd('', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [{ ...box('pdf', 0.3, 0.6, 0.4, 'Merksatz Trägheitsmoment'), page: 9 }] }))
fs.writeFileSync(path.join(app.vault, 'Skript.pdf'), await pdfDoc.save())
// A PDF note with a box on its page 2 and one on the blank page next to it.
const sideDoc = await PDFDocument.create()
for (let number = 1; number <= 3; number += 1) sideDoc.addPage([595, 842]).drawText(`Blatt ${number}`, { x: 60, y: 760, size: 20 })
fs.writeFileSync(path.join(app.vault, 'Rand.famd'), serializeFamd('', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [{ ...box('mitte', 0.3, 0.6, 0.4, 'Auf der Seite'), page: 2 }, { ...box('rand', 0.3, 0.6, 0.4, 'Neben der Seite'), page: 2, side: true }] }))
fs.writeFileSync(path.join(app.vault, 'Rand.pdf'), await sideDoc.save())
// A folder for the ZIP: a note with a box, a plain one, and one whose companion cannot be read.
const folder = path.join(app.vault, 'Fach')
fs.mkdirSync(folder)
fs.writeFileSync(path.join(folder, 'Innen.famd'), serializeFamd('# Innen\n\nText innen.\n', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [box('innen', 0.3, 0.6, 0.4, 'Kasten im Ordner')] }))
fs.writeFileSync(path.join(folder, 'Schlicht.md'), '# Schlicht\n\nOhne Kasten.\n')
fs.writeFileSync(path.join(folder, 'Gesperrt.md'), '# Gesperrt\n\nText.\n')
fs.writeFileSync(path.join(folder, 'Gesperrt.famd'), serializeFamd('', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [box('zu', 0.3, 0.6, 0.4, 'Nicht lesbar')] }))
fs.chmodSync(path.join(folder, 'Gesperrt.famd'), 0o000)
for (const name of ['Rettung', 'Notanker']) {
  fs.writeFileSync(path.join(folder, `${name}.md`), `# ${name}\n\n${Array.from({ length: 14 }, (_, i) => paragraph(i + 1)).join('\n\n')}\n`)
  fs.writeFileSync(path.join(folder, `${name}.famd`), serializeFamd('', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [box('alt', 0.3, 0.3, 0.4, 'Schon gespeichert')] }))
}
const canLock = process.platform !== 'win32' && process.getuid() !== 0
const shots = process.env.FANOTES_SHOT_DIR
if (shots) fs.mkdirSync(shots, { recursive: true })
const downloads = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tb-out-'))
const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }) }
let failed = 0
const check = (label, condition, detail = '') => {
  if (!condition) failed += 1
  console.log(`${condition ? 'ok' : 'FAILED'} ${label}${condition || !detail ? '' : ` (${String(detail).slice(0, 400)})`}`)
}
const part = async (name, run) => {
  try { await run() } catch (error) {
    failed += 1
    console.log(`FAILED ${name}: ${String(error?.message ?? error).split('\n')[0]}`)
    await shot(`failure-${name.replace(/[^a-z0-9]+/giu, '-')}.png`).catch(() => undefined)
  }
}
/** `a`, `b`, … stand in `text` in this order. */
const inOrder = (text, ...parts) => { let from = 0; return parts.every((part) => { const at = text.indexOf(part, from); from = at + part.length; return at >= 0 }) }

try {
  await part('search', async () => {
    await page.locator('.file-tree__entry-button[data-path="Anfang.md"]').first().click()
    await page.locator('.cm-content', { hasText: 'beim Start offen' }).waitFor({ timeout: 30_000 })
    await page.keyboard.press('Control+Shift+F')
    await page.locator('.search-panel input').fill('Drehimpuls')
    const hit = page.locator('.search-results button', { hasText: 'Physik' }).first()
    const found = await hit.waitFor({ timeout: 15_000 }).then(() => true, () => false)
    check('a word that stands only in a text box is found', found, await page.locator('.search-panel').innerText())
    if (!found) return
    check('the hit shows the words of the box', (await hit.innerText()).includes('Zauberwort'), await hit.innerText())
    await shot('search-hit.png')
    await hit.click()
    const seen = await page.waitForFunction(() => {
      const field = document.querySelector('[data-note-text-field="tf-unten"]')?.closest('.note-text-field')
      const r = field?.getBoundingClientRect()
      return Boolean(r && getComputedStyle(field).opacity !== '0' && r.top >= 80 && r.bottom <= innerHeight)
    }, null, { timeout: 15_000 }).then(() => true, () => false)
    await sleep(1500)
    const still = await page.locator('.note-text-field:has([data-note-text-field="tf-unten"])').evaluate((node) => { const r = node.getBoundingClientRect(); return { top: r.top, bottom: r.bottom, height: innerHeight } })
    check('the hit opens the note with that box on screen, and it stays there', seen && still.top >= 80 && still.bottom <= still.height, JSON.stringify(still))
    await shot('search-opened.png')
    await page.keyboard.press('Escape')
  })

  await part('search in a PDF note', async () => {
    await page.locator('.file-tree__entry-button[data-path="Skript.pdf"]').first().waitFor({ timeout: 30_000 })
    await page.locator('.search-panel input').fill('Trägheitsmoment').catch(async () => { await page.keyboard.press('Control+Shift+F'); await page.locator('.search-panel input').fill('Trägheitsmoment') })
    const hit = page.locator('.search-results button', { hasText: 'Skript' }).first()
    await hit.waitFor({ timeout: 30_000 })
    await hit.click()
    const visible = () => page.evaluate(() => {
      const field = document.querySelector('[data-note-text-field="tf-pdf"]')?.closest('.note-text-field')
      const r = field?.getBoundingClientRect()
      return Boolean(r && getComputedStyle(field).opacity !== '0' && r.top >= 80 && r.bottom <= innerHeight)
    })
    for (let tries = 0; tries < 60 && !(await visible()); tries += 1) await sleep(250)
    await sleep(2000)
    check('a hit in a box of a PDF note opens it at that page, and it stays there', await visible())
    await shot('search-pdf.png')
    await page.keyboard.press('Escape')
  })

  /** Records in every frame from now on whether the box is on screen, and how far the note is scrolled. */
  const record = (id) => page.evaluate((key) => {
    const frames = []
    window.fanotesCheckFrames = frames
    const look = () => {
      const node = document.querySelector(`[data-note-text-field="${key}"]`)?.closest('.note-text-field')
      if (node) { const place = node.getBoundingClientRect(); frames.push([place.top < innerHeight - 20 && place.bottom > 100 && getComputedStyle(node).opacity !== '0', Math.round(node.closest('.unified-note-view')?.scrollTop ?? -1)]) }
      if (window.fanotesCheckFrames === frames) requestAnimationFrame(look)
    }
    look()
  }, id)
  const recorded = () => page.evaluate(() => { const frames = window.fanotesCheckFrames; window.fanotesCheckFrames = null; return frames })
  const course = (frames) => frames.filter((frame, index) => !index || frame.join() !== frames[index - 1].join()).slice(0, 25).join(' ')

  await part('a hit in a note that was not open yet', async () => {
    await page.keyboard.press('Control+Shift+F')
    await page.locator('.search-panel input').fill('Hochsprung')
    const hit = page.locator('.search-results button', { hasText: 'Oben' }).first()
    await hit.waitFor({ timeout: 15_000 })
    await record('tf-hoch')
    await hit.click()
    await page.locator('[data-note-text-field="tf-hoch"]').first().waitFor({ state: 'attached', timeout: 30_000 })
    await sleep(3000)
    const frames = await recorded()
    check('a hit further up in a note that was not open yet is on screen, and stays there', frames.length > 20 && frames.slice(-20).every(([seen]) => seen), course(frames))
    const losses = frames.filter(([seen], index) => !seen && frames[index - 1]?.[0]).length
    check('the sheet does not jump back and forth on the way', losses <= 1, `${losses} times off the screen again: ${course(frames)}`)
    await shot('hit-first-open.png')
    // Whoever scrolls away is not pulled back.
    await page.mouse.move(800, 500)
    await page.mouse.wheel(0, 1500)
    await sleep(700)
    check('and the note can be scrolled away from it', !(await page.locator('.note-text-field:has([data-note-text-field="tf-hoch"])').first().evaluate((node) => { const place = node.getBoundingClientRect(); return place.top < innerHeight - 20 && place.bottom > 100 })))
    await page.keyboard.press('Escape')
  })

  await part('a search hit whose note does not open', async () => {
    if (!canLock) { console.log('skipped: a file nobody may read (root or Windows)'); return }
    const file = path.join(app.vault, 'Sprung.famd')
    await page.keyboard.press('Control+Shift+F')
    await page.locator('.search-panel input').fill('Sprungziel')
    const hit = page.locator('.search-results button', { hasText: 'Sprung' }).first()
    await hit.waitFor({ timeout: 15_000 })
    fs.chmodSync(file, 0o000)
    await hit.click()
    await sleep(2500)
    check('the note of the hit cannot be opened', !(await page.locator('[data-note-text-field="tf-sprung"]').count()))
    fs.chmodSync(file, 0o600)
    await page.keyboard.press('Escape')
    await record('tf-sprung')
    await page.locator('.file-tree__entry-button[data-path="Sprung.famd"]').first().click()
    await page.locator('[data-note-text-field="tf-sprung"]').first().waitFor({ state: 'attached', timeout: 30_000 })
    await sleep(3000)
    const frames = await recorded()
    await shot('hit-not-opened.png')
    check('opened from the list later, it does not jump to the box', frames.length > 20 && !frames.some(([seen]) => seen), course(frames))
  })

  const pdfText = async (file) => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), verbosity: 0 }).promise
    let text = ''
    let images = 0
    for (let number = 1; number <= pdf.numPages; number += 1) {
      const sheet = await pdf.getPage(number)
      text += `${(await sheet.getTextContent()).items.map((item) => item.str).join(' ')} `
      images += (await sheet.getOperatorList()).fnArray.filter((fn) => fn === pdfjs.OPS.paintImageXObject || fn === pdfjs.OPS.paintInlineImageXObject).length
    }
    return { flat: text.replace(/\s+/gu, ''), images }
  }
  const dialog = page.locator('.note-export-dialog')
  const exportAs = async (format) => {
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
    await dialog.waitFor({ state: 'visible', timeout: 15_000 })
    await dialog.locator(`[data-format="${format}"]`).click()
    const file = await captureDownload(page, { downloads }, () => dialog.locator('.primary-button').click())
    await dialog.waitFor({ state: 'hidden', timeout: 30_000 })
    if (shots) fs.copyFileSync(file, path.join(shots, path.basename(file)))
    return file
  }

  await part('exports', async () => {
    await page.locator('.search-panel button[aria-label="Suche schließen"]').click({ timeout: 2000 }).catch(() => undefined)
    await app.openNote('Physik', 2)
    /** The number of the last paragraph that begins above the top of the box, as the sheet shows it. */
    const paragraphAbove = async (id) => {
      const field = page.locator(`.note-text-field:has([data-note-text-field="${id}"])`)
      // With the wheel, like a person: a scroll by script is undone while the note goes back to where it was read last.
      const paper = await page.locator('.unified-paper').first().boundingBox()
      await page.mouse.move(Math.max(paper.x, 300) + 20, 500)
      for (let tries = 0; tries < 40; tries += 1) {
        const off = await field.evaluate((node) => { const r = node.getBoundingClientRect(); return (r.top + r.bottom) / 2 - innerHeight / 2 })
        const before = await field.evaluate((node) => node.getBoundingClientRect().top)
        if (Math.abs(off) < 200) break
        await page.mouse.wheel(0, Math.max(-600, Math.min(600, off)))
        await sleep(300)
        // The top of the note is reached.
        if (tries > 3 && await field.evaluate((node) => node.getBoundingClientRect().top) === before) break
      }
      const read = () => field.evaluate((node) => {
        const top = node.getBoundingClientRect().top
        const above = [...document.querySelectorAll('.markdown-editor:not(.is-embedded) .cm-line')].filter((line) => /^Absatz \d+:/u.test(line.textContent) && line.getBoundingClientRect().top <= top)
        return Number(/\d+/u.exec(above.at(-1)?.textContent ?? '')?.[0] ?? 0)
      })
      // The editor draws the lines around the box a moment after the scroll: the answer counts once it stays.
      let last = -1
      for (let tries = 0; tries < 30; tries += 1) {
        await sleep(500)
        const now = await read()
        if (now > 0 && now === last) return now
        last = now
      }
      await shot(`above-${id}.png`)
      return last
    }
    const upper = await paragraphAbove('tf-oben')
    const lower = await paragraphAbove('tf-unten')
    const markdown = fs.readFileSync(await exportAs('markdown'), 'utf8')
    check(`Markdown: the boxes stand where the sheet shows them (after paragraph ${upper} and ${lower})`,
      upper > 0 && lower > upper && lower < 40 && inOrder(markdown, `Absatz ${upper}:`, '| Kraft | Newton |', `Absatz ${upper + 1}:`, `Absatz ${lower}:`, 'Zauberwort', `Absatz ${lower + 1}:`, 'Absatz 40:'),
      markdown.replace(/Der schnelle braune Fuchs springt über den faulen Hund\./gu, '…'))
    check('Markdown: the table keeps its lines together', markdown.includes('\n\n| Größe | Einheit |\n| --- | ---: |\n| Kraft | Newton |\n\n- [ ] Formel lernen\n- [x] Heft kaufen\n\n'), markdown.slice(0, 900))
    const tex = fs.readFileSync(await exportAs('latex'), 'utf8')
    check('LaTeX: the boxes are in it, the table as a table', inOrder(tex, 'Absatz 1:', 'Kraft & Newton', 'Zauberwort', 'Absatz 40:'), tex.slice(-1500))
    const xml = await (await JSZip.loadAsync(fs.readFileSync(await exportAs('docx')))).file('word/document.xml').async('string')
    check('Word: the boxes are in it, the table as a table', inOrder(xml, 'Absatz 1:', '<w:tbl>', 'Newton', '</w:tbl>', 'Zauberwort', 'Absatz 40:'))
    const { flat } = await pdfText(await exportAs('pdf'))
    check('PDF: the boxes are in it, the table drawn', inOrder(flat, 'Absatz1:', 'Kraft', 'Newton', 'Zauberwort', 'Absatz40:') && !/\|Kraft|---/u.test(flat), flat.slice(0, 700))
  })
  await part('a note with only boxes', async () => {
    await app.openNote('Kasten', 2)
    // A note with pictures is a ZIP: the text and its pictures.
    const packed = await JSZip.loadAsync(fs.readFileSync(await exportAs('markdown')))
    const markdown = await packed.file('Kasten/Kasten.md')?.async('string') ?? ''
    const picture = /!\[Punkt\]\(([^)]+)\)/u.exec(markdown)?.[1]
    check('only boxes, Markdown: both are there, the picture too', inOrder(markdown, 'Nur im Kasten', '![Punkt](', 'Weit unten') && Boolean(picture && packed.file(`Kasten/${picture}`)), `${markdown} ${Object.keys(packed.files)}`)
    const tex = fs.readFileSync(await exportAs('latex'))
    check('only boxes, LaTeX: a file with the picture', tex.length > 200 && (tex.subarray(0, 2).toString() === 'PK' || tex.toString('utf8').includes('Nur im Kasten')))
    const word = await JSZip.loadAsync(fs.readFileSync(await exportAs('docx')))
    const xml = await word.file('word/document.xml').async('string')
    check('only boxes, Word: text and picture', inOrder(xml, 'Nur im Kasten', '<w:drawing>', 'Weit unten') && Object.keys(word.files).some((name) => /media\//u.test(name)), xml.slice(-800))
    const { flat, images } = await pdfText(await exportAs('pdf'))
    check('only boxes, PDF: text and picture', inOrder(flat, 'NurimKasten', 'Weitunten') && images >= 1, `${flat} ${images} pictures`)
  })
  await part('a PDF note without ink', async () => {
    await page.locator('.file-tree__entry-button[data-path="Skript.pdf"]').first().click()
    await page.locator('[data-note-text-field="tf-pdf"]').first().waitFor({ state: 'attached', timeout: 30_000 })
    await sleep(1500)
    check('the PDF note has no ink board', !(await page.locator('.lw-drawing-board').count()))
    const { flat } = await pdfText(await exportAs('pdf'))
    check('PDF note, PDF: the box is on its page', inOrder(flat, 'Seite9', 'MerksatzTrägheitsmoment', 'Seite10'), flat)
    const xml = await (await JSZip.loadAsync(fs.readFileSync(await exportAs('docx')))).file('word/document.xml').async('string')
    check('PDF note, Word: the text of the box is in it', xml.includes('Merksatz Trägheitsmoment'), xml.slice(-600))
    if (!canLock) { console.log('skipped: a file nobody may read (root or Windows)'); return }
    await page.locator('.file-tree__entry-button[data-path="Kasten.famd"]').first().click()
    await sleep(1000)
    fs.chmodSync(path.join(app.vault, 'Skript.famd'), 0o000)
    await page.locator('.file-tree__entry-button[data-path="Skript.pdf"]').first().click()
    await page.locator('[data-pdf-page="1"]').first().waitFor({ state: 'attached', timeout: 30_000 })
    await sleep(1500)
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
    await dialog.locator('[data-format="pdf"]').click()
    await dialog.locator('.primary-button').click()
    const told = await dialog.locator('[role="alert"]').innerText({ timeout: 15_000 }).catch(() => '')
    fs.chmodSync(path.join(app.vault, 'Skript.famd'), 0o600)
    check('PDF note: an export whose boxes cannot be read stops and says so', told === 'Die Textfelder dieser Notiz konnten nicht gelesen werden. Es wurde nichts exportiert.', told)
    await dialog.locator('button', { hasText: /Abbrechen|Schließen/u }).first().click({ timeout: 5_000 }).catch(() => undefined)
    await dialog.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => undefined)
  })
  await part('boxes on the blank pages next to a PDF', async () => {
    await page.locator('.file-tree__entry-button[data-path="Rand.pdf"]').first().click()
    await page.locator('[data-note-text-field="tf-mitte"]').first().waitFor({ state: 'attached', timeout: 30_000 })
    await sleep(1500)
    const notes = () => page.locator('.toast, [role="status"], [role="alert"]').allInnerTexts().then((all) => all.join(' '))
    const LEFT_OUT = 'Textfelder auf den ausgeblendeten Seiten neben dem PDF sind nicht enthalten. Schalte „Leere Seiten daneben“ ein, um sie mit zu exportieren.'
    const show = async (on) => {
      const toggle = page.locator('.pdf-note-toolbar button[aria-label="Leere Seiten daneben"]').first()
      if ((await toggle.getAttribute('aria-pressed') === 'true') !== on) await toggle.click()
      await page.locator('[data-pdf-side-page="2"]').first().waitFor({ state: on ? 'attached' : 'detached', timeout: 20_000 })
      await page.locator('[data-note-text-field="tf-rand"]').first().waitFor({ state: on ? 'attached' : 'detached', timeout: 20_000 })
      await sleep(2000)
    }
    const exportsWith = async (on, ink) => {
      await show(on)
      const name = `${ink ? 'with' : 'without'} ink, side pages ${on ? 'shown' : 'hidden'}`
      check(`${name}: the ink board is ${ink ? '' : 'not '}there`, Boolean(await page.locator('.lw-drawing-board').count()) === ink || (on && !ink))
      for (const format of ['pdf', 'docx']) {
        // The message of the export before must not be taken for this one.
        for (let tries = 0; tries < 80 && (await notes()).includes('gespeichert.'); tries += 1) await sleep(250)
        const file = await exportAs(format)
        let said = ''
        for (let tries = 0; tries < 20 && !said.includes('gespeichert.'); tries += 1) { said = await notes(); await sleep(100) }
        const text = format === 'pdf' ? (await pdfText(file)).flat : (await (await JSZip.loadAsync(fs.readFileSync(file))).file('word/document.xml').async('string')).replace(/<[^>]+>/gu, '').replace(/\s+/gu, '')
        check(`${name}, ${format}: the box of the page is in it, the one next to it ${on ? 'after it' : 'is not'}`, on ? inOrder(text, 'AufderSeite', 'NebenderSeite') : text.includes('AufderSeite') && !text.includes('NebenderSeite'), text)
        check(`${name}, ${format}: the message ${on ? 'names nothing left out' : 'says what is left out, and how to get it'}`, said.includes('gespeichert.') && said.includes(LEFT_OUT) === !on, said)
        if (!on) await shot(`side-hidden-${ink ? 'ink-' : ''}${format}.png`)
      }
    }
    await exportsWith(false, false)
    await exportsWith(true, false)
    await show(false)
    await page.locator('button[aria-label="Stift"]').first().click()
    await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
    await sleep(1000)
    const sheet = await page.evaluate(() => { const r = document.querySelector('[data-pdf-page="1"]').getBoundingClientRect(); return { x: r.left + r.width / 2, y: Math.max(200, r.top + 150) } })
    await page.mouse.move(sheet.x, sheet.y)
    await page.mouse.down()
    for (let step = 1; step <= 12; step += 1) await page.mouse.move(sheet.x + step * 8, sheet.y + (step % 3) * 12)
    await page.mouse.up()
    await sleep(1500)
    await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click()
    await sleep(1500)
    await exportsWith(false, true)
    await exportsWith(true, true)
    await show(false)
  })
  await part('the ZIP of a folder', async () => {
    const row = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Fach' }).first()
    await row.click({ button: 'right' })
    const file = await captureDownload(page, { downloads }, () => page.locator('[role=menuitem]', { hasText: 'Ordner als ZIP exportieren' }).click())
    const zip = await JSZip.loadAsync(fs.readFileSync(file))
    const names = Object.keys(zip.files)
    const inner = await zip.file('Fach/Innen.md')?.async('string') ?? ''
    check('folder ZIP: the box follows after the text of its note', inOrder(inner, 'Text innen.', 'Kasten im Ordner'), `${inner} ${names}`)
    // The app reads every note without the blank space at its end.
    const plain = await zip.file('Fach/Schlicht.md')?.async('string')
    check('folder ZIP: a note without boxes is unchanged', plain === '# Schlicht\n\nOhne Kasten.', `${JSON.stringify(plain)} ${names}`)
    if (!canLock) { console.log('skipped: a file nobody may read (root or Windows)'); return }
    const said = (await page.locator('.toast, [role="status"], [role="alert"]').allInnerTexts()).join(' ')
    check('folder ZIP: a note whose boxes cannot be read is named as skipped', !zip.file('Fach/Gesperrt.md') && /Übersprungen.*Gesperrt/u.test(said), `${said} ${names}`)
    if (!(await page.locator('.file-tree__entry-button[data-path="Fach/Gesperrt.md"]').count())) await row.click()
    await page.locator('.file-tree__entry-button[data-path="Fach/Gesperrt.md"]').first().click()
    await page.locator('.cm-content', { hasText: 'Gesperrt' }).waitFor({ timeout: 30_000 })
    await sleep(1500)
    await page.locator('button[aria-label="Weitere Notizaktionen"]').first().click()
    await page.locator('[role=menuitem][aria-label="Exportieren …"]').click()
    await dialog.locator('[data-format="markdown"]').click()
    await dialog.locator('.primary-button').click()
    const told = await dialog.locator('[role="alert"]').innerText({ timeout: 15_000 }).catch(() => '')
    check('an export whose boxes cannot be read stops and says so', told === 'Die Textfelder dieser Notiz konnten nicht gelesen werden. Es wurde nichts exportiert.', told)
    await shot('unreadable-boxes.png')
    await dialog.locator('button', { hasText: 'Abbrechen' }).first().click()
    await dialog.waitFor({ state: 'detached', timeout: 5_000 }).catch(() => undefined)

    /** On the sheet, where no other box is: a click on one opens that one. */
    const placeBox = async (text) => {
      await page.keyboard.press('Alt+Shift+T')
      await page.locator('.note-text-layer.is-placing').first().waitFor({ timeout: 10_000 })
      const spot = await page.evaluate(() => {
        const paper = document.querySelector('.unified-paper').getBoundingClientRect()
        const taken = [...document.querySelectorAll('.note-text-field')].map((node) => node.getBoundingClientRect())
        for (let y = Math.min(780, paper.bottom - 50); y > Math.max(150, paper.top); y -= 20) if (taken.every((box) => y + 60 < box.top || y - 20 > box.bottom)) return { x: paper.left + paper.width * 0.5, y }
        return null
      })
      if (!spot) throw new Error(`no free place for "${text}"`)
      await page.mouse.click(spot.x, spot.y)
      await page.locator('.note-text-field .cm-content').first().waitFor({ timeout: 10_000 })
      await page.keyboard.type(text)
      await page.keyboard.press('Escape')
      await sleep(1500)
    }
    // A closed browser tab kept a box; the note cannot be read as it opens. The box comes back with the first read that
    // works (Rettung) or with the first save that does (Notanker), and a later save does not take the kept copy away.
    for (const [name, way] of [['Rettung', 'read'], ['Notanker', 'save']]) {
      const file = path.join(folder, `${name}.famd`)
      const texts = () => (parseFamd(fs.readFileSync(file, 'utf8')).payload?.textFields ?? []).map((item) => item.text).sort()
      const old = box('alt', 0.3, 0.3, 0.4, 'Schon gespeichert')
      await page.evaluate(([key, kept]) => localStorage.setItem(key, kept), [`fanotes-text-field-rescue:Fach/${name}.md`, JSON.stringify({ fields: [old, { ...box('kept', 0.3, 0.2, 0.4, 'Aus dem Tab'), updatedAt: 2000 }], base: [old], at: 2000 })])
      fs.chmodSync(file, 0o000)
      await page.locator(`.file-tree__entry-button[data-path="Fach/${name}.md"]`).first().click()
      await page.locator('.cm-content', { hasText: name }).waitFor({ timeout: 30_000 })
      // The app itself asks once more after two seconds: that is over before the file can be read again.
      await sleep(3000)
      if (way === 'save') await placeBox('Neu eins')
      fs.chmodSync(file, 0o600)
      if (way === 'read') await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
      await sleep(1000)
      await placeBox('Neu zwei')
      const wanted = ['Aus dem Tab', ...(way === 'save' ? ['Neu eins'] : []), 'Neu zwei', 'Schon gespeichert'].join('|')
      for (let tries = 0; tries < 24 && texts().join('|') !== wanted; tries += 1) await sleep(250)
      check(`a box a closed tab kept is saved after the first ${way} that works`, texts().join('|') === wanted, texts().join('|'))
      check('and it is on screen', (await page.locator('.note-text-layer').first().innerText()).includes('Aus dem Tab'))
      await placeBox('Neu drei')
      for (let tries = 0; tries < 24 && !texts().includes('Neu drei'); tries += 1) await sleep(250)
      check('it is still there after the next save, and the copy is gone', texts().includes('Aus dem Tab') && await page.evaluate((key) => localStorage.getItem(key), `fanotes-text-field-rescue:Fach/${name}.md`) === null, texts().join('|'))
      await shot(`rescued-${name}.png`)
    }
    await page.locator('.file-tree__entry-button[data-path="Fach/Gesperrt.md"]').first().click()
    await page.locator('.cm-content', { hasText: 'Gesperrt' }).waitFor({ timeout: 30_000 })
    await sleep(1500)

    // A box made while the stored ones are unknown: once the file can be read, both are there, on screen and on disk.
    const locked = path.join(folder, 'Gesperrt.famd')
    await placeBox('Neuer Kasten')
    fs.chmodSync(locked, 0o600)
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    const stored = () => (parseFamd(fs.readFileSync(locked, 'utf8')).payload?.textFields ?? []).map((item) => item.text).sort()
    const onScreen = async () => (await page.locator('.note-text-layer').first().innerText())
    for (let tries = 0; tries < 40 && !(await onScreen()).includes('Nicht lesbar'); tries += 1) await sleep(250)
    check('the stored boxes appear beside it when they can be read again', inOrder((await onScreen()).split('\n').sort().join('\n'), 'Neuer Kasten', 'Nicht lesbar'), await onScreen())
    await page.locator('.file-tree__entry-button[data-path="Kasten.famd"]').first().click()
    for (let tries = 0; tries < 40 && stored().length < 2; tries += 1) await sleep(250)
    check('and no stored box is overwritten', stored().join('|') === 'Neuer Kasten|Nicht lesbar', stored().join('|'))
  })
  check('no page errors', app.pageErrors.length === 0, app.pageErrors.join(' | '))
} finally {
  await app.quit()
  app.cleanup()
  fs.rmSync(downloads, { recursive: true, force: true })
}
console.log(failed ? `text boxes everywhere: ${failed} failed` : 'text boxes everywhere: ok')
process.exit(failed ? 1 : 0)
