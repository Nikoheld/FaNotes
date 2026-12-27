// Real Electron: opening a note writes nothing into it. 2026-12-25: a note whose handwriting ended near the right or
// bottom edge of its page was written again by the first opening alone (a larger page, a random hidden mark), so two
// devices that only looked at the same note ended up with two versions; handwriting beyond the edge (another app, an
// older file) was pinned to the edge by that write and flattened for good.
//   read   the vault opened note by note on two "devices" (two copies of the folder, two window sizes), with .md + ink,
//          .famd, a PDF with ink, text boxes only, and the same as .fanote: every file is what it was before, on both
//          (its reading statistics are written on purpose and left out)
//   edge   handwriting beyond the right and the bottom edge: shown in place, reachable, whole in the PDF export (the
//          code of preview.pdf), the text boxes where they were, and still nothing written
//   write  the first stroke there: the page is saved larger once, every stroke and box on the same spot (px), one undo
//          takes back that stroke alone, the reopened note looks the same
//   box    a text box typed in before any stroke: saved together with the page it stands on
//   again  a note open like that, and then its page is loaded again or its board made anew: another device's version (a
//          stroke more, a stroke erased, other boxes, the page already grown there), a tab switch, the split view, a version
//          that comes right after the first stroke here. The boxes and links stay on their spot, also in the file after the
//          next edit
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profiles only.
// Run: node scripts/check-open-writes-nothing-electron.mjs   (OPEN_WRITES_PARTS=read,edge for some of the parts)
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { convertFixtureVault } from './lib/fanote-fixture.mjs'
import { holdNoteWrite } from './lib/hold-note-write.mjs'

const require = createRequire(import.meta.url)
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !process.env.DISPLAY && !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`open writes nothing electron: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('open writes nothing electron: skipped (no playwright-core)'); process.exit(77) }
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs')

const { ok, failed, count } = createReporter()
const parts = new Set((process.env.OPEN_WRITES_PARTS || 'read,edge,again,keep').split(','))
const AT = '2026-11-01T00:00:00.000Z'
const [W, H] = [900, 1273]
const RIGHT = '#ff00ff'
const BELOW = '#00b050'
// Strokes in page px; a page of W x H.
const line = (x, y, { color = '#202333', length = 160 } = {}) => ({ color, baseWidth: 4, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_, k) => ({ x: (x + k * length / 29) / W, y: (y + Math.sin(k / 3) * 5) / H, t: k * 8, pressure: 0.5 })) })
const links = (id) => [{ id: `nl-${id}`, sourcePath: `${id}.famd`, targetPath: 'Anfang.md', page: 1, x: 0.7, y: 0.4, style: 'text', label: 'Anfang', aspect: Math.round((H / W) * 1e6) / 1e6 }]
const page = (strokes) => ({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: W, sourceHeight: H, createdAt: AT, updatedAt: AT, strokes })
const boxes = (id) => [
  { id: `tf-${id}-1`, page: 1, x: 0.12, y: 0.62, width: 0.42, fontSize: 18, text: 'Textfeld: getippter Text.' },
  { id: `tf-${id}-2`, page: 1, x: 0.5, y: 0.3, width: 0.3, fontSize: 16, text: 'Mit Bezug', aspect: Math.round((H / W) * 1e6) / 1e6 },
]
const inside = [line(80, 420), line(300, 470), line(520, 520)]
const nearEdges = [...inside, line(720, 560), line(100, 1200)]
const beyond = [...inside, line(860, 600, { color: RIGHT, length: 240 }), line(120, 1420, { color: BELOW })]
const famd = (body, strokes, fields = []) => serializeFamd(body, { ...emptyFamdPayload(AT), ...(strokes ? { ink: page(strokes) } : {}), paperStyle: 'lines', textFields: fields })
const text = (name) => `# ${name}\n\nEin Absatz mit etwas Text.\n`

