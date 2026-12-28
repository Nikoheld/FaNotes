// The real desktop app (Electron under Xvfb, temp profile, made-up notes): a pen layer that closes gives back the memory of its
// two canvases at once. The garbage collector sees only the small elements: left to it, notes opened one after the other and an
// insertion taken back and brought again filled one window with up to 4 GB, and on a small computer the window crashed.
// The ink of a note opened again is there all the same (it is taken from a copy made at closing), also when that copy is still
// under way. A stroke drawn right before the note closes is in the file and on the page.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core.
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, quit, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`closed ink canvases: skipped (${skip})`); process.exit(77) }

const { emptyFamdPayload, parseFamd, serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
const AT = '2026-12-01T10:00:00.000Z'
const HEIGHT = 1273
const PUT = '#c0392b'
const stroke = (x, y, color = '#111827') => ({ color, baseWidth: 3.5, pressureEnabled: false, brush: 'fineliner', points: Array.from({ length: 30 }, (_u, k) => ({ x: (x + k * 4) / 900, y: (y + Math.sin(k / 3) * 2) / HEIGHT, t: k * 8, pressure: 0.5 })) })
// Two notes nobody can take for each other: other strokes, how many and in which colour.
const NOTES = { Mathe: { strokes: 400, color: '#111827' }, Physik: { strokes: 300, color: '#1d4ed8' } }
const pageOf = ({ strokes, color }) => Array.from({ length: strokes }, (_u, k) => stroke(80 + (k % 5) * 150, 300 + Math.floor(k / 5) * 9, color))

const profile = createProfile('closed-ink-canvases-', { diagnosticsNoticeSeen: true })
const file = (name) => path.join(profile.vault, `${name}.famd`)
const write = (name, body, strokes) => fs.writeFileSync(file(name), serializeFamd(`# ${name}\n\n${body}\n\n<!-- fanotes-ink:${name.toLowerCase()}-ink -->\n`, { ...emptyFamdPayload(AT), ink: { schemaVersion: 1, title: 'Handschrift', paperStyle: 'lines', sourceWidth: 900, sourceHeight: HEIGHT, createdAt: AT, updatedAt: AT, strokes } }, 'v1'))
for (const [name, note] of Object.entries(NOTES)) write(name, 'Eigener Text.', pageOf(note))
write('Quelle', Array.from({ length: 12 }, (_u, k) => `Zeile ${k + 1} der Quelle.`).join('\n\n'), [stroke(75, 178, PUT)])

/** Strokes in the files: of each note its own colour, and all. */
const inFiles = () => Object.fromEntries(Object.entries(NOTES).map(([name, { color }]) => { const { strokes } = parseFamd(fs.readFileSync(file(name), 'utf8')).payload.ink; return [name, `${strokes.filter((one) => one.color === color).length}/${strokes.length}`] }))
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const app = launch(profile)
let browser = null
setTimeout(async () => { console.error('closed ink canvases: timed out'); await stop(app, browser).catch(() => undefined); process.exit(1) }, 150_000).unref()
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  // Every canvas the app makes from here on is held, so the garbage collector cannot decide what is found.
  await page.evaluate(() => {
    window.__canvases = []
    const make = Document.prototype.createElement
    Document.prototype.createElement = function createElement(...args) { const node = make.apply(this, args); if (node instanceof HTMLCanvasElement) window.__canvases.push(node); return node }
  })
  /** The canvases of closed pen layers that still have pixels, and those of all pen layers there were. */
  const closed = () => page.evaluate(() => {
    const layers = window.__canvases.filter((node) => node.classList.contains('lw-tablet-canvas'))
    const kept = layers.filter((node) => !node.isConnected && node.width * node.height > 0)
    return { layers: layers.length, kept: kept.length, mb: Math.round(kept.reduce((sum, node) => sum + node.width * node.height * 4, 0) / 1048576) }
  })
  /** How many pixels of the page have ink. */
  const inked = () => page.evaluate(() => {
    const canvas = document.querySelector('.unified-paper .lw-tablet-canvas-committed')
    if (!canvas?.width || !canvas.height) return 0
    const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height)
    let seen = 0
    for (let at = 3; at < data.length; at += 4) if (data[at] > 128) seen += 1
    return seen
  })
  const opened = async (name) => (await page.locator('.note-tab.active').getAttribute('title').catch(() => '') ?? '').startsWith(name)
  const isPainted = async (name) => { await openFile(page, name); await until(async () => await page.locator('.note-tab.active', { hasText: name }).count() && await inked() > 10_000, `${name} shows its ink`, 20_000); await sleep(1200); return await opened(name) ? inked() : 0 }
  const first = { Mathe: await isPainted('Mathe'), Physik: await isPainted('Physik') }
  ok('the two notes look different', Math.abs(first.Mathe - first.Physik) > first.Mathe * 0.1, JSON.stringify(first))
  const again = []
  for (let round = 0; round < 3; round += 1) for (const name of ['Mathe', 'Physik']) again.push([name, await isPainted(name)])
  ok('a note opened again shows all of its ink', again.every(([name, seen]) => Math.abs(seen - first[name]) < first[name] * 0.01), JSON.stringify({ first, again }))
  const switched = await closed()
  ok('notes opened in turn: no closed pen layer keeps its pixels', switched.layers >= 14 && switched.kept === 0, `${switched.kept} of ${switched.layers} canvases keep ${switched.mb} MB`)

  // The copy of the page takes its time, and the note is closed and opened again meanwhile.
  /** The longest time the open note stood there without its ink, in ms. */
  const watchBlank = () => page.evaluate(() => {
    window.__blank = { longest: 0, frames: 0, on: true }
    const small = Object.assign(new OffscreenCanvas(90, 130)).getContext('2d', { willReadFrequently: true })
    let since = 0
    const look = () => {
      if (!window.__blank.on) return
      const canvas = document.querySelector('.unified-paper .lw-tablet-canvas-committed')
      let ink = Boolean(document.querySelector('.tab-snapshot'))
      if (!ink && canvas?.width && canvas.height) { small.clearRect(0, 0, 90, 130); small.drawImage(canvas, 0, 0, 90, 130); ink = small.getImageData(0, 0, 90, 130).data.some((value, at) => at % 4 === 3 && value > 20) }
      const now = performance.now()
      if (ink) since = 0
      else { since ||= now; window.__blank.longest = Math.max(window.__blank.longest, Math.round(now - since)); window.__blank.frames += 1 }
      requestAnimationFrame(look)
    }
    requestAnimationFrame(look)
  })
  const blank = () => page.evaluate(() => { window.__blank.on = false; return window.__blank })
  await isPainted('Mathe')
  await page.evaluate(() => { const make = window.createImageBitmap.bind(window); window.__copies = 0; window.createImageBitmap = async (source, ...rest) => { const made = make(source, ...rest); if (source instanceof HTMLCanvasElement) { window.__copies += 1; await new Promise((done) => { setTimeout(done, 1500) }) } return made } })
  await watchBlank(); await openFile(page, 'Physik'); await sleep(300)
  const whileCopied = await isPainted('Mathe')
  ok('closed and opened again while its picture is still being copied: all of its ink', Math.abs(whileCopied - first.Mathe) < first.Mathe * 0.01 && await page.evaluate(() => window.__copies) > 0, `${first.Mathe} -> ${whileCopied}; ${await page.evaluate(() => window.__copies)} copies; without ink ${JSON.stringify(await blank())}`)
  await sleep(1500); await isPainted('Physik'); await sleep(1500)
  const fromCopy = await isPainted('Mathe')
  ok('and from that copy afterwards', Math.abs(fromCopy - first.Mathe) < first.Mathe * 0.01, `${first.Mathe} -> ${fromCopy}`)

  // A stroke, and the note is closed at once: the page is saved while its pen layer goes. The other note is on the screen before it comes back.
  if (!await page.locator('.unified-note-view.is-inking').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await until(() => page.locator('.unified-note-view.is-inking').count(), 'pen mode')
  const view = await page.locator('.unified-note-view').first().boundingBox()
  const [x, y] = [view.x + view.width / 2 - 100, view.y + 120]
  await page.mouse.move(x, y); await page.mouse.down(); for (let step = 1; step <= 10; step += 1) await page.mouse.move(x + step * 12, y + step); await page.mouse.up()
  await isPainted('Physik')
  const withStroke = await isPainted('Mathe')
  const now = inFiles()
  ok('a stroke drawn right before the note closes is on its page and in its file, and the other note is as before', /\/401$/u.test(now.Mathe) && now.Physik === '300/300' && withStroke > first.Mathe + 100, `files ${JSON.stringify(now)}; ink ${first.Mathe} -> ${withStroke}`)
  await isPainted('Physik')
  const late = await closed()
  ok('no closed pen layer keeps its pixels after that either', late.kept === 0, `${late.kept} of ${late.layers} canvases keep ${late.mb} MB`)

  const inserted = () => parseFamd(fs.readFileSync(file('Physik'), 'utf8')).payload.ink.strokes.filter(({ color }) => color === PUT).length
  const comes = async (want, what) => { await until(() => { try { return inserted() === want } catch { return false } }, what, 40_000, 60); await sleep(1500) }
  if (!await page.locator('.unified-note-view.is-inking').count()) await page.locator('button[aria-label="Stift"]').first().click()
  await until(() => page.locator('.unified-note-view.is-inking').count(), 'pen mode')
  await page.locator('.menu-trigger[aria-label="Weitere Notizaktionen"]').first().click()
  await page.locator('.editor-more-menu button', { hasText: 'Notiz einfügen' }).click({ timeout: 10_000 })
  await page.locator('.insert-note-dialog input[type="search"]').fill('quelle')
  await page.locator('.insert-note-dialog input[type="search"]').press('Enter')
  await comes(1, 'the note is inserted')
  for (const [key, want] of [['Control+z', 0], ['Control+Shift+Z', 1], ['Control+z', 0]]) { await page.keyboard.press(key); await comes(want, key) }
  const stepped = await closed()
  ok('an insertion, undone, redone and undone: no closed pen layer keeps its pixels', stepped.layers > late.layers && stepped.kept === 0, `${stepped.kept} of ${stepped.layers} canvases keep ${stepped.mb} MB`)
  await until(async () => Math.abs(await inked() - first.Physik) < first.Physik * 0.01, 'the ink of before', 10_000).catch(() => {})
  ok('and the ink of the note is on the page as before', Math.abs(await inked() - first.Physik) < first.Physik * 0.01, `${first.Physik} -> ${await inked()}`)
  await quit(app, page)
  ok('after quitting both files hold their own strokes', same(inFiles(), { ...now, Physik: '300/300' }), JSON.stringify(inFiles()))
} catch (error) {
  ok('ran to its end', false, String(error?.stack ?? error).slice(0, 500))
} finally {
  await stop(app, browser)
  profile.dispose()
}
console.log(`closed ink canvases: ${count() - failed()}/${count()} passed`)
process.exit(failed() || !count() ? 1 : 0)
