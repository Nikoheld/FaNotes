// End to end: a PDF note shared "Gemeinsam" and edited live by two real desktop apps (Electron under Xvfb, temp
// profiles, synthetic vaults) and watched in the browser page, against fanotes-site run locally with temp data.
//   1. The owner shares a PDF note from the file tree; the PDF is uploaded once, the joiner opens the link, gets
//      the PDF note, and the browser page paints the PDF.
//   2. A stroke drawn in one app appears in the other and in the browser within about a second, on the same spot
//      of the page; both drawing at the same time keeps both strokes; a text box reaches the others; the PDF's
//      text marks (the .famd body) follow the text CRDT.
//   3. The joiner goes offline and draws, the owner draws too, the joiner comes back: both have every stroke, and
//      the owner's .famd on disk holds all of them.
//   4. A folder share with a PDF, a picture and a markdown note reaches the joiner and the browser.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && PLAYWRIGHT_CORE=… node scripts/check-share-files-e2e.mjs
// FANOTES_SHARE_FILES_SHOTS=<dir> writes the screenshot pair (owner and joiner window) and the browser page.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import zlib from 'node:zlib'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, openFile, sleep, startSite, stop, SYNC_HOST, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_SHARE_FILES_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'share-files-e2e-'))
const OWNER_ID = 'cd'.repeat(16)
const PDF = makePdf(['[0 0 595 842]', '[0 0 595 842]'], 'Aufgabe')
// A valid 2x2 PNG (blue pixels).
const pngChunk = (type, data) => {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'latin1'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(zlib.crc32(body))
  return Buffer.concat([head, body, crc])
}
const PNG = Buffer.concat([
  Buffer.from('89504e470d0a1a0a', 'hex'),
  pngChunk('IHDR', Buffer.from([0, 0, 0, 2, 0, 0, 0, 2, 8, 6, 0, 0, 0])),
  pngChunk('IDAT', zlib.deflateSync(Buffer.from([0, 29, 78, 216, 255, 29, 78, 216, 255, 0, 29, 78, 216, 255, 29, 78, 216, 255]))),
  pngChunk('IEND', Buffer.alloc(0)),
])

const site = await startSite(base)
fs.mkdirSync(path.join(site.data, 'profiles', 'names'), { recursive: true })
fs.mkdirSync(path.join(site.data, 'profiles', 'owners'), { recursive: true })
fs.writeFileSync(path.join(site.data, 'profiles', 'names', 'fabio.json'), JSON.stringify({ username: 'fabio', ownerId: OWNER_ID, joinedAt: '2026-11-01T00:00:00.000Z', public: false }))
fs.writeFileSync(path.join(site.data, 'profiles', 'owners', OWNER_ID), 'fabio')

const owner = createProfile('share-files-owner-', { profileUsername: 'fabio', profileOwnerId: OWNER_ID })
fs.mkdirSync(path.join(owner.vault, 'Mathe'), { recursive: true })
fs.writeFileSync(path.join(owner.vault, 'Mathe', 'Blatt.pdf'), PDF)
fs.mkdirSync(path.join(owner.vault, 'Kurs'), { recursive: true })
fs.writeFileSync(path.join(owner.vault, 'Kurs', 'Skript.pdf'), makePdf(['[0 0 595 842]'], 'Skript'))
fs.writeFileSync(path.join(owner.vault, 'Kurs', 'Plan.md'), '# Plan\n\nMontag: Kapitel 3\n')
fs.writeFileSync(path.join(owner.vault, 'Kurs', 'Tafel.png'), PNG)
const joiner = createProfile('share-files-joiner-')
fs.writeFileSync(path.join(joiner.vault, 'Willkommen.md'), '# Willkommen\n')

