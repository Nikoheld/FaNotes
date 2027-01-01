// Long-session soak: replays hours of real use of the Electron app in minutes and records what grows or slows down.
// Real Electron under Xvfb, temp profile, synthetic vault (about 400 notes, ink notes with 20k-120k points, a 100-page
// PDF), signed in to the real fanotes-site/server.mjs on a local port (never production). Every sample (after a forced
// GC in every renderer and in the main process) records heap, RSS per process kind (GPU included), DOM nodes, listeners,
// live canvases and their pixels, ImageBitmaps, workers, timers and frames still running at rest, IPC calls per minute at
// rest, CPU at rest, log/config/state file sizes, localStorage/IndexedDB, and the latency of the same fixed actions
// (note switch, pen stroke to paint, keystroke to paint, context menu). Round 1 is compared with the last round and the
// slope of the second half is compared with the slope of the first half (warm-up is not growth).
//
//   node scripts/soak-long-session.mjs                      rounds, then the 2000-stroke and typing phases
//   FANOTES_SOAK_ROUNDS=24        rounds of mixed use (default 12; one round is roughly 20-40 minutes of real use)
//   FANOTES_SOAK_SAMPLE_EVERY=2   rounds between samples (default 2)
//   FANOTES_SOAK_PHASES=rounds,closed,history,stroke,typing   which phases run (default all; quick: rounds,closed,history)
//   FANOTES_SOAK_PROFILE=1        profile main and renderer per stroke batch and print the top functions
//   FANOTES_SOAK_STROKES=2000     strokes drawn in one open note with autosave (default 2000)
//   FANOTES_SOAK_TYPING=60000     characters typed into one open note (default 60000)
//   FANOTES_SOAK_SNAPSHOTS=<dir>  also write V8 heap snapshots of the main window after warm-up and at the end
//   FANOTES_SOAK_OUT=<file.json>  write the whole result there
//   FANOTES_SOAK_ASSERT=1         fail when growth is over the limits below (the CI/regression mode: FANOTES_SOAK_QUICK=1)
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { buildVault, markdownFixture } from './lib-latency-vault.mjs'
import { famdV1, inkDrawing, markdownNote, pdf, prng } from './bench-desktop/lib/fixture-formats.mjs'
import { connect, createProfile, dismissNotices, electronBinary, launch, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { INSTRUMENT, MAIN_IPC_COUNTER, MAIN_PROBE, diskSizes, processTable, readRenderer } from './lib/soak-probe.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'

const env = (name, fallback) => Number(process.env[`FANOTES_SOAK_${name}`] ?? fallback)
const QUICK = process.env.FANOTES_SOAK_QUICK === '1'
const ROUNDS = env('ROUNDS', QUICK ? 4 : 12)
const SAMPLE_EVERY = env('SAMPLE_EVERY', QUICK ? 1 : 2)
const STROKES = env('STROKES', QUICK ? 300 : 2000)
const TYPING = env('TYPING', QUICK ? 6000 : 60000)
const REST_S = env('REST_S', QUICK ? 6 : 12)
const NOTES = env('NOTES', QUICK ? 120 : 400)
const PHASES = new Set((process.env.FANOTES_SOAK_PHASES ?? (QUICK ? 'rounds,closed,history' : 'rounds,closed,history,stroke,typing')).split(','))
const ASSERT = process.env.FANOTES_SOAK_ASSERT === '1'
const log = (...args) => console.log(`[soak ${Math.round((Date.now() - started) / 1000)}s]`, ...args)
const started = Date.now()
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim() ? 'no xvfb-run' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`soak long session: skipped (${skip})`); process.exit(77) }

