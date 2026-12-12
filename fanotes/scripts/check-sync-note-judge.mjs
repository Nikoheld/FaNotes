// The sync judges each version of a note once (src/lib/famd.ts judgeNoteBytes) and in a worker (src/lib/sync/noteWorker.ts).
// Both must give exactly what the single functions gave before: one different byte in the identity or the canonical form
// and every note of every vault looks changed. This compares them over many synthetic notes:
// - v1 and v2, line endings, byte-order marks, prose that looks like a header, unknown fields at every level, sections
//   with parked (hidden) ink, text boxes, tombstones, links, backups, annotations, statistics, missing times;
// - `.fanote` archives of each kind with side pages, PDFs and pictures, stories, read-only kinds, previews;
// - damaged files: cut short, flipped bytes, broken UTF-8, a broken entry inside a whole archive.
// Then every operation through the real worker (also in parts) against the same functions called here, what a damaged note
// throws, and a worker that dies or hangs: the result is the same, only made here.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import { noteWorkerOptions, noteWorkerStats } from './lib/note-worker-shim.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
// A note without a time gets the current one and a text box without an id a random one: a fixed clock and no randomness
// here and in the worker, or two calls of the very same function would differ.
Math.random = () => 0.5
const NOW = Date.parse('2026-12-12T12:00:00.000Z')
const RealDate = Date
globalThis.Date = class extends RealDate { constructor(...args) { if (args.length) super(...args); else super(NOW) } static now() { return NOW } }
noteWorkerOptions.now = NOW

const vite = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
const { noteWork, equalBytes } = await vite.ssrLoadModule('/src/lib/sync/noteWork.ts')
const { runNoteWork } = await vite.ssrLoadModule('/src/lib/sync/noteWorkClient.ts')
const { judgeNote, canonicalNote } = await vite.ssrLoadModule('/src/lib/sync/noteJudge.ts')
const { sha256Hex } = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
const { fanoteBaseParts, buildFanoteBase } = await vite.ssrLoadModule('/src/lib/sync/fanoteMerge.ts')
const { mergeNoteStrict } = await vite.ssrLoadModule('/src/lib/sync/autoMerge.ts')
const core = store.core

let seed = Number(process.env.JUDGE_SEED) || 20261212
const random = () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = seed; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const int = (from, to) => from + Math.floor(random() * (to - from + 1))
const pick = (list) => list[int(0, list.length - 1)]
const chance = (p) => random() < p
const encode = (text) => new TextEncoder().encode(text)

