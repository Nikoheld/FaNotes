// "It freezes while it syncs" with big handwritten notes: what judging, merging and packing them costs the window.
// Real Electron under Xvfb with a temp profile, signed in to the real fanotes-site/server.mjs on a spare local port
// (never production); a second device (the sync engine in this process) owns the same notes. Once with `.famd` files
// and once with `.fanote` archives:
//   download       the notes arrive in an empty vault
//   upload+typing  every note got a stroke here, while the user types into a small note the whole time
//   apply+typing   every note got a stroke on the other device, typing goes on
//   merge          both devices added a stroke to the same note: one note with both strokes, no conflict copy (a note
//                  too big for a stored common version, above 6 MB, is kept twice instead)
//   conflict       both changed the same line: the other version keeps the name, this device's is kept beside it
// Recorded per phase: the window's pauses of 50 ms or more (lib/window-pauses.mjs), and the slowest key press.
// Checked besides the times: every stroke of both devices, every typed character, no conflict copy after the merge.
//   SYNC_INK_POINTS=30000,120000,300000  note sizes (default 120000)
//   SYNC_INK_KINDS=famd,fanote           which formats
//   SYNC_INK_CPU=4                       CPU throttle of the window (CDP); times are reported, not asserted
//   SYNC_INK_BASELINE=1                  report only
//   SYNC_INK_OPEN=1                      also opens the biggest note and writes in it (no limit: that is the editor)
//   SYNC_INK_PROFILE=<dir>               one .cpuprofile of the window per phase
// Needs `vite build` (dist/), xvfb-run, openssl and playwright-core (PLAYWRIGHT_CORE).
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { createServer } from 'vite'
import { connect, createProfile, dismissNotices, electronBinary, launch, openFile, root, sleep, startSite, startSyncFront, stop, until } from './lib/desktop-flow.mjs'
import { pauseMeter } from './lib/window-pauses.mjs'

const has = (command) => Boolean(spawnSync('sh', ['-c', `command -v ${command}`], { encoding: 'utf8' }).stdout.trim())
const skip = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1' : !has('xvfb-run') ? 'no xvfb-run' : !has('openssl') ? 'no openssl' : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)' : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skip) { console.log(`sync ink stalls: skipped (${skip})`); process.exit(77) }

const CPU = Number(process.env.SYNC_INK_CPU) || 1
const baseline = process.env.SYNC_INK_BASELINE === '1' || CPU > 1
const SIZES = (process.env.SYNC_INK_POINTS || '120000').split(',').map(Number)
const KINDS = (process.env.SYNC_INK_KINDS || 'famd,fanote').split(',')
const PROFILE = process.env.SYNC_INK_PROFILE || ''
/** A CI runner is slower than a PC; before the judging left the window, one 120,000 point note took 400 to 4,000 ms here. */
const MAX_TASK_MS = Number(process.env.SYNC_INK_MAX_TASK_MS || 200)
const PASSWORD = 'korrektes pferd batterie'
const AT = '2026-11-01T08:00:00.000Z'
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')

globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined,
  fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
process.env.FANOTES_FANOTE_MIGRATION = '1'
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')

