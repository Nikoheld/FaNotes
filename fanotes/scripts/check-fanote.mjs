// The .fanote format core (src/lib/fanote): deterministic deflate, the ZIP container, the manifest, the
// hardened reader and the shared golden vectors in scripts/fixtures/fanote/ that the Kotlin twin
// (android/core/.../fanote, FanoteVectorsTest) must read and write byte-identically.
// Run: node scripts/check-fanote.mjs            (check)
//      node scripts/check-fanote.mjs --write    (regenerate the fixtures after an intended format change)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const fixtureDir = path.join(appRoot, 'scripts', 'fixtures', 'fanote')
const writeMode = process.argv.includes('--write')
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const utf8 = (text) => new TextEncoder().encode(text)

// ---------------------------------------------------------------------------------------------------------------
// Vector inputs. Kotlin (FanoteVectorsTest) implements the same three shapes.
const xorshiftBytes = ({ seed, length, alphabet }) => {
  const out = new Uint8Array(length)
  const chars = alphabet === undefined ? null : utf8(alphabet)
  let x = seed >>> 0 || 1
  for (let i = 0; i < length; i += 1) {
    x ^= x << 13; x >>>= 0
    x ^= x >>> 17
    x ^= x << 5; x >>>= 0
    out[i] = chars ? chars[x % chars.length] : x & 0xff
  }
  return out
}
const materialize = (spec) => {
  if (typeof spec.text === 'string') return utf8(spec.text)
  if (typeof spec.base64 === 'string') return new Uint8Array(Buffer.from(spec.base64, 'base64'))
  if (spec.prng) return xorshiftBytes(spec.prng)
  if (spec.repeat) {
    const unit = utf8(spec.repeat.text)
    const out = new Uint8Array(unit.length * spec.repeat.count)
    for (let i = 0; i < spec.repeat.count; i += 1) out.set(unit, i * unit.length)
    return out
  }
  throw new Error(`Unknown input ${JSON.stringify(spec)}`)
}

const TINY_PDF = [
  '%PDF-1.4', '1 0 obj <</Type/Catalog/Pages 2 0 R>> endobj', '2 0 obj <</Type/Pages/Kids[3 0 R]/Count 1>> endobj',
  '3 0 obj <</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>> endobj', 'trailer <</Root 1 0 R>>', '%%EOF', '',
].join('\n')
const TINY_PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAADCAYAAAC56t6BAAAAEklEQVR4nGP8z8Dwn4GBgYEBAA0DAgEDvFpCAAAAAElFTkSuQmCC'
const GENERATOR = { app: 'FaNotes', version: '2026.12.0', platform: 'test' }
const INK_ALPHABET = '0123456789012345678901234567890123456789,,,,..[]{}"xyptw:-'
const famdText = (body, payload) => `${body}\n\n<!-- fanotes-famd:v1 chars=${payload.length} -->\n${payload}\n`

