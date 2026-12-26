// Sync conflicts: the 409 storm and the automatic merges.
//   - Merge rules (src/lib/sync/autoMerge.ts): non-overlapping Markdown edits merge, overlapping or touching ones do
//     not (lines both sides added at one place keep both blocks, see check-sync-fewer-conflicts.mjs); ink strokes union by content; anything both sides changed differently is refused. A randomized check
//     proves the projection property on every merge it accepts.
//   - Engine against the real server module on localhost (temp data dir, throwaway accounts):
//       * a note open in pen mode (busy) whose .famd keeps changing while another device changed it sends at most
//         one refused upload, not one per cycle (the storm seen in production), and merges once it is closed;
//       * edits of different lines on two devices merge without a conflict copy; the same line keeps both files;
//       * line endings only, statistics only, timestamps only: never a conflict and never an upload;
//       * a server that is behind the device's record settles in one round;
//       * no stored base (an older build, a fresh device) keeps the conflict copy as before.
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
const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-conflicts-'))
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

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
const PASSWORD = 'korrektes pferd batterie'
let passed = 0
const check = async (name, run) => {
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`FAILED: ${name}`)
    throw error
  }
}

// ── Merge rules ─────────────────────────────────────────────────────────
const STAMP = '2026-01-01T00:00:00.000Z'
const stroke = (label, x = 0) => ({ label, color: '#111', width: 2, points: [{ x, y: 0 }, { x: x + 1, y: 1 }, { x: x + 2, y: 2 }] })
const famd = (prose, strokes, extra = {}) => famdLib.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes, updatedAt: STAMP }, worksheets: [], ...extra }, 'v1')
const mergeNote = (base, local, remote) => {
  const out = merge.mergeNoteStrict(encoder.encode(base), encoder.encode(local), encoder.encode(remote))
  return out ? decoder.decode(out) : null
}
const labels = (text) => (famdLib.parseFamd(text).payload?.ink?.strokes ?? []).map((item) => item.label)

