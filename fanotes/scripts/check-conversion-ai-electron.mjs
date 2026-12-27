// Real Electron: "Eine Zeile mit AI lesen" on the conversion card, against a fake LM Studio server (no real model, no key,
// synthetic notes and a temp profile only).
//   - converting a page sends nothing to the provider
//   - the user picks a line and presses Send: one request with one small picture, no text, name or path of the note
//   - the answer changes the text only when accepted; a corrected word stays; accepted text goes into the note as plain text
//   - the card never says "vollständig lokal" about text that holds an answer, and never "mit AI" about a fresh reading
//   - cancel, a new stroke and its undo, another note and a failure change neither the note nor the ink
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Pictures go to CONVERSION_AI_SHOTS.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'
import { benchPages } from './lib/recognition-bench-pages.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`conversion AI line: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('conversion AI line: skipped (no playwright-core)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const { ok, failed } = createReporter()

// ---- fake LM Studio: `answer` is sent back; `hold` keeps the request open; `fail` answers with an error
const fake = { answer: '', hold: false, fail: false }
const requests = []
const server = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', () => {
    if (request.url?.startsWith('/api/v0/models') || request.url?.startsWith('/v1/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model', type: 'vlm', state: 'loaded', max_context_length: 32768 }] }))
      return
    }
    if (request.url !== '/v1/chat/completions') { response.writeHead(404); response.end('{}'); return }
    const entry = { body, closed: false }
    requests.push(entry)
    response.on('close', () => { entry.closed = true })
    if (fake.fail) { response.writeHead(400, { 'Content-Type': 'application/json' }); response.end('{"error":{"message":"synthetic failure"}}'); return }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    if (fake.hold) { response.write(': waiting\n\n'); return }
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: fake.answer } }] })}\n\n`)
    response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\n`)
    response.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))

// ---- synthetic notes
const at = '2026-12-01T00:00:00.000Z'
const fixture = (name) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'fixtures', name), 'utf8'))
const sentences = benchPages('held', fixture('recognition-bench-ink.json'), fixture('ink-recognition-cases.json')).find((entry) => entry.id === 'held-german-0')
const strokes = sentences.strokes.map((stroke) => ({ color: '#111111', baseWidth: 3, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', ...stroke, points: stroke.points.map((point, index) => ({ t: index * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen', ...point })) }))
const profile = createProfile('conversion-ai-', {
  experimentalHandwritingToText: true,
  experimentalHandwritingToTextSeenVersion: JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version,
  recognitionLanguage: 'de',
  recognitionMode: 'text',
  aiProvider: 'lmstudio',
  lmStudioBaseUrl: `http://127.0.0.1:${server.address().port}`,
  lmStudioModel: 'fake-model',
})
const writeNote = (name) => {
  const file = path.join(profile.vault, `${name}.famd`)
  fs.writeFileSync(file, serializeFamd(`# ${name}\n\nGeheimer Satz der Notiz.\n\n`, {
    ...emptyFamdPayload(at),
    ink: { schemaVersion: 1, title: name, paperStyle: 'plain', sourceWidth: sentences.width, sourceHeight: sentences.height, createdAt: at, updatedAt: at, strokes },
    paperStyle: 'plain',
    textFields: [],
  }))
  return file
}
const files = { Seite: writeNote('Seite'), Zweite: writeNote('Zweite') }
const read = (name) => fs.readFileSync(files[name], 'utf8')
const inkOf = (name) => JSON.stringify(parseFamd(read(name)).payload.ink.strokes.map((stroke) => stroke.points.length))
const originalInk = inkOf('Seite')
/** Everything of a note that must not change by itself: its text, its strokes and the size of its page. */
const stateOf = (name) => { const { markdown, payload } = parseFamd(read(name)); return JSON.stringify({ markdown, points: payload.ink.strokes.map((stroke) => stroke.points.length), width: payload.ink.sourceWidth, height: payload.ink.sourceHeight }) }

/** Names what differs between two states, in one short line; empty when they are the same. */
const difference = (was, now) => {
  const [a, b] = [JSON.parse(was), JSON.parse(now)]
  return Object.keys(a).filter((key) => JSON.stringify(a[key]) !== JSON.stringify(b[key])).map((key) => {
    if (key !== 'points') return `${key}: ${JSON.stringify(a[key])} -> ${JSON.stringify(b[key])}`
    const at = Array.from({ length: Math.max(a.points.length, b.points.length) }, (_, index) => index).find((index) => a.points[index] !== b.points[index])
    return `strokes: ${a.points.length} -> ${b.points.length}, first other one: ${at} (${a.points[at]} -> ${b.points[at]} points)`
  }).join('; ')
}

