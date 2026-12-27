// Real Electron, real key, wheel and pointer events:
//   - Escape closes "Mehr Werkzeuge" and "Strichbreite" (their panels kept the key to themselves) and pen mode stays
//   - "Werkzeugleiste anpassen" opens on the toolbar it was asked from; Escape closes the dialog and pen mode stays
//   - the panel of the figures leaves the note's toolbar free
//   - a figure tapped at the left edge of the sheet gets paper around it at once, like a pen stroke
//   - PDF: the page number follows the pages while the wheel turns; the page box still names the page it jumped to
//   - PDF with blank pages beside it: finding a word that is in view sideways does not push the sheet to the side
//   - the page organizer says that ink stays in the original; its close button is on the right
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Synthetic vault and temp profile only.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`pen menus and pdf page: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('pen menus and pdf page: skipped (no playwright-core)'); process.exit(77) }
const { ok, failed, count } = createReporter()
const shots = process.env.PEN_MENUS_SHOTS || ''

const profile = createProfile('pen-menus-')
fs.writeFileSync(path.join(profile.vault, 'Text.md'), '# Physik\n\nEin Absatz.\n')
fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf(Array.from({ length: 5 }, () => '[0 0 595 842]')))
const { serializeFamd, emptyFamdPayload, parseFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const at = '2026-11-01T00:00:00.000Z'
const figureNote = path.join(profile.vault, 'Figur.famd')
fs.writeFileSync(figureNote, serializeFamd('', {
  ...emptyFamdPayload(at),
  ink: {
    schemaVersion: 1, title: 'Figur', paperStyle: 'grid', sourceWidth: 900, sourceHeight: 1600, createdAt: at, updatedAt: at,
    strokes: [{ color: '#000000', baseWidth: 4, pressureEnabled: true, points: [0.3, 0.35, 0.4].map((x) => ({ x, y: 0.4, t: 0, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })) }],
  },
  paperStyle: 'grid',
}))
const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  page.setDefaultTimeout(8000)
  await dismissNotices(page)
  const shot = async (name) => { if (shots) await page.screenshot({ path: path.join(shots, `${name}.png`) }) }
  const penOn = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
  const usePen = async () => { if (!await penOn()) { await page.keyboard.press('Control+d'); await until(penOn, 'pen mode') } }
  const button = (label) => page.locator(`button[aria-label="${label}"]:visible`).first()
  const menus = () => page.locator('.ftb-popover').count()
  const menuItem = (text) => page.locator('.ftb-popover').getByText(text).first()

  // ---- Menus of the pen toolbar ----
  await openFile(page, 'Text')
  await sleep(600)
  await usePen()
  for (const label of ['Mehr Werkzeuge', 'Strichbreite']) {
    await button(label).click()
    await until(() => page.evaluate(() => Boolean(document.activeElement?.closest('.ftb-popover'))), `${label}: focus in the menu`)
    await page.keyboard.press('Escape')
    await sleep(250)
    const closed = await menus() === 0
    ok(`Escape closes "${label}"`, closed)
    ok('and pen mode stays', await penOn())
    if (!closed) await button('Schreiben').click()
  }
  await button('Mehr Werkzeuge').click()
  await menuItem('Werkzeugleiste anpassen').click()
  await page.locator('.toolbar-dialog').waitFor()
  ok('"Werkzeugleiste anpassen" opens on the pen toolbar', await page.locator('.tbd-tabs [aria-selected="true"]').innerText() === 'Stift und Zeichnen', await page.locator('.tbd-tabs [aria-selected="true"]').innerText())
  await page.keyboard.press('Escape')
  await page.locator('.toolbar-dialog').waitFor({ state: 'detached' })
  await sleep(300)
  ok('Escape closes the dialog and leaves pen mode on', await penOn())
  // The share dialog: same cause, another dialog.
  await usePen()
  await page.locator('.file-tree__row', { hasText: 'Text' }).first().click({ button: 'right' })
  await page.getByText('Teilen', { exact: true }).first().click()
  await page.getByText('Mit FaNotes-Benutzer teilen').first().click()
  await page.locator('.share-user-dialog').waitFor()
  await sleep(300)
  await page.keyboard.press('Escape')
  await page.locator('.share-user-dialog').waitFor({ state: 'detached' })
  await sleep(300)
  ok('Escape closes the share dialog and leaves pen mode on', await penOn())
  await usePen()
  await button('Figuren').click()
  await sleep(500)
  const room = await page.evaluate(() => document.querySelector('.lw-figure-library').getBoundingClientRect().top - document.querySelector('.editor-toolbar').getBoundingClientRect().bottom)
  ok('the figures leave the toolbar free', room >= 0 && room < 40, Math.round(room))
  // The audit bar moves the toolbar down, and the panel once with it (it moved twice).
  // Its styles come with the bar only, so the built ones are added here.
  const assets = path.join(root, 'dist', 'assets')
  await page.addStyleTag({ content: fs.readFileSync(path.join(assets, fs.readdirSync(assets).find((name) => /^AuditBar-.*\.css$/u.test(name))), 'utf8') })
  const toolbarTop = await page.evaluate(() => document.querySelector('.editor-toolbar').getBoundingClientRect().top)
  const roomUnderBar = await page.evaluate(() => {
    const bar = document.querySelector('#audit-bar-root') ?? document.body.insertBefore(Object.assign(document.createElement('div'), { id: 'audit-bar-root' }), document.body.firstChild)
    document.documentElement.classList.add('has-audit-bar')
    const toolbar = document.querySelector('.editor-toolbar').getBoundingClientRect()
    const gap = document.querySelector('.lw-figure-library').getBoundingClientRect().top - toolbar.bottom
    document.documentElement.classList.remove('has-audit-bar')
    if (!bar.childElementCount) bar.remove()
    return { gap, moved: toolbar.top }
  })
  ok('with the audit bar the figures keep that distance', roomUnderBar.moved > toolbarTop + 20 && Math.abs(roomUnderBar.gap - room) < 1.5, JSON.stringify({ room, ...roomUnderBar }))
  await shot('figures')
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+d')

  // ---- A figure at the edge ----
  await openFile(page, 'Figur')
  await page.waitForFunction(() => document.querySelector('.note-tab.active')?.textContent.includes('Figur'))
  await sleep(1200)
  await usePen()
  await button('Figuren').click()
  await sleep(500)
  const sheetLeft = await page.evaluate(() => document.querySelector('.unified-paper').getBoundingClientRect().left)
  // Below the panel of the figures.
  await page.mouse.click(sheetLeft + 24, 760)
  const placed = () => {
    try {
      const { ink } = parseFamd(fs.readFileSync(figureNote, 'utf8')).payload
      const figure = ink.strokes.find((entry) => entry.figureId)
      return figure && { x: Math.round(figure.points[0].x * ink.sourceWidth), size: figure.baseWidth }
    } catch { return null }
  }
  await until(placed, 'the figure on disk')
  await sleep(1500)
  await shot('figure-edge')
  ok('a figure at the left edge of the sheet has paper around it', placed().x >= placed().size * 0.4, JSON.stringify(placed()))
  await page.keyboard.press('Escape')
  await page.keyboard.press('Control+d')

  // ---- PDF ----
  await openFile(page, 'Blatt')
  await waitPdfRendered(page)
  await sleep(1200)
  const number = () => page.locator('input[aria-label="Seitennummer"]').inputValue()
  /** The page that fills most of the window, measured on the screen. */
  const seen = () => page.evaluate(() => {
    const view = document.querySelector('.unified-note-view').getBoundingClientRect()
    const shown = [...document.querySelectorAll('.pdf-note-page')].map((node) => { const box = node.getBoundingClientRect(); return Math.min(box.bottom, view.bottom) - Math.max(box.top, view.top) })
    const most = Math.max(...shown)
    return { page: shown.indexOf(most) + 1, clear: [...shown].sort((a, b) => b - a)[1] < most * 0.7 }
  })
  // One zoom control: the one of the toolbar. The floating one keeps what only it has, turning the sheet.
  const zoom = () => page.locator('.pdf-zoom-button').innerText()
  const floating = await page.locator('.paper-view-hud button').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('aria-label')))
  ok('a PDF has one zoom control, the floating one only turns the sheet', floating.length === 2 && floating.every((label) => /drehen/u.test(label)), floating.join(', '))
  const zoomBefore = await zoom()
  await button('Vergrößern').click()
  await sleep(500)
  const zoomIn = await zoom()
  await button('Verkleinern').click()
  await sleep(500)
  ok('zoom in, zoom out and the percentage are in the toolbar', /%/u.test(zoomIn) && zoomIn !== zoomBefore, `${zoomBefore} -> ${zoomIn} -> ${await zoom()}`)
  await page.locator('.pdf-zoom-button').click()
  await page.getByRole('menuitem', { name: 'Breite', exact: true }).click()
  await sleep(500)
  ok('fit width is there too', await zoom() === zoomBefore, await zoom())
  const wrong = []
  const passed = new Set()
  await page.mouse.move(800, 600)
  for (let step = 0; step < 24; step += 1) {
    await page.mouse.wheel(0, 260)
    await sleep(180)
    const now = await seen()
    if (!now.clear) continue
    passed.add(now.page)
    if (await number() !== String(now.page)) wrong.push(`${await number()} instead of ${now.page}`)
  }
  ok('the page number follows the wheel', wrong.length === 0 && passed.size >= 4, wrong.join(', ') || [...passed].join(' '))
  await page.locator('input[aria-label="Seitennummer"]').fill('2')
  await page.keyboard.press('Enter')
  await sleep(1500)
  ok('the page box goes to page 2 and says so', await number() === '2' && (await seen()).page === 2, `${await number()} ${JSON.stringify(await seen())}`)

  await button('Leere Seiten daneben').click()
  await page.locator('.pdf-side-page').first().waitFor()
  await sleep(1200)
  const left = () => page.evaluate(() => document.querySelector('.pdf-note-page').getBoundingClientRect().left)
  // Zoomed in, the sheet is wider than the window. The left edge of the PDF page, where its text stands, is in view.
  for (let step = 0; step < 3; step += 1) { await button('Vergrößern').click(); await sleep(500) }
  await page.evaluate(() => {
    const view = document.querySelector('.unified-note-view')
    view.scrollLeft += document.querySelector('.pdf-note-page').getBoundingClientRect().left - view.getBoundingClientRect().left - 20
  })
  await sleep(600)
  const before = await left()
  await button('Im PDF suchen').click()
  await sleep(300)
  await page.keyboard.type('Seite')
  await sleep(1200)
  await page.keyboard.press('Enter')
  await sleep(1000)
  ok('finding a word leaves the sheet where it is sideways', Math.abs(await left() - before) < 2, `${Math.round(before)} -> ${Math.round(await left())}`)
  await shot('find-beside')
  await page.keyboard.press('Escape')

  await button('Weitere PDF-Aktionen').click()
  await menuItem('Seiten verwalten').click()
  const organizer = page.locator('.pdf-organizer')
  await organizer.waitFor()
  await sleep(500)
  ok('the page organizer says what does not come along', /Handschrift, Markierungen und Textfelder bleiben im Original/u.test(await organizer.innerText()))
  const gap = await organizer.evaluate((node) => node.getBoundingClientRect().right - node.querySelector('header button').getBoundingClientRect().right)
  ok('its close button is on the right', gap < 40, Math.round(gap))
  await shot('organizer')
} catch (error) {
  ok('the run came to its end', false, error.message)
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(failed() ? `${failed()} of ${count()} failed` : `pen menus and pdf page: all ${count()} checks passed`)
process.exit(failed() ? 1 : 0)