// ── Synthetic notes ──
const POINTS_PER_STROKE = 60
let strokeSeed = 1
const makeStroke = (tag) => {
  const seed = strokeSeed++
  const random = (n) => { const value = Math.sin(seed * 12.9898 + n * 78.233) * 43758.5453; return value - Math.floor(value) }
  const x0 = 0.05 + random(1) * 0.8
  const y0 = 0.02 + random(2) * 0.95
  return {
    id: `${tag}-${seed}`, color: '#1d3557', baseWidth: 3, pressureEnabled: true, brush: 'fineliner', purpose: 'handwriting',
    points: Array.from({ length: POINTS_PER_STROKE }, (_, k) => ({ x: x0 + Math.sin(k / 7 + seed) * 0.01 + k * 0.0012, y: y0 + Math.cos(k / 5) * 0.006 + random(k) * 0.0004, t: k * 8.333, pressure: 0.3 + random(k + 100) * 0.5, tiltX: Math.round(random(k + 200) * 40 - 20), tiltY: Math.round(random(k + 300) * 30), pointerType: 'pen' })),
  }
}
const makeNote = (title, points) => ({
  title,
  text: `# ${title}\n\nZeile eins\n\nZeile zwei`,
  ink: { schemaVersion: 1, title, paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT, updatedAt: AT, strokes: Array.from({ length: Math.round(points / POINTS_PER_STROKE) }, () => makeStroke('basis')) },
})
const famdBytes = (note, at) => new TextEncoder().encode(famd.serializeFamd(note.text, {
  schema: 'fanotes-famd-v1', updatedAt: at, ink: { ...note.ink, updatedAt: at }, worksheets: [], paperStyle: 'lines',
  // Notes written before the statistics moved out of the file carry them: sync leaves them out of what it sends.
  pageStats: { createdAt: AT, modifiedAt: at, openCount: 3, editMs: 60_000 },
}, 'v2'))
const bytesOf = async (kind, note) => {
  const at = new Date().toISOString()
  if (kind === 'famd') return famdBytes(note, at)
  const written = await store.core.writeFanote({
    kind: 'famd', title: note.title, created: AT, modified: at, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' },
    entries: { 'note.famd': famdBytes(note, at), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE },
  })
  return new Uint8Array(written.bytes)
}
const readNote = async (kind, file) => {
  const bytes = kind === 'famd' ? fs.readFileSync(file) : Buffer.from(await (await store.readFanoteFile(file)).archive.read('note.famd'))
  const parsed = famd.parseFamd(bytes.toString('utf8'))
  return { text: parsed.markdown, tags: (parsed.payload?.ink?.strokes ?? []).map((stroke) => stroke.id) }
}

