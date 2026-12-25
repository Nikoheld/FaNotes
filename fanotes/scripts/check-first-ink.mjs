// The first ink of a note, drawn on two devices before either synced (FN-26): one note with the strokes of both.
//   - rule: the shared cases (scripts/fixtures/first-ink-cases.json, the Kotlin tests read the same file);
//   - a page the other app saved again (scripts/fixtures/same-page-cases.json): its strokes are the same strokes;
//   - engine: two devices against the real server module, in both directions, and the device that only reads settles
//     without a merge or a copy of its own.
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
globalThis.window = Object.assign(Object.create(null), { setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args), addEventListener: () => undefined, removeEventListener: () => undefined, location: { origin: 'http://127.0.0.1' } })
const temporary = mkdtempSync(join(tmpdir(), 'fanotes-first-ink-'))
Object.assign(process.env, { FANOTES_SYNC_DIR: join(temporary, 'server'), FANOTES_SYNC_REGISTER_PER_HOUR: '1000', FANOTES_FANOTE_MIGRATION: '1' })
const say = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; say(...args) }
let handle = null
const httpServer = createHttpServer(async (request, response) => { if (!await handle(request, response, new URL(request.url, 'http://localhost'))) { response.writeHead(404); response.end() } })
await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve))
const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
handle = (await import('../../fanotes-site/sync-api.mjs')).handleSyncRequest
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const load = (file) => vite.ssrLoadModule(file)
const { SyncApi } = await load('/src/lib/sync/api.ts')
const { SyncEngine } = await load('/src/lib/sync/engine.ts')
const { mergeNoteStrict } = await load('/src/lib/sync/autoMerge.ts')
const { buildFanoteBase, mergeFanote, parseFanoteBase } = await load('/src/lib/sync/fanoteMerge.ts')
const famd = await load('/src/lib/famd.ts')
const fanote = await load('/src/lib/fanote/index.ts')

const [encoder, decoder] = [new TextEncoder(), new TextDecoder()]
const STEP = 1 / 65535 + 1e-9
let passed = 0
const failures = []
const check = async (name, run) => {
  try { await run(); passed += 1; console.log(`  ok  ${name}`) } catch (error) { failures.push(name); console.error(`FAILED: ${name}\n${error?.stack ?? error}`) }
}
const T0 = '2026-12-25T08:00:00.000Z'
const GENERATOR = { app: 'FaNotes', version: '2026.12.2', platform: 'desktop' }
const marker = (id) => `<!-- fanotes-ink:${id} -->`
const text = (prose, id) => `${prose}${id ? `${marker(id)}\n` : ''}`
const famdOf = (prose, payload, encoding = 'v2') => famd.serializeFamd(prose, { schema: 'fanotes-famd-v1', updatedAt: T0, ink: null, worksheets: [], ...payload }, encoding)
const archive = async (prose, payload, { id = null, modified = T0, kind = 'markdown', encoding } = {}) => (await fanote.writeFanote({
  kind, title: 'Notiz', created: T0, modified, generator: GENERATOR,
  entries: new Map([
    ...(kind === 'pdf' ? [['document.pdf', encoder.encode('%PDF-1.4 made up')]] : [['note.md', encoder.encode(text(prose, id))]]),
    ...(payload ? [['note.famd', encoder.encode(famdOf(kind === 'pdf' ? '' : text(prose, id), payload, encoding))]] : []),
  ]),
})).bytes
const entry = (bytes, name) => decoder.decode(fanote.extractZipEntry(bytes, fanote.openFanote(bytes).directory.byName.get(name)))
const payloadIn = (bytes) => famd.parseFamd(entry(bytes, 'note.famd')).payload
const merge = async (base, local, remote) => mergeFanote({ base: parseFanoteBase(buildFanoteBase(base, 'a'.repeat(64)), 'a'.repeat(64)), local, remote, generator: GENERATOR, now: new Date(T0) })

