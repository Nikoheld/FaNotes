// Fewer sync conflict copies (owner request 2026-12-09): reproductions of clashes that used to leave a
// "Name (Konflikt <Gerät> <Datum>).ext" although nothing overlapped, each next to the case that must keep its copy.
//   - A real ink page (the DrawingDocument the editor saves) carries data that is no drawing: the invisible search
//     transcript and its time (rewritten by a second, transcript-only save a few seconds after every ink edit), the
//     device's recognition setting, the overlay quality stamp. Any of them differing used to refuse the stroke merge.
//   - The page frame (source size and origin) still decides: strokes of two different frames are never united.
//   - Two devices that each add lines at the same place of a Markdown note (the end of a list) keep both blocks.
//   - The same note in other bytes (another writer's key order, with or without a common version) is one note, and
//     line endings rewritten on one device do not clash with an edit on the other.
//   - Ruled out here as causes: an upload whose answer was lost, and the version both devices go on from after a merge.
// Engine checks run against the real server module on localhost (temp data dir, throwaway accounts, synthetic notes).
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-fewer-conflicts-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const silence = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const merge = await vite.ssrLoadModule('/src/lib/sync/autoMerge.ts')
const famdLib = await vite.ssrLoadModule('/src/lib/famd.ts')
const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const fanoteMerge = await vite.ssrLoadModule('/src/lib/sync/fanoteMerge.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
const PASSWORD = 'korrektes pferd batterie'
let passed = 0
// FEWER_CONFLICTS_REPORT=1 lists every failing check instead of stopping at the first (the "before" run of a fix).
const REPORT = process.env.FEWER_CONFLICTS_REPORT === '1'
let reproduced = 0
const check = async (name, run) => {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    if (REPORT) {
      reproduced += 1
      console.log(`  FAILS TODAY  ${name}\n      ${String(error?.message ?? error).split('\n')[0]}`)
      return
    }
    console.error(`FAILED: ${name}`)
    throw error
  }
}