const writeNotes = (vault, names) => {
  const files = {
    Mitte: () => ({ 'Mitte.famd': famd(text('Mitte'), inside) }),
    Rand: () => ({ 'Rand.famd': famd(text('Rand'), nearEdges, boxes('rand')) }),
    Markdown: () => ({ 'Markdown.md': `${text('Markdown')}\n<!-- fanotes-ink:markdown -->\n`, 'Markdown.famd': famd(`${text('Markdown')}\n<!-- fanotes-ink:markdown -->\n`, nearEdges) }),
    Blatt: () => ({ 'Blatt.pdf': makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Blatt'), 'Blatt.famd': famd('', nearEdges) }),
    Felder: () => ({ 'Felder.famd': famd(text('Felder'), null, boxes('felder')) }),
    Lang: () => ({ 'Lang.famd': famd(`# Lang\n\n${Array.from({ length: 40 }, (_, n) => `Absatz ${n} mit einem Satz, der über die ganze Zeile geht und dann noch etwas weiter.`).join('\n\n')}\n`, nearEdges, boxes('lang')) }),
    Hinaus: () => ({ 'Hinaus.famd': famd(text('Hinaus'), beyond, boxes('hinaus')) }),
    Anfang: () => ({ 'Anfang.md': '# Anfang\n\nText\n' }),
  }
  for (const name of names) for (const [file, bytes] of Object.entries(files[name]())) fs.writeFileSync(path.join(vault, file), bytes)
}

// What a file says, without its reading statistics. Left out too: this device's own version history (.fanotes/history)
// and the picture of a .fanote for other apps (preview.pdf), rendered from the unchanged note in the background when it is missing or old.
const famdContent = (raw) => { const { markdown, payload } = parseFamd(raw.toString('utf8')); const { pageStats: _stats, ...rest } = payload ?? {}; return JSON.stringify([markdown, rest]) }
const vaultContent = async (vault) => {
  const out = {}
  for (const name of fs.readdirSync(vault, { recursive: true }).map(String).filter((file) => !file.startsWith('.') && /\.(?:md|famd|pdf|fanote)$/u.test(file)).sort()) {
    const raw = fs.readFileSync(path.join(vault, name))
    if (!name.endsWith('.fanote')) { out[name] = name.endsWith('.famd') ? famdContent(raw) : raw.toString('base64'); continue }
    for (const [entry, bytes] of await (await store.readFanoteFile(path.join(vault, name))).archive.readAll()) {
      if (entry === 'preview.pdf') continue
      const value = Buffer.from(bytes)
      out[`${name}/${entry}`] = entry.endsWith('.famd') ? famdContent(value) : value.toString('base64')
    }
  }
  return out
}
const differences = (before, after) => [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((name) => before[name] !== after[name])

const start = async (profile, size, scale = '1') => {
  const app = launch(profile, [`--force-device-scale-factor=${scale}`])
  const { browser, page: view } = await connect(app)
  await dismissNotices(view)
  const cdp = await view.context().newCDPSession(view)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: size[0], height: size[1], deviceScaleFactor: 0, mobile: false })
  await sleep(800)
  return { app, browser, page: view, cdp }
}
const openNote = async (view, name) => {
  const row = view.locator('.file-tree__entry-button[data-path]')
  const target = await row.evaluateAll((nodes, own) => nodes.map((node) => node.dataset.path).find((file) => file.replace(/\.[^.]+$/u, '') === own), name)
  await view.evaluate((file) => document.querySelector(`.file-tree__entry-button[data-path="${CSS.escape(file)}"]`).click(), target)
  await view.waitForFunction((own) => document.querySelector('.note-tab.active')?.textContent.includes(own), name, { timeout: 30_000 })
  // Longer than the ink autosave (about a second after the page is painted) and the box save.
  await sleep(3200)
}

/** Opens every note once on two copies of a folder; `convert`: the folder holds .fanote archives. */
const readPart = async (label, convert) => {
  const names = ['Mitte', 'Rand', 'Markdown', 'Blatt', 'Felder', 'Lang', 'Hinaus', 'Anfang']
  const first = createProfile('open-writes-a-', { experimentalFanoteFormat: convert })
  const second = createProfile('open-writes-b-', { experimentalFanoteFormat: convert })
  try {
    writeNotes(first.vault, names)
    if (convert) await convertFixtureVault(first.vault)
    fs.rmSync(second.vault, { recursive: true })
    fs.cpSync(first.vault, second.vault, { recursive: true, preserveTimestamps: true })
    const before = await vaultContent(first.vault)
    const device = async (profile, size) => {
      const { app, browser, page: view } = await start(profile, size)
      try {
        const wrote = []
        let last = before
        for (const name of names) {
          await openNote(view, name)
          const now = await vaultContent(profile.vault)
          const changed = differences(last, now)
          if (changed.length) wrote.push(`${name}: ${changed.join(', ')}`)
          last = now
        }
        await quit(app, view)
        await sleep(300)
        const changed = differences(last, await vaultContent(profile.vault))
        if (changed.length) wrote.push(`quit: ${changed.join(', ')}`)
        return wrote
      } finally { await stop(app, browser) }
    }
    const [left, right] = await Promise.all([device(first, [1040, 820]), device(second, [1440, 900])])
    ok(`${label}: opening every note writes nothing (narrow window)`, !left.length, left.join(' | '))
    ok(`${label}: opening every note writes nothing (wide window)`, !right.length, right.join(' | '))
    const apart = differences(await vaultContent(first.vault), await vaultContent(second.vault))
    ok(`${label}: two devices that only opened the notes hold the same files`, !apart.length, apart.join(', '))
  } finally { first.dispose(); second.dispose() }
}

// Where the ink of one colour is, in px of the sheet; the view is scrolled to `at` first (a person scrolling there).
const inkAt = (view, color, at) => view.evaluate(async ({ hex, x, y }) => {
  const scroller = document.querySelector('.paper-view')
  const paper = document.querySelector('.unified-paper')
  const zoom = paper.getBoundingClientRect().width / paper.offsetWidth
  const box = () => paper.getBoundingClientRect()
  const frame = scroller.getBoundingClientRect()
  scroller.scrollTop += box().top + y * zoom - (frame.top + frame.height / 2)
  scroller.scrollLeft += box().left + x * zoom - (frame.left + frame.width / 2)
  await new Promise((resolve) => setTimeout(resolve, 900))
  const want = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16))
  const sheet = box()
  let left = Infinity; let top = Infinity; let right = -Infinity; let bottom = -Infinity; let pixels = 0
  for (const canvas of paper.querySelectorAll('canvas')) {
    const context = canvas.width && canvas.height ? canvas.getContext('2d', { willReadFrequently: true }) : null
    if (!context) continue
    const rect = canvas.getBoundingClientRect()
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data
    for (let py = 0; py < canvas.height; py += 1) for (let px = 0; px < canvas.width; px += 1) {
      const i = (py * canvas.width + px) * 4
      if (data[i + 3] < 200 || want.some((value, channel) => Math.abs(data[i + channel] - value) > 40)) continue
      const sx = rect.left + px * rect.width / canvas.width
      const sy = rect.top + py * rect.height / canvas.height
      // Only what the pane really shows counts.
      if (sx < frame.left || sx > frame.right || sy < frame.top || sy > frame.bottom) continue
      pixels += 1
      left = Math.min(left, sx); right = Math.max(right, sx); top = Math.min(top, sy); bottom = Math.max(bottom, sy)
    }
  }
  return { pixels, left: (left - sheet.left) / zoom, right: (right - sheet.left) / zoom, top: (top - sheet.top) / zoom, bottom: (bottom - sheet.top) / zoom, sheet: [paper.offsetWidth, paper.offsetHeight] }
}, { hex: color, ...at })
const boxPlaces = (view) => view.evaluate(() => {
  const paper = document.querySelector('.unified-paper').getBoundingClientRect()
  const zoom = paper.width / document.querySelector('.unified-paper').offsetWidth
  return [...document.querySelectorAll('.note-text-field')].map((node) => { const rect = node.getBoundingClientRect(); return [(rect.left - paper.left) / zoom, (rect.top - paper.top) / zoom, rect.width / zoom] })
})
const apart = (left, right) => (left.length === right.length ? Math.max(0, ...left.flatMap((row, index) => row.map((value, k) => Math.abs(value - right[index][k])))) : Infinity)
const place = (found) => `${found.pixels} px at ${[found.left, found.right, found.top, found.bottom].map((value) => Math.round(value)).join(' ')}, sheet ${found.sheet.join(' x ')}`
// The PDF of the open sheet, by the code that makes preview.pdf and the export: the box of each stroke colour on its page.
const exportedInk = async (view) => {
  const data = await view.evaluate(async () => {
    const board = document.querySelector('.lw-drawing-board')
    let handle = null
    for (const key of Object.keys(board).filter((name) => name.startsWith('__reactFiber$'))) for (let fiber = board[key]; fiber && !handle; fiber = fiber.return) if (typeof fiber.ref?.current?.exportInkDocument === 'function') handle = fiber.ref.current
    const bytes = await handle.exportInkDocument('pdf', { format: 'pdf', pageSize: 'a4', margins: 'normal', includeTitle: true, pageNumbers: false, paperBackground: false, annotations: true }, 'Vorschau')
    let out = ''
    for (let i = 0; i < bytes.length; i += 32_768) out += String.fromCharCode(...bytes.subarray(i, i + 32_768))
    return btoa(out)
  })
  if (process.env.OPEN_WRITES_DUMP) fs.writeFileSync(process.env.OPEN_WRITES_DUMP, Buffer.from(data, 'base64'))
  const document = await pdfjs.getDocument({ data: new Uint8Array(Buffer.from(data, 'base64')), useSystemFonts: false, verbosity: 0 }).promise
  const found = {}
  for (let number = 1; number <= document.numPages; number += 1) {
    const sheet = await document.getPage(number)
    const { fnArray, argsArray } = await sheet.getOperatorList()
    let matrix = [1, 0, 0, 1, 0, 0]
    const saved = []
    let color = ''
    fnArray.forEach((fn, index) => {
      const args = argsArray[index]
      if (fn === pdfjs.OPS.save) saved.push([matrix, color])
      else if (fn === pdfjs.OPS.restore) [matrix, color] = saved.pop() ?? [matrix, color]
      else if (fn === pdfjs.OPS.transform) matrix = pdfjs.Util.transform(matrix, args)
      else if (fn === pdfjs.OPS.setStrokeRGBColor || fn === pdfjs.OPS.setFillRGBColor) color = typeof args[0] === 'string' ? args[0].toLowerCase() : `#${[...args].slice(0, 3).map((value) => Math.round(value).toString(16).padStart(2, '0')).join('')}`
      else if (fn === pdfjs.OPS.constructPath && args.at(-1)?.length === 4) {
        const [x0, y0, x1, y1] = args.at(-1)
        const a = pdfjs.Util.applyTransform ? [x0, y0] : [x0, y0]
        const corner = (x, y) => [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]]
        const [left, low] = corner(...a)
        const [right, high] = corner(x1, y1)
        const entry = found[color] ??= { left: Infinity, right: -Infinity, low: Infinity, high: -Infinity, page: number, size: sheet.view.slice(2) }
        entry.left = Math.min(entry.left, left, right); entry.right = Math.max(entry.right, left, right); entry.low = Math.min(entry.low, low, high); entry.high = Math.max(entry.high, low, high)
      }
    })
  }
  return found
}
const inkOf = (file) => { const { payload } = parseFamd(fs.readFileSync(file, 'utf8')); return { ink: payload.ink, boxes: payload.textFields ?? [] } }
// Largest distance (px) between the same strokes of two saved pages, from the page's text origin.
const strokesApart = (a, b) => {
  let worst = 0
  a.strokes.forEach((stroke, index) => stroke.points.forEach((point, k) => {
    const other = b.strokes[index]?.points[k]
    if (!other) { worst = Infinity; return }
    worst = Math.max(worst, Math.abs((other.x * b.sourceWidth - (b.sourceOriginX ?? 0)) - (point.x * a.sourceWidth - (a.sourceOriginX ?? 0))), Math.abs((other.y * b.sourceHeight - (b.sourceOriginY ?? 0)) - (point.y * a.sourceHeight - (a.sourceOriginY ?? 0))))
  }))
  return worst
}