const AT = ['2026-11-01T08:00:00.000Z', '2026-12-01T09:30:00Z', '2025-01-01', 'kaputt', undefined, 7]
const stroke = () => {
  const pointer = pick(['pen', 'mouse', null, 'mixed'])
  const points = Array.from({ length: int(0, 14) }, (_, k) => ({
    x: random() * 1.1 - 0.05, y: random(),
    ...(chance(0.8) ? { t: k * 8.33 } : {}), ...(chance(0.8) ? { pressure: random() } : {}), ...(chance(0.5) ? { tiltX: int(-60, 60), tiltY: int(-60, 60) } : {}),
    ...(pointer === 'mixed' ? (chance(0.7) ? { pointerType: pick(['pen', 'touch']) } : {}) : pointer ? { pointerType: pointer } : {}),
    ...(chance(0.05) ? { neu: { tief: [1, 'zwei'] } } : {}),
  }))
  return { color: pick(['#112233', '#e63946']), baseWidth: int(1, 9), brush: 'fineliner', ...(chance(0.9) ? { points } : {}), ...(chance(0.1) ? { figurePaths: [[0, 1, 2]] } : {}), ...(chance(0.2) ? { unbekannt: { a: [1, null, 'ü'] } } : {}) }
}
const ink = (depth = 0) => ({
  schemaVersion: 1, id: 'ink', title: 'Skizze', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: AT[0], ...(chance(0.9) ? { updatedAt: pick(AT) } : {}),
  strokes: chance(0.2) ? [] : Array.from({ length: int(0, 6) }, stroke),
  ...(chance(0.3) ? { searchTranscript: 'Satz des Pythagoras\na² + b²' } : {}),
  ...(chance(0.2) ? { zukunft: { version: 9, liste: [1, 2] } } : {}),
  // A collapsed section parks its strokes inside the page.
  ...(depth < 3 && chance(0.35) ? { sections: [{ id: 's1', collapsed: true, hidden: { strokes: [stroke()], ink: ink(depth + 1) } }] } : {}),
})
const MARKDOWN = ['', '   \n', '# Titel\n\nText mit äöü 😀', 'Zeile\r\nzweite\r\n', '﻿# Mit BOM\n', 'Im Text steht <!-- fanotes-famd:v1 chars=5 --> einfach so', '```\n<!-- fanotes-famd:v2 chars=9 crc=00000000 -->\n```', '{"schema":"fanotes-famd-v1"}', '<!-- fanotes-worksheet:blatt-1 -->\n\nAufgabe', 'x'.repeat(5000)]
const payload = () => ({
  schema: 'fanotes-famd-v1', ...(chance(0.9) ? { updatedAt: pick(AT) } : {}), ink: chance(0.15) ? null : ink(), worksheets: chance(0.2) ? ['blatt-1', 'un gültig'] : [],
  ...(chance(0.5) ? { pageStats: { createdAt: AT[0], modifiedAt: AT[1], openCount: int(1, 99), editMs: int(0, 1e6) } } : {}),
  ...(chance(0.3) ? { paperStyle: pick(['lines', 'plain', 'gibtsnicht']) } : {}),
  ...(chance(0.3) ? { textFields: [{ id: 'f1', x: 0.1, y: 0.2, width: 0.3, text: pick(['Feld', '', 'fanotes-famd:v2 im Feld']), updatedAt: 5 }] } : {}),
  ...(chance(0.2) ? { textFieldTombstones: [{ id: 'f0', deletedAt: NOW - 1000 }, { id: 'alt', deletedAt: 5 }] } : {}),
  ...(chance(0.2) ? { noteLinks: [{ id: 'l1', path: 'A/B.md', x: 0.2, y: 0.2, width: 0.2, height: 0.1 }] } : {}),
  ...(chance(0.2) ? { noteBackups: [{ id: 'b1', at: AT[0], createdAt: AT[0], markdown: 'alt\n<!-- fanotes-famd:v1 chars=2 -->\n{}' }] } : {}),
  ...(chance(0.2) ? { annotations: [{ id: 'a1', kind: 'callout', num: 1, x: 0.5, y: 0.5, text: 'hier' }, { id: 'a2', kind: 'unbekannt' }] } : {}),
  ...(chance(0.1) ? { pdfFrame: pick([1, 2, 3]) } : {}),
  ...(chance(0.2) ? { unbekanntesFeld: { x: 1 } } : {}),
})
/** A note as an app writes it, or as JSON another writer made (other key order, fields this version drops). */
const famdFile = () => {
  const markdown = pick(MARKDOWN)
  const value = payload()
  let text
  if (chance(0.25)) text = markdown
  else if (chance(0.3)) {
    const json = JSON.stringify(Object.fromEntries(Object.entries(value).reverse()))
    text = `${markdown ? `${markdown}\n\n` : ''}<!-- fanotes-famd:v1 chars=${json.length} -->\n${json}\n`
  } else text = famd.serializeFamd(markdown, { ...value, worksheets: value.worksheets }, pick(['v1', 'v2', undefined]))
  if (chance(0.1)) text = text.replace(/\n/gu, '\r\n')
  return encode(text)
}
const damage = (bytes) => {
  if (!bytes.length) return bytes
  const copy = bytes.slice()
  const how = int(0, 3)
  if (how === 0) return copy.slice(0, int(0, copy.length - 1))
  if (how === 1) { copy[int(0, copy.length - 1)] ^= 1 << int(0, 7); return copy }
  if (how === 2) { copy[int(0, copy.length - 1)] = 0xff; return copy }
  return Uint8Array.from([...copy.slice(0, 50), ...copy.slice(int(50, 90))])
}
const PNG = Uint8Array.from({ length: 3000 }, (_, k) => (k * 37) & 255)
const fanoteFile = async () => {
  const kind = pick(['markdown', 'famd', 'famd', 'pdf', 'story'])
  const entries = {}
  if (kind === 'markdown') entries['note.md'] = chance(0.2) ? encode('') : famdFile()
  if (kind === 'famd' || (kind === 'markdown' && chance(0.4))) entries['note.famd'] = chance(0.15) ? damage(famdFile()) : famdFile()
  if (kind === 'pdf') { entries['document.pdf'] = store.placeholderPreviewPdf(); if (chance(0.6)) entries['side-pages.famd'] = famdFile() }
  if (kind === 'story') entries['story.json'] = encode(chance(0.5) ? '{"binder":[]}' : '{"binder":[{"id":"k1"}]}')
  if (chance(0.4)) entries['assets/bild.png'] = PNG
  if (chance(0.5)) entries['preview.pdf'] = store.placeholderPreviewPdf()
  const { bytes } = await core.writeFanote({ kind, title: 'Notiz', created: AT[0], modified: AT[0], generator: { app: 'FaNotes', version: '0.0.0-check', platform: 'linux' }, entries, preview: entries['preview.pdf'] ? { source: store.PLACEHOLDER_PREVIEW_SOURCE } : null })
  return new Uint8Array(bytes)
}