// ── Engine against the server ───────────────────────────────────────────
const log = []
const makeDevice = (id, name, { mergeBases = true, vaultSync, apiOptions } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const device = { name, files, store, busy: new Set(), conflicts: [] }
  const host = {
    async vaultId() { return device.vaultName ?? `vault-fewer-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { if (device.slowState?.(vault)) await new Promise((resolve) => setTimeout(resolve, 400)); return store.state.get(vault) ?? null },
    async writeState(vault, json) {
      // A slow disk under the merge-base writer: the write lands after the caller moved on.
      if (device.slowBases && typeof json === 'string' && json.includes('"kind":"merge-base"')) await new Promise((resolve) => setTimeout(resolve, 150))
      if (json === null) store.state.delete(vault); else store.state.set(vault, json)
    },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  const fetchImpl = async (input, init = {}) => {
    const url = String(input)
    // A server that accepts the connection and never answers. Only an abort ends the request.
    if (device.hang?.(url, init)) {
      log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: 'hung' })
      return new Promise((_resolve, reject) => {
        const abort = () => reject(Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' }))
        if (init.signal?.aborted) abort()
        init.signal?.addEventListener('abort', abort)
      })
    }
    if (device.expired?.(url, init)) return new Response(JSON.stringify({ error: 'Die Anmeldung ist abgelaufen.' }), { status: 401, headers: { 'Content-Type': 'application/json' } })
    if (device.slowPut && (init.method ?? 'GET') === 'PUT') await new Promise((resolve) => setTimeout(resolve, device.slowPut))
    if (device.onPut && (init.method ?? 'GET') === 'PUT') { const run = device.onPut; device.onPut = null; run() }
    // A refusal the real server sends in a state this test cannot reach otherwise: `{ reason, base }` answers the next
    // upload with a 409 whose current entry has not advanced past the upload's base revision.
    if (device.fakeRefusal && (init.method ?? 'GET') === 'PUT' && /\/sync\/files\/[a-f0-9]{64}$/u.test(url)) {
      const { reason } = device.fakeRefusal
      device.fakeRefusal = null
      const id = url.split('/').pop()
      const revision = Number(new Headers(init.headers).get('If-Match'))
      const entry = { id, revision, deleted: false, size: 1, sha256: null, meta: null, updatedAt: null, deviceId: null }
      log.push({ device: name, method: 'PUT', file: true, status: 409 })
      return new Response(JSON.stringify({ error: 'refused', entry, ...(reason ? { reason } : {}) }), { status: 409, headers: { 'Content-Type': 'application/json' } })
    }
    let response = await nodeFetch(input, init)
    if (device.dropChanges && /\/sync\/changes\?/u.test(url)) {
      const page = await response.json()
      response = new Response(JSON.stringify({ ...page, entries: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    log.push({ device: name, method: init.method ?? 'GET', file: /\/sync\/files\/[a-f0-9]{64}$/u.test(url), status: response.status })
    // The upload landed, but its answer never reached this device (a dropped connection).
    if (device.loseAnswer && (init.method ?? 'GET') === 'PUT' && /\/sync\/files\/[a-f0-9]{64}$/u.test(url) && response.status === 200) { device.loseAnswer = false; throw new TypeError('fetch failed') }
    // A stop (sign-out, sync switched off, quit) that arrives right after an upload landed.
    if ((init.method ?? 'GET') === 'PUT' && device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
    return response
  }
  device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl, apiOptions))
  device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases, ...(vaultSync ? { vaultSync } : {}), isPathBusy: (path) => device.busy.has(path), excludedPrefixes: () => device.excluded ?? [], onApplied: () => undefined, onConflict: (conflict) => device.conflicts.push(conflict), onSignedOut: () => undefined })
  device.put = (path, text) => { clock += 1000; files.set(path, { bytes: encoder.encode(text), mtimeMs: clock }) }
  device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
  device.sync = async () => { await device.engine.syncNow('manual'); await device.engine.flushMergeBases(); const state = device.engine.getState(); assert.equal(state.status, 'idle', `${name}: ${state.error}`); return state }
  device.copies = () => [...files.keys()].filter((path) => path.includes('(Konflikt'))
  return device
}
let accounts = 0
const world = async (names, options = []) => {
  accounts += 1
  const devices = names.map((name, index) => makeDevice(`${accounts}-${index}`, name, options[index]))
  await devices[0].engine.start()
  await devices[0].engine.register(`fewer${accounts}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}
const since = (mark, filter) => log.slice(mark).filter(filter).length
const refused = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && item.status === 409 && (!device || item.device === device.name))
const puts = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && (!device || item.device === device.name))

// ── Fixtures: the ink page as the editor saves it (DrawingBoard's DrawingDocument) ──────────────────────────
const STAMP = '2026-01-01T00:00:00.000Z'
const LATER = '2026-01-02T00:00:00.000Z'
const LATEST = '2026-01-03T00:00:00.000Z'
/** Points are fractions of the page frame, as stored. */
const stroke = (label, x = 0) => ({ label, color: '#111', width: 2, points: [{ x: x / 1000, y: 0.1 }, { x: (x + 1) / 1000, y: 0.11 }, { x: (x + 2) / 1000, y: 0.12 }] })
const page = (strokes, extra = {}) => ({
  schemaVersion: 1,
  title: 'Heft',
  paperStyle: 'lined',
  sourceWidth: 900,
  sourceHeight: 1273,
  sourceOriginX: 0,
  sourceOriginY: 0,
  overlayQuality: 3,
  overlayQualityZoom: 4,
  createdAt: STAMP,
  updatedAt: STAMP,
  strokes,
  searchTranscript: 'erste Zeile',
  transcriptMode: 'text-and-math',
  transcriptUpdatedAt: STAMP,
  recognitionPreference: 'auto',
  detectedRecognitionMode: 'text',
  mathSolverEnabled: false,
  mathSolverHistory: [],
  ...extra,
})
const famd = (ink, prose = '# Heft', encoding = 'v1') => famdLib.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt: ink.updatedAt ?? STAMP, ink, worksheets: [] }, encoding)
const inkOf = (text) => famdLib.parseFamd(text).payload?.ink ?? null
const labels = (text) => (inkOf(text)?.strokes ?? []).map((item) => item.label)
const mergeNote = (base, local, remote) => {
  const out = merge.mergeNoteStrict(encoder.encode(base), encoder.encode(local), encoder.encode(remote))
  return out ? decoder.decode(out) : null
}
const BASE = famd(page([stroke('s1')]))
/** The second save the editor makes a few seconds after an ink edit: only the transcript and its time are new. */
const TRANSCRIBED = famd(page([stroke('s1')], { searchTranscript: 'erste Zeile\nvom anderen Gerät gelesen', transcriptUpdatedAt: LATER, updatedAt: LATER }))

