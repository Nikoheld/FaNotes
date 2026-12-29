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
await check('rule: an entry of the section list without id and edges (handwriting nobody can read) is never lost and never there twice', async () => {
  const lost = { hidden: { widthPx: 900, heightPx: 200, strokes: second.strokes } }
  const other = { hidden: { ...lost.hidden, heightPx: 300 } }
  const page = (ink, more = {}) => ({ ink: { ...ink, ...more } })
  const sectionsOf = (merged) => (merged ? payloadIn(merged.bytes).ink.sections : 'both notes stay')
  const [none, l, r] = [await archive('Text\n', null), { id: 'ink-l', encoding: 'v1' }, { id: 'ink-r', encoding: 'v1' }]
  // The first ink of both, the entry on one side or on both.
  assert.deepEqual(sectionsOf(await merge(none, await archive('Text\n', page(first), l), await archive('Text\n', page(second, { sections: [lost] }), r))), [lost])
  assert.deepEqual(sectionsOf(await merge(none, await archive('Text\n', page(first, { sections: [lost] }), l), await archive('Text\n', page(second), r))), [lost])
  assert.deepEqual(sectionsOf(await merge(none, await archive('Text\n', page(first, { sections: [lost] }), l), await archive('Text\n', page(second, { sections: [lost] }), r))), [lost])
  assert.equal(sectionsOf(await merge(none, await archive('Text\n', page(first, { sections: [lost] }), l), await archive('Text\n', page(second, { sections: [other] }), r))), 'both notes stay')
  // A page both have: each side draws a stroke, one side writes text, one side saved the entry and the other drew.
  const known = { ...first, sections: [lost] }
  const more = (ink, stroke) => ({ ...ink, strokes: [...ink.strokes, { ...stroke, color: '#0000ff' }] })
  const [x, y] = [second.strokes[0], { ...second.strokes[0], baseWidth: 7 }]
  const drawn = await merge(await archive('Text\n', page(known), r), await archive('Text\n', page(more(known, x)), r), await archive('Text\n', page(more(known, y)), r))
  assert.deepEqual([sectionsOf(drawn), payloadIn(drawn.bytes).ink.strokes.length], [[lost], first.strokes.length + 2])
  assert.deepEqual(sectionsOf(await merge(await archive('Text\n', page(known), r), await archive('Text!\n', page(known), r), await archive('Text\n', page(more(known, y)), r))), [lost])
  assert.equal(sectionsOf(await merge(await archive('Text\n', page(first), r), await archive('Text\n', page(known), r), await archive('Text\n', page(more(first, y)), r))), 'both notes stay')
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

// ── The page grew on one side, both drew ────────────────────────────────────
const { cases: grown } = JSON.parse(readFileSync(new URL('./fixtures/grown-page-cases.json', import.meta.url), 'utf8'))
assert.ok(grown.length >= 28)
/** The strokes as places on the paper, whatever their order. */
const onPaper = (ink) => ink.strokes.map((stroke) => stroke.points.map(({ x, y }) => [x * ink.sourceWidth - ink.sourceOriginX, y * ink.sourceHeight - ink.sourceOriginY]).flat()).sort((left, right) => left[0] - right[0] || left[1] - right[1])
const samePaper = (got, expected) => {
  const [left, right] = [onPaper(got), onPaper(expected)]
  assert.equal(left.length, right.length, 'number of strokes')
  left.forEach((stroke, index) => { assert.equal(stroke.length, right[index].length); stroke.forEach((value, at) => assert.ok(Math.abs(value - right[index][at]) <= 0.1, `stroke ${index}: ${value} for ${right[index][at]}`)) })
}
for (const { id, title, base, local, remote, expected } of grown) {
  for (const encoding of ['v1', 'v2']) {
    await check(`grown ${id}: ${title} (${encoding})`, async () => {
      const [before, mine, theirs] = await Promise.all([base, local, remote].map((side) => archive('Text\n', side, { id: 'ink-1', encoding })))
      const [merged, swapped] = [await merge(before, mine, theirs), await merge(before, theirs, mine)]
      if (expected === 'refuse') { assert.deepEqual([merged, swapped], [null, null]); return }
      assert.deepEqual([merged?.kind, swapped?.kind], ['merged', 'merged'])
      const ink = payloadIn(merged.bytes).ink
      assert.deepEqual([ink.sourceWidth, ink.sourceHeight, ink.sourceOriginX, ink.sourceOriginY], [expected.sourceWidth, expected.sourceHeight, expected.sourceOriginX, expected.sourceOriginY])
      assert.deepEqual(ink.strokes.map((stroke) => stroke.textureSeed), expected.strokes.map((stroke) => stroke.textureSeed), 'order')
      const fields = (list) => list.map((stroke) => ({ ...stroke, points: stroke.points.map(({ x: _x, y: _y, ...point }) => point) }))
      assert.deepEqual(fields(ink.strokes), fields(expected.strokes), 'spelled as the remote side has them')
      samePaper(ink, expected)
      samePaper(payloadIn(swapped.bytes).ink, expected)
      if (merged.inkRecord) assert.deepEqual([merged.inkRecord.id, JSON.parse(merged.inkRecord.json).strokes.length], ['ink-1', expected.strokes.length])
      // The other device draws on while the merge is on its way: the next merge starts from what it uploaded.
      const later = structuredClone(remote)
      later.ink.strokes.push({ ...structuredClone(remote.ink.strokes[0] ?? local.ink.strokes[0]), id: undefined, textureSeed: 99, points: [{ x: 0.5, y: 0.5, t: 99_000, pressure: 0.5 }, { x: 0.52, y: 0.51, t: 99_008, pressure: 0.5 }] })
      const again = await merge(theirs, await archive('Text\n', later, { id: 'ink-1', encoding }), merged.bytes)
      assert.equal(payloadIn(again.bytes).ink.strokes.length, expected.strokes.length + 1, 'merged once more: nothing doubled')
    })
  }
}
await check('grown: a page saved and opened again after every growth still counts as the same strokes', async () => {
  // Every save rounds the points to the file's steps.
  const start = grown[0].base
  let page = start.ink
  const store = (ink) => famd.parseFamd(famdOf('', { ink }, 'v2')).payload.ink
  for (let step = 1; step <= 12; step += 1) {
    const [height, pad] = [page.sourceHeight + 97, step % 3 ? 0 : 36]
    page = store({ ...page, sourceHeight: height + pad, sourceOriginY: page.sourceOriginY + pad, strokes: page.strokes.map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point, y: (point.y * page.sourceHeight + pad) / (height + pad) })) })) })
  }
  const drawn = (ink, seed) => ({ ...ink, strokes: [...ink.strokes, { ...structuredClone(ink.strokes[0]), textureSeed: seed, points: ink.strokes[0].points.map((point) => ({ ...point, y: point.y + 0.2, t: point.t + seed * 1000 })) }] })
  const merged = await merge(await archive('Text\n', start, { id: 'ink-1' }), await archive('Text\n', { ink: drawn(start.ink, 21) }, { id: 'ink-1' }), await archive('Text\n', { ink: drawn(page, 22) }, { id: 'ink-1' }))
  assert.equal(payloadIn(merged.bytes).ink.strokes.length, start.ink.strokes.length + 2)
})

