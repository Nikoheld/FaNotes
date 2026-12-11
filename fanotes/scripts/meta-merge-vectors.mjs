// Shared vectors of the `.fanotes/` metadata merge (src/lib/sync/metaMerge.ts and its Kotlin twin
// android/core/.../sync/MetaMerge.kt, tested by MetaMergeTest). The expected bytes come from the TypeScript code.
//   node scripts/meta-merge-vectors.mjs           regenerate fixtures/meta-merge-vectors.json
//   node scripts/meta-merge-vectors.mjs --check   fail when the file is out of date
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const here = dirname(fileURLToPath(import.meta.url))
const target = join(here, 'fixtures', 'meta-merge-vectors.json')
const vite = await createServer({ root: join(here, '..'), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const { mergeMetaJson, canonicalMetaBytes, metaSyncPolicy } = await vite.ssrLoadModule('/src/lib/sync/metaMerge.ts')
await vite.close()

const pretty = (value) => `${JSON.stringify(value, null, 2)}\n`
const compact = (value) => JSON.stringify(value)
const LATER = { localMtimeMs: 2000, remoteMtimeMs: 1000, localDevice: 'a', remoteDevice: 'b' }
const EARLIER = { localMtimeMs: 1000, remoteMtimeMs: 2000, localDevice: 'a', remoteDevice: 'b' }
const SUBJECTS = '.fanotes/schulnetz/subjects.json'
const SAME_TIME_LOCAL_DEVICE_BIGGER = { localMtimeMs: 1000, remoteMtimeMs: 1000, localDevice: 'z', remoteDevice: 'b' }
const SAME_TIME_REMOTE_DEVICE_BIGGER = { localMtimeMs: 1000, remoteMtimeMs: 1000, localDevice: 'a', remoteDevice: 'b' }

const T1 = '2026-12-01T10:00:00.000Z'
const T2 = '2026-12-02T10:00:00.000Z'
const T3 = '2026-12-03T10:00:00.000Z'
const cases = [
  ['folder colours: each side recolours another folder', pretty({ Bio: '#f00', Chemie: '#0f0' }), pretty({ Bio: '#00f', Chemie: '#0f0' }), pretty({ Bio: '#f00', Chemie: '#ff0' }), LATER],
  ['folder colours: one side adds, the other deletes', pretty({ Bio: '#f00', Chemie: '#0f0' }), pretty({ Bio: '#f00', Chemie: '#0f0', Physik: '#123' }), pretty({ Bio: '#f00' }), LATER],
  ['delete stays deleted when the other side did not touch the key', compact({ a: 1, b: 2 }), compact({ a: 1 }), compact({ a: 1, b: 2, c: 3 }), EARLIER],
  ['same key, both changed: the newer file wins', pretty({ Bio: '#f00' }), pretty({ Bio: '#111' }), pretty({ Bio: '#222' }), LATER],
  ['same key, both changed: older local loses', pretty({ Bio: '#f00' }), pretty({ Bio: '#111' }), pretty({ Bio: '#222' }), EARLIER],
  ['same key, same time: larger device id wins (local)', pretty({ Bio: '#f00' }), pretty({ Bio: '#111' }), pretty({ Bio: '#222' }), SAME_TIME_LOCAL_DEVICE_BIGGER],
  ['same key, same time: larger device id wins (remote)', pretty({ Bio: '#f00' }), pretty({ Bio: '#111' }), pretty({ Bio: '#222' }), SAME_TIME_REMOTE_DEVICE_BIGGER],
  ['delete against edit: newer edit wins', pretty({ a: 1, b: 2 }), pretty({ a: 1 }), pretty({ a: 1, b: 5 }), EARLIER],
  ['delete against edit: newer delete wins', pretty({ a: 1, b: 2 }), pretty({ a: 1 }), pretty({ a: 1, b: 5 }), LATER],
  ['no base: union of keys, conflicting key by time', null, pretty({ a: 1, b: 2 }), pretty({ a: 9, c: 3 }), EARLIER],
  ['no base: deleted keys come back (union)', null, pretty({ a: 1 }), pretty({ a: 1, b: 2 }), LATER],
  ['entry time decides inside an entry', pretty({ books: { Bio: { title: 'A', updatedAt: '2026-01-01T00:00:00.000Z' } } }), pretty({ books: { Bio: { title: 'L', updatedAt: '2026-03-01T00:00:00.000Z' } } }), pretty({ books: { Bio: { title: 'R', updatedAt: '2026-02-01T00:00:00.000Z' } } }), EARLIER],
  ['entry time as number', pretty({ x: { v: 1, mtimeMs: 5 } }), pretty({ x: { v: 2, mtimeMs: 7 } }), pretty({ x: { v: 3, mtimeMs: 6 } }), EARLIER],
  ['nested: different fields of one entry merge', pretty({ s: { name: 'Bio', color: '#f00', order: 1 } }), pretty({ s: { name: 'Biologie', color: '#f00', order: 1 } }), pretty({ s: { name: 'Bio', color: '#0f0', order: 1 } }), LATER],
  ['id list: edits, additions and a delete', pretty({ items: [{ id: 'a', t: 1 }, { id: 'b', t: 1 }, { id: 'c', t: 1 }] }), pretty({ items: [{ id: 'a', t: 2 }, { id: 'b', t: 1 }, { id: 'c', t: 1 }, { id: 'l', t: 1 }] }), pretty({ items: [{ id: 'a', t: 1 }, { id: 'c', t: 3 }, { id: 'r', t: 1 }] }), LATER],
  ['string set: both add, one removes', pretty({ hidden: ['x', 'y'] }), pretty({ hidden: ['x', 'y', 'l'] }), pretty({ hidden: ['y', 'r'] }), LATER],
  ['stroke set (objects without id): union minus erased', compact({ strokes: [{ p: [1, 2] }, { p: [3, 4] }], updatedAt: '2026-01-01T00:00:00.000Z' }), compact({ strokes: [{ p: [1, 2] }, { p: [3, 4] }, { p: [5, 6] }], updatedAt: '2026-01-02T00:00:00.000Z' }), compact({ strokes: [{ p: [3, 4] }, { p: [7, 8] }], updatedAt: '2026-01-03T00:00:00.000Z' }), LATER],
  ['number tuple changed on both sides: one side wins whole', pretty({ pos: [1, 2] }), pretty({ pos: [3, 2] }), pretty({ pos: [1, 4] }), LATER],
  ['top-level array of ids', pretty([{ id: '1', v: 'a' }]), pretty([{ id: '1', v: 'a' }, { id: '2', v: 'b' }]), pretty([{ id: '1', v: 'c' }]), LATER],
  ['key order: index-like keys first (JavaScript order)', compact({ b: 1 }), compact({ b: 1, 10: 'x', z: 2 }), compact({ b: 1, 2: 'y', a: 3 }), LATER],
  ['layout of the local file is kept (tabs, no final newline)', null, '{\n\t"a": 1\n}', '{"b":2}', LATER],
  ['unicode, escapes and lone surrogates survive', null, pretty({ 'Ärger/Übung 😀': 'line\nbreak\t"q"\\', ctl: '\u0001' }), pretty({ sep: '  ', lone: '\ud800x' }), LATER],
  ['numbers print the JavaScript way', null, compact({ a: 1e21, b: 1e-7, c: 0.1, d: -0, e: 123456789012, f: 1.5e-6 }), compact({ g: 2.5, h: 100, i: 1e300 }), LATER],
  ['__proto__ is an ordinary key', null, '{"__proto__":{"x":1}}', '{"y":2}', LATER],
  ['byte-order mark on the local file', null, '﻿{"a":1}\n', '{"b":2}\n', LATER],
  ['not JSON: no merge', null, '{"a":1', '{"a":2}', LATER],
  ['object against array: no merge', null, '{"a":1}', '[1]', LATER],
  ['scalar documents: no merge', null, '1', '2', LATER],
  ['base of another type is ignored (no base)', '[1]', pretty({ a: 1 }), pretty({ b: 2 }), LATER],
  ['deep merge three levels', pretty({ a: { b: { c: 1, d: 1 } } }), pretty({ a: { b: { c: 2, d: 1 } } }), pretty({ a: { b: { c: 1, d: 3 }, e: 1 } }), EARLIER],
  ['flat records without id: keyed by their text fields, the newer page wins', pretty({ version: 1, books: [{ subjectPath: 'Bio', bookPath: 'Bio/B.pdf', lastPage: 1 }, { subjectPath: 'Mathe', bookPath: 'Mathe/M.pdf', lastPage: 1 }] }), pretty({ version: 1, books: [{ subjectPath: 'Bio', bookPath: 'Bio/B.pdf', lastPage: 12 }, { subjectPath: 'Mathe', bookPath: 'Mathe/M.pdf', lastPage: 1 }] }), compact({ version: 1, books: [{ subjectPath: 'Bio', bookPath: 'Bio/B.pdf', lastPage: 30 }, { subjectPath: 'Mathe', bookPath: 'Mathe/M.pdf', lastPage: 5 }, { subjectPath: 'Geo', bookPath: 'Geo/G.pdf', lastPage: 2 }] }), EARLIER],
  ['flat records: another book picked on one side replaces the old entry', pretty({ books: [{ subjectPath: 'Bio', bookPath: 'Bio/A.pdf', lastPage: 1 }] }), pretty({ books: [{ subjectPath: 'Bio', bookPath: 'Bio/B.pdf', lastPage: 1 }] }), pretty({ books: [{ subjectPath: 'Bio', bookPath: 'Bio/A.pdf', lastPage: 1 }] }), LATER],
  ['flat records with nested values stay a set', pretty({ l: [{ a: 'x', n: [1] }] }), pretty({ l: [{ a: 'x', n: [1] }, { a: 'y', n: [2] }] }), pretty({ l: [] }), LATER],
  ['duplicate strings are not a set: one side wins', pretty({ list: ['a', 'a'] }), pretty({ list: ['a', 'a', 'b'] }), pretty({ list: ['c'] }), EARLIER],
  // Toolbar profiles (src/lib/toolbar/profiles.ts): `.fanotes/toolbar.json` is a plain `merge` file; the layout is built so the generic rules keep both devices' edits.
  ['toolbar: each device hides another item, one shows an item again', pretty({ version: 1, default: { updatedAt: T1, surfaces: { format: { hidden: ['strike', 'quote'], order: ['heading', 'bold'] } } } }), pretty({ version: 1, default: { updatedAt: T2, surfaces: { format: { hidden: ['strike', 'underline'], order: ['heading', 'bold'] } } } }), pretty({ version: 1, default: { updatedAt: T3, surfaces: { format: { hidden: ['quote', 'link'], order: ['heading', 'bold'] } } } }), LATER],
  ['toolbar: folders assigned on both devices, one folder renamed, one assignment removed', pretty({ version: 1, folders: { Mathe: { profile: 'p1', updatedAt: T1 }, Alt: { profile: 'p1', updatedAt: T1 } } }), pretty({ version: 1, folders: { Mathe: { profile: 'p1', updatedAt: T1 }, Sprachen: { profile: 'p2', updatedAt: T2 } } }), pretty({ version: 1, folders: { Algebra: { profile: 'p1', updatedAt: T1 }, Alt: { profile: 'p1', updatedAt: T1 } } }), EARLIER],
  ['toolbar: a profile renamed on one device, its layout edited on the other', pretty({ version: 1, profiles: { p1: { name: 'Mathe', updatedAt: T1, surfaces: { ink: { more: ['write'] } } } } }), pretty({ version: 1, profiles: { p1: { name: 'Mathematik', updatedAt: T2, surfaces: { ink: { more: ['write'] } } } } }), pretty({ version: 1, profiles: { p1: { name: 'Mathe', updatedAt: T3, surfaces: { ink: { more: ['write', 'ruler'] } } } } }), EARLIER],
  ['toolbar: two new profiles, ids and surfaces of a newer version are kept', pretty({ version: 1, profiles: { p1: { name: 'A', surfaces: { format: { hidden: ['future-item'] } } } } }), pretty({ version: 1, profiles: { p1: { name: 'A', surfaces: { format: { hidden: ['future-item', 'bold'] } } }, pa: { name: 'Mathe' } } }), pretty({ version: 1, profiles: { p1: { name: 'A', surfaces: { format: { hidden: ['future-item'] }, future: { order: ['x', 'y'] } } }, pb: { name: 'Sprachen' } } }), LATER],
  ['toolbar: one device turns the automatic subject profiles off, the other edits a built-in subject profile (override) and keeps a future field', pretty({ version: 1 }), pretty({ version: 1, autoSubjects: false }), pretty({ version: 1, futureFlag: { a: 1 }, profiles: { 'builtin:math': { name: 'Mathematik', updatedAt: T3, surfaces: { ink: { more: ['ruler'] } } } }, folders: { Mathe: { profile: 'builtin:math', updatedAt: T3 } } }), LATER],
  ['toolbar: no base (first sync of the second desktop): union of profiles and folders', null, pretty({ version: 1, default: { surfaces: { pdf: { hidden: ['rotate'] } } }, folders: { Mathe: { profile: 'p1' } } }), pretty({ version: 1, profiles: { p1: { name: 'Mathe' } }, folders: { Physik: { profile: 'p1' } } }), LATER],
  // `.fanotes/schulnetz/subjects.json` (shared with Kanti+): per subject key, the newer updatedAt wins; never a conflict copy.
  ['subjects: two devices map different subjects', pretty({ version: 1, subjects: { mathematik: { name: 'Mathematik', codes: ['M4a'], folder: null, source: 'auto', updatedAt: T1 } } }), pretty({ version: 1, subjects: { mathematik: { name: 'Mathematik', codes: ['M4a'], folder: 'Mathe', source: 'user', updatedAt: T2 } } }), pretty({ version: 1, subjects: { mathematik: { name: 'Mathematik', codes: ['M4a'], folder: null, source: 'auto', updatedAt: T1 }, deutsch: { name: 'Deutsch', codes: [], folder: 'Deutsch', source: 'user', updatedAt: T3 } } }), LATER, SUBJECTS],
  ['subjects: both map the same subject, the newer updatedAt wins over the newer file; unknown fields of both stay', pretty({ version: 1, subjects: { physik: { name: 'Physik', codes: [], folder: null, source: 'auto', updatedAt: T1 } } }), pretty({ version: 1, localOnly: true, subjects: { physik: { name: 'Physik', codes: ['PH'], folder: 'Physik', source: 'user', updatedAt: T2, color: '#123456' } } }), pretty({ version: 1, kantiFuture: { a: 1 }, subjects: { physik: { name: 'Physik', codes: [], folder: 'Naturwissenschaften/Physik', source: 'user', updatedAt: T3, kantiIcon: 'atom' } } }), LATER, SUBJECTS],
  ['subjects: same updatedAt, the usual device rule decides', null, compact({ version: 1, subjects: { bio: { name: 'Bio', folder: 'Bio', source: 'user', updatedAt: T2 } } }), compact({ version: 1, subjects: { bio: { name: 'Bio', folder: 'Biologie', source: 'user', updatedAt: T2 } } }), SAME_TIME_LOCAL_DEVICE_BIGGER, SUBJECTS],
  ['subjects: a broken local file never becomes a conflict copy', null, '{"version":1,"subjects":', pretty({ version: 1, subjects: { bio: { name: 'Bio', folder: 'Bio', source: 'user', updatedAt: T2 } } }), LATER, SUBJECTS],
]

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const vectors = cases.map(([name, base, local, remote, tie, path]) => {
  const out = mergeMetaJson(base === null ? null : encoder.encode(base), encoder.encode(local), encoder.encode(remote), tie, path)
  const canonical = canonicalMetaBytes(encoder.encode(local))
  return { name, ...(path ? { path } : {}), base, local, remote, tie, expected: out ? decoder.decode(out) : null, canonicalLocal: canonical ? decoder.decode(canonical) : null }
})
const policyPaths = [
  '.fanotes/folder-colors.json', '.fanotes/file-colors.json', '.fanotes/subject-books.json', '.fanotes/toolbar.json', '.fanotes/recognition-model.json',
  '.fanotes/onenote/imports.json', '.fanotes/stats/device-1.json', '.fanotes/schulnetz/desk.json', '.fanotes/schulnetz/grade-book.json',
  '.fanotes/schulnetz/hidden-lessons.json', '.fanotes/schulnetz/subjects.json', '.fanotes/schulnetz/connections/slot-2/colors.json',
  '.fanotes/schulnetz/snapshot.json', '.fanotes/schulnetz/lease.json', '.fanotes/schulnetz/link.json', '.fanotes/schulnetz/connections/slot-2/snapshot.json',
  '.fanotes/page-text/0123456789abcdef0123456789abcdef.json', '.fanotes/pdf-ocr/0123456789abcdef0123456789abcdef.json',
  '.fanotes/assets/ink-1.png', '.fanotes/assets/ink-1.PNG', '.fanotes/assets/ink-1.json', '.fanotes/assets/onenote/bild.png',
  '.fanotes/worksheets/ws-1.json', '.fanotes/worksheets/ws-1.png', '.fanotes/pdf-side/Bio/Zelle.pdf.famd',
  '.fanotes/history/abc/index.json', '.fanotes/trash/index.json', '.fanotes/tree-cache/x.json', '.fanotes/onboarding.json',
  '.fanotes/folder-colors (Konflikt Tablet 2026-11-30 10-00).json', '.fanotes/folder-colors (Konflikt Tablet 2026-11-30 10-00 2).json',
  '.fanotes/assets/ink-1 (Konflikt Mein Laptop 2026-11-30 10-00).json', 'Bio/daten.json', 'Notiz.md', '.fanotes', '.fanotesx/a.json',
]
const policies = policyPaths.map((path) => ({ path, policy: metaSyncPolicy(path) }))
const text = `${JSON.stringify({ about: 'Generated by scripts/meta-merge-vectors.mjs from src/lib/sync/metaMerge.ts. Checked by check-sync-meta.mjs and android/core MetaMergeTest.', vectors, policies }, null, 2)}\n`
if (process.argv.includes('--check')) {
  if (readFileSync(target, 'utf8') !== text) {
    console.error('fixtures/meta-merge-vectors.json is out of date: run node scripts/meta-merge-vectors.mjs')
    process.exit(1)
  }
  console.log(`meta merge vectors up to date (${vectors.length})`)
} else {
  writeFileSync(target, text)
  console.log(`wrote ${vectors.length} vectors`)
}
