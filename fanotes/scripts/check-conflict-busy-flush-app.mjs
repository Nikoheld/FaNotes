// Real app (Electron under Xvfb, temp profile, synthetic vault) against fanotes-site run locally, with a second device
// played by a sync engine in this process: a .fanote note in conflict is open in pen mode with everything saved, and
// the user keeps the other device's version on the conflicts page (owner report 2026-12-09: "„…/Aufgaben.fanote“ ist
// gerade geöffnet und noch nicht gespeichert"). Expected: the resolution goes through without that message; the
// archive holds exactly the chosen version; the open note shows it; the open drawing board never writes the replaced
// ink back (after the idle pack the archive still holds the chosen version).
// Not in CI by default (needs Xvfb, a vite build and playwright-core):
//   npx vite build && PLAYWRIGHT_CORE=…/playwright-core/index.mjs xvfb-run -a node scripts/check-conflict-busy-flush-app.mjs
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import { createServer } from 'vite'
import { SYNC_HOST, connect, createProfile, createReporter, describeApp, dismissNotices, electronBinary, launch, quit, root, routeSyncTo, sleep, startSite, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) { console.log(`conflict busy flush (electron): skipped (${skipReason})`); process.exit(0) }
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { console.log('conflict busy flush (electron): skipped (no playwright-core)'); process.exit(0) }

const store = require('../electron/fanote-store.cjs')
const famd = require('../electron/famd.cjs')
const { ok, failed } = createReporter()
/** CONFLICT_PART=late: the three rounds with the copy open, `rest`: all others. */
const part = process.env.CONFLICT_PART || ''
const PASSWORD = 'correct horse battery staple'
const ACCOUNT = 'conflict.busy'
const at = '2026-12-01T08:00:00.000Z'
const NOTE = 'Mathematik/Ähnlichkeit/Aufgaben.fanote'
process.env.FANOTES_FANOTE_TEST_TIMINGS = JSON.stringify({ tickMs: 250, idleMs: 1_500, previewIdleMs: 1_000, previewRetryMs: 2_000, closeCleanAfterMs: 600_000 })
process.env.FANOTES_FANOTE_MIGRATION = '1'
process.env.FANOTES_TEST_INK_WRITES = '1'

const base = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'conflict-busy-e2e-'))
const site = await startSite(base)
const profile = createProfile('conflict-busy-', { experimentalFanoteFormat: true, syncVaultEnabled: true, syncDeviceName: 'Laptop' })
const line = (id, y) => ({
  id, color: '#2a9d8f', baseWidth: 6, pressureEnabled: false, brush: 'fineliner', purpose: 'handwriting',
  points: Array.from({ length: 20 }, (_, k) => ({ x: 0.1 + 0.5 * k / 19, y, t: k * 8, pressure: 0.5 })),
})
const archive = async (text, strokes, modified = at) => (await store.core.writeFanote({
  kind: 'famd', title: 'Aufgaben', created: at, modified, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
  entries: {
    'note.famd': new TextEncoder().encode(famd.serializeFamd(text, { ...famd.emptyFamdPayload(at), paperStyle: 'plain', textFields: [], ink: { schemaVersion: 1, title: 'Aufgaben', paperStyle: 'plain', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: modified, strokes } })),
    'preview.pdf': store.placeholderPreviewPdf(),
  },
  preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
})).bytes
const target = path.join(profile.vault, ...NOTE.split('/'))
fs.mkdirSync(path.dirname(target), { recursive: true })
fs.writeFileSync(target, await archive('# Aufgaben\n\nBasis\n', [line('basis', 0.12)]))
const readArchive = async (file) => {
  const read = await store.readFanoteFile(file)
  const parsed = famd.parseFamd(new TextDecoder().decode(await read.archive.read('note.famd')))
  const ink = typeof parsed.payload?.ink === 'string' ? JSON.parse(parsed.payload.ink) : parsed.payload?.ink
  // The first stroke on a page adds its ink anchor to the text; that is no change of the text.
  return { text: parsed.markdown.replace(/\n?<!-- fanotes-ink:[^>]*-->/gu, '').trim(), strokes: (ink?.strokes ?? []).length }
}
const copies = () => fs.readdirSync(path.dirname(target)).filter((name) => name.includes('(Konflikt'))
/** Anything beside the archive: a removed copy written again, or a stray legacy file. */
const strays = () => fs.readdirSync(path.dirname(target)).filter((name) => name !== 'Aufgaben.fanote')

