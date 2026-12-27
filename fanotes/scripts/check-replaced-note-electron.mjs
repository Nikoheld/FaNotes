// Another note takes the place of an open one (renamed or trashed on another device, the name used again) while it is typed
// and drawn on, also with the note in a window of its own: the old note with everything typed and drawn is kept beside it, the
// new one is shown and saved as its own note, and neither gets anything of the other. An untouched note leaves no copy.
// The file is renamed into place below the app, as another program or the sync does it.
// Real Electron under Xvfb, temp profile, made-up notes. Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`replaced note: skipped (${skip})`); process.exit(77) }

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
process.env.FANOTES_FANOTE_MIGRATION = '1'
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 60_000, previewRetryMs: 60_000, closeCleanAfterMs: 600_000 })
const [OLD, NEW] = ['2026-12-01T08:00:00.000Z', '2026-12-05T08:00:00.000Z']
const profile = createProfile('replaced-note-', { experimentalFanoteFormat: true })
const line = (id, y) => ({ id, color: '#2a9d8f', baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.5 * k / 19, y, t: k * 8, pressure: 0.5 })) })
/** `strokes`: a handwriting page (kind famd). */
const noteOf = async (title, text, created, strokes = null) => {
  const ink = strokes && { schemaVersion: 1, title, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: created, updatedAt: created, strokes }
  return (await store.core.writeFanote({
    kind: strokes ? 'famd' : 'markdown', title, created, modified: created, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
    entries: { [strokes ? 'note.famd' : 'note.md']: new TextEncoder().encode(strokes ? famd.serializeFamd(text, { ...famd.emptyFamdPayload(created), paperStyle: 'plain', textFields: [], ink }) : text), 'preview.pdf': store.placeholderPreviewPdf() },
    preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })).bytes
}
const inVault = (name) => path.join(profile.vault, `${name}.fanote`)
const read = async (file) => {
  const { archive } = await store.readFanoteFile(file)
  const strokesIn = (text) => { const { ink } = famd.parseFamd(text).payload ?? {}; return ((typeof ink === 'string' ? JSON.parse(ink) : ink)?.strokes ?? []).length }
  const page = archive.names.includes('note.famd') ? await archive.readText('note.famd') : null
  return { text: archive.names.includes('note.md') ? await archive.readText('note.md') : famd.parseFamd(page).markdown, strokes: page ? strokesIn(page) : 0 }
}
const copiesOf = (name) => fs.readdirSync(profile.vault).filter((file) => file.startsWith(`${name} (`)).map((file) => path.join(profile.vault, file))
const replace = async (name, bytes) => {
  fs.writeFileSync(path.join(profile.temporary, 'arriving'), bytes)
  fs.renameSync(path.join(profile.temporary, 'arriving'), inVault(name))
}
fs.writeFileSync(inVault('Text'), await noteOf('Text', '# Text\n\nDer alte Text.\n', OLD))
fs.writeFileSync(inVault('Skizze'), await noteOf('Skizze', '# Skizze\n\nAlte Seite.\n', OLD, [line('alt', 0.3)]))
fs.writeFileSync(inVault('Ruhig'), await noteOf('Ruhig', '# Ruhig\n\nNicht angefasst.\n', OLD))

let app = null
let browser = null
let broken = false
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('replaced note: timed out'); await end(); process.exit(1) }, 170_000).unref()