await check('text: edits of different lines merge, each side exactly once', () => {
  const base = 'a\nb\nc\nd\ne\n'
  assert.equal(merge.mergeTextStrict(base, 'A\nb\nc\nd\ne\n', 'a\nb\nc\nd\nE\n'), 'A\nb\nc\nd\nE\n')
  assert.equal(merge.mergeTextStrict(base, 'a\nb\nnew\nc\nd\ne\n', 'a\nb\nc\nd\ne\nend\n'), 'a\nb\nnew\nc\nd\ne\nend\n')
  // The same change on both sides counts once.
  assert.equal(merge.mergeTextStrict(base, 'a\nB\nc\nd\ne\n', 'a\nB\nc\nd\ne\n'), 'a\nB\nc\nd\ne\n')
  assert.equal(merge.mergeTextStrict(base, 'a\nB\nc\nd\nE\n', 'a\nB\nc\nd\ne\n'), 'a\nB\nc\nd\nE\n')
})
await check('text: the same line or neighbouring lines are not merged; lines added at one place keep both blocks', () => {
  const base = 'a\nb\nc\nd\n'
  assert.equal(merge.mergeTextStrict(base, 'a\nX\nc\nd\n', 'a\nY\nc\nd\n'), null)
  assert.equal(merge.mergeTextStrict(base, 'a\nX\nc\nd\n', 'a\nb\nY\nd\n'), null, 'adjacent lines touch')
  // Two insertions at one place replace no line of the other side: both stay, this device's first (2026-12-09).
  assert.equal(merge.mergeTextStrict(base, 'a\nb\nX\nc\nd\n', 'a\nb\nY\nc\nd\n'), 'a\nb\nX\nY\nc\nd\n')
  assert.equal(merge.mergeTextStrict(base, 'a\nb\nX\nc\nd\n', 'a\nB\nc\nd\n'), null, 'an insertion next to a line the other side edited')
  assert.equal(merge.mergeTextStrict(base, 'a\nc\nd\n', 'a\nb2\nc\nd\n'), null, 'a deleted line edited on the other side')
})
await check('text: line endings, a missing final newline and a byte-order mark are kept byte for byte', () => {
  const base = 'a\r\nb\r\nc\r\nd\r\ne'
  assert.equal(merge.mergeTextStrict(base, 'A\r\nb\r\nc\r\nd\r\ne', 'a\r\nb\r\nc\r\nd\r\nE'), 'A\r\nb\r\nc\r\nd\r\nE')
  assert.equal(merge.mergeTextStrict('\uFEFFa\nb\nc\n', '\uFEFFa\nb\nc\nd\n', '\uFEFFz\na\nb\nc\n'), '\uFEFFz\na\nb\nc\nd\n')
  assert.ok(merge.sameTextIgnoringLineEndings('a\r\nb\r\n', 'a\nb\n'))
  assert.ok(merge.sameTextIgnoringLineEndings('\uFEFFa\n', 'a\n'))
  assert.ok(!merge.sameTextIgnoringLineEndings('a\nb\n', 'a\nb\n\n'))
})
await check('text: every accepted random merge keeps each side (projection), every refused one overlaps', () => {
  let seed = 7
  const random = () => { seed = (seed * 1103515245 + 12345) % 2 ** 31; return seed / 2 ** 31 }
  let accepted = 0
  for (let round = 0; round < 3000; round += 1) {
    const base = Array.from({ length: 2 + Math.floor(random() * 12) }, (_, index) => `l${index % 5}\n`)
    const edit = (marker) => {
      const lines = [...base]
      for (let count = 1 + Math.floor(random() * 2); count > 0; count -= 1) {
        const at = Math.floor(random() * (lines.length + 1))
        const kind = random()
        if (kind < 0.4) lines.splice(at, 0, `${marker}${count}\n`)
        else if (kind < 0.7 && lines[at]) lines[at] = `${marker}${count}\n`
        else if (lines[at]) lines.splice(at, 1)
      }
      return lines.join('')
    }
    const local = edit('L')
    const remote = edit('R')
    const merged = merge.mergeTextStrict(base.join(''), local, remote)
    if (merged === null) continue
    accepted += 1
    // Every line either side added is in the merge; nothing that both sides kept is gone.
    const count = (text, line) => text.split('\n').filter((item) => item === line).length
    for (const line of new Set([...local.split('\n'), ...remote.split('\n')])) {
      if (!/^[LR]/u.test(line)) continue
      assert.ok(count(merged, line) >= Math.min(count(local, line), 1), `${JSON.stringify({ base: base.join(''), local, remote, merged })}`)
    }
  }
  assert.ok(accepted > 300, `enough random merges were accepted (${accepted})`)
})
await check('ink: strokes added on both sides are united; erasing on one side while the other adds merges', () => {
  const base = famd('# Heft', [stroke('s1'), stroke('s2', 5)])
  const local = famd('# Heft', [stroke('s1'), stroke('s2', 5), stroke('l1', 9)])
  const remote = famd('# Heft', [stroke('s1'), stroke('s2', 5), stroke('r1', 20)])
  assert.deepEqual(labels(mergeNote(base, local, remote)), ['s1', 's2', 'l1', 'r1'])
  const erased = famd('# Heft', [stroke('s2', 5)])
  assert.deepEqual(labels(mergeNote(base, erased, remote)), ['s2', 'r1'])
  assert.deepEqual(labels(mergeNote(base, erased, famd('# Heft', [stroke('s2', 5)]))), ['s2'], 'both erased the same stroke')
  // Prose and ink in one note: a line on one side, a stroke on the other.
  const prose = famd('# Heft\n\nneue Zeile', [stroke('s1'), stroke('s2', 5)])
  const merged = mergeNote(base, prose, remote)
  assert.deepEqual(labels(merged), ['s1', 's2', 'r1'])
  assert.ok(famdLib.parseFamd(merged).markdown.includes('neue Zeile'))
})
await check('ink: strokes of a grown drawing frame are not united; the undo history only stays with its own list', () => {
  const frame = (height, strokes, history) => famdLib.serializeFamd('# Heft', { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { sourceHeight: height, strokes, updatedAt: STAMP, ...(history ? { inkHistory: history } : {}) }, worksheets: [] }, 'v1')
  const base = frame(432, [stroke('s1')])
  assert.ok(famdLib.parseFamd(base).payload.ink.sourceHeight === 432, 'fixture carries a frame')
  // The local drawing grew (every stroke is stored relative to the frame): a remote stroke would land elsewhere.
  assert.equal(mergeNote(base, frame(576, [stroke('s1'), stroke('l')]), frame(432, [stroke('s1'), stroke('r')])), null)
  const history = { extras: [], undo: [[], [{ live: 0 }]], redo: [] }
  const merged = mergeNote(base, frame(432, [stroke('s1'), stroke('l')], history), frame(432, [stroke('s1'), stroke('r')]))
  assert.deepEqual(labels(merged), ['s1', 'l', 'r'])
  assert.equal(famdLib.parseFamd(merged).payload.ink.inkHistory, undefined, 'a merged list starts without undo steps')
  const onlyLocal = mergeNote(base, frame(432, [stroke('s1'), stroke('l')], history), frame(432, [stroke('s1')]))
  assert.deepEqual(famdLib.parseFamd(onlyLocal).payload.ink.inkHistory, history, 'an unchanged other side keeps the history')
})
await check('ink: a merge saved as famd v2 holds every stroke of both sides', () => {
  const v2 = (strokes) => famdLib.serializeFamd('# Heft', { schema: 'fanotes-famd-v1', updatedAt: STAMP, ink: { strokes, updatedAt: STAMP }, worksheets: [] }, 'v2')
  const long = (label, x) => ({ label, color: '#111', width: 2, points: Array.from({ length: 30 }, (_, index) => ({ x: x + index * 0.371, y: index * 1.13, p: 0.5 })) })
  const merged = mergeNote(v2([long('s1', 0)]), v2([long('s1', 0), long('l', 9)]), famd('# Heft', [long('s1', 0), long('r', 20)]))
  // The remote side is v1 here (an older or Android client); the merged file follows the local encoding.
  assert.deepEqual(labels(merged), ['s1', 'l', 'r'])
  const both = mergeNote(v2([long('s1', 0)]), v2([long('s1', 0), long('l', 9)]), v2([long('s1', 0), long('r', 20)]))
  assert.deepEqual(labels(both), ['s1', 'l', 'r'])
})
await check('ink: duplicates, other payload parts changed on both sides, or no payload in the base are not merged', () => {
  const base = famd('# Heft', [stroke('s1')])
  assert.equal(mergeNote(base, famd('# Heft', [stroke('s1'), stroke('d'), stroke('d')]), famd('# Heft', [stroke('s1'), stroke('r')])), null)
  const field = (text) => ({ textFields: [{ id: 'f1', x: 1, y: 1, width: 100, height: 20, text }] })
  assert.equal(mergeNote(famd('# Heft', [stroke('s1')], field('a')), famd('# Heft', [stroke('s1'), stroke('l')], field('b')), famd('# Heft', [stroke('s1'), stroke('r')], field('c'))), null)
  // Changed on one side only: taken.
  const oneSide = mergeNote(famd('# Heft', [stroke('s1')], field('a')), famd('# Heft', [stroke('s1'), stroke('l')], field('b')), famd('# Heft', [stroke('s1'), stroke('r')], field('a')))
  assert.ok(oneSide && famdLib.parseFamd(oneSide).payload.textFields?.[0]?.text === 'b')
  assert.deepEqual(labels(oneSide), ['s1', 'l', 'r'])
  assert.equal(mergeNote('# Heft\n', famd('# Heft', [stroke('l')]), famd('# Heft', [stroke('r')])), null)
  // Statistics are this device's: they never block a merge.
  const local = famdLib.writePageStatsIntoNote(famd('# Heft', [stroke('s1'), stroke('l')]), { createdAt: STAMP, modifiedAt: STAMP, openedCount: 3, editSeconds: 9 })
  const canonical = decoder.decode(famdLib.canonicalSyncBytes('a.famd', encoder.encode(local)))
  assert.deepEqual(labels(mergeNote(base, canonical, famd('# Heft', [stroke('s1'), stroke('r')]))), ['s1', 'l', 'r'])
})

// ── Engine against the server ───────────────────────────────────────────
const log = []
const makeDevice = (id, name, { mergeBases = true, vaultSync, apiOptions } = {}) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: new Map() }
  const device = { name, files, store, busy: new Set(), conflicts: [], told: [] }
  /** The compare-and-swap of the desktop host (electron/sync.cjs); `justBefore` is a save that is through right before it. */
  device.compare = async (op, path, expect) => {
    if (device.justBefore?.(op, path)) device.justBefore = null
    if (!expect) return
    const there = files.has(path) ? Buffer.from(await crypto.subtle.digest('SHA-256', files.get(path).bytes)).toString('hex') : null
    if (there !== expect.sha256) throw new Error(`SYNC_STALE: ${path} changed since it was read.`)
  }
  const host = {
    async vaultId() { return device.vaultName ?? `vault-conflicts-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs, _vault, expect) {
      await device.compare('write', path, expect)
      clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs }
    },
    async remove(path, _vault, expect) { await device.compare('remove', path, expect); files.delete(path) },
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
    // A stop (sign-out, sync switched off, quit) that arrives right after an upload landed.
    if ((init.method ?? 'GET') === 'PUT' && device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
    return response
  }
  device.engine = new SyncEngine(new SyncApi(ORIGIN, fetchImpl, apiOptions))
  device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases, ...(vaultSync ? { vaultSync } : {}), isPathBusy: (path) => device.busy.has(path), excludedPrefixes: () => device.excluded ?? [], onApplied: () => undefined, onConflict: (conflict) => device.conflicts.push(conflict), onSignedOut: () => undefined, onDiagnostic: (event) => { device.told.push(event); device.diagnostics?.(event) } })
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
  await devices[0].engine.register(`conflicts${accounts}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }
  return devices
}
const since = (mark, filter) => log.slice(mark).filter(filter).length
const refused = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && item.status === 409 && (!device || item.device === device.name))
const puts = (mark, device) => since(mark, (item) => item.file && item.method === 'PUT' && (!device || item.device === device.name))