/** Like desktop-flow's routeSyncTo, with a switch that takes this app offline (requests fail as without network). */
const route = async (page, label = '') => {
  const state = { offline: false, sends: 0, refused: 0 }
  await page.context().route((url) => url.hostname === SYNC_HOST, async (routed) => {
    if (state.offline) { await routed.abort('internetdisconnected'); return }
    const request = routed.request()
    const url = new URL(request.url())
    try {
      const response = await fetch(`${site.origin}${url.pathname}${url.search}`, {
        method: request.method(),
        headers: Object.fromEntries(Object.entries(request.headers()).filter(([name]) => !['host', 'origin', 'referer', 'content-length'].includes(name.toLowerCase()) && !name.startsWith(':'))),
        body: ['GET', 'HEAD'].includes(request.method()) ? undefined : request.postDataBuffer() ?? undefined,
      })
      const headers = Object.fromEntries(response.headers.entries())
      delete headers['content-encoding']
      delete headers['content-length']
      const body = Buffer.from(await response.arrayBuffer())
      if (/\/live\/send/u.test(url.pathname)) { state.sends += 1; if (response.status >= 400) state.refused += 1 }
      if (process.env.SHARE_FILES_TRACE && /\/live\/send/u.test(url.pathname)) console.log(`send ${label} ${response.status} ${(request.postData() ?? '').slice(0, 120)}`)
      if (response.status >= 400 && /\/live\/send|\/files\//u.test(url.pathname)) console.log(`refused ${request.method()} ${url.pathname.slice(-40)}: ${response.status} ${body.toString('utf8').slice(0, 160)}`)
      await routed.fulfill({ status: response.status, headers: { ...headers, 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' }, body })
    } catch {
      await routed.abort('connectionrefused').catch(() => undefined)
    }
  })
  return state
}

const record = async (id) => {
  const response = await fetch(`${site.origin}/api/v1/share/${id}`)
  return response.ok ? response.json() : null
}
const strokesIn = (file) => {
  if (!fs.existsSync(file)) return []
  try { return famd.parseFamd(fs.readFileSync(file, 'utf8')).payload?.ink?.strokes ?? [] } catch { return [] }
}
const drag = async (page, from, to, steps = 14) => {
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  for (let step = 1; step <= steps; step += 1) await page.mouse.move(from.x + (to.x - from.x) * step / steps, from.y + (to.y - from.y) * step / steps, { steps: 1 })
  await page.mouse.up()
}
const showPage = async (page, number) => {
  await page.evaluate((selector) => document.querySelector(selector)?.scrollIntoView({ block: 'center' }), `[data-pdf-page="${number}"]`)
  await sleep(400)
}
const pagePoint = async (page, number, u, v) => {
  await showPage(page, number)
  const box = await page.locator(`[data-pdf-page="${number}"]`).first().boundingBox()
  return { x: box.x + box.width * u, y: box.y + box.height * v }
}
/** Centroids of the ink on the board's canvases, as fractions of page 1's box, one per blob row band (rough). */
const inkRows = (page) => page.evaluate(() => {
  const box = document.querySelector('[data-pdf-page="1"]')?.getBoundingClientRect()
  if (!box) return []
  const rows = new Map()
  for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
    const rect = canvas.getBoundingClientRect()
    if (rect.width < 2 || rect.height < 2 || !canvas.width || !canvas.height) continue
    let data
    try { data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data } catch { continue }
    const stride = 3
    for (let y = 0; y < canvas.height; y += stride) {
      for (let x = 0; x < canvas.width; x += stride) {
        if (data[(y * canvas.width + x) * 4 + 3] <= 40) continue
        const u = (rect.left + (x / canvas.width) * rect.width - box.left) / box.width
        const v = (rect.top + (y / canvas.height) * rect.height - box.top) / box.height
        if (u < 0 || u > 1 || v < 0 || v > 1) continue
        const band = Math.round(v * 20)
        const entry = rows.get(band) ?? { u: 0, v: 0, n: 0 }
        entry.u += u; entry.v += v; entry.n += 1
        rows.set(band, entry)
      }
    }
  }
  return [...rows.values()].filter((row) => row.n > 6).map((row) => ({ u: row.u / row.n, v: row.v / row.n, n: row.n }))
})
const hasInkNear = async (page, v, tolerance = 0.04) => (await inkRows(page)).some((row) => Math.abs(row.v - v) < tolerance)
/** Starts a watcher in the page: the time (epoch ms) ink first shows at (u, v) of page 1, checked every frame. */
const watchInkAt = (page, u, v) => page.evaluate(({ u: fu, v: fv }) => {
  window.__inkSeenAt = 0
  const look = () => {
    const box = document.querySelector('[data-pdf-page="1"]')?.getBoundingClientRect()
    if (box) {
      const px = box.left + box.width * fu
      const py = box.top + box.height * fv
      for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
        const rect = canvas.getBoundingClientRect()
        if (!canvas.width || !canvas.height || px < rect.left || px > rect.right || py < rect.top || py > rect.bottom) continue
        const x = Math.round((px - rect.left) / rect.width * canvas.width)
        const y = Math.round((py - rect.top) / rect.height * canvas.height)
        let data
        try { data = canvas.getContext('2d').getImageData(Math.max(0, x - 4), Math.max(0, y - 4), 9, 9).data } catch { continue }
        for (let index = 3; index < data.length; index += 4) if (data[index] > 40) { window.__inkSeenAt = Date.now(); return }
      }
    }
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}, { u, v })
const watchWebStrokes = (page, count) => page.evaluate((wanted) => {
  window.__webSeenAt = 0
  const look = () => {
    if (document.querySelectorAll('.share-ink polyline, .share-ink circle').length >= wanted) { window.__webSeenAt = Date.now(); return }
    requestAnimationFrame(look)
  }
  requestAnimationFrame(look)
}, count)
const toasts = (page) => page.evaluate(() => [...document.querySelectorAll('.toast, [role="alert"], [role="status"], .ink-notice, .drawing-notice')].map((node) => node.textContent.trim()).filter(Boolean)).catch(() => [])
const penOn = async (page) => {
  if (await page.locator('.lw-drawing-board.is-input-active').count()) return
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  await sleep(500)
}
const penOff = async (page) => {
  if (!(await page.locator('.lw-drawing-board.is-input-active').count())) return
  await page.locator('button[aria-label="Stift"]').first().click()
  await sleep(400)
}
const shareFromTree = async (page, name, folder) => {
  const row = folder
    ? page.locator('.file-tree__row[data-kind="folder"]', { hasText: name }).first()
    : page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: name }).first()
  await row.click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: 'Gemeinsam' }).first().click()
  const input = page.locator('.share-link-dialog input').first()
  await input.waitFor({ timeout: 60_000 })
  const link = await input.inputValue()
  await page.keyboard.press('Escape')
  return /id=([a-f0-9]{32})/u.exec(link)?.[1] ?? ''
}
const joinShare = async (profile, page, id, first) => {
  const second = launch(profile, [`fanotes://share/${id}`])
  apps.push(second)
  if (first) {
    const dialog = page.locator('.share-username-dialog')
    await dialog.waitFor({ timeout: 30_000 })
    await dialog.locator('input').fill('anna')
    await dialog.getByRole('button', { name: 'Festlegen' }).click()
  }
  await page.getByRole('button', { name: 'Oberste Ebene' }).click({ timeout: 30_000 })
}