// ── Merge rules ─────────────────────────────────────────────────────────
await check('ink: a transcript-only rewrite on one device and a new stroke on the other merge', () => {
  const local = famd(page([stroke('s1'), stroke('l', 40)], { updatedAt: LATEST }))
  for (const [mine, theirs] of [[local, TRANSCRIBED], [TRANSCRIBED, local]]) {
    const merged = mergeNote(BASE, mine, theirs)
    assert.ok(merged, 'merged instead of refused')
    assert.deepEqual(labels(merged), ['s1', 'l'])
    assert.equal(inkOf(merged).searchTranscript, 'erste Zeile\nvom anderen Gerät gelesen')
    assert.equal(inkOf(merged).transcriptUpdatedAt, LATER)
    assert.equal(inkOf(merged).updatedAt, LATEST)
  }
})
await check('ink: strokes added on both devices, each with its own transcript line and time, are united', () => {
  const local = famd(page([stroke('s1'), stroke('l', 40)], { searchTranscript: 'erste Zeile\nlokale Zeile', transcriptUpdatedAt: LATER, updatedAt: LATER }))
  const remote = famd(page([stroke('s1'), stroke('r', 80)], { searchTranscript: 'erste Zeile\nferne Zeile', transcriptUpdatedAt: LATEST, updatedAt: LATEST }))
  const merged = mergeNote(BASE, local, remote)
  assert.ok(merged, 'merged instead of refused')
  assert.deepEqual(labels(merged), ['s1', 'l', 'r'])
  // Every transcript line of both sides is there, none twice.
  assert.deepEqual(inkOf(merged).searchTranscript.split('\n'), ['erste Zeile', 'lokale Zeile', 'ferne Zeile'])
  assert.equal(inkOf(merged).transcriptUpdatedAt, LATEST)
  // The same in the packed encoding (famd v2).
  const v2 = (text) => famd(inkOf(text), '# Heft', 'v2')
  const packed = mergeNote(v2(BASE), v2(local), v2(remote))
  assert.ok(packed, 'v2 merged')
  assert.deepEqual(labels(packed), ['s1', 'l', 'r'])
  assert.deepEqual(inkOf(packed).searchTranscript.split('\n'), ['erste Zeile', 'lokale Zeile', 'ferne Zeile'])
})
await check('ink: the recognition setting of each device and the quality stamp never block a merge', () => {
  const local = famd(page([stroke('s1'), stroke('l', 40)], { recognitionPreference: 'math', detectedRecognitionMode: 'math', overlayQuality: 4 }))
  const remote = famd(page([stroke('s1'), stroke('r', 80)], { recognitionPreference: 'text', detectedRecognitionMode: 'text', overlayQuality: 2 }))
  const merged = mergeNote(BASE, local, remote)
  assert.ok(merged, 'merged instead of refused')
  assert.deepEqual(labels(merged), ['s1', 'l', 'r'])
  // Settings both devices changed differently: this device's stay (they are no content).
  assert.equal(inkOf(merged).recognitionPreference, 'math')
  assert.equal(inkOf(merged).overlayQuality, 4)
  // Changed on one side only: that side's.
  const oneSide = mergeNote(BASE, famd(page([stroke('s1'), stroke('l', 40)])), remote)
  assert.equal(inkOf(oneSide).recognitionPreference, 'text')
})
await check('ink: a grown page on one device and a transcript-only rewrite on the other take the grown page whole', () => {
  // Growing the page rescales every stroke (points are fractions of the frame).
  const grown = (label) => ({ ...stroke(label), points: stroke(label).points.map((point) => ({ x: point.x, y: point.y / 2 })) })
  const local = famd(page([grown('s1'), stroke('l', 40)], { sourceHeight: 2546, updatedAt: LATEST }))
  for (const [mine, theirs] of [[local, TRANSCRIBED], [TRANSCRIBED, local]]) {
    const merged = mergeNote(BASE, mine, theirs)
    assert.ok(merged, 'merged instead of refused')
    assert.equal(inkOf(merged).sourceHeight, 2546)
    assert.deepEqual(inkOf(merged).strokes, inkOf(local).strokes, 'exactly the strokes of the grown page, in its order')
    assert.equal(inkOf(merged).searchTranscript, 'erste Zeile\nvom anderen Gerät gelesen')
  }
})
await check('ink: strokes of two different page frames are still not united (both files are kept)', () => {
  const local = famd(page([stroke('s1'), stroke('l', 40)], { sourceHeight: 2546 }))
  const remote = famd(page([stroke('s1'), stroke('r', 80)]))
  assert.equal(mergeNote(BASE, local, remote), null)
  assert.equal(mergeNote(BASE, remote, local), null)
  // Another paper on one side and a stroke on the other is a change of the drawing on both sides too.
  assert.equal(mergeNote(BASE, famd(page([stroke('s1')], { paperStyle: 'grid', sourceWidth: 1000 })), remote), null)
  // A solver history both sides extended is united entry by entry; a transcript that is not text is refused.
  const solved = (entry) => famd(page([stroke('s1'), stroke(entry, 40)], { mathSolverHistory: [{ id: entry, latex: entry }] }))
  assert.deepEqual(inkOf(mergeNote(BASE, solved('l'), solved('r'))).mathSolverHistory.map((item) => item.id), ['l', 'r'])
  assert.equal(mergeNote(BASE, famd(page([stroke('s1'), stroke('l', 40)], { searchTranscript: { a: 1 } })), famd(page([stroke('s1'), stroke('r', 80)], { searchTranscript: 'x' }))), null)
})
await check('text: lines added at the same place on both devices keep both blocks; an edited line is still refused', () => {
  const base = '# Liste\n\n- a\n- b\n'
  assert.equal(merge.mergeTextStrict(base, `${base}- vom Laptop\n`, `${base}- vom Tablet\n- noch eins\n`), `${base}- vom Laptop\n- vom Tablet\n- noch eins\n`)
  assert.equal(merge.mergeTextStrict('a\nb\nc\n', 'a\nL\nb\nc\n', 'a\nR\nb\nc\n'), 'a\nL\nR\nb\nc\n')
  // The same line edited on both sides, or a line added next to one the other device edited, keeps both files.
  assert.equal(merge.mergeTextStrict('a\nb\nc\n', 'a\nB1\nc\n', 'a\nB2\nc\n'), null)
  assert.equal(merge.mergeTextStrict('a\nb\nc\n', 'a\nb\nL\nc\n', 'a\nB2\nc\n'), null)
  assert.equal(merge.mergeTextStrict('a\nb\nc\n', 'a\nL\nb\nc\n', 'a\nR\nb\nc\n').split('\n').filter((line) => line === 'L' || line === 'R').length, 2)
})
await check('text: a note that ends without a line break merges like any other; the final line break is settled on its own', () => {
  // Most notes end without one: the line a device adds after the last line must not count as an edit of that line.
  assert.equal(merge.mergeTextStrict('- a\n- b', '- a\n- b\n- vom Laptop', '- a\n- b\n- vom Tablet'), '- a\n- b\n- vom Laptop\n- vom Tablet')
  assert.equal(merge.mergeTextStrict('a\r\nb', 'a\r\nb\r\nL', 'a\r\nb\r\nR'), 'a\r\nb\r\nL\r\nR')
  // One side only added (or removed) the final line break: it keeps its say, the other side's line is there.
  assert.equal(merge.mergeTextStrict('a\nb', 'a\nb\n', 'a\nb\nR'), 'a\nb\nR\n')
  assert.equal(merge.mergeTextStrict('a\nb\n', 'a\nb', 'a\nb\nR\n'), 'a\nb\nR')
  assert.equal(merge.mergeTextStrict('a\nb\nc\nd', 'A\nb\nc\nd', 'a\nb\nc\nD'), 'A\nb\nc\nD', 'no line break appears that no side had')
  // The last line itself edited on both sides, or edited on one and added to on the other, keeps both files.
  assert.equal(merge.mergeTextStrict('a\nb', 'a\nB1', 'a\nB2'), null)
  assert.equal(merge.mergeTextStrict('a\nb', 'a\nB1', 'a\nb\nR'), null)
  // Every accepted merge of random edits still holds each side's added lines, with or without final line breaks.
  let seed = 11
  const random = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
  let accepted = 0
  for (let round = 0; round < 4000; round += 1) {
    const end = () => (random() < 0.5 ? '' : '\n')
    const lines = Array.from({ length: 1 + Math.floor(random() * 6) }, (_, index) => `l${index}`)
    const edit = (marker) => {
      const next = [...lines]
      const at = Math.floor(random() * (next.length + 1))
      const kind = random()
      if (kind < 0.6) next.splice(at, 0, `${marker}1`, ...(random() < 0.3 ? [`${marker}2`] : []))
      else if (kind < 0.8 && next[at]) next[at] = `${marker}1`
      else if (next[at]) next.splice(at, 1)
      return next.join('\n') + end()
    }
    const base = lines.join('\n') + end()
    const local = edit('L')
    const remote = edit('R')
    const merged = merge.mergeTextStrict(base, local, remote)
    if (merged === null) continue
    accepted += 1
    const has = (text, line) => text.split('\n').includes(line)
    for (const line of ['L1', 'L2']) if (has(local, line)) assert.ok(has(merged, line), JSON.stringify({ base, local, remote, merged }))
    for (const line of ['R1', 'R2']) if (has(remote, line)) assert.ok(has(merged, line), JSON.stringify({ base, local, remote, merged }))
    // No base line that both sides kept is gone, and none appears that nobody wrote.
    for (const line of lines) if (has(local, line) && has(remote, line)) assert.ok(has(merged, line), JSON.stringify({ base, local, remote, merged }))
    for (const line of merged.split('\n')) assert.ok(line === '' || has(local, line) || has(remote, line), JSON.stringify({ base, local, remote, merged }))
    if (local.endsWith('\n') === remote.endsWith('\n')) assert.equal(merged.endsWith('\n'), local.endsWith('\n'), JSON.stringify({ base, local, remote, merged }))
  }
  assert.ok(accepted > 1500, `enough random merges were accepted (${accepted})`)
})
await check('.fanote: the entry-wise merge unites real ink pages too', async () => {
  const GENERATOR = { app: 'FaNotes', version: '0.0.0-test', platform: 'linux' }
  const archive = async (text) => (await core.writeFanote({ kind: 'famd', title: 'Heft', created: STAMP, modified: STAMP, generator: GENERATOR, entries: { 'note.famd': encoder.encode(text) } })).bytes
  const baseArchive = await archive(BASE)
  const baseRecord = fanoteMerge.parseFanoteBase(fanoteMerge.buildFanoteBase(baseArchive, 'sha'), 'sha')
  const local = await archive(famd(page([stroke('s1'), stroke('l', 40)], { searchTranscript: 'erste Zeile\nlokale Zeile', transcriptUpdatedAt: LATER })))
  const outcome = await fanoteMerge.mergeFanote({ base: baseRecord, local, remote: await archive(TRANSCRIBED), generator: GENERATOR, now: new Date(LATEST) })
  assert.equal(outcome?.kind, 'merged', 'merged instead of both archives')
  const opened = core.openFanote(outcome.bytes)
  const text = decoder.decode(core.extractZipEntry(outcome.bytes, opened.directory.byName.get('note.famd')))
  assert.deepEqual(labels(text), ['s1', 'l'])
  assert.deepEqual(inkOf(text).searchTranscript.split('\n'), ['erste Zeile', 'lokale Zeile', 'vom anderen Gerät gelesen'])
})

