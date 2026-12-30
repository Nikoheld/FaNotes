// A typed note beside a PDF that owns `X.famd` (docs/FANOTE_FORMAT.md 11.6): what is not text either is stored safely, or the app says
// before it begins that it cannot be kept here. Never "saved" and then gone.
//   parts    box: a text box; link: a note link; section; paste: ink from another note; letters: typed text turned into handwriting;
//            picture: pasted, moved, a second one removed; sheet: a worksheet of the import dialog
//   text     each part alone, and with words typed in the same save
//   looked at after closing and reopening the note, after a restart, and after the automatic conversion into archives: the note has its
//            words and pictures, no line in it names the PDF's handwriting, the PDF's handwriting is all there, the note can be written on
// Real Electron under Xvfb, temp profile, made-up files. PARTS=<part>[,<part>]: only these. Needs `vite build` (dist/), xvfb-run, playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`note-parts-beside-pdf: skipped (${skip})`); process.exit(77) }
const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const store = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const { ok, failed } = createReporter()
const AT = '2026-11-01T08:00:00.000Z'
const PARTS = (process.env.PARTS ?? 'box,link,section,paste,letters,picture,sheet').split(',')
const STORED = new Set(['picture', 'sheet'])
const profile = createProfile('note-parts-', { shapeSnapSensitivity: 0 })
const at = (name) => path.join(profile.vault, name)
const read = (name) => { try { return fs.readFileSync(at(name)) } catch { return null } }
const stroke = (y) => ({ color: '#2457d6', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.3 + k * 0.008, y, t: k * 8, pressure: 0.5 })) })
const famdOf = (name, text, onPdf) => serializeFamd(text, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, id: `ink-${name}`, title: name, paperStyle: 'blank', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: [0.3, 0.33, 0.36].map(stroke), ...(onPdf ? { pdfLayout: { column: 700, top: 24, gap: 18, border: 1 } } : {}) } })
const textOf = (name) => `# ${name}\n\nDie Zelle hat einen Kern.\n`
const NOTES = PARTS.flatMap((part) => [{ part, name: `${part}-allein`, words: '' }, { part, name: `${part}-text`, words: `wort${part}` }])
const planted = new Map()
for (const { name } of NOTES) {
  fs.writeFileSync(at(`${name}.md`), textOf(name))
  fs.writeFileSync(at(`${name}.pdf`), makePdf(['[0 0 595 842]']))
  planted.set(name, Buffer.from(famdOf(name, `<!-- fanotes-ink:ink-${name} -->\n`, true)))
  fs.writeFileSync(at(`${name}.famd`), planted.get(name))
}
const own = `${textOf('Quelle')}\n<!-- fanotes-ink:ink-Quelle -->\n`
fs.writeFileSync(at('Quelle.md'), own)
fs.writeFileSync(at('Quelle.famd'), famdOf('Quelle', own, false))
fs.writeFileSync(path.join(profile.temporary, 'Aufgabe.pdf'), makePdf(['[0 0 595 842]']))
profile.answerDialogs({ open: [path.join(profile.temporary, 'Aufgabe.pdf')] })
const sheets = (text) => [...text.matchAll(/fanotes-worksheet:([\w-]+)/gu)].map((match) => match[1])
const placeOf = (id) => { try { return JSON.stringify(JSON.parse(fs.readFileSync(path.join(profile.vault, '.fanotes', 'worksheets', `${id}.json`), 'utf8')).placement ?? null) } catch { return 'none' } }