// ── The shared cases ────────────────────────────────────────────────────────
const { cases } = JSON.parse(readFileSync(new URL('./fixtures/first-ink-cases.json', import.meta.url), 'utf8'))
assert.ok(cases.length >= 20)
const near = (ink, expected) => {
  for (const key of ['sourceWidth', 'sourceHeight', 'sourceOriginX', 'sourceOriginY']) assert.equal(ink[key] ?? 0, expected[key], key)
  assert.equal(ink.strokes.length, expected.strokes.length)
  ink.strokes.forEach((stroke, index) => {
    const points = expected.strokes[index].points
    assert.equal(stroke.points.length, points.length)
    stroke.points.forEach((point, at) => assert.ok(Math.abs(point.x - points[at].x) <= STEP && Math.abs(point.y - points[at].y) <= STEP, `stroke ${index}, point ${at}`))
  })
}
for (const { id, title, local, remote, expected } of cases) {
  for (const encoding of ['v1', 'v2']) {
    await check(`rule ${id}: ${title} (${encoding})`, async () => {
      const base = await archive('Text\n', null)
      const [mine, theirs] = [await archive('Text\n', local, { id: 'ink-l', encoding }), await archive('Text\n', remote, { id: 'ink-r', encoding })]
      const merged = await merge(base, mine, theirs)
      if (expected === 'refuse') { assert.equal(merged, null); return }
      assert.equal(merged?.kind, 'merged')
      near(payloadIn(merged.bytes).ink, expected)
      assert.equal(entry(merged.bytes, 'note.md'), text('Text\n', 'ink-r'), 'one link, the remote one')
      assert.equal(payloadIn(merged.bytes).ink.paperStyle, local.ink.paperStyle)
      assert.deepEqual([merged.inkRecord.id, JSON.parse(merged.inkRecord.json).strokes.length], ['ink-r', expected.strokes.length])
      assert.equal((payloadIn(merged.bytes).textFields ?? []).length, (local.textFields ?? []).length + (remote.textFields ?? []).length)
      for (const [key, holder] of [['noteLinks', payloadIn(merged.bytes)], ['sections', payloadIn(merged.bytes).ink]]) assert.deepEqual((holder[key] ?? []).map((item) => item.id), expected[key] ?? [], key)
      // A side that is on the common page already keeps its points as they are.
      if (expected.sourceWidth === remote.ink.sourceWidth && expected.sourceHeight === remote.ink.sourceHeight && expected.sourceOriginX === (remote.ink.sourceOriginX ?? 0) && expected.sourceOriginY === (remote.ink.sourceOriginY ?? 0)) {
        const own = payloadIn(theirs).ink.strokes
        assert.deepEqual(payloadIn(merged.bytes).ink.strokes.slice(-own.length), own)
      }
    })
  }
}

// ── One page, saved again by the other app ──────────────────────────────────
const { readSavedInkStrokes } = await load('/src/lib/inkDocument.ts')
const samePage = JSON.parse(readFileSync(new URL('./fixtures/same-page-cases.json', import.meta.url), 'utf8')).cases
assert.ok(samePage.length >= 11)
const catalogs = { symbolIds: new Set(), brushIds: new Set(), effectIds: new Set(['solid']) }
/** The page as the desktop hands it on after reading it. */
const savedAgain = (strokes) => JSON.parse(JSON.stringify(readSavedInkStrokes(strokes, '#000000', {}, catalogs)))
for (const { id, title, base, local, remote, expected } of samePage) {
  for (const encoding of ['v1', 'v2']) {
    await check(`saved again ${id}: ${title} (${encoding})`, async () => {
      // The side the desktop saved is what its reader makes of the page today, so the cases stay true.
      const desktopSide = local.ink.strokes[0].colorEffect ? local : remote
      assert.deepEqual(savedAgain(desktopSide.ink.strokes), desktopSide.ink.strokes, 'nothing left to fill in')
      assert.ok(savedAgain(base.ink.strokes).filter((stroke) => desktopSide.ink.strokes.some((other) => JSON.stringify(other) === JSON.stringify(stroke))).length >= 1, 'strokes of the common page as the desktop saves them')
      assert.ok(!base.ink.strokes.some((stroke) => desktopSide.ink.strokes.some((other) => JSON.stringify(other) === JSON.stringify(stroke))), 'and none of them is spelled as before')
      const merged = await merge(await archive('Text\n', base, { id: 'ink-r', encoding }), await archive('Text\n', local, { id: 'ink-r', encoding }), await archive('Text\n', remote, { id: 'ink-r', encoding }))
      assert.equal(merged?.kind, 'merged')
      const strokes = payloadIn(merged.bytes).ink.strokes
      near({ ...base.ink, strokes }, { ...base.ink, sourceOriginX: 0, sourceOriginY: 0, ...expected })
      const plain = (list) => list.map((stroke) => ({ ...stroke, points: stroke.points.map(({ x: _x, y: _y, ...point }) => point) }))
      assert.deepEqual(plain(strokes), plain(expected.strokes), 'as the remote side spells them')
    })
  }
}

