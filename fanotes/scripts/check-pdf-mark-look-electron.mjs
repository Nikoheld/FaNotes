// Real Electron check: marked PDF text looks like text under a highlighter pen, in the note and in its own window.
// Measured on screenshots: the five colours on light paper, on a dark page and on a scan (contrast of the letters,
// difference between the colours), while the text is selected, underlines, after zoom and in the dark theme; and the
// first page starts at the top of the view after the window got narrower or the sheet was zoomed out.
// Needs `vite build` (dist/), xvfb-run, playwright-core. FANOTES_MARK_LOOK_SHOTS=<dir> saves pictures, also of the
// paint before (a colour laid over the letters). FANOTES_MARK_LOOK_SPEED=1 only times scrolling over 300 marks.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { PDFDocument, StandardFonts, degrees, rgb } from 'pdf-lib'

const appRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..')
const skip = (why) => { console.log(`pdf-mark-look-electron: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, stop, sleep, until, dismissNotices, openFile, waitPdfRendered } = flow
const { charBox, findSpan, dragBetween } = await import('./lib/pdf-mark-drag.mjs')
const { colorDistance, paperAndText, pngPixels } = await import('./lib/png-pixels.mjs')
const { serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const shots = process.env.FANOTES_MARK_LOOK_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const COLORS = [['Gelb', '#facc15'], ['Orange', '#f97316'], ['Gruen', '#22c55e'], ['Blau', '#38bdf8'], ['Pink', '#e879f9']]
const SHEETS = [
  { name: 'light', paper: [1, 1, 1], ink: [0, 0, 0] },
  { name: 'dark', paper: [0.1, 0.1, 0.12], ink: [1, 1, 1] },
  // Grey letters on yellowish paper, the way a scanner sees print.
  { name: 'scan', paper: [0.93, 0.92, 0.88], ink: [0.16, 0.16, 0.16] },
]
const makePdf = async (pages) => {
  const doc = await PDFDocument.create()
  const font = await doc.embedFont(StandardFonts.HelveticaBold)
  for (const draw of pages) draw(doc.addPage([595, 842]), font)
  return Buffer.from(await doc.save())
}
const sheet = ({ name, paper, ink }) => (page, font) => {
  page.drawRectangle({ x: 0, y: 0, width: 595, height: 842, color: rgb(...paper) })
  COLORS.forEach(([color], index) => page.drawText(`Marker ${color} ${name}`, { x: 60, y: 760 - index * 44, size: 26, font, color: rgb(...ink) }))
  page.drawText(`Unterstrichen ${name}`, { x: 60, y: 530, size: 26, font, color: rgb(...ink) })
}
// A light page with a dark header, as on slides: both looks on one page.
const mixed = (page, font) => {
  page.drawRectangle({ x: 0, y: 742, width: 595, height: 100, color: rgb(0.08, 0.1, 0.16) })
  page.drawText('Titel im dunklen Balken', { x: 60, y: 782, size: 26, font, color: rgb(1, 1, 1) })
  page.drawText('Text auf hellem Papier', { x: 60, y: 660, size: 26, font })
}
// Text on a slope: a scan laid in crooked, a label in a diagram (light on dark too), and the same on a turned page.
const SLANTED = [
  { text: 'Schief eingescannt, mitte und Ende', x: 60, y: 700, angle: 3 },
  { text: 'Beschriftung auf der Schraege', x: 80, y: 420, angle: 30 },
  { text: 'Helle Schrift im Pfeil', x: 120, y: 130, angle: 30, dark: true },
]
const SLANT_SIZE = 22
const slantWidths = new Map()
const slanted = (turn) => (page, font) => {
  for (const { text, x, y, angle, dark } of SLANTED) {
    const width = font.widthOfTextAtSize(text, SLANT_SIZE)
    slantWidths.set(text, { width, middle: [font.widthOfTextAtSize(text.slice(0, text.indexOf('mitte')), SLANT_SIZE), font.widthOfTextAtSize('mitte', SLANT_SIZE)] })
    const at = (along, up) => [x + along * Math.cos(angle * Math.PI / 180) - up * Math.sin(angle * Math.PI / 180), y + along * Math.sin(angle * Math.PI / 180) + up * Math.cos(angle * Math.PI / 180)]
    if (dark) {
      const [left, bottom] = at(-10, -12)
      page.drawRectangle({ x: left, y: bottom, width: width + 20, height: 42, rotate: degrees(angle), color: rgb(0.08, 0.1, 0.16) })
    }
    page.drawText(text, { x, y, size: SLANT_SIZE, font, rotate: degrees(angle), color: dark ? rgb(1, 1, 1) : rgb(0, 0, 0) })
  }
  if (turn) page.setRotation(degrees(turn))
}
const words = Array.from({ length: 300 }, (_, index) => `wort${String(index).padStart(3, '0')}`)
const crowded = (page, font) => words.forEach((word, index) => page.drawText(word, { x: 40 + (index % 10) * 52, y: 800 - Math.floor(index / 10) * 26, size: 10, font }))

const marksNote = (marks) => serializeFamd(`<!-- fanotes-pdf-marks-v1\n${JSON.stringify({ marks: marks.map((mark, index) => ({ id: `m${index}`, kind: 'highlight', ...mark })) }, null, 2)}\n-->\n`, {}, 'v2')
const profile = createProfile('mark-look-')
const put = (name, pdf, marks) => {
  fs.writeFileSync(path.join(profile.vault, `${name}.pdf`), pdf)
  fs.writeFileSync(path.join(profile.vault, `${name}.famd`), marksNote(marks))
}
put('Farben', await makePdf([...SHEETS.map(sheet), mixed, slanted(0), slanted(90)]), [
  ...SHEETS.flatMap(({ name }, at) => [
    ...COLORS.map(([color, hex]) => ({ page: at + 1, quote: `Marker ${color} ${name}`, color: hex })),
    { page: at + 1, quote: `Unterstrichen ${name}`, kind: 'underline', color: '#f97316' },
  ]),
  { page: 4, quote: 'Titel im dunklen Balken', color: '#facc15' },
  { page: 4, quote: 'Text auf hellem Papier', color: '#facc15' },
  ...[5, 6].flatMap((page) => [{ page, quote: 'mitte', color: '#22c55e' }, ...SLANTED.slice(1).map(({ text }) => ({ page, quote: text, color: '#facc15' }))]),
])
put('Viel', await makePdf([crowded, crowded, crowded]), [1, 2, 3].flatMap((page) => words.map((quote, index) => ({ page, quote, color: COLORS[index % 5][1] }))))

const app = launch(profile)
const { browser, page } = await connect(app)
const command = (...parts) => fs.appendFileSync(`${profile.dialogs}.commands`, `${parts.join('\t')}\n`)
const popout = (file) => until(async () => {
  for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
    if (candidate.url().includes('#note-popout=') && await candidate.evaluate((name) => document.querySelector('.note-popout')?.dataset.notePath === name, file).catch(() => false)) return candidate
  }
  return null
}, `the window of ${file}`)
/** The paint before this change, for the pictures: the colour lies over the letters. */
const OLD = `.pdf-note-marks{display:none!important}
.pdf-anchored-mark[style*="--pdf-mark"]:not(.pdf-anchored-mark-partial,.pdf-anchored-mark-underline),.pdf-anchored-mark-part[style*="--pdf-mark"]:not(.pdf-anchored-mark-underline){background:color-mix(in srgb,var(--pdf-mark) 55%,transparent);box-shadow:inset 0 -1px 0 color-mix(in srgb,var(--pdf-mark) 65%,#000)}`
/** Opens a PDF and waits until it is the one in the view: the pages of the one before have the same numbers. */
const openPdf = async (name) => {
  await openFile(page, name)
  await page.locator('.pdf-note-identity strong').getByText(name, { exact: true }).waitFor({ state: 'attached', timeout: 30_000 })
}
const show = async (where, pageNo) => {
  await where.waitForSelector(`[data-pdf-page="${pageNo}"]`, { state: 'attached', timeout: 30_000 })
  await where.evaluate((n) => document.querySelector(`[data-pdf-page="${n}"]`).scrollIntoView({ block: 'start' }), pageNo)
  await waitPdfRendered(where, pageNo)
  await where.waitForFunction((n) => document.querySelectorAll(`[data-pdf-page="${n}"] .pdf-note-marks > i`).length > 0, pageNo, { timeout: 20_000 })
  await sleep(500)
}
const measure = async (where, pageNo, text) => {
  const found = await findSpan(where, pageNo, text)
  assert.ok(found, text)
  const box = await charBox(where, pageNo, found.index, found.at, found.at + text.length)
  return paperAndText(pngPixels(await where.screenshot({ clip: { x: Math.ceil(box.left) + 1, y: Math.ceil(box.top) + 1, width: Math.floor(box.right - box.left) - 2, height: Math.floor(box.bottom - box.top) - 2 } })))
}
const picture = async (where, pageNo, file, lines = 310) => {
  if (!shots) return
  const box = await where.evaluate((n) => { const { left, top, width } = document.querySelector(`[data-pdf-page="${n}"]`).getBoundingClientRect(); return { left, top, width } }, pageNo)
  const scale = box.width / 595
  await where.screenshot({ path: path.join(shots, `${file}.png`), clip: { x: Math.max(0, box.left), y: Math.max(0, box.top + 40 * scale), width: Math.min(box.width, 460 * scale), height: lines * scale } })
}
const beforeAndAfter = async (where, pageNo, file, lines) => {
  if (!shots) return
  await picture(where, pageNo, `${file}-after`, lines)
  const style = await where.addStyleTag({ content: OLD })
  await sleep(600)
  const before = []
  if (pageNo <= SHEETS.length) for (const [color] of COLORS) before.push(`${color} ${(await measure(where, pageNo, `Marker ${color} ${file}`)).contrast.toFixed(1)}`)
  if (before.length) console.log(`  before, ${file}: ${before.join(', ')}`)
  await picture(where, pageNo, `${file}-before`, lines)
  await style.evaluate((node) => node.remove())
  await sleep(200)
}
/** Five colours of one sheet: letters readable, colours apart from each other and from the paper. */
const colours = async (where, pageNo, { name }, least, apart) => {
  const got = []
  for (const [color] of COLORS) got.push({ color, ...await measure(where, pageNo, `Marker ${color} ${name}`) })
  const plain = SHEETS[pageNo - 1].paper.map((value) => Math.round(value * 255))
  let nearest = Infinity
  got.forEach((one, index) => {
    assert.ok(one.contrast >= least, `${name} ${one.color}: contrast ${one.contrast.toFixed(2)} of ${one.text} on ${one.paper}`)
    assert.ok(colorDistance(one.paper, plain) >= 15, `${name} ${one.color} shows on the paper: ${one.paper}`)
    for (const other of got.slice(index + 1)) nearest = Math.min(nearest, colorDistance(one.paper, other.paper))
  })
  assert.ok(nearest >= apart, `${name}: the closest two colours differ by ${nearest.toFixed(1)}`)
  console.log(`  ${name}: ${got.map((one) => `${one.color} ${one.contrast.toFixed(1)} (paper ${one.paper}, letters ${one.text})`).join('; ')}; closest colours ${nearest.toFixed(0)}`)
}
const gapAbove = (where) => where.evaluate(() => Math.round(document.querySelector('[data-pdf-page="1"]').getBoundingClientRect().top - document.querySelector('.unified-note-view').getBoundingClientRect().top))
let failed = false
const check = async (title, body) => {
  try { await body(); console.log(`PASS ${title}`) } catch (error) { failed = true; console.log(`FAIL ${title}\n${error.stack}`) }
}

try {
  await sleep(600)
  await dismissNotices(page)
  if (process.env.FANOTES_MARK_LOOK_SPEED) {
    await openPdf('Viel')
    await show(page, 1)
    const run = () => page.evaluate(async () => {
      const scroller = document.querySelector('.unified-note-view')
      const start = scroller.scrollTop
      const frames = []
      let last = performance.now()
      for (let step = 0; step < 120; step += 1) {
        scroller.scrollTop = start + (step < 60 ? step : 120 - step) * 24
        await new Promise((resolve) => { requestAnimationFrame(resolve) })
        const now = performance.now()
        frames.push(now - last)
        last = now
      }
      scroller.scrollTop = start
      frames.sort((a, b) => a - b)
      return { median: frames[60], p95: frames[114] }
    })
    await run()
    const rows = { layer: [], before: [], none: [] }
    for (let round = 0; round < 5; round += 1) {
      for (const [name, content] of [['layer', '/* as it is */'], ['before', OLD], ['none', '.pdf-note-marks{display:none!important}']]) {
        const style = await page.addStyleTag({ content })
        await sleep(300)
        rows[name].push(await run())
        await style.evaluate((node) => node.remove())
      }
    }
    const middle = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)].toFixed(1)
    for (const [name, list] of Object.entries(rows)) console.log(`  300 marks a page, ${name}: frame median ${middle(list.map((row) => row.median))} ms, 95 % ${middle(list.map((row) => row.p95))} ms`)
  } else {
    await openPdf('Farben')
    await show(page, 1)
    await check('light paper: five colours, black letters stay black', async () => {
      await colours(page, 1, SHEETS[0], 7, 25)
      await beforeAndAfter(page, 1, 'light')
    })
    await check('a dark page: white letters stay white, the mark still shows', async () => {
      await show(page, 2)
      await colours(page, 2, SHEETS[1], 7, 12)
      await beforeAndAfter(page, 2, 'dark')
    })
    await check('a scan: grey letters on yellowish paper', async () => {
      await show(page, 3)
      await colours(page, 3, SHEETS[2], 7, 25)
      await beforeAndAfter(page, 3, 'scan')
    })
    await check('a dark header on a light page: each mark fits its own place', async () => {
      await show(page, 4)
      const title = await measure(page, 4, 'Titel im dunklen Balken')
      const body = await measure(page, 4, 'Text auf hellem Papier')
      assert.ok(title.contrast >= 7 && Math.min(...title.text) > 235, `header ${JSON.stringify(title)}`)
      assert.ok(body.contrast >= 7 && Math.max(...body.text) < 40, `body ${JSON.stringify(body)}`)
      assert.equal(await page.evaluate(() => document.querySelectorAll('[data-pdf-page="4"] .pdf-note-marks').length), 2)
      await beforeAndAfter(page, 4, 'header', 190)
    })
    await check('text on a slope: the mark follows its line, not the box around it', async () => {
      for (const [pageNo, turned] of [[5, false], [6, true]]) {
        await show(page, pageNo)
        // Bring each line into view and read single pixels: along the line inside the mark, and just outside it.
        for (const { text, x, y, angle, dark } of SLANTED) {
          const { width, middle } = slantWidths.get(text)
          const [from, length] = text.includes('mitte') ? middle : [0, width]
          await page.evaluate(([n, needle]) => {
            const span = [...document.querySelectorAll(`[data-pdf-page="${n}"] .pdf-anchored-mark`)].find((node) => node.textContent === needle)
            span.scrollIntoView({ block: 'center' })
          }, [pageNo, text])
          await sleep(400)
          const frame = await page.evaluate((n) => { const { left, top, width: w, height: h } = document.querySelector(`[data-pdf-page="${n}"] .pdf-note-canvas-host`).getBoundingClientRect(); return { left, top, w, h } }, pageNo)
          const png = pngPixels(await page.screenshot())
          const read = (along, up) => {
            const r = angle * Math.PI / 180
            const px = x + along * Math.cos(r) - up * Math.sin(r)
            const py = y + along * Math.sin(r) + up * Math.cos(r)
            const [u, v] = turned ? [py / 842, px / 595] : [px / 595, 1 - py / 842]
            return png.at(Math.round(frame.left + u * frame.w), Math.round(frame.top + v * frame.h))
          }
          const paper = dark ? [20, 26, 41] : [255, 255, 255]
          const where = `page ${pageNo}, "${text}"`
          // Just under the letters' feet, where only descenders reach.
          const inside = [0.05, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95].map((part) => read(from + part * length, -1.5))
          const coloured = inside.filter((color) => colorDistance(color, paper) > 12).length
          assert.ok(coloured >= 6, `${where}: ${coloured} of 7 places on the line are marked: ${inside.join(' ')}`)
          const outside = [0.05, 0.5, 0.95].flatMap((part) => [read(from + part * length, dark ? -9.5 : -13), read(from + part * length, dark ? 27 : 32)])
          assert.ok(outside.every((color) => colorDistance(color, paper) < 6), `${where}: colour beside the line: ${outside.join(' ')}`)
          if (from) assert.ok(colorDistance(read(from - 12, -2.5), paper) < 6 || colorDistance(read(from - 4, -2.5), paper) < 6, `${where}: only the marked word`)
        }
      }
      await show(page, 5)
      await beforeAndAfter(page, 5, 'slanted', 780)
    })
    await check('an underline keeps its line and takes no highlight', async () => {
      await show(page, 1)
      const line = await measure(page, 1, 'Unterstrichen light')
      assert.deepEqual(line.paper, [255, 255, 255])
      assert.equal(await page.evaluate(() => document.querySelectorAll('[data-pdf-page="1"] .pdf-note-marks > i').length), 5)
      assert.match(await page.evaluate(() => getComputedStyle(document.querySelector('[data-pdf-page="1"] .pdf-anchored-mark-underline')).boxShadow), /249, 115, 22/u)
    })
    await check('marked text that is selected: the selection shows, the letters stay readable', async () => {
      const text = 'Marker Gelb light'
      const plain = await measure(page, 1, text)
      const found = await findSpan(page, 1, text)
      await dragBetween(page, await charBox(page, 1, found.index, found.at, found.at + 1), await charBox(page, 1, found.index, found.at + text.length - 1, found.at + text.length))
      await page.mouse.move(5, 300)
      const selected = await measure(page, 1, text)
      assert.ok(colorDistance(selected.paper, plain.paper) > 15, `selection ${selected.paper} on ${plain.paper}`)
      console.log(`  selected: letters ${selected.text} on ${selected.paper}, contrast ${selected.contrast.toFixed(1)}`)
      assert.ok(selected.contrast >= 4.5, `contrast ${selected.contrast}`)
      await picture(page, 1, 'selected-after')
      await page.evaluate(() => window.getSelection().removeAllRanges())
      await page.keyboard.press('Escape')
    })
    await check('zoomed out to the limit the page starts at the top, and the marks stay on their words', async () => {
      await page.evaluate(() => document.querySelector('[data-pdf-page="1"]').scrollIntoView({ block: 'start' }))
      const percent = () => page.locator('.pdf-zoom-button').first().textContent()
      for (let step = 0; step < 14; step += 1) {
        const button = page.locator('button[aria-label="Verkleinern"]').first()
        const before = await percent()
        if (await button.isDisabled()) break
        await button.click()
        // The percentage and the button's own state change together: only then the button says whether there is a next step.
        await until(async () => await percent() !== before, `the zoom leaves ${before}`)
      }
      assert.ok(await page.locator('button[aria-label="Verkleinern"]').first().isDisabled(), `the limit is reached (${await percent()})`)
      await sleep(900)
      const gap = await gapAbove(page)
      assert.ok(gap <= 20, `${gap} px above the page`)
      const off = await page.evaluate(() => {
        const boxes = [...document.querySelectorAll('[data-pdf-page="1"] .pdf-note-marks > i')].map((node) => node.getBoundingClientRect())
        const spans = [...document.querySelectorAll('[data-pdf-page="1"] .pdf-anchored-mark:not(.pdf-anchored-mark-underline)')].map((node) => node.getBoundingClientRect())
        return Math.max(...boxes.map((box, index) => Math.max(Math.abs(box.left - spans[index].left), Math.abs(box.top - spans[index].top), Math.abs(box.right - spans[index].right))))
      })
      assert.ok(off < 1.5, `a mark is ${off} px beside its word`)
      if (shots) await page.screenshot({ path: path.join(shots, 'main-45-percent.png') })
    })
    await check('the window of the note: same marks, and narrow it still starts with the page', async () => {
      await page.keyboard.press('Control+Shift+O')
      const win = await popout('Farben.pdf')
      await show(win, 1)
      await colours(win, 1, SHEETS[0], 7, 25)
      const sized = async (width) => {
        command('bounds', 'Farben', 60, 40, width, 640)
        await until(async () => Math.abs(await win.evaluate(() => innerWidth) - width) <= 2, `${width} px wide`)
        await sleep(1200)
      }
      await sized(900)
      await win.evaluate(() => document.querySelector('[data-pdf-page="1"]').scrollIntoView({ block: 'start' }))
      await sleep(400)
      for (const width of [360, 760, 360]) {
        await sized(width)
        const gap = await gapAbove(win)
        assert.ok(gap <= 20, `${width} px wide: ${gap} px above the page`)
      }
      if (shots) await win.screenshot({ path: path.join(shots, 'window-360.png') })
      // Further down the same line stays at the top.
      await win.evaluate(() => document.querySelector('[data-pdf-page="3"]').scrollIntoView({ block: 'start' }))
      await sleep(400)
      const top = () => win.evaluate(() => document.querySelector('[data-pdf-page="3"]').getBoundingClientRect().top - document.querySelector('.unified-note-view').getBoundingClientRect().top)
      const before = await top()
      await sized(760)
      assert.ok(Math.abs(await top() - before) < 40, `page 3 moved from ${before} to ${await top()}`)
      await win.evaluate(() => window.close())
      await sleep(900)
    })
    await check('dark theme: the page and its marks stay as they are', async () => {
      await openPdf('Farben')
      await show(page, 1)
      await page.evaluate(() => { document.documentElement.classList.add('theme-dark'); document.documentElement.style.colorScheme = 'dark' })
      await sleep(300)
      await colours(page, 1, SHEETS[0], 7, 25)
    })
    await check('300 marks on a page are one blended layer', async () => {
      await openPdf('Viel')
      await show(page, 1)
      assert.deepEqual(await page.evaluate(() => [...document.querySelectorAll('[data-pdf-page="1"] .pdf-note-marks')].map((layer) => layer.childElementCount)), [300])
    })
  }
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed) process.exitCode = 1
console.log(`pdf-mark-look-electron: ${failed ? 'FAILED' : 'ok'}`)
