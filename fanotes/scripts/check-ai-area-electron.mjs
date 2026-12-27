// Real Electron check for "select an area" and the three main AI actions, against a fake LM Studio server (no real
// model, synthetic notes and a temp profile only). A rectangle is dragged with the mouse, and the picture the provider
// receives is compared with what the window shows in that rectangle:
//   - over typed text, a picture, ink and a PDF page with ink; at two zoom levels, on a turned sheet, scrolled, dark
//   - it is sharper than the screen, and nothing outside the rectangle is in it
//   - nothing is sent before an action is pressed; the note on disk is unchanged afterwards; Escape cancels
//   - Ask, Explain, Give solution up front; "More" holds every other action
//   - a model without pictures: one sentence, the recognised text only after a click; an error and a cancelled request
//     keep the question; follow-up, copy, insert and undo
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Screenshots go to FANOTES_AI_SHOTS.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, makePdf, openFile, root, sleep, stop, until, waitPdfRendered } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`AI area flow: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('AI area flow: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')

const shots = process.env.FANOTES_AI_SHOTS || fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-area-shots-'))
fs.mkdirSync(shots, { recursive: true })
const { ok, failed, count } = createReporter()

// ---- fake LM Studio ---------------------------------------------------------
/** `vision`: what the model list says; `mode`: how a request is answered. */
const fake = { vision: true, mode: 'ok' }
const requests = []
const ANSWER = 'Die Lösung ist $x = 2$.\n\n$$\n2x = 4\n$$\n\n**x = 2**'
const server = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', async () => {
    if (request.url?.startsWith('/api/v0/models') || request.url?.startsWith('/v1/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model', type: fake.vision ? 'vlm' : 'llm', state: 'loaded', max_context_length: 32768 }] }))
      return
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404); response.end('{}'); return }
    const payload = JSON.parse(body)
    const content = payload.messages.at(-1)?.content
    const parts = Array.isArray(content) ? content : [{ type: 'text', text: String(content ?? '') }]
    const entry = { text: parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n'), images: parts.filter((part) => part.type === 'image_url').map((part) => part.image_url.url), closed: false }
    requests.push(entry)
    response.on('close', () => { entry.closed = true })
    if (fake.mode === 'error') { response.writeHead(400, { 'Content-Type': 'application/json' }); response.end('{"error":{"message":"synthetic failure"}}'); return }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (fake.mode === 'slow') { response.write(': waiting\n\n'); return }
    const reply = `<result>${ANSWER}</result>`
    for (let at = 0; at < reply.length; at += 20) response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(at, at + 20) } }] })}\n\n`)
    response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 20 } })}\n\n`)
    response.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

// ---- synthetic notes --------------------------------------------------------
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (bytes) => { let c = 0xffffffff; for (const byte of bytes) c = crcTable[(c ^ byte) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const png = (width, height, colour) => {
  const rows = Buffer.alloc(height * (1 + width * 3))
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) rows.set(colour(x, y), y * (1 + width * 3) + 1 + x * 3)
  const chunk = (type, data) => { const head = Buffer.from(type, 'latin1'); const out = Buffer.alloc(12 + data.length); out.writeUInt32BE(data.length, 0); head.copy(out, 4); data.copy(out, 8); out.writeUInt32BE(crc(Buffer.concat([head, data])), 8 + data.length); return out }
  const header = Buffer.alloc(13); header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(rows)), chunk('IEND', Buffer.alloc(0))])
}
const at = '2026-12-01T00:00:00.000Z'
const stroke = (color, points, extra = {}) => ({ color, baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', ...extra, points: points.map(([x, y], k) => ({ x, y, t: k * 8, pressure: 0.5 })) })
const line = (x0, y0, x1, y1, n = 24) => Array.from({ length: n }, (_, k) => [x0 + (x1 - x0) * k / (n - 1), y0 + (y1 - y0) * k / (n - 1)])
const wave = (x0, x1, y, high) => Array.from({ length: 60 }, (_, k) => [x0 + (x1 - x0) * k / 59, y + Math.sin(k / 4) * high])
// Red and blue are drawn inside the areas, magenta only outside of them.
const INK = [
  stroke('#d62828', wave(0.15, 0.45, 0.52, 0.012)),
  stroke('#1d4ed8', line(0.15, 0.56, 0.45, 0.56)),
  stroke('#ffd60a', line(0.16, 0.545, 0.44, 0.545), { brush: 'highlighter', baseWidth: 18, opacity: 0.45, purpose: 'art' }),
  stroke('#ff00ff', line(0.55, 0.5, 0.75, 0.58)),
]
const ink = (strokes, sourceHeight = 1273) => ({ schemaVersion: 1, title: 'x', paperStyle: 'squares', sourceWidth: 900, sourceHeight, createdAt: at, updatedAt: at, strokes })
const createVault = (profile) => {
  fs.writeFileSync(path.join(profile.vault, 'bild.png'), png(240, 120, (x, y) => (x < 120 ? (y < 60 ? [20, 160, 90] : [240, 160, 20]) : (Math.floor(x / 8) + Math.floor(y / 8)) % 2 ? [30, 30, 30] : [230, 230, 230])))
  const note = path.join(profile.vault, 'Aufgabe.famd')
  fs.writeFileSync(note, serializeFamd('# Gleichungen\n\nLöse die Gleichung 2x + 3 = 7 nach x auf.\n\n![Bild](bild.png)\n\n', { ...emptyFamdPayload(at), ink: ink(INK), paperStyle: 'squares', textFields: [] }))
  fs.writeFileSync(path.join(profile.vault, 'Blatt.pdf'), makePdf(['[0 0 595 842]', '[0 0 595 842]']))
  fs.writeFileSync(path.join(profile.vault, 'Nur Text.md'), '# Nur Text\n\nEin Satz zum Erklären.\n\nNoch ein Absatz.\n')
  return { note }
}

const run = async (name, settings, flow) => {
  const profile = createProfile(`ai-area-${name}-`, { aiProvider: 'lmstudio', lmStudioBaseUrl: baseUrl, lmStudioModel: 'fake-model', theme: 'light', ...settings })
  const files = createVault(profile)
  const app = launch(profile)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    await dismissNotices(connected.page)
    await flow(connected.page, { profile, ...files })
  } catch (error) {
    ok(`${name}: flow completed (${String(error?.message ?? error).slice(0, 300)})`, false)
    await connectedShot(browser, name)
    console.log(app.output().slice(-600))
  } finally {
    await stop(app, browser)
    profile.dispose()
  }
}
const connectedShot = async (browser, name) => {
  for (const page of browser?.contexts().flatMap((context) => context.pages()) ?? []) {
    if (await page.evaluate(() => Boolean(window.fanotes)).catch(() => false)) await page.screenshot({ path: path.join(shots, `failed-${name}.png`) }).catch(() => {})
  }
}

// ---- the gesture and the comparison -----------------------------------------
const PREVIEW = '.ai-actions-menu .ai-picture-frame img'
/** Escape with nothing open resets zoom and rotation of the sheet, so it is pressed only when a panel is open. */
const closePanel = async (page) => {
  for (let tries = 0; tries < 3 && await page.locator('.ai-actions-card, .ai-actions-menu').count(); tries += 1) { await page.keyboard.press('Escape'); await sleep(120) }
}
const openOverlay = async (page) => {
  await closePanel(page)
  await page.evaluate(() => { document.activeElement?.blur?.() })
  await page.keyboard.press('Control+Shift+A')
  const button = page.locator('[data-ai-front="area"]')
  await button.waitFor({ timeout: 10_000 })
  await button.click()
  await page.waitForSelector('.ai-area-overlay', { timeout: 5_000 })
}
const drag = async (page, box) => {
  await page.mouse.move(box.x, box.y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 5 })
  await page.mouse.move(box.x + box.width, box.y + box.height, { steps: 5 })
  await page.mouse.up()
}
/** Mean difference (0–255) of picture and screen in the rectangle, how much finer the picture is, and the colours in it. */
const compare = (page, picture, screen) => page.evaluate(async ([sent, shown]) => {
  const load = async (url) => { const image = new Image(); image.src = url; await image.decode(); return image }
  const draw = (source, width, height) => { const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height; const context = canvas.getContext('2d', { willReadFrequently: true }); context.imageSmoothingQuality = 'high'; context.drawImage(source, 0, 0, width, height); return { canvas, data: context.getImageData(0, 0, width, height).data } }
  const a = await load(sent); const b = await load(shown)
  const small = draw(a, b.width, b.height); const screenData = draw(b, b.width, b.height)
  const mean = (x, y) => { let sum = 0; for (let i = 0; i < x.length; i += 4) sum += Math.abs(x[i] - y[i]) + Math.abs(x[i + 1] - y[i + 1]) + Math.abs(x[i + 2] - y[i + 2]); return sum / (x.length / 4) / 3 }
  const full = draw(a, a.width, a.height)
  const blurred = draw(small.canvas, a.width, a.height)
  const colours = (data) => {
    const found = { red: 0, blue: 0, magenta: 0, green: 0, orange: 0, yellow: 0 }
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, bl] = [data[i], data[i + 1], data[i + 2]]
      if (r > 190 && g < 80 && bl < 80) found.red += 1
      else if (r < 70 && g < 120 && bl > 180) found.blue += 1
      else if (r > 200 && g < 90 && bl > 200) found.magenta += 1
      else if (r < 60 && g > 130 && bl < 130 && bl > 50) found.green += 1
      else if (r > 220 && g > 130 && g < 190 && bl < 60) found.orange += 1
      if (r > 225 && g > 215 && r - bl > 18) found.yellow += 1
    }
    for (const key of Object.keys(found)) found[key] = found[key] / (data.length / 4)
    return found
  }
  // Dark parts of the window that have no dark part at the same place (2 px around) in the picture, and the other way round.
  const isDark = (data, x, y, limit) => { const i = (y * b.width + x) * 4; return x >= 0 && y >= 0 && x < b.width && y < b.height && data[i] + data[i + 1] + data[i + 2] < limit }
  const lost = (from, to) => {
    let dark = 0; let gone = 0
    for (let y = 2; y < b.height - 2; y += 1) for (let x = 2; x < b.width - 2; x += 1) {
      if (!isDark(from, x, y, 240)) continue
      dark += 1
      let found = false
      for (let dy = -2; dy <= 2 && !found; dy += 1) for (let dx = -2; dx <= 2 && !found; dx += 1) found = isDark(to, x + dx, y + dy, 480)
      if (!found) gone += 1
    }
    return dark ? gone / dark : 0
  }
  const missing = lost(screenData.data, small.data); const extra = lost(small.data, screenData.data)
  let clear = 0
  for (let i = 3; i < full.data.length; i += 4) if (full.data[i] < 255) clear += 1
  return { width: a.width, height: a.height, clear, missing, extra, difference: mean(small.data, screenData.data), detail: mean(full.data, blurred.data), sent: colours(full.data), shown: colours(screenData.data), paper: [...full.data.slice(0, 3)], screenPaper: [...screenData.data.slice(0, 3)] }
}, [picture, screen])

/** Drags the rectangle, presses an action and checks the picture the server got against the window. */
const sendArea = async (page, label, box, { action = 'explain', tolerance = 9, shot = null, ends = true } = {}) => {
  const rounded = { x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height) }
  await closePanel(page)
  await page.mouse.move(2, 2)
  await sleep(350)
  const screen = `data:image/png;base64,${(await page.screenshot({ clip: rounded })).toString('base64')}`
  const before = requests.length
  await openOverlay(page)
  if (shot) {
    await page.mouse.move(rounded.x, rounded.y); await page.mouse.down()
    await page.mouse.move(rounded.x + rounded.width, rounded.y + rounded.height, { steps: 6 })
    await page.screenshot({ path: path.join(shots, `${shot}-drag.png`) })
    await page.mouse.up()
  } else await drag(page, rounded)
  await page.waitForSelector(PREVIEW, { timeout: 20_000 })
  if (shot) await page.screenshot({ path: path.join(shots, `${shot}-panel.png`) })
  await sleep(300)
  const panel = await page.locator('.ai-actions-menu').first().evaluate((element) => { const rect = element.getBoundingClientRect(); return [rect.left, rect.top, innerWidth - rect.right, innerHeight - rect.bottom].map(Math.round) })
  ok(`${label}: the panel with the preview is inside the window`, panel.every((space) => space >= 0), panel)
  ok(`${label}: nothing is sent before an action is pressed`, requests.length === before, requests.length - before)
  const preview = await page.locator(PREVIEW).getAttribute('src')
  await page.locator(`[data-ai-front="${action}"]`).click()
  await until(() => requests.length > before, `${label}: the request arrived`)
  const got = requests.at(-1)
  ok(`${label}: exactly one picture is sent, the one in the preview`, got.images.length === 1 && got.images[0] === preview, `${got.images.length} pictures`)
  fs.writeFileSync(path.join(shots, `sent-${label.replace(/\W+/gu, '-')}.png`), Buffer.from(got.images[0].split(',')[1], 'base64'))
  const result = await compare(page, got.images[0], screen)
  ok(`${label}: the picture shows the rectangle as the window does`, result.difference < tolerance && Math.abs(result.width / result.height - rounded.width / rounded.height) < 0.03, `difference ${result.difference.toFixed(2)}, ${result.width}x${result.height} for ${rounded.width}x${rounded.height}`)
  ok(`${label}: everything dark in the window is at the same place in the picture, and nothing else`, result.missing < 0.05 && result.extra < 0.05, `missing ${(result.missing * 100).toFixed(1)} %, extra ${(result.extra * 100).toFixed(1)} %`)
  ok(`${label}: the paper fills the picture to its edges`, result.clear === 0, `${result.clear} transparent pixels`)
  if (ends) { await page.waitForSelector('.ai-actions-answer', { timeout: 15_000 }); await closePanel(page) }
  return { ...result, request: got, box: rounded }
}

/** A part of the sheet as a window rectangle, from fractions of the sheet. */
const sheetBox = (page, selector, [x0, y0, x1, y1]) => page.locator(selector).first().evaluate((element, [a, b, c, d]) => {
  const rect = element.getBoundingClientRect()
  return { x: rect.left + rect.width * a, y: rect.top + rect.height * b, width: rect.width * (c - a), height: rect.height * (d - b) }
}, [x0, y0, x1, y1])
/** The rectangle around everything drawn in one of the colours, as the window shows it. */
const inkBox = async (page, colours, pad = 14) => {
  const pane = await page.locator('.paper-view').first().boundingBox()
  const clip = { x: Math.ceil(pane.x), y: Math.ceil(pane.y), width: Math.floor(pane.width) - 16, height: Math.floor(pane.height) - 16 }
  const url = `data:image/png;base64,${(await page.screenshot({ clip })).toString('base64')}`
  const found = await page.evaluate(async ([source, names]) => {
    const image = new Image(); image.src = source; await image.decode()
    const canvas = document.createElement('canvas'); canvas.width = image.width; canvas.height = image.height
    const context = canvas.getContext('2d'); context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
    const is = { red: (r, g, b) => r > 190 && g < 80 && b < 80, blue: (r, g, b) => r < 70 && g < 120 && b > 180, magenta: (r, g, b) => r > 200 && g < 90 && b > 200 }
    const box = [Infinity, Infinity, -1, -1]
    for (let i = 0; i < data.length; i += 4) if (names.some((name) => is[name](data[i], data[i + 1], data[i + 2]))) {
      const x = (i / 4) % canvas.width; const y = Math.floor(i / 4 / canvas.width)
      box[0] = Math.min(box[0], x); box[1] = Math.min(box[1], y); box[2] = Math.max(box[2], x); box[3] = Math.max(box[3], y)
    }
    return box
  }, [url, colours])
  if (found[2] < 0) throw new Error(`no ${colours} ink on screen`)
  // Kept on the visible sheet: zoomed ink reaches under the sidebar, and a drag cannot start there.
  const left = Math.max(clip.x + 2, clip.x + found[0] - pad); const top = Math.max(clip.y + 2, clip.y + found[1] - pad)
  const right = Math.min(clip.x + clip.width, clip.x + found[2] + pad); const bottom = Math.min(clip.y + clip.height, clip.y + found[3] + pad)
  return { x: left, y: top, width: right - left, height: bottom - top }
}
const boxAround = async (page, selector, pad = 8) => { const box = await page.locator(selector).first().boundingBox(); return { x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2 } }
const zoomIn = async (page) => { await page.locator('button[aria-label="Hineinzoomen"]').first().dispatchEvent('click'); await sleep(900) }
const scrollTo = (page, selector, fraction) => page.locator(selector).first().evaluate((element, y) => {
  const pane = element.closest('.paper-view')
  const rect = element.getBoundingClientRect(); const box = pane.getBoundingClientRect()
  pane.scrollTop += rect.top + rect.height * y - box.top - box.height / 2
}, fraction)

const LINE = '.cm-line:has-text("Löse die")'
const READY = () => { const canvas = document.querySelector('.paper-view .unified-paper canvas'); return canvas && canvas.width > 0 }
const openNote = async (page) => {
  await openFile(page, 'Aufgabe')
  await page.waitForFunction(READY, null, { timeout: 60_000 })
  await page.locator('.cm-content img:not(.cm-widgetBuffer)').first().waitFor({ timeout: 30_000 })
  await sleep(1800)
  if (process.env.FANOTES_AI_DEBUG) console.log(JSON.stringify(await page.evaluate(() => ({ top: document.querySelector('.paper-view').scrollTop, lines: [...document.querySelectorAll('.cm-line')].map((line) => [line.textContent.slice(0, 30), Math.round(line.getBoundingClientRect().top)]) }))))
  await page.locator('.paper-view').first().evaluate((element) => { element.scrollTop = 0 })
  await sleep(500)
}

// ---- 1. German, light: the picture, the menu, answers -----------------------
await run('light', {}, async (page, { profile, note }) => {
  await openNote(page)
  const inkBefore = JSON.stringify(parseFamd(fs.readFileSync(note, 'utf8')).payload.ink.strokes)
  const textBefore = await page.locator('.cm-content').innerText()
  const SHEET = '.unified-paper'

  // The front panel and the "More" list.
  await page.locator('button[aria-label="AI-Aktionen öffnen"]').first().click()
  await page.waitForSelector('.ai-front', { timeout: 10_000 })
  await page.screenshot({ path: path.join(shots, 'light-front.png') })
  ok('the three main actions are up front', JSON.stringify(await page.locator('.ai-front-actions button').allInnerTexts()) === JSON.stringify(['Fragen', 'Erklären', 'Lösung geben']), JSON.stringify(await page.locator('.ai-front-actions button').allInnerTexts()))
  await page.locator('[data-ai-front="more"]').click()
  await page.waitForSelector('[data-ai-action]')
  await page.screenshot({ path: path.join(shots, 'light-more.png') })
  const EARLIER = ['fix', 'clarity', 'shorter', 'longer', 'tone', 'simplify', 'translate', 'summarize', 'flashcards', 'quiz', 'construct', 'structure', 'links', 'important']
  const listed = await page.locator('[data-ai-action]').evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-ai-action')))
  ok('"More" has every other action', EARLIER.every((id) => listed.includes(id)), `missing: ${EARLIER.filter((id) => !listed.includes(id)).join(', ') || 'none'}`)
  ok('"More" does not repeat the three main actions', !['ask', 'explain', 'solve'].some((id) => listed.includes(id)))
  await page.keyboard.press('Escape')

  // Escape cancels; a tap selects nothing.
  await openOverlay(page)
  const sheet = await sheetBox(page, SHEET, [0.2, 0.2, 0.3, 0.3])
  await page.mouse.click(sheet.x, sheet.y)
  ok('a tap selects nothing', (await page.locator('.ai-area-overlay').count()) === 1 && (await page.locator('.ai-actions-menu').count()) === 0)
  await page.mouse.move(sheet.x, sheet.y); await page.mouse.down(); await page.mouse.move(sheet.x + 90, sheet.y + 60, { steps: 3 })
  await page.keyboard.press('Escape')
  await page.mouse.up()
  ok('Escape cancels in the middle of a drag', (await page.locator('.ai-area-overlay').count()) === 0 && (await page.locator('.ai-actions-menu').count()) === 0 && requests.length === 0, requests.length)

  // Typed text and a picture.
  await scrollTo(page, LINE, 0.5); await sleep(700)
  const textLine = await boxAround(page, '.cm-line:has-text("Löse die")', 4)
  const typed = await sendArea(page, 'typed text', { ...textLine, width: Math.min(textLine.width, 420) }, { shot: 'light-text' })
  ok('typed text: the picture is sharper than the screen', typed.detail > 1 && typed.width > typed.box.width * 1.9, `detail ${typed.detail.toFixed(2)}, ${typed.width}px for ${typed.box.width}px`)
  ok('typed text: no text of the note goes along with the picture', !typed.request.text.includes('Löse die Gleichung') && !typed.request.text.includes('Aufgabe'), typed.request.text.slice(0, 400))
  await scrollTo(page, '.cm-content img:not(.cm-widgetBuffer)', 0.5); await sleep(700)
  const picture = await sendArea(page, 'picture', await boxAround(page, '.cm-content img:not(.cm-widgetBuffer)', 10))
  ok('picture: its colours are in the picture', picture.sent.green > 0.02 && picture.sent.orange > 0.02, JSON.stringify(picture.sent))

  // Ink, and a mix of everything.
  await scrollTo(page, SHEET, 0.53); await sleep(900)
  const drawn = await sendArea(page, 'ink', await inkBox(page, ['red', 'blue']), { shot: 'light-ink' })
  ok('ink: pen strokes and the marker are in the picture', drawn.sent.red > 0.002 && drawn.sent.blue > 0.002 && drawn.sent.yellow > 0.01, JSON.stringify(drawn.sent))
  ok('ink: the picture is sharper than the screen', drawn.detail > 0.5 && drawn.width > drawn.box.width * 1.9, `detail ${drawn.detail.toFixed(2)}, ${drawn.width}px for ${drawn.box.width}px`)
  ok('ink: nothing outside the rectangle is in the picture', drawn.sent.magenta === 0, drawn.sent.magenta)
  const beside = await sendArea(page, 'ink beside', await inkBox(page, ['magenta']))
  ok('the stroke beside it is found when it is selected', beside.sent.magenta > 0.001 && beside.sent.red === 0, JSON.stringify(beside.sent))

  // Zoomed, then turned.
  await zoomIn(page); await zoomIn(page); await zoomIn(page)
  const zoom = Number(await page.locator('.paper-view').first().getAttribute('data-paper-zoom'))
  await scrollTo(page, SHEET, 0.53); await sleep(1500)
  const zoomed = await sendArea(page, 'ink zoomed', await inkBox(page, ['red', 'blue']), { shot: 'light-zoomed' })
  ok('zoomed: the sheet really was zoomed and the strokes are there', zoom > 1.05 && zoomed.box.width > drawn.box.width * 1.05 && zoomed.sent.red > 0.002 && zoomed.sent.magenta === 0, `zoom ${zoom} ${JSON.stringify(zoomed.sent)}`)
  ok('closing the panel with Escape keeps the zoom', Number(await page.locator('.paper-view').first().getAttribute('data-paper-zoom')) === zoom)
  await page.locator('.paper-view-hud-reset').first().dispatchEvent('click'); await sleep(900)
  await page.locator('button[aria-label="Blatt im Uhrzeigersinn drehen"]').first().dispatchEvent('click'); await sleep(900)
  const middle = await page.evaluate(() => { const pane = document.querySelector('.paper-view').getBoundingClientRect(); return { x: pane.left + pane.width / 2, y: pane.top + pane.height / 2 } })
  const turned = await sendArea(page, 'turned sheet', { x: middle.x - 190, y: middle.y - 130, width: 300, height: 220 }, { shot: 'light-turned' })
  ok('turned: ink is in the picture', turned.sent.red + turned.sent.blue > 0.001, JSON.stringify(turned.sent))
  await page.locator('.paper-view-hud-reset').first().dispatchEvent('click'); await sleep(900)

  // Provider error: the question stays, and trying again works.
  await scrollTo(page, SHEET, 0.53); await sleep(900)
  const area = await inkBox(page, ['red', 'blue'])
  const ask = async (question) => {
    await openOverlay(page); await drag(page, area); await page.waitForSelector(PREVIEW, { timeout: 20_000 })
    await page.locator('.ai-front-ask input').fill(question)
    await page.keyboard.press('Enter')
  }
  fake.mode = 'error'
  await ask('Was ist x?')
  await page.waitForSelector('.ai-actions-card .ai-actions-error', { timeout: 20_000 })
  await page.screenshot({ path: path.join(shots, 'light-error.png') })
  const shownError = await page.locator('.ai-actions-card .ai-actions-error').innerText()
  ok('the error is a plain sentence', shownError.trim() === 'Der Anbieter hat die Anfrage abgelehnt.', shownError)
  ok('a provider error keeps the question', (await page.locator('.ai-actions-card .ai-actions-input input').inputValue()) === 'Was ist x?')
  fake.mode = 'slow'
  let before = requests.length
  await page.locator('.ai-actions-card .ai-actions-primary').click()
  await until(() => requests.length > before, 'the second try arrived')
  await page.screenshot({ path: path.join(shots, 'light-running.png') })
  await page.locator('.ai-actions-card footer button', { hasText: 'Abbrechen' }).click()
  await until(() => requests.at(-1).closed, 'the cancelled request is closed')
  ok('a slow answer can be cancelled and keeps the question', (await page.locator('.ai-actions-card .ai-actions-input input').inputValue()) === 'Was ist x?')
  fake.mode = 'ok'
  before = requests.length
  await page.locator('.ai-actions-card .ai-actions-primary').click()
  await page.waitForSelector('.ai-actions-answer .katex', { timeout: 15_000 })
  ok('trying again sends the same question and picture, and formulas are rendered', requests.length === before + 1 && requests.at(-1).text.includes('Was ist x?') && requests.at(-1).images.length === 1)
  // Follow-up, then insert as a text box and undo.
  const footer = page.locator('.ai-actions-card input[aria-label="Ergebnis anpassen"], .ai-actions-card footer input').first()
  await footer.fill('Und warum?'); await page.keyboard.press('Enter')
  await until(() => requests.length > before + 1, 'the follow-up arrived')
  await until(async () => (await page.locator('.ai-actions-answer').count()) === 2, 'both answers are shown')
  ok('a follow-up carries the first question, the answer and the picture', requests.at(-1).text.includes('Was ist x?') && requests.at(-1).text.includes('2x = 4') && requests.at(-1).text.includes('Und warum?') && requests.at(-1).images.length === 1)
  await page.screenshot({ path: path.join(shots, 'light-answer.png') })
  await page.locator('.ai-actions-card footer button', { hasText: 'In Notiz einfügen' }).click()
  await page.waitForSelector('[data-note-text-id], .note-text-field', { timeout: 8_000 })
  await page.keyboard.press('Escape'); await sleep(900)
  await page.screenshot({ path: path.join(shots, 'light-inserted.png') })
  const fields = () => parseFamd(fs.readFileSync(note, 'utf8')).payload?.textFields ?? []
  await until(() => fields().length === 1, 'the text box is saved', 20_000)
  ok('insert puts the answer into a text box', fields()[0].text.includes('x = 2'), JSON.stringify(fields()[0]).slice(0, 200))
  await page.locator('.toast-action').first().click()
  await until(() => fields().length === 0, 'undo removes the text box', 20_000)
  ok('undo removes it again', true)

  // Nothing changed in the note.
  await sleep(1500)
  ok('the handwriting is unchanged', JSON.stringify(parseFamd(fs.readFileSync(note, 'utf8')).payload.ink.strokes) === inkBefore)
  ok('the typed text is unchanged', (await page.locator('.cm-content').innerText()) === textBefore)

  // A PDF page with ink on it.
  await openFile(page, 'Blatt')
  await waitPdfRendered(page)
  await sleep(2500)
  const pdfPage = '[data-pdf-page="1"]'
  await page.locator(pdfPage).first().evaluate((element) => { const pane = element.closest('.paper-view'); pane.scrollTop += element.getBoundingClientRect().bottom - pane.getBoundingClientRect().bottom + 20 })
  await sleep(1200)
  await page.locator('button[aria-label="Handschrift"], button[aria-label="Zum Stift wechseln"], button[aria-label="Stift"]').first().click().catch(() => {})
  await sleep(900)
  const from = await sheetBox(page, pdfPage, [0.1, 0.9, 0.3, 0.95])
  await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + from.width, from.y + from.height / 2, { steps: 10 }); await page.mouse.up()
  const companion = path.join(profile.vault, 'Blatt.famd')
  const strokes = () => { try { return parseFamd(fs.readFileSync(companion, 'utf8')).payload?.ink?.strokes ?? [] } catch { return [] } }
  await until(() => strokes().length === 1, 'the stroke on the PDF is saved', 20_000)
  const onPdf = await sendArea(page, 'PDF with ink', await sheetBox(page, pdfPage, [0.04, 0.87, 0.4, 0.97]), { shot: 'light-pdf', action: 'solve' })
  ok('PDF: the picture is sharper than the screen', onPdf.detail > 0.5 && onPdf.width > onPdf.box.width * 1.9, `detail ${onPdf.detail.toFixed(2)}, ${onPdf.width}px for ${onPdf.box.width}px`)
  await sleep(1200)
  ok('selecting an area in pen mode leaves no ink', strokes().length === 1, strokes().length)
})

// ---- 2. a model that reads text only ------------------------------------------
fake.vision = false
await run('text-only', {}, async (page) => {
  await openNote(page)
  const send = async (box, action) => {
    await openOverlay(page); await drag(page, box); await page.waitForSelector(PREVIEW, { timeout: 20_000 })
    await page.locator(`[data-ai-front="${action}"]`).click()
    await page.waitForSelector('.ai-no-picture', { timeout: 20_000 })
  }
  await scrollTo(page, LINE, 0.5); await sleep(700)
  const before = requests.length
  await send(await boxAround(page, LINE, 4), 'solve')
  await page.screenshot({ path: path.join(shots, 'light-no-pictures.png') })
  ok('a model without pictures: nothing was sent and the card says so', requests.length === before && (await page.locator('.ai-no-picture p').first().innerText()).includes('keine Bilder'), await page.locator('.ai-no-picture').innerText())
  await page.locator('.ai-no-picture-choices button', { hasText: 'Nur diesen Text senden' }).click()
  await until(() => requests.length > before, 'the text was sent')
  ok('only after the click the recognised text is sent, without a picture', requests.at(-1).images.length === 0 && requests.at(-1).text.includes('2x + 3 = 7'), requests.at(-1).text.slice(-200))
  await page.waitForSelector('.ai-actions-answer'); await page.keyboard.press('Escape')
  await scrollTo(page, '.unified-paper', 0.53); await sleep(900)
  await send(await inkBox(page, ['magenta']), 'explain')
  ok('an area without text offers no text, only another provider or model', (await page.locator('.ai-no-picture-choices button', { hasText: 'Text' }).count()) === 0 && requests.length === before + 1)
  await page.keyboard.press('Escape')
})
fake.vision = true

// ---- 3. French, dark, smallest window ----------------------------------------
await run('dark', { theme: 'dark', uiLanguage: 'fr' }, async (page) => {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 940, height: 640, deviceScaleFactor: 1, mobile: false })
  await page.locator('button', { hasText: 'Désactiver' }).first().click({ timeout: 5000 }).catch(() => {})
  await openNote(page)
  const fits = (selector) => page.locator(selector).first().evaluate((element) => {
    const rect = element.getBoundingClientRect()
    const cut = [...element.querySelectorAll('button')].filter((button) => button.scrollWidth > button.clientWidth + 1).map((button) => button.textContent)
    return { ok: rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight && !cut.length, cut, rect: [rect.left, rect.top, rect.right, rect.bottom].map(Math.round) }
  })
  await scrollTo(page, LINE, 0.5); await sleep(900)
  // The line is as wide as the sheet, which is wider than this window: only its visible part can be selected.
  const line = await boxAround(page, '.cm-line:has-text("Löse die")', 4)
  const dark = await sendArea(page, 'dark mode', { ...line, width: Math.min(line.width, 930 - line.x) }, { shot: 'dark-text', ends: false })
  ok('dark: the picture has the paper colour of the window', dark.paper.every((value, index) => Math.abs(value - dark.screenPaper[index]) < 12), `${dark.paper} vs ${dark.screenPaper}`)
  await page.waitForSelector('.ai-actions-answer', { timeout: 15_000 })
  await page.screenshot({ path: path.join(shots, 'dark-answer.png') })
  let box = await fits('.ai-actions-card')
  ok('dark, smallest window: the answer card fits', box.ok, JSON.stringify(box))
  await page.keyboard.press('Escape')
  await scrollTo(page, '.unified-paper', 0.53); await sleep(900)
  const drawn = await sendArea(page, 'dark mode ink', await inkBox(page, ['red', 'blue']), { shot: 'dark-ink' })
  ok('dark: ink is in the picture, nothing from outside', drawn.sent.red + drawn.sent.blue > 0.002 && drawn.sent.magenta === 0, JSON.stringify(drawn.sent))
  await page.keyboard.press('Control+Shift+A')
  await page.waitForSelector('.ai-front')
  box = await fits('.ai-actions-menu')
  await page.screenshot({ path: path.join(shots, 'dark-front.png') })
  ok('dark, smallest window: the panel fits and no label is cut off', box.ok, JSON.stringify(box))
  await page.locator('[data-ai-front="more"]').click(); await page.waitForSelector('[data-ai-action]')
  await page.screenshot({ path: path.join(shots, 'dark-more.png') })
  box = await fits('.ai-actions-menu')
  ok('dark, smallest window: the list fits', box.rect[0] >= 0 && box.rect[1] >= 0 && box.rect[2] <= 940 && box.rect[3] <= 640, JSON.stringify(box.rect))
})

server.close()
console.log(`AI area flow: ${count() - failed()}/${count()} passed; screenshots in ${shots}`)
process.exit(failed() === 0 ? 0 : 1)