const ARCHIVE_VECTORS = [
  {
    name: 'markdown-basic',
    write: {
      kind: 'markdown', title: 'Zellbiologie – Überblick 🧬', created: '2026-11-30T08:15:00.000Z', modified: '2026-12-01T17:42:10.500Z', generator: GENERATOR,
      entries: {
        'note.md': { text: '# Zellbiologie\n\nDie Zelle ist die kleinste Einheit des Lebens. Ähnlich: [[Mitose]], ![Bild](pictures/a1.png)\n\n- Kern\n- Mitochondrien\n' },
        'note.famd': { text: famdText('# Zellbiologie', '{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T17:42:10.500Z","ink":null,"worksheets":[]}') },
        'preview.pdf': { text: TINY_PDF },
      },
      preview: 'current',
    },
  },
  {
    name: 'famd-sheet',
    write: {
      kind: 'famd', title: 'Skizze', created: '2026-10-01T00:00:00.000Z', modified: '2026-10-02T00:00:00.000Z', generator: { app: 'FaNotes', version: '2026.12.0', platform: 'android' },
      entries: {
        'note.famd': { prng: { seed: 7, length: 60000, alphabet: INK_ALPHABET } },
        'pictures/0f3c9a.png': { base64: TINY_PNG },
        'pictures/0f3c9a.json': { text: '{"id":"0f3c9a","x":0.1,"y":0.2,"width":0.5}' },
        'future/unknown.bin': { prng: { seed: 99, length: 300 } },
        'preview.pdf': { text: TINY_PDF },
      },
      preview: { source: '0000000000000000000000000000000000000000000000000000000000000000' },
      unknownKeys: { futureField: { list: [1, 'zwei', true, null], nested: {} } },
    },
  },
  {
    name: 'pdf-note',
    write: {
      kind: 'pdf', title: 'Arbeitsblatt (Word)', created: '2026-09-01T12:00:00.000Z', modified: '2026-09-01T12:30:00.000Z', generator: { app: 'FaNotes', version: '2026.12.0', platform: 'win32' },
      entries: {
        'document.pdf': { text: TINY_PDF },
        'note.famd': { text: famdText('', '{"schema":"fanotes-famd-v1","updatedAt":"2026-09-01T12:30:00.000Z","ink":{"strokes":[]},"worksheets":[]}') },
        'side-pages.famd': { repeat: { text: '{"page":1,"strokes":[[0.25,0.5,1],[0.26,0.52,1]]},', count: 400 } },
        'preview.pdf': { text: `${TINY_PDF}% marks drawn in\n` },
      },
      preview: 'current',
    },
  },
  {
    name: 'markdown-legacy-no-preview',
    write: {
      kind: 'markdown', title: 'Alt', created: '2020-01-01T00:00:00.000Z', modified: '2020-01-01T00:00:00.000Z', generator: GENERATOR,
      entries: { 'note.md': { text: '' }, 'files/Leer.txt': { text: '' } },
      preview: null,
      legacyExtension: '.markdown',
    },
  },
]

const DEFLATE_VECTORS = [
  { name: 'empty', input: { text: '' } },
  { name: 'one-byte', input: { text: 'a' } },
  { name: 'text', input: { text: 'Die Zelle ist die kleinste Einheit des Lebens. Die Zelle teilt sich. Die Zelle wächst. 🧬🧬🧬' } },
  { name: 'zeros', input: { repeat: { text: '\u0000', count: 100000 } } },
  { name: 'random', input: { prng: { seed: 1, length: 70000 } } },
  { name: 'ink-like', input: { prng: { seed: 42, length: 250000, alphabet: INK_ALPHABET } } },
  { name: 'repeat-long', input: { repeat: { text: 'abcabcabcX', count: 9000 } } },
]