let app = null, browser = null, page = null, pen = null
const start = async () => {
  app = launch(profile)
  ;({ page, browser } = await connect(app, '.file-tree'))
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  pen = async (points) => {
    const base = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0][0], y: points[0][1], buttons: 1, clickCount: 1, ...base })
    for (const [i, [x, y]] of points.slice(1).entries()) for (let k = 1; k <= 6; k += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[i][0] + (x - points[i][0]) * k / 6, y: points[i][1] + (y - points[i][1]) * k / 6, buttons: 1, ...base }); await sleep(10) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1)[0], y: points.at(-1)[1], buttons: 0, clickCount: 1, ...base })
  }
}
const shot = async (label) => { if (process.env.FAMD_SHOTS) await page.screenshot({ path: path.join(process.env.FAMD_SHOTS, `parts-${label}.png`) }) }
// An archive stands in the list under the name of the note in it.
const row = (file) => page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file.replace(/\.fanote$/u, '.md'))}]`).or(page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(file)}]`)).first()
const open = async (file) => {
  await row(file).waitFor({ timeout: 30_000 })
  await row(file).click()
  await page.waitForFunction((title) => document.querySelector('.note-tab.active')?.textContent?.includes(title), file.replace(/(?: \(2\))?\.[^.]+$/u, ''), { timeout: 20_000 })
  await page.locator('.cm-content').first().waitFor({ timeout: 20_000 })
  await sleep(1200)
}
const penOn = async () => {
  if (!await page.locator('.lw-drawing-board.is-input-active').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ timeout: 20_000 })
  await sleep(700)
}
const penOff = async () => { if (await page.locator('.lw-drawing-board.is-input-active').count()) { await page.keyboard.press('Control+d'); await page.locator('.lw-drawing-board.is-input-active').first().waitFor({ state: 'detached', timeout: 10_000 }) } }
const palette = async (label) => {
  await page.keyboard.press('Control+Shift+P')
  await page.locator('.command-palette input').first().fill(label)
  await page.locator('.command-palette .palette-results button', { hasText: label }).first().click()
  await sleep(400)
}
const type = async (text) => { await page.locator('.cm-content').first().click(); await page.keyboard.press('Control+End'); await page.keyboard.insertText(text) }
const sheet = async () => { const box = await page.locator('.unified-note-view').first().boundingBox(); return { x: box.x + 240, y: box.y + 300 } }
const said = () => page.evaluate(() => [...document.querySelectorAll('.toast.is-why')].map((node) => node.textContent).join(' | '))
const quiet = async () => { for (const button of await page.locator('.toast button[aria-label*="chlie"]').all()) await button.click().catch(() => undefined); await sleep(250) }
const WHY = 'die Handschrift unter diesem Namen gehört zu ihm'
/** Pastes a picture of this colour where the caret stands. */
const paste = async (colour) => {
  const before = await page.locator('.worksheet-page').count()
  await page.evaluate(async (fill) => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 240, height: 160 })
    const draw = canvas.getContext('2d'); draw.fillStyle = fill; draw.fillRect(0, 0, 240, 160)
    const data = new DataTransfer()
    data.items.add(new File([await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'))], 'image.png', { type: 'image/png' }))
    document.activeElement.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
  }, colour)
  await until(async () => await page.locator('.worksheet-page').count() === before + 1, 'the picture is on the sheet', 15_000)
  await sleep(700)
}

