// Sync safety fuzz: random interleavings of local edits, remote edits, app-internal writes, renames, deletes,
// busy (open, unsaved) notes and offline periods across 2-3 simulated devices of one account, against the real
// server module on localhost (temp data dir, throwaway accounts) and the real engine (src/lib/sync/engine.ts).
//
// Every user edit adds a unique marker (a line in Markdown or the prose of a .famd, a stroke in a .famd); erasing a
// line or stroke, or deleting a file, removes the markers this device could see. Invariants, checked per seed:
//   1. No user content is lost: after the devices settle, every marker that no device removed on purpose is in
//      every vault (in the note, a merge of it, or a conflict copy).
//   2. Convergence: all vaults hold the same paths with the same content (page statistics stay local).
//   3. No upload loops: a device never sends a second upload that the server refuses (409) from the same base
//      revision of the same file, and a cycle sends at most a small bounded number of requests per changed file.
//   4. Quiet: once settled, more cycles send nothing; app-internal writes (statistics, timestamps, identical
//      rewrites) on every device send nothing either.
//   5. A folder kept on one device only ("Nur auf diesem Gerät", toggled at random): while it is excluded there the
//      engine never writes or removes a file in it on that device, whatever the other devices do. Once it syncs
//      again, invariants 1, 2 and 4 hold as before (what was deleted or renamed elsewhere meanwhile may come back).
//
//   node scripts/check-sync-fuzz.mjs                 fast seed set (CI)
//   SYNC_FUZZ_SEEDS=500 node scripts/check-sync-fuzz.mjs           500 seeds from 1
//   SYNC_FUZZ_SEED=1234 SYNC_FUZZ_DEBUG=1 node scripts/check-sync-fuzz.mjs   one seed with a trace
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

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-fuzz-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '100000'
process.env.FANOTES_SYNC_LOG = 'off'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const silence = console.log
// The server logs one JSON line per request; thousands of them would bury the result.
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; silence(...args) }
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
const famdLib = await vite.ssrLoadModule('/src/lib/famd.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const nodeFetch = globalThis.fetch
const PASSWORD = 'korrektes pferd batterie'
const DEBUG = process.env.SYNC_FUZZ_DEBUG === '1'

const mulberry32 = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}

// ── Note contents ───────────────────────────────────────────────────────
const STAMP = '2026-01-01T00:00:00.000Z'
const strokeOf = (marker, index) => ({ label: marker, color: '#222', width: 2, points: Array.from({ length: 6 }, (_, at) => ({ x: index * 10 + at, y: at, p: 0.5 })) })
const famdText = (prose, strokes, updatedAt = STAMP) => famdLib.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt, ink: { strokes, updatedAt }, worksheets: [] }, 'v1')
const readFamd = (text) => {
  const parsed = famdLib.parseFamd(text)
  return { prose: parsed.markdown, strokes: Array.isArray(parsed.payload?.ink?.strokes) ? parsed.payload.ink.strokes : [], payload: parsed.payload }
}
const markersIn = (text) => new Set(text.match(/m[0-9]+x[0-9]+/gu) ?? [])
/** What the sync compares: page statistics are local and note timestamps do not make a different note. */
const canonical = (path, bytes) => decoder.decode(famdLib.identitySyncBytes(path, bytes) ?? famdLib.canonicalSyncBytes(path, bytes))