// ---------------------------------------------------------------------------------------------------------------
// A raw ZIP builder for hostile archives the real writer refuses to produce.
const rawZip = (entries, { extraCentral = [], comment = '' } = {}) => {
  const parts = []
  const central = []
  let offset = 0
  const crcOf = (data) => zlib.crc32(data)
  const add = (bytes) => { parts.push(bytes); offset += bytes.length }
  const header = (fields) => {
    const buffer = Buffer.alloc(fields.reduce((sum, [size]) => sum + size, 0))
    let at = 0
    for (const [size, value] of fields) {
      if (size === 2) buffer.writeUInt16LE(value, at)
      else buffer.writeUInt32LE(value >>> 0, at)
      at += size
    }
    return buffer
  }
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const data = Buffer.from(entry.data ?? '')
    const payload = entry.payload ?? (entry.method === 8 ? zlib.deflateRawSync(data) : data)
    const crc = entry.crc ?? crcOf(data)
    const extend = entry.extendBy ?? 0
    const size = (entry.size ?? data.length) + extend
    const flags = entry.flags ?? 0x0800
    const method = entry.method ?? 0
    const localOffset = entry.reuseOffsetOf !== undefined ? central[entry.reuseOffsetOf].offset : offset
    if (entry.reuseOffsetOf === undefined) {
      const descriptor = flags & 0x0008
      add(header([[4, 0x04034b50], [2, 20], [2, flags], [2, method], [2, 0], [2, 0x0021], [4, descriptor ? 0 : crc], [4, descriptor ? 0 : payload.length + extend], [4, descriptor ? 0 : size], [2, name.length], [2, 0]]))
      add(name)
      add(payload)
      if (descriptor) add(header([[4, 0x08074b50], [4, crc], [4, payload.length], [4, size]]))
    }
    central.push({ name, crc, size, compressed: payload.length + extend, flags, method, offset: localOffset, madeBy: entry.madeBy ?? 20, external: entry.external ?? 0 })
  }
  const centralStart = offset
  for (const entry of [...central, ...extraCentral.map((index) => central[index])]) {
    add(header([[4, 0x02014b50], [2, entry.madeBy], [2, 20], [2, entry.flags], [2, entry.method], [2, 0], [2, 0x0021], [4, entry.crc], [4, entry.compressed], [4, entry.size], [2, entry.name.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, entry.external], [4, entry.offset]]))
    add(entry.name)
  }
  const count = central.length + extraCentral.length
  const commentBytes = Buffer.from(comment)
  add(header([[4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, offset - centralStart], [4, centralStart], [2, commentBytes.length]]))
  add(commentBytes)
  return new Uint8Array(Buffer.concat(parts))
}

const MIME = 'application/vnd.fasrv.fanote+zip'
const manifestFor = (entries, overrides = {}) => {
  const records = Object.fromEntries(entries.map(([name, data]) => [name, { sha256: sha256(Buffer.from(data)), size: Buffer.byteLength(data) }]))
  const names = Object.keys(records).filter((name) => name !== 'preview.pdf').sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
  const contentHash = sha256(names.map((name) => `${name}\u0000${records[name].sha256}\n`).join(''))
  return JSON.stringify({
    format: 'fanote', formatVersion: 1, minReaderVersion: 1, kind: 'markdown', title: 't', created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T00:00:00.000Z', generator: GENERATOR, main: 'note.md', entries: records, contentHash, preview: null, ...overrides,
  }, null, 2)
}
const simple = (extra = [], manifestOverrides = {}, files = [['note.md', '# Hallo\n']]) => [
  { name: 'mimetype', data: MIME },
  { name: 'manifest.json', data: manifestFor(files, manifestOverrides), method: 8 },
  ...files.map(([name, data]) => ({ name, data, method: 8 })),
  ...extra,
]

