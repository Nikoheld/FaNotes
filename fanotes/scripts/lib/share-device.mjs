// One FaNotes app of a check with several devices: a note opened in the tree, the pen, strokes, typed text, and what the board
// and the file of the note "Heft" hold.
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { connect, dismissNotices, launch, quit, sleep, still, stop, until } from './desktop-flow.mjs'

const require = createRequire(import.meta.url)
const { parseFamd } = require('../../electron/famd.cjs')
const store = require('../../electron/fanote-store.cjs')
const shots = process.env.SHOTS || ''

export class Device {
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
      return { name, text, strokes: ink?.strokes ?? [], height: ink?.sourceHeight ?? 0, spots: (ink?.strokes ?? []).map(({ points: [first] }) => [first.x * ink.sourceWidth - (ink.sourceOriginX ?? 0), first.y * ink.sourceHeight - (ink.sourceOriginY ?? 0)]) }
    } catch { return { name, spots: [], height: 0 } }
  }
  async shoot(name) { if (shots) await this.page?.screenshot({ path: path.join(shots, name) }).catch(() => undefined) }
}

/** `owner` shares "Heft" (open, in the folder Fach), to read or to edit; `friend` accepts it. */
export const shareWith = async (owner, name, mayEdit) => {
  const { page } = owner
  await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Heft' }).first().click({ button: 'right' })
  await page.locator('.file-tree__disclosure', { hasText: 'Teilen' }).first().click()
  await page.locator('.file-tree__share-choice', { hasText: 'Mit FaNotes-Benutzer teilen' }).click()
  await page.locator('.share-user-dialog input[type=text]').fill(name)
  await sleep(1800)
  if (mayEdit) await page.locator('.share-user-permission label', { hasText: 'Bearbeiten' }).click()
  await page.locator('.share-user-dialog .primary-button', { hasText: 'Teilen' }).click()
  await sleep(2500)
  // By its button: the Escape key would reach the board as well and put the pen away.
  await page.locator('.share-user-dialog button', { hasText: 'Schließen' }).click()
}
export const shareToEdit = (owner, name) => shareWith(owner, name, true)
export const acceptShare = async (friend) => {
  const request = friend.page.locator('.shared-with-me__request .primary-button')
  await until(async () => await request.count() > 0 || (await friend.page.locator('.shared-with-me__head[aria-expanded="false"]').click({ timeout: 500 }).catch(() => undefined), false), 'the share at the friend', 90_000)
  await request.first().click()
}
/**
 * The friend opens the shared note "Heft" from the list. Only once its file is there: before that a click just shows the folder,
 * and what is drawn then goes into the note that was open. Ends when its strokes are on the board and no more come.
 */
export const openShared = async (friend) => {
  await until(async () => (await friend.file()).strokes, 'the file of the shared note at the friend')
  await friend.page.locator('.shared-with-me__item').first().click()
  await friend.page.locator('.note-tab.active', { hasText: 'Heft' }).first().waitFor({ timeout: 15_000 })
  await until(async () => await friend.board() > 0, 'the strokes of the shared note on the board', 5000, 50)
  await still(() => friend.board(), 600, 3000)
}