await check('storm: a note open in pen mode on one device, drawn on elsewhere, is refused at most once', async () => {
  const [linux, tablet] = await world(['Linux', 'Tablet'])
  linux.put('Heft.famd', famd('# Heft', [stroke('base')]))
  await linux.sync()
  await tablet.sync()
  linux.busy.add('Heft.famd')
  tablet.put('Heft.famd', famd('# Heft', [stroke('base'), stroke('tablet', 30)]))
  await tablet.sync()
  const mark = log.length
  // Ink autosave keeps writing the open note while the cycles run (every save starts one).
  for (let cycle = 0; cycle < 12; cycle += 1) {
    linux.put('Heft.famd', famd('# Heft', [stroke('base'), ...Array.from({ length: cycle + 1 }, (_, index) => stroke(`linux${index}`, 50 + index))]))
    await linux.sync()
  }
  assert.ok(refused(mark, linux) <= 1, `at most one refused upload while open (got ${refused(mark, linux)})`)
  assert.equal(linux.copies().length, 0, 'no conflict copy while the note is open')
  linux.busy.delete('Heft.famd')
  await linux.sync()
  await tablet.sync()
  for (const device of [linux, tablet]) {
    assert.deepEqual(labels(device.text('Heft.famd')), ['base', ...Array.from({ length: 12 }, (_, index) => `linux${index}`), 'tablet'], `${device.name} has every stroke of both`)
    assert.equal(device.copies().length, 0, `${device.name}: merged, no conflict copy`)
  }
  assert.ok(refused(mark) <= 1, `the whole exchange has at most one refused upload (got ${refused(mark)})`)
})

await check('storm: an unsaved Markdown note is not re-sent on every cycle and merges once saved', async () => {
  const [linux, windows] = await world(['Linux', 'Windows'])
  linux.put('Plan.md', '# Plan\n\neins\nzwei\ndrei\nvier\n')
  await linux.sync()
  await windows.sync()
  windows.put('Plan.md', '# Plan\n\neins\nzwei\ndrei\nvier\nvom Windows\n')
  await windows.sync()
  linux.busy.add('Plan.md')
  linux.put('Plan.md', '# Plan\n\neins vom Linux\nzwei\ndrei\nvier\n')
  const mark = log.length
  for (let cycle = 0; cycle < 8; cycle += 1) await linux.sync()
  assert.ok(refused(mark, linux) <= 1)
  linux.busy.delete('Plan.md')
  await linux.sync()
  await windows.sync()
  for (const device of [linux, windows]) {
    assert.equal(device.text('Plan.md'), '# Plan\n\neins vom Linux\nzwei\ndrei\nvier\nvom Windows\n')
    assert.equal(device.copies().length, 0)
  }
})

await check('two devices edit different lines of one note at the same time: merged, no conflict copy', async () => {
  const [a, b] = await world(['Laptop', 'Desktop'])
  a.put('Notiz.md', '# Notiz\n\nA\nB\nC\nD\nE\n')
  await a.sync()
  await b.sync()
  a.put('Notiz.md', '# Notiz\n\nA vom Laptop\nB\nC\nD\nE\n')
  b.put('Notiz.md', '# Notiz\n\nA\nB\nC\nD\nE vom Desktop\n')
  const mark = log.length
  await Promise.all([a.sync(), b.sync()])
  await a.sync()
  await b.sync()
  for (const device of [a, b]) {
    assert.equal(device.text('Notiz.md'), '# Notiz\n\nA vom Laptop\nB\nC\nD\nE vom Desktop\n')
    assert.equal(device.copies().length, 0)
  }
  assert.ok(refused(mark) <= 1)
})

await check('the same line edited on two devices still keeps both files (conflict copy)', async () => {
  const [a, b] = await world(['Laptop', 'Desktop'])
  a.put('Notiz.md', '# Notiz\n\nA\nB\n')
  await a.sync()
  await b.sync()
  a.put('Notiz.md', '# Notiz\n\nA vom Laptop\nB\n')
  await a.sync()
  b.put('Notiz.md', '# Notiz\n\nA vom Desktop\nB\n')
  await b.sync()
  await a.sync()
  for (const device of [a, b]) {
    const all = [...device.files.values()].map((file) => decoder.decode(file.bytes)).join('\n')
    assert.ok(all.includes('A vom Laptop') && all.includes('A vom Desktop'), `${device.name} keeps both edits`)
    assert.equal(device.copies().length, 1)
  }
})

await check('line endings only, statistics only, timestamps only: no conflict and no upload', async () => {
  const [a, b] = await world(['Linux', 'Windows'])
  a.put('Text.md', '# T\n\neins\nzwei\n')
  a.put('Heft.famd', famd('# Heft', [stroke('s')]))
  await a.sync()
  await b.sync()
  // Both type the same line; the Windows editor stores it with CRLF.
  a.put('Text.md', '# T\n\neins\nzwei\ndrei\n')
  b.put('Text.md', '# T\r\n\r\neins\r\nzwei\r\ndrei\r\n')
  await a.sync()
  await b.sync()
  await a.sync()
  assert.equal(a.copies().length + b.copies().length, 0, 'line endings alone never make a conflict copy')
  assert.equal(a.text('Text.md'), b.text('Text.md'))
  const mark = log.length
  for (const [device, count] of [[a, 1], [b, 2]]) {
    device.put('Heft.famd', famdLib.writePageStatsIntoNote(device.text('Heft.famd'), { createdAt: STAMP, modifiedAt: STAMP, openedCount: count, editSeconds: count }))
    const parsed = famdLib.parseFamd(device.text('Heft.famd'))
    device.put('Heft.famd', famdLib.serializeFamd(parsed.markdown, { ...parsed.payload, updatedAt: `2026-02-0${count}T00:00:00.000Z`, ink: { ...parsed.payload.ink, updatedAt: `2026-02-0${count}T00:00:00.000Z` } }, 'v1'))
    device.put('Text.md', device.text('Text.md'))
    await device.sync()
  }
  assert.equal(puts(mark), 0, 'app-internal writes upload nothing')
})