const edgePart = async (label, size, scale) => {
  const profile = createProfile('open-writes-edge-', { shapeSnapSensitivity: 0, beautifyHandwriting: false })
  const file = path.join(profile.vault, 'Hinaus.famd')
  const typed = path.join(profile.vault, 'Tippen.famd')
  writeNotes(profile.vault, ['Hinaus', 'Mitte', 'Anfang'])
  fs.writeFileSync(typed, famd(text('Tippen'), beyond, boxes('tippen')))
  // The same boxes on a page of the same size whose ink stays inside: where they belong.
  fs.writeFileSync(path.join(profile.vault, 'Vergleich.famd'), famd(text('Vergleich'), inside, boxes('vergleich')))
  const { app, browser, page: view, cdp } = await start(profile, size, scale)
  try {
    const stored = fs.readFileSync(file, 'utf8')
    await openNote(view, 'Vergleich')
    const wanted = await boxPlaces(view)
    await openNote(view, 'Hinaus')
    const right = await inkAt(view, RIGHT, { x: 980, y: 600 })
    ok(`${label}: ink beyond the right edge is shown where it was written`, right.pixels > 100 && Math.abs(right.left - 858) < 6 && Math.abs(right.right - 1102) < 6 && Math.abs(right.top - 593) < 6, place(right))
    const below = await inkAt(view, BELOW, { x: 200, y: 1420 })
    ok(`${label}: ink beyond the bottom edge is shown where it was written`, below.pixels > 100 && Math.abs(below.left - 118) < 6 && Math.abs(below.right - 282) < 6 && Math.abs(below.top - 1413) < 6, place(below))
    const shown = await boxPlaces(view)
    ok(`${label}: the text boxes stand where they stand without that ink`, shown.length === 2 && apart(shown, wanted) < 1, `${apart(shown, wanted).toFixed(2)} px`)
    const pdf = await exportedInk(view)
    const whole = (entry, ratio) => Boolean(entry) && entry.left >= 0 && entry.right <= entry.size[0] && entry.low >= 0 && entry.high <= entry.size[1] && (entry.right - entry.left) / Math.max(0.01, entry.high - entry.low) > ratio
    ok(`${label}: both are whole in the PDF (preview, export)`, whole(pdf[RIGHT], 8) && whole(pdf[BELOW], 6), JSON.stringify([pdf[RIGHT], pdf[BELOW]]))
    await openNote(view, 'Anfang')
    ok(`${label}: opened, scrolled through and left, the file is the same`, famdContent(Buffer.from(stored)) === famdContent(fs.readFileSync(file)))

    // The first stroke, right beside the ink that lies outside the stored page.
    await openNote(view, 'Hinaus')
    await inkAt(view, BELOW, { x: 200, y: 1420 })
    await view.keyboard.press('Control+d')
    await view.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(900)
    const spot = await view.evaluate(() => { const paper = document.querySelector('.unified-paper'); const rect = paper.getBoundingClientRect(); const zoom = rect.width / paper.offsetWidth; return { x: rect.left + 340 * zoom, y: rect.top + 1425 * zoom } })
    const before = inkOf(file)
    const versions = []
    const watch = setInterval(() => { try { const now = JSON.stringify(inkOf(file).ink); if (now !== versions.at(-1)) versions.push(now) } catch { /* being replaced */ } }, 40)
    const pen = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x, y: spot.y, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: spot.x, y: spot.y, buttons: 1, clickCount: 1, ...pen })
    for (let step = 1; step <= 40; step += 1) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x + step * 3, y: spot.y + Math.sin(step / 4) * 8, buttons: 1, ...pen }); await sleep(8) }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: spot.x + 120, y: spot.y, buttons: 0, clickCount: 1, ...pen })
    await until(() => inkOf(file).ink.strokes.length === before.ink.strokes.length + 1, 'the stroke is saved', 20_000).catch(() => {})
    await sleep(2500)
    clearInterval(watch)
    const after = inkOf(file)
    const moved = strokesApart(before.ink, after.ink)
    ok(`${label}: the first stroke is saved with the page grown around the old ink, which did not move`, after.ink.strokes.length === before.ink.strokes.length + 1 && after.ink.sourceWidth > 1100 && after.ink.sourceHeight > 1430 && moved < 0.05, `${before.ink.strokes.length} -> ${after.ink.strokes.length} strokes, page ${after.ink.sourceWidth} x ${after.ink.sourceHeight}, ${moved.toFixed(3)} px`)
    const steps = versions.map((item) => JSON.parse(item)).map((item, index, all) => (index ? Object.keys({ ...all[index - 1], ...item }).filter((key) => JSON.stringify(all[index - 1][key]) !== JSON.stringify(item[key])).map((key) => (key === 'strokes' ? `strokes ${all[index - 1].strokes.length} -> ${item.strokes.length}` : `${key} ${JSON.stringify(all[index - 1][key])?.slice(0, 30)} -> ${JSON.stringify(item[key])?.slice(0, 30)}`)).join(', ') : '')).slice(1)
    ok(`${label}: it was saved once`, versions.length === 2, `${versions.length - 1} times: ${steps.join(' | ')}`)
    const last = after.ink.strokes.at(-1)?.points[0] ?? { x: 0, y: 0 }
    ok(`${label}: the stroke is where the pen was`, Math.abs(last.x * after.ink.sourceWidth - (after.ink.sourceOriginX ?? 0) - 340) < 3 && Math.abs(last.y * after.ink.sourceHeight - (after.ink.sourceOriginY ?? 0) - 1425) < 3, `${(last.x * after.ink.sourceWidth).toFixed(1)} ${(last.y * after.ink.sourceHeight).toFixed(1)}`)
    const drawn = await boxPlaces(view)
    ok(`${label}: the text boxes did not move`, apart(drawn, shown) < 0.05, `${apart(drawn, shown).toFixed(3)} px`)
    await view.keyboard.press('Control+z')
    await until(() => inkOf(file).ink.strokes.length === before.ink.strokes.length, 'the undo is saved', 20_000).catch(() => {})
    const undone = inkOf(file)
    ok(`${label}: one undo takes back that stroke alone`, undone.ink.strokes.length === before.ink.strokes.length && strokesApart(before.ink, undone.ink) < 0.05, `${undone.ink.strokes.length} strokes, ${strokesApart(before.ink, undone.ink).toFixed(3)} px`)
    await view.keyboard.press('Control+d')
    await openNote(view, 'Anfang')
    await openNote(view, 'Hinaus')
    const again = await boxPlaces(view)
    ok(`${label}: opened again, the boxes and the ink are on the same spot`, apart(again, shown) < 0.6 && Math.abs((await inkAt(view, RIGHT, { x: 980, y: 600 })).left - right.left) < 1.5, `${apart(again, shown).toFixed(2)} px`)

    // Another note: a text box is typed in before any stroke.
    const typedBefore = inkOf(typed)
    await openNote(view, 'Tippen')
    const boxesBefore = await boxPlaces(view)
    await inkAt(view, '#010203', { x: 200, y: 700 })
    const field = view.locator('.note-text-field').first()
    await field.click()
    await sleep(300)
    await view.keyboard.press('Control+End')
    await view.keyboard.type(' Neu')
    await until(() => inkOf(typed).boxes.some((box) => box.text.includes('Neu')), 'the typed box is saved', 20_000).catch(() => {})
    await sleep(3000)
    const typedAfter = inkOf(typed)
    await openNote(view, 'Anfang')
    await openNote(view, 'Tippen')
    const boxesAfter = await boxPlaces(view)
    ok(`${label}: a box typed in first is saved, and it and the ink stay on their spot`, typedAfter.boxes.some((box) => box.text.includes('Neu')) && typedAfter.ink.strokes.length === typedBefore.ink.strokes.length && strokesApart(typedBefore.ink, typedAfter.ink) < 0.05 && apart(boxesAfter, boxesBefore) < 0.6, `${apart(boxesAfter, boxesBefore).toFixed(2)} px, ink ${strokesApart(typedBefore.ink, typedAfter.ink).toFixed(3)} px, page ${typedAfter.ink.sourceWidth} x ${typedAfter.ink.sourceHeight}`)
    await quit(app, view)
  } catch (error) { ok(`${label}: ran to its end`, false, String(error?.stack ?? error)) } finally { await stop(app, browser); profile.dispose() }
}