const outcome = (work) => { try { return { value: work() } } catch (error) { return { error: `${error.name}: ${error.message}` } } }
const same = (label, got, want) => {
  assert.equal(got.error, want.error, `${label}: the same error`)
  if (want.error !== undefined) return
  assert.equal(got.value === null, want.value === null, `${label}: null or not`)
  if (want.value) assert.ok(equalBytes(got.value, want.value), `${label}: the same bytes`)
}

const ROUNDS = Number(process.env.JUDGE_ROUNDS) || 1500
const samples = []
const seen = { present: 0, blank: 0, unreadable: 0, threw: 0, rewritten: 0 }
const failures = []
for (let round = 0; round < ROUNDS; round += 1) {
  const kind = int(0, 9)
  let file
  let bytes
  if (kind < 5) { file = pick(['A/Notiz.famd', 'A/Notiz.md', 'b.markdown']); bytes = famdFile() }
  else if (kind < 9) { file = 'A/Notiz.fanote'; bytes = await fanoteFile().catch((error) => { failures.push(error.message); return null }) }
  else { file = pick(['.fanotes/settings.json', '.fanotes/assets/x.json', 'Bild.png', 'Blatt.pdf']); bytes = file.endsWith('.json') ? encode(`${pick(['', ' '])}{"b":1,"a":{"d":[1,2],"c":"ü"}}\n`) : PNG }
  if (!bytes) continue
  if (chance(0.3)) bytes = damage(bytes)
  if (chance(0.02)) bytes = new Uint8Array(0)
  const label = `round ${round} (seed ${process.env.JUDGE_SEED || 20261212}) ${file}`
  const judged = famd.judgeNoteBytes(file, bytes)
  assert.equal(judged.kind, famd.noteSyncKind(file, bytes), `${label}: kind`)
  const identity = outcome(() => famd.identitySyncBytes(file, bytes))
  const canonical = outcome(() => famd.canonicalSyncBytes(file, bytes))
  same(`${label}: identity`, judged.identityError ? outcome(() => { throw judged.identityError }) : { value: judged.identity }, identity)
  same(`${label}: canonical`, judged.canonicalError ? outcome(() => { throw judged.canonicalError }) : { value: judged.canonical }, canonical)
  if (canonical.value) assert.equal(judged.canonical === bytes, canonical.value === bytes, `${label}: untouched files stay the same object`)
  seen[judged.kind] += 1
  if (canonical.error || identity.error) seen.threw += 1
  if (canonical.value && canonical.value !== bytes) seen.rewritten += 1
  samples.push({ file, bytes, identity, canonical })
}
console.log('judged', JSON.stringify(seen), failures.length ? `${failures.length} archives could not be written` : '')
for (const [name, count] of Object.entries(seen)) assert.ok(count > ROUNDS / 100, `the samples cover "${name}" (${count})`)
assert.ok(failures.length < ROUNDS / 20)

// ── Through the worker: the hashes the engine keeps are those of the single functions ──
const step = Math.max(1, Math.floor(samples.length / 400))
for (let index = 0; index < samples.length; index += step) {
  const { file, bytes, identity, canonical } = samples[index]
  const copy = bytes.slice()
  const note = await judgeNote(file, bytes)
  assert.equal(note.rawSha256, await sha256Hex(copy))
  assert.equal(note.identity, identity.value ? await sha256Hex(identity.value) : '', `${file}: identity hash`)
  if (canonical.error) assert.equal(`${note.canonicalError.name}: ${note.canonicalError.message}`, canonical.error)
  else {
    assert.equal(note.sha256, await sha256Hex(canonical.value), `${file}: canonical hash`)
    // Asked again it comes from memory, and the bytes that are uploaded are made again: still the same.
    const again = await judgeNote(file, bytes)
    assert.equal(again.sha256, note.sha256)
    assert.ok(equalBytes((await canonicalNote(file, bytes, again)).bytes, canonical.value), `${file}: canonical bytes`)
  }
  assert.ok(equalBytes(copy, bytes), 'the caller\'s bytes are untouched and still there')
}
assert.ok(noteWorkerStats.results > 100, `the worker did the work (${JSON.stringify(noteWorkerStats)})`)