const INVALID_VECTORS = [
  { name: 'bad-zip-slip', error: 'bad-entry-name', build: () => rawZip(simple([{ name: '../evil.txt', data: 'x' }])) },
  { name: 'bad-absolute', error: 'bad-entry-name', build: () => rawZip(simple([{ name: '/etc/evil', data: 'x' }])) },
  { name: 'bad-backslash', error: 'bad-entry-name', build: () => rawZip(simple([{ name: 'pictures\\..\\..\\evil', data: 'x' }])) },
  { name: 'bad-windows-device', error: 'bad-entry-name', build: () => rawZip(simple([{ name: 'files/aux.txt', data: 'x' }])) },
  { name: 'bad-duplicate', error: 'duplicate-entry', build: () => rawZip(simple([{ name: 'note.md', data: 'zwei' }])) },
  { name: 'bad-case-duplicate', error: 'duplicate-entry', build: () => rawZip(simple([{ name: 'Note.MD', data: 'zwei' }])) },
  { name: 'bad-symlink', error: 'symlink', build: () => rawZip(simple([{ name: 'pictures/link.png', data: '/etc/passwd', madeBy: 0x0314, external: (0o120777 << 16) >>> 0 }])) },
  { name: 'bad-overlap', error: 'overlap', build: () => rawZip(simple([{ name: 'files/a.txt', data: 'hallo', extendBy: 20 }, { name: 'files/b.txt', data: 'welt' }])) },
  { name: 'bad-shared-header', error: 'duplicate-entry', build: () => rawZip(simple(), { extraCentral: [2] }) },
  { name: 'bad-bomb', error: 'size-mismatch', build: () => rawZip(simple([{ name: 'files/bomb.txt', payload: zlib.deflateRawSync(Buffer.alloc(200000)), crc: zlib.crc32(Buffer.alloc(200000)), size: 1000, method: 8 }])) },
  { name: 'bad-crc', error: 'crc-mismatch', build: () => rawZip(simple([{ name: 'files/x.txt', data: 'hallo', crc: 12345 }])) },
  { name: 'bad-encrypted', error: 'encrypted', build: () => rawZip(simple([{ name: 'files/x.txt', data: 'hallo', flags: 0x0801 }])) },
  { name: 'bad-method', error: 'unsupported-method', build: () => rawZip(simple([{ name: 'files/x.txt', data: 'hallo', method: 12 }])) },
  { name: 'bad-huge-declared', error: 'too-large', build: () => rawZip(simple([{ name: 'files/x.txt', data: 'hallo', size: 0x7fffffff, method: 8 }])) },
  { name: 'bad-no-manifest', error: 'manifest-missing', build: () => rawZip([{ name: 'mimetype', data: MIME }, { name: 'note.md', data: 'x' }]) },
  { name: 'bad-mimetype', error: 'bad-mimetype', build: () => rawZip([{ name: 'mimetype', data: 'application/zip' }, ...simple().slice(1)]) },
  { name: 'bad-manifest-float', error: 'manifest-invalid', build: () => rawZip(simple([], { formatVersion: 1.5 })) },
  { name: 'bad-manifest-json', error: 'manifest-invalid', build: () => rawZip([{ name: 'mimetype', data: MIME }, { name: 'manifest.json', data: '{"format":"fanote",' }, { name: 'note.md', data: 'x' }]) },
  { name: 'bad-missing-main', error: 'missing-entry', build: () => rawZip(simple([], {}, [['note.famd', 'x']])) },
  { name: 'bad-not-zip', error: 'not-zip', build: () => utf8('# Nur Markdown, kein ZIP\n'.repeat(4)) },
  { name: 'bad-trailing-garbage', error: 'not-zip', build: () => { const zip = rawZip(simple()); const out = new Uint8Array(zip.length + 3); out.set(zip); return out } },
]

// Archives from other tools that must open (with warnings): data descriptors, directory entries, zlib deflate,
// no mimetype, a comment, Unix attributes; and a note edited by hand inside an archive tool.
const FOREIGN_VECTORS = [
  {
    name: 'foreign-tool', warnings: ['mimetype-missing'],
    build: () => rawZip([
      { name: 'pictures/', data: '', madeBy: 0x0314, external: (0o40755 << 16) >>> 0 },
      { name: 'manifest.json', data: manifestFor([['note.md', '# Von Hand gezippt\n'], ['pictures/x.png', Buffer.from(TINY_PNG, 'base64')]]), method: 8, flags: 0x0808, madeBy: 0x0314, external: (0o100644 << 16) >>> 0 },
      { name: 'note.md', data: '# Von Hand gezippt\n', method: 8, flags: 0x0008 },
      { name: 'pictures/x.png', data: Buffer.from(TINY_PNG, 'base64') },
    ], { comment: 'made elsewhere' }),
  },
  {
    name: 'hand-edited', warnings: ['hash-mismatch', 'content-hash-mismatch'],
    build: () => rawZip([
      { name: 'mimetype', data: MIME },
      { name: 'manifest.json', data: manifestFor([['note.md', '# Vorher\n']]), method: 8 },
      { name: 'note.md', data: '# Nachher, im Archivprogramm geändert\n', method: 8 },
    ]),
  },
]

