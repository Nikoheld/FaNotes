'use strict'

// fanote-convert.cjs: a legacy note that vanishes after planning must not keep the migration open forever, and a
// legacy file saved between the hash check and the removal is kept.
const test = require('node:test')
const assert = require('node:assert/strict')
const fsp = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const convert = require('./fanote-convert.cjs')

const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const make = async (names) => {
  const root = await fsp.mkdtemp(path.join(process.env.TMPDIR || os.tmpdir(), 'convert-vanished-'))
  for (const name of names) {
    await fsp.writeFile(path.join(root, name), `# ${name}\n\nText\n`)
    const when = new Date(T0 - 5 * 86_400_000)
    await fsp.utimes(path.join(root, name), when, when)
  }
  return root
}
const converter = (extra = {}) => convert.createConverter({ appVersion: 'test', deviceName: 'Test', now: () => T0 + 86_400_000, ...extra })

test('a planned note whose legacy file vanished is retired and the migration finishes', async () => {
  const root = await make(['A.md', 'B.md', 'C.md'])
  try {
    const c = converter()
    const first = await c.runBatch(root, { limit: 1 })
    assert.equal(first.converted, 1)
    assert.equal(first.pending, 2)
    const left = ['A.md', 'B.md', 'C.md'].filter((name) => require('node:fs').existsSync(path.join(root, name)))
    await fsp.unlink(path.join(root, left[0]))
    const second = await c.runBatch(root, { limit: 10 })
    assert.equal(second.pending, 0, 'nothing stays pending')
    assert.equal(second.failed, 0)
    assert.equal(second.finished, true)
    const third = await c.runBatch(root, { limit: 10 })
    assert.equal(third.pending ?? 0, 0)
  } finally { await fsp.rm(root, { recursive: true, force: true }) }
})

test('a legacy file saved after the whole-note check but before its own removal is kept', async () => {
  const root = await make(['A.md'])
  const famd = require('./famd.cjs')
  await fsp.writeFile(path.join(root, 'A.famd'), famd.serializeFamd('# A\n\nText\n', { updatedAt: '2026-03-01T10:00:00.000Z', ink: { version: 1, strokes: [{ id: 's1', points: [[0, 0], [1, 1]] }] } }))
  try {
    const files = ['A.md', 'A.famd'].map((name) => path.join(root, name))
    let edited = null
    const realUnlink = fsp.unlink
    // The first legacy file goes; a save to the other one lands right after.
    fsp.unlink = async (file, ...rest) => {
      const result = await realUnlink.call(fsp, file, ...rest)
      if (!edited && files.includes(file)) {
        edited = files.find((other) => other !== file)
        await fsp.writeFile(edited, '# A\n\nNEWER TEXT\n')
      }
      return result
    }
    try { await converter().runBatch(root, { limit: 1 }) } finally { fsp.unlink = realUnlink }
    assert.ok(edited, 'both legacy files were removable together')
    // The edited file is never deleted unseen: it stays, or the note was planned again and its new text is in the archive.
    const kept = await fsp.readFile(edited, 'utf8').catch(() => null)
    if (kept !== null) assert.equal(kept, '# A\n\nNEWER TEXT\n')
    else {
      const store = require('./fanote-store.cjs')
      const { archive } = await store.readFanoteFile(path.join(root, 'A.fanote'))
      const all = [...(await archive.readAll()).values()].map((bytes) => Buffer.from(bytes).toString('utf8')).join('\n')
      assert.ok(all.includes('NEWER TEXT'), 'the newer text reached the archive')
    }
  } finally { await fsp.rm(root, { recursive: true, force: true }) }
})
