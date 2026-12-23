// A handwritten note shared with a person: both write by pen, the friend types (the page gets taller), the owner quits and starts
// again. Every stroke has to be there once, on both boards and in both files, at the place it was written. On main each one was
// there twice (2026-12-23): the live document held fractions of the smaller page. Real desktop app, both note formats.
// Run: npx vite build && node scripts/check-share-ink-restart-e2e.mjs (needs Xvfb; FORMAT=famd|fanote for one, SHOTS=<folder> for pictures)
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, launch, quit, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { registerAccount } from './lib/user-share-steps.mjs'

process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1500, previewIdleMs: 600_000 })
const require = createRequire(import.meta.url)
const { emptyFamdPayload, parseFamd, serializeFamd } = require('../electron/famd.cjs')
const store = require('../electron/fanote-store.cjs')
const { ok: report, failed } = createReporter()
const ok = (pass, name) => report(name, pass)
const shots = process.env.SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

class Device {
  constructor(profile, args) { Object.assign(this, { profile, args, app: null, browser: null, page: null }) }
  async start() {
    this.app = launch(this.profile, this.args)
    Object.assign(this, await connect(this.app))
    await dismissNotices(this.page)
    await this.page.evaluate(() => { window.__beautifyTest = true; document.hasFocus = () => true; window.dispatchEvent(new Event('focus')) })
  }
  async end() { if (this.app) await quit(this.app, this.page); await this.kill() }
  async kill() { if (this.app) await stop(this.app, this.browser); this.app = null }
  async open(name, folder = '') {
    const entry = this.page.locator('.file-tree__row:not([data-kind="folder"])').filter({ has: this.page.locator('.file-tree__entry-button', { hasText: name }) }).first()
    if (folder && !await entry.isVisible().catch(() => false)) { await this.page.locator('.file-tree__row[data-kind="folder"]', { hasText: folder }).first().click(); await sleep(500) }
    await entry.locator('.file-tree__entry-button').click({ timeout: 15_000 })
    await sleep(2000)
  }
  penOn() { return this.page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))) }
  async pen(on) {
    for (let turn = 0; turn < 5 && await this.penOn() !== on; turn += 1) { await this.page.keyboard.press('Control+d'); await sleep(1200) }
    if (await this.penOn() !== on) throw new Error(`the pen is not ${on ? 'on' : 'off'}`)
    if (on) { await this.page.locator('button[aria-label="Schreiben"]').first().click(); await sleep(300) }
  }
  async draw(x, y, count) {
    const { mouse } = this.page
    // The probe also turns the beautifier on: not while strokes are drawn.
    const probe = (on) => this.page.evaluate((value) => { window.__beautifyTest = value }, on)
    await probe(false)
    for (let index = 0; index < count; index += 1) {
      const [left, top] = [x + (index % 4) * 46, y + Math.floor(index / 4) * 70 + (index % 3) * 9]
      await mouse.move(left, top); await mouse.down()
      for (let step = 1; step <= 16; step += 1) await mouse.move(left + step * 1.8, top + Math.sin(step / (2 + index % 3)) * (12 + index * 2) + step)
      await mouse.up(); await sleep(90)
    }
    await probe(true)
  }
  async type(text) {
    await this.pen(false)
    const editor = this.page.locator('.cm-content').first()
    await editor.focus()
    await this.page.keyboard.press('Control+End')
    await this.page.keyboard.type(text, { delay: 8 })
  }
  board() { return this.page.evaluate(() => (window.__beautifyStrokes?.() ?? []).length).catch(() => -1) }
  /** The height of the sheet on the screen. */
  sheet() { return this.page.evaluate(() => document.querySelector('.unified-paper')?.offsetHeight ?? 0) }
  /** The strokes in the file of the note, by where they lie on the paper in px. */
  async file() {
    const name = fs.readdirSync(this.profile.vault, { recursive: true }).find((entry) => /(?:^|\/)Heft\.(?:famd|fanote)$/u.test(entry) && !entry.includes('/.') && !entry.startsWith('.'))
    if (!name) return { spots: [], height: 0 }
    const full = path.join(this.profile.vault, name)
    try {
      const text = name.endsWith('.famd') ? fs.readFileSync(full, 'utf8') : Buffer.from(await (await store.readFanoteFile(full)).archive.read('note.famd')).toString('utf8')
      const ink = parseFamd(text).payload?.ink
      return { name, height: ink?.sourceHeight ?? 0, spots: (ink?.strokes ?? []).map(({ points: [first] }) => [first.x * ink.sourceWidth - (ink.sourceOriginX ?? 0), first.y * ink.sourceHeight - (ink.sourceOriginY ?? 0)]) }
    } catch { return { name, spots: [], height: 0 } }
  }
  async shoot(name) { if (shots) await this.page?.screenshot({ path: path.join(shots, name) }).catch(() => undefined) }
}

/** The largest distance between the strokes of two pages, each to the nearest that is left. */
const apart = (left, right) => {
  if (left.length !== right.length) return Infinity
  const rest = [...right]
  return Math.max(0, ...left.map((spot) => {
    const far = rest.map((other) => Math.hypot(spot[0] - other[0], spot[1] - other[1]))
    const at = far.indexOf(Math.min(...far))
    rest.splice(at, 1)
    return far[at]
  }))
}