/** What each part does. What cannot be kept hands back how many of it are on the page afterwards. */
const DO = {
  box: async () => { await palette('Textfeld einfügen'); const { x, y } = await sheet(); await page.mouse.click(x, y); await sleep(500); if (await page.locator('.note-text-field').count()) await page.keyboard.insertText('Im Feld'); return () => page.locator('.note-text-field').count() },
  link: async () => { await palette('Verlinkung setzen'); const { x, y } = await sheet(); await page.mouse.click(x, y); await sleep(1500); return async () => (await page.evaluate((file) => window.fanotes.readNoteLinks(file), current)).length },
  section: async () => { await penOn(); await page.locator('.lw-ink-more button').first().click(); await page.locator('button', { hasText: /^Abschnitt/u }).locator('visible=true').first().click(); await page.keyboard.press('Escape'); const { x, y } = await sheet(); await pen([[x, y]]); await sleep(500); return () => page.locator('.lw-ink-section-header').count() },
  paste: async () => {
    const goal = current
    await open('Quelle.md'); await penOn()
    for (const tool of ['write', 'lasso']) { await page.locator(`.lw-draw-toolbar button[data-ink-tool="${tool}"]`).click(); await sleep(300) }
    const area = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    const spot = (x, y) => [area.x + x * area.w, area.y + y * area.h]
    await pen([spot(0.25, 0.26), spot(0.5, 0.26), spot(0.5, 0.4), spot(0.25, 0.4), spot(0.25, 0.26)])
    await until(async () => await page.locator('.lw-selection-actions').count() === 1, 'the ink is chosen', 8000)
    await page.keyboard.press('Control+c'); await sleep(300)
    await open(goal); await penOn()
    await page.keyboard.press('Control+v')
    return inkCount
  },
  letters: async () => {
    await penOn()
    await page.locator('button[title^="Getippten Text"]').first().evaluate((button) => button.click())
    // Refused before somebody writes a text for nothing; where the dialog opens, the text is inserted.
    if (!await until(async () => await page.locator('.lw-tth-dialog').count() === 1, 'the dialog', 3000).then(() => true, () => false)) return inkCount
    await page.locator('.lw-tth-dialog [data-tth-control="text"]').fill('Hallo Welt')
    await page.waitForFunction(() => document.querySelector('.lw-tth-insert')?.disabled === false, null, { timeout: 20_000 })
    await page.locator('.lw-tth-insert').click()
    await sleep(700)
    return () => page.locator('.lw-tth-dialog').count().then((open) => (open ? 0 : 1))
  },
  picture: async () => {
    await page.locator('.cm-content').first().click(); await page.keyboard.press('Control+End')
    await paste('#c1121f')
    const [first] = await until(() => { const ids = sheets(read(current).toString()); return ids.length === 1 && placeOf(ids[0]) !== 'none' && ids }, 'the picture is in the file', 15_000)
    const before = placeOf(first)
    const box = await page.locator('.worksheet-page').first().boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 50, { steps: 8 }); await page.mouse.up()
    ok(`${current}: the moved picture is stored where it is`, await until(() => placeOf(first) !== before, 'the place', 10_000).then(() => true, () => false), placeOf(first))
    await page.keyboard.press('Escape')
    await page.locator('.cm-content').first().click(); await page.keyboard.press('Control+End')
    await paste('#1d3557')
    await until(() => sheets(read(current).toString()).length === 2, 'the second picture', 15_000)
    await page.locator('.worksheet-page').last().click(); await page.keyboard.press('Delete')
    ok(`${current}: the removed picture is out of the note`, await until(() => sheets(read(current).toString()).join() === first, 'one picture', 15_000).then(() => true, () => false), sheets(read(current).toString()).join())
  },
  sheet: async () => {
    await page.locator('[aria-label="Arbeitsblatt importieren"]').first().evaluate((button) => button.click())
    await page.locator('.worksheet-import-options button', { hasText: 'In aktuelle Notiz' }).click()
    await until(() => sheets(read(current).toString()).length === 1, 'the worksheet is in the file', 20_000)
  },
}
const inkCount = async () => { const value = await page.evaluate((file) => window.fanotes.readFamdInk(file), current).catch(() => null); return value ? JSON.parse(value.drawingJson).strokes?.length ?? 0 : 0 }
let current = ''
const kept = new Map()
const pictures = async (name) => { await open(name); return until(async () => await page.locator('.worksheet-page:not(.is-loading)').count() === 1, 'the picture is shown', 15_000).then(() => true, () => false) }
const same = (name) => Boolean(read(`${name}.famd`)?.equals(planted.get(name)))
const strokesOf = (source) => { try { return parseFamd(source).payload?.ink?.strokes?.length ?? 0 } catch { return -1 } }