// The tablet: the app's own sync engine in this process, on an in-memory vault.
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined, fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const vite = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const tabletFiles = new Map()
const tabletState = new Map()
const tabletSecrets = { value: null }
let clock = 1_700_000_000_000
const tablet = new SyncEngine(new SyncApi(site.origin))
tablet.attach({
  async vaultId() { return 'vault-tablet' },
  async scan() { return [...tabletFiles].map(([file, entry]) => ({ path: file, size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs })) },
  async read(file) { if (!tabletFiles.has(file)) throw new Error(`missing ${file}`); return tabletFiles.get(file).bytes },
  async write(file, bytes, mtimeMs) { clock += 1000; tabletFiles.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path: file, size: bytes.byteLength, mtimeMs: tabletFiles.get(file).mtimeMs } },
  async remove(file) { tabletFiles.delete(file) },
  async readState(id) { return tabletState.get(id) ?? null },
  async writeState(id, json) { if (json === null) tabletState.delete(id); else tabletState.set(id, json) },
  async readSecrets() { return tabletSecrets.value },
  async writeSecrets(json) { tabletSecrets.value = json },
}, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1' })

const signIn = async (page) => {
  await page.locator('.sync-mode-switch button', { hasText: 'Konto erstellen' }).click()
  const form = page.locator('form.sync-form').first()
  await form.locator('input[type=text]').first().fill(ACCOUNT)
  await form.locator('input[type=password]').first().fill(PASSWORD)
  await form.locator('input[type=password]').nth(1).fill(PASSWORD)
  await form.locator('button[type=submit]').click()
}
const openSettings = async (page, section = 'Konto & Sync') => {
  if (!(await page.locator('.settings-nav').count())) {
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => undefined)
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
  }
  await page.locator(`.settings-nav nav button[aria-label^="${section}"]`).first().click()
  await sleep(400)
}
const closeSettings = async (page) => { await page.locator('.settings-modal button[aria-label="Schließen"]').first().click({ timeout: 5000 }).catch(() => undefined); await page.locator('.settings-nav').waitFor({ state: 'detached', timeout: 5000 }).catch(() => undefined); await sleep(300) }
const syncNow = async (page) => {
  await openSettings(page)
  await page.locator('button', { hasText: 'Jetzt synchronisieren' }).first().click()
  await sleep(2500)
  await closeSettings(page)
}
const drawOn = async (page, yFraction) => {
  const cdp = await page.context().newCDPSession(page)
  const box = await page.evaluate(() => { const r = document.querySelector('.paper-view .lw-tablet-canvas-committed').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } })
  const points = Array.from({ length: 24 }, (_, k) => ({ x: box.x + box.w * (0.1 + 0.5 * k / 23), y: box.y + box.h * yFraction }))
  const common = { button: 'left', pointerType: 'pen', force: 0.5 }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points[0].x, y: points[0].y, pointerType: 'pen' })
  await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points[0].x, y: points[0].y, buttons: 1, clickCount: 1, ...common })
  for (const point of points.slice(1)) { await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, buttons: 1, ...common }); await sleep(16) }
  await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.at(-1).x, y: points.at(-1).y, buttons: 0, clickCount: 1, ...common })
  await sleep(500)
}
/**
 * Dismisses the notices of earlier resolutions. They stay on the conflicts page until dismissed; a stale "gilt jetzt"
 * notice of an earlier round would otherwise be taken for the result of the next one (seen on CI: the checks then ran
 * before that resolution had finished).
 */
