// Refused requests must not turn into polling loops (server logs of 2026-12-10, desktop Linux 2026.12.1-beta.8):
//  1. 401: once the server refuses the session (expired, or ended on another device), the engine signs out at once,
//     whichever request saw it first, shows the signed-out state once, and sends nothing more (sync cycles, account,
//     GET /formats/fanote, shares) until the next sign-in; then polling resumes.
//  2. GET /formats/fanote is asked once per cycle, however many callers want it (the .fanote migration controller's
//     refresh, its automatic start and the new-note policy, the engine's archive gate), and requests in flight are shared.
//  3. 409: an upload the server refuses is settled (merge or conflict copy) or stops after a bounded number of
//     attempts; it never repeats on every cycle, and no note is lost (a recreated note under the name of a deleted,
//     much larger note; a refusal without an entry to settle it; an edit on two devices; a tracked note cut down
//     here while another device deletes it, which must stay unsynced and become a conflict copy when the name is reused).
//  4. Signing in again to the same account (after a 401 or an explicit sign-out) resumes the kept sync state: offline edits
//     upload, offline deletes are sent, notes changed elsewhere merge with their base; another account is held as before.
// Real server module (fanotes-site/sync-api.mjs, temp data, 127.0.0.1), in-memory vaults, synthetic notes only.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
// The engine schedules with window.setTimeout; `timeScale` compresses its minutes into milliseconds where a step
// needs to wait for its timers. Request deadlines use the global timers and stay real.
let timeScale = 1
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (callback, ms = 0, ...args) => setTimeout(callback, Math.ceil(ms * timeScale), ...args),
  clearTimeout: (...args) => clearTimeout(...args),
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  fanotes: { platform: 'test' },
  location: { origin: 'http://127.0.0.1' },
})

