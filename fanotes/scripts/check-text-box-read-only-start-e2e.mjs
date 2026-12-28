// A PDF note shared with another FaNotes user for reading only: its text boxes cannot be changed, not by the AI either, and
// not when the app starts without a connection. A right the app never knew leaves the boxes open until it is known, then says so.
// The real desktop app (Electron under Xvfb, two temp profiles, synthetic vaults) against fanotes-site run locally with temp data.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && node scripts/check-text-box-read-only-start-e2e.mjs
// FANOTES_SHOT_DIR=<dir> writes screenshots.
import fs from 'node:fs'
import http from 'node:http'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, makePdf, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { registerAccount, shareToRead } from './lib/user-share-steps.mjs'

const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const { ok, failed } = createReporter()
const shots = process.env.FANOTES_SHOT_DIR || ''
if (shots) fs.mkdirSync(shots, { recursive: true })
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'box-start-e2e-'))
// A local model that always answers the same.
const model = http.createServer((request, response) => {
  request.resume()
  request.on('end', () => {
    if (/\/models/u.test(request.url)) {
      response.writeHead(200, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify({ data: [{ id: 'fake-model', object: 'model', type: 'vlm', state: 'loaded', max_context_length: 32768 }] }))
      return
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream' })
    response.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '<result>Antwort der AI</result>' }, finish_reason: 'stop' }] })}\n\n`)
    response.end('data: [DONE]\n\n')
  })
})
await new Promise((resolve) => model.listen(0, '127.0.0.1', resolve))
const site = await startSite(base)
const owner = createProfile('bt-owner-', { experimentalFanoteFormat: false })
const friend = createProfile('bt-friend-', { experimentalFanoteFormat: false, aiProvider: 'lmstudio', lmStudioBaseUrl: `http://127.0.0.1:${model.address().port}`, lmStudioModel: 'fake-model' })
fs.writeFileSync(path.join(owner.vault, 'Skript.famd'), serializeFamd('', { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), textFields: [{ id: 'tf-pdf', page: 1, x: 0.2, y: 0.2, width: 0.5, fontSize: 16, text: 'Kasten im Skript', updatedAt: 1000 }] }))
fs.writeFileSync(path.join(owner.vault, 'Skript.pdf'), makePdf(['[0 0 595 842]']))
const apps = []
const pages = []
const shoot = async (page, name) => { if (shots) await page.screenshot({ path: path.join(shots, name) }).catch(() => undefined) }
/** The texts of all boxes on the friend's device, copies included. */
const texts = () => {
  const out = []
  const walk = (directory) => { for (const entry of fs.readdirSync(directory, { withFileTypes: true })) { const full = path.join(directory, entry.name); if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.famd')) out.push(...(parseFamd(fs.readFileSync(full, 'utf8')).payload?.textFields ?? []).map((item) => item.text)) } }
  walk(friend.vault)
  return out
}
const start = async (profile, front) => {
  const app = launch(profile, front.args)
  apps.push(app)
  const { page } = await connect(app)
  pages.push(page)
  await dismissNotices(page)
  return { app, page }
}
const locked = (page) => page.locator('.note-text-layer.is-read-only').count()
const said = async (page) => (await page.locator('.toast, [role="status"], [role="alert"]').allInnerTexts()).join(' ')
const openNote = async (page) => {
  const row = page.locator('.file-tree__entry-button[data-path$="/Skript.pdf"]').first()
  for (const name of ['Mit mir geteilt', 'anna.f', 'Skript']) {
    if (await row.isVisible()) break
    await page.locator('.file-tree__row[data-kind="folder"]', { hasText: name }).last().click()
    await sleep(500)
  }
  await row.click()
  await page.locator('.note-text-field').first().locator('.note-text-field-render').waitFor({ timeout: 60_000 })
}
/** Clicks into the box and types. */
const typeInBox = async (page, text) => {
  await page.locator('.note-text-field .note-text-field-render p').first().click()
  await sleep(600)
  await page.keyboard.press('Control+End')
  await page.keyboard.type(text)
}

try {
  const frontO = await startSyncFront(site, base)
  const frontF = await startSyncFront(site, base)
  const { page: pageO } = await start(owner, frontO)
  await registerAccount(pageO, 'anna.f')
  const first = await start(friend, frontF)
  await registerAccount(first.page, 'ben.k')
  await shareToRead(pageO, 'Skript', 'ben.k')
  if (await first.page.locator('.shared-with-me__head[aria-expanded="false"]').count()) await first.page.locator('.shared-with-me__head').click()
  await until(async () => (await first.page.locator('.shared-with-me__request').count()) > 0, 'request', 90_000)
  await first.page.locator('.shared-with-me__request .primary-button').first().click()
  await until(() => texts().length > 0, 'the note is here', 60_000)
  await sleep(1500)
  await openNote(first.page)
  await sleep(1500)
  ok('the boxes of a shared PDF note are read-only', Boolean(await locked(first.page)))
  await typeInBox(first.page, 'XYZ')
  await sleep(1500)
  ok('typing in one changes nothing', !texts().some((text) => text.includes('XYZ')), JSON.stringify(texts()))
  await first.page.keyboard.press('Escape')
  await shoot(first.page, 'pdf-reader.png')

  // An answer of the AI cannot become a box either, and the app does not claim it did.
  await first.page.evaluate(() => { document.activeElement?.blur?.() })
  await first.page.keyboard.press('Control+Shift+A')
  await first.page.locator('[data-ai-front="area"]').click({ timeout: 15_000 })
  await first.page.waitForSelector('.ai-area-overlay', { timeout: 5_000 })
  const sheet = await first.page.locator('[data-pdf-page="1"]').first().boundingBox()
  const from = { x: sheet.x + sheet.width * 0.2, y: Math.max(sheet.y, 120) + 250 }
  await first.page.mouse.move(from.x, from.y)
  await first.page.mouse.down()
  await first.page.mouse.move(from.x + 250, from.y + 150, { steps: 8 })
  await first.page.mouse.up()
  await first.page.locator('.ai-front-ask input').fill('Was steht hier?', { timeout: 20_000 })
  // Enter counts only once the app knows the models of the provider.
  for (let tries = 0; tries < 40 && !(await first.page.locator('.ai-actions-card').count()); tries += 1) {
    if (await first.page.locator('.ai-front-ask input').count()) await first.page.locator('.ai-front-ask input').press('Enter', { timeout: 2_000 }).catch(() => undefined)
    await sleep(500)
  }
  await first.page.locator('.ai-actions-answer', { hasText: 'Antwort der AI' }).waitFor({ timeout: 30_000 })
  await first.page.locator('.ai-actions-card footer button', { hasText: /einfügen/iu }).first().click()
  const told = await until(async () => /Textfeld eingefügt|nur lesen|passt nicht/u.exec(await said(first.page)), 'an answer of the app', 8_000).then((match) => match[0], () => 'nothing')
  ok('an AI answer for a read-only note: the app says that it can only be read', told === 'nur lesen' && !texts().includes('Antwort der AI'), told)
  await shoot(first.page, 'pdf-reader-ai.png')
  await first.page.keyboard.press('Escape')

  // Started without a connection: the last known right counts from the first moment.
  await quit(first.app, first.page)
  frontF.setOnline(false)
  const second = await start(friend, frontF)
  await openNote(second.page)
  await sleep(500)
  const atOnce = Boolean(await locked(second.page))
  await typeInBox(second.page, 'OFFLINE')
  await sleep(1500)
  ok('started without a connection the boxes stay read-only', atOnce && !texts().some((text) => text.includes('OFFLINE')), `read-only: ${atOnce}; ${JSON.stringify(texts())}`)
  await shoot(second.page, 'pdf-reader-offline.png')
  await quit(second.app, second.page)

  // A state from an app that did not keep the right: not known, so the box can be typed in until the server answers.
  const stateFolder = path.join(friend.userData, 'sync')
  for (const name of fs.readdirSync(stateFolder).filter((entry) => /^state-.*\.json$/u.test(entry))) {
    const file = path.join(stateFolder, name)
    const state = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (const share of Object.values(state.shares ?? {})) if (share && typeof share === 'object') delete share.canWrite
    fs.writeFileSync(file, JSON.stringify(state))
  }
  const third = await start(friend, frontF)
  await openNote(third.page)
  const openAtStart = !(await locked(third.page))
  await typeInBox(third.page, ' ohne Netz ')
  frontF.setOnline(true)
  for (let typed = 0; typed < 2400 && !(await locked(third.page)); typed += 1) { await third.page.keyboard.type('m'); await sleep(60) }
  const message = await until(async () => (await said(third.page)).includes('jetzt nur noch lesen'), 'message', 5_000).then(() => true, () => false)
  const shown = await third.page.locator('.note-text-field').first().innerText()
  const kept = (/ohne Netz (m*)/u.exec(shown.replace(/\n/gu, '')) ?? ['', ''])[1].length
  ok('a right that becomes known only now locks the box', openAtStart && Boolean(await locked(third.page)), `editable at start: ${openAtStart}`)
  ok('and the app says so, because the box was changed', message)
  await shoot(third.page, 'pdf-reader-late.png')
  await sleep(3000)
  ok('every key typed until then is on this device', kept > 0 && texts().some((text) => text.includes(`ohne Netz ${'m'.repeat(kept)}`)), `${kept} shown; ${JSON.stringify(texts()).slice(-300)}`)
} catch (error) {
  ok('the run', false, error?.stack ?? error)
  // The end of a click's log names what was in the way.
  console.log(String(error?.message ?? '').slice(-900))
  for (const [index, page] of pages.entries()) await shoot(page, `failure-${index}.png`)
} finally {
  for (const app of apps) await stop(app).catch(() => undefined)
  await site.stop().catch(() => undefined)
  model.closeAllConnections()
  model.close()
  owner.dispose()
  friend.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
process.exit(failed() ? 1 : 0)
