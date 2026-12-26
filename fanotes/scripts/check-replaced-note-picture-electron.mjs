// A note is opened again and stands there as its last picture while its page of ink is still being read. What the pen writes on
// that picture belongs to that note, also when another note takes its place just then (renamed or trashed on another device, the
// name used again): it is in the copy of the old note and never in the new one.
//   1. two strokes are finished before the other note comes
//   2. the other note comes in the middle of a stroke; it ends and a second one is made before the board is there
//   3. the board comes in the middle of that stroke, too
//   4. another note with the same text: the picture of the old one does not stand for it
// The page is held back (`ink-writes.json`), so nothing depends on speed. Real Electron under Xvfb, temp profile, made-up notes.
// Needs `vite build` (dist/), xvfb-run, playwright-core (PLAYWRIGHT_CORE).
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, openFile, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : spawnSync('sh', ['-c', 'command -v xvfb-run']).status !== 0 ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : null
if (skip) { console.log(`replaced note, picture: skipped (${skip})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('replaced note, picture: skipped (no playwright-core; set PLAYWRIGHT_CORE)'); process.exit(0) }

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { ok, failed, count } = createReporter()
process.env.FANOTES_TEST_INK_WRITES = '1'
process.env.FANOTES_FANOTE_MIGRATION = '1'
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 60_000, previewRetryMs: 60_000, closeCleanAfterMs: 600_000 })
const [OLD, NEW] = ['2026-12-01T08:00:00.000Z', '2026-12-05T08:00:00.000Z']
const profile = createProfile('replaced-picture-', { experimentalFanoteFormat: true, shapeSnapSensitivity: 0 })
const line = (id, y) => ({ id, color: '#2a9d8f', baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting', points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.5 * k / 19, y, t: k * 8, pressure: 0.5 })) })
const noteOf = async (title, text, created, strokes) => (await store.core.writeFanote({
  kind: 'famd', title, created, modified: created, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: {
    'note.famd': new TextEncoder().encode(famd.serializeFamd(text, { ...famd.emptyFamdPayload(created), paperStyle: 'plain', textFields: [], ink: { schemaVersion: 1, title, paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: created, updatedAt: created, strokes } })),
    'preview.pdf': store.placeholderPreviewPdf(),
  },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
const inVault = (name) => path.join(profile.vault, `${name}.fanote`)
const read = async (file) => {
  const { archive } = await store.readFanoteFile(file)
  const page = famd.parseFamd(await archive.readText('note.famd'))
  const ink = page.payload?.ink
  return { text: page.markdown, strokes: ((typeof ink === 'string' ? JSON.parse(ink) : ink)?.strokes ?? []).map(({ id, points }) => ({ id, points: points.length })) }
}
const copiesOf = (name) => fs.readdirSync(profile.vault).filter((file) => file.startsWith(`${name} (`)).map((file) => path.join(profile.vault, file))
const replace = async (name, text) => {
  fs.writeFileSync(path.join(profile.temporary, 'arriving'), await noteOf(name, text, NEW, [line('n1', 0.5), line('n2', 0.55), line('n3', 0.6)]))
  fs.renameSync(path.join(profile.temporary, 'arriving'), inVault(name))
}
const textOf = (name) => `# ${name}\n\nAlte Seite.\n`
const NOTES = ['Eins', 'Zwei', 'Drei', 'Vier']
for (const name of [...NOTES, 'Neben']) fs.writeFileSync(inVault(name), await noteOf(name, textOf(name), OLD, [line('alt', 0.5)]))
const held = path.join(profile.configHome, 'ink-writes.json')
const hold = () => fs.writeFileSync(held, JSON.stringify({ read: true }))
const release = () => fs.writeFileSync(held, '{}')

let app = null
let browser = null
let broken = false
const end = async () => { if (app) await stop(app, browser).catch(() => undefined); profile.dispose() }
setTimeout(async () => { console.error('replaced note, picture: timed out'); await end(); process.exit(1) }, 200_000).unref()

try {
  app = launch(profile)
  let page
  ({ browser, page } = await connect(app))
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  const live = () => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
  const activeTab = () => page.evaluate(() => document.querySelector('.note-tab.active')?.textContent?.trim() ?? '')
  const openWithPen = async (name) => {
    await openFile(page, name)
    await until(async () => (await activeTab()).includes(name), `${name} is open`, 15_000)
    await sleep(700)
    if (!await live()) await page.keyboard.press('Control+d')
    await until(live, `the pen in ${name}`, 15_000)
  }
  const view = await (async () => { await openWithPen('Neben'); return page.evaluate(() => { const r = document.querySelector('.paper-view').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }) })()
  const pen = (type, x, y) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1, pointerType: 'pen', force: type === 'mouseReleased' ? 0 : 0.5 })
  const at = (row, k) => [view.x + view.w * 0.3 + k * 8, view.y + view.h * 0.35 + row * 40 + (k % 2) * 3]
  const part = async (row, from, to) => { for (let k = from; k <= to; k += 1) { await pen('mouseMoved', ...at(row, k)); await sleep(6) } }
  const press = (row) => pen('mousePressed', ...at(row, 0))
  const lift = (row) => pen('mouseReleased', ...at(row, 20))
  const stroke = async (row) => { await press(row); await part(row, 1, 20); await lift(row) }

  /** `write`: what the pen does from the moment the picture of the note is up. */
  const round = async (name, label, text, write) => {
    await openWithPen(name)
    // Its picture is taken once it has been quiet for a while.
    await page.evaluate(() => { document.activeElement?.blur?.() })
    const pictures = () => page.evaluate(() => Number(document.documentElement.dataset.tabSnapshots))
    const had = await pictures()
    await until(async () => await pictures() > had, `the picture of ${name}`, 15_000).catch(() => undefined)
    await openWithPen('Neben')
    await sleep(500)
    hold()
    await page.locator('.note-tab', { hasText: name }).first().locator('.note-tab-main').click()
    const seen = await page.waitForFunction(() => Boolean(document.querySelector('.tab-snapshot')), null, { timeout: 5000, polling: 'raf' }).then(() => true, () => false)
    ok(`forced, ${label}: the picture of the note is on the screen`, seen)
    await write(name, () => replace(name, text))
    const toast = page.locator('.toast', { hasText: `Eine andere Notiz heisst jetzt „${name}“` })
    ok(`${label}: the window says that another note has the name now`, await toast.first().waitFor({ timeout: 25_000 }).then(() => true, () => false))
    await sleep(2500)
    const copies = copiesOf(name)
    const old = copies.length === 1 ? await read(copies[0]) : { text: '', strokes: [] }
    ok(`${label}: both strokes are in one copy of the old note, whole`, old.text.includes('Alte Seite.') && old.strokes.length === 3 && old.strokes.some(({ id }) => id === 'alt') && old.strokes.every(({ points }) => points >= 15), `${copies.length} copies, points ${old.strokes.map(({ points }) => points)}`)
    const now = await read(inVault(name))
    ok(`${label}: and none in the new one`, now.strokes.map(({ id }) => id).sort().join() === 'n1,n2,n3' && now.text === text, `${now.strokes.map(({ id }) => id.slice(0, 4))}`)
  }
  const other = '\n\nAndere Seite.\n'
  await round('Eins', 'two finished strokes', `# Eins${other}`, async (_name, arrive) => {
    await stroke(0); await stroke(1)
    await arrive()
    await sleep(1500)
    release()
  })
  await round('Zwei', 'in the middle of a stroke', `# Zwei${other}`, async (_name, arrive) => {
    await press(0); await part(0, 1, 9)
    await arrive()
    await sleep(1200)
    await part(0, 10, 20); await lift(0)
    await stroke(1)
    await sleep(300)
    release()
  })
  await round('Drei', 'the board comes in the middle of a stroke', `# Drei${other}`, async (_name, arrive) => {
    await stroke(0)
    await press(1); await part(1, 1, 9)
    await arrive()
    await sleep(1000)
    release()
    await sleep(1200)
    await part(1, 10, 20); await lift(1)
  })
  // ---- 4. the same text ----
  await openWithPen('Vier')
  await sleep(2500)
  await openWithPen('Neben')
  await replace('Vier', textOf('Vier'))
  await page.locator('.toast', { hasText: 'Eine andere Notiz heisst jetzt „Vier“' }).first().waitFor({ timeout: 10_000 }).catch(() => undefined)
  await sleep(3500)
  await page.evaluate(() => { window.__pictures = 0; new MutationObserver((list) => { for (const { addedNodes } of list) for (const node of addedNodes) if (node.classList?.contains('tab-snapshot')) window.__pictures += 1 }).observe(document.body, { childList: true }) })
  await page.locator('.note-tab', { hasText: 'Vier' }).first().locator('.note-tab-main').click()
  await until(async () => (await activeTab()).includes('Vier'), 'Vier is open', 15_000)
  ok('another note with the same text: the picture of the old one is not shown for it', await page.evaluate(() => window.__pictures) === 0)
} catch (error) {
  broken = true
  console.error(`replaced note, picture: ${error?.stack ?? error}`)
} finally {
  await end()
}
console.log(broken || failed() ? `replaced note, picture: ${failed()} of ${count()} failed${broken ? ', stopped early' : ''}` : `replaced note, picture: ${count()} checks passed`)
process.exit(broken || failed() ? 1 : 0)