try {
  app = launch(profile)
  let page
  ({ browser, page } = await connect(app))
  await dismissNotices(page)
  const shown = (where) => where.evaluate(() => [...document.querySelectorAll('.cm-line')].map((node) => node.textContent).join('\n'))
  const shows = (where, text) => until(async () => (await shown(where)).includes(text), `"${text}" on the screen`, 20_000).then(() => true, () => false)
  const toast = () => page.locator('.toast', { hasText: 'Eine andere Notiz heisst jetzt' })

  // ── Typing, with the note in a window of its own as well ──
  await openFile(page, 'Text')
  await shows(page, 'Der alte Text.')
  await page.keyboard.press('Control+Shift+O')
  const popout = await until(() => browser.contexts().flatMap((context) => context.pages()).find((candidate) => !candidate.isClosed() && candidate.url().includes('#note-popout=')), 'the window of its own')
  await openFile(page, 'Text')
  ok('the note is open in both windows', await shows(page, 'Der alte Text.') && await shows(popout, 'Der alte Text.'))
  await page.locator('.cm-line', { hasText: 'Der alte Text.' }).first().click()
  await page.keyboard.press('Control+End')
  const next = await noteOf('Text', '# Text\n\nDie ganz andere Notiz.\n', NEW)
  // What the editor of the old note really gets: a key that comes while the tab changes over meets no editor and is nobody's text.
  await page.evaluate(() => {
    window.__typed = ''
    window.addEventListener('keydown', (event) => {
      const editor = event.target.closest?.('.cm-editor')
      if (/^[a-z]$/u.test(event.key) && editor && !editor.textContent.includes('Die ganz andere Notiz.')) window.__typed += event.key
    }, true)
  })
  const letters = 'abcdefghijklmnopqrstuvwxyz'
  for (let index = 0; index < 400 && !await toast().count(); index += 1) {
    if (index === 30) await replace('Text', next)
    // Locked or not; never into the new one.
    if (await page.evaluate(() => Boolean(document.activeElement?.closest('.cm-editor')) && !document.querySelector('.cm-content')?.textContent.includes('Die ganz andere Notiz.'))) await page.keyboard.type(letters[index % 26])
    await sleep(25)
  }
  const typed = await page.evaluate(() => window.__typed)
  ok('the window says that another note has the name now', await toast().count() === 1)
  ok('both windows show the new note', await shows(page, 'Die ganz andere Notiz.') && await shows(popout, 'Die ganz andere Notiz.') && !(await shown(page)).includes('Der alte Text.') && !(await shown(popout)).includes('Der alte Text.'))
  await sleep(2500)
  const copies = copiesOf('Text')
  const kept = copies.length === 1 ? await read(copies[0]) : { text: '' }
  ok('everything typed is in one copy of the old note', kept.text.includes(`Der alte Text.${typed}`) || kept.text.replace(/\n/gu, '').includes(`Der alte Text.${typed}`), `${copies.length} copies, typed ${typed.length}: ${JSON.stringify(kept.text)}`)
  ok('and nothing of it in the new one', (await read(inVault('Text'))).text === '# Text\n\nDie ganz andere Notiz.\n', JSON.stringify((await read(inVault('Text'))).text))
  await page.locator('.cm-line', { hasText: 'Die ganz andere Notiz.' }).first().click()
  await page.keyboard.press('Control+z')
  await page.keyboard.press('Control+z')
  ok('undo does not lead into the old note', !(await shown(page)).includes('Der alte Text.') && (await shown(page)).includes('Die ganz andere Notiz.'))
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Weiter.')
  ok('typing goes on in the new note', await until(async () => (await read(inVault('Text'))).text.includes('Die ganz andere Notiz.') && (await read(inVault('Text'))).text.includes('Weiter.'), 'saved', 15_000).then(() => true, () => false) && await shows(popout, 'Weiter.'))
  ok('and there still is one copy', copiesOf('Text').length === 1)

  // ── Drawing: the file is replaced in the middle of a stroke ──
  await openFile(page, 'Skizze')
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 30_000 })
  const penReady = async () => {
    await sleep(1500)
    const live = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
    if (!await live()) await page.keyboard.press('Control+d')
    await until(live, 'the pen', 15_000)
    await sleep(500)
  }
  await penReady()
  const cdp = await page.context().newCDPSession(page)
  // Every press the pen layer gets, and why it took one for no stroke (DrawingBoard, traceInkDrop).
  await page.evaluate(() => { window.__inkDropTrace = [] })
  const reached = () => page.evaluate(() => window.__inkDropTrace.splice(0).join(' '))
  const draw = async (yFraction, midway = async () => undefined) => {
    const box = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
    const at = (k) => ({ x: box.x + box.w * (0.1 + 0.5 * k / 23), y: box.y + box.h * yFraction })
    const event = (type, k, buttons) => cdp.send('Input.dispatchMouseEvent', { type, ...at(k), buttons, button: 'left', clickCount: 1, pointerType: 'pen', force: 0.5 })
    await event('mousePressed', 0, 1)
    for (let k = 1; k < 24; k += 1) { if (k === 12) await midway(); await event('mouseMoved', k, 1); await sleep(16) }
    await event('mouseReleased', 23, 0)
  }
  // Below the toolbar, which covers the top of the sheet.
  await draw(0.22)
  ok('the first stroke reaches the page', await reached() === 'down')
  await sleep(200)
  const other = await noteOf('Skizze', '# Skizze\n\nAndere Seite.\n', NEW, [line('n1', 0.3), line('n2', 0.35), line('n3', 0.4)])
  await draw(0.26, async () => { await replace('Skizze', other); await sleep(600) })
  ok('and the second, which goes on while the file is replaced', await reached() === 'down')
  ok('drawing: the new page is shown', await shows(page, 'Andere Seite.'))
  await sleep(2500)
  const drawn = copiesOf('Skizze')
  ok('both strokes are in one copy of the old page', drawn.length === 1 && (await read(drawn[0])).strokes === 3, `${drawn.length} copies, ${drawn.length ? (await read(drawn[0])).strokes : 0} strokes`)
  ok('and none in the new one', (await read(inVault('Skizze'))).strokes === 3 && !(await read(inVault('Skizze'))).text.includes('Alte Seite.'), (await read(inVault('Skizze'))).strokes)
  await penReady()
  await draw(0.24)
  ok('drawing goes on in the new page', await until(async () => (await read(inVault('Skizze'))).strokes === 4, 'the stroke is saved', 15_000).then(() => true, () => false))
  ok('and the copy stays as it is', copiesOf('Skizze').length === 1 && (await read(copiesOf('Skizze')[0])).strokes === 3)

  // ── Nothing unsaved ──
  await openFile(page, 'Ruhig')
  await shows(page, 'Nicht angefasst.')
  await sleep(500)
  await replace('Ruhig', await noteOf('Ruhig', '# Ruhig\n\nEine neue Notiz.\n', NEW))
  ok('an untouched note: the new one is shown', await shows(page, 'Eine neue Notiz.'))
  await sleep(1500)
  ok('without a copy', copiesOf('Ruhig').length === 0)

  // ── The window reloads just when another note takes the name ──
  await replace('Ruhig', await noteOf('Ruhig', '# Ruhig\n\nDie dritte Notiz.\n', '2026-12-06T08:00:00.000Z'))
  await sleep(300)
  await page.reload()
  await dismissNotices(page)
  await openFile(page, 'Ruhig')
  ok('after a reload the new note is shown', await shows(page, 'Die dritte Notiz.'))
  await page.locator('.cm-line', { hasText: 'Die dritte Notiz.' }).first().click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type(' Nach dem Neuladen.')
  ok('and what is typed is saved in it', await until(async () => (await read(inVault('Ruhig'))).text.includes('Nach dem Neuladen.'), 'saved', 15_000).then(() => true, () => false))
} catch (error) {
  broken = true
  console.error(`replaced note: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `replaced note: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `replaced note: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