/** Boxes and links by id, px of the sheet. */
const marksOf = (view) => view.evaluate(() => {
  const sheet = document.querySelector('.unified-paper')
  const paper = sheet.getBoundingClientRect()
  const zoom = paper.width / sheet.offsetWidth
  const out = {}
  for (const node of sheet.querySelectorAll('.note-text-field, .note-link-marker')) {
    const rect = node.getBoundingClientRect()
    const text = (node.textContent || node.querySelector('textarea')?.value || '').slice(0, 9)
    out[text] = [(rect.left - paper.left) / zoom, (rect.top - paper.top) / zoom]
  }
  return out
})
const marksApart = (left, right) => (Object.keys(left).sort().join() === Object.keys(right).sort().join() ? Math.max(...Object.entries(left).flatMap(([key, spot]) => spot.map((value, k) => Math.abs(value - right[key][k])))) : Infinity)

const againPart = async () => {
  const cases = ['Mehr', 'Weg', 'Kasten', 'Neu', 'Gross', 'Wechsel', 'Teilung', 'Vorher', 'Gleich', 'Dazwischen', 'Luecke']
  const profile = createProfile('open-writes-again-', { shapeSnapSensitivity: 0, beautifyHandwriting: false })
  const at = (name) => path.join(profile.vault, `${name}.famd`)
  writeNotes(profile.vault, ['Mitte', 'Anfang'])
  const content = (name, { strokes = beyond, fields = boxes(name.toLowerCase()), ink = page(strokes), marks = links(name) } = {}) => serializeFamd(text(name), { ...emptyFamdPayload(AT), ink, paperStyle: 'lines', textFields: fields, noteLinks: marks })
  for (const name of cases) fs.writeFileSync(at(name), content(name))
  fs.writeFileSync(at('Vergleich'), content('Vergleich', { strokes: inside }))
  const put = (name, raw) => {
    const temporary = path.join(profile.temporary, `${name}.new`)
    fs.writeFileSync(temporary, raw)
    fs.renameSync(temporary, at(name))
  }
  /** The sync tells the app what it wrote; `shown`: until the open window has taken it. */
  const report = async (name, shown = true) => {
    await view.evaluate((file) => { window.__beautifyTest = true; window.__inkExternalTrace = []; window.__injectRemoteChange({ written: [file], removed: [] }) }, `${name}.famd`)
    if (!shown) return
    const met = await until(() => view.evaluate(() => window.__inkExternalTrace.join('; ')), 'the window takes the new version', 20_000).catch(() => '')
    await sleep(1500)
    ok(`again, ${name}: the open window took the other version`, Boolean(met), met)
  }
  /** Another device's version, as the sync puts it there. */
  const arrive = async (name, raw) => { put(name, raw); await report(name) }
  const held = holdNoteWrite(profile)
  const { app, browser, page: view, cdp } = await start(profile, [1040, 820])
  const stroke = async (x, y) => {
    await inkAt(view, '#010203', { x, y })
    if (!await view.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await view.keyboard.press('Control+d')
      await view.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(900)
    }
    const spot = await view.evaluate(([px, py]) => { const paper = document.querySelector('.unified-paper'); const rect = paper.getBoundingClientRect(); const zoom = rect.width / paper.offsetWidth; return { x: rect.left + px * zoom, y: rect.top + py * zoom } }, [x, y])
    const pen = { button: 'left', pointerType: 'pen', force: 0.5 }
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...spot, pointerType: 'pen' })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...spot, buttons: 1, clickCount: 1, ...pen })
    for (let step = 1; step <= 20; step += 1) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x + step * 4, y: spot.y + Math.sin(step / 4) * 8, buttons: 1, ...pen })
    await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: spot.x + 80, y: spot.y, buttons: 0, clickCount: 1, ...pen })
  }
  const strokesIn = (name) => inkOf(at(name)).ink.strokes.length
  /** Where the strokes of the file begin, in px from the top of the page: says which one is missing. */
  const heightsIn = (name) => { const { ink } = inkOf(at(name)); return ink.strokes.map((item) => Math.round(item.points[0].y * ink.sourceHeight - (ink.sourceOriginY ?? 0))) }
  /** The stroke drawn here (700) and the other device's (900) both reach the file. */
  const bothSaved = async (name) => {
    const both = await until(() => strokesIn(name) === 7, 'both strokes are in the file', 20_000, 5).catch(() => false)
    ok(`again, ${name}: the stroke drawn here and the other device's are both in the file`, Boolean(both), `strokes at ${heightsIn(name).join(' ')}`)
  }
  /** The other device's page: the file as it is now and one stroke more. */
  const oneMore = (name) => {
    const now = parseFamd(fs.readFileSync(at(name), 'utf8'))
    const [w, h] = [now.payload.ink.sourceWidth, now.payload.ink.sourceHeight]
    const added = line(500, 900)
    now.payload.ink.strokes.push({ ...added, points: added.points.map((point) => ({ ...point, x: point.x * W / w, y: point.y * H / h })) })
    return serializeFamd(now.markdown, now.payload)
  }
  // What stands on the sheet, then after a real edit (a stroke) and opening the note anew: that is what the file says.
  const same = async (name, label, wanted, count) => {
    const now = await marksOf(view)
    const [right, below] = [await inkAt(view, RIGHT, { x: 980, y: 600 }), await inkAt(view, BELOW, { x: 200, y: 1420 })]
    ok(`again, ${label}: boxes, link and ink stand on their spot`, marksApart(now, wanted) < 1 && Math.abs(right.left - 858) < 6 && Math.abs(below.top - 1413) < 6, `${marksApart(now, wanted).toFixed(2)} px ${JSON.stringify(now)}, ink ${Math.round(right.left)} ${Math.round(below.top)}`)
    await stroke(300, 1050)
    await until(() => strokesIn(name) === count + 1, 'the stroke is saved', 20_000).catch(() => {})
    await sleep(1500)
    await view.keyboard.press('Control+d')
    await openNote(view, 'Anfang')
    await openNote(view, name)
    const later = await marksOf(view)
    ok(`again, ${label}: and in the file after the next stroke`, strokesIn(name) === count + 1 && marksApart(later, wanted) < 1, `${marksApart(later, wanted).toFixed(2)} px ${JSON.stringify(later)}, ${strokesIn(name)} strokes, wanted ${count + 1}`)
  }
  const only = new Set((process.env.OPEN_WRITES_CASES || cases.join()).split(','))
  const run = async (name, body) => { if (only.has(name)) try { await body() } catch (error) { ok(`again, ${name}: ran to its end`, false, String(error?.stack ?? error)) } }
  // The same boxes and link on a page whose ink stays inside: where they belong.
  const opened = async (name) => {
    await openNote(view, name)
    const shown = await marksOf(view)
    ok(`again, ${name}: opened with boxes and link where they belong`, Object.keys(shown).length === 3 && marksApart(shown, right) < 1, `${marksApart(shown, right).toFixed(2)} px ${JSON.stringify(shown)}`)
    return shown
  }
  await openNote(view, 'Vergleich')
  const right = await marksOf(view)
  try {
    await run('Mehr', async () => {
      const wanted = await opened('Mehr')
      await arrive('Mehr', content('Mehr', { strokes: [...beyond, line(500, 900)] }))
      await same('Mehr', 'a stroke more from another device', wanted, 6)
    })
    await run('Weg', async () => {
      const wanted = await opened('Weg')
      await arrive('Weg', content('Weg', { strokes: beyond.slice(1) }))
      await same('Weg', 'a stroke erased on another device', wanted, 4)
    })
    await run('Kasten', async () => {
      const wanted = await opened('Kasten')
      // The other device moved the second box and the link 90 px down.
      const fields = boxes('kasten').map((box, index) => (index ? { ...box, y: box.y + 90 / H } : box))
      await arrive('Kasten', content('Kasten', { fields, strokes: beyond.slice(1), marks: links('Kasten').map((mark) => ({ ...mark, y: mark.y + 90 / H })) }))
      const moved = Object.fromEntries(Object.entries(wanted).map(([key, [x, y]]) => [key, [x, key.startsWith('Text') ? y : y + 90]]))
      await same('Kasten', 'a box moved on another device', moved, 4)
    })
    await run('Neu', async () => {
      const wanted = await opened('Neu')
      // Read again by the window alone (focus), without the page: the held places take the moved box along.
      put('Neu', content('Neu', { fields: boxes('neu').map((box, index) => (index ? { ...box, y: box.y + 90 / H } : box)) }))
      await view.evaluate(() => window.dispatchEvent(new Event('focus')))
      await sleep(1500)
      await same('Neu', 'a moved box read again on focus', Object.fromEntries(Object.entries(wanted).map(([key, [x, y]]) => [key, [x, key.startsWith('Mit') ? y + 90 : y]])), 5)
    })
    await run('Gross', async () => {
      const wanted = await opened('Gross')
      // The first edit of the other device saved the page grown: 1208 x 1569, every fraction with it.
      const [w, h] = [1208, 1569]
      const grown = { ...page([...beyond, line(500, 900)]), sourceWidth: w, sourceHeight: h }
      grown.strokes = grown.strokes.map((item) => ({ ...item, points: item.points.map((point) => ({ ...point, x: point.x * W / w, y: point.y * H / h })) }))
      const place = (mark) => ({ ...mark, x: mark.x * W / w, y: mark.y * H / h, aspect: Math.round((h / w) * 1e6) / 1e6 })
      await arrive('Gross', content('Gross', { ink: grown, fields: boxes('gross').map((box) => ({ ...place(box), width: box.width * W / w })), marks: links('Gross').map(place) }))
      await same('Gross', 'the page already grown by another device', wanted, 6)
    })
    await run('Wechsel', async () => {
      const wanted = await opened('Wechsel')
      for (let round = 0; round < 3; round += 1) { await openNote(view, 'Mitte'); await openNote(view, 'Wechsel') }
      ok('again, tabs: switching away and back writes nothing', famdContent(fs.readFileSync(at('Wechsel'))) === famdContent(Buffer.from(content('Wechsel'))))
      await same('Wechsel', 'tabs switched away and back', wanted, 5)
    })
    await run('Teilung', async () => {
      const wanted = await opened('Teilung')
      const split = async () => { await view.keyboard.press('Control+Backslash'); await sleep(2000) }
      await split()
      const second = await view.evaluate(() => document.querySelectorAll('.paper-view').length)
      await split()
      ok('again, split view: opening and closing it writes nothing', second === 2 && famdContent(fs.readFileSync(at('Teilung'))) === famdContent(Buffer.from(content('Teilung'))), `${second} panes`)
      await same('Teilung', 'split view opened and closed', wanted, 5)
    })
    await run('Vorher', async () => {
      const wanted = await opened('Vorher')
      // The other version is in the file, the window hears of it only after its own first stroke.
      put('Vorher', content('Vorher', { strokes: [...beyond, line(500, 900)] }))
      await stroke(300, 700)
      await report('Vorher', false)
      await bothSaved('Vorher')
      await sleep(3000)
      await view.keyboard.press('Control+d')
      await same('Vorher', 'a version just before the first stroke', wanted, 7)
    })
    await run('Gleich', async () => {
      const wanted = await opened('Gleich')
      // The first stroke lets the page grow, and the app writes the link and the boxes at once. The other version comes while such
      // a write is under way, before the app looks at the file for the last time: it has to see it.
      held.arm('Gleich.famd', 'look')
      await stroke(300, 700)
      await held.reached()
      put('Gleich', oneMore('Gleich'))
      held.release()
      await report('Gleich', false)
      await bothSaved('Gleich')
      await sleep(3000)
      await view.keyboard.press('Control+d')
      await same('Gleich', 'a version right after the first stroke', wanted, 7)
    })
    await run('Dazwischen', async () => {
      const wanted = await opened('Dazwischen')
      await stroke(300, 700)
      // The other device still has the page as it was. Its version replaces the file when the link's place on the grown page
      // is written, and the ink of that page not yet: the link stood at its old place on the grown page (215 px off). The boxes alike.
      const placesIn = () => { const { payload } = parseFamd(fs.readFileSync(at('Dazwischen'), 'utf8')); return [payload.noteLinks[0].x, payload.textFields[1].x] }
      await until(() => placesIn().every((x, k) => x < [0.6, 0.45][k]), 'the link and the boxes are written on the grown page', 20_000, 5)
      // Both are written now, one after the other. The version comes after the last of them, not into the middle of a write.
      for (let seen = ''; ;) { const { ino, mtimeMs } = fs.statSync(at('Dazwischen')); const now = `${ino} ${mtimeMs}`; if (now === seen) break; seen = now; await sleep(120) }
      ok('again, Dazwischen: the version comes before the ink is saved', strokesIn('Dazwischen') === 5)
      put('Dazwischen', content('Dazwischen', { strokes: [...beyond, line(500, 900)] }))
      await report('Dazwischen', false)
      await bothSaved('Dazwischen')
      // Read as soon as that ink is there: closed or stopped now, the next opening finds everything together.
      ok('again, Dazwischen: link and boxes stand right in the very write of that ink', placesIn().every((x, k) => x < [0.6, 0.45][k]), placesIn().map((x) => x.toFixed(4)).join(' '))
      await sleep(3000)
      await view.keyboard.press('Control+d')
      await same('Dazwischen', 'a version between the link and the ink', wanted, 7)
    })
    // Known and open: another PROGRAM (a cloud folder's client, FaNotes on another computer with the same network folder) that
    // replaces the file between the app's last look at it and the rename is not seen, and its stroke is gone. FaNotes' own sync
    // cannot do that, both take the same lock (check-companion-lock-electron.mjs). Neither passed nor failed, it is only told.
    // Once a save notices this too, the line below turns red: then make a real check of it.
    if (only.has('Luecke')) {
      await opened('Luecke')
      held.arm('Luecke.famd', 'gap')
      await stroke(300, 700)
      await held.reached()
      put('Luecke', oneMore('Luecke'))
      held.release()
      await report('Luecke', false)
      await until(() => heightsIn('Luecke').some((y) => Math.abs(y - 700) < 4), 'the stroke drawn here is saved', 20_000).catch(() => {})
      await sleep(1500)
      const heights = heightsIn('Luecke')
      const [own, other] = [700, 900].map((want) => heights.some((y) => Math.abs(y - want) < 4))
      ok('again, Luecke: the stroke drawn here is in the file', own, `strokes at ${heights.join(' ')}`)
      if (other) ok('again, Luecke: this gap is closed now, make a check of the known open item', false)
      else console.log(`KNOWN OPEN again, Luecke: another program replaced the file between the last look and the rename; its stroke (900) is lost -> strokes at ${heights.join(' ')}`)
      await sleep(1500)
      await view.keyboard.press('Control+d')
    }
    await quit(app, view)
  } finally { await stop(app, browser); profile.dispose() }
}

