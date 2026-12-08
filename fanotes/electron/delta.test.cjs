'use strict'

const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const test = require('node:test')
const { DELTA_FORMAT, DELTA_MAGIC, applyDeltaPatch, validateDeltaHeader } = require('./delta.cjs')

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

/** A tiny synthetic patch: the first half of the source is copied, the second half comes from the patch. */
function buildFixture() {
  const source = Buffer.from('0123456789abcdef-source-bytes')
  const added = Buffer.from('-new-tail-data')
  const copied = source.subarray(0, 10)
  const target = Buffer.concat([copied, added])
  const header = {
    format: DELTA_FORMAT,
    platform: 'linux',
    baseVersion: '1.0.0',
    targetVersion: '1.0.1',
    source: { kind: 'appimage', sizeBytes: source.length, sha256: sha(source) },
    target: { kind: 'appimage', sizeBytes: target.length, sha256: sha(target), fileName: 'FaNotes-1.0.1-x86_64.AppImage' },
    operations: [
      { kind: 'copy', sourceOffset: 0, sizeBytes: copied.length },
      { kind: 'data', dataOffset: 0, sizeBytes: added.length },
    ],
  }
  const encoded = Buffer.from(JSON.stringify(header), 'utf8')
  const length = Buffer.alloc(4)
  length.writeUInt32BE(encoded.length)
  const patch = Buffer.concat([DELTA_MAGIC, length, encoded, added])
  return { source, target, header, patch }
}

async function withTemp(run) {
  const directory = await fsp.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-delta-test-'))
  try {
    return await run(directory)
  } finally {
    await fsp.rm(directory, { recursive: true, force: true })
  }
}

test('a valid patch rebuilds the target', () => withTemp(async (directory) => {
  const { source, target, patch } = buildFixture()
  const sourcePath = path.join(directory, 'source.bin')
  const patchPath = path.join(directory, 'patch.fndelta')
  const outputPath = path.join(directory, 'out.bin')
  await fsp.writeFile(sourcePath, source)
  await fsp.writeFile(patchPath, patch)
  await applyDeltaPatch({ patchPath, sourcePath, outputPath })
  assert.deepEqual(await fsp.readFile(outputPath), target)
}))

test('version fields must be strings, not values that merely print like a version', () => {
  const { header, patch } = buildFixture()
  const dataStart = DELTA_MAGIC.length + 4 + Buffer.byteLength(JSON.stringify(header))
  for (const field of ['baseVersion', 'targetVersion']) {
    assert.throws(
      () => validateDeltaHeader({ ...header, [field]: [header[field]] }, patch.length, dataStart),
      /Versionsangaben/u,
      `${field} given as an array must be refused`,
    )
  }
})

test('the output may never be the source file (O_TRUNC would destroy the installed file)', () => withTemp(async (directory) => {
  const { source, patch } = buildFixture()
  const sourcePath = path.join(directory, 'source.bin')
  const patchPath = path.join(directory, 'patch.fndelta')
  await fsp.writeFile(sourcePath, source)
  await fsp.writeFile(patchPath, patch)
  await assert.rejects(applyDeltaPatch({ patchPath, sourcePath, outputPath: sourcePath }), /Quelldatei/u)
  assert.deepEqual(await fsp.readFile(sourcePath), source, 'the source file must be untouched')
  const alias = path.join(directory, 'alias.bin')
  await fsp.link(sourcePath, alias)
  await assert.rejects(applyDeltaPatch({ patchPath, sourcePath, outputPath: alias }), /Quelldatei/u)
  assert.deepEqual(await fsp.readFile(sourcePath), source, 'a hard link to the source is the same file')
}))

test('a failed open of the output closes the source and patch handles', { skip: process.platform !== 'linux' }, () => withTemp(async (directory) => {
  const { source, patch } = buildFixture()
  const sourcePath = path.join(directory, 'source.bin')
  const patchPath = path.join(directory, 'patch.fndelta')
  await fsp.writeFile(sourcePath, source)
  await fsp.writeFile(patchPath, patch)
  const openDescriptors = async () => (await fsp.readdir('/proc/self/fd')).length
  const before = await openDescriptors()
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await assert.rejects(applyDeltaPatch({ patchPath, sourcePath, outputPath: path.join(directory, 'missing-dir', 'out.bin') }), /ENOENT/u)
  }
  assert.equal(await openDescriptors(), before, 'no descriptor may stay open')
}))