// ── The other operations, here and there ──
const big = (strokes, extra = []) => encode(famd.serializeFamd('# Heft\n\nZeile eins\n\nZeile zwei', { schema: 'fanotes-famd-v1', updatedAt: AT[0], worksheets: [], pageStats: { createdAt: AT[0], modifiedAt: AT[0] }, ink: { schemaVersion: 1, title: 'Heft', sourceWidth: 900, sourceHeight: 1273, updatedAt: AT[0], strokes: [...strokes, ...extra] } }, 'v2'))
const noteWith = (markdown, strokes, blankFrame) => encode(famd.serializeFamd(markdown, { schema: 'fanotes-famd-v1', updatedAt: AT[0], worksheets: [], ink: { schemaVersion: 1, title: 'Heft', sourceWidth: blankFrame ? 1200 : 900, sourceHeight: 1273, updatedAt: AT[0], strokes } }, 'v2'))
const line = (id, points = 60) => ({ id, color: '#112233', points: Array.from({ length: points }, (_, k) => ({ x: ((id * 7 + k) % 991) / 991, y: ((id * 13 + k) % 997) / 997, t: k * 8.3, pressure: 0.5, pointerType: 'pen' })) })
const strokes = Array.from({ length: 2000 }, (_, id) => line(id))
const canonical = (bytes) => famd.canonicalSyncBytes('a.famd', bytes)
const raw = big(strokes, [line(90001)])
const [base, local, remote] = [canonical(big(strokes)), canonical(raw), canonical(big(strokes, [line(90002)]))]
assert.ok(local.byteLength > 5 * 1024 * 1024, 'the note is sent in more than one part')
const clean = (value) => (value instanceof Uint8Array ? Buffer.from(value).toString('base64') : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clean(item)])) : value)
const both = async (name, input, expect) => {
  const there = await runNoteWork(name, input)
  const here = await noteWork[name](input)
  assert.deepEqual(clean(there), clean(here), `${name}: the worker gives the same`)
  if (expect) assert.ok(expect(there), `${name}: ${JSON.stringify(there).slice(0, 80)}`)
  return there
}
const merged = await both('mergeNote', { base, local, remote, raw }, ({ result }) => result?.kind === 'merged')
assert.deepEqual(famd.parseFamd(new TextDecoder().decode(merged.result.bytes)).payload.ink.strokes.map((item) => item.id).slice(-2), [90001, 90002], 'both strokes are in the merge')
await both('mergeNote', { base, local: base, remote, raw }, ({ result }) => result?.kind === 'remote')
await both('mergeNote', { base: encode('x'), local, remote, raw }, ({ result, reason }) => result === null && reason === 'payload-missing')
// Random edits on both sides: the merge and the reason it gives up with (for the diagnostics) are those of the merge function itself.
const reasons = new Map()
for (let round = 0; round < 300; round += 1) {
  const few = strokes.slice(0, 3)
  const edit = (side) => {
    const kind = int(0, 6)
    const lines = ['eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs']
    if (kind === 1 || kind === 2) lines[Math.floor(random() * lines.length)] += ` ${side}`
    const ink = kind === 3 || kind === 2 ? [...few, line(side === 'l' ? 90001 : 90002)] : kind === 4 ? few.map((item, index) => (index === Math.floor(random() * 2) ? { ...item, color: side === 'l' ? '#111111' : '#222222' } : item)) : kind === 6 ? [...few, few[side === 'l' ? 0 : 1]] : few
    return canonical(noteWith(lines.join('\n'), ink, kind === 5 && random() < 0.5))
  }
  const start = canonical(noteWith(['eins', 'zwei', 'drei', 'vier', 'fünf', 'sechs'].join('\n'), few))
  const [mine, theirs] = [edit('l'), edit('r')]
  const why = {}
  const direct = mergeNoteStrict(start, mine, theirs, why)
  const { result, reason } = await both('mergeNote', { base: start, local: mine, remote: theirs, raw: mine })
  assert.equal(reason, why.reason, 'the same reason')
  assert.equal(result === null, direct === null, 'the same decision')
  if (result) assert.ok(equalBytes(result.kind === 'remote' ? theirs : canonical(result.bytes), direct), 'the same merge')
  reasons.set(result?.kind ?? reason, (reasons.get(result?.kind ?? reason) ?? 0) + 1)
}
assert.ok(['merged', 'remote', 'text-same-place', 'ink-strokes'].every((item) => reasons.has(item)), `every outcome came up: ${JSON.stringify([...reasons])}`)
await both('sameNote', { local, remote }, (result) => result === false)
await both('sameNote', { local: encode('a\r\nb'), remote: encode('a\nb') }, (result) => result === true)
await both('keepStats', { downloaded: remote, local: raw }, (result) => result instanceof Uint8Array)
await both('keepStats', { downloaded: remote, local }, (result) => result === null)
await both('keepStats', { downloaded: encode('﻿text'), local: encode('x') }, (result) => result?.byteLength === 4)
const archive = async (note) => new Uint8Array((await core.writeFanote({ kind: 'famd', title: 'Heft', created: AT[0], modified: AT[0], generator: { app: 'FaNotes', version: '1', platform: 'linux' }, entries: { 'note.famd': note, 'assets/b.png': PNG }, preview: null })).bytes)
const small = strokes.slice(0, 40)
const [fa, fb, fc] = [await archive(big(small)), await archive(big(small, [line(90001)])), await archive(big(small, [line(90002)]))]
const parts = fanoteBaseParts(fa, 'a'.repeat(64))
const packed = await both('fanoteBase', { parts }, (result) => result instanceof Uint8Array)
assert.ok(equalBytes(packed, buildFanoteBase(fa, 'a'.repeat(64))))
assert.ok(Math.abs(packed.byteLength - parts.size) < 1000, `the size of a base is known before it is packed (${parts.size}, ${packed.byteLength})`)
const fanoteMerge = { base: packed, baseSha256: 'a'.repeat(64), local: fb, remote: fc, generator: { app: 'FaNotes', version: '1', platform: 'linux' }, now: NOW }
await both('mergeFanote', fanoteMerge, ({ result }) => result?.kind === 'merged')
await both('mergeFanote', { ...fanoteMerge, baseSha256: 'b'.repeat(64) }, ({ result, reason }) => result === null && reason === 'base-unusable')
await both('sameFanote', { local: fb, remote: fc }, (result) => result === false)
await both('mergeMeta', { base: encode('{"a":1,"b":1}'), local: encode('{"a":2,"b":1}'), remote: encode('{"a":1,"b":2}'), tie: { localMtimeMs: 2, remoteMtimeMs: 1, localDevice: 'a', remoteDevice: 'b' }, path: '.fanotes/settings.json' }, (result) => result?.asRemote === false)
const record = { id: 'id1', revision: 4, sha256: 'c'.repeat(64) }
const stored = await both('packBase', { ...record, blob: local })
assert.equal(stored, JSON.stringify({ v: 1, kind: 'merge-base', ...record, blob: Buffer.from(local).toString('base64') }), 'the stored base looks as it always did')
assert.ok(equalBytes(await both('openBase', { ...record, raw: stored }), local))
await both('openBase', { ...record, revision: 5, raw: stored }, (result) => result === null)
await both('preview', { files: [{ path: 'a.md', bytes: encode('# Heft') }, { path: 'a.famd', bytes: raw }] }, (result) => result.kind === 'note' && result.strokes === 2001)
await both('preview', { files: [{ path: 'a.md', bytes: null }] }, (result) => result.kind === 'missing')
await assert.rejects(runNoteWork('openBase', { ...record, raw: 'kein JSON' }), { name: 'SyntaxError' }, 'an error of the work comes back as that error')

// ── The worker dies in the middle: the caller does the work, with the same result ──
const beforeCrash = { ...noteWorkerStats }
const quiet = console.warn
console.warn = () => undefined
noteWorkerOptions.crash = 2
const expected = clean(noteWork.mergeNote({ base, local, remote, raw }))
const { runNoteWork: crashing } = await (async () => { vite.moduleGraph.invalidateAll(); return vite.ssrLoadModule('/src/lib/sync/noteWorkClient.ts') })()
for (let index = 0; index < 5; index += 1) assert.deepEqual(clean(await crashing('mergeNote', { base, local, remote, raw })), expected, 'after a crash')
assert.deepEqual(await Promise.all([1, 2, 3, 4].map(() => crashing('sameNote', { local, remote }))), [false, false, false, false])
assert.equal(noteWorkerStats.crashed - beforeCrash.crashed, 3, 'after three crashes no further worker is started')
noteWorkerOptions.crash = 0
console.warn = quiet
await vite.close()
console.log(`sync note judge: ok (${samples.length} files, worker ${JSON.stringify(noteWorkerStats)})`)
process.exit(0)