const run = async (format) => {
  const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'share-ink-restart-'))
  const site = await startSite(base)
  const profiles = [createProfile('sir-owner-', { experimentalFanoteFormat: format === 'fanote', shapeSnapSensitivity: 0 }), createProfile('sir-friend-', { shapeSnapSensitivity: 0 })]
  fs.mkdirSync(path.join(profiles[0].vault, 'Fach'), { recursive: true })
  fs.writeFileSync(path.join(profiles[0].vault, 'Fach', 'Heft.famd'), serializeFamd('# Heft\n\nSkalarprodukt\n', { ...emptyFamdPayload('2026-12-01T00:00:00.000Z'), paperStyle: 'plain', textFields: [] }))
  fs.writeFileSync(path.join(profiles[1].vault, 'Privat.md'), '# Privat\n')
  profiles[0].answerDialogs({ message: [0] })
  const [owner, friend] = [new Device(profiles[0], (await startSyncFront(site, base)).args), new Device(profiles[1], (await startSyncFront(site, base)).args)]
  /** Both boards and both files hold `count` strokes; what they hold is the message when they do not. */
  const everywhere = async (label, count, timeout = 20_000) => {
    let last = []
    const seen = async () => { last = [await owner.board(), await friend.board(), (await owner.file()).spots.length, (await friend.file()).spots.length]; return last.every((value) => value === count) }
    await until(seen, label, timeout).catch(() => undefined)
    ok(last.every((value) => value === count), `${format}: ${label}: ${count} strokes on both boards and in both files (${last.join(', ')})`)
  }
  try {
    await Promise.all([owner.start(), friend.start()])
    if (format === 'fanote') await until(() => fs.existsSync(path.join(owner.profile.vault, 'Fach', 'Heft.fanote')), 'the note in the new format', 60_000)
    await registerAccount(owner.page, 'anna.f'); await registerAccount(friend.page, 'ben.k')
    await owner.open('Heft', 'Fach')
    await owner.page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Heft' }).first().click({ button: 'right' })
    await owner.page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
    await owner.page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
    await owner.page.locator('.share-user-dialog input[type=text]').fill('ben.k')
    await sleep(1800)
    await owner.page.locator('.share-user-permission label', { hasText: 'Bearbeiten' }).click()
    await owner.page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
    await sleep(2500); await owner.page.keyboard.press('Escape')
    const request = friend.page.locator('.shared-with-me__request .primary-button')
    await until(async () => await request.count() > 0 || (await friend.page.locator('.shared-with-me__head[aria-expanded="false"]').click({ timeout: 500 }).catch(() => undefined), false), 'the share at the friend', 90_000)
    await request.first().click(); await sleep(4000)
    await friend.page.locator('.shared-with-me__item').first().click(); await sleep(4000)

    await owner.pen(true); await friend.pen(true)
    await Promise.all([owner.draw(450, 330, 7), friend.draw(760, 350, 4)])
    await everywhere('both wrote', 11, 40_000)
    const small = await owner.file()
    const sheet = await owner.sheet()
    await friend.type(`\n${Array.from({ length: 14 }, (_, line) => `Benwort ${line + 1}`).join('\n')}`)
    await until(async () => await owner.sheet() > sheet + 20 && await friend.sheet() > sheet + 20, 'a taller sheet', 20_000).catch(() => undefined)
    await sleep(2500)
    const before = await owner.file()
    ok(await owner.sheet() > sheet + 20, `${format}: the typed lines made the sheet taller (${sheet} to ${await owner.sheet()} px, the page of the ink ${small.height} to ${before.height})`)
    ok(apart(small.spots, before.spots) <= 1.5, `${format}: the strokes stayed where they were (${apart(small.spots, before.spots).toFixed(2)} px)`)

    await owner.end(); await owner.start()
    if (!await owner.board()) await owner.open('Heft', 'Fach')
    // Not only until the count is right: a second copy comes a moment later.
    await sleep(7000)
    await owner.shoot(`${format}-owner-restarted.png`); await friend.shoot(`${format}-friend-restarted.png`)
    await everywhere('the owner started again', 11, 8000)
    const after = [await owner.file(), await friend.file()]
    ok(after.every(({ spots }) => apart(before.spots, spots) <= 1.5), `${format}: each at its place (${after.map(({ spots }) => apart(before.spots, spots).toFixed(2)).join(', ')} px; pages ${after.map(({ height }) => height).join(', ')})`)

    await friend.page.locator('.file-tree__entry-button', { hasText: 'Privat' }).first().click(); await sleep(2500)
    await friend.page.locator('.shared-with-me__item').first().click(); await sleep(6000)
    await everywhere('the friend opened the note again', 11, 8000)
    await friend.end(); await friend.start()
    await friend.page.locator('.shared-with-me__item').first().click({ timeout: 20_000 })
    await sleep(6000)
    await friend.pen(true)
    await friend.shoot(`${format}-friend-started-again.png`)
    await everywhere('the friend started again', 11, 20_000)

    await friend.draw(800, 560, 1)
    await everywhere('one more stroke', 12, 25_000)
    const last = [await owner.file(), await friend.file()]
    ok(apart(last[0].spots, last[1].spots) <= 1.5, `${format}: both files have it at the same place (${apart(last[0].spots, last[1].spots).toFixed(2)} px)`)
  } catch (error) {
    ok(false, `${format}: ${String(error?.message ?? error).split('\n')[0]}`)
    await owner.shoot(`${format}-owner-error.png`); await friend.shoot(`${format}-friend-error.png`)
  } finally {
    await owner.kill().catch(() => undefined); await friend.kill().catch(() => undefined)
    await site.stop()
    for (const profile of profiles) profile.dispose()
    fs.rmSync(base, { recursive: true, force: true })
  }
}

for (const format of process.env.FORMAT ? [process.env.FORMAT] : ['famd', 'fanote']) await run(format)
console.log(failed() ? `share ink restart: ${failed()} failed` : 'share ink restart ok')
process.exit(failed() ? 1 : 0)