await check('grown: 400 made-up pairs of edits (grow on any edge, draw, erase): exactly the strokes that must be there', async () => {
  let state = 20261225
  const random = (count) => { state = (Math.imul(state, 1103515245) + 12345) >>> 0; return (state >>> 8) % count }
  const cache = new Map()
  /** Seed -> the same made-up stroke in paper px. */
  const stroke = (seed) => { if (!cache.has(seed)) cache.set(seed, Array.from({ length: 2 + random(9) }, (_, at) => ({ x: 20 + random(800) + at, y: 20 + random(1200) + at * 2, t: seed * 1000 + at * 8, pressure: 0.5 }))); return cache.get(seed) }
  const inkOf = (box, seeds) => famd.parseFamd(famdOf('', { ink: { schemaVersion: 1, title: 'Notiz', sourceWidth: box.w + box.ox, sourceHeight: box.h + box.oy, sourceOriginX: box.ox, sourceOriginY: box.oy, strokes: seeds.map((seed) => ({ color: '#1f2933', width: 3, brush: 'fineliner', textureSeed: seed, points: stroke(seed).map((point) => ({ ...point, x: (point.x + box.ox) / (box.w + box.ox), y: (point.y + box.oy) / (box.h + box.oy) })) })) } }, 'v2')).payload
  let next = 1
  for (let round = 0; round < 400; round += 1) {
    const box = { w: 900, h: 1273 + random(3) * 400, ox: random(2) * 54, oy: random(2) * 61 }
    const seeds = Array.from({ length: 1 + random(12) }, () => next++)
    const side = () => {
      const page = { w: box.w + random(3) * 130, h: box.h + random(3) * 377, ox: box.ox + random(3) * 47, oy: box.oy + random(3) * 83 }
      const [kept, added] = [seeds.filter(() => random(4)), Array.from({ length: 1 + random(4) }, () => next++)]
      return { kept, added, ink: inkOf(page, [...kept, ...added]) }
    }
    const [l, r] = [side(), side()]
    const [b, mine, theirs] = [inkOf(box, seeds), l.ink, r.ink].map((payload) => encoder.encode(famd.serializeFamd(text('Text\n', 'ink-1'), payload, 'v2')))
    const merged = mergeNoteStrict(b, mine, theirs)
    assert.ok(merged, `round ${round}: refused`)
    const { ink } = famd.parseFamd(decoder.decode(merged)).payload
    const wanted = [...seeds.filter((seed) => l.kept.includes(seed) && r.kept.includes(seed)), ...l.added, ...r.added]
    assert.deepEqual(ink.strokes.map((item) => item.textureSeed).sort((x, y) => x - y), wanted.sort((x, y) => x - y), `round ${round}`)
    for (const item of ink.strokes) item.points.forEach((point, at) => {
      const place = stroke(item.textureSeed)[at]
      assert.ok(Math.abs(point.x * ink.sourceWidth - ink.sourceOriginX - place.x) < 0.1 && Math.abs(point.y * ink.sourceHeight - ink.sourceOriginY - place.y) < 0.1, `round ${round}: place`)
    })
  }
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
const twoDevices = async () => {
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
  return [a, b]
}
for (const [mine, theirs] of [[cases[2].local.ink, cases[2].remote.ink], [cases[2].remote.ink, cases[2].local.ink], [first, second]]) {
  await check(`engine: ${mine.sourceHeight} px here, ${theirs.sourceHeight} px there: one note with both, no copy, and the other device settles`, async () => {
    const [a, b] = await twoDevices()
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
for (const id of ['1', '2', '3', '6']) {
  await check(`engine, grown ${id}: both draw on a page that has ink, one page grew: one note, no copy, its record holds the same strokes`, async () => {
    const [a, b] = await twoDevices()
    const [path, record] = ['Notiz.fanote', '.fanotes/assets/ink-1.json']
    const { base, local, remote, expected } = grown.find((item) => item.id === id)
    const save = async (device, { ink }, updatedAt) => {
      const page = { ...ink, updatedAt }
      device.put(path, await archive('Text\n', { ink: page }, { id: 'ink-1' }))
      device.put(record, encoder.encode(JSON.stringify(page)))
    }
    await save(a, base, T0)
    await a.sync()
    await b.sync()
    await save(a, remote, '2026-12-25T10:05:00.000Z')
    await save(b, local, '2026-12-25T10:06:00.000Z')
    await a.sync()
    await b.sync()
    for (let round = 0; round < 3; round += 1) { await a.sync(); await b.sync() }
    for (const device of [a, b]) {
      assert.deepEqual([...device.files.keys()].filter((name) => /\(Konflikt/u.test(name)), [])
      samePaper(payloadIn(device.files.get(path).bytes).ink, expected)
      samePaper(JSON.parse(decoder.decode(device.files.get(record).bytes)), expected)
    }
    assert.deepEqual(a.files.get(path).bytes, b.files.get(path).bytes)
  })
}

await vite.close()
httpServer.close()
rmSync(temporary, { recursive: true, force: true })
console.log(failures.length ? `first ink: ${failures.length} of ${passed + failures.length} failed` : `first ink: ${passed} checks passed`)
process.exit(failures.length ? 1 : 0)