const [first, second] = [cases[0].local.ink, cases[0].remote.ink]
await check('rule: text typed on both sides is merged as well, and other data of the page stays', async () => {
  const base = await archive('Eins\nZwei\nDrei\n', null)
  const merged = await merge(base,
    await archive('Eins!\nZwei\nDrei\n', { ink: first }, { id: 'ink-l' }),
    await archive('Eins\nZwei\nDrei!\n', { ink: { ...second, sections: [{ id: 's1', title: 'Teil', top: 0.1, bodyTop: 0.15 }] }, noteLinks: [{ id: 'k1', sourcePath: 'Notiz.md', targetPath: 'Andere.md', page: 1, x: 0.2, y: 0.2, style: 'symbol', label: 'Andere' }] }, { id: 'ink-r' }))
  assert.equal(entry(merged.bytes, 'note.md'), text('Eins!\nZwei\nDrei!\n', 'ink-r'))
  assert.equal(famd.parseFamd(entry(merged.bytes, 'note.famd')).markdown, text('Eins!\nZwei\nDrei!\n', 'ink-r').trimEnd())
  assert.deepEqual([payloadIn(merged.bytes).noteLinks?.length, payloadIn(merged.bytes).ink.sections?.length], [1, 1], 'what only the other side has is no deletion here')
})
await check('rule: a PDF (no link in a text) and a .famd that had no ink yet', async () => {
  const base = await archive('', null, { kind: 'pdf' })
  const merged = await merge(base, await archive('', { ink: { ...first, createdAt: '2026-12-25T09:00:00.000Z' } }, { kind: 'pdf' }), await archive('', { ink: second }, { kind: 'pdf' }))
  assert.equal(payloadIn(merged.bytes).ink.strokes.length, 2)
  const note = mergeNoteStrict(encoder.encode(famdOf('Text\n', {})), encoder.encode(famdOf(text('Text\n', 'ink-l'), { ink: first })), encoder.encode(famdOf(text('Text\n', 'ink-r'), { ink: second })))
  const read = famd.parseFamd(decoder.decode(note))
  assert.deepEqual([read.payload.ink.strokes.length, read.markdown], [2, `Text\n${marker('ink-r')}`])
})
await check('rule: one stroke id for two strokes, sections on both sides, an earlier ink or no common version: both notes stay', async () => {
  const base = await archive('Text\n', null)
  const stroked = (ink, extra, more = {}) => ({ ink: { ...ink, ...more, strokes: ink.strokes.map((stroke) => ({ ...stroke, ...extra })) } })
  const pair = async (l, r, from = base) => merge(from, await archive('Text\n', l, { id: 'ink-l', encoding: 'v1' }), await archive('Text\n', r, { id: 'ink-r', encoding: 'v1' }))
  assert.equal(await pair(stroked(first, { id: 's' }), stroked(second, { id: 's' })), null, 'one id')
  const section = (id) => ({ sections: [{ id, title: id, top: 0.1, bodyTop: 0.15 }] })
  assert.equal(await pair(stroked(first, {}, section('a')), stroked(second, {}, section('b'))), null, 'sections')
  assert.equal(await pair({ ink: first }, { ink: second }, await archive('Text\n', { ink: { ...first, strokes: [] } }, { id: 'ink-0' })), null, 'earlier ink')
  assert.equal(await mergeFanote({ base: null, local: await archive('Text\n', { ink: first }, { id: 'ink-l' }), remote: await archive('Text\n', { ink: second }, { id: 'ink-r' }), generator: GENERATOR, now: new Date(T0) }), null)
})