const limit = setTimeout(async () => { console.error('note-parts-beside-pdf: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 540_000)
try {
  await start()
  for (const { part, name, words } of NOTES) {
    current = `${name}.md`
    await open(current)
    await quiet()
    if (words) await type(` ${words}`)
    const left = await DO[part]()
    if (STORED.has(part)) kept.set(name, sheets(read(current).toString())[0])
    else {
      const why = await until(async () => (await said()).includes(WHY), 'the sentence', 5000).then(() => true, () => false)
      if (!why) await shot(`${name}-silent`)
      ok(`${name}: the app says that this cannot be kept here, and why`, why, `${(await said()).slice(0, 160)}; ${await page.evaluate(() => [...document.querySelectorAll('[class*="toast"], [class*="notice"]')].map((node) => node.textContent).join(' | ').slice(0, 200))}`)
      ok(`${name}: and it does not stand on the page as if it were`, await left() === 0, String(await left()))
    }
    await penOff()
    if (words) await until(() => read(current).toString().includes(words), 'the words', 15_000).catch(() => undefined)
    await sleep(900)
    const text = read(current).toString()
    ok(`${name}: the words are saved, no line names a handwriting, the PDF's keeps every byte`, (!words || text.includes(words)) && text.includes('einen Kern.') && !text.includes('fanotes-ink:') && same(name), text.slice(-160))
    // Closed and opened again.
    await page.keyboard.press('Control+w')
    await sleep(300)
    if (STORED.has(part)) ok(`${name}: closed and opened again, the note shows it`, await pictures(current))
  }
  await quit(app, page)

  await start()
  for (const { part, name, words } of NOTES) {
    const text = read(`${name}.md`).toString()
    ok(`${name}: after a restart the same`, (!words || text.includes(words)) && (!kept.has(name) || (sheets(text).join() === kept.get(name) && await pictures(`${name}.md`))) && same(name), text.slice(-160))
  }
  await quit(app, page)

  // The automatic conversion of a vault on this device, with an archive for each file.
  const config = path.join(profile.userData, 'config.json')
  const saved = JSON.parse(fs.readFileSync(config, 'utf8'))
  fs.writeFileSync(config, JSON.stringify({ ...saved, settings: { ...saved.settings, experimentalFanoteFormat: true } }))
  await start()
  await until(() => NOTES.every(({ name }) => read(`${name}.fanote`) && read(`${name} (PDF).fanote`) && !read(`${name}.md`) && !read(`${name}.famd`)), 'every note is an archive', 120_000)
  for (const { part, name, words } of NOTES) {
    const [note, pdf] = [await store.readFanoteFile(at(`${name}.fanote`)), await store.readFanoteFile(at(`${name} (PDF).fanote`))].map(({ archive }) => archive)
    const text = await note.readText('note.md')
    ok(`${name}: converted, the note has its words${kept.has(name) ? ' and its picture' : ''}, and names no handwriting`, note.kind === 'markdown' && (!words || text.includes(words)) && !text.includes('fanotes-ink:') && (!kept.has(name) || sheets(text).join() === kept.get(name)), text.slice(-160))
    ok(`${name}: and the PDF has all of its own`, pdf.kind === 'pdf' && strokesOf(await pdf.readText('note.famd')) === 3 && (!note.names.includes('note.famd') || strokesOf(await note.readText('note.famd')) <= 0), pdf.names.join())
    current = `${name}.fanote`
    if (kept.has(name)) ok(`${name}: the archive shows it`, await pictures(current))
    else await open(current)
    await type(' danach')
    ok(`${name}: and can be written on`, await until(async () => (await (await store.readFanoteFile(at(current))).archive.readText('note.md')).includes('danach'), 'the next word', 15_000).then(() => true, () => false), (await said()).slice(0, 160))
  }
  await shot('converted')
  await quit(app, page)
} catch (error) {
  if (page) await shot(`failed-${current.replace(/\W+/gu, '-')}`).catch(() => undefined)
  ok('the check ran to its end', false, `${current}: ${error?.stack ?? error}`)
} finally {
  clearTimeout(limit)
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `note-parts-beside-pdf: ${failed()} failed` : 'note-parts-beside-pdf: ok')
process.exit(failed() ? 1 : 0)