const app = launch(profile)
let browser = null
let page = null
try {
  const connected = await connect(app)
  browser = connected.browser
  page = connected.page
  await dismissNotices(page)
  const shot = async (name) => { if (process.env.CONVERSION_AI_SHOTS) await page.screenshot({ path: path.join(process.env.CONVERSION_AI_SHOTS, `${name}.png`) }) }
  const card = page.locator('.lw-conversion-panel')
  const field = card.locator('textarea')
  const ask = card.locator('[data-testid="conversion-ai"]')
  const suggestion = card.locator('[data-testid="conversion-ai-suggestion"]')
  const text = () => page.evaluate(() => document.querySelector('.lw-conversion-panel textarea')?.value ?? '')
  const openNote = async (name) => {
    await page.locator('.file-tree__row', { hasText: name }).first().click()
    await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 120_000 })
    await sleep(2000)
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
      await page.keyboard.press('Control+d')
      await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
      await sleep(700)
    }
  }
  const convert = async () => {
    await page.locator('button[aria-label="Mehr Werkzeuge"]').first().click()
    const item = page.locator('[role="menuitem"]:has-text("Seite konvertieren"), button:has-text("Seite konvertieren")').first()
    await item.waitFor({ state: 'visible', timeout: 20_000 })
    await sleep(600)
    await item.click()
    await page.waitForFunction(() => document.querySelector('.lw-conversion-panel textarea')?.value && !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 180_000 })
    return text()
  }
  const pick = async (line) => {
    await ask.locator('[data-testid="conversion-ai-open"]').click()
    await ask.locator('li button').nth(line).click()
    await ask.locator('.ai-picture img').waitFor({ timeout: 10_000 })
  }
  let pressed = 0
  const send = async () => {
    const before = requests.length
    pressed += 1
    await ask.locator('[data-testid="conversion-ai-send"]').click()
    await until(() => requests.length > before, 'the request arrives', 20_000)
  }

  // What the card says about itself beside every text it showed, frame by frame.
  await page.evaluate(() => {
    window.__card = []
    const look = () => {
      const host = document.querySelector('.lw-conversion-panel')
      if (host) {
        const now = { ai: /mit AI/u.test(host.querySelector('.lw-conversion-head small')?.textContent ?? ''), text: host.querySelector('textarea')?.value ?? '' }
        const last = window.__card.at(-1)
        if (!last || last.ai !== now.ai || last.text !== now.text) window.__card.push(now)
      }
      requestAnimationFrame(look)
    }
    look()
  })
  const cardStates = async () => { await sleep(200); return page.evaluate(() => window.__card.splice(0)) }
  const closeCard = () => card.locator('button[aria-label="Konvertierung schließen"]').click()
  /** Reads the ink in a rectangle dragged over the visible part of the page. */
  const convertArea = async () => {
    await page.evaluate(() => {
      const view = document.querySelector('.paper-view')
      view.scrollTop += document.querySelector('.unified-paper canvas').getBoundingClientRect().top - view.getBoundingClientRect().top
    })
    await sleep(500)
    await page.locator('button[aria-label="Mehr Werkzeuge"]').first().click()
    const item = page.locator('[role="menuitem"]:has-text("Bereich konvertieren"), button:has-text("Bereich konvertieren")').first()
    await item.waitFor({ state: 'visible', timeout: 20_000 })
    await sleep(600)
    await item.click()
    await sleep(500)
    const [sheet, view] = [await page.locator('.unified-paper canvas.lw-tablet-canvas-live').boundingBox(), await page.locator('.paper-view').boundingBox()]
    const from = { x: Math.max(sheet.x, view.x) + 8, y: Math.max(sheet.y, view.y) + 60 }
    const to = { x: Math.min(sheet.x + sheet.width, view.x + view.width) - 40, y: Math.min(sheet.y + sheet.height, view.y + view.height) - 60 }
    await page.mouse.move(from.x, from.y); await page.mouse.down()
    await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2, { steps: 5 }); await page.mouse.move(to.x, to.y, { steps: 5 })
    await page.mouse.up()
    await page.waitForFunction(() => /im ausgewählten Bereich/u.test(document.querySelector('.lw-conversion-head small')?.textContent ?? '') && document.querySelector('.lw-conversion-panel textarea')?.value && !document.querySelector('[data-testid="conversion-progress"]'), null, { timeout: 180_000 })
    return text()
  }

  const drawStroke = async () => {
    const sheet = await page.locator('.unified-paper canvas.lw-tablet-canvas-live').boundingBox()
    // In the middle of the paper: a stroke near its edge makes the sheet wider, and that stays after an undo.
    const [x, y] = [sheet.x + sheet.width / 2 - 48, 700]
    await page.mouse.move(x, y); await page.mouse.down()
    for (let step = 1; step <= 12; step += 1) await page.mouse.move(x + step * 8, y + Math.sin(step) * 6)
    await page.mouse.up()
  }

  // ---- offline first
  await openNote('Seite')
  const first = await convert()
  const lines = first.split('\n')
  ok('the page is read without the AI', lines.length >= 3 && requests.length === 0, JSON.stringify({ lines: lines.length, requests: requests.length }))
  ok('the card says that it is local', /vollständig lokal/u.test(await card.innerText()))
  await pick(1)
  await sleep(500)
  ok('picking a line shows its picture and the provider, and sends nothing', requests.length === 0 && /Nur dieses Bild geht an LM Studio/u.test(await ask.innerText()))
  await shot('line')

  // ---- one line, one picture
  fake.answer = '**Ganz** [neue](https://evil.example) Zeile<img src=x onerror=alert(1)>'
  await send()
  await suggestion.waitFor({ timeout: 20_000 })
  const payload = JSON.parse(requests[0].body)
  const parts = payload.messages.flatMap((message) => (Array.isArray(message.content) ? message.content : [{ type: 'text', text: message.content }]))
  const words = parts.filter((part) => part.type === 'text').map((part) => part.text).join('\n')
  const pictures = parts.filter((part) => part.type === 'image_url').map((part) => part.image_url.url)
  ok('one request with the picture that was shown', requests.length === 1 && pictures.length === 1 && pictures[0] === await ask.locator('.ai-picture img').getAttribute('src'))
  ok('no text, name or path of the note goes along', !/Geheim|Seite|\.famd|Notizen/u.test(words) && lines.every((line) => !words.includes(line)), words.slice(0, 200))
  ok('the answer is plain text and changes nothing yet', await suggestion.innerText() === 'Ganz neue Zeile' && await text() === first, await suggestion.innerText())
  ok('the card no longer says that everything is local', !/vollständig lokal/u.test(await card.innerText()))
  await shot('suggestion')

  // ---- what the user typed stays
  await field.fill([`${lines[0]} GETIPPT`, ...lines.slice(1)].join('\n'))
  await ask.locator('[data-testid="conversion-ai-accept"]').click()
  const accepted = [`${lines[0]} GETIPPT`, 'Ganz neue Zeile', ...lines.slice(2)].join('\n')
  ok('accepting changes that line only and keeps what was typed', await text() === accepted, JSON.stringify(await text()))
  await ask.locator('button', { hasText: 'Zurücknehmen' }).click()
  const typed = [`${lines[0]} GETIPPT`, ...lines.slice(1)].join('\n')
  ok('and it can be taken back', await text() === typed)

  // ---- failure and cancel
  fake.fail = true
  await pick(1); await send()
  await ask.locator('[role="alert"]').waitFor({ timeout: 20_000 })
  ok('a failure is said and changes nothing', await text() === typed)
  Object.assign(fake, { fail: false, hold: true })
  await send()
  const cancelled = requests.at(-1)
  await ask.locator('button', { hasText: 'Abbrechen' }).click()
  await until(() => cancelled.closed, 'the cancelled request is closed', 10_000)
  ok('cancel ends the request and changes nothing', await text() === typed && await suggestion.count() === 0)

  // ---- into the note: accepted text, as text
  fake.hold = false
  await send(); await suggestion.waitFor({ timeout: 20_000 })
  await ask.locator('[data-testid="conversion-ai-accept"]').click()
  await card.locator('.lw-primary-action').click()
  await until(() => read('Seite').includes('Ganz neue Zeile'), 'the text is in the note', 20_000)
  ok('the card still does not say that everything is local once the text is inserted', await card.count() === 0 || !/vollständig lokal/u.test(await card.innerText()))
  const note = read('Seite')
  ok('the note got the accepted text as plain text', note.includes(`${lines[0]} GETIPPT`) && !/evil\.example|onerror|<img/u.test(note))
  ok('its own text and all of its ink are still there', note.includes('Geheimer Satz der Notiz.') && inkOf('Seite') === originalInk)

  // ---- a stroke, its undo and another note while the answer is under way
  await openNote('Zweite')
  const opened = { note: stateOf('Zweite'), ink: inkOf('Zweite') }
  await cardStates()
  const fresh = await convert()
  ok('a reading in another note is local again', (await cardStates()).every((state) => !state.ai))
  fake.hold = true
  await pick(0); await send()
  const drawn = requests.at(-1)
  await drawStroke()
  ok('a new stroke ends the request, which belongs to the ink before it', await until(() => drawn.closed, 'closed', 10_000).then(() => true, () => false) && await suggestion.count() === 0)
  await until(() => inkOf('Zweite') !== opened.ink, 'the stroke is saved', 20_000)
  await page.keyboard.press('Control+z')
  ok('undo takes back that stroke and no other', await until(() => inkOf('Zweite') === opened.ink, 'undone', 20_000).then(() => true, () => false))

  // The first time the app saves the ink of a note, it adds a line with the number of that ink to the text, with or without
  // a conversion. That line is the only difference allowed here; from now on nothing may differ at all.
  const saved = stateOf('Zweite')
  const { markdown, ...rest } = JSON.parse(saved)
  const unmarked = JSON.stringify({ markdown: markdown.replace(/\n<!-- fanotes-ink:[0-9a-f-]{36} -->$/u, ''), ...rest })
  ok('and nothing else in the note changed', unmarked === opened.note, difference(opened.note, unmarked))
  await cardStates()
  await convert()
  ok('a reading after a new stroke is local again', (await cardStates()).every((state) => !state.ai))

  // ---- closing the card, a new reading of the page, and a selection
  // This note has the same ink as the first one. Inserting the first one put its words on the personal list, so the card
  // holds them back here: the suggestion is the old reading, and only the second button takes the answer.
  const inserted = new Set(note.toLowerCase().match(/\p{L}+/gu))
  const acceptInFull = async () => {
    await suggestion.waitFor({ timeout: 20_000 })
    const reading = await ask.locator('.conversion-ai-reading [data-i18n-ignore]').innerText()
    const shown = {
      suggestion: await suggestion.innerText(),
      kept: await ask.locator('.conversion-ai-suggestion p', { hasText: 'Schon gelernt, bleibt:' }).locator('[data-i18n-ignore]').allInnerTexts(),
      full: await ask.locator('[data-testid="conversion-ai-full"]').allInnerTexts(),
      accept: await ask.locator('[data-testid="conversion-ai-accept"]').count(),
    }
    const kept = shown.kept.join(' ').toLowerCase().match(/\p{L}+/gu) ?? []
    ok('the words inserted before are held back and named, and only the full answer is offered', kept.length > 0 && kept.every((word) => inserted.has(word))
      && shown.suggestion === reading && shown.full.join() === 'Ganz neue Zeile' && shown.accept === 0, JSON.stringify({ reading, ...shown }))
    const old = await text()
    await ask.locator('[data-testid="conversion-ai-accept-full"]').click()
    await until(async () => await text() !== old, 'the text on the card changes', 10_000)
    const now = await text()
    ok('the second button takes the full answer for that line only', old.startsWith(`${reading}\n`) && now === old.replace(reading, 'Ganz neue Zeile'), JSON.stringify(now.slice(0, 60)))
  }
  const holds = (state) => state.text.includes('Ganz neue Zeile')
  const label = (states) => JSON.stringify(states.map((state) => `${state.ai ? 'AI' : 'local'}: ${state.text.slice(0, 24)}`))
  fake.hold = false
  await pick(0); await send()
  await acceptInFull()
  await cardStates()
  await closeCard()
  const again = await (async () => { await convert(); await until(async () => !holds({ text: await text() }), 'the page is read again', 60_000); return cardStates() })()
  ok('closed and read again: "AI" beside the old text, "local" beside the new one', again.every((state) => state.ai === holds(state)) && again.at(-1)?.text === fresh, label(again))
  await pick(0); await send()
  await acceptInFull()
  await cardStates()
  const area = await convertArea()
  const selected = await cardStates()
  ok('a new selection is local from the first moment', area.length > 0 && selected.every((state) => state.ai === holds(state)), label(selected))

  fake.hold = true
  await pick(0); await send()
  const left = requests.at(-1)
  await page.locator('.file-tree__row', { hasText: 'Seite' }).first().click()
  ok('leaving the note ends the request', await until(() => left.closed, 'closed', 10_000).then(() => true, () => false))
  await sleep(1500)
  ok('and no suggestion shows up in the other note', await suggestion.count() === 0)
  const leftNote = stateOf('Zweite')
  ok('the left note is as it was', leftNote === saved, difference(saved, leftNote))

  ok('one request for every press of Send, none besides', requests.length === pressed, `${requests.length} of ${pressed}`)
} catch (error) {
  ok(`flow completed (${String(error?.message ?? error).slice(0, 300)})`, false)
  if (process.env.CONVERSION_AI_SHOTS) await page?.screenshot({ path: path.join(process.env.CONVERSION_AI_SHOTS, 'failed.png') }).catch(() => {})
  console.log(app.output().slice(-600))
} finally {
  await stop(app, browser)
  profile.dispose()
  server.close()
}
process.exit(failed() ? 1 : 0)
