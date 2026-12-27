// Real Electron check for "Konstruieren" (AI constructions as ink), against a fake LM Studio server that returns a fixed
// plan (no real model, synthetic note and temp profile only):
//   - the action is offered on a page with ink; the task is typed in the card; the plan streams in with a status
//   - an invalid first plan is shown to the model once and the corrected plan is used
//   - the card lists the steps; "Platzieren" shows a ghost; Esc brings the card back and adds nothing
//   - a click places everything as ink: result strokes in the pen colour, helper lines as construction strokes on
//     the new "KI-Konstruktion" layer, AB exactly 6 cm through the drafting-tool scale
//   - one undo (the toast, or Ctrl+Z) removes every stroke and the layer again
//   - a one-finger touch scroll keeps the ghost and places nothing; a finger tap places
// Needs `vite build`, xvfb-run and playwright-core (PLAYWRIGHT_CORE). Screenshots go to FANOTES_AI_SHOTS.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`AI construct flow: skipped (${skipReason})`); process.exit(77) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('AI construct flow: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(77) }
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')

const shots = process.env.FANOTES_AI_SHOTS || fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ai-construct-shots-'))
fs.mkdirSync(shots, { recursive: true })
const { ok, failed, count } = createReporter()

// ---- the fixed plan: AB = 6 cm, perpendicular bisector with compass marks, Thales circle ---------------------
const PLAN = {
  version: 1,
  title: 'Thaleskreis über AB',
  elements: [
    { id: 'A', type: 'point' },
    { id: 'B', type: 'point', from: 'A', distance: 6, angle: 0 },
    { id: 's', type: 'segment', from: 'A', to: 'B', label: 'c = 6 cm', step: '1. Zeichne AB = 6 cm' },
    { id: 'k1', type: 'arc', center: 'A', radius: 4, start: -60, end: 60, step: '2. Kreisbögen um A und B' },
    { id: 'k2', type: 'arc', center: 'B', radius: 4, start: 120, end: 240 },
    { id: 'P', type: 'intersect', of: ['k1', 'k2'], pick: 'above', role: 'construction', label: false },
    { id: 'Q', type: 'intersect', of: ['k1', 'k2'], pick: 'below', role: 'construction', label: false },
    { id: 'm', type: 'line', through: ['P', 'Q'], step: '3. Mittelsenkrechte durch die Schnittpunkte' },
    { id: 'M', type: 'intersect', of: ['m', 's'], step: '4. Mittelpunkt M' },
    { type: 'circle', center: 'M', through: 'A', role: 'result', step: '5. Thaleskreis um M durch A' },
  ],
}
const BROKEN = { ...PLAN, elements: PLAN.elements.map((element) => (element.id === 'm' ? { ...element, through: ['P', 'Z'] } : element)) }

const prompts = []
const server = http.createServer((request, response) => {
  let body = ''
  request.on('data', (chunk) => { body += chunk })
  request.on('end', async () => {
    if (request.url?.startsWith('/api/v0/models') || request.url?.startsWith('/v1/models')) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model', type: 'llm', state: 'loaded', max_context_length: 32768 }] }))
      return
    }
    if (request.url === '/v1/chat/completions') {
      const payload = JSON.parse(body)
      const user = String(payload.messages.at(-1)?.content ?? '')
      prompts.push({ system: String(payload.messages[0]?.content ?? ''), user })
      // The first plan of each run refers to an unknown point; the retry gets the valid one.
      const plan = user.includes('IT WAS REJECTED') ? PLAN : BROKEN
      const reply = `<result>${JSON.stringify(plan)}</result>`
      response.writeHead(200, { 'Content-Type': 'text/event-stream' })
      for (let at = 0; at < reply.length; at += 60) {
        response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: reply.slice(at, at + 60) } }] })}\n\n`)
        await sleep(10)
      }
      response.write(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 50, completion_tokens: 200 } })}\n\n`)
      response.end('data: [DONE]\n\n')
      return
    }
    response.writeHead(404); response.end('{}')
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const baseUrl = `http://127.0.0.1:${server.address().port}`

