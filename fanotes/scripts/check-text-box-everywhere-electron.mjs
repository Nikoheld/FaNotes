// The text of the boxes on a sheet is the note's text: it is found by the search through all notes, and it is in every export.
//   - a word that stands only in a box is found; the hit opens the note with that box on screen, also on a far page of a PDF note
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
    // No line of text at all: only boxes, one of them with a picture of the vault.
    Kasten: { body: '', boxes: [box('nur', 0.1, 0.2, 0.5, 'Nur im Kasten\n\n![Punkt](punkt.png)'), box('tief', 0.1, 1.2, 0.5, 'Weit unten')] },
  },
})
if (!app) process.exit(0)
const { page } = app
fs.writeFileSync(path.join(app.vault, 'punkt.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAoAAAAKCAIAAAACUFjqAAAAEklEQVR4nGP8z4APMOGVHbHSAEEsAROxCnMTAAAAAElFTkSuQmCC', 'base64'))
// A PDF note of 12 pages with a box on page 9.
const { PDFDocument } = await import('pdf-lib')
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')
const pdfDoc = await PDFDocument.create()
for (let number = 1; number <= 12; number += 1) pdfDoc.addPage([595, 842]).drawText(`Seite ${number}`, { x: 60, y: 760, size: 20 })
fs.writeFileSync(path.join(app.vault, 'Skript.famd'), serializeFamd('', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [{ ...box('pdf', 0.3, 0.6, 0.4, 'Merksatz Trägheitsmoment'), page: 9 }] }))
fs.writeFileSync(path.join(app.vault, 'Skript.pdf'), await pdfDoc.save())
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
  check('no page errors', app.pageErrors.length === 0, app.pageErrors.join(' | '))
} finally {
  await app.quit()
  app.cleanup()
  fs.rmSync(downloads, { recursive: true, force: true })
}
console.log(failed ? `text boxes everywhere: ${failed} failed` : 'text boxes everywhere: ok')
process.exit(failed ? 1 : 0)