// ── One run (seed) ──────────────────────────────────────────────────────
const runSeed = async (seed) => {
  const random = mulberry32(seed)
  const pick = (list) => list[Math.floor(random() * list.length)]
  const chance = (p) => random() < p
  let markerCounter = 0
  const created = new Set()
  const removedOnPurpose = new Set()
  const newMarker = () => { markerCounter += 1; const marker = `m${seed}x${markerCounter}`; created.add(marker); return marker }
  const trace = []
  const note = (line) => { trace.push(line); if (DEBUG) silence(line) }

  // Request log for the loop invariant: every refused upload from one base of one file, per device.
  const refusedFrom = new Map()
  // Who wrote or renamed which path during the random steps, for the "renamed away stays gone" invariant.
  let currentStep = -1
  const touches = new Map()
  const touch = (path, device) => { if (currentStep < 0) return; const list = touches.get(path) ?? []; list.push({ device: device.name, step: currentStep }); touches.set(path, list) }
  const renamedAway = new Map()
  const violations = []
  const LOCAL_FOLDER = 'Deutsch'
  let everExcluded = false
  const makeFetch = (device) => async (input, init = {}) => {
    const method = init.method ?? 'GET'
    const url = String(input)
    if (device.offline) throw new TypeError('fetch failed')
    device.cycleRequests += 1
    const file = /\/sync\/files\/([a-f0-9]{64})$/u.exec(url)
    if (file && method === 'PUT' && device.duringUpload) {
      // A save lands while the cycle is uploading (after its scan and read).
      const edit = device.duringUpload
      device.duringUpload = null
      edit()
    }
    const response = await nodeFetch(input, init)
    if (file && method === 'PUT') {
      const headers = new Headers(init.headers)
      const key = `${device.name} ${file[1]} ${headers.get('If-Match')}`
      if (response.status === 409) {
        const body = await response.clone().json().catch(() => ({}))
        // A guard refusal (empty/collapsed body) is answered with the server copy once; a stale one may not repeat.
        if (body.reason !== 'guard') {
          refusedFrom.set(key, (refusedFrom.get(key) ?? 0) + 1)
          // Not thrown here: the engine would take an error from fetch for a network failure.
          if (refusedFrom.get(key) > 1) violations.push(`seed ${seed}: ${device.name} sent a second refused upload of ${file[1].slice(0, 8)} from base ${headers.get('If-Match')} (an upload loop)`)
        }
      }
      if (DEBUG) note(`    ${device.name} PUT ${file[1].slice(0, 8)} base=${headers.get('If-Match')} -> ${response.status}`)
      device.puts += 1
      // A stop (sign-out, sync switched off, quit) that arrives right after this upload landed.
      if (device.stopAfterPut) { device.stopAfterPut = false; device.engine.requestStop() }
      if (response.status === 409) device.refused += 1
    } else if (DEBUG && file) note(`    ${device.name} ${method} ${file[1].slice(0, 8)} -> ${response.status}`)
    return response
  }

  const deviceCount = 2 + Math.floor(random() * 2)
  const devices = []
  for (let index = 0; index < deviceCount; index += 1) {
    const files = new Map()
    const store = { state: new Map(), secrets: new Map() }
    let clock = 1_700_000_000_000 + index * 3_600_000 * (chance(0.5) ? 1 : -1) * Math.floor(random() * 30)
    const device = { name: `D${index}`, files, store, busy: new Set(), offline: false, puts: 0, refused: 0, cycleRequests: 0, duringUpload: null, excluded: [] }
    const guardExcluded = (action, path) => {
      if (device.excluded.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) violations.push(`seed ${seed}: ${device.name}'s engine ${action} ${path} in a folder kept on this device`)
    }
    device.host = {
      async vaultId() { return `vault-fuzz-${seed}-${index}` },
      async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
      async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
      async write(path, bytes, mtimeMs) { guardExcluded('wrote', path); clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
      async remove(path) { guardExcluded('removed', path); files.delete(path) },
      async readState(vault) { return store.state.get(vault) ?? null },
      async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
      async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
      async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
    }
    device.put = (path, text) => { clock += 1000 + Math.floor(random() * 5000); files.set(path, { bytes: encoder.encode(text), mtimeMs: clock }); touch(path, device) }
    device.text = (path) => (files.has(path) ? decoder.decode(files.get(path).bytes) : null)
    device.engine = new SyncEngine(new SyncApi(ORIGIN, makeFetch(device)))
    device.engine.attach(device.host, {
      platform: 'linux', deviceName: () => device.name, automatic: () => false,
      // Most devices are desktops that keep merge bases; a third device may be an older build without them.
      mergeBases: index < 2 || chance(0.5),
      isPathBusy: (path) => device.busy.has(path), excludedPrefixes: () => device.excluded, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined,
    })
    devices.push(device)
  }
  await devices[0].engine.start()
  await devices[0].engine.register(`fuzz${seed}-${Date.now()}@example.com`, PASSWORD)
  for (const device of devices.slice(1)) {
    // The same account on another device. Sharing the session keeps the fuzz fast (no key derivation per device);
    // the engine's state is still per device.
    device.store.secrets.set('account', devices[0].store.secrets.get('account'))
    await device.engine.start()
  }

  const sync = async (device) => {
    device.cycleRequests = 0
    const stopping = device.stopAfterPut
    const changedBefore = [...device.files.keys()].length
    await device.engine.syncNow('manual')
    assert.deepEqual(violations, [], violations[0])
    const state = device.engine.getState()
    if (!device.offline) assert.ok(['idle'].includes(state.status), `seed ${seed}: ${device.name} ends idle (${state.status}: ${state.error})`)
    // A cycle lists changes, may reconcile, uploads/downloads each file at most a few times.
    assert.ok(device.cycleRequests <= 12 + changedBefore * 6, `seed ${seed}: ${device.name} sent ${device.cycleRequests} requests in one cycle for ${changedBefore} files`)
    // A whole cycle that reached the server: what this device wrote before it is on the server now.
    if (!device.offline && !stopping) device.syncedAt = currentStep
  }
  const userEdit = (device, path) => {
    const text = device.text(path)
    if (text === null) return
    if (path.endsWith('.famd')) {
      const { prose, strokes, payload } = readFamd(text)
      if (!payload) return
      device.put(path, famdLib.serializeFamd(prose, { ...payload, ink: { ...(payload.ink ?? {}), strokes: [...strokes, strokeOf(newMarker(), strokes.length + 50)] } }, 'v1'))
    } else device.put(path, `${text.replace(/\n?$/u, '\n')}Spät ${newMarker()}\n`)
  }

  // ── Seed vault on D0 and spread it ──
  const notes = []
  const noteCount = 2 + Math.floor(random() * 3)
  for (let index = 0; index < noteCount; index += 1) {
    const famd = chance(0.5)
    const path = `${pick(['', 'Mathe/', 'Deutsch/'])}Notiz ${index}.${famd ? 'famd' : 'md'}`
    const lines = Array.from({ length: 3 + Math.floor(random() * 5) }, () => `Zeile ${newMarker()}`)
    if (famd) devices[0].put(path, famdText(`# Titel\n\n${lines.join('\n')}`, [strokeOf(newMarker(), 0), strokeOf(newMarker(), 1)]))
    else devices[0].put(path, `# Titel\n\n${lines.join('\n')}\n`)
    notes.push(path)
  }
  for (const device of devices) await sync(device)
  for (const device of devices) await sync(device)

  // ── Random steps ──
  const userPaths = (device) => [...device.files.keys()].filter((path) => !path.includes('(Konflikt'))
  const steps = 25 + Math.floor(random() * 30)
  for (let step = 0; step < steps; step += 1) {
    currentStep = step
    const device = pick(devices)
    const paths = userPaths(device)
    const roll = random()
    const path = paths.length ? pick(paths) : null
    if (roll < 0.30 && path) {
      // A user edit: insert, change or delete a line; add or erase a stroke.
      const text = device.text(path)
      if (path.endsWith('.famd')) {
        const { prose, strokes, payload } = readFamd(text)
        if (!payload) continue
        const kind = random()
        if (kind < 0.4) {
          device.put(path, famdLib.serializeFamd(prose, { ...payload, updatedAt: new Date(1_800_000_000_000 + step).toISOString(), ink: { ...(payload.ink ?? {}), strokes: [...strokes, strokeOf(newMarker(), strokes.length + step)] } }, 'v1'))
          note(`${device.name} adds a stroke to ${path}`)
        } else if (kind < 0.55 && strokes.length) {
          const victim = Math.floor(random() * strokes.length)
          for (const marker of markersIn(JSON.stringify(strokes[victim]))) removedOnPurpose.add(marker)
          device.put(path, famdLib.serializeFamd(prose, { ...payload, ink: { ...(payload.ink ?? {}), strokes: strokes.filter((_, index) => index !== victim) } }, 'v1'))
          note(`${device.name} erases a stroke in ${path}`)
        } else {
          const lines = prose.split('\n')
          lines.splice(1 + Math.floor(random() * lines.length), 0, `Neu ${newMarker()}`)
          device.put(path, famdLib.serializeFamd(lines.join('\n'), payload, 'v1'))
          note(`${device.name} writes prose in ${path}`)
        }
      } else {
        const lines = text.split('\n')
        const kind = random()
        const at = 2 + Math.floor(random() * Math.max(1, lines.length - 2))
        if (kind < 0.5) lines.splice(at, 0, `Neu ${newMarker()}`)
        else if (kind < 0.8 && lines[at]) lines[at] = `${lines[at]} ${newMarker()}`
        else if (lines[at]) {
          for (const marker of markersIn(lines[at])) removedOnPurpose.add(marker)
          lines.splice(at, 1)
        }
        device.put(path, lines.join('\n'))
        note(`${device.name} edits ${path}`)
      }
    } else if (roll < 0.42 && path) {
      // App-internal writes: page statistics, a new timestamp, the same bytes again, CRLF from a Windows editor.
      const text = device.text(path)
      const kind = random()
      if (path.endsWith('.famd')) {
        if (kind < 0.5) device.put(path, famdLib.writePageStatsIntoNote(text, { createdAt: STAMP, modifiedAt: new Date(1_800_000_000_000 + step * 1000).toISOString(), openedCount: step, editSeconds: step * 3 }))
        else if (kind < 0.75) {
          const { prose, payload } = readFamd(text)
          if (payload) device.put(path, famdLib.serializeFamd(prose, { ...payload, updatedAt: new Date(1_800_000_000_000 + step * 7).toISOString(), ink: payload.ink ? { ...payload.ink, updatedAt: new Date(1_800_000_000_000 + step * 7).toISOString() } : payload.ink }, 'v1'))
        } else device.put(path, text)
      } else if (kind < 0.5) device.put(path, text)
      else if (!text.includes('\r')) device.put(path, text.replace(/\n/gu, '\r\n'))
      note(`${device.name} app-internal write to ${path}`)
    } else if (roll < 0.47) {
      // A new note.
      const name = `${pick(['', 'Mathe/'])}Neu ${seed}-${step}.md`
      device.put(name, `# Neu\n\n${newMarker()}\n`)
      note(`${device.name} creates ${name}`)
    } else if (roll < 0.51 && path) {
      for (const marker of markersIn(device.text(path))) removedOnPurpose.add(marker)
      device.files.delete(path)
      device.engine.markDeleted(path)
      device.busy.delete(path)
      // A delete changes the file too: a rename outside the app whose new name is deleted before a sync cannot be seen.
      touch(path, device)
      note(`${device.name} deletes ${path}`)
    } else if (roll < 0.55 && path) {
      const target = path.replace(/(\.[a-z]+)$/u, ` umbenannt ${step}$1`)
      if (device.files.has(target)) continue
      device.files.set(target, device.files.get(path))
      device.files.delete(path)
      // In the app (the engine is told) or in a file manager (it only sees a vanished and a new file).
      const external = chance(0.5)
      if (!external) device.engine.markDeleted(path)
      device.busy.delete(path)
      touch(path, device)
      touch(target, device)
      // Edited here since this device last synced: outside the app, the rename cannot be proven from the bytes.
      const unsent = (touches.get(path) ?? []).some((item) => item.device === device.name && item.step >= (device.syncedAt ?? -1) && item.step < step)
      renamedAway.set(path, { device: device.name, step, external, target, unsent })
      note(`${device.name} renames ${path} -> ${target}${external ? ' (outside the app)' : ''}`)
    } else if (roll < 0.63 && path) {
      if (device.busy.has(path)) device.busy.delete(path)
      else device.busy.add(path)
      note(`${device.name} ${device.busy.has(path) ? 'opens (busy)' : 'closes'} ${path}`)
    } else if (roll < 0.68) {
      device.offline = !device.offline
      note(`${device.name} goes ${device.offline ? 'offline' : 'online'}`)
    } else if (roll < 0.78) {
      // Two devices run a cycle at the same time: one of them meets a 409 when both changed the same file.
      const other = pick(devices.filter((candidate) => candidate !== device))
      if (path && other.files.has(path) && chance(0.6)) { userEdit(device, path); userEdit(other, path) }
      note(`${device.name} and ${other.name} sync at the same time`)
      await Promise.all([sync(device), sync(other)])
    } else if (roll < 0.80) {
      // A stop right after an upload landed (it may fall between the two halves of a rename); the next cycle goes on.
      device.stopAfterPut = true
      note(`${device.name} syncs and is stopped after its first upload`)
      await sync(device)
      device.stopAfterPut = false
    } else if (roll < 0.83 && path) {
      device.duringUpload = () => { userEdit(device, pick(userPaths(device).length ? userPaths(device) : [path])) }
      userEdit(device, path)
      note(`${device.name} syncs while a save lands mid-cycle`)
      await sync(device)
      device.duringUpload = null
    } else if (roll < 0.86) {
      // The user keeps a folder on this device only, or lets it sync again.
      device.excluded = device.excluded.length ? [] : [LOCAL_FOLDER]
      if (device.excluded.length) everExcluded = true
      note(`${device.name} ${device.excluded.length ? 'keeps' : 'syncs again'} ${LOCAL_FOLDER}/`)
      await sync(device)
    } else {
      note(`${device.name} syncs`)
      await sync(device)
    }
  }

  currentStep = -1
  // ── Settle: everyone online, nothing open ──
  for (const device of devices) { device.offline = false; device.busy.clear(); device.excluded = [] }
  let quiet = false
  for (let round = 0; round < 10 && !quiet; round += 1) {
    const before = devices.reduce((sum, device) => sum + device.puts, 0)
    for (const device of devices) await sync(device)
    quiet = round > 0 && devices.reduce((sum, device) => sum + device.puts, 0) === before
  }
  const dumpAll = () => devices.map((device) => `${device.name}:\n${[...device.files.entries()].map(([path, file]) => `  ${path}: ${JSON.stringify(decoder.decode(file.bytes).slice(0, 300))}`).join('\n')}`).join('\n')
  if (!quiet) silence(trace.join('\n'), '\n', dumpAll())
  assert.ok(quiet, `seed ${seed}: the devices settle (no endless uploads)`)

  // 2. Convergence (same content; page statistics and timestamps may differ, as the sync engine itself treats them).
  const reference = devices[0]
  for (const device of devices.slice(1)) {
    const mine = [...device.files.keys()].sort()
    const theirs = [...reference.files.keys()].sort()
    if (JSON.stringify(mine) !== JSON.stringify(theirs)) silence(trace.join('\n'), '\n', dumpAll())
    assert.deepEqual(mine, theirs, `seed ${seed}: ${device.name} has the same files as ${reference.name}`)
    for (const path of theirs) {
      const same = canonical(path, device.files.get(path).bytes) === canonical(path, reference.files.get(path).bytes)
      if (!same) silence(trace.join('\n'), '\n', dumpAll(), '\nDIFF', path, '\n', canonical(path, device.files.get(path).bytes), '\n<>\n', canonical(path, reference.files.get(path).bytes))
      assert.ok(same, `seed ${seed}: ${path} is the same on ${device.name} and ${reference.name}`)
    }
  }
  // 1. No loss.
  for (const device of devices) {
    const all = [...device.files.values()].map((file) => decoder.decode(file.bytes)).join('\n')
    const lost = [...created].filter((marker) => !removedOnPurpose.has(marker) && !all.includes(marker))
    if (lost.length) silence(trace.join('\n'), '\n', dumpAll())
    assert.deepEqual(lost, [], `seed ${seed}: nothing is lost on ${device.name}`)
  }
  // 1b. A note renamed away by one device that no other device wrote meanwhile is gone everywhere (no duplicate).
  for (const [path, { device: renamer, step, external, target, unsent }] of renamedAway) {
    const others = (touches.get(path) ?? []).filter((item) => item.device !== renamer || item.step > step)
    if (others.length) continue
    // A device that kept the folder local still has the old name and gives it back once the folder syncs again.
    if (everExcluded && path.startsWith(`${LOCAL_FOLDER}/`)) continue
    // Outside the app a rename is only recognised by identical bytes. Once the new file was written again before
    // that, the engine cannot prove it is the same note and puts the old name back rather than deleting it.
    if (external && (touches.get(target) ?? []).some((item) => item.step > step)) continue
    // The same when the old name held edits that never reached the server: the engine keeps both names.
    if (external && unsent) continue
    for (const device of devices) {
      if (device.files.has(path)) silence(trace.join('\n'), '\n', dumpAll())
      assert.ok(!device.files.has(path), `seed ${seed}: ${path}, renamed away by ${renamer}, is gone from ${device.name}`)
    }
  }
  // 4. Quiet, also after app-internal writes everywhere.
  const putsBefore = devices.reduce((sum, device) => sum + device.puts, 0)
  for (const device of devices) {
    for (const path of userPaths(device)) {
      if (path.endsWith('.famd')) device.put(path, famdLib.writePageStatsIntoNote(device.text(path), { createdAt: STAMP, modifiedAt: STAMP, openedCount: 99, editSeconds: 5 }))
      else device.put(path, device.text(path))
    }
  }
  for (const device of devices) await sync(device)
  for (const device of devices) await sync(device)
  assert.equal(devices.reduce((sum, device) => sum + device.puts, 0), putsBefore, `seed ${seed}: app-internal writes upload nothing`)
  const copies = devices[0].files.size - [...devices[0].files.keys()].filter((path) => !path.includes('(Konflikt')).length
  for (const device of devices) device.engine.dispose()
  return { devices: deviceCount, steps, markers: created.size, copies, refused: devices.reduce((sum, device) => sum + device.refused, 0) }
}

const single = process.env.SYNC_FUZZ_SEED ? [Number(process.env.SYNC_FUZZ_SEED)] : null
const count = Number(process.env.SYNC_FUZZ_SEEDS) || 12
const first = Number(process.env.SYNC_FUZZ_FIRST) || 1
const seeds = single ?? Array.from({ length: count }, (_, index) => first + index)
const startedAt = Date.now()
const totals = { markers: 0, copies: 0, refused: 0, steps: 0 }
try {
  for (const seed of seeds) {
    const result = await runSeed(seed)
    totals.markers += result.markers
    totals.copies += result.copies
    totals.refused += result.refused
    totals.steps += result.steps
    if (DEBUG || seeds.length <= 20) console.log(`  ok  seed ${seed} (${result.devices} devices, ${result.steps} steps, ${result.markers} markers, ${result.copies} conflict copies, ${result.refused} refused uploads)`)
  }
  console.log(`check-sync-fuzz: ok (${seeds.length} seeds, ${totals.steps} steps, ${totals.markers} markers kept, ${totals.copies} conflict copies, ${totals.refused} refused uploads, ${((Date.now() - startedAt) / 1000).toFixed(1)} s)`)
} finally {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