// ── Two devices ─────────────────────────────────────────────────────────────
const makeDevice = (id, name) => {
  const [files, state, secrets] = [new Map(), new Map(), new Map()]
  let clock = 1_700_000_000_000
  const engine = new SyncEngine(new SyncApi(ORIGIN))
  engine.attach({
    async vaultId() { return `vault-ink-${id}` },
    async scan() { return [...files].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { const file = files.get(path); if (!file) throw new Error('ENOENT'); return file.bytes },
    async write(path, bytes, mtimeMs) { clock += 1000; files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || clock }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(vault) { return state.get(vault) ?? null },
    async writeState(vault, json) { if (json === null) state.delete(vault); else state.set(vault, json) },
    async readSecrets(slot = 'account') { return secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) secrets.delete(slot); else secrets.set(slot, json) },
  }, { platform: 'linux', deviceName: () => name, automatic: () => false, mergeBases: true, onApplied: () => undefined, onConflict: () => undefined, onSignedOut: () => undefined })
  return {
    engine, files, secrets,
    put: (path, bytes) => { clock += 1000; files.set(path, { bytes, mtimeMs: clock }) },
    sync: async () => { await engine.syncNow('manual'); await engine.flushMergeBases(); assert.equal(engine.getState().status, 'idle', `${name}: ${engine.getState().error}`) },
  }
}
let accounts = 0
for (const [mine, theirs] of [[cases[2].local.ink, cases[2].remote.ink], [cases[2].remote.ink, cases[2].local.ink], [first, second]]) {
  await check(`engine: ${mine.sourceHeight} px here, ${theirs.sourceHeight} px there: one note with both, no copy, and the other device settles`, async () => {
    accounts += 1
    const [a, b] = [makeDevice(`${accounts}-a`, 'Laptop'), makeDevice(`${accounts}-b`, 'Tablet')]
    await a.engine.start()
    await a.engine.register(`firstink${accounts}@example.com`, 'korrektes pferd batterie')
    b.secrets.set('account', a.secrets.get('account'))
    await b.engine.start()
    await a.engine.fanoteFormatStep('claim')
    await a.engine.fanoteFormatStep('progress', { done: 0, total: 0 })
    await a.engine.fanoteFormatStep('done')
    await b.engine.fanoteFormatState()
    const path = 'Notiz.fanote'
    a.put(path, await archive('Text\n', null))
    await a.sync()
    await b.sync()
    a.put(path, await archive('Text\n', { ink: theirs }, { id: 'ink-a' }))
    a.put('.fanotes/assets/ink-a.json', encoder.encode(JSON.stringify(theirs)))
    b.put(path, await archive('Text\n', { ink: mine }, { id: 'ink-b' }))
    b.put('.fanotes/assets/ink-b.json', encoder.encode(JSON.stringify(mine)))
    await a.sync()
    await b.sync()
    const merged = b.files.get(path).bytes
    await a.sync()
    assert.deepEqual(a.files.get(path).bytes, merged, 'the other device takes the merged note as it is')
    for (let round = 0; round < 2; round += 1) { await b.sync(); await a.sync() }
    for (const device of [a, b]) {
      assert.deepEqual(device.files.get(path).bytes, merged, 'nobody writes it again')
      assert.deepEqual([...device.files.keys()].filter((name) => /\(Konflikt/u.test(name)), [])
      assert.equal(entry(merged, 'note.md'), text('Text\n', 'ink-a'))
      assert.equal(payloadIn(merged).ink.strokes.length, 2)
    }
    assert.equal(JSON.parse(decoder.decode(b.files.get('.fanotes/assets/ink-b.json').bytes)).strokes.length, 1, 'the old record stays')
    assert.equal(JSON.parse(decoder.decode(b.files.get('.fanotes/assets/ink-a.json').bytes)).strokes.length, 2, 'the record of the link holds both')
  })
}

await vite.close()
httpServer.close()
rmSync(temporary, { recursive: true, force: true })
console.log(failures.length ? `first ink: ${failures.length} of ${passed + failures.length} failed` : `first ink: ${passed} checks passed`)
process.exit(failures.length ? 1 : 0)
