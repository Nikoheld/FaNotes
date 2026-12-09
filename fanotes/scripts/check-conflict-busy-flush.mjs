// Resolving a sync conflict of a note that is open (owner report 2026-12-09: "„…/Aufgaben.fanote“ ist gerade geöffnet
// und noch nicht gespeichert", shown for a note that was open in pen mode with everything saved).
// Two engines on temp vaults against the real sync server module (fanotes-site/sync-api.mjs, 127.0.0.1); the app's
// hooks (prepareConflict, conflictBusy, afterConflict) are played by a stub renderer with the same rules as App.tsx:
//   - a saved note open in pen mode (the sync's isPathBusy says busy) resolves; the kept version is byte for byte the
//     chosen one, and the open tab is told to reload;
//   - unsaved typing, unsaved ink and a pending autosave are saved before the versions are read: the comparison shows
//     them, the resolution keeps them (keep "mine") or replaces exactly what was shown (keep the copy);
//   - an edit saved after the comparison is never replaced: 'changed', both versions stay, nothing lost;
//   - a save that fails and an outside change waiting for a decision refuse with their own message; nothing is touched;
//   - the background queue shows such a failure once and never retries on its own ("Erneut versuchen" does).
// Synthetic data only.
import assert from 'node:assert/strict'
import { createServer as createHttpServer } from 'node:http'
import fs from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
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
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanotes-conflict-busy-'))
process.env.FANOTES_SYNC_DIR = path.join(temporary, 'server')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
// The account moves to the .fanote format through the real migration steps (claim, progress, done).
process.env.FANOTES_FANOTE_MIGRATION = '1'
const PORT = await new Promise((resolve) => { const probe = createHttpServer(); probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)) }) })
const ORIGIN = `http://127.0.0.1:${PORT}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
const quiet = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; quiet(...args) }
console.warn = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; quiet(...args) }
const { handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs')
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => httpServer.listen(PORT, '127.0.0.1', resolve))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })

let passed = 0
const check = async (name, run) => {
  // CHECK_ONLY=<text>: run only the cases whose name contains it (to show one case failing on an older build).
  if (process.env.CHECK_ONLY && !name.includes(process.env.CHECK_ONLY)) return
  try {
    await run()
    passed += 1
    console.log(`  ok  ${name}`)
  } catch (error) {
    console.error(`FAILED: ${name}`)
    throw error
  }
}

try {
  const { SyncApi } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
  const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
  const { conflictFingerprint } = await vite.ssrLoadModule('/src/lib/sync/conflicts.ts')
  const { ConflictQueue } = await vite.ssrLoadModule('/src/lib/sync/conflictQueue.ts')
  const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
  const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const GENERATOR = { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }
  const CREATED = '2026-12-01T08:00:00.000Z'
  const stroke = (id, x) => ({ id, color: '#1f2937', baseWidth: 2.4, points: Array.from({ length: 6 }, (_, index) => ({ x: x + index * 0.01, y: 0.2 + index * 0.01, t: index, pressure: 0.5, pointerType: 'pen' })) })
  /** A handwriting note as .fanote: its text and the ids of its strokes. */
  let minute = 0
  const note = async (text, strokeIds) => (await core.writeFanote({
    kind: 'famd', title: 'Aufgaben', created: CREATED, modified: `2026-12-01T09:${String(++minute).padStart(2, '0')}:00.000Z`, generator: GENERATOR,
    entries: { 'note.famd': encoder.encode(famd.serializeFamd(text, { ...famd.emptyFamdPayload(CREATED), ink: { schemaVersion: 1, title: 'Aufgaben', paperStyle: 'dots', sourceWidth: 900, sourceHeight: 1273, strokes: strokeIds.map((id, index) => stroke(id, 0.1 + index * 0.1)) } })) },
  })).bytes
  const contentOf = async (bytes) => {
    if (!bytes) return null
    const parsed = famd.parseFamd(decoder.decode(await core.openFanote(bytes).read('note.famd')))
    return { text: parsed.markdown.trim(), strokes: (parsed.payload?.ink?.strokes ?? []).map((item) => item.id) }
  }

  const createHost = (id) => {
    const files = new Map()
    const state = new Map()
    const secrets = { value: null }
    let clock = 1_700_000_000_000
    const hooks = { duringScan: null, onRead: null }
    return {
      files,
      hooks,
      put(file, bytes) { clock += 1000; files.set(file, { bytes, mtimeMs: clock }) },
      bytes(file) { return files.get(file)?.bytes ?? null },
      async vaultId() { return `vault-${id}` },
      async scan() { if (hooks.duringScan) { const run = hooks.duringScan; hooks.duringScan = null; run() } return [...files].map(([file, entry]) => ({ path: file, size: entry.bytes.byteLength, mtimeMs: entry.mtimeMs })) },
      async read(file) { if (!files.has(file)) throw new Error(`missing ${file}`); const bytes = files.get(file).bytes; hooks.onRead?.(file); return bytes },
      async write(file, bytes, mtimeMs) { clock += 1000; files.set(file, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path: file, size: bytes.byteLength, mtimeMs: files.get(file).mtimeMs } },
      async remove(file) { files.delete(file) },
      async readState(vaultId) { return state.get(vaultId) ?? null },
      async writeState(vaultId, json) { if (json === null) state.delete(vaultId); else state.set(vaultId, json) },
      async readSecrets() { return secrets.value },
      async writeSecrets(json) { secrets.value = json },
    }
  }

  /**
   * The renderer of the laptop, reduced to what App.tsx decides for one open note (`open`, a .fanote archive path):
   * pen mode, unsaved bytes (typing, ink or a running autosave: they are what a save would write), a failing save,
   * and a hold for an outside change.
   */
  const renderer = { open: null, penMode: false, unsaved: null, saveFails: false, hold: false, saves: 0, prepared: [], reloaded: [], locks: [], released: [], packFails: [], duringScan: null }
  const NOTE = 'Mathematik/Ähnlichkeit/Aufgaben.fanote'
  const laptopHost = createHost('Laptop')
  const laptop = new SyncEngine(new SyncApi(ORIGIN))
  laptop.attach(laptopHost, {
    platform: 'linux',
    deviceName: () => 'Laptop',
    automatic: () => false,
    mergeBases: true,
    appVersion: () => '2026.12.1',
    // The sync's own rule, unchanged: an open drawing board defers pulls of its note.
    isPathBusy: (file) => file === renderer.open && (renderer.penMode || renderer.unsaved !== null || renderer.hold),
    prepareConflict: async (paths, options) => {
      renderer.prepared.push(paths)
      if (options?.lock) renderer.locks.push(paths)
      const failed = renderer.packFails.filter((file) => paths.includes(file))
      if (!paths.includes(renderer.open) || renderer.hold || renderer.unsaved === null || renderer.saveFails) return { failed }
      // The save writes the working copy, the pack puts it into the archive.
      laptopHost.put(renderer.open, renderer.unsaved)
      renderer.unsaved = null
      renderer.saves += 1
      return { failed }
    },
    conflictBusy: (file) => (file !== renderer.open ? null : renderer.hold ? 'hold' : renderer.unsaved !== null ? 'unsaved' : null),
    releaseConflict: (paths) => { renderer.released.push(paths) },
    afterConflict: async (change) => { renderer.reloaded.push(`${change.keep}:${change.pairs.map((pair) => `${pair.path}|${pair.copyPath}`).join(',')}`) },
  })
  const tabletHost = createHost('Tablet')
  const tablet = new SyncEngine(new SyncApi(ORIGIN))
  tablet.attach(tabletHost, { platform: 'linux', deviceName: () => 'Tablet', automatic: () => false, mergeBases: true, appVersion: () => '2026.12.1' })
  await laptop.start()
  await laptop.register('conflict-busy@example.com', 'korrektes pferd batterie')
  await tablet.start()
  await tablet.login('conflict-busy@example.com', 'korrektes pferd batterie')
  await laptop.fanoteFormatStep('claim')
  await laptop.fanoteFormatStep('progress', { done: 0, total: 1 })
  await laptop.fanoteFormatStep('done')

  const syncBoth = async () => {
    await laptop.syncNow('manual')
    await tablet.syncNow('manual')
    await laptop.syncNow('manual')
  }
  let round = 0
  /** A fresh conflict on NOTE: the laptop keeps its version under the path, the tablet's is the copy. */
  const makeConflict = async () => {
    round += 1
    renderer.open = null
    laptopHost.put(NOTE, await note(`Basis ${round}`, ['b']))
    await syncBoth()
    laptopHost.put(NOTE, await note(`Laptop ${round}`, ['b', 'l']))
    tabletHost.put(NOTE, await note(`Tablet ${round}`, ['b', 't1', 't2']))
    await tablet.syncNow('manual')
    await laptop.syncNow('manual')
    const group = (await laptop.listConflicts()).find((candidate) => candidate.path === NOTE)
    assert.ok(group, `round ${round}: the laptop has a conflict on ${NOTE}: ${[...laptopHost.files.keys()].join(', ')} | ${laptop.getState().error} | ${laptop.getState().log.map((entry) => entry.text).slice(-5).join(' / ')}`)
    renderer.open = NOTE
    return group
  }
  /** What the conflicts page does: let the app save, then read both versions and fingerprint them. */
  const preview = async (group) => {
    await laptop.prepareConflictFiles(group)
    const expected = {}
    for (const pair of group.pairs) {
      for (const file of [pair.path, pair.copyPath]) expected[file] = await conflictFingerprint(file, await laptop.readConflictFile(file))
    }
    return expected
  }
  const settle = async (group) => {
    renderer.open = null
    renderer.penMode = false
    renderer.hold = false
    renderer.unsaved = null
    renderer.saveFails = false
    if ((await laptop.listConflicts()).some((candidate) => candidate.id === group.id)) await laptop.resolveConflict(group, 'both', await preview(group))
    await syncBoth()
  }

  await check('a saved note open in pen mode: the sync still defers it, the resolution goes through (keep the copy)', async () => {
    const group = await makeConflict()
    renderer.penMode = true
    renderer.reloaded.length = 0
    const copyBytes = laptopHost.bytes(group.pairs[0].copyPath)
    const expected = await preview(group)
    const result = await laptop.resolveConflict(group, 'copy', expected)
    assert.equal(result.status, 'resolved', result.message)
    assert.deepEqual(laptopHost.bytes(NOTE), copyBytes, 'the kept version is byte for byte the one chosen')
    assert.equal(laptopHost.bytes(group.pairs[0].copyPath), null, 'the copy is gone')
    assert.deepEqual(renderer.reloaded, [`copy:${NOTE}|${group.pairs[0].copyPath}`], 'the app is told: the note was replaced (tab and board reload), the copy is gone (its tab moves to the note)')
    await syncBoth()
    assert.deepEqual(await contentOf(tabletHost.bytes(NOTE)), await contentOf(copyBytes), 'and the other device agrees')
    await settle(group)
  })

  await check('a saved note open in pen mode: keep mine', async () => {
    const group = await makeConflict()
    renderer.penMode = true
    renderer.reloaded.length = 0
    const mine = laptopHost.bytes(NOTE)
    const result = await laptop.resolveConflict(group, 'original', await preview(group))
    assert.equal(result.status, 'resolved', result.message)
    assert.deepEqual(laptopHost.bytes(NOTE), mine, 'nothing local was replaced')
    assert.equal(laptopHost.bytes(group.pairs[0].copyPath), null)
    assert.deepEqual(renderer.reloaded, [`original:${NOTE}|${group.pairs[0].copyPath}`], 'the app is told the copy is gone (a tab on it closes)')
    await settle(group)
  })

  for (const [label, extra] of [['unsaved ink', { text: null, stroke: 'neu' }], ['unsaved typing', { text: 'getippt', stroke: null }], ['a pending autosave', { text: 'autosave', stroke: null }]]) {
    await check(`${label} before the comparison is saved first; keep mine keeps it, keep the copy replaces exactly what was shown`, async () => {
      for (const keep of ['original', 'copy']) {
        const group = await makeConflict()
        renderer.penMode = true
        const savedBefore = renderer.saves
        const unsaved = { text: `Laptop ${round}${extra.text ? ` ${extra.text}` : ''}`, strokes: ['b', 'l', ...(extra.stroke ? [extra.stroke] : [])] }
        renderer.unsaved = await note(unsaved.text, unsaved.strokes)
        const copyBytes = laptopHost.bytes(group.pairs[0].copyPath)
        const expected = await preview(group)
        assert.equal(renderer.saves, savedBefore + 1, 'the app saved before the versions were read')
        assert.deepEqual(await contentOf(laptopHost.bytes(NOTE)), unsaved, 'the comparison shows the saved edit')
        const result = await laptop.resolveConflict(group, keep, expected)
        assert.equal(result.status, 'resolved', result.message)
        if (keep === 'original') assert.deepEqual(await contentOf(laptopHost.bytes(NOTE)), unsaved, 'keep mine: the edit is the note')
        else assert.deepEqual(laptopHost.bytes(NOTE), copyBytes, 'keep the copy: exactly the chosen bytes')
        await syncBoth()
        await settle(group)
      }
    })
  }

  await check('an edit made after the comparison (ink while the choice waits) is saved and never replaced: changed, both versions stay', async () => {
    const group = await makeConflict()
    renderer.penMode = true
    const expected = await preview(group)
    const copyBytes = laptopHost.bytes(group.pairs[0].copyPath)
    renderer.unsaved = await note(`Laptop ${round}`, ['b', 'l', 'spaet'])
    const result = await laptop.resolveConflict(group, 'copy', expected)
    assert.equal(result.status, 'changed', 'nothing is decided on a version the user did not see')
    assert.deepEqual(await contentOf(laptopHost.bytes(NOTE)), { text: `Laptop ${round}`, strokes: ['b', 'l', 'spaet'] }, 'the late ink is on disk, not lost')
    assert.deepEqual(laptopHost.bytes(group.pairs[0].copyPath), copyBytes, 'the copy is untouched')
    await settle(group)
  })

  await check('a save that fails: accurate refusal, nothing touched, and the queue shows it once without retrying', async () => {
    const group = await makeConflict()
    renderer.penMode = true
    const expected = await preview(group)
    renderer.unsaved = await note(`Laptop ${round}`, ['b', 'l', 'ungespeichert'])
    renderer.saveFails = true
    const before = { note: laptopHost.bytes(NOTE), copy: laptopHost.bytes(group.pairs[0].copyPath) }
    await assert.rejects(laptop.resolveConflict(group, 'copy', expected), (error) => {
      assert.equal(error.message, `„${NOTE}“ ist gerade geöffnet und konnte nicht gespeichert werden. Beide Fassungen sind noch da; versuche es erneut, sobald die Notiz gespeichert ist.`)
      return true
    })
    assert.deepEqual(laptopHost.bytes(NOTE), before.note)
    assert.deepEqual(laptopHost.bytes(group.pairs[0].copyPath), before.copy)

    let calls = 0
    const counted = { subscribe: (listener) => laptop.subscribe(listener), getState: () => laptop.getState(), resolveConflict: (...args) => { calls += 1; return laptop.resolveConflict(...args) } }
    const queue = new ConflictQueue(counted)
    let notifications = 0
    queue.subscribe(() => { notifications += 1 })
    queue.enqueue(group, 'copy', expected, 'Aufgaben')
    for (let i = 0; i < 100 && queue.pendingCount(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    const [entry] = queue.getSnapshot()
    assert.equal(entry.state, 'failed')
    assert.match(entry.message, /konnte nicht gespeichert werden/u)
    const seen = notifications
    await new Promise((resolve) => setTimeout(resolve, 1500))
    // Sync cycles in the meantime do not start it again.
    await laptop.syncNow('manual')
    assert.equal(calls, 1, 'the engine was asked once; no retry loop')
    assert.equal(queue.getSnapshot().length, 1, 'one notice')
    assert.ok(notifications - seen <= 3, 'the notice does not keep changing')
    // The note is saved now: "Erneut versuchen" applies the same choice.
    renderer.saveFails = false
    assert.equal(queue.retry(entry.id), true)
    for (let i = 0; i < 300 && queue.pendingCount(); i += 1) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.equal(calls, 2)
    const retried = queue.getSnapshot()[0]
    // The save landed after the comparison: the engine says changed (the user compares again), never replaces it.
    assert.equal(retried.state, 'changed', retried.message ?? '')
    assert.deepEqual((await contentOf(laptopHost.bytes(NOTE))).strokes, ['b', 'l', 'ungespeichert'], 'the ink that could not be saved first is there now')
    assert.equal(queue.retry(retried.id), false, 'only a failed entry can be retried')
    await settle(group)
  })

  await check('audit 1: the resolution locks the notes (tabs read-only, board closed) and always releases them', async () => {
    for (const [keep, outcome] of [['copy', 'resolved'], ['original', 'refused']]) {
      const group = await makeConflict()
      renderer.penMode = true
      renderer.locks.length = 0
      renderer.released.length = 0
      const expected = await preview(group)
      assert.equal(renderer.locks.length, 0, 'the comparison does not lock')
      if (outcome === 'refused') renderer.hold = true
      const run = laptop.resolveConflict(group, keep, expected)
      if (outcome === 'refused') await assert.rejects(run)
      else assert.equal((await run).status, 'resolved')
      const pair = [NOTE, group.pairs[0].copyPath]
      assert.deepEqual(renderer.locks, [pair], `${keep}: locked before the checks`)
      assert.deepEqual(renderer.released, [pair], `${keep}: released after the ${outcome} run`)
      await settle(group)
    }
  })

  for (const keep of ['original', 'both']) {
    await check(`audit 2: keep ${keep}: the copy edited while the resolution runs (its open tab saved) is not removed`, async () => {
      const group = await makeConflict()
      const expected = await preview(group)
      const copyPath = group.pairs[0].copyPath
      const typed = await note('In der Kopie getippt', ['b', 'k'])
      // The copy's open tab saves typing after the resolution read the copy for its checks (keep mine: the upload
      // check; keep both: the read of the bytes to keep), before the copy is removed.
      let reads = 0
      laptopHost.hooks.onRead = (file) => { if (file === copyPath && ++reads === (keep === 'original' ? 2 : 3)) laptopHost.put(copyPath, typed) }
      const result = await laptop.resolveConflict(group, keep, expected)
      laptopHost.hooks.onRead = null
      if (keep === 'original') assert.equal(result.status, 'changed', 'nothing is removed on a copy that changed after the comparison')
      assert.deepEqual(laptopHost.bytes(copyPath), typed, 'the typed copy is still there')
      await settle(group)
    })
  }

  await check('audit 3: a .fanote working copy that cannot be packed refuses as unsaved (keep mine would remove it)', async () => {
    const group = await makeConflict()
    const expected = await preview(group)
    const copyPath = group.pairs[0].copyPath
    renderer.packFails = [copyPath]
    await assert.rejects(laptop.resolveConflict(group, 'original', expected), (error) => {
      assert.equal(error.message, `„${copyPath}“ ist gerade geöffnet und konnte nicht gespeichert werden. Beide Fassungen sind noch da; versuche es erneut, sobald die Notiz gespeichert ist.`)
      return true
    })
    renderer.packFails = []
    assert.ok(laptopHost.bytes(copyPath), 'the copy stays')
    await settle(group)
  })

  await check('an outside change waiting for the decision: its own message', async () => {
    const group = await makeConflict()
    const expected = await preview(group)
    renderer.hold = true
    await assert.rejects(laptop.resolveConflict(group, 'original', expected), /wartet auf deine Entscheidung: die Notiz wurde ausserhalb von FaNotes geändert/u)
    assert.ok(laptopHost.bytes(group.pairs[0].copyPath), 'the copy stays')
    await settle(group)
  })

  await check('without the app hooks (other hosts) the old rule stands: busy refuses', async () => {
    const plainHost = createHost('Plain')
    const plain = new SyncEngine(new SyncApi(ORIGIN))
    plain.attach(plainHost, { platform: 'linux', deviceName: () => 'Plain', automatic: () => false, isPathBusy: (file) => file === 'A.md' })
    await plain.start()
    await plain.login('conflict-busy@example.com', 'korrektes pferd batterie')
    await assert.rejects(plain.resolveConflict({ id: 'x', title: 'A', path: 'A.md', device: null, pairs: [{ path: 'A.md', copyPath: 'A (Konflikt X 2026-12-09 10-00).md' }] }, 'copy', {}), /„A\.md“ ist gerade geöffnet und konnte nicht gespeichert werden/u)
    plain.dispose()
  })

  await check('messages translate (en rules, fr/it templates)', async () => {
    const { translateTemplatedText } = await vite.ssrLoadModule('/src/lib/uiTemplates.ts')
    const { conflictBusyMessage } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
    const identity = (value) => value
    assert.equal(translateTemplatedText(conflictBusyMessage(NOTE, 'unsaved'), identity), `“${NOTE}” is open and could not be saved. Both versions are still there; try again once the note is saved.`)
    assert.equal(translateTemplatedText(conflictBusyMessage(NOTE, 'hold'), identity), `“${NOTE}” is waiting for your decision: the note was changed outside FaNotes. Decide in the notice above the note, then try again.`)
    assert.equal(translateTemplatedText(conflictBusyMessage(NOTE, 'story'), identity), `“${NOTE}” is open in writing mode. Close writing mode, then try again.`)
    for (const language of ['fr', 'it']) {
      const templates = JSON.parse(fs.readFileSync(path.join(appRoot, 'resources', 'i18n', `templates.${language}.json`), 'utf8'))
      for (const reason of ['unsaved', 'hold', 'story']) {
        const key = conflictBusyMessage('{p1}', reason)
        assert.ok(templates[key]?.includes('{p1}'), `templates.${language}.json has ${reason}`)
      }
    }
  })

  laptop.dispose()
  tablet.dispose()
  console.log(`check-conflict-busy-flush: ok (${passed} checks)`)
} finally {
  await vite.close()
  httpServer.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}