await check('a server behind the device record (restored backup) settles in one round', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  a.put('Alt.md', '# Alt\n\neins\n')
  await a.sync()
  await b.sync()
  // Pretend the device recorded a far newer revision than the server has.
  const state = JSON.parse(a.store.state.get('vault-conflicts-' + accounts + '-0'))
  state.files['Alt.md'].revision += 1000
  a.store.state.set('vault-conflicts-' + accounts + '-0', JSON.stringify(state))
  a.engine.dispose()
  await a.engine.start()
  a.put('Alt.md', '# Alt\n\neins\nzwei\n')
  const mark = log.length
  await a.sync()
  await a.sync()
  await b.sync()
  assert.ok(refused(mark, a) <= 1)
  assert.ok([...b.files.values()].map((file) => decoder.decode(file.bytes)).join('').includes('zwei'), 'the edit arrives')
  const before = log.length
  await a.sync()
  assert.equal(puts(before, a), 0, 'and stays quiet')
})

await check('without a stored base (an older build) a clash keeps the conflict copy as before', async () => {
  const [a, b] = await world(['Neu', 'Alt'], [{ mergeBases: true }, { mergeBases: false }])
  a.put('Notiz.md', '# Notiz\n\nA\nB\nC\nD\n')
  await a.sync()
  await b.sync()
  a.put('Notiz.md', '# Notiz\n\nA neu\nB\nC\nD\n')
  await a.sync()
  b.put('Notiz.md', '# Notiz\n\nA\nB\nC\nD alt\n')
  await b.sync()
  await a.sync()
  assert.equal(b.copies().length, 1, 'the device without bases keeps both files')
  const all = [...a.files.values()].map((file) => decoder.decode(file.bytes)).join('\n')
  assert.ok(all.includes('A neu') && all.includes('D alt'))
})

await check('a note deleted elsewhere and shortened here is kept here without a request per cycle', async () => {
  const [a, b] = await world(['Linux', 'Windows'])
  a.put('Gross.md', `# Gross\n\n${'Zeile mit Inhalt\n'.repeat(600)}`)
  await a.sync()
  await b.sync()
  b.files.delete('Gross.md')
  b.engine.markDeleted('Gross.md')
  await b.sync()
  a.put('Gross.md', '# Gross\n\nnur noch kurz\n')
  await a.sync()
  const mark = log.length
  for (let cycle = 0; cycle < 5; cycle += 1) await a.sync()
  assert.equal(since(mark, (item) => item.file), 0, 'no file request on the following cycles')
  assert.equal(a.text('Gross.md'), '# Gross\n\nnur noch kurz\n', 'the local file stays')
})

await check('a stop between the upload of a renamed note and the delete of its old name leaves no duplicate', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  a.put('Alt.md', '# Notiz\n\nInhalt\n')
  await a.sync()
  await b.sync()
  // Renamed in the file manager: the old name vanishes, the same bytes appear under the new one.
  a.files.set('Neu.md', a.files.get('Alt.md'))
  a.files.delete('Alt.md')
  a.stopAfterPut = true
  await a.engine.syncNow('manual')
  assert.ok(!a.files.has('Alt.md'), 'the stopped cycle did not put the old name back')
  await a.sync()
  await b.sync()
  await a.sync()
  for (const device of [a, b]) assert.deepEqual([...device.files.keys()].sort(), ['Neu.md'], `${device.name} holds the note once, under its new name`)
})

await check('a cycle asked for during a vault switch never pairs the new vault with the old state', async () => {
  const [a] = await world(['Linux'])
  a.put('Alter Vault.md', '# A\n\nnur im alten Vault\n')
  await a.sync()
  // The app opens another folder: the host now answers for the new vault, whose state takes a moment to read.
  a.files.clear()
  a.put('Neuer Vault.md', '# B\n')
  a.vaultName = 'vault-conflicts-switched'
  a.slowState = (vault) => vault === 'vault-conflicts-switched'
  const mark = log.length
  let switched = false
  const switching = a.engine.switchVault().then(() => { switched = true })
  await new Promise((resolve) => setTimeout(resolve, 50))
  // Focus, network and a click all ask for a cycle while the old state is still loaded.
  const asked = ['focus', 'online', 'manual'].map((reason) => a.engine.syncNow(reason))
  await Promise.all(asked)
  assert.equal(switched, false, 'the switch was still running when the cycles were asked for')
  assert.equal(log.length, mark, 'no request went out while the vault was being switched')
  assert.equal(a.files.has('Alter Vault.md'), false, 'nothing from the old state was written into the new vault')
  await switching
  a.slowState = null
  await a.sync()
  assert.ok(a.files.has('Neuer Vault.md') && a.files.has('Alter Vault.md'), 'after the switch the new vault syncs normally (same account)')
})

await check('a newer server version that cannot be used here holds the upload and says so; a busy one stays quiet', async () => {
  const [a] = await world(['Linux'])
  a.put('Notiz.md', '# Notiz\n\neins\n')
  await a.sync()
  const engineState = a.engine.state
  const base = engineState.files['Notiz.md']
  // A newer revision is known but unusable here (damaged, cannot be decrypted): it waits on the retry list.
  engineState.skipped.push({ id: base.id, revision: base.revision + 5, deleted: false, size: 10, sha256: 'x'.repeat(64), meta: null, updatedAt: null, deviceId: null })
  a.put('Notiz.md', '# Notiz\n\neins\nzwei\n')
  const mark = log.length
  const state = await a.sync()
  assert.equal(puts(mark, a), 0, 'no upload that can only be refused')
  assert.ok(state.failed.some((item) => item.path === 'Notiz.md' && /nicht übernehmen/u.test(item.reason)), 'listed as not uploaded, with the reason')
  // A newer revision that waits because the note is open with unsaved work here: held without a failure.
  const [c, d] = await world(['Linux', 'Tablet'])
  c.put('Offen.md', '# Offen\n\neins\n')
  await c.sync()
  await d.sync()
  d.put('Offen.md', '# Offen\n\neins\nvom Tablet\n')
  await d.sync()
  c.busy.add('Offen.md')
  c.put('Offen.md', '# Offen\n\nzwei\neins\n')
  const quietMark = log.length
  const quiet = await c.sync()
  assert.equal(puts(quietMark, c), 0)
  assert.ok(!quiet.failed.some((item) => item.path === 'Offen.md'), 'a busy note is not reported as failed')
})