/** Ink with places outside 0..1 of the stored page, on a PDF note (its sheet does not grow) and on a page opened packed (thousands of points). */
const keepPart = async () => {
  const profile = createProfile('open-writes-keep-', { shapeSnapSensitivity: 0, beautifyHandwriting: false })
  const at = (name) => path.join(profile.vault, `${name}.famd`)
  writeNotes(profile.vault, ['Anfang'])
  const many = Array.from({ length: 300 }, (_, k) => line(60 + (k % 5) * 160, 300 + Math.floor(k / 5) * 12, { length: 120 }))
  const outside = line(860, 700, { color: RIGHT, length: 240 })
  // More than 300,000 points: this page is read over several frames, after the page was fitted to its ink.
  const heavy = Array.from({ length: 1000 }, (_, k) => { const stroke = line(60 + (k % 5) * 160, 300 + Math.floor(k / 5) * 3, { length: 120 }); const last = stroke.points.length - 1; return { ...stroke, points: Array.from({ length: 310 }, (_, n) => ({ ...stroke.points[0], x: stroke.points[0].x + (stroke.points[last].x - stroke.points[0].x) * n / 309, t: n * 8 })) } })
  const cases = { Blatt: [...inside, outside, line(120, 1420, { color: BELOW })], Viel: [...many, outside, line(120, 1420, { color: BELOW })], Neuform: [...many, outside, line(120, 1420, { color: BELOW })], Riesig: [...heavy, outside, line(120, 1420, { color: BELOW })] }
  fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf(['[0 0 595 842]'], 'Blatt'))
  for (const [name, strokes] of Object.entries(cases)) fs.writeFileSync(at(name), serializeFamd(name === 'Blatt' ? '' : text(name), { ...emptyFamdPayload(AT), ink: page(strokes), paperStyle: 'lines' }, ['Neuform', 'Riesig'].includes(name) ? 'v2' : 'v1'))
  fs.writeFileSync(path.join(profile.vault, 'Bruch.pdf'), makePdf(['[0 0 595 842]'], 'Bruch'))
  fs.writeFileSync(at('Bruch'), serializeFamd('', { ...emptyFamdPayload(AT), ink: page([...inside, line(100, 1200)]), paperStyle: 'lines' }))
  const { app, browser, page: view, cdp } = await start(profile, [1040, 820])
  try {
    // One pen stroke at this height of the sheet, saved; pen mode stays on.
    const draw = async (name, y, strokes) => {
      await inkAt(view, '#010203', { x: 300, y: y - 50 })
      await view.keyboard.press('Control+d')
      await view.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(900)
      const spot = await view.evaluate((top) => { const paper = document.querySelector('.unified-paper'); const rect = paper.getBoundingClientRect(); const zoom = rect.width / paper.offsetWidth; return { x: rect.left + 300 * zoom, y: rect.top + top * zoom } }, y)
      const pen = { button: 'left', pointerType: 'pen', force: 0.5 }
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...spot, pointerType: 'pen' })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', ...spot, buttons: 1, clickCount: 1, ...pen })
      for (let step = 1; step <= 20; step += 1) await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: spot.x + step * 4, y: spot.y + Math.sin(step / 4) * 8, buttons: 1, ...pen })
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: spot.x + 80, y: spot.y, buttons: 0, clickCount: 1, ...pen })
      await until(() => inkOf(at(name)).ink.strokes.length === strokes, 'the stroke is saved', 20_000).catch(() => {})
      await sleep(1500)
    }
    for (const name of Object.keys(cases)) {
      const before = famdContent(fs.readFileSync(at(name)))
      const { ink: old } = inkOf(at(name))
      await openNote(view, name)
      ok(`keep, ${name}: opening writes nothing`, famdContent(fs.readFileSync(at(name))) === before)
      const shown = [await inkAt(view, RIGHT, { x: 980, y: 700 }), await inkAt(view, BELOW, { x: 200, y: 1420 })]
      console.log(`keep, ${name}: shown ${shown.map(place).join(' | ')}`)
      if (name !== 'Blatt') ok(`keep, ${name}: the ink beyond the edges is shown where it was written`, Math.abs(shown[0].right - 1102) < 6 && Math.abs(shown[1].top - 1413) < 6, shown.map(place).join(' | '))
      await draw(name, 1050, old.strokes.length + 1)
      const { ink: now } = inkOf(at(name))
      // The page of a PDF can be laid out anew on this screen: every place then moves with it. What may not change is the shape of all ink together.
      const spots = (ink) => ink.strokes.slice(0, old.strokes.length).flatMap((stroke) => stroke.points.map((point) => [point.x * ink.sourceWidth, point.y * ink.sourceHeight]))
      const [was, is] = [spots(old), spots(now)]
      const scale = name === 'Blatt' ? (is[29][0] - is[0][0]) / (was[29][0] - was[0][0]) : 1
      const off = was.reduce((worst, [x, y], k) => Math.max(worst, is[k] ? Math.max(Math.abs((is[k][0] - is[0][0]) / scale - (x - was[0][0])), Math.abs((is[k][1] - is[0][1]) / scale - (y - was[0][1]))) : Infinity), 0)
      ok(`keep, ${name}: after the first stroke here all ink is saved where it was`, now.strokes.length === old.strokes.length + 1 && off < 0.6, `${old.strokes.length} -> ${now.strokes.length} strokes, ${off.toFixed(2)} px apart, page ${now.sourceWidth} x ${now.sourceHeight}`)
      await view.keyboard.press('Control+d')
      await openNote(view, 'Anfang')
    }
    // The tablet stores a PDF's sheet with its fraction (1569.51 px), this window paints whole pixels. Each reopening with a
    // stroke read all ink on the painted height, and the rest added up from save to save.
    const heights = []
    for (let round = 1; round <= 5; round += 1) {
      const note = parseFamd(fs.readFileSync(at('Bruch'), 'utf8'))
      const { ink } = note.payload
      const tall = Math.floor(ink.sourceHeight) + 0.51 - (Number.isInteger(ink.sourceHeight) ? 1 : 0)
      const strokes = ink.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, y: point.y * ink.sourceHeight / tall })) }))
      fs.writeFileSync(at('Bruch'), serializeFamd(note.markdown, { ...note.payload, ink: { ...ink, sourceHeight: tall, strokes } }))
      await sleep(1200)
      await openNote(view, 'Bruch')
      await draw('Bruch', 500 + round * 40, ink.strokes.length + 1)
      const now = inkOf(at('Bruch')).ink
      heights.push(now.strokes[inside.length].points[0].y * now.sourceHeight)
      await view.keyboard.press('Control+d')
      await openNote(view, 'Anfang')
    }
    ok('keep, Bruch: five saves here between saves of a tablet leave the ink where the first one had it', heights.length === 5 && heights.every((y) => Math.abs(y - heights[0]) < 0.3), heights.map((y) => y.toFixed(3)).join(' '))
    await quit(app, view)
  } finally { await stop(app, browser); profile.dispose() }
}

// Independent apps with their own profiles: two at a time.
if (parts.has('read')) { await readPart('.md and .famd', false); await readPart('.fanote', true) }
if (parts.has('edge')) await Promise.all([edgePart('edge, narrow window', [1040, 820], '1'), edgePart('edge, wide window', [1440, 900], '1')])
if (parts.has('again')) await againPart()
if (parts.has('keep')) await keepPart()
console.log(`open writes nothing electron: ${count() - failed()}/${count()} checks passed`)
process.exit(failed() ? 1 : 0)