const clearConflictNotices = async (page) => {
  for (let index = 0; index < 10; index += 1) {
    const dismiss = page.locator('.conflict-notice button', { hasText: 'Ausblenden' }).first()
    if (!await dismiss.count()) return
    await dismiss.click().catch(() => undefined)
    await sleep(150)
  }
  throw new Error('old conflict notices could not be dismissed')
}
const openNoteInPenMode = async (page, name = /^\s*Aufgaben\s*$/u) => {
  const row = page.locator('.file-tree__row:not([data-kind="folder"])').filter({ hasText: name }).first()
  for (const folder of ['Mathematik', 'Ähnlichkeit']) {
    if (await row.isVisible().catch(() => false)) break
    const folderRow = page.locator('.file-tree__row[data-kind="folder"]', { hasText: folder }).first()
    if (folder === 'Ähnlichkeit' || !(await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Ähnlichkeit' }).first().isVisible().catch(() => false))) await folderRow.click()
    await sleep(500)
  }
  await row.click({ timeout: 10_000 })
  await page.waitForFunction(() => document.querySelector('.paper-view .unified-paper canvas'), null, { timeout: 60_000 })
  await sleep(2500)
  if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) {
    await page.keyboard.press('Control+d')
    await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 })
    await sleep(700)
  }
}
/** For a stroke that does not arrive: what the board, the working copies and the saves say. */
const whereIsIt = async (page) => {
  const working = []
  const walk = (dir, depth) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, entry.name)
      if (entry.isDirectory() && depth < 9) walk(at, depth + 1)
      else if (entry.name === 'session.json') try {
        const session = JSON.parse(fs.readFileSync(at, 'utf8'))
        const ink = famd.parseFamd(fs.readFileSync(path.join(dir, 'entries', 'note.famd'), 'utf8')).payload?.ink
        working.push({ note: path.basename(session.archivePath), dirty: session.dirty, strokes: ((typeof ink === 'string' ? JSON.parse(ink) : ink)?.strokes ?? []).length })
      } catch { /* being written, or a note without ink */ }
    }
  }
  try { walk(profile.configHome, 0) } catch { /* a folder just went */ }
  const seen = await page.evaluate(() => ({
    board: window.__beautifyStrokes?.().length ?? null, drops: window.__inkDropTrace?.slice(-5), saves: window.__inkSaveTrace?.slice(-5), downs: window.__penDowns?.slice(-3),
    pen: Boolean(document.querySelector('canvas.lw-tablet-canvas-live.is-input-active')), notices: [...document.querySelectorAll('.toast, .lw-draw-notice')].map((node) => node.textContent),
  })).catch((error) => String(error))
  console.log(`diagnostics: where the stroke is: ${JSON.stringify({ working, ...seen })}`)
}
const shownText = (page) => page.evaluate(() => document.querySelector('.paper-view')?.innerText ?? document.body.innerText)