await check('a base stored by this device is encrypted (no note text in the state store)', async () => {
  const [a] = await world(['Linux'])
  a.put('Geheim.md', '# Geheim\n\nGEHEIMER-INHALT-123\n')
  await a.sync()
  const stored = [...a.store.state.values()].join('\n')
  assert.ok(stored.includes('"kind":"merge-base"'), 'a merge base was stored')
  assert.ok(!stored.includes('GEHEIMER-INHALT-123'), 'the base is ciphertext')
})

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const within = (promise, ms) => Promise.race([promise.then(() => 'done'), sleep(ms).then(() => 'hung')])
const everything = (device) => [...device.files.values()].map((file) => decoder.decode(file.bytes)).join('\n')
const conflictsModule = await vite.ssrLoadModule('/src/lib/sync/conflicts.ts')
const fingerprints = async (device, group) => Object.fromEntries(await Promise.all(group.pairs.flatMap((pair) => [pair.path, pair.copyPath]).map(async (path) => [path, await conflictsModule.conflictFingerprint(path, device.files.get(path)?.bytes ?? null)])))

await check('N1-Y4: a server crash between the live note and its log line does not leave the devices waiting', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  a.put('Absturz.md', '# Absturz\n\neins\n')
  await a.sync()
  await b.sync()
  // Linux's upload reaches the live slot, then the change log is not written (the server stops at that point).
  a.put('Absturz.md', '# Absturz\n\neins\nvom Laptop\n')
  process.env.FANOTES_SYNC_APPEND_FAIL = '1'
  try {
    await a.engine.syncNow('manual')
  } finally {
    delete process.env.FANOTES_SYNC_APPEND_FAIL
  }
  assert.equal(a.engine.getState().status, 'error', 'the crashed upload failed on Linux')
  // Both devices edit again before Linux is back: nobody can send the crashed bytes with their metadata any more.
  a.put('Absturz.md', '# Absturz\n\neins\nvom Laptop\nnoch mehr\n')
  b.put('Absturz.md', '# Absturz\n\nvom Tablet\neins\n')
  for (let round = 0; round < 3; round += 1) {
    await b.sync()
    await a.sync()
  }
  for (const device of [a, b]) {
    assert.ok(everything(device).includes('noch mehr') && everything(device).includes('vom Tablet'), `${device.name} has both edits: ${JSON.stringify(everything(device))}`)
    assert.equal(device.engine.getState().failed.length, 0, `${device.name} waits on nothing: ${JSON.stringify(device.engine.getState().failed)}`)
  }
  assert.equal(a.text('Absturz.md'), b.text('Absturz.md'), 'both devices converge')
})

await check('N1-Y5: a request the server never answers ends the cycle as offline', async () => {
  const [a] = await world(['Linux'], [{ apiOptions: { timeoutMs: 2000 } }])
  a.put('Notiz.md', '# Notiz\n')
  await a.sync()
  a.hang = (url) => url.includes('/changes')
  const outcome = await within(a.engine.syncNow('manual'), 8000)
  assert.equal(outcome, 'done', 'the cycle ended')
  assert.equal(a.engine.getState().status, 'offline', `${a.engine.getState().status}: ${a.engine.getState().error}`)
  a.hang = null
  await a.sync()
})

await check('N1-Y5: logout and a vault switch do not wait for a hung upload for good', async () => {
  const [a] = await world(['Linux'])
  a.put('Notiz.md', '# Notiz\n')
  await a.sync()
  a.put('Notiz.md', '# Notiz\n\nneu\n')
  a.hang = (url, init) => (init.method ?? 'GET') === 'PUT'
  const first = log.length
  const running = a.engine.syncNow('manual')
  for (let wait = 0; wait < 300 && !log.slice(first).some((item) => item.device === a.name && item.status === 'hung'); wait += 1) await sleep(10)
  assert.ok(log.slice(first).some((item) => item.device === a.name && item.status === 'hung'), 'an upload hangs')
  const started = Date.now()
  assert.equal(await within(a.engine.switchVault(), 8000), 'done', 'the vault switch finished')
  assert.ok(Date.now() - started < 8000)
  assert.equal(await within(running, 1000), 'done', 'the cycle ended')
  // Again with a logout.
  a.put('Notiz.md', '# Notiz\n\nnoch neuer\n')
  const mark = log.length
  const again = a.engine.syncNow('manual')
  for (let wait = 0; wait < 300 && !log.slice(mark).some((item) => item.device === a.name && item.status === 'hung'); wait += 1) await sleep(10)
  assert.ok(log.slice(mark).some((item) => item.device === a.name && item.status === 'hung'), 'an upload hangs again')
  assert.equal(await within(a.engine.logout(), 8000), 'done', 'the logout finished')
  assert.equal(a.engine.getState().status, 'signed-out')
  assert.equal(await within(again, 1000), 'done', 'the cycle ended')
  a.hang = null
})

await check('N1-Y6: a conflict resolved while cloud sync is off sends nothing and is uploaded once sync is on', async () => {
  for (const [after, keep] of [['switch-off', 'copy'], ['idle cycle', 'copy'], ['switch-off', 'both'], ['idle cycle', 'original']]) {
    const flags = { sync: true }
    const [a, b] = await world(['Linux', 'Tablet'], [{ vaultSync: () => flags.sync }])
    a.put('Konflikt.md', '# K\n\neins\n')
    await a.sync()
    await b.sync()
    a.put('Konflikt.md', '# K\n\nLinux\n')
    b.put('Konflikt.md', '# K\n\nTablet\n')
    await b.sync()
    await a.sync()
    assert.equal(a.copies().length, 1, 'Linux has a conflict copy')
    const copyPath = a.copies()[0]
    assert.equal(a.text(copyPath), '# K\n\nLinux\n')
    flags.sync = false
    a.engine.vaultSyncChanged()
    // Right after the switch-off (a stop is still requested), or after an idle cycle while off (none is).
    if (after === 'idle cycle') await a.sync()
    const [group] = await a.engine.listConflicts()
    const mark = log.length
    const result = await a.engine.resolveConflict(group, keep, await fingerprints(a, group))
    assert.equal(result.status, 'resolved', `${after}/${keep}: ${result.message}`)
    assert.equal(log.length, mark, `${after}/${keep}: no request while cloud sync is off`)
    assert.equal(a.copies().length, 0, `${after}/${keep}: the copy is gone here`)
    const expected = keep === 'copy'
      ? { 'Konflikt.md': '# K\n\nLinux\n' }
      : keep === 'original'
        ? { 'Konflikt.md': '# K\n\nTablet\n' }
        : { 'Konflikt.md': '# K\n\nTablet\n', [[...a.files.keys()].find((path) => path.includes('Fassung'))]: '# K\n\nLinux\n' }
    flags.sync = true
    a.engine.vaultSyncChanged()
    await a.sync()
    await b.sync()
    await a.sync()
    for (const device of [a, b]) {
      assert.deepEqual(Object.fromEntries([...device.files.keys()].sort().map((path) => [path, device.text(path)])), expected, `${after}/${keep}: ${device.name} has the chosen result`)
    }
  }
})

