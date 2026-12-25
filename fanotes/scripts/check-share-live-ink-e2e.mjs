// The real desktop app (Electron under Xvfb, temp profile, synthetic vault, fanotes-site run locally): handwriting on a
// note with a live link reaches the link some seconds after the pen rests, on small and on very large pages, and also
// when the server refuses an upload for a moment.
// Runs nightly (nightly-flows.json; needs Xvfb and a vite build): npx vite build && node scripts/check-share-live-ink-e2e.mjs
// STROKES=8000,19000 picks the page sizes.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 600_000 })
const reporter = createReporter()
const ok = (name, pass, detail = '') => reporter.ok(name, pass, typeof detail === 'string' ? detail : JSON.stringify(detail))
const require = createRequire(import.meta.url)
const famd = require('../electron/famd.cjs')
const sizes = (process.env.STROKES ?? '40,19000').split(',').map(Number)
const now = '2026-03-01T10:00:00.000Z'
const page60 = (count) => Array.from({ length: count }, (_, i) => ({
  id: `s${i}`, color: '#20222b', width: 3, points: Array.from({ length: 12 }, (_, k) => ({ x: 0.05 + (i % 60) * 0.015 + k * 0.001, y: 0.01 + Math.floor(i / 60) * (0.97 / Math.ceil(count / 60)) + (k % 4) * 0.0004, pressure: 0.5 })),
}))
const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'live-ink-'))
const site = await startSite(base)
let app = null
let profile = null
try {
  for (const size of sizes) {
    profile = createProfile('li-', { experimentalFanoteFormat: true, shapeSnapSensitivity: 0 })
    const file = path.join(profile.vault, 'Heft.famd')
    fs.writeFileSync(file, famd.serializeFamd('# Heft\n\nSkalarprodukt\n', { updatedAt: now, ink: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 9000, strokes: page60(size), createdAt: now, updatedAt: now } }))
    profile.answerDialogs({ message: [0] })
    const front = await startSyncFront(site, base)
    app = launch(profile, front.args)
    const { page } = await connect(app)
    await dismissNotices(page)
    await until(() => fs.existsSync(path.join(profile.vault, 'Heft.fanote')), 'the note is converted', 90_000)
    const puts = []
    let refuse = 0
    await page.route(/\/api\/v1\/share\/[^/]+$/u, async (route) => {
      if (route.request().method() !== 'PUT') return route.continue()
      if (refuse > 0) { refuse -= 1; puts.push('refused'); return route.fulfill({ status: 503, body: '{}', headers: { 'Access-Control-Allow-Origin': '*' } }) }
      puts.push(new Date().toISOString().slice(14, 19))
      return route.continue()
    })
    const row = page.locator('.file-tree__row', { hasText: 'Heft' }).first()
    await row.click()
    await sleep(3000)
    await row.click({ button: 'right' })
    await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
    await page.locator('.file-tree__share-choice', { hasText: /^\s*Live/u }).first().click()
    let shareId = ''
    const shares = () => page.evaluate(() => window.fanotes.bootstrap().then((data) => JSON.parse(data.settings.shareRecent || '{"shares":[]}').shares))
    await until(async () => { shareId = (await shares())[0]?.id ?? ''; return Boolean(shareId) }, 'the live link', 60_000)
    for (let count = 0; count < 3; count += 1) { await page.keyboard.press('Escape'); await sleep(150) }
    // From its file: asking the server this often would run into its limit.
    const stored = () => { try { return JSON.parse(fs.readFileSync(path.join(site.data, 'shares', `${shareId}.json`), 'utf8')).notes[0].ink.strokes.length } catch { return -1 } }
    ok(`${size} strokes: the link starts with all of them`, stored() === size, stored())
    const penOn = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
    for (let turn = 0; turn < 4 && !await penOn(); turn += 1) { await page.keyboard.press('Control+d'); await sleep(1500) }
    await page.locator('button[aria-label="Schreiben"]').first().click()
    await sleep(400)
    let drawn = 0
    const draw = async (count) => {
      for (let i = 0; i < count; i += 1) {
        const x = 500 + (drawn % 12) * 30
        const y = 300 + Math.floor(drawn / 12) * 40
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 14, y + 20, { steps: 6 }); await page.mouse.up()
        drawn += 1
        await sleep(300)
      }
    }
    const arrives = async (label) => {
      const from = Date.now()
      while (stored() !== size + drawn && Date.now() - from < 45_000) await sleep(250)
      ok(`${size} strokes: ${label}`, stored() === size + drawn, { link: stored(), expected: size + drawn, seconds: (Date.now() - from) / 1000, uploads: puts.slice(-6) })
    }
    await draw(5)
    await arrives('the first new handwriting arrives')
    await draw(8)
    await arrives('more handwriting arrives')
    await draw(2)
    await arrives('a last small change arrives')
    refuse = 1
    await draw(3)
    await arrives('handwriting arrives although the server refused one upload')
    ok(`${size} strokes: the share does not stand still`, !(await shares())[0]?.paused, (await shares())[0]?.paused)
    await quit(app, page)
    await stop(app)
    app = null
    profile.dispose()
    profile = null
  }
} catch (error) {
  ok('the check ran to its end', false, String(error?.stack ?? error).slice(0, 700))
} finally {
  if (app) await stop(app).catch(() => {})
  profile?.dispose()
  await site.stop()
}
process.exit(reporter.failed() ? 1 : 0)