const apps = []
let web = null
try {
  // ── 1. Share a PDF note; the joiner and the browser get it ──────────────────
  const ownerApp = launch(owner)
  apps.push(ownerApp)
  const ownerPage = (await connect(ownerApp)).page
  ownerPage.on('console', (message) => { if (['warning', 'error'].includes(message.type()) && /live|share|ink/iu.test(message.text())) console.log(`owner console: ${message.text().slice(0, 300)}`) })
  await route(ownerPage)
  await ownerPage.reload()
  await ownerPage.waitForFunction(() => Boolean(document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  await dismissNotices(ownerPage)
  await openFile(ownerPage, 'Blatt', 'Mathe')
  await waitPdfRendered(ownerPage)
  const id = await shareFromTree(ownerPage, 'Blatt')
  ok('the owner shares the PDF note from the file tree', /^[a-f0-9]{32}$/u.test(id), id)
  const shared = await record(id)
  const note = shared?.notes?.[0]
  ok('the share record names the PDF by hash', note?.type === 'pdf' && note?.file?.mime === 'application/pdf' && note?.file?.size === PDF.length, JSON.stringify(note?.file))
  const head = await fetch(`${site.origin}/api/v1/share/${id}/files/${note?.file?.hash}`, { method: 'HEAD' })
  ok('the PDF bytes are uploaded', head.status === 200, head.status)
  ok('an upload without the owner key is refused', (await fetch(`${site.origin}/api/v1/share/${id}/files/${note?.file?.hash}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf' }, body: PDF })).status === 403)

  const joinerApp = launch(joiner)
  apps.push(joinerApp)
  const joinerPage = (await connect(joinerApp)).page
  joinerPage.on('console', (message) => { if (['warning', 'error'].includes(message.type()) && /live|share|ink/iu.test(message.text())) console.log(`joiner console: ${message.text().slice(0, 300)}`) })
  const joinerNet = await route(joinerPage, 'joiner')
  await dismissNotices(joinerPage)
  await joinShare(joiner, joinerPage, id, true)
  const joinedPdf = path.join(joiner.vault, 'Blatt.pdf')
  ok('the joiner gets the PDF note (same bytes)', await until(() => fs.existsSync(joinedPdf) && fs.readFileSync(joinedPdf).equals(PDF), 'joined pdf', 30_000).then(() => true, () => false), fs.readdirSync(joiner.vault).join(', '))
  await waitPdfRendered(joinerPage).catch(() => undefined)
  const joinerFamd = path.join(joiner.vault, 'Blatt.famd')
  const ownerFamd = path.join(owner.vault, 'Mathe', 'Blatt.famd')

  const playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core')
  const chromium = playwright.chromium ?? playwright.default.chromium
  web = await chromium.launch({ executablePath: process.env.CHROMIUM || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-gpu'] })
  const webPage = await web.newPage({ viewport: { width: 1100, height: 1000 } })
  const webErrors = []
  webPage.on('pageerror', (error) => webErrors.push(String(error)))
  webPage.on('console', (message) => { if (message.type() === 'error') webErrors.push(message.text()) })
  await webPage.goto(`${site.origin}/share/?id=${id}`)
  await webPage.locator('[data-share-choice="view"]').click({ timeout: 15_000 })
  ok('the browser page paints the PDF with pdf.js', await webPage.waitForSelector('.share-pdf-canvas[data-painted="1"]', { timeout: 30_000 }).then(() => true, () => false), webErrors.join(' | ').slice(0, 300))
  const webStrokes = () => webPage.locator('.share-ink polyline, .share-ink circle').count()

  // ── 2. Live ink, both at once, text box, text marks ─────────────────────────
  await penOn(ownerPage)
  await penOn(joinerPage)
  await sleep(1500)
  const ownerFrom = await pagePoint(ownerPage, 1, 0.2, 0.3)
  const ownerTo = await pagePoint(ownerPage, 1, 0.6, 0.3)
  await watchInkAt(joinerPage, 0.4, 0.3)
  await watchWebStrokes(webPage, 1)
  await drag(ownerPage, ownerFrom, ownerTo)
  const penUp = Date.now()
  await until(async () => (await joinerPage.evaluate(() => window.__inkSeenAt)) > 0, 'stroke in the joiner app', 10_000).catch(() => undefined)
  const joinerMs = (await joinerPage.evaluate(() => window.__inkSeenAt)) - penUp
  await until(async () => (await webPage.evaluate(() => window.__webSeenAt)) > 0, 'stroke in the browser', 10_000).catch(() => undefined)
  const webMs = (await webPage.evaluate(() => window.__webSeenAt)) - penUp
  console.log(`latency: joiner app ${joinerMs} ms, browser ${webMs} ms after pen-up`)
  ok(`a stroke appears in the other app within about a second (${joinerMs} ms after pen-up)`, joinerMs < 1500)
  ok(`a stroke appears in the browser page within about a second (${webMs} ms)`, webMs < 2000)
  const ownerRow = (await inkRows(ownerPage)).find((row) => Math.abs(row.v - 0.3) < 0.05)
  const joinerRow = (await inkRows(joinerPage)).find((row) => Math.abs(row.v - 0.3) < 0.05)
  ok('the stroke sits on the same spot of the page in both apps', Boolean(ownerRow && joinerRow && Math.abs(ownerRow.u - joinerRow.u) < 0.03 && Math.abs(ownerRow.v - joinerRow.v) < 0.03), JSON.stringify([ownerRow, joinerRow]))
  const webSpot = await webPage.evaluate(() => {
    const line = document.querySelector('.share-ink polyline')
    const pageBox = document.querySelector('.share-pdf-page[data-page="1"]')?.getBoundingClientRect()
    const box = line?.getBoundingClientRect()
    return box && pageBox ? { u: (box.left + box.width / 2 - pageBox.left) / pageBox.width, v: (box.top + box.height / 2 - pageBox.top) / pageBox.height } : null
  })
  ok('the browser draws the stroke on the same spot of the PDF page', Boolean(webSpot && ownerRow && Math.abs(webSpot.u - ownerRow.u) < 0.04 && Math.abs(webSpot.v - ownerRow.v) < 0.04), JSON.stringify(webSpot))

  // Both draw at the same moment.
  const [a1, a2, b1, b2] = [await pagePoint(ownerPage, 1, 0.2, 0.45), await pagePoint(ownerPage, 1, 0.6, 0.45), await pagePoint(joinerPage, 1, 0.2, 0.6), await pagePoint(joinerPage, 1, 0.6, 0.6)]
  await Promise.all([drag(ownerPage, a1, a2), drag(joinerPage, b1, b2)])
  const allThree = async (page) => (await hasInkNear(page, 0.3)) && (await hasInkNear(page, 0.45)) && (await hasInkNear(page, 0.6))
  console.log('toasts:', JSON.stringify(await toasts(ownerPage)), JSON.stringify(await toasts(joinerPage)), 'joiner sends', joinerNet.sends, 'refused', joinerNet.refused)
  const debugDir = process.env.SHARE_FILES_DEBUG_DIR
  if (debugDir) {
    await sleep(2500)
    await ownerPage.screenshot({ path: path.join(debugDir, 'debug-owner.png') })
    await joinerPage.screenshot({ path: path.join(debugDir, 'debug-joiner.png') })
    console.log('record strokes', JSON.stringify(((await record(id))?.notes?.[0]?.ink?.strokes ?? []).map((item) => [item.color, item.points.length, item.points[0]])))
    console.log('owner rows', JSON.stringify(await inkRows(ownerPage)), 'joiner rows', JSON.stringify(await inkRows(joinerPage)))
  }
  ok('both drawing at once: the owner has all three strokes', await until(() => allThree(ownerPage), 'owner three', 10_000).then(() => true, () => false))
  ok('both drawing at once: the joiner has all three strokes', await until(() => allThree(joinerPage), 'joiner three', 10_000).then(() => true, () => false))
  ok('both drawing at once: the browser has all three strokes', await until(async () => (await webStrokes()) === 3, 'web three', 10_000).then(() => true, () => false), await webStrokes())
  ok('the share record holds the three strokes for older clients', await until(async () => (await record(id))?.notes?.[0]?.ink?.strokes?.length === 3, 'record three', 10_000).then(() => true, () => false))

  // A text box placed by the joiner.
  await penOff(joinerPage)
  await joinerPage.locator('button[aria-label="Textfeld einfügen"]').click()
  const fieldAt = await pagePoint(joinerPage, 2, 0.65, 0.35)
  await joinerPage.mouse.click(fieldAt.x, fieldAt.y)
  await joinerPage.keyboard.type('Lösung: x = 4', { delay: 20 })
  await joinerPage.mouse.click(5, 300)
  const ownerFieldText = () => ownerPage.evaluate(() => [...document.querySelectorAll('textarea, .note-text-field')].map((node) => node.value ?? node.textContent).join('\n'))
  if (process.env.SHARE_FILES_DEBUG_DIR) {
    await sleep(2000)
    await joinerPage.screenshot({ path: path.join(process.env.SHARE_FILES_DEBUG_DIR, 'debug-joiner-field.png') })
    console.log('debug fields: record', JSON.stringify((await record(id))?.notes?.[0]?.textFields ?? null), 'joiner dom', JSON.stringify(await joinerPage.evaluate(() => [...document.querySelectorAll('textarea')].map((node) => node.value))))
  }
  ok('a text box reaches the other app', await until(async () => (await ownerFieldText()).includes('Lösung: x = 4'), 'owner text box', 10_000).then(() => true, () => false))
  ok('a text box reaches the browser', await until(async () => (await webPage.locator('.share-field').allInnerTexts()).some((text) => text.includes('Lösung: x = 4')), 'web text box', 10_000).then(() => true, () => false))

  // The PDF's text marks live in the .famd body: the owner marks "Aufgabe 1" on page 1 (select, "Auswahl markieren").
  await penOff(ownerPage)
  // Text can only be selected with the handwriting layer closed (the text layer is not selectable while inking).
  for (let attempt = 0; attempt < 3 && await ownerPage.locator('.pdf-note-view.is-inking, .unified-note-view.is-inking').count(); attempt += 1) {
    await ownerPage.keyboard.press('Escape')
    await sleep(400)
    if (await ownerPage.locator('.pdf-note-view.is-inking, .unified-note-view.is-inking').count()) {
      await ownerPage.locator('button[aria-label="Stift"]').first().click()
      await sleep(600)
    }
  }
  await showPage(ownerPage, 1)
  const selected = await ownerPage.evaluate(() => {
    // The deepest element of page 1 that holds the page's text (the text layer's run).
    const holders = [...document.querySelectorAll('[data-pdf-page="1"] *')].filter((node) => node.textContent?.includes('Aufgabe'))
    const span = holders.find((node) => ![...node.children].some((child) => child.textContent?.includes('Aufgabe')))
    if (!span) return false
    const range = document.createRange()
    range.selectNodeContents(span)
    const selection = window.getSelection()
    selection.removeAllRanges()
    selection.addRange(range)
    const text = selection.toString()
    return text.includes('Aufgabe')
  })
  ok('the owner selects text on the PDF page', selected)
  // In a "Mathe" folder the subject toolbar keeps this tool in the "more" menu, which is only in the page while it is open.
  const markButton = ownerPage.locator('button[aria-label="Auswahl markieren"]').first()
  if (!(await markButton.count())) await ownerPage.locator('button[aria-label="Weitere PDF-Aktionen"]').first().click()
  await markButton.click()
  if (process.env.SHARE_FILES_DEBUG_DIR) {
    await sleep(4000)
    console.log('debug marks: record', JSON.stringify((await record(id))?.notes?.[0]?.content ?? '').slice(0, 200), 'owner famd body', JSON.stringify(famd.stripFamdPayload(fs.readFileSync(ownerFamd, 'utf8'))).slice(0, 200))
  }
  const marked = (file) => fs.existsSync(file) && /fanotes-pdf-marks-v1[\s\S]*"quote":\s*"Aufgabe/u.test(famd.stripFamdPayload(fs.readFileSync(file, 'utf8')))
  ok('the owner\'s mark is saved in its .famd', await until(() => marked(ownerFamd), 'owner marks', 10_000).then(() => true, () => false))
  ok('the PDF text marks reach the joiner\'s note', await until(() => marked(joinerFamd), 'joiner marks', 15_000).then(() => true, () => false),
    JSON.stringify([famd.stripFamdPayload(fs.readFileSync(ownerFamd, 'utf8')).slice(-160), (await record(id))?.notes?.[0]?.content?.slice(-160)]))

  // ── 3. Offline drawing merges on reconnect ─────────────────────────────────
  await penOn(joinerPage)
  await penOn(ownerPage)
  joinerNet.offline = true
  await sleep(800)
  await drag(joinerPage, await pagePoint(joinerPage, 2, 0.1, 0.45), await pagePoint(joinerPage, 2, 0.45, 0.45))
  await drag(ownerPage, await pagePoint(ownerPage, 2, 0.1, 0.6), await pagePoint(ownerPage, 2, 0.45, 0.6))
  await sleep(2500)
  const onPage2 = async (page, v) => { await showPage(page, 2); return onPage2Shown(page, v) }
  const onPage2Shown = (page, v) => page.evaluate(async ({ v: target }) => {
    const box = document.querySelector('[data-pdf-page="2"]')?.getBoundingClientRect()
    if (!box) return false
    for (const canvas of document.querySelectorAll('.lw-drawing-board canvas')) {
      const rect = canvas.getBoundingClientRect()
      if (!canvas.width || !canvas.height) continue
      let data
      try { data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data } catch { continue }
      const y = Math.round(((box.top + box.height * target) - rect.top) / rect.height * canvas.height)
      for (let dy = -6; dy <= 6; dy += 1) {
        const row = y + dy
        if (row < 0 || row >= canvas.height) continue
        for (let x = 0; x < canvas.width; x += 2) if (data[(row * canvas.width + x) * 4 + 3] > 40) return true
      }
    }
    return false
  }, { v })
  ok('while offline the joiner does not get the owner\'s new stroke', !(await onPage2(joinerPage, 0.6)))
  joinerNet.offline = false
  ok('after reconnecting the owner has the joiner\'s offline stroke', await until(() => onPage2(ownerPage, 0.45), 'owner gets offline stroke', 40_000).then(() => true, () => false))
  ok('after reconnecting the joiner has the owner\'s stroke', await until(() => onPage2(joinerPage, 0.6), 'joiner gets owner stroke', 40_000).then(() => true, () => false))
  ok('the share holds all five strokes', await until(async () => (await record(id))?.notes?.[0]?.ink?.strokes?.length === 5, 'record five', 20_000).then(() => true, () => false), (await record(id))?.notes?.[0]?.ink?.strokes?.length)
  ok('the owner\'s .famd on disk holds all five strokes', await until(() => strokesIn(ownerFamd).length === 5, 'owner famd five', 20_000).then(() => true, () => false), strokesIn(ownerFamd).length)
  ok('the joiner\'s .famd on disk holds all five strokes', await until(() => strokesIn(joinerFamd).length === 5, 'joiner famd five', 20_000).then(() => true, () => false), strokesIn(joinerFamd).length)
  if (shots) {
    await ownerPage.screenshot({ path: path.join(shots, 'owner-fabio-pdf.png') })
    await joinerPage.screenshot({ path: path.join(shots, 'joiner-anna-pdf.png') })
    await webPage.screenshot({ path: path.join(shots, 'browser-pdf.png'), fullPage: true })
  }

  // ── 4. A folder share with a PDF, a picture and a markdown note ──────────
  await penOff(ownerPage)
  const folderId = await shareFromTree(ownerPage, 'Kurs', true)
  const folder = await record(folderId)
  const types = (folder?.notes ?? []).map((entry) => `${entry.path}:${entry.type ?? 'markdown'}`).sort()
  ok('the folder share holds the PDF, the picture and the markdown note', JSON.stringify(types) === JSON.stringify(['Kurs/Plan.md:markdown', 'Kurs/Skript.pdf:pdf', 'Kurs/Tafel.png:image']), JSON.stringify(types))
  await joinShare(joiner, joinerPage, folderId, false)
  const joinedFolder = path.join(joiner.vault, 'Kurs')
  console.log('joiner toasts:', JSON.stringify(await toasts(joinerPage)))
  ok('the joiner gets all three', await until(() => ['Skript.pdf', 'Plan.md', 'Tafel.md'].every((name) => fs.existsSync(path.join(joinedFolder, name))), 'folder files', 30_000).then(() => true, () => false), fs.existsSync(joinedFolder) ? fs.readdirSync(joinedFolder).join(', ') : 'no folder')
  const pictureNote = path.join(joinedFolder, 'Tafel.md')
  ok('the picture arrives as a note holding it', await until(() => fs.existsSync(pictureNote) && /fanotes-worksheet:/u.test(fs.readFileSync(pictureNote, 'utf8')), 'picture note', 15_000).then(() => true, () => false))
  const folderPage = await web.newPage({ viewport: { width: 1100, height: 1000 } })
  await folderPage.goto(`${site.origin}/share/?id=${folderId}`)
  await folderPage.locator('[data-share-choice="view"]').click({ timeout: 15_000 })
  ok('the browser shows the folder: PDF, picture and text', await until(async () => (
    (await folderPage.locator('.share-pdf-canvas[data-painted="1"]').count()) >= 1
    && (await folderPage.locator('img.share-image').evaluate((image) => image.complete && image.naturalWidth === 2).catch(() => false))
    && (await folderPage.locator('#share-view').innerText()).includes('Montag: Kapitel 3')
  ), 'folder in browser', 30_000).then(() => true, () => false))
  if (shots) await folderPage.screenshot({ path: path.join(shots, 'browser-folder.png'), fullPage: true })
  ok('no errors on the share pages', webErrors.length === 0, webErrors.join(' | ').slice(0, 300))
} catch (error) {
  ok('flow finished', false, error instanceof Error ? error.stack?.slice(0, 800) : String(error))
} finally {
  await web?.close().catch(() => undefined)
  for (const app of apps.reverse()) await stop(app, null).catch(() => undefined)
  await site.stop().catch(() => undefined)
  owner.dispose()
  joiner.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