// ── Synthetic vault ─────────────────────────────────────────────────────────
const profile = createProfile('soak-', { syncAutomatic: true, reduceMotion: false })
const site = await startSite(profile.temporary)
const front = await startSyncFront(site, profile.temporary)
buildVault(profile.vault, { notes: NOTES })
const at = '2026-11-01T08:00:00.000Z'
const writeNote = (relative, content) => { const target = path.join(profile.vault, ...relative.split('/')); fs.mkdirSync(path.dirname(target), { recursive: true }); fs.writeFileSync(target, content) }
// ~15 points per stroke: 1400 strokes ~ 21k points, 4000 ~ 60k, 8000 ~ 120k.
for (const [name, strokes] of [['Tinte 20k', 1400], ['Tinte 60k', 4000], ['Tinte 120k', 8000]]) {
  writeNote(`Handschrift/${name}.famd`, famdV1(markdownNote(prng(strokes), name, 600), inkDrawing(prng(strokes + 1), `famd-${strokes}`, name, strokes, at), at))
}
writeNote('Handschrift/Soak Stift.famd', famdV1('# Soak Stift\n', inkDrawing(prng(5), 'famd-empty', 'Soak Stift', 0, at), at))
writeNote('Inbox/Soak Tippen.md', '# Soak Tippen\n\n')
writeNote('PDFs/Hundert Seiten.pdf', pdf(prng(100), 100, 'Hundert'))
const inspectPort = 20_700 + Math.floor(Math.random() * 90)
const app = launch(profile, [`--inspect=${inspectPort}`, ...front.args])
let browser = null
let ws = null
const result = { config: { ROUNDS, SAMPLE_EVERY, STROKES, TYPING, NOTES }, samples: [], latency: [], phases: {} }
const finish = async (code) => {
  try { ws?.close() } catch { /* closed */ }
  await stop(app, browser).catch(() => {})
  await front.stop().catch(() => {})
  await site.stop().catch(() => {})
  profile.dispose()
  process.exit(code)
}
process.on('SIGINT', () => { void finish(130) })
const watchdog = setTimeout(() => { console.error('soak: watchdog, stopping'); void finish(2) }, env('MAX_MINUTES', 50) * 60_000)