const rows = []
const problems = []
const run = async (kind) => {
  const fanote = kind === 'fanote'
  const extension = `.${kind}`
  const profile = createProfile(`sync-ink-${kind}-`, { syncAutomatic: true, experimentalFanoteFormat: fanote, syncDeviceName: 'Laptop' })
  fs.writeFileSync(path.join(profile.vault, fanote ? 'Tippen.fanote' : 'Tippen.md'), fanote
    ? (await store.core.writeFanote({ kind: 'markdown', title: 'Tippen', created: AT, modified: AT, generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries: { 'note.md': new TextEncoder().encode('# Tippen\n\n'), 'preview.pdf': store.placeholderPreviewPdf() }, preview: { source: store.PLACEHOLDER_PREVIEW_SOURCE } })).bytes
    : '# Tippen\n\n')
  const site = await startSite(profile.temporary)
  const front = await startSyncFront(site, profile.temporary)
  const user = `ink.${kind}.${Date.now().toString(36)}`
  const notes = new Map(SIZES.map((points) => [`Heft ${points}${extension}`, makeNote(`Heft ${points}`, points)]))

  // ── The other device ──
  const tabletFiles = new Map()
  const states = new Map()
  const secrets = new Map()
  const tablet = new SyncEngine(new SyncApi(site.origin))
  tablet.attach({
    async vaultId() { return 'vault-ink-tablet' },
    async scan() { return [...tabletFiles.entries()].map(([file, item]) => ({ path: file, size: item.bytes.byteLength, mtimeMs: item.mtimeMs })) },
    async read(file) { const item = tabletFiles.get(file); if (!item) throw new Error('ENOENT'); return item.bytes },
    async write(file, bytes, mtimeMs) { tabletFiles.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || Date.now() }); return { path: file, size: bytes.byteLength, mtimeMs: tabletFiles.get(file).mtimeMs } },
    async remove(file) { tabletFiles.delete(file) },
    async readState(id) { return states.get(id) ?? null },
    async writeState(id, json) { if (json === null) states.delete(id); else states.set(id, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1', onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  await tablet.start()
  await tablet.createAccount({ username: user, password: PASSWORD })
  tablet.vaultSyncChanged()
  const tabletSync = async () => { await tablet.syncNow('manual'); const state = tablet.getState(); assert.equal(state.status, 'idle', `tablet: ${state.error}`) }
  await tabletSync()
  if (fanote) {
    await tablet.fanoteFormatStep('claim')
    await tablet.fanoteFormatStep('progress', { done: 0, total: 0 })
    await tablet.fanoteFormatStep('done')
  }
  const tabletWrite = async (file) => tabletFiles.set(file, { bytes: await bytesOf(kind, notes.get(file)), mtimeMs: Date.now() })
  for (const file of notes.keys()) await tabletWrite(file)
  await tabletSync()

  const onDisk = (file) => path.join(profile.vault, file)
  const uploads = () => site.output().split('\n').filter((line) => line.includes('"method":"PUT"') && line.includes('"/files/:id"') && line.includes('"status":200')).length
  const copies = () => fs.readdirSync(profile.vault).filter((name) => name.includes('(Konflikt'))
  const app = launch(profile, front.args)
  let browser = null
  try {
    const connected = await connect(app)
    browser = connected.browser
    const page = connected.page
    // A worker that fails is replaced by the old way of working in the window: right results, but the freeze is back.
    page.on('console', (message) => { if (message.text().includes('the sync worker')) problems.push(`${kind}: ${message.text()}`) })
    await dismissNotices(page)
    const cdp = await page.context().newCDPSession(page)
    if (PROFILE) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 1000 }) }
    await page.evaluate(pauseMeter)
    await page.evaluate(() => {
      window.__tasks = []
      window.__keys = []
      window.__onPause((entry) => { window.__tasks.push(Math.round(entry.duration)) })
      new PerformanceObserver((list) => { for (const entry of list.getEntries()) if (entry.name === 'keydown') window.__keys.push(Math.round(entry.duration)) }).observe({ type: 'event', durationThreshold: 16 })
    })
    const phase = async (name, work, { settle = 4000 } = {}) => {
      await page.evaluate(() => { window.__tasks.splice(0); window.__keys.splice(0) })
      if (PROFILE) await cdp.send('Profiler.start')
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU })
      const started = Date.now()
      await work()
      const seconds = (Date.now() - started) / 1000
      await sleep(settle)
      if (CPU > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 })
      const { tasks, keys } = await page.evaluate(() => ({ tasks: window.__tasks.splice(0), keys: window.__keys.splice(0) }))
      if (PROFILE) {
        fs.mkdirSync(PROFILE, { recursive: true })
        fs.writeFileSync(path.join(PROFILE, `${kind}-${name}.cpuprofile`), JSON.stringify((await cdp.send('Profiler.stop')).profile))
      }
      const row = { kind, phase: name, seconds: Math.round(seconds), longest: Math.max(0, ...tasks), over100: tasks.filter((ms) => ms >= 100).length, tasks: tasks.length, blocked: tasks.reduce((sum, ms) => sum + ms, 0), slowestKey: Math.max(0, ...keys) }
      rows.push(row)
      console.log(JSON.stringify(row))
    }
    const check = (label, pass, detail = '') => { console.log(`${pass ? 'PASS' : 'FAIL'} ${kind}: ${label}${detail ? ` (${detail})` : ''}`); if (!pass) problems.push(`${kind}: ${label} ${detail}`) }
    const kick = () => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    /** Every note here holds exactly the strokes the model has. */
    const sameOnDisk = async () => {
      for (const [file, note] of notes) {
        const read = await readNote(kind, onDisk(file)).catch(() => null)
        if (!read || read.tags.join() !== note.ink.strokes.map((stroke) => stroke.id).join()) return false
      }
      return true
    }
    const sizesArrived = () => [...notes.keys()].every((file) => fs.existsSync(onDisk(file)) && fs.statSync(onDisk(file)).mtimeMs >= (tabletFiles.get(file)?.mtimeMs ?? 0) - 2000)

    // Sign in. The first cycle downloads the notes.
    await page.locator('.file-tree').first().click({ position: { x: 5, y: 5 }, force: true }).catch(() => {})
    await page.keyboard.press('Control+,')
    await page.waitForSelector('.settings-nav', { timeout: 15_000 })
    await page.locator('.settings-nav button[aria-label="Konto & Sync"]').first().click()
    await sleep(500)
    await page.locator('.sync-mode-switch button', { hasText: 'Anmelden' }).click()
    const form = page.locator('form.sync-form').first()
    await form.locator('input[type=text]').first().fill(user)
    await form.locator('input[type=password]').first().fill(PASSWORD)
    await phase('download', async () => {
      await form.locator('button[type=submit]').click()
      await until(async () => (await page.locator('button', { hasText: 'Abmelden' }).count()) > 0, 'desktop signed in', 90_000)
      const cloud = page.locator('button[aria-label="Notizen in der Cloud synchronisieren"]')
      if (await cloud.count() && (await cloud.getAttribute('aria-checked')) !== 'true') await cloud.click()
      await page.keyboard.press('Escape')
      await until(sizesArrived, 'download', 240_000, 300)
    })
    check('the notes arrived whole', await sameOnDisk())

    // A small note open in the editor; what is typed there during the sync must be on the screen at once and on disk later.
    await openFile(page, 'Tippen')
    const editor = page.locator('.cm-content').first()
    await editor.waitFor({ timeout: 30_000 })
    await editor.click()
    await page.keyboard.press('Control+End')
    let typed = ''
    const whileTyping = async (work) => {
      let running = true
      const typing = (async () => {
        for (let index = 0; running; index += 1) {
          const letter = index % 7 === 6 ? ' ' : 'abcdefghijklmnopqrstuvwxyz'[(typed.length * 7) % 26]
          await page.keyboard.press(letter === ' ' ? 'Space' : letter)
          typed += letter
          await sleep(60)
        }
      })()
      try { await work() } finally { running = false; await typing }
    }

    await phase('upload+typing', () => whileTyping(async () => {
      const before = uploads()
      for (const [file, note] of notes) { note.ink.strokes.push(makeStroke('laptop')); fs.writeFileSync(onDisk(file), await bytesOf(kind, note)) }
      await kick()
      await until(() => uploads() >= before + notes.size, 'upload', 240_000, 300)
      await sleep(2500)
    }))
    await until(async () => { await tabletSync(); return true }, 'tablet')
    await phase('apply+typing', () => whileTyping(async () => {
      for (const [file, note] of notes) { note.ink.strokes.push(makeStroke('tablet')); await tabletWrite(file) }
      await tabletSync()
      await kick()
      await until(sameOnDisk, 'the other device\'s strokes', 240_000, 1500)
    }))
    check('the other device\'s strokes are here', await sameOnDisk())
    // A `.fanote` is packed a while after the last key.
    const smallNote = async () => (fanote ? Buffer.from(await (await store.readFanoteFile(onDisk('Tippen.fanote'))).archive.read('note.md')).toString('utf8') : fs.readFileSync(onDisk('Tippen.md'), 'utf8'))
    const typedIsSaved = await until(async () => (await smallNote()).trimEnd().endsWith(typed.trimEnd()), 'typed text on disk', 60_000, 500).catch(() => false)
    check('every typed character was saved', typedIsSaved, typedIsSaved ? `${typed.length} typed` : JSON.stringify({ typed, onScreen: await editor.innerText(), onDisk: await smallNote() }))

    // Both devices draw on the same notes: the strokes are united.
    const tooBig = new Map()
    const idsIn = async (file) => (await readNote(kind, file).catch(() => ({ tags: [] }))).tags
    const copyOf = (file) => copies().find((name) => name.startsWith(`${file.slice(0, -extension.length)} (`))
    /** Every stroke of both devices is here: in the note, or (too big to merge) in the note and the copy beside it. */
    const keptWhole = async () => {
      for (const [file, note] of notes) {
        const copy = tooBig.get(file) ? copyOf(file) : null
        if (tooBig.get(file) && !copy) return false
        const here = new Set([...await idsIn(onDisk(file)), ...(copy ? await idsIn(onDisk(copy)) : [])])
        if (!note.ink.strokes.every((stroke) => here.has(stroke.id)) || here.size !== note.ink.strokes.length) return false
      }
      return true
    }
    await phase('merge', async () => {
      const mine = new Map()
      for (const [file, note] of notes) {
        const [ofLaptop, ofTablet] = [makeStroke('laptop'), makeStroke('tablet')]
        const before = note.ink.strokes
        note.ink.strokes = [...before, ofLaptop]
        mine.set(file, await bytesOf(kind, note))
        tooBig.set(file, famdBytes(note, AT).byteLength > 6 * 1024 * 1024)
        note.ink.strokes = [...before, ofTablet]
        await tabletWrite(file)
        note.ink.strokes = [...before, ofLaptop, ofTablet]
      }
      await tabletSync()
      for (const [file, bytes] of mine) fs.writeFileSync(onDisk(file), bytes)
      await kick()
      await until(keptWhole, 'merge', 300_000, 1500)
    }, { settle: 6000 })
    check('both devices\' strokes are kept, in one note where it can be merged', await keptWhole() && copies().length === [...tooBig.values()].filter(Boolean).length, copies().join())

    // Both change the same line: this version is kept beside the other one.
    const copiesBefore = new Set(copies())
    const newCopies = () => copies().filter((name) => !copiesBefore.has(name))
    await phase('conflict', async () => {
      const mine = new Map()
      for (const [file, note] of notes) {
        mine.set(file, await bytesOf(kind, { ...note, text: note.text.replace('Zeile eins', 'Zeile vom Laptop') }))
        note.text = note.text.replace('Zeile eins', 'Zeile vom Tablet')
        await tabletWrite(file)
      }
      await tabletSync()
      for (const [file, bytes] of mine) fs.writeFileSync(onDisk(file), bytes)
      await kick()
      await until(() => newCopies().length >= notes.size, 'conflict copies', 300_000, 500)
      await sleep(2500)
    })
    const texts = []
    for (const name of newCopies()) texts.push((await readNote(kind, onDisk(name))).text)
    for (const file of notes.keys()) texts.push((await readNote(kind, onDisk(file))).text)
    check('both versions of the line are kept', texts.filter((text) => text.includes('Zeile vom Laptop')).length === notes.size && texts.filter((text) => text.includes('Zeile vom Tablet')).length === notes.size, `${newCopies().length} copies`)

    // Measured on request, without a limit: the editor itself with the big note (open, write in it, pack, upload).
    if (process.env.SYNC_INK_OPEN) {
      const big = [...notes.keys()].at(-1)
      await phase('open big note', async () => { await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: big.slice(0, -extension.length), hasNotText: 'Konflikt' }).first().click(); await page.locator('.cm-content').first().waitFor({ timeout: 60_000 }) }, { settle: 8000 })
      await phase('write in big note', async () => {
        const before = uploads()
        await page.locator('.cm-content').first().click()
        await page.keyboard.press('Control+End')
        await page.keyboard.type(' nachtrag', { delay: 60 })
        await until(async () => (await readNote(kind, onDisk(big)).catch(() => ({ text: '' }))).text.includes('nachtrag'), 'the big note is saved', 90_000, 1000)
        await kick()
        await until(() => uploads() > before, 'the big note is uploaded', 90_000, 500)
      }, { settle: 6000 })
    }
  } finally {
    await stop(app, browser)
    await front.stop()
    await site.stop()
    profile.dispose()
  }
}

for (const kind of KINDS) await run(kind)
await vite.close()
console.table(rows)
assert.deepEqual(problems, [], 'notes and typing stay whole')
if (!baseline) {
  for (const row of rows) if (!row.phase.endsWith('big note')) assert.ok(row.longest <= MAX_TASK_MS, `${row.kind} ${row.phase}: the window was blocked for ${row.longest} ms (limit ${MAX_TASK_MS} ms)`)
  console.log('sync ink stalls: ok')
}
process.exit(0)