// ── Engine: two devices and the server ──────────────────────────────────
await check('engine: the transcript save of one device and a stroke on the other leave no conflict copy', async () => {
  const [desktop, tablet] = await world(['Desktop', 'Tablet'])
  desktop.put('Heft.famd', BASE)
  await desktop.sync()
  await tablet.sync()
  // The desktop's editor reads the handwriting a few seconds after the last stroke and saves again.
  desktop.put('Heft.famd', TRANSCRIBED)
  await desktop.sync()
  // The tablet has not synced since and gets a stroke.
  tablet.put('Heft.famd', famd(page([stroke('s1'), stroke('tablet', 40)], { updatedAt: LATEST })))
  await tablet.sync()
  await desktop.sync()
  await tablet.sync()
  for (const device of [desktop, tablet]) {
    assert.equal(device.copies().length, 0, `${device.name}: no conflict copy`)
    assert.deepEqual(labels(device.text('Heft.famd')), ['s1', 'tablet'], `${device.name} has the stroke`)
    assert.equal(inkOf(device.text('Heft.famd')).searchTranscript, 'erste Zeile\nvom anderen Gerät gelesen', `${device.name} has the transcript`)
  }
  assert.equal(desktop.conflicts.length + tablet.conflicts.length, 0)
})
await check('engine: ink on both devices with their own transcripts merges; another page frame keeps both files', async () => {
  const [desktop, tablet] = await world(['Desktop', 'Tablet'])
  desktop.put('Heft.famd', BASE)
  desktop.put('Blatt.famd', BASE)
  await desktop.sync()
  await tablet.sync()
  desktop.put('Heft.famd', famd(page([stroke('s1'), stroke('desktop', 40)], { searchTranscript: 'erste Zeile\nDesktop', transcriptUpdatedAt: LATER, updatedAt: LATER })))
  tablet.put('Heft.famd', famd(page([stroke('s1'), stroke('tablet', 80)], { searchTranscript: 'erste Zeile\nTablet', transcriptUpdatedAt: LATEST, updatedAt: LATEST, recognitionPreference: 'math' })))
  // The tablet's page grew while it was written on: its strokes belong to another frame.
  desktop.put('Blatt.famd', famd(page([stroke('s1'), stroke('desktop', 40)])))
  tablet.put('Blatt.famd', famd(page([stroke('s1'), stroke('tablet', 80)], { sourceHeight: 2546 })))
  await desktop.sync()
  await tablet.sync()
  await desktop.sync()
  await tablet.sync()
  for (const device of [desktop, tablet]) {
    assert.deepEqual(labels(device.text('Heft.famd')).sort(), ['desktop', 's1', 'tablet'], `${device.name} has every stroke`)
    assert.deepEqual(inkOf(device.text('Heft.famd')).searchTranscript.split('\n').sort(), ['Desktop', 'Tablet', 'erste Zeile'])
    assert.deepEqual(device.copies().map((path) => path.replace(/ \(Konflikt.*\)/u, '')), ['Blatt.famd'], `${device.name}: only the page of two frames keeps its copy`)
    const sheets = [...device.files.entries()].filter(([path]) => path.startsWith('Blatt')).flatMap(([, file]) => labels(decoder.decode(file.bytes)))
    assert.ok(sheets.includes('desktop') && sheets.includes('tablet'), `${device.name} keeps both versions of the other page`)
  }
})
await check('engine: both devices add a line at the end of a list: merged, no conflict copy', async () => {
  const [laptop, tablet] = await world(['Laptop', 'Tablet'])
  laptop.put('Liste.md', '# Liste\n\n- a\n- b\n')
  // The same in a note that ends without a line break, as most do.
  laptop.put('Offen.md', '# Offen\n\n- a\n- b')
  await laptop.sync()
  await tablet.sync()
  laptop.put('Liste.md', '# Liste\n\n- a\n- b\n- vom Laptop\n')
  tablet.put('Liste.md', '# Liste\n\n- a\n- b\n- vom Tablet\n')
  laptop.put('Offen.md', '# Offen\n\n- a\n- b\n- vom Laptop')
  tablet.put('Offen.md', '# Offen\n\n- a\n- b\n- vom Tablet')
  await laptop.sync()
  await tablet.sync()
  await laptop.sync()
  for (const device of [laptop, tablet]) {
    assert.equal(device.copies().length, 0, `${device.name}: no conflict copy`)
    assert.equal(device.text('Liste.md'), '# Liste\n\n- a\n- b\n- vom Tablet\n- vom Laptop\n')
    assert.equal(device.text('Offen.md'), '# Offen\n\n- a\n- b\n- vom Tablet\n- vom Laptop')
  }
})