try {
  const f = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
  const codeOf = async (fn) => {
    try { await fn(); return null } catch (error) { return error?.code ?? String(error) }
  }

  await test('crc32 matches the standard check value and zlib', () => {
    assert.equal(f.crc32(utf8('123456789')), 0xcbf43926)
    const data = xorshiftBytes({ seed: 5, length: 5000 })
    assert.equal(f.crc32(data), zlib.crc32(data))
  })

  await test('package-merge gives complete, length-limited codes', () => {
    const fib = [1, 1]
    while (fib.length < 30) fib.push(fib[fib.length - 1] + fib[fib.length - 2])
    for (const [freqs, limit] of [[fib, 15], [fib.slice(0, 19), 7], [[5, 0, 0, 3], 15], [[0, 0, 9], 15], [new Array(286).fill(1), 15], [[1, 1000000, 1, 1, 1], 4]]) {
      const lengths = f.limitedCodeLengths(freqs, limit)
      let kraft = 0
      for (const len of lengths) {
        assert.ok(len <= limit, `length ${len} over ${limit}`)
        if (len) kraft += 2 ** -len
      }
      assert.equal(kraft, 1, `incomplete code for ${freqs.slice(0, 8)}`)
      freqs.forEach((freq, symbol) => { if (freq > 0) assert.ok(lengths[symbol] > 0) })
    }
  })

  await test('deflate output inflates with zlib and with our inflate, for many shapes and sizes', () => {
    const inputs = [new Uint8Array(0)]
    for (let size = 1; size < 600; size += 37) inputs.push(xorshiftBytes({ seed: size, length: size, alphabet: 'ab' }))
    for (const spec of DEFLATE_VECTORS) inputs.push(materialize(spec.input))
    inputs.push(utf8(readFileSync(path.join(appRoot, 'src', 'lib', 'famd.ts'), 'utf8')))
    for (const input of inputs) {
      const packed = f.deflateRaw(input)
      assert.deepEqual(new Uint8Array(zlib.inflateRawSync(packed)), input)
      assert.deepEqual(f.inflateRaw(packed, input.length), input)
      assert.deepEqual(f.deflateRaw(input), packed, 'deflate is not deterministic')
    }
    const text = materialize(DEFLATE_VECTORS[5].input)
    const ratio = f.deflateRaw(text).length / zlib.deflateRawSync(text, { level: 6 }).length
    assert.ok(ratio < 1.25, `deflate is ${ratio.toFixed(2)}x zlib's size`)
  })

  await test('inflate reads zlib streams of every level and block type, bounded by the declared size', async () => {
    const input = utf8('Lorem ipsum dolor sit amet, '.repeat(2000) + 'Ende.')
    for (const level of [0, 1, 6, 9]) {
      assert.deepEqual(f.inflateRaw(zlib.deflateRawSync(input, { level }), input.length), input)
    }
    const fixed = zlib.deflateRawSync(utf8('ab'), { strategy: zlib.constants.Z_FIXED })
    assert.deepEqual(f.inflateRaw(fixed, 2), utf8('ab'))
    assert.equal(await codeOf(() => f.inflateRaw(zlib.deflateRawSync(input), 100)), 'size-mismatch')
    assert.equal(await codeOf(() => f.inflateRaw(zlib.deflateRawSync(input), input.length + 1)), 'size-mismatch')
    assert.equal(await codeOf(() => f.inflateRaw(Uint8Array.from([0xff, 0xff, 0xff]), 10)), 'corrupt')
  })

  await test('entry names: safe names pass, zip-slip and platform traps are refused', () => {
    for (const ok of ['note.md', 'pictures/a1.png', 'files/Übersicht 2026.pdf', 'a/b/c/d/e/f/g/h', 'pictures/', 'x.y.z', '日本/メモ.md']) assert.equal(f.entryNameProblem(ok), null, ok)
    for (const bad of ['', '/abs', '../x', 'a/../b', 'a/./b', 'a//b', 'a\\b', 'C:/x', 'a/b:c', 'nul', 'Com1.txt', 'a/LPT9', 'trail.', 'trail ', ' lead', 'x\u0000', 'x\u007f', 'a/b/c/d/e/f/g/h/i', 'x'.repeat(256), 'e\u0301', '\ud800x', 'con .txt']) {
      assert.notEqual(f.entryNameProblem(bad), null, JSON.stringify(bad))
    }
    assert.equal(f.entryNameProblem('a.\u0085'), null, 'NEL is not a JavaScript space')
    assert.ok(f.isStoredByName('document.pdf') && f.isStoredByName('pictures/A.JPG') && !f.isStoredByName('note.famd') && !f.isStoredByName('pdf'))
  })

  await test('canonical JSON: sorted keys, JSON.stringify layout and escapes, integers only', async () => {
    assert.equal(f.canonicalJson({ b: 1, a: [1, { d: null, c: 'x' }], e: {}, f: [], g: undefined }), '{\n  "a": [\n    1,\n    {\n      "c": "x",\n      "d": null\n    }\n  ],\n  "b": 1,\n  "e": {},\n  "f": []\n}\n')
    assert.equal(f.canonicalJson({ s: 'ä"\\\n\u0001\u2028😀\ud800' }), '{\n  "s": "ä\\"\\\\\\n\\u0001\u2028😀\\ud800"\n}\n')
    assert.equal(f.canonicalJson({ Z: 1, a: 2, 'ä': 3, '😀': 4, '\uffff': 5 }).split('\n').slice(1, 6).map((line) => line.trim().split('"')[1]).join(','), 'Z,a,ä,😀,\uffff')
    assert.equal(await codeOf(() => f.canonicalJson({ x: 1.5 })), 'manifest-invalid')
    assert.equal(await codeOf(() => f.canonicalJson({ x: 2 ** 60 })), 'manifest-invalid')
    assert.equal(f.canonicalJson(JSON.parse('{"x":1e2}')), '{\n  "x": 100\n}\n')
  })

  await test('write -> open round trip keeps every entry, unknown keys and the preview state', async () => {
    const vector = ARCHIVE_VECTORS[1].write
    const entries = Object.fromEntries(Object.entries(vector.entries).map(([name, spec]) => [name, materialize(spec)]))
    const { bytes, manifest } = await f.writeFanote({ ...vector, entries })
    const again = await f.writeFanote({ ...vector, entries: new Map(Object.entries(entries).reverse()) })
    assert.deepEqual(again.bytes, bytes, 'entry order of the input changed the bytes')
    assert.ok(f.looksLikeFanote(bytes.subarray(0, 128)))
    const archive = f.openFanote(bytes)
    assert.equal(archive.kind, 'famd')
    assert.equal(archive.readOnly, false)
    assert.deepEqual(archive.unknownKeys, { futureField: { list: [1, 'zwei', true, null], nested: {} } })
    assert.equal(archive.manifest.preview.stale, true)
    const all = await archive.readAll()
    assert.deepEqual([...all.keys()], Object.keys(entries).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b))))
    for (const [name, data] of Object.entries(entries)) assert.deepEqual(all.get(name), data, name)
    assert.equal(await archive.actualContentHash(), manifest.contentHash)
    assert.deepEqual(archive.warnings, [])
    const rewritten = await f.writeFanote({ ...vector, entries: all, unknownKeys: archive.unknownKeys })
    assert.deepEqual(rewritten.bytes, bytes, 'a read-and-write-back changed the bytes')
    assert.ok(f.sameFanoteContent(manifest, rewritten.manifest))
  })

  await test('writer refuses inconsistent input', async () => {
    const base = { kind: 'markdown', title: 't', created: 'c', modified: 'm', generator: GENERATOR, entries: { 'note.md': utf8('x') } }
    assert.equal(await codeOf(() => f.writeFanote({ ...base, kind: 'pdf' })), 'missing-entry')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, kind: 'story' })), 'missing-entry')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, kind: 'mindmap' })), 'invalid-input')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, entries: { 'note.md': utf8('x'), 'manifest.json': utf8('{}') } })), 'invalid-input')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, entries: { 'note.md': utf8('x'), 'Note.md': utf8('y') } })), 'duplicate-entry')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, entries: { 'note.md': utf8('x'), '../x': utf8('y') } })), 'bad-entry-name')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, entries: { 'note.md': utf8('x'), 'preview.pdf': utf8('%PDF') } })), 'invalid-input')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, preview: 'current' })), 'invalid-input')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, unknownKeys: { title: 'x' } })), 'invalid-input')
    assert.equal(await codeOf(() => f.writeFanote({ ...base, unknownKeys: { x: 0.5 } })), 'manifest-invalid')
  })

  await test('newer formats open read-only; limits are enforced before inflating', async () => {
    const { bytes } = await f.writeFanote({ kind: 'markdown', title: 't', created: 'c', modified: 'm', generator: GENERATOR, entries: { 'note.md': utf8('x') }, unknownKeys: { future: 1 } })
    const entries = [['note.md', 'x']]
    const newer = rawZip(simple([], { minReaderVersion: 2, kind: 'mindmap', main: 'mindmap.json' }, entries))
    const archive = f.openFanote(newer)
    assert.equal(archive.readOnly, true)
    assert.equal(archive.kind, null)
    assert.equal(await codeOf(() => f.openFanote(bytes, { ...f.DEFAULT_FANOTE_LIMITS, maxEntries: 2 })), 'too-many-entries')
    assert.equal(await codeOf(() => f.openFanote(bytes, { ...f.DEFAULT_FANOTE_LIMITS, maxArchiveBytes: 100 })), 'too-large')
    assert.equal(await codeOf(() => f.openFanote(bytes, { ...f.DEFAULT_FANOTE_LIMITS, maxManifestBytes: 10 })), 'too-large')
  })

  await test('system tools read the archives (python zipfile, unzip when present)', async () => {
    const dir = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-check-'))
    try {
      const vector = ARCHIVE_VECTORS[2].write
      const entries = Object.fromEntries(Object.entries(vector.entries).map(([name, spec]) => [name, materialize(spec)]))
      const { bytes } = await f.writeFanote({ ...vector, entries })
      const file = path.join(dir, 'note.fanote')
      writeFileSync(file, bytes)
      const python = spawnSync('python3', ['-I', '-c', 'import sys,zipfile,hashlib\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nprint("\\n".join(i.filename+" "+str(i.compress_type)+" "+hashlib.sha256(z.read(i)).hexdigest() for i in z.infolist()))', file], { encoding: 'utf8' })
      if (python.error) return
      assert.equal(python.status, 0, python.stderr)
      const lines = python.stdout.trim().split('\n')
      assert.equal(lines[0], 'mimetype 0 ' + sha256(utf8(MIME)))
      assert.ok(lines[1].startsWith('manifest.json 8 '))
      for (const [name, data] of Object.entries(entries)) assert.ok(lines.includes(`${name} ${/\.pdf$/u.test(name) ? 0 : 8} ${sha256(data)}`), name)
      const unzip = spawnSync('unzip', ['-tq', file], { encoding: 'utf8' })
      if (!unzip.error) assert.equal(unzip.status, 0, unzip.stdout + unzip.stderr)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // -------------------------------------------------------------------------------------------------------------
  // Golden vectors shared with the Kotlin implementation.
  const vectorFile = path.join(fixtureDir, 'vectors.json')
  if (writeMode) mkdirSync(fixtureDir, { recursive: true })
  const committed = existsSync(vectorFile) ? JSON.parse(readFileSync(vectorFile, 'utf8')) : null
  const generated = { version: 1, mimeType: MIME, deflate: [], archives: [], invalid: [], foreign: [] }
  for (const vector of DEFLATE_VECTORS) {
    const input = materialize(vector.input)
    const packed = f.deflateRaw(input)
    generated.deflate.push({ name: vector.name, input: vector.input, inputSize: input.length, outputSize: packed.length, sha256: sha256(packed) })
  }
  const archiveBytes = new Map()
  for (const vector of ARCHIVE_VECTORS) {
    const entries = Object.fromEntries(Object.entries(vector.write.entries).map(([name, spec]) => [name, materialize(spec)]))
    const { bytes, manifest } = await f.writeFanote({ ...vector.write, entries })
    archiveBytes.set(`${vector.name}.fanote`, bytes)
    generated.archives.push({
      name: vector.name, file: `${vector.name}.fanote`, write: vector.write, contentHash: manifest.contentHash,
      size: bytes.length, sha256: sha256(bytes),
    })
  }
  for (const vector of INVALID_VECTORS) {
    const bytes = vector.build()
    archiveBytes.set(`${vector.name}.fanote`, bytes)
    generated.invalid.push({ name: vector.name, file: `${vector.name}.fanote`, error: vector.error, sha256: sha256(bytes) })
  }
  for (const vector of FOREIGN_VECTORS) {
    // Built with zlib, whose output may change between Node versions: the committed file is what counts.
    const existing = path.join(fixtureDir, `${vector.name}.fanote`)
    const bytes = !writeMode && existsSync(existing) ? new Uint8Array(readFileSync(existing)) : vector.build()
    archiveBytes.set(`${vector.name}.fanote`, bytes)
    generated.foreign.push({ name: vector.name, file: `${vector.name}.fanote`, warnings: vector.warnings })
  }
  if (writeMode) {
    for (const [file, bytes] of archiveBytes) writeFileSync(path.join(fixtureDir, file), bytes)
    writeFileSync(vectorFile, `${JSON.stringify(generated, null, 2)}\n`)
    console.log(`wrote ${archiveBytes.size} fixtures to ${path.relative(appRoot, fixtureDir)}`)
  }

  await test('golden vectors: the committed fixtures are exactly what this code writes', () => {
    assert.ok(committed || writeMode, 'scripts/fixtures/fanote/vectors.json is missing (run with --write)')
    const expected = writeMode ? generated : committed
    assert.deepEqual(generated, expected)
    for (const [file, bytes] of archiveBytes) assert.deepEqual(new Uint8Array(readFileSync(path.join(fixtureDir, file))), bytes, file)
  })

  await test('golden vectors: every valid fixture opens and matches its input; hostile ones fail with their code', async () => {
    for (const vector of generated.archives) {
      const archive = f.openFanote(new Uint8Array(readFileSync(path.join(fixtureDir, vector.file))))
      const all = await archive.readAll()
      for (const [name, spec] of Object.entries(vector.write.entries)) assert.deepEqual(all.get(name), materialize(spec), `${vector.name}/${name}`)
      assert.equal(await archive.actualContentHash(), vector.contentHash)
      assert.deepEqual(archive.warnings, [], vector.name)
    }
    for (const vector of generated.invalid) {
      const bytes = new Uint8Array(readFileSync(path.join(fixtureDir, vector.file)))
      const code = await codeOf(async () => { const archive = f.openFanote(bytes); await archive.readAll() })
      assert.equal(code, vector.error, vector.name)
    }
    for (const vector of generated.foreign) {
      const archive = f.openFanote(new Uint8Array(readFileSync(path.join(fixtureDir, vector.file))))
      await archive.readAll()
      await archive.actualContentHash()
      assert.deepEqual(archive.warnings.map((warning) => warning.code), vector.warnings, vector.name)
    }
  })
} finally {
  await vite.close()
}

let failed = 0
for (const [status, name, error] of results) {
  console.log(`${status} ${name}`)
  if (error) { failed += 1; console.log(`  ${error.stack?.split('\n').slice(0, 6).join('\n  ') ?? error}`) }
}
console.log(`\nfanote format: ${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
