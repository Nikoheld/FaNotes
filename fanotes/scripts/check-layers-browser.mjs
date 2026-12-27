// Browser checks of the note text box layer: a cancelled drag restores the box.
// Usage: node scripts/check-layers-browser.mjs   Env: FANOTES_PLAYWRIGHT, FANOTES_CHROMIUM, FANOTES_CHECK_PORT.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const chromiumPath = process.env.FANOTES_CHROMIUM ?? (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined)
let chromium
try { ({ chromium } = createRequire(import.meta.url)(process.env.FANOTES_PLAYWRIGHT ?? 'playwright-core')) } catch { console.log('layers-browser: skipped (no playwright-core)'); process.exit(77) }
const server = await createServer({ logLevel: 'error', server: { host: '127.0.0.1', port: Number(process.env.FANOTES_CHECK_PORT ?? 5358) } })
await server.listen()
const origin = `http://127.0.0.1:${server.httpServer.address().port}`
const browser = await chromium.launch({ ...(chromiumPath ? { executablePath: chromiumPath } : {}), args: ['--no-sandbox', '--disable-gpu'] })
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 1100 } })
  const errors = []
  // Synthetic pointer events have no active pointer id to capture; that rejection is expected here.
  page.on('pageerror', (error) => { if (!/setPointerCapture/.test(error.message)) errors.push(error.message) })
  await page.goto(`${origin}/scripts/layers-harness/index.html`)
  const handle = page.locator('.note-text-field-move').first()
  await page.locator('.note-text-field').first().waitFor()
  await page.locator('.note-text-field').first().click()
  const original = await page.evaluate(() => ({ x: window.__fields[0].x, y: window.__fields[0].y, width: window.__fields[0].width }))
  const box = await handle.boundingBox()
  assert.ok(box, 'move handle is visible')
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2

  // A drag that the system cancels (palm rejection, touch gesture) puts the box back and stores nothing new.
  await page.evaluate(() => { window.__log.length = 0 })
  await handle.dispatchEvent('pointerdown', { pointerId: 7, pointerType: 'touch', button: 0, clientX: cx, clientY: cy, bubbles: true })
  await handle.dispatchEvent('pointermove', { pointerId: 7, pointerType: 'touch', clientX: cx + 120, clientY: cy + 90, bubbles: true })
  const moved = await page.evaluate(() => ({ x: window.__fields[0].x, y: window.__fields[0].y }))
  assert.ok(moved.x > original.x + 0.05 && moved.y > original.y + 0.04, `the box follows the pointer: ${JSON.stringify(moved)}`)
  await handle.dispatchEvent('pointercancel', { pointerId: 7, pointerType: 'touch', clientX: 0, clientY: 0, bubbles: true })
  const after = await page.evaluate(() => ({ x: window.__fields[0].x, y: window.__fields[0].y, width: window.__fields[0].width }))
  assert.ok(Math.abs(after.x - original.x) < 1e-6 && Math.abs(after.y - original.y) < 1e-6, `pointercancel restores the box: ${JSON.stringify(original)} -> ${JSON.stringify(after)}`)

  // A failed autosave is told to the user once and tried again until it goes through.
  const sheet = await browser.newPage({ viewport: { width: 900, height: 900 } })
  sheet.on('pageerror', (error) => errors.push(error.message))
  await sheet.goto(`${origin}/scripts/layers-harness/index.html?c=worksheet`)
  const remove = sheet.locator('button[aria-label="Textfeld entfernen"]').first()
  await remove.waitFor({ state: 'attached' })
  await remove.dispatchEvent('click')
  await sheet.waitForFunction(() => window.__notes.length > 0, null, { timeout: 3000 })
  const notes = await sheet.evaluate(() => window.__notes)
  assert.equal(notes.length, 1, `one notice for the failure: ${notes}`)
  assert.match(notes[0], /^error:/)
  await sheet.waitForFunction(() => window.__saves >= 3, null, { timeout: 15000 })
  const final = await sheet.evaluate(() => ({ saves: window.__saves, notes: window.__notes.length }))
  assert.equal(final.notes, 1, 'the retries do not repeat the notice')

  // A board left open past midnight moves its tasks: due today becomes overdue.
  const board = await browser.newPage({ viewport: { width: 1000, height: 800 } })
  board.on('pageerror', (error) => errors.push(error.message))
  await board.clock.install({ time: new Date(2026, 5, 10, 23, 59, 30) })
  await board.goto(`${origin}/scripts/layers-harness/index.html?c=homework`)
  const stat = (index) => board.locator('.homework-stat strong').nth(index)
  await board.locator('.homework-stats').waitFor()
  await board.waitForFunction(() => document.querySelectorAll('.homework-stat strong')[0]?.textContent === '1', null, { timeout: 5000 })
  assert.equal(await stat(2).textContent(), '1', 'due today before midnight')
  assert.equal(await stat(1).textContent(), '0')
  await board.clock.fastForward(60_000)
  await board.waitForFunction(() => document.querySelectorAll('.homework-stat strong')[1]?.textContent === '1', null, { timeout: 5000 })
  assert.equal(await stat(2).textContent(), '0', 'no longer due today after midnight')

  // Calendar: a dragged event keeps the spot that was grabbed, and times on the day the clocks change are wall-clock times.
  const zurich = await browser.newContext({ viewport: { width: 1300, height: 900 }, timezoneId: 'Europe/Zurich' })
  const cal = await zurich.newPage()
  cal.on('pageerror', (error) => errors.push(error.message))
  await cal.clock.setFixedTime(new Date(2026, 2, 25, 9, 0))
  await cal.goto(`${origin}/scripts/layers-harness/index.html?c=calendar`)
  const stored = () => cal.evaluate(() => window.__files.get('Kalender.md'))
  const dragEvent = async (title, grabFraction, hours) => {
    const event = cal.locator('.cal-event', { hasText: title }).first()
    await event.waitFor()
    await event.evaluate((node) => node.scrollIntoView({ block: 'center' }))
    const box = await event.boundingBox()
    const column = await event.evaluate((node) => { const r = node.closest('.cal-day-col').getBoundingClientRect(); return { top: r.top, height: r.height } })
    const x = box.x + box.width / 2
    await cal.mouse.move(x, box.y + box.height * grabFraction)
    await cal.mouse.down()
    const targetY = box.y + box.height * grabFraction + (hours / 24) * column.height
    await cal.mouse.move(x, (box.y + box.height * grabFraction + targetY) / 2, { steps: 4 })
    await cal.mouse.move(x, targetY, { steps: 4 })
    await cal.mouse.up()
  }
  // Event 12:00-14:00 grabbed at 13:00, pointer moved to 15:00: it now starts at 14:00, not 15:00.
  await dragEvent('Normal', 0.5, 2)
  await cal.waitForFunction(() => /2026-03-23T1[0-9]:/.test(window.__files.get('Kalender.md') ?? '') && !/Normal[^]*2026-03-23T12:00/.test(window.__files.get('Kalender.md') ?? ''), null, { timeout: 5000 })
  const afterMove = await stored()
  assert.match(afterMove, /2026-03-23T14:00/, `the grabbed spot stays under the pointer: ${afterMove.match(/2026-03-23T\d\d:\d\d/g)}`)
  // 01:00 on the day of the switch to summer time, dragged to 05:00: 05:00 on the clock, not 06:00.
  await dragEvent('Umstellung', 0.02, 4)
  await cal.waitForFunction(() => !/2026-03-29T01:00/.test(window.__files.get('Kalender.md') ?? ''), null, { timeout: 5000 })
  const afterDst = await stored()
  assert.match(afterDst, /2026-03-29T05:00/, `wall-clock time on the day the clocks change: ${afterDst.match(/2026-03-29T\d\d:\d\d/g)}`)
  assert.deepEqual(errors, [])
  console.log('layers-browser: ok')
} finally {
  await browser.close()
  await server.close()
}