// ── The same note in other bytes, and a device meeting its own upload ─────
/** The same value with every object's keys in reverse order: another writer's layout (Android and the desktop do not order keys alike). */
const reordered = (value) => Array.isArray(value) ? value.map(reordered) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reordered(item)])) : value
const otherLayout = (text) => famd(reordered(inkOf(text)), famdLib.parseFamd(text).markdown)

await check('engine: the same page written with another key order is one note, with or without a common version', async () => {
  assert.notEqual(otherLayout(BASE), BASE, 'the fixture really has other bytes')
  // Without a common version: both devices already had the note before they first synced.
  const [desktop, tablet] = await world(['Desktop', 'Tablet'])
  desktop.put('Heft.famd', BASE)
  tablet.put('Heft.famd', otherLayout(BASE))
  await desktop.sync()
  await tablet.sync()
  await desktop.sync()
  assert.equal(desktop.copies().length + tablet.copies().length, 0, 'no conflict copy for the same page')
  assert.deepEqual(labels(tablet.text('Heft.famd')), ['s1'])
  // With one: both devices wrote the same new stroke, each in its own layout.
  const next = famd(page([stroke('s1'), stroke('both', 40)]))
  desktop.put('Heft.famd', next)
  tablet.put('Heft.famd', otherLayout(next))
  await desktop.sync()
  await tablet.sync()
  await desktop.sync()
  assert.equal(desktop.copies().length + tablet.copies().length, 0, 'no conflict copy for the same edit')
  for (const device of [desktop, tablet]) assert.deepEqual(labels(device.text('Heft.famd')), ['s1', 'both'])
})
await check('the same note in other bytes is told from a different one (notes and .fanote archives)', async () => {
  const bytes = (text) => encoder.encode(text)
  assert.ok(merge.sameNoteContent(bytes(BASE), bytes(otherLayout(BASE))), 'another key order')
  assert.ok(merge.sameNoteContent(bytes(famd(page([stroke('s1')]), '# Heft\n\nText')), bytes(famd(reordered(page([stroke('s1')], { updatedAt: LATER })), '# Heft\r\n\r\nText'))), 'other line endings and save time')
  assert.ok(!merge.sameNoteContent(bytes(BASE), bytes(famd(page([stroke('s1', 1)])))), 'a moved stroke is another note')
  assert.ok(!merge.sameNoteContent(bytes(BASE), bytes(famd(page([stroke('s1'), stroke('s2', 9)])))), 'one more stroke is another note')
  assert.ok(!merge.sameNoteContent(bytes(BASE), bytes(famd(page([stroke('s1')], { searchTranscript: 'anders' })))), 'another transcript is another version')
  assert.ok(!merge.sameNoteContent(bytes(BASE), bytes(famd(page([stroke('s1')]), '# Heft\n\nmehr'))), 'other prose is another note')
  assert.ok(!merge.sameNoteContent(bytes(BASE), bytes('# Heft')), 'a note without its page is another note')
  assert.ok(!merge.sameNoteContent(new Uint8Array([0xff, 0xfe]), new Uint8Array([0xff, 0xfd])), 'bytes that are no text are never the same')
  const GENERATOR = { app: 'FaNotes', version: '0.0.0-test', platform: 'linux' }
  const archive = async (text, extra = {}, modified = STAMP) => (await core.writeFanote({ kind: 'famd', title: 'Heft', created: STAMP, modified, generator: GENERATOR, entries: { 'note.famd': encoder.encode(text), ...extra } })).bytes
  const picture = new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])
  assert.ok(fanoteMerge.sameFanoteContent(await archive(BASE, { 'pictures/p.png': picture }), await archive(otherLayout(BASE), { 'pictures/p.png': picture }, LATER)), 'another key order in the page of an archive')
  assert.ok(!fanoteMerge.sameFanoteContent(await archive(BASE, { 'pictures/p.png': picture }), await archive(otherLayout(BASE), { 'pictures/p.png': new Uint8Array([137, 80, 78, 71, 9, 9, 9, 9]) })), 'another picture')
  assert.ok(!fanoteMerge.sameFanoteContent(await archive(BASE, { 'pictures/p.png': picture }), await archive(otherLayout(BASE))), 'a missing picture')
  assert.ok(!fanoteMerge.sameFanoteContent(await archive(BASE), await archive(famd(page([stroke('s1'), stroke('s2', 9)])))), 'one more stroke')
})
await check('engine: line endings rewritten on one device (a Windows editor) and a real edit on the other merge', async () => {
  const [linux, windows] = await world(['Linux', 'Windows'])
  linux.put('Text.md', '# T\n\neins\nzwei\ndrei\n')
  await linux.sync()
  await windows.sync()
  windows.put('Text.md', '\uFEFF# T\r\n\r\neins\r\nzwei\r\ndrei\r\n')
  linux.put('Text.md', '# T\n\neins\nzwei, geändert\ndrei\n')
  await windows.sync()
  await linux.sync()
  await windows.sync()
  assert.equal(linux.copies().length + windows.copies().length, 0, 'no conflict copy')
  for (const device of [linux, windows]) assert.ok(device.text('Text.md').includes('zwei, geändert'), `${device.name} has the edit`)
  assert.equal(linux.text('Text.md'), windows.text('Text.md'))
})
await check('engine: an upload whose answer was lost is not a conflict with itself', async () => {
  const [desktop, tablet] = await world(['Desktop', 'Tablet'])
  desktop.put('Heft.famd', BASE)
  await desktop.sync()
  await tablet.sync()
  desktop.put('Heft.famd', famd(page([stroke('s1'), stroke('desktop', 40)])))
  desktop.loseAnswer = true
  await desktop.engine.syncNow('manual')
  assert.equal(desktop.loseAnswer, false, 'the upload was sent and its answer dropped')
  const mark = log.length
  await desktop.sync()
  await desktop.sync()
  await tablet.sync()
  assert.equal(desktop.copies().length + tablet.copies().length, 0, 'no conflict copy')
  assert.deepEqual(labels(tablet.text('Heft.famd')), ['s1', 'desktop'])
  assert.ok(puts(mark, desktop) <= 1, 'the note is not uploaded over and over')
})
await check('engine: after a merge both devices go on from the merged version (no second clash)', async () => {
  const [desktop, tablet] = await world(['Desktop', 'Tablet'])
  desktop.put('Heft.famd', BASE)
  await desktop.sync()
  await tablet.sync()
  desktop.put('Heft.famd', TRANSCRIBED)
  await desktop.sync()
  tablet.put('Heft.famd', famd(page([stroke('s1'), stroke('t1', 40)])))
  await tablet.sync()
  await desktop.sync()
  const mark = log.length
  // One after the other from here on: nothing may be refused, nothing copied.
  const withStroke = (text, label, x) => famd({ ...inkOf(text), strokes: [...inkOf(text).strokes, stroke(label, x)] })
  tablet.put('Heft.famd', withStroke(tablet.text('Heft.famd'), 't2', 80))
  await tablet.sync()
  await desktop.sync()
  desktop.put('Heft.famd', withStroke(desktop.text('Heft.famd'), 'd1', 120))
  await desktop.sync()
  await tablet.sync()
  assert.equal(refused(mark), 0, 'no refused upload after the merge')
  for (const device of [desktop, tablet]) {
    assert.equal(device.copies().length, 0)
    assert.deepEqual(labels(device.text('Heft.famd')), ['s1', 't1', 't2', 'd1'])
  }
})

console.log(REPORT ? `check-sync-fewer-conflicts: ${passed} ok, ${reproduced} fail today` : `check-sync-fewer-conflicts: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