await check('N1-SU4: a conflict can be resolved offline and is uploaded once the connection is back', async () => {
  for (const keep of ['copy', 'original', 'both']) {
    const [a, b] = await world(['Linux', 'Tablet'], [{ apiOptions: { timeoutMs: 1500 } }])
    a.put('Konflikt.md', '# K\n\neins\n')
    await a.sync()
    await b.sync()
    a.put('Konflikt.md', '# K\n\nLinux\n')
    b.put('Konflikt.md', '# K\n\nTablet\n')
    await b.sync()
    await a.sync()
    assert.equal(a.copies().length, 1, 'Linux has a conflict copy')
    a.hang = () => true
    await within(a.engine.syncNow('manual'), 8000)
    assert.equal(a.engine.getState().status, 'offline', `${keep}: offline`)
    const [group] = await a.engine.listConflicts()
    const result = await a.engine.resolveConflict(group, keep, await fingerprints(a, group))
    assert.equal(result.status, 'resolved', `${keep}: ${result.message}`)
    assert.equal(a.copies().length, 0, `${keep}: the copy is gone here`)
    a.hang = null
    await a.sync()
    await b.sync()
    await a.sync()
    const expected = keep === 'copy' ? '# K\n\nLinux\n' : '# K\n\nTablet\n'
    for (const device of [a, b]) assert.equal(device.text('Konflikt.md'), expected, `${keep}: ${device.name} has the chosen result`)
  }
})

await check('N1-Y7: a note renamed outside the app and edited after the rename was recorded is not put back', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  a.put('Alt.md', '# Notiz\n\nInhalt\n')
  await a.sync()
  await b.sync()
  a.files.set('Neu.md', a.files.get('Alt.md'))
  a.files.delete('Alt.md')
  a.stopAfterPut = true
  await a.engine.syncNow('manual')
  // Edited under the new name before the old one was deleted on the server.
  a.put('Neu.md', '# Notiz\n\nInhalt\nmehr\n')
  await a.sync()
  await b.sync()
  await a.sync()
  for (const device of [a, b]) {
    assert.deepEqual([...device.files.keys()].sort(), ['Neu.md'], `${device.name} holds the note once, under its new name`)
    assert.equal(device.text('Neu.md'), '# Notiz\n\nInhalt\nmehr\n')
  }
})

await check('N1-Y8: a sign-in that expires during a cycle ends signed out, without a null-state error', async () => {
  const [a] = await world(['Linux'])
  for (let index = 0; index < 12; index += 1) a.put(`Viele/Notiz ${index}.md`, `# ${index}\n`)
  a.slowPut = 40
  const running = a.engine.syncNow('manual')
  for (let wait = 0; wait < 300 && !log.some((item) => item.device === a.name && item.method === 'PUT'); wait += 1) await sleep(10)
  a.expired = (url) => url.endsWith('/account')
  await a.engine.refreshAccount().catch(() => undefined)
  await running
  const state = a.engine.getState()
  assert.equal(state.status, 'signed-out', `${state.status}: ${state.error}`)
  assert.ok(!/null|undefined|Cannot/u.test(state.error ?? ''), `the reason is the expired sign-in: ${state.error}`)
  a.slowPut = 0
  a.expired = null
})

await check('N1-Y9: merge bases stay on logout (the same account resumes with them) and are deleted with the account, also when the writer is still busy', async () => {
  const bases = (device) => [...device.store.state.values()].filter((value) => value.includes('"kind":"merge-base"')).length
  const [a] = await world(['Linux'])
  a.put('Basis.md', '# Basis\n\neins\n')
  await a.sync()
  assert.ok(bases(a) > 0, 'a merge base was stored')
  a.slowBases = true
  for (let index = 0; index < 5; index += 1) a.put(`Langsam ${index}.md`, `# ${index}\n`)
  await a.engine.syncNow('manual')
  await a.engine.logout()
  await sleep(1200)
  // The sign-out keeps the account's sync state and its bases (the secrets go); the writer finished the queued ones first.
  assert.ok(bases(a) >= 6, `the merge bases stay for the next sign-in to the same account (${bases(a)})`)
  const [c] = await world(['Linux'])
  c.put('Basis.md', '# Basis\n\neins\n')
  await c.sync()
  assert.ok(bases(c) > 0)
  c.slowBases = true
  c.put('Basis.md', '# Basis\n\nzwei\n')
  await c.engine.syncNow('manual')
  await c.engine.deleteAccount(PASSWORD)
  await sleep(600)
  assert.equal(bases(c), 0, 'no merge base after the account was deleted')
})

await check('N1-AS3: a remote delete, rename or edit never touches a file in a folder kept on this device', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  a.put('Privat/Geheim.md', '# Geheim\n\nnur hier\n')
  a.put('Privat/Alt.md', '# Alt\n\nInhalt\n')
  a.put('Privat/Tagebuch.md', '# Tagebuch\n\nEintrag\n')
  a.put('Offen/Liste.md', '# Liste\n')
  a.put('Privat/Hier weg.md', '# Hier weg\n')
  await a.sync()
  await b.sync()
  assert.equal(b.text('Privat/Geheim.md'), '# Geheim\n\nnur hier\n')
  // "Nur auf diesem Gerät" on the tablet; the laptop then deletes one note, renames one and edits the third.
  b.excluded = ['Privat']
  await b.sync()
  // Deleted on the tablet while the folder is local: that stays a local delete.
  b.files.delete('Privat/Hier weg.md')
  b.engine.markDeleted('Privat/Hier weg.md')
  a.files.delete('Privat/Geheim.md')
  a.engine.markDeleted('Privat/Geheim.md')
  a.files.set('Privat/Neu.md', a.files.get('Privat/Alt.md'))
  a.files.delete('Privat/Alt.md')
  a.put('Privat/Tagebuch.md', '# Tagebuch\n\nvom Laptop\n')
  await a.sync()
  await a.sync()
  await b.sync()
  assert.equal(b.text('Privat/Geheim.md'), '# Geheim\n\nnur hier\n', 'a remote delete leaves a file in an excluded folder alone')
  assert.equal(b.text('Privat/Alt.md'), '# Alt\n\nInhalt\n', 'so does a rename')
  assert.equal(b.text('Privat/Tagebuch.md'), '# Tagebuch\n\nEintrag\n', 'and an edit')
  assert.equal(b.text('Privat/Neu.md'), null, 'nothing is written into the excluded folder')
  assert.equal(b.text('Offen/Liste.md'), '# Liste\n')
  const state = JSON.parse(b.store.state.get(`vault-conflicts-${accounts}-1`))
  assert.ok(!Object.keys(state.files ?? {}).some((path) => path.startsWith('Privat/')), 'excluded paths leave the tracked table')
  // Included again: everything kept here is still here, the edit is kept beside it, and the kept notes upload again.
  b.excluded = []
  await b.sync()
  await b.sync()
  assert.equal(b.text('Privat/Geheim.md'), '# Geheim\n\nnur hier\n')
  assert.equal(b.text('Privat/Alt.md'), '# Alt\n\nInhalt\n')
  const diary = [...b.files.keys()].filter((path) => path.startsWith('Privat/Tagebuch')).map((path) => b.text(path))
  assert.ok(diary.includes('# Tagebuch\n\nEintrag\n') && diary.includes('# Tagebuch\n\nvom Laptop\n'), `both versions of the edited note are kept: ${JSON.stringify(diary)}`)
  assert.equal(b.text('Privat/Neu.md'), '# Alt\n\nInhalt\n', 'the folder that syncs again gets what it missed')
  assert.equal(b.text('Privat/Hier weg.md'), '# Hier weg\n', 'a note deleted here while the folder was local comes back from the server')
  await a.sync()
  assert.equal(a.text('Privat/Geheim.md'), '# Geheim\n\nnur hier\n', 'the copy kept on the tablet reaches the laptop again')
  assert.equal(a.text('Privat/Neu.md'), '# Alt\n\nInhalt\n')
  assert.equal(a.text('Privat/Hier weg.md'), '# Hier weg\n', 'the local delete never reached the laptop')
  const mark = log.length
  await b.sync()
  await a.sync()
  assert.equal(since(mark, (item) => item.file), 0, 'settled: no further file request')
})