const requests = []
/** Test hook: answers a request itself instead of the server (or null to pass it on). */
let intercept = null
const nodeFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  const method = init.method ?? 'GET'
  const route = url.replace(/^.*\/api\/v1\/sync/u, '')
  const record = { method, route, status: 0 }
  requests.push(record)
  const own = intercept?.(method, route)
  const response = own ?? await nodeFetch(input, init)
  record.status = response.status
  return response
}
const since = (mark, test = () => true) => requests.slice(mark).filter(test)
const formatGets = (mark) => since(mark, (request) => request.method === 'GET' && request.route === '/formats/fanote').length
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// Waits until the traffic has settled: no new request for five polls in a row. A fixed pause let the controller's own
// start-up requests (its first refresh, the first policy ask) land after the mark on a loaded runner and count as a
// second GET for the cycle (CI 2026-12-11).
const quiet = async () => {
  let last = -1
  let steady = 0
  for (let i = 0; i < 1500 && steady < 5; i += 1) {
    steady = requests.length === last ? steady + 1 : 0
    last = requests.length
    await sleep(20)
  }
  if (steady < 5) throw new Error('timeout: the requests never settled')
}
const until = async (check, what) => { for (let i = 0; i < 1500; i += 1) { if (check()) return; await sleep(10) } throw new Error(`timeout: ${what}`) }

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-refusals-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
const PORT = 19_700 + Math.floor(Math.random() * 250)
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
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
const { FanoteMigrationController } = await vite.ssrLoadModule('/src/lib/fanote/migrationClient.ts')

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const createHost = (id) => {
  const files = new Map()
  let clock = 1_700_000_000_000
  const store = { state: new Map(), secrets: null }
  return {
    files,
    store,
    put(path, content) { clock += 1000; files.set(path, { bytes: encoder.encode(content), mtimeMs: clock }) },
    text(path) { return files.has(path) ? decoder.decode(files.get(path).bytes) : null },
    async vaultId() { return `vault-${id}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { if (!files.has(path)) throw new Error('ENOENT'); return files.get(path).bytes },
    async write(path, bytes, mtimeMs) { files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { return store.state.get(vault) ?? null },
    async writeState(vault, json) { if (json === null) store.state.delete(vault); else store.state.set(vault, json) },
    async readSecrets() { return store.secrets },
    async writeSecrets(json) { store.secrets = json },
  }
}
const createEngine = (host, name, signedOut = []) => {
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach(host, { platform: 'linux', appVersion: () => '2026.12.1-beta.8', deviceName: () => name, automatic: () => true, mergeBases: true, vaultSync: () => true, isPathBusy: () => false, excludedPrefixes: () => [], onApplied: () => undefined, onConflict: () => undefined, onSignedOut: (reason) => signedOut.push(reason) })
  return engine
}
/** The renderer's .fanote controller as App.tsx attaches it, with a main-process side that converts nothing. */
const createMigration = (engine) => {
  const policies = []
  const ipc = {
    status: async () => ({ enabled: true, backups: [], revertPending: false }),
    setNewNotePolicy: async (policy) => { policies.push(policy); return { ok: true } },
    removed: async () => ({ paths: [] }),
  }
  const controller = new FanoteMigrationController()
  controller.attach(ipc, engine, true, { sweepMs: 0, recheckMs: 60 * 60_000 })
  return { controller, policies }
}
const PASSWORD = 'korrektes pferd batterie'

try {
  // ── 1. 401: sign out once, then silence until the next sign-in ──────────────────────────────────────────────
  {
    const owner = createEngine(createHost('auth-owner'), 'Desktop')
    await owner.start()
    await owner.register('auth@example.com', PASSWORD)
    await owner.logout()
    owner.dispose()
    const host = createHost('auth')
    const signedOut = []
    const engine = createEngine(host, 'Laptop', signedOut)
    await engine.start()
    await engine.login('auth@example.com', PASSWORD)
    host.put('Notiz.md', '# Notiz\n\nText.\n')
    await engine.syncNow()
    const { controller } = createMigration(engine)
    await controller.maybeStart()
    assert.equal(engine.getState().status, 'idle', engine.getState().error ?? '')
    assert.ok(engine.getState().vaultSync, 'cloud sync is on for this device')

    // The session ends on the server (here: signed out by another client with the same token).
    await new SyncApi(ORIGIN).logout(engine.getSession())
    const mark = requests.length
    // The first request to meet the 401 is a GET /formats/fanote (the new-note policy, the conversion check and the
    // archive gate all swallow its errors: "unknown, keep the policy"), not a sync cycle. That alone must end the sign-in.
    await engine.fanoteFormatState().catch(() => undefined)
    assert.equal(engine.getState().status, 'signed-out', 'signed out by the first 401, whichever request saw it')
    // Requests on their way at the same moment (the account page, a cycle) add no second sign-out.
    await Promise.allSettled([engine.refreshAccount(), engine.syncNow(), engine.fanoteFormatState()])
    await until(() => engine.getState().status === 'signed-out', 'signed out after the first 401')
    assert.equal(engine.getSession(), null, 'the refused session is dropped')
    assert.equal(host.store.secrets, null, 'the refused session is not kept on disk for the next start')
    assert.equal(signedOut.length, 1, `the signed-out message is shown once (${signedOut.length})`)
    assert.match(engine.getState().error ?? '', /erneut anmelden/iu)
    const refused = since(mark, (request) => request.status === 401).length
    assert.equal(refused, 1, `one request met the 401 (${refused})`)

    // Ten minutes of everything that used to poll: timers, local saves, the account page, the migration controller.
    const quiet = requests.length
    timeScale = 1 / 1000
    for (let round = 0; round < 10; round += 1) {
      engine.notifyLocalChange()
      await engine.syncNow()
      await engine.refreshAccount().catch(() => undefined)
      await engine.fanoteFormatState({ maxAgeMs: 60_000 }).catch(() => undefined)
      await engine.uploadLimitBytes().catch(() => undefined)
      await controller.updateNotePolicy(true)
      await controller.maybeStart()
      await controller.stragglerPass()
      await sleep(60)
    }
    timeScale = 1
    const after = since(quiet, (request) => request.route !== '/limits')
    assert.deepEqual(after.map((request) => `${request.method} ${request.route} ${request.status}`), [], 'no request with the refused session in ten (compressed) minutes')
    assert.equal(signedOut.length, 1, 'still one signed-out message')

    // Signing in again resumes sync and the polling.
    const back = requests.length
    timeScale = 1 / 1000
    await engine.login('auth@example.com', PASSWORD)
    await engine.syncNow()
    assert.equal(engine.getState().status, 'idle', engine.getState().error ?? '')
    assert.ok(since(back, (request) => request.route.startsWith('/changes') && request.status === 200).length >= 1, 'the cycle runs again after the sign-in')
    const view = await engine.fanoteFormatState({ maxAgeMs: 60_000 })
    assert.equal(typeof view.state, 'string')
    assert.equal(formatGets(back) >= 1, true, 'the .fanote state is asked again for the new session')
    const timers = requests.length
    await until(() => since(timers, (request) => request.route.startsWith('/changes')).length >= 1, 'the automatic cycle runs again')
    timeScale = 1
    await engine.logout()
    engine.dispose()
  }

  // ── 2. One GET /formats/fanote per cycle ───────────────────────────────────────────────────────────────────
  {
    const owner = createEngine(createHost('formats-owner'), 'Desktop')
    await owner.start()
    await owner.register('formats@example.com', PASSWORD)
    await owner.logout()
    owner.dispose()
    // A device that signs in to the account (a new account itself holds cloud sync off until it is turned on).
    const host = createHost('formats')
    const engine = createEngine(host, 'Laptop')
    await engine.start()
    await engine.login('formats@example.com', PASSWORD)
    host.put('Eins.md', '# Eins\n')
    const { controller } = createMigration(engine)
    await until(() => controller.getState().status !== null, 'the controller attached')
    await quiet()
    // One cycle as App.tsx runs it: the sync, then the status effect starts the conversion check (policy refresh,
    // start, refresh after it) and the lastSyncAt effect asks for the policy.
    const mark = requests.length
    await engine.syncNow()
    await Promise.all([controller.maybeStart(), controller.updateNotePolicy()])
    assert.ok(engine.getState().vaultSync, 'cloud sync is on for this device')
    assert.equal(formatGets(mark), 1, `one GET /formats/fanote for the cycle (${formatGets(mark)})`)
    // Callers that ask at the same time share one request.
    await quiet()
    const fresh = requests.length
    const views = await Promise.all([engine.fanoteFormatState(), engine.fanoteFormatState(), engine.fanoteFormatState()])
    assert.equal(formatGets(fresh), 1, 'requests in flight are shared')
    assert.equal(new Set(views.map((item) => item.state)).size, 1)
    // A cycle that starts, fetches and moves on within one millisecond asks once too (CI 2026-12-11: the pass took its
    // own answer, 0 ms old, for one from before it and asked again). The clock stands still for this cycle.
    await sleep(5)
    const stillMark = requests.length
    const realNow = Date.now
    const still = realNow()
    Date.now = () => still
    try {
      await Promise.all([controller.maybeStart(), controller.updateNotePolicy()])
    } finally { Date.now = realNow }
    assert.equal(formatGets(stillMark), 1, `one GET /formats/fanote for a cycle within one millisecond (${formatGets(stillMark)})`)
    await engine.logout()
    engine.dispose()
  }

  // ── 3. 409 uploads: settled or bounded, never lost ─────────────────────────────────────────────────────────
  {
    const host = createHost('conflict-a')
    const engine = createEngine(host, 'Laptop')
    await engine.start()
    await engine.register('conflict@example.com', PASSWORD)
    const puts = (mark, path) => since(mark, (request) => request.method === 'PUT' && request.route.startsWith('/files/') && (!path || request.route.includes(path)))

    // a) A long note is deleted; later a new, short note gets the same name. The server keeps the deleted note in its
    //    history and refuses the short one in its place (409 guard on the tombstone) on every attempt.
    host.put('Tagebuch.md', `# Tagebuch\n\n${'Ein langer Eintrag. '.repeat(900)}\n`)
    await engine.syncNow()
    host.files.delete('Tagebuch.md')
    engine.markDeleted('Tagebuch.md')
    await engine.syncNow()
    host.put('Tagebuch.md', '# Tagebuch\n\nNeu angefangen.\n')
    let mark = requests.length
    for (let cycle = 0; cycle < 5; cycle += 1) await engine.syncNow()
    const refusedTombstone = puts(mark).filter((request) => request.status === 409).length
    assert.ok(refusedTombstone >= 1 && refusedTombstone <= 2, `the refused upload stops (${refusedTombstone} refusals in 5 cycles)`)
    assert.equal(host.text('Tagebuch.md'), '# Tagebuch\n\nNeu angefangen.\n', 'the new note stays as written')
    assert.ok(engine.getState().failed.some((item) => item.path === 'Tagebuch.md'), 'the note stays listed as not synced on every cycle')
    // It goes up again once it changes (here: long enough for the server to take it).
    host.put('Tagebuch.md', `# Tagebuch\n\n${'Neu angefangen, viel geschrieben. '.repeat(900)}\n`)
    mark = requests.length
    await engine.syncNow()
    assert.equal(puts(mark).filter((request) => request.status === 200).length, 1, 'a changed note is sent again and accepted')
    assert.equal(engine.getState().status, 'idle', engine.getState().error ?? '')

    // b) The server refuses an upload with a 409 that names no entry to settle it: at most MAX attempts, then the file
    //    is listed with the reason and waits, unchanged, for a change or a newer server version.
    host.put('Liste.md', '# Liste\n\n- eins\n')
    await engine.syncNow()
    host.put('Liste.md', '# Liste\n\n- eins\n- zwei\n')
    intercept = (method, route) => (method === 'PUT' && route.startsWith('/files/')
      ? new Response(JSON.stringify({ error: 'Die Datei wurde inzwischen von einem anderen Gerät geändert.', reason: 'stale' }), { status: 409, headers: { 'Content-Type': 'application/json' } })
      : null)
    mark = requests.length
    for (let cycle = 0; cycle < 6; cycle += 1) await engine.syncNow()
    intercept = null
    const refusedBare = puts(mark).length
    assert.ok(refusedBare >= 1 && refusedBare <= 2, `a refusal nothing settles is not sent on every cycle (${refusedBare} PUTs in 6 cycles)`)
    assert.ok(engine.getState().failed.some((item) => item.path === 'Liste.md'), 'the file is listed as not uploaded, with the reason')
    assert.equal(host.text('Liste.md'), '# Liste\n\n- eins\n- zwei\n', 'the local edit is kept')
    host.put('Liste.md', '# Liste\n\n- eins\n- zwei\n- drei\n')
    mark = requests.length
    await engine.syncNow()
    assert.equal(puts(mark).filter((request) => request.status === 200).length, 1, 'after the next edit the note goes up')

    // c) The same note edited on two devices: the refused upload is settled by a merge or a conflict copy within the
    //    cycle, both edits survive, and the next cycles send nothing.
    const hostB = createHost('conflict-b')
    const B = createEngine(hostB, 'Tablet')
    await B.start()
    await B.login('conflict@example.com', PASSWORD)
    await B.syncNow()
    host.put('Gemeinsam.md', '# Gemeinsam\n\nAnfang.\n')
    await engine.syncNow()
    await B.syncNow()
    host.put('Gemeinsam.md', '# Gemeinsam\n\nAnfang.\n\nVom Laptop.\n')
    hostB.put('Gemeinsam.md', '# Gemeinsam\n\nAnfang.\n\nVom Tablet.\n')
    await engine.syncNow()
    mark = requests.length
    await B.syncNow()
    const settledRefusals = puts(mark).filter((request) => request.status === 409).length
    assert.ok(settledRefusals <= 1, `one refusal, then settled (${settledRefusals})`)
    const texts = [...hostB.files.keys()].filter((path) => path.startsWith('Gemeinsam')).map((path) => hostB.text(path)).join('\n')
    assert.match(texts, /Vom Laptop\./u, 'the other device\'s edit is kept')
    assert.match(texts, /Vom Tablet\./u, 'this device\'s edit is kept')
    mark = requests.length
    for (let cycle = 0; cycle < 3; cycle += 1) { await B.syncNow(); await engine.syncNow() }
    assert.equal(puts(mark).filter((request) => request.status === 409).length, 0, 'no refusal on later cycles')

    // d) Refused over a tombstone (as in a), and then another device creates a note under that name: the note that only
    //    ever existed here is kept as a conflict copy, never silently replaced.
    host.put('Protokoll.md', `# Protokoll\n\n${'Alte Sitzung. '.repeat(900)}\n`)
    await engine.syncNow()
    await B.syncNow()
    host.files.delete('Protokoll.md')
    engine.markDeleted('Protokoll.md')
    await engine.syncNow()
    await B.syncNow()
    assert.equal(hostB.text('Protokoll.md'), null, 'the delete reached the other device')
    const onlyHere = '# Protokoll\n\nNur auf dem Laptop.\n'
    host.put('Protokoll.md', onlyHere)
    mark = requests.length
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await engine.syncNow()
      assert.ok(engine.getState().failed.some((item) => item.path === 'Protokoll.md'), `the refused note is listed as not synced (cycle ${cycle + 1})`)
    }
    assert.ok(puts(mark, '').filter((request) => request.status === 409).length <= 2, 'no upload loop')
    const fromTablet = `# Protokoll\n\n${'Neue Sitzung vom Tablet. '.repeat(900)}\n`
    hostB.put('Protokoll.md', fromTablet)
    await B.syncNow()
    assert.equal(B.getState().status, 'idle', B.getState().error ?? '')
    await engine.syncNow()
    const kept = [...host.files.keys()].filter((path) => path !== 'Protokoll.md' && host.text(path) === onlyHere)
    assert.equal(kept.length, 1, `the note that existed only here is kept as a conflict copy (${[...host.files.keys()].join(', ')})`)
    assert.equal(host.text('Protokoll.md'), fromTablet, 'the other device\'s note takes the name')
    assert.ok(engine.getState().conflicts.some((conflict) => conflict.path === 'Protokoll.md'), 'the conflict is listed')
    // e) The same for a tracked note: another device deletes it while this one cuts it down to a few lines. The cut
    //    note cannot go over the tombstone (guard) and stays here only; it must stay listed, and a note another
    //    device later puts under that name must leave it as a conflict copy, not replace it.
    host.put('Bericht.md', `# Bericht\n\n${'Ein ausführlicher Absatz. '.repeat(900)}\n`)
    await engine.syncNow()
    await B.syncNow()
    assert.ok(hostB.text('Bericht.md'), 'the other device has the note')
    hostB.files.delete('Bericht.md')
    B.markDeleted('Bericht.md')
    await B.syncNow()
    const cut = '# Bericht\n\nNur noch das Fazit.\n'
    host.put('Bericht.md', cut)
    mark = requests.length
    for (let cycle = 0; cycle < 3; cycle += 1) {
      await engine.syncNow()
      assert.equal(host.text('Bericht.md'), cut, `the cut note stays as written (cycle ${cycle + 1})`)
      assert.ok(engine.getState().failed.some((item) => item.path === 'Bericht.md'), `the cut note is listed as not synced (cycle ${cycle + 1})`)
    }
    assert.ok(puts(mark).filter((request) => request.status === 409).length <= 2, 'no upload loop')
    const recreated = `# Bericht\n\n${'Neu geschrieben auf dem Tablet. '.repeat(900)}\n`
    hostB.put('Bericht.md', recreated)
    await B.syncNow()
    assert.equal(B.getState().status, 'idle', B.getState().error ?? '')
    await engine.syncNow()
    const keptCut = [...host.files.keys()].filter((path) => path !== 'Bericht.md' && host.text(path) === cut)
    assert.equal(keptCut.length, 1, `the cut note is kept as a conflict copy (${[...host.files.keys()].join(', ')})`)
    assert.equal(host.text('Bericht.md'), recreated, 'the other device\'s note takes the name')
    assert.ok(engine.getState().conflicts.some((conflict) => conflict.path === 'Bericht.md'), 'the conflict is listed')

    await B.logout()
    B.dispose()
    await engine.logout()
    engine.dispose()
  }

  // ── 4. Signing in again to the same account carries on: offline edits and deletes are not clashes ───────────
  {
    for (const how of ['401', 'logout']) {
      const email = `resignin-${how}@example.com`
      const host = createHost(`resignin-${how}`)
      const engine = createEngine(host, 'Laptop')
      await engine.start()
      await engine.register(email, PASSWORD)
      const other = createHost(`resignin-${how}-b`)
      const B = createEngine(other, 'Tablet')
      await B.start()
      await B.login(email, PASSWORD)
      const base = (name) => `# ${name}\n\nEins.\n\nZwei.\n\nDrei.\n`
      for (const name of ['A', 'B', 'C']) host.put(`${name}.famd`, base(name))
      await engine.syncNow()
      await B.syncNow()
      assert.equal(other.text('C.famd'), base('C'), 'the second device has the notes')
      if (how === '401') {
        await new SyncApi(ORIGIN).logout(engine.getSession())
        await engine.fanoteFormatState().catch(() => undefined)
      } else {
        await engine.logout()
      }
      assert.equal(engine.getState().status, 'signed-out', `${how}: signed out`)
      assert.equal(host.store.secrets, null, `${how}: the secrets are gone`)
      // Offline: A is edited, B deleted, C edited at the top here and at the bottom on the other device.
      const editedA = `${base('A')}\nOffline ergänzt.\n`
      host.put('A.famd', editedA)
      host.files.delete('B.famd')
      engine.markDeleted('B.famd')
      await sleep(50)
      host.put('C.famd', base('C').replace('# C', '# C oben'))
      other.put('C.famd', `${base('C')}\nUnten vom Tablet.\n`)
      await B.syncNow()
      const mark = requests.length
      await engine.login(email, PASSWORD)
      await engine.syncNow()
      await engine.syncNow()
      assert.equal(engine.getState().status, 'idle', engine.getState().error ?? '')
      assert.equal(host.text('A.famd'), editedA, `${how}: the offline edit stays in the note`)
      assert.deepEqual([...host.files.keys()].sort(), ['A.famd', 'C.famd'], `${how}: no conflict copy, the deleted note stays deleted (${[...host.files.keys()].join(', ')})`)
      assert.equal(engine.getState().conflicts.length, 0, `${how}: no conflict listed`)
      assert.ok(since(mark, (request) => request.method === 'PUT' && request.route.includes('/files/') && request.status === 200).length >= 1, `${how}: the edit went up`)
      assert.match(host.text('C.famd'), /C oben/u, `${how}: the local edit of C merged`)
      assert.match(host.text('C.famd'), /Unten vom Tablet/u, `${how}: the other device's edit of C merged`)
      await B.syncNow()
      assert.equal(other.text('A.famd'), editedA, `${how}: the other device gets the edit`)
      assert.equal(other.text('B.famd'), null, `${how}: the delete reached the server and the other device`)
      await engine.logout()
      engine.dispose()
      await B.logout()
      B.dispose()
    }

    // Another account keeps the old behaviour: the notes wait for the user, nothing goes up.
    const host = createHost('resignin-foreign')
    const engine = createEngine(host, 'Laptop')
    await engine.start()
    await engine.register('resignin-one@example.com', PASSWORD)
    host.put('Mein.md', '# Mein\n')
    await engine.syncNow()
    await engine.logout()
    const second = createEngine(createHost('resignin-two-owner'), 'Desktop')
    await second.start()
    await second.register('resignin-two@example.com', PASSWORD)
    await second.logout()
    second.dispose()
    const mark = requests.length
    await engine.login('resignin-two@example.com', PASSWORD)
    await engine.syncNow()
    assert.ok(engine.getState().foreignVault !== null && engine.getState().foreignVault !== undefined, 'the notes of another account are held')
    assert.equal(since(mark, (request) => request.method === 'PUT').length, 0, 'nothing of the other account goes up')
    await engine.logout()
    engine.dispose()
  }

  // ── 5. A tracked note that is corrupt here while another device deletes it: reported once, no download per cycle ──
  {
    const host = createHost('corrupt-a')
    const engine = createEngine(host, 'Laptop')
    await engine.start()
    await engine.register('corrupt@example.com', PASSWORD)
    const hostB = createHost('corrupt-b')
    const B = createEngine(hostB, 'Tablet')
    await B.start()
    await B.login('corrupt@example.com', PASSWORD)
    host.put('Defekt.famd', '# Defekt\n\nText.\n')
    await engine.syncNow()
    await B.syncNow()
    assert.ok(hostB.text('Defekt.famd'), 'the other device has the note')
    hostB.files.delete('Defekt.famd')
    B.markDeleted('Defekt.famd')
    await B.syncNow()
    const broken = encoder.encode('# Defekt\n\n<!-- fanotes-famd:v1 {"ink": [truncated')
    host.files.set('Defekt.famd', { bytes: broken, mtimeMs: 1_800_000_000_000 })
    const mark = requests.length
    for (let cycle = 0; cycle < 4; cycle += 1) {
      await engine.syncNow()
      const item = engine.getState().failed.find((entry) => entry.path === 'Defekt.famd')
      assert.ok(item, `the corrupt note is listed as not synced (cycle ${cycle + 1})`)
      assert.match(item.reason ?? item.message ?? JSON.stringify(item), /beschädigt/u, 'the reason names the corrupt file')
    }
    const downloads = since(mark, (request) => request.method === 'GET' && request.route.startsWith('/files/')).length
    assert.ok(downloads <= 1, `the deleted note is looked up once, not on every cycle (${downloads} downloads in 4 cycles)`)
    assert.deepEqual([...host.files.get('Defekt.famd').bytes], [...broken], 'the corrupt file is left as it is')
    await B.logout()
    B.dispose()
    await engine.logout()
    engine.dispose()
  }

  console.log('check-sync-refusals: ok')
} finally {
  await vite.close()
  httpServer.close()
  rmSync(dataDirectory, { recursive: true, force: true })
}
process.exit(0)
