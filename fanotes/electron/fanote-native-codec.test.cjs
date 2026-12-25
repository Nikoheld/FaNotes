'use strict'

// The format core of the main process uses Node's zlib (scripts/fanote-electron-codec.ts). It must accept and refuse
// exactly what the JavaScript reader does, whose sources are in src/lib/fanote (check-fanote.mjs tests those).

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const test = require('node:test')
const zlib = require('node:zlib')
const core = require('./fanote-core.bundle.cjs')

const big = Buffer.from(Array.from({ length: 300_000 }, (_, index) => `Zeile ${index % 977} `).join(''))
const codeOf = async (run) => { try { await run(); return 'accepted' } catch (error) { return error.code ?? error.name } }

test('checksums of every size, sync and async', async () => {
  for (const size of [0, 1, 1000, 1024 * 1024, 1024 * 1024 + 1, 3 * 1024 * 1024 + 7]) {
    const data = crypto.randomBytes(size)
    assert.equal(core.crc32(data), zlib.crc32(data))
    assert.equal(await core.crc32Async(data), zlib.crc32(data))
    assert.equal(await core.sha256Hex(data), crypto.createHash('sha256').update(data).digest('hex'))
  }
})

test('entries unpack to a plain Uint8Array of the declared size', async () => {
  for (const data of [Buffer.alloc(0), Buffer.from('ab'), big]) {
    const packed = zlib.deflateRawSync(data)
    for (const out of [core.inflateRaw(packed, data.length), await core.inflateRawAsync(packed, data.length)]) {
      assert.equal(Object.getPrototypeOf(out), Uint8Array.prototype)
      assert.equal(Buffer.compare(out, data), 0)
    }
  }
})

test('damaged data and zip bombs are refused with the errors of the JavaScript reader', async () => {
  const packed = zlib.deflateRawSync(big)
  const cases = [
    ['declared too small (a bomb)', packed, 100_000, 'size-mismatch'],
    ['declared too large', packed, big.length + 1, 'size-mismatch'],
    ['cut off', packed.subarray(0, packed.length >> 1), big.length, 'corrupt'],
    ['no deflate data', Buffer.from([0xff, 0xff, 0xff]), 100_000, 'corrupt'],
    ['empty input', Buffer.alloc(0), 100_000, 'corrupt'],
    ['nothing declared', packed, 0, 'size-mismatch'],
  ]
  for (const [what, input, size, expected] of cases) {
    assert.equal(await codeOf(() => core.inflateRaw(input, size)), expected, what)
    assert.equal(await codeOf(() => core.inflateRawAsync(input, size)), expected, `${what}, async`)
  }
})

test('one changed byte in a big entry is found', async () => {
  const { bytes } = await core.writeFanote({ kind: 'famd', title: 'T', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'test', platform: 'linux' }, entries: { 'note.famd': new Uint8Array(big) } })
  assert.equal(Buffer.compare(await core.openFanote(bytes).read('note.famd'), big), 0)
  const entry = core.readZipDirectory(bytes).byName.get('note.famd')
  const stored = await core.writeFanote({ kind: 'pdf', title: 'T', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: { app: 'FaNotes', version: 'test', platform: 'linux' }, entries: { 'document.pdf': new Uint8Array(big) } })
  const place = core.readZipDirectory(stored.bytes).byName.get('document.pdf').dataOffset + 200_000
  stored.bytes[place] ^= 1
  assert.equal(await codeOf(() => core.openFanote(stored.bytes).read('document.pdf')), 'crc-mismatch')
  bytes[entry.dataOffset + (entry.compressedSize >> 1)] ^= 0x10
  assert.match(await codeOf(() => core.openFanote(bytes).read('note.famd')), /^(?:crc-mismatch|corrupt|size-mismatch)$/u)
})