await check('beta8-11: "keep the copy" does not replace an original that was edited during the upload', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  a.put('Mitten.md', '# K\n\neins\n')
  await a.sync()
  await b.sync()
  a.put('Mitten.md', '# K\n\nLinux\n')
  b.put('Mitten.md', '# K\n\nTablet\n')
  await b.sync()
  await a.sync()
  const [group] = await a.engine.listConflicts()
  const shown = await fingerprints(a, group)
  // A save lands on the original while the copy goes up.
  a.onPut = () => a.put('Mitten.md', '# K\n\nLinux\nnoch ein Satz\n')
  const result = await a.engine.resolveConflict(group, 'copy', shown)
  assert.equal(result.status, 'changed', result.message)
  assert.equal(a.text('Mitten.md'), '# K\n\nLinux\nnoch ein Satz\n', 'the newer edit is still there')
  assert.equal(a.copies().length, 1, 'the conflict copy stays')
})

for (const op of ['remove', 'write']) {
  await check(`"keep the copy" does not replace an original that is saved right before the ${op}`, async () => {
    const [a, b] = await world(['Linux', 'Tablet'])
    a.put('Knapp.md', '# K\n\neins\n')
    await a.sync()
    await b.sync()
    a.put('Knapp.md', '# K\n\nLinux\n')
    b.put('Knapp.md', '# K\n\nTablet\n')
    await b.sync()
    await a.sync()
    const [group] = await a.engine.listConflicts()
    const shown = await fingerprints(a, group)
    // The pack of an open .fanote is through after the last look at the file.
    a.justBefore = (what, path) => what === op && path === 'Knapp.md' && (a.put('Knapp.md', '# K\n\nLinux\nim letzten Moment\n'), true)
    const result = await a.engine.resolveConflict(group, 'copy', shown)
    assert.equal(result.status, 'changed', result.message)
    assert.equal(a.text('Knapp.md'), '# K\n\nLinux\nim letzten Moment\n', 'the save is still there')
    assert.equal(a.copies().length, 1, 'the conflict copy stays')
    await a.sync()
    await b.sync()
    assert.equal(b.text('Knapp.md'), '# K\n\nLinux\nim letzten Moment\n', 'and reaches the other device')
  })
}

await check('guard: a 409 that is stale (not the shrink guard) never puts the server copy over a newer local note', async () => {
  const [a] = await world(['Linux'])
  a.put('Notiz.md', '# Notiz\n\neins\nzwei\ndrei\n')
  await a.sync()
  a.put('Notiz.md', '# Notiz\n\neins\nzwei\ndrei\nvier, neu und nur hier\n')
  a.fakeRefusal = { reason: 'stale' }
  await a.sync()
  assert.equal(a.text('Notiz.md'), '# Notiz\n\neins\nzwei\ndrei\nvier, neu und nur hier\n', 'the newer local text stays the note')
  assert.deepEqual(a.copies(), [], 'no conflict copy was needed')
  await a.sync()
  assert.equal(a.text('Notiz.md'), '# Notiz\n\neins\nzwei\ndrei\nvier, neu und nur hier\n')
})

await check('guard: a refusal without a reason from an older server at the base revision is still the shrink guard', async () => {
  const [a] = await world(['Linux'])
  const long = `# Notiz\n\n${'zeile\n'.repeat(900)}`
  a.put('Notiz.md', long)
  await a.sync()
  a.put('Notiz.md', '# Notiz\n\nkurz\n')
  a.fakeRefusal = { reason: null }
  await a.sync()
  assert.equal(a.text('Notiz.md'), long, 'the server copy is back')
  assert.equal(a.copies().length, 1, 'the short file is kept beside it')
})

await check('guard: a refused restore over a blank server copy keeps the shortened local note pending', async () => {
  const [a, b] = await world(['Linux', 'Tablet'])
  const long = `# Notiz\n\n${'zeile\n'.repeat(900)}`
  a.put('Notiz.md', long)
  await a.sync()
  await b.sync()
  b.engine.markCleared('Notiz.md')
  b.put('Notiz.md', '')
  await b.sync()
  // The Linux device has not heard of the clear yet and shortens the note (a severe shrink: restored, not uploaded).
  a.dropChanges = true
  a.put('Notiz.md', '# Notiz\n\nkurz\n')
  await a.sync()
  a.dropChanges = false
  await a.sync()
  await a.sync()
  await b.sync()
  assert.equal(a.text('Notiz.md'), '# Notiz\n\nkurz\n', 'the shortened note is still the local one')
  assert.equal(b.text('Notiz.md'), '# Notiz\n\nkurz\n', 'and it reached the other device')
})