try {
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('HeapProfiler.enable')
  await cdp.send('Performance.enable')
  // main process over --inspect
  const list = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  ws = new WebSocket(list[0].webSocketDebuggerUrl)
  await new Promise((resolve) => { ws.onopen = resolve })
  let nextId = 0
  const pending = new Map()
  ws.onmessage = (message) => { const data = JSON.parse(message.data); pending.get(data.id)?.(data); pending.delete(data.id) }
  const mainCall = (method, params = {}) => new Promise((resolve) => { const id = ++nextId; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
  const mainEval = async (expression) => { const answer = await mainCall('Runtime.evaluate', { expression, returnByValue: true }); if (answer.result?.exceptionDetails) throw new Error(JSON.stringify(answer.result.exceptionDetails).slice(0, 300)); return answer.result?.result?.value }

  // Sign in and switch on cloud sync (the local site).
  const PASSWORD = 'correct horse battery staple'
  await page.keyboard.press('Control+,')
  await page.locator('.settings-nav').first().waitFor({ timeout: 15_000 })
  await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(`soak.${Date.now().toString(36)}`)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
  await until(async () => (await page.locator('#settings-sync-account .sync-account-name').count()) > 0, 'signed in', 90_000)
  const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
  if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click().catch(() => {})
  await page.keyboard.press('Escape')
  log('signed in, first sync started')

  // Instrument the renderer from a fresh load (timers/canvases created at start are counted too).
  await page.addInitScript(INSTRUMENT)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  await dismissNotices(page)
  await mainEval(MAIN_IPC_COUNTER)
  await page.evaluate(() => {
    const lat = (window.__lat = { key: [], stroke: [] })
    const after = (store, start) => requestAnimationFrame(() => requestAnimationFrame(() => store.push(performance.now() - start)))
    addEventListener('keydown', (event) => { if (event.key.length === 1) after(lat.key, event.timeStamp) }, true)
    addEventListener('pointerup', (event) => { if (event.pointerType === 'pen') after(lat.stroke, event.timeStamp) }, true)
  })

  // ── helpers ───────────────────────────────────────────────────────────────
  const row = (text) => page.locator('.file-tree__row', { hasText: text }).first()
  const reveal = async (folder) => {
    const button = page.locator(`.file-tree__entry-button[data-path="${folder}"]`)
    await button.evaluate((element) => {
      if (element.closest('[role=treeitem]')?.getAttribute('aria-expanded') !== 'true') element.click()
    }, null, { timeout: 6000 })
    await page.locator(`[role=treeitem][aria-expanded="true"] > .file-tree__row > .file-tree__entry-button[data-path="${folder}"]`).waitFor({ state: 'attached', timeout: 6000 })
  }
  const clickNote = async (name) => {
    const button = row(name).locator('.file-tree__entry-button')
    await button.evaluate((element) => element.scrollIntoView({ block: 'center', behavior: 'instant' }), null, { timeout: 6000 })
    await button.click({ timeout: 6000 })
  }
  const openNote = async (name, folder) => { if (folder) await reveal(folder); await clickNote(name); await sleep(250) }
  const closeActiveTab = () => page.locator('.note-tab-main[aria-current="true"] + .tab-close').first().click({ timeout: 2500 }).catch(() => {})
  // Odd rounds keep ink tabs open, and the latency probe leaves a different set of tabs.
  // Close inactive tabs first to avoid loading a neighbour after each asynchronous close.
  const closeWorkspace = async () => {
    await page.keyboard.press('Escape')
    const tabs = page.locator('.note-tab-main')
    for (let count = await tabs.count(); count > 0; count -= 1) {
      const target = count > 1 ? '.note-tab-main:not([aria-current="true"])' : '.note-tab-main'
      await page.locator(`${target} + .tab-close`).first().click({ timeout: 10_000 })
      await page.waitForFunction((before) => document.querySelectorAll('.note-tab-main').length === before - 1, count, { timeout: 15_000 })
    }
  }
  const waitForEmptyWorkspace = async () => {
    // Require the empty view and idle sync across a paint, including any React cleanup after the last close.
    await page.waitForFunction(async () => {
      const ready = () => document.querySelector('.editor-placeholder') && document.querySelector('.sync-status-item.is-idle') &&
        !document.querySelector('.note-tab-main, .unified-note-view, .cm-content, .lw-drawing-board, .settings-nav, .file-tree__context-menu')
      if (!ready()) return false
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
      return ready()
    }, null, { timeout: 30_000 })
  }
  const canvasBox = async () => { const box = await page.locator('.lw-drawing-board canvas').first().boundingBox().catch(() => null); return box }
  const penOn = async () => { if (!(await page.locator('.lw-drawing-board.is-input-active').count())) { await page.locator('button[aria-label="Stift"]').first().click({ timeout: 4000 }).catch(() => {}); await sleep(300) } }
  /** Pen mode stays on across notes; the editor is read-only until it is switched off. */
  const editable = async () => {
    await page.locator('.cm-content').first().waitFor({ timeout: 30_000 }).catch(() => {})
    for (let attempt = 0; attempt < 3 && (await page.locator('.lw-drawing-board.is-input-active').count()) > 0; attempt += 1) {
      if (attempt === 0) await page.keyboard.press('Control+d')
      else await page.locator('button[aria-label="Stift"]').first().click({ timeout: 4000 }).catch(() => {})
      await sleep(600)
    }
  }
  const penEvent = (type, x, y, extra = {}) => cdp.send('Input.dispatchMouseEvent', { type, x, y, button: type === 'mouseMoved' && !extra.buttons ? 'none' : 'left', buttons: extra.buttons ?? 0, clickCount: type === 'mouseMoved' ? 0 : 1, pointerType: 'pen', force: 0.4, tangentialPressure: 0, tiltX: 0, tiltY: 0 })
  /** One handwriting stroke the way a pen sends it: down, ~28 moves, up. */
  const penStroke = async (x, y, length = 120, wave = 0) => {
    await penEvent('mousePressed', x, y, { buttons: 1 })
    for (let step = 1; step <= 28; step += 1) await penEvent('mouseMoved', x + (step * length) / 28, y + Math.sin(step / 3 + wave) * 6, { buttons: 1 })
    await penEvent('mouseReleased', x + length, y, { buttons: 0 })
  }
  const median = (values) => { const sorted = [...values].sort((a, b) => a - b); return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null }
  const round1 = (value) => (value === null ? null : Math.round(value * 10) / 10)

  // ── samples ───────────────────────────────────────────────────────────────
  const pidOf = (name) => name
  const takeSample = async (label, { rest = true } = {}) => {
    await page.keyboard.press('Escape')
    for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
      const session = candidate === page ? cdp : await candidate.context().newCDPSession(candidate).catch(() => null)
      await session?.send('HeapProfiler.collectGarbage').catch(() => {})
      if (candidate !== page) await session?.detach().catch(() => {})
    }
    const heaps = []
    for (const candidate of browser.contexts().flatMap((context) => context.pages())) {
      if (candidate.isClosed()) continue
      const session = candidate === page ? cdp : await candidate.context().newCDPSession(candidate).catch(() => null)
      const usage = await session?.send('Runtime.getHeapUsage').catch(() => null)
      if (usage) heaps.push({ page: candidate === page ? 'main-window' : candidate.url().split('/').pop().slice(0, 30), heapMb: round1(usage.usedSize / 1048576) })
      if (candidate !== page) await session?.detach().catch(() => {})
    }
    const counters = await cdp.send('Memory.getDOMCounters')
    const metrics = Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((entry) => [entry.name, entry.value]))
    const renderer = await page.evaluate(readRenderer)
    const mainBefore = await mainEval(MAIN_PROBE)
    const before = processTable(app.child.pid)
    const sample = { label, minute: round1((Date.now() - started) / 60_000), heaps, dom: { nodes: counters.nodes, listeners: counters.jsEventListeners, documents: counters.documents, layouts: Math.round(metrics.LayoutCount), recalcs: Math.round(metrics.RecalcStyleCount) }, renderer, main: mainBefore, processes: before, disk: diskSizes(profile.userData) }
    if (rest) {
      // At rest: nothing is touched for REST_S seconds; counters say what still runs.
      const rendererStart = await page.evaluate(() => ({ ...window.__soak.fired }))
      const ticksStart = Object.fromEntries(Object.entries(before).map(([kind, value]) => [kind, value.ticks]))
      const ipcStart = mainBefore.ipcTotal
      const restStart = Date.now()
      await sleep(REST_S * 1000)
      const seconds = (Date.now() - restStart) / 1000
      const rendererEnd = await page.evaluate(() => ({ ...window.__soak.fired }))
      const after = processTable(app.child.pid)
      const mainAfter = await mainEval(MAIN_PROBE)
      const clock = 100
      sample.rest = {
        seconds: round1(seconds),
        timersPerSec: round1((rendererEnd.timeout - rendererStart.timeout + rendererEnd.interval - rendererStart.interval) / seconds),
        framesPerSec: round1((rendererEnd.frame - rendererStart.frame) / seconds),
        ipcPerMin: Math.round(((mainAfter.ipcTotal - ipcStart) / seconds) * 60),
        ipcChannels: Object.fromEntries(Object.entries(mainAfter.ipc).map(([channel, total]) => [channel, total - (mainBefore.ipc[channel] ?? 0)]).filter(([, delta]) => delta > 0)),
        cpuPercent: Object.fromEntries(Object.entries(after).map(([kind, value]) => [kind, round1((((value.ticks - (ticksStart[kind] ?? value.ticks)) / clock) / seconds) * 100)])),
      }
    }
    result.samples.push(sample)
    log(`sample ${label}: heaps ${heaps.map((entry) => `${entry.page}=${entry.heapMb}`).join(' ')} main=${sample.main.rssMb}MB nodes=${sample.dom.nodes} listeners=${sample.dom.listeners} rss=${Object.entries(sample.processes).map(([kind, value]) => `${kind}:${value.rssMb}`).join(' ')}${sample.rest ? ` rest cpu=${JSON.stringify(sample.rest.cpuPercent)} ipc/min=${sample.rest.ipcPerMin} timers/s=${sample.rest.timersPerSec} raf/s=${sample.rest.framesPerSec}` : ''}`)
    return sample
  }

  const latency = async (label) => {
    const out = { label, switchMs: [], keyMs: [], strokeMs: [], menuMs: [] }
    // note switch: click in the tree until the tab shows the note and the editor/board is there
    for (const [name, folder] of [['Notiz 011', 'Mathe'], ['Tinte 20k', 'Handschrift'], markdownFixture(13), ['Hand 3', 'Handschrift']]) {
      if (folder) await reveal(folder)
      await page.evaluate(() => { window.__t0 = performance.now() })
      await clickNote(name)
      await page.waitForFunction((title) => { const tab = document.querySelector('.note-tab-main[aria-current="true"]'); return Boolean(tab?.textContent?.includes(title)) && Boolean(document.querySelector('.cm-content, .lw-drawing-board canvas')) }, name, { timeout: 20_000, polling: 'raf' })
      out.switchMs.push(await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - window.__t0))))))
      await sleep(300)
    }
    // keystroke to paint
    await reveal('Inbox')
    await openNote('Soak Tippen')
    await editable()
    await page.locator('.cm-content').first().click({ timeout: 4000 }).catch(() => {})
    await page.keyboard.press('Control+End')
    await page.evaluate(() => { window.__lat.key.length = 0 })
    for (let index = 0; index < 20; index += 1) { await page.keyboard.type('x', { delay: 0 }); await sleep(60) }
    out.keyMs = await page.evaluate(() => window.__lat.key.slice())
    for (let index = 0; index < 20; index += 1) await page.keyboard.press('Backspace')
    // pen stroke (pointer up to painted) on the empty ink note
    await reveal('Handschrift')
    await openNote('Hand 4')
    await penOn()
    const box = await canvasBox()
    if (box) {
      await page.evaluate(() => { window.__lat.stroke.length = 0 })
      for (let index = 0; index < 8; index += 1) { await penStroke(box.x + 60, box.y + 80 + index * 14, 140, index); await sleep(120) }
      out.strokeMs = await page.evaluate(() => window.__lat.stroke.slice())
      for (let index = 0; index < 8; index += 1) await page.keyboard.press('Control+z')
    }
    // context menu
    await row('Hand 4').click({ button: 'right', timeout: 3000 }).catch(() => {})
    await page.evaluate(() => { window.__t0 = performance.now() })
    await row('Hand 5').click({ button: 'right', timeout: 3000 }).catch(() => {})
    await page.locator('.file-tree__context-menu').first().waitFor({ timeout: 3000 }).catch(() => {})
    out.menuMs.push(await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(performance.now() - window.__t0))))))
    await page.keyboard.press('Escape')
    const summary = { label, switchMs: round1(median(out.switchMs)), keyMs: round1(median(out.keyMs)), strokeMs: round1(median(out.strokeMs)), menuMs: round1(median(out.menuMs)) }
    result.latency.push(summary)
    log(`latency ${label}:`, JSON.stringify(summary))
    return summary
  }

  // ── one round of mixed use ────────────────────────────────────────────────
  let sessionOffsetMs = 0
  const sampleRound = (index) => index === 0 || index % SAMPLE_EVERY === 0 || index === ROUNDS
  const round = async (index) => {
    const t = Date.now()
    // open and switch among markdown, ink, PDF notes; close some
    const first = markdownFixture(10 + (index * 7) % 60)
    const second = markdownFixture(11 + (index * 5) % 60)
    for (const [name, folder] of [first, ['Tinte 60k', 'Handschrift'], ['Hand 2', 'Handschrift'], ['Hundert Seiten', 'PDFs'], second, ['Tinte 120k', 'Handschrift'], ['Tinte 20k', 'Handschrift']]) {
      await openNote(name, folder)
      // A missed switch used to exercise the previous note and could defer loading the PDF viewer into the measured rounds.
      await page.waitForFunction((title) => {
        if (document.querySelector('.note-tab-main[aria-current="true"] span')?.textContent !== title) return false
        return Boolean(document.querySelector(title === 'Hundert Seiten' ? '[data-pdf-page] canvas' : '.cm-content'))
      }, name, { timeout: 20_000 })
      await sleep(500)
      if (/^N[oö]tiz/.test(name)) {
        await editable()
        await page.locator('.cm-content').first().click({ timeout: 3000 }).catch(() => {})
        await page.keyboard.type('Ein Satz mit etwas Text, der geschrieben wird. ', { delay: 4 })
        for (let undo = 0; undo < 4; undo += 1) await page.keyboard.press('Control+z')
        for (let redo = 0; redo < 2; redo += 1) await page.keyboard.press('Control+Shift+z')
        await page.mouse.wheel(0, 700)
        await page.keyboard.press('Control+=')
        await page.keyboard.press('Control+0')
      } else if (/^Tinte|^Hand/.test(name)) {
        await penOn()
        const box = await canvasBox()
        if (box) {
          for (let stroke = 0; stroke < 12; stroke += 1) await penStroke(box.x + 50 + (stroke % 3) * 30, box.y + 60 + stroke * 18, 150, stroke)
          for (let undo = 0; undo < 5; undo += 1) await page.keyboard.press('Control+z')
          for (let redo = 0; redo < 3; redo += 1) await page.keyboard.press('Control+Shift+z')
          await page.keyboard.press('Control+z')
          await page.mouse.move(box.x + 300, box.y + 300)
          await page.keyboard.down('Control'); await page.mouse.wheel(0, -300); await page.mouse.wheel(0, 200); await page.keyboard.up('Control')
          await page.mouse.wheel(0, 500)
          const lasso = await page.evaluate(() => { const button = [...document.querySelectorAll('button')].find((candidate) => /^Lasso/.test(candidate.title)); button?.click(); return Boolean(button) })
          if (lasso) {
            await sleep(150)
            await page.mouse.move(box.x + 40, box.y + 50); await page.mouse.down()
            for (const [dx, dy] of [[220, 0], [220, 160], [0, 160], [0, 0]]) await page.mouse.move(box.x + 40 + dx, box.y + 50 + dy, { steps: 6 })
            await page.mouse.up()
            await page.keyboard.press('Escape')
            await penOn()
          }
        }
      } else {
        await page.mouse.wheel(0, 1500); await sleep(400); await page.mouse.wheel(0, 2500); await sleep(400)
        await page.keyboard.down('Control'); await page.mouse.wheel(0, -400); await sleep(300); await page.mouse.wheel(0, 400); await page.keyboard.up('Control')
        await page.mouse.wheel(0, -3500); await sleep(300)
      }
      // The final close belongs to closeWorkspace on sample rounds. Do not race a pending save with a second click.
      if (name === 'Tinte 20k' && sampleRound(index)) continue
      if (/^N[oö]tiz|^Hundert/.test(name) || index % 2 === 0) {
        const active = page.locator('.note-tab-main[aria-current="true"]', { hasText: name })
        await page.locator('.note-tab-main[aria-current="true"] + .tab-close').click({ timeout: 6000 })
        await active.waitFor({ state: 'detached', timeout: 15_000 })
      }
    }
    // Let the normal settings and sync cycle run after unmounting the editor.
    if (sampleRound(index)) await closeWorkspace()
    // popups and settings
    for (const name of ['Hand 3', 'Notiz 020']) { await row(name).click({ button: 'right', timeout: 2500 }).catch(() => {}); await sleep(150); await page.keyboard.press('Escape') }
    await page.keyboard.press('Control+,')
    await page.locator('.settings-nav').first().waitFor({ timeout: 6000 }).catch(() => {})
    for (const label of ['Konto & Sync', 'Aussehen']) await page.locator(`.settings-nav button[aria-label="${label}"]`).first().click({ timeout: 2000 }).catch(() => {})
    await page.keyboard.press('Escape')
    // tree refresh: notes appear and vanish on disk (a sync from another device, a file manager)
    for (let file = 0; file < 5; file += 1) fs.writeFileSync(path.join(profile.vault, 'Inbox', `Extern ${index}-${file}.md`), `# Extern ${file}\n\nvon ausserhalb ${Date.now()}\n`)
    await sleep(800)
    for (let file = 0; file < 5; file += 1) fs.rmSync(path.join(profile.vault, 'Inbox', `Extern ${index}-${file}.md`), { force: true })
    // sync cycle
    await page.keyboard.press('Control+,')
    await page.locator('.settings-nav').first().waitFor({ timeout: 6000 }).catch(() => {})
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click({ timeout: 2000 }).catch(() => {})
    if (index === 0) {
      // The first failed sync builds the journal's message index. Exercise it during warm-up:
      // whether the later brief disconnects interrupt a request depends on the machine.
      front.setOnline(false)
      await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click()
      await page.locator('.sync-status-item.is-offline').waitFor({ state: 'attached' })
      front.setOnline(true)
    }
    await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click({ timeout: 2000 }).catch(() => {})
    await sleep(1500)
    await page.keyboard.press('Escape')
    // window hidden / shown, then a suspend with a clock jump of 6 hours and resume
    await mainEval(`(() => { const { BrowserWindow } = process.mainModule.require('electron'); for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed() && window.isVisible()) window.hide() })()`)
    await sleep(1500)
    await mainEval(`(() => { const { BrowserWindow, powerMonitor } = process.mainModule.require('electron'); powerMonitor.emit('suspend'); for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.show() })()`)
    // The network goes away with the lid (the push channel and every connection die) and comes back on resume.
    front.setOnline(false)
    await page.context().setOffline(true).catch(() => {})
    await sleep(1200)
    front.setOnline(true)
    await page.context().setOffline(false).catch(() => {})
    sessionOffsetMs += 6 * 3_600_000
    await page.evaluate((offset) => { if (!window.__realNow) { window.__realNow = Date.now.bind(Date) } Date.now = () => window.__realNow() + offset; window.dispatchEvent(new Event('online')); document.dispatchEvent(new Event('visibilitychange')) }, sessionOffsetMs)
    await mainEval(`process.mainModule.require('electron').powerMonitor.emit('resume')`)
    await sleep(1500)
    await dismissNotices(page)
    log(`round ${index + 1}/${ROUNDS} took ${Math.round((Date.now() - t) / 1000)}s`)
  }

  // ── run ───────────────────────────────────────────────────────────────────
  const PROFILE = process.env.FANOTES_SOAK_PROFILE === '1'
  const topSelf = (profileData, limit = 6) => {
    const nodes = new Map(profileData.nodes.map((node) => [node.id, node]))
    const self = new Map()
    profileData.samples.forEach((id, index) => { const f = nodes.get(id).callFrame; const key = `${f.functionName || '(anon)'} ${f.url.split('/').slice(-1)[0]}:${f.lineNumber}`; self.set(key, (self.get(key) ?? 0) + (profileData.timeDeltas[index] ?? 0) / 1000) })
    return [...self.entries()].filter(([key]) => !/^\(idle\)|^\(program\)|^\(garbage/u.test(key)).sort((a, b) => b[1] - a[1]).slice(0, limit).map(([key, ms]) => `${Math.round(ms)}ms ${key}`)
  }
  const profileStart = async () => { if (!PROFILE) return; await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }); await cdp.send('Profiler.start'); await mainCall('Profiler.enable'); await mainCall('Profiler.setSamplingInterval', { interval: 1000 }); await mainCall('Profiler.start') }
  const profileStop = async () => { if (!PROFILE) return null; const renderer = (await cdp.send('Profiler.stop')).profile; const main = (await mainCall('Profiler.stop')).result.profile; return { renderer: topSelf(renderer), main: topSelf(main) } }
  const snapshotDir = process.env.FANOTES_SOAK_SNAPSHOTS
  const takeSnapshot = async (name) => {
    if (!snapshotDir) return
    fs.mkdirSync(snapshotDir, { recursive: true })
    const file = path.join(snapshotDir, `${name}.heapsnapshot`)
    const stream = fs.createWriteStream(file)
    cdp.on('HeapProfiler.addHeapSnapshotChunk', (event) => stream.write(event.chunk))
    await cdp.send('HeapProfiler.collectGarbage')
    await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
    await new Promise((resolve) => stream.end(resolve))
    cdp.removeAllListeners('HeapProfiler.addHeapSnapshotChunk')
    log(`heap snapshot ${file} ${Math.round(fs.statSync(file).size / 1048576)} MB`)
  }
  await sleep(5000)
  for (const folder of ['Handschrift', 'PDFs', 'Mathe', 'Inbox']) { await reveal(folder) }
  if (PHASES.has('rounds')) {
    await round(0) // warm-up round, not counted
    await waitForEmptyWorkspace()
    await takeSample('warm', { rest: true })
    await latency('warm')
    await takeSnapshot('after-warmup')
    for (let index = 1; index <= ROUNDS; index += 1) {
      await round(index)
      if (sampleRound(index)) {
        await waitForEmptyWorkspace()
        await takeSample(`r${index}`)
        await latency(`r${index}`)
      }
    }
    await takeSnapshot('after-rounds')
  }
  if (PHASES.has('closed')) {
    // A heavy ink note opened, drawn on and closed must leave nothing behind: the heap after a GC returns to where it was.
    const heapNow = async () => { await cdp.send('HeapProfiler.collectGarbage'); await sleep(300); await cdp.send('HeapProfiler.collectGarbage'); return round1((await cdp.send('Runtime.getHeapUsage')).usedSize / 1048576) }
    await reveal('Handschrift')
    // Compare two empty workspaces. A missed close used to leave the note open and report its live board as a leak.
    await closeWorkspace()
    await waitForEmptyWorkspace()
    const baseline = await heapNow()
    const series = []
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await openNote('Tinte 120k')
      await page.locator('.note-tab-main[aria-current="true"]', { hasText: 'Tinte 120k' }).waitFor({ state: 'visible' })
      await penOn()
      const box = await canvasBox()
      if (!box) throw new Error('The heavy ink note has no canvas')
      await penStroke(box.x + 60, box.y + 80, 140, cycle)
      await sleep(300)
      const open = await heapNow()
      await closeWorkspace()
      await waitForEmptyWorkspace()
      await sleep(4000)
      series.push({ cycle, openMb: open, afterCloseMb: await heapNow() })
      log(`closed ${JSON.stringify(series.at(-1))} baseline ${baseline}`)
    }
    result.phases.closed = [{ baselineMb: baseline }, ...series]
  }
  if (PHASES.has('history')) {
    // 85 strokes on a page that already has 4000: the saved undo history lists the page once per step. File growth and the longest renderer task while it saves.
    await reveal('Handschrift')
    const file = path.join(profile.vault, 'Handschrift', 'Tinte 60k.famd')
    const before = fs.statSync(file).size
    await openNote('Tinte 60k')
    await sleep(2500)
    await penOn()
    const box = await canvasBox()
    await page.evaluate(pauseMeter)
    await page.evaluate(() => { window.__tasks = []; window.__onPause((entry) => { window.__tasks.push(Math.round(entry.duration)) }) })
    for (let stroke = 0; stroke < 85; stroke += 1) await penStroke(box.x + 40 + (stroke % 4) * 150, box.y + 30 + Math.floor(stroke / 4) * 14, 110, stroke)
    await until(() => fs.statSync(file).size !== before, 'the page was saved', 60_000, 500)
    await sleep(8000)
    const tasks = await page.evaluate(() => window.__tasks.slice())
    result.phases.history = [{ strokesAdded: 85, fileKbBefore: Math.round(before / 1024), fileKbAfter: Math.round(fs.statSync(file).size / 1024), growthKb: Math.round((fs.statSync(file).size - before) / 1024), longTasks: tasks.length, longestTaskMs: Math.max(0, ...tasks) }]
    log(`history ${JSON.stringify(result.phases.history[0])}`)
    await closeActiveTab()
  }
  if (PHASES.has('stroke')) {
    // One note open for hours: STROKES strokes with autosave, sampled every 10 %.
    await reveal('Handschrift')
    await openNote('Soak Stift')
    await penOn()
    const box = await canvasBox()
    const series = []
    const mainLoop = (await mainEval(`(() => { globalThis.__cpu0 = process.cpuUsage(); return Date.now() })()`))
    let lastMark = Date.now()
    const BATCH = Math.max(10, Math.round(STROKES / 10))
    await profileStart()
    for (let done = 0; done < STROKES; done += 1) {
      const column = done % 4
      const rowIndex = Math.floor(done / 4) % 40
      await page.evaluate(() => { window.__lat.stroke.length = 0 })
      await penStroke(box.x + 40 + column * 150, box.y + 30 + rowIndex * 14, 110, done)
      if ((done + 1) % BATCH === 0) {
        await sleep(300)
        const strokeMs = await page.evaluate(() => window.__lat.stroke.slice())
        const cpu = await mainEval(`(() => { const value = process.cpuUsage(globalThis.__cpu0); globalThis.__cpu0 = process.cpuUsage(); return Math.round((value.user + value.system) / 1000) })()`)
        const file = path.join(profile.vault, 'Handschrift', 'Soak Stift.famd')
        const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize
        series.push({ strokes: done + 1, strokeToPaintMs: round1(median(strokeMs)), mainCpuMsPerBatch: cpu, secondsPerBatch: round1((Date.now() - lastMark) / 1000), fileKb: Math.round(fs.statSync(file).size / 1024), rendererHeapMb: round1(heap / 1048576) })
        const prof = await profileStop()
        if (prof) { series.at(-1).profile = prof; log(`strokes profile main: ${prof.main.join(' | ')}`); log(`strokes profile renderer: ${prof.renderer.join(' | ')}`); await profileStart() }
        lastMark = Date.now()
        log(`strokes ${JSON.stringify({ ...series.at(-1), profile: undefined })}`)
      }
    }
    await sleep(2000)
    result.phases.stroke = series
    await closeActiveTab()
  }
  if (PHASES.has('typing')) {
    await reveal('Inbox')
    await openNote('Soak Tippen')
    await page.locator('.cm-content').first().waitFor({ timeout: 30_000 })
    await editable()
    await page.locator('.cm-content').first().click({ timeout: 15_000 })
    await page.keyboard.press('Control+End')
    const series = []
    const BATCH = Math.max(200, Math.round(TYPING / 10))
    const sentence = 'Das ist ein langer Satz, der immer weiter geschrieben wird, Wort fuer Wort und Zeichen fuer Zeichen. '
    let typed = 0
    let lastMark = Date.now()
    await mainEval(`globalThis.__cpu0 = process.cpuUsage(); 1`)
    while (typed < TYPING) {
      await page.evaluate(() => { window.__lat.key.length = 0 })
      await page.keyboard.type(sentence.repeat(Math.ceil(BATCH / sentence.length)).slice(0, BATCH), { delay: 0 })
      typed += BATCH
      await page.keyboard.press('Enter')
      await sleep(300)
      const keyMs = await page.evaluate(() => window.__lat.key.slice(-60))
      const cpu = await mainEval(`(() => { const value = process.cpuUsage(globalThis.__cpu0); globalThis.__cpu0 = process.cpuUsage(); return Math.round((value.user + value.system) / 1000) })()`)
      const heap = (await cdp.send('Runtime.getHeapUsage')).usedSize
      series.push({ chars: typed, keyToPaintMs: round1(median(keyMs)), mainCpuMsPerBatch: cpu, secondsPerBatch: round1((Date.now() - lastMark) / 1000), rendererHeapMb: round1(heap / 1048576) })
      lastMark = Date.now()
      log(`typing ${JSON.stringify(series.at(-1))}`)
    }
    result.phases.typing = series
  }
  await takeSample('end')
  if (process.env.FANOTES_SOAK_OUT) fs.writeFileSync(process.env.FANOTES_SOAK_OUT, JSON.stringify(result, null, 1))
  const { report, check } = await import('./lib/soak-report.mjs')
  console.log(report(result))
  clearTimeout(watchdog)
  if (ASSERT) {
    const failures = check(result)
    if (failures.length) { console.error(`soak long session: FAILED\n - ${failures.join('\n - ')}`); await finish(1) }
    console.log('soak long session: ok')
  }
  await finish(0)
} catch (error) {
  console.error('soak long session: error', error)
  if (process.env.FANOTES_SOAK_OUT) fs.writeFileSync(process.env.FANOTES_SOAK_OUT, JSON.stringify(result, null, 1))
  await finish(1)
}