let app = null
let browser = null
try {
  app = launch(profile)
  const connected = await connect(app)
  browser = connected.browser
  const page = connected.page
  await routeSyncTo(page, site)
  // A slow network for the copy's delete: the resolution has written the chosen version and waits there.
  let slowDeleteMs = 0
  await page.context().route((url) => url.hostname === SYNC_HOST, async (route) => {
    if (slowDeleteMs && route.request().method() === 'DELETE') await sleep(slowDeleteMs)
    await route.fallback()
  })
  await dismissNotices(page)
  await page.evaluate(() => {
    Object.assign(window, { __beautifyTest: true, __inkDropTrace: [], __inkSaveTrace: [], __penDowns: [] })
    window.addEventListener('pointerdown', (event) => window.__penDowns.push(`${event.pointerType} on ${event.target.tagName} ${String(event.target.className?.baseVal ?? event.target.className).slice(0, 80)}`), true)
  })
  await openSettings(page)
  await signIn(page)
  ok('the laptop is signed in', await until(async () => (await page.locator('#settings-sync-account .sync-account-name').first().innerText({ timeout: 2000 }).catch(() => null)) === ACCOUNT, 'account', 90_000).then(() => true, () => false))
  const toggle = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]').first()
  if ((await toggle.getAttribute('aria-checked').catch(() => 'true')) !== 'true') { await toggle.click(); await sleep(800) }
  await closeSettings(page)

  // The tablet gets the note.
  await tablet.start()
  await tablet.login(ACCOUNT, PASSWORD)
  let received = false
  for (let attempt = 0; attempt < 5 && !received; attempt += 1) {
    await syncNow(page)
    await tablet.syncNow('manual')
    received = tabletFiles.has(NOTE)
  }
  ok('the tablet received the note', received, [...tabletFiles.keys()].join(','))

  /**
   * One conflict: the tablet and the laptop change the same line; the laptop's version becomes the conflict copy.
   * `openCopy`: the copy is the note open in pen mode (else the note itself). The user keeps the copy's version.
   * `inPicture`: the stroke is drawn while the app, whose window has no focus here, makes the picture of the note for its file.
   * `latePage`: the page of the chosen version takes 7 s to read, and the stroke is drawn before it is there.
   */
  const round = async (label, openCopy, { latePage = false, inPicture = false } = {}) => {
    const treeMarks = ['hold-tree', 'held-tree'].map((name) => `${profile.dialogs}.${name}`)
    const slowReads = path.join(profile.configHome, 'ink-writes.json')
    // Both devices hold the laptop's latest version first (the previous round's stroke is uploaded and pulled).
    for (let index = 0; index < 4; index += 1) { await page.keyboard.press('Control+w'); await sleep(300) }
    await sleep(2500)
    await syncNow(page)
    await tablet.syncNow('manual')
    tabletFiles.set(NOTE, { bytes: await archive(`# Aufgaben\n\nTablet ${label}\n`, [line('basis', 0.12), line('t1', 0.4), line('t2', 0.65)], '2026-12-01T09:00:00.000Z'), mtimeMs: (clock += 1000) })
    await tablet.syncNow('manual')
    fs.writeFileSync(target, await archive(`# Aufgaben\n\nLaptop ${label}\n`, [line('basis', 0.12), line('l1', 0.3)], '2026-12-01T09:01:00.000Z'))
    for (let attempt = 0; attempt < 4 && !copies().length; attempt += 1) await syncNow(page)
    ok(`${label}: a conflict copy exists on the laptop`, copies().length === 1, fs.readdirSync(path.dirname(target)).join(','))
    const copyPath = path.join(path.dirname(target), copies()[0] ?? 'missing')
    const chosen = await readArchive(copyPath).catch(() => null)
    ok(`${label}: the two versions differ`, Boolean(chosen) && JSON.stringify(chosen) !== JSON.stringify(await readArchive(target)))

    await openNoteInPenMode(page, openCopy ? /Konflikt/u : undefined)
    await sleep(2500)
    ok(`${label}: the drawing board is open on the ${openCopy ? 'copy' : 'note'}`, await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))))
    await openSettings(page, 'Konflikte')
    await clearConflictNotices(page)
    await page.locator('.conflict-list button', { hasText: 'Aufgaben' }).first().click({ timeout: 30_000 })
    await page.locator('.conflict-version.is-copy .conflict-keep').first().click({ timeout: 30_000 })
    if (latePage) {
      fs.writeFileSync(slowReads, JSON.stringify({ companion: 7000, read: 7000, of: 'Aufgaben.famd' }))
      // The list of notes comes after the note has opened, and with it the change of the resolution asks for the page once more.
      fs.writeFileSync(treeMarks[0], '1')
    }
    await page.locator('.conflict-confirm .primary-button').first().click()
    const notice = await until(async () => {
      const text = await page.locator('.conflict-notice').allInnerTexts().catch(() => [])
      return text.find((entry) => /gilt jetzt|nicht gelöst|geändert/u.test(entry)) ?? null
    }, 'resolution notice', latePage ? 40_000 : 90_000).catch(() => null)
    if (latePage) for (const mark of treeMarks) fs.rmSync(mark, { force: true })
    ok(`${label}: no "not saved" refusal; the resolution reports success`, Boolean(notice) && /gilt jetzt auf allen Geräten/u.test(notice), notice ?? 'no notice')
    await page.locator('.conflict-notice button', { hasText: 'Ausblenden' }).first().click().catch(() => undefined)
    ok(`${label}: the conflict copy is gone`, copies().length === 0, copies().join(','))
    ok(`${label}: the archive holds exactly the chosen version`, JSON.stringify(await readArchive(target)) === JSON.stringify(chosen), JSON.stringify(await readArchive(target)))
    await closeSettings(page)

    // The open tab shows the chosen version (the copy's tab moved to the note), and the board never writes the replaced ink back.
    ok(`${label}: the open note shows the chosen text`, await until(async () => (await shownText(page)).includes(chosen.text.split('\n').at(-1)) || null, 'reloaded text', 20_000).then(() => true, () => false))
    if (inPicture) await page.evaluate(() => {
      window.__pictures = 0
      const held = new Promise((resolve) => { window.__letGo = () => { delete document.fonts.ready; resolve() } })
      Object.defineProperty(document.fonts, 'ready', { configurable: true, get: () => { window.__pictures += 1; return held } })
    })
    if (!latePage) await sleep(4000)
    if (!latePage) ok(`${label}: after the idle pack the archive still holds the chosen version`, JSON.stringify(await readArchive(target)) === JSON.stringify(chosen), JSON.stringify(await readArchive(target)))

    if (latePage) await page.waitForFunction(() => document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'), null, { timeout: 15_000 }).catch(() => undefined)
    if (inPicture) ok(`${label}: the picture of the note is being made when the stroke comes`, await until(() => page.evaluate(() => window.__pictures > 0), 'picture', 30_000).then(() => true, () => false))
    console.log(`${label}: the window ${await page.evaluate(() => document.hasFocus()) ? 'has' : 'does not have'} the focus when the stroke comes`)
    // A stroke drawn after the resolution lands in the note's archive, on top of the chosen ink, and nowhere else.
    if (!await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))) await openNoteInPenMode(page)
    await drawOn(page, 0.5)
    if (inPicture) await page.evaluate(() => window.__letGo())
    const drawn = await until(async () => { const note = await readArchive(target); return note.strokes === chosen.strokes + 1 ? note : null }, 'new stroke packed', 30_000).catch(() => null)
    if (!drawn) await whereIsIt(page)
    if (latePage) fs.rmSync(slowReads, { force: true })
    ok(`${label}: a stroke drawn after the resolution reaches the archive, on top of the chosen ink`, Boolean(drawn) && drawn.text === chosen.text, JSON.stringify(await readArchive(target)))
    ok(`${label}: no file beside the note (the removed copy is not written again)`, strays().length === 0, strays().join(','))
    return chosen
  }

  part: {
  if (part !== 'rest') await round('copy-open', true)
  if (part !== 'rest') await round('late-page', true, { latePage: true })
  if (part !== 'rest') await round('in-picture', true, { inPicture: true })
  if (part === 'late') break part

  /** Starts a resolution with a slow copy delete and runs `during` while it waits; returns the chosen version. */
  const slowRound = async (label, { openCopy, pen, keep, during, before }) => {
    for (let index = 0; index < 4; index += 1) { await page.keyboard.press('Control+w'); await sleep(300) }
    await sleep(2500)
    await syncNow(page)
    await tablet.syncNow('manual')
    tabletFiles.set(NOTE, { bytes: await archive(`# Aufgaben\n\nTablet ${label}\n`, [line('basis', 0.12), line('t1', 0.4), line('t2', 0.65)], '2026-12-01T09:00:00.000Z'), mtimeMs: (clock += 1000) })
    await tablet.syncNow('manual')
    fs.writeFileSync(target, await archive(`# Aufgaben\n\nLaptop ${label}\n`, [line('basis', 0.12), line('l1', 0.3)], '2026-12-01T09:01:00.000Z'))
    for (let attempt = 0; attempt < 4 && !copies().length; attempt += 1) await syncNow(page)
    ok(`${label}: a conflict copy exists`, copies().length === 1, fs.readdirSync(path.dirname(target)).join(','))
    const copyPath = path.join(path.dirname(target), copies()[0] ?? 'missing')
    const chosen = keep === 'copy' ? await readArchive(copyPath) : await readArchive(target)
    if (pen) await openNoteInPenMode(page, openCopy ? /Konflikt/u : undefined)
    else {
      await openNoteInPenMode(page, openCopy ? /Konflikt/u : undefined)
      await page.keyboard.press('Control+d')
      await sleep(1000)
    }
    await sleep(2000)
    await openSettings(page, 'Konflikte')
    await clearConflictNotices(page)
    await page.locator('.conflict-list button', { hasText: 'Aufgaben' }).first().click({ timeout: 30_000 })
    await page.locator(`.conflict-version.is-${keep} .conflict-keep`).first().click({ timeout: 30_000 })
    slowDeleteMs = 12_000
    await before?.()
    await page.locator('.conflict-confirm .primary-button').first().click()
    await closeSettings(page)
    await during(chosen)
    const done = await until(() => copies().length === 0 || null, 'copy removed', before ? 40_000 : 90_000).then(() => true, () => false)
    slowDeleteMs = 0
    ok(`${label}: the resolution finished`, done, copies().join(','))
    await sleep(6000)
    return chosen
  }

  // 1. Keep the copy while the board is open on the note: a stroke drawn after the chosen version was written, while
  //    the copy's delete waits on the network, must not bring the replaced ink back.
  {
    let drawnWhileWaiting = false
    const chosen = await slowRound('board-race', {
      openCopy: false, pen: true, keep: 'copy',
      during: async (version) => {
        await until(async () => (JSON.stringify(await readArchive(target)) === JSON.stringify(version)) || null, 'chosen written', 60_000).catch(() => null)
        await sleep(500)
        const active = await page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active')))
        if (active) { await drawOn(page, 0.75); drawnWhileWaiting = true }
      },
    })
    const final = await readArchive(target)
    ok('board-race: the archive holds the chosen text and the chosen ink (plus at most the new stroke), never the replaced ink', final.text === chosen.text && (final.strokes === chosen.strokes || final.strokes === chosen.strokes + 1), `${JSON.stringify(final)} vs ${JSON.stringify(chosen)} (drawn while waiting: ${drawnWhileWaiting})`)
    ok('board-race: nothing beside the note', strays().length === 0, strays().join(','))
    ok('board-race: the board is open again on the note', await until(() => page.evaluate(() => Boolean(document.querySelector('.unified-paper canvas.lw-tablet-canvas-live.is-input-active'))) || null, 'board back', 15_000).then(() => true, () => false))
  }

  // 2. Keep mine while the copy is open in text mode: typing into it during the run is not lost and does not bring the
  //    removed copy back.
  {
    let typedShown = false
    await slowRound('copy-typing', {
      openCopy: true, pen: false, keep: 'original',
      during: async () => {
        await sleep(1500)
        await page.locator('.cm-content').first().click({ timeout: 5000 }).catch(() => undefined)
        await page.keyboard.press('Control+End')
        await page.keyboard.type(' TIPPTEXT', { delay: 30 })
        typedShown = await page.evaluate(() => [...document.querySelectorAll('.cm-content')].some((node) => node.textContent?.includes('TIPPTEXT')))
      },
    })
    const onDisk = await Promise.all(fs.readdirSync(path.dirname(target)).filter((name) => name.endsWith('.fanote')).map((name) => readArchive(path.join(path.dirname(target), name)).then((note) => note.text.includes('TIPPTEXT'), () => false)))
    ok('copy-typing: typed text is either refused by a read-only tab or kept on disk', !typedShown || onDisk.some(Boolean), `typed shown: ${typedShown}, on disk: ${onDisk}`)
    ok('copy-typing: the removed copy is not written again', strays().length === 0, strays().join(','))
  }
  // 3. Ctrl+S on a locked tab: the message says the conflict is being resolved (not "changed outside FaNotes").
  {
    let toasts = []
    await slowRound('locked-save', {
      openCopy: false, pen: false, keep: 'original',
      during: async () => {
        await sleep(1500)
        await page.locator('.cm-content').first().click({ timeout: 5000 }).catch(() => undefined)
        for (const close of await page.locator('.toast-stack button[aria-label="Meldung schließen"]').all()) await close.click().catch(() => undefined)
        await page.keyboard.press('Control+s')
        await sleep(500)
        toasts = await page.locator('.toast-stack .toast').allInnerTexts().catch(() => [])
        toasts.push(`banners: ${(await page.locator('.external-banner').allInnerTexts().catch(() => [])).join(' / ').replace(/\s+/gu, ' ')}`)
      },
    })
    ok('locked-save: Ctrl+S during a resolution says the conflict is being resolved', toasts.some((text) => /Konflikt wird gerade aufgelöst/u.test(text)), toasts.join(' | '))
    ok('locked-save: it does not claim an outside change', !toasts.some((text) => /ausserhalb von FaNotes/u.test(text)), toasts.join(' | '))
  }

  // 4. A window that gets no animation frames (minimized, hidden: background throttling) must not hang the lock.
  {
    await slowRound('no-frames', {
      openCopy: false, pen: false, keep: 'original',
      before: async () => { await page.evaluate(() => { window.__rafOriginal = window.requestAnimationFrame; window.requestAnimationFrame = () => 0 }) },
      during: async () => { await sleep(500) },
    })
    await page.evaluate(() => { if (window.__rafOriginal) window.requestAnimationFrame = window.__rafOriginal }).catch(() => undefined)
    ok('no-frames: the resolution finished although no animation frame ever fired (see the "resolution finished" check above)', copies().length === 0, copies().join(','))
    ok('no-frames: the tab is writable again afterwards', await until(() => page.evaluate(() => document.querySelector('.cm-content')?.getAttribute('contenteditable') === 'true') || null, 'editable', 15_000).then(() => true, () => false))
  }
  const chosen = await round('note-open', false)

  // Undo takes the stroke back and redo returns it; both are saved.
  await page.keyboard.press('Control+z')
  ok('undo removes that stroke, and the removal is saved', await until(async () => ((await readArchive(target)).strokes === chosen.strokes) || null, 'undo packed', 30_000).then(() => true, () => false), JSON.stringify(await readArchive(target)))
  await page.keyboard.press('Control+y')
  ok('redo brings it back', await until(async () => ((await readArchive(target)).strokes === chosen.strokes + 1) || null, 'redo packed', 30_000).then(() => true, () => false), JSON.stringify(await readArchive(target)))
  await page.keyboard.press('Control+w')
  await sleep(4000)
  const closed = await readArchive(target)
  ok('after closing the tab the archive holds the chosen ink plus the stroke', closed.strokes === chosen.strokes + 1 && closed.text === chosen.text, JSON.stringify(closed))
  await quit(app, page)
  await stop(app, browser)
  app = launch(profile)
  const again = await connect(app)
  browser = again.browser
  await sleep(3000)
  const restarted = await readArchive(target)
  ok('after a restart the stroke is still there', restarted.strokes === chosen.strokes + 1 && restarted.text === chosen.text, JSON.stringify(restarted))
  ok('and nothing beside the note', strays().length === 0, strays().join(','))
  }
} catch (error) {
  ok('check ran', false, error?.stack || error)
} finally {
  tablet.dispose()
  if (app) await stop(app, browser).catch(() => {})
  await vite.close().catch(() => {})
  await site.stop().catch(() => {})
  profile.dispose()
  fs.rmSync(base, { recursive: true, force: true })
}
if (failed()) { console.error(`${failed()} check(s) failed`); process.exit(1) }
console.log('check-conflict-busy-flush-app: ok')