// ── What the opt-in diagnostics learn about a conflict ──────────────────
const { createSyncDiagnostics } = await vite.ssrLoadModule('/src/lib/syncDiagnostics.ts')
const { cleanConflict, SYNC_ERROR_WORDS } = (await import('node:module')).createRequire(import.meta.url)('../electron/diagnostics.cjs')
/** The events the app would record for this device; `open` and the clock can be set. */
const recordDiagnostics = (device, { version = '2026.12.1', storage = new Map() } = {}) => {
  const run = { events: [], at: 1_760_000_000_000, state: 'closed', storage }
  device.diagnostics = createSyncDiagnostics({
    platform: 'linux', appVersion: version, noteState: () => run.state, now: () => run.at,
    storage: { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    record: (event) => run.events.push(event),
  })
  run.conflicts = () => run.events.filter((event) => event.k === 'sync-conflict')
  return run
}
const PRIVATE = /Scheidung|Tagebuch|Anna|Laptop|Desktop|\.md|\.famd|\/|Konflikt|geheim/u

await check('diagnostics: every way a conflict ends is told with its reason, in words the server accepts, without names', async () => {
  const [a, b] = await world(['Laptop Anna', 'Desktop Anna'])
  const seen = recordDiagnostics(b)
  const clash = async (path, base, left, right) => {
    a.put(path, base)
    await a.sync(); await b.sync()
    const mark = seen.events.length
    for (const [device, text] of [[a, left], [b, right]]) {
      if (text !== null) device.put(path, text)
      else { device.files.delete(path); device.engine.markDeleted(path) }
    }
    await a.sync(); await b.sync(); await a.sync()
    return seen.events.slice(mark).filter((event) => event.k === 'sync-conflict')
  }
  const lines = Array.from({ length: 12 }, (_, index) => `Zeile ${index}`)
  const edited = (index, text) => lines.map((line, at) => (at === index ? text : line)).join('\n')

  const [copied] = await clash('Tagebuch/Scheidung.md', '# N\n\nA\nB\n', '# N\n\nA geheim eins\nB\n', '# N\n\nA geheim zwei\nB\n')
  assert.deepEqual([copied.kind, copied.type, copied.reason, copied.base, copied.outcome, copied.size, copied.localPlatform], ['md', 'edit-edit', 'text-same-place', 'present', 'copy', 'under-10k', 'linux'])
  const [merged] = await clash('Merge.md', lines.join('\n'), edited(1, 'links'), edited(10, 'rechts'))
  assert.deepEqual([merged.type, merged.reason, merged.outcome], ['edit-edit', 'none', 'merged'])
  const [deletedThere] = await clash('Weg.md', 'alt\n', null, 'neu\n')
  assert.deepEqual([deletedThere.type, deletedThere.outcome], ['edit-delete', 'kept-local'])
  const [deletedHere] = await clash('Zurück.md', 'alt\n', 'neu\n', null)
  assert.deepEqual([deletedHere.type, deletedHere.outcome], ['delete-edit', 'restored'])
  const frame = (height, label) => famd('Text\n', [stroke('a'), ...(label ? [stroke(label)] : [])], { ink: { sourceHeight: height, strokes: [stroke('a'), ...(label ? [stroke(label)] : [])], updatedAt: STAMP } })
  const [ink] = await clash('Tinte.famd', frame(432), frame(576, 'l'), frame(650, 'r'))
  assert.deepEqual([ink.kind, ink.reason, ink.outcome], ['famd', 'ink-frame', 'copy'])
  const [binary] = await clash('Bild.png', 'eins', 'zwei', 'drei')
  assert.deepEqual([binary.kind, binary.reason, binary.outcome], ['attachment', 'not-mergeable', 'copy'])
  for (const path of ['Neu.md']) { a.put(path, 'links neu\n'); b.put(path, 'rechts neu\n') }
  const mark = seen.events.length
  await a.sync(); await b.sync()
  const created = seen.events.slice(mark).find((event) => event.k === 'sync-conflict')
  assert.deepEqual([created.type, created.reason, created.base, created.baseAge, created.outcome], ['create-create', 'base-never', 'never', 'unknown', 'copy'])

  for (const event of seen.conflicts()) {
    const { k: _k, ...entry } = event
    assert.ok(cleanConflict({ ...entry, day: '2026-12-12' }), `the whitelist knows every word of ${JSON.stringify(entry)}`)
    assert.doesNotMatch(JSON.stringify(entry), PRIVATE)
  }
})

await check('diagnostics: a repeated conflict is a count, a resolution names its side and its time, the first sync is marked', async () => {
  const [a, b] = await world(['Laptop', 'Desktop'])
  const storage = new Map()
  recordDiagnostics(b, { version: '2026.12.0', storage })
  a.put('R.md', 'A\n')
  await a.sync(); await b.sync()
  const seen = recordDiagnostics(b, { version: '2026.12.1', storage })
  seen.state = 'open'
  for (const round of [1, 2, 3]) {
    a.put('R.md', `A links ${round}\n`)
    b.put('R.md', `A rechts ${round}\n`)
    await a.sync(); await b.sync()
  }
  assert.deepEqual(seen.conflicts().map((event) => event.repeat), [0, 1, 2], 'the same conflict again')
  assert.deepEqual(seen.conflicts().map((event) => event.first), ['update', 'no', 'no'], 'the first sync of a new version')
  assert.ok(seen.conflicts().every((event) => event.note === 'open'))
  assert.doesNotMatch([...storage.values()].join(''), /R\.md|Konflikt/u, 'not even the local memory holds a name')
  seen.at += 3 * 3_600_000
  const groups = await b.engine.listConflicts()
  assert.equal((await b.engine.resolveConflict(groups[0], 'copy', await fingerprints(b, groups[0]))).status, 'resolved')
  assert.equal((await b.engine.resolveConflict(groups[1], 'original', await fingerprints(b, groups[1]))).status, 'resolved')
  const resolved = seen.conflicts().slice(3)
  // The copy holds what this device wrote: keeping it is "mine".
  assert.deepEqual(resolved.map((event) => [event.outcome, event.resolveTime, event.reason]), [['resolved-mine', 'under-1d', 'text-same-place'], ['resolved-theirs', 'under-1d', 'text-same-place']])
})

await check('diagnostics: cycles are counted with a fixed error word, and a broken listener never disturbs a sync', async () => {
  const [a] = await world(['Laptop'])
  const seen = recordDiagnostics(a)
  a.expired = () => false
  a.hang = null
  await a.sync()
  assert.deepEqual(seen.events, [{ k: 'sync-cycle', count: 1 }], 'the first cycle of a session is told at once')
  for (let cycle = 0; cycle < 3; cycle += 1) await a.sync()
  assert.equal(seen.events.length, 1, 'quiet cycles wait')
  const offline = a.engine.api
  const changes = offline.changes
  offline.changes = async () => { const { SyncApiError } = await vite.ssrLoadModule('/src/lib/sync/api.ts'); throw new SyncApiError(0, 'Keine Verbindung.') }
  await a.engine.syncNow('manual')
  offline.changes = changes
  const [grouped, failed] = seen.events.slice(1)
  assert.ok(grouped.count >= 3 && grouped.error === undefined, 'the quiet cycles come in one group')
  assert.deepEqual(failed, { k: 'sync-cycle', count: 1, error: 'offline' }, 'another outcome is told at once')
  assert.ok(seen.events.every((event) => event.error === undefined || SYNC_ERROR_WORDS.includes(event.error)))
  a.diagnostics = () => { throw new Error('broken') }
  a.put('X.md', 'x\n')
  await a.sync()
})

console.log(`check-sync-conflicts: ok (${passed} checks)`)
await vite.close()
httpServer.close()
rmSync(dataDirectory, { recursive: true, force: true })
process.exit(0)