const at = '2026-12-01T00:00:00.000Z'
const point = (x, y, k) => ({ x, y, t: k * 8, pressure: 0.5 })
const seeded = [{ color: '#d62828', baseWidth: 4, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => point(0.1 + 0.3 * k / 19, 0.92, k)) }]
const profile = createProfile('ai-construct-flow-', { aiProvider: 'lmstudio', lmStudioBaseUrl: baseUrl, lmStudioModel: 'fake-model', theme: 'light' })
const notePath = path.join(profile.vault, 'Geometrie.famd')
fs.writeFileSync(notePath, serializeFamd('# Geometrie\n\n', {
  ...emptyFamdPayload(at),
  ink: { schemaVersion: 1, title: 'Geometrie', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, strokes: seeded },
  paperStyle: 'plain',
  textFields: [],
}))
const savedInk = () => parseFamd(fs.readFileSync(notePath, 'utf8')).payload?.ink ?? {}
const wait = async (predicate, timeout = 20_000) => {
  const end = Date.now() + timeout
  while (Date.now() < end) { const value = predicate(); if (value) return value; await sleep(300) }
  return predicate()
}

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  await page.locator('.file-tree__row', { hasText: 'Geometrie' }).first().click()
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  const shot = (name) => page.screenshot({ path: path.join(shots, `${name}.png`) })

  const openConstruct = async () => {
    await page.locator('button[aria-label="AI-Aktionen öffnen"]').first().click()
    await page.waitForSelector('.ai-actions-menu input', { timeout: 10_000 })
    await page.locator('[data-ai-front="more"]').click()
    await page.waitForSelector('.ai-actions-menu [data-ai-action]', { timeout: 10_000 })
    await page.keyboard.type('Konstruieren')
    await until(async () => (await page.locator('.ai-actions-menu [role="menuitem"]', { hasText: 'Konstruieren' }).count()) > 0, 'Konstruieren is offered on a page with ink')
    await page.keyboard.press('Enter')
    await page.waitForSelector('.ai-actions-card input[aria-label="Konstruktionsaufgabe"]', { timeout: 10_000 })
  }
  await openConstruct()
  ok('Konstruieren is offered in the AI menu of a page with ink and asks for the task', true)
  await page.locator('.ai-actions-card input[aria-label="Konstruktionsaufgabe"]').fill('Thaleskreis über AB = 6 cm')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.ai-actions-steps', { timeout: 30_000 })
  await shot('1-card')
  ok('the model got the task with the plan format', prompts[0]?.user.includes('TASK: Thaleskreis über AB = 6 cm') && prompts[0]?.system.includes('PLAN FORMAT'), JSON.stringify(prompts[0]?.user ?? '').slice(0, 300))
  ok('an invalid plan is shown to the model once and the corrected plan is used', prompts.length === 2 && prompts[1].user.includes('IT WAS REJECTED') && prompts[1].user.includes('"Z"'), prompts.map((entry) => entry.user.slice(-200)).join(' | '))
  const steps = await page.locator('.ai-actions-steps li').allInnerTexts()
  ok('the card lists the steps of the construction', steps.length === 5 && steps[0].startsWith('Zeichne AB'), JSON.stringify(steps))
  // Step by step: the preview shows the construction up to the picked step.
  const lines = () => page.locator('.ai-construct-preview polyline').count()
  const all = await lines()
  await page.locator('.ai-actions-steps button').first().click()
  const first = await lines()
  await page.locator('.ai-construct-stepper button[aria-label="Nächster Schritt"]').click()
  const second = await lines()
  await shot('1b-step')
  await page.locator('.ai-actions-steps button').nth(1).click()
  ok('stepping reveals the construction in order', first > 0 && first < second && second < all && await lines() === all, JSON.stringify({ first, second, all }))

  // Esc while the ghost is shown: nothing is added and the card comes back.
  const before = (savedInk().strokes ?? []).length
  await page.locator('.ai-actions-card button', { hasText: 'Platzieren' }).click()
  await page.waitForSelector('[data-ai-construction-ghost]', { timeout: 10_000 })
  ok('the card steps aside while the ghost is shown', (await page.locator('.ai-actions-card').count()) === 0)
  // The ink's 0–1 coordinates refer to the note paper.
  const sheet = await page.evaluate(() => { const r = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const target = { x: sheet.x + sheet.w * 0.45, y: Math.max(sheet.y + 300, 420) }
  await page.mouse.move(target.x - 40, target.y - 20)
  await page.mouse.move(target.x, target.y, { steps: 4 })
  await shot('2-ghost')
  if (process.env.AI_CONSTRUCT_DEBUG) console.log(JSON.stringify(await page.evaluate(() => {
    const box = (selector) => { const node = document.querySelector(selector); if (!node) return null; const r = node.getBoundingClientRect(); return { sel: selector, x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), ow: node.offsetWidth, oh: node.offsetHeight, cw: node.clientWidth } }
    return [box('[data-ai-construction-ghost]'), box('.paper-view .lw-tablet-canvas-committed'), box('.paper-view .unified-paper'), box('.paper-view .lw-tablet-canvas-live'), box('[data-ai-construction-ghost] g')]
  })))
  await page.keyboard.press('Escape')
  await until(async () => (await page.locator('[data-ai-construction-ghost]').count()) === 0 && (await page.locator('.ai-actions-card .ai-actions-steps').count()) === 1, 'Esc cancels the placement and the card comes back')
  ok('Esc cancels the placement and brings the card back', true)

  // Place it.
  await page.locator('.ai-actions-card button', { hasText: 'Platzieren' }).click()
  await page.waitForSelector('[data-ai-construction-ghost]', { timeout: 10_000 })
  await page.mouse.move(target.x, target.y, { steps: 3 })
  const ghostWidth = await page.evaluate(() => document.querySelector('[data-ai-construction-ghost] g').getBoundingClientRect().width)
  await page.mouse.click(target.x, target.y)
  await until(async () => (await page.locator('[data-ai-construction-ghost]').count()) === 0, 'the ghost goes away after the click')
  await sleep(400)
  await shot('3-placed')
  const ink = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).length > before ? doc : null }) ?? savedInk()
  const added = (ink.strokes ?? []).slice(before)
  const construction = added.filter((stroke) => stroke.construction === true)
  const result = added.filter((stroke) => stroke.construction !== true)
  const layer = (ink.constructionLayers ?? []).find((entry) => entry.name === 'KI-Konstruktion')
  ok('a click places every stroke at once', added.length >= 20, `${added.length} strokes`)
  ok('helper lines are construction strokes on the "KI-Konstruktion" layer', Boolean(layer) && construction.length >= 3 && construction.every((stroke) => stroke.layerId === layer.id), JSON.stringify({ layers: ink.constructionLayers, construction: construction.length }))
  ok('the figure and its labels are plain strokes without layer fields', result.length >= 5 && result.every((stroke) => stroke.layerId === undefined && typeof stroke.color === 'string'), String(result.length))
  ok('no unknown stroke fields', added.every((stroke) => Object.keys(stroke).every((key) => ['points', 'baseWidth', 'pressureEnabled', 'color', 'purpose', 'brush', 'colorEffect', 'opacity', 'construction', 'layerId', 'textureSeed', 'keepColor'].includes(key))), JSON.stringify(Object.keys(added[0] ?? {})))
  // AB is the longest horizontal result stroke: 6 cm on the drafting-tool scale (900 source px = 210 mm).
  const span = (stroke) => Math.abs(stroke.points.at(-1).x - stroke.points[0].x)
  const ab = result.filter((stroke) => stroke.points.every((p) => Math.abs(p.y - stroke.points[0].y) < 1e-9)).sort((a, b) => span(b) - span(a))[0]
  const mm = ab ? span(ab) * (ink.sourceWidth ?? 900) * 210 / 900 : 0
  ok('AB is exactly 6 cm on the page', Math.abs(mm - 60) < 0.05, `${mm.toFixed(3)} mm`)
  // The figure lands where the ghost was (M, the middle of AB, is the centre of this symmetric figure) and as large.
  const midX = ab ? (ab.points[0].x + ab.points.at(-1).x) / 2 : 0
  const wantX = (target.x - sheet.x) / sheet.w
  ok('the figure lands under the pointer', Math.abs(midX - wantX) < 0.01, `${midX.toFixed(4)} vs ${wantX.toFixed(4)}`)
  const xs = added.flatMap((stroke) => stroke.points.map((p) => p.x))
  const placedWidth = (Math.max(...xs) - Math.min(...xs)) * sheet.w
  ok('the ghost had the size of the placed ink', Math.abs(ghostWidth - placedWidth) / placedWidth < 0.04, `${ghostWidth.toFixed(1)} px vs ${placedWidth.toFixed(1)} px`)
  ok('the card closed and the toast offers undo', (await page.locator('.ai-actions-card').count()) === 0 && (await page.locator('.toast-action').count()) > 0)

  // One undo removes everything, the new layer too.
  await page.locator('.toast-action').first().click()
  const undone = await wait(() => { const doc = savedInk(); return (doc.strokes ?? []).length === before ? doc : null }) ?? savedInk()
  ok('one undo removes every placed stroke', (undone.strokes ?? []).length === before, `${(undone.strokes ?? []).length} strokes`)
  ok('the undo takes the new layer away too', !(undone.constructionLayers ?? []).some((entry) => entry.name === 'KI-Konstruktion'), JSON.stringify(undone.constructionLayers ?? null))
  ok('the original stroke is untouched', (undone.strokes ?? []).some((stroke) => stroke.color === '#d62828'))
  await shot('4-undone')

  // A finger only places on a tap (#1935): a one-finger scroll moves the page and keeps the ghost.
  const cdp = await page.context().newCDPSession(page)
  const touch = async (points, pause = 30) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: points[0].x, y: points[0].y, id: 1 }] })
    for (const point of points.slice(1)) { await sleep(pause); await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: point.x, y: point.y, id: 1 }] }) }
    await sleep(pause)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await sleep(500)
  }
  const strokesNow = () => (savedInk().strokes ?? []).length
  // The card closed with the placement: ask again (the fake model answers the same way).
  await openConstruct()
  await page.locator('.ai-actions-card input[aria-label="Konstruktionsaufgabe"]').fill('Thaleskreis über AB = 6 cm')
  await page.keyboard.press('Enter')
  await page.waitForSelector('.ai-actions-steps', { timeout: 30_000 })
  {
    await page.locator('.ai-actions-card button', { hasText: 'Platzieren' }).click()
    await page.waitForSelector('[data-ai-construction-ghost]', { timeout: 10_000 })
    const sheetNow = await page.evaluate(() => { const r = document.querySelector('.paper-view .unified-paper').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    const from = { x: sheetNow.x + sheetNow.w * 0.5, y: 560 }
    const strokesBeforeTouch = strokesNow()
    await touch(Array.from({ length: 9 }, (_, k) => ({ x: from.x, y: from.y - k * 20 })))
    await sleep(600)
    ok('a one-finger scroll keeps the ghost', (await page.locator('[data-ai-construction-ghost]').count()) === 1)
    ok('a one-finger scroll places nothing', strokesNow() === strokesBeforeTouch, `${strokesNow()} vs ${strokesBeforeTouch}`)
    await touch([{ x: from.x, y: from.y }, { x: from.x + 2, y: from.y + 1 }])
    await until(async () => (await page.locator('[data-ai-construction-ghost]').count()) === 0, 'a tap places the construction')
    const tapped = await wait(() => (strokesNow() > strokesBeforeTouch ? true : null))
    ok('a finger tap places the construction', Boolean(tapped), `${strokesNow()} vs ${strokesBeforeTouch}`)
    await shot('5-tapped')
  }
} catch (error) {
  ok(`flow completed (${String(error?.message ?? error).slice(0, 240)})`, false)
  console.log(app.output().slice(-1200))
} finally {
  await stop(app, browser)
  server.close()
  profile.dispose()
}
console.log(`AI construct flow: ${count() - failed()}/${count()} passed; screenshots in ${shots}`)
process.exit(failed() === 0 ? 0 : 1)
