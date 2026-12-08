// Upload leftovers (`.part` files of a crashed upload) are swept once they are older than any live upload can be,
// and an upload still running is left alone. Temp directories only.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createShareFiles } from './share-files.mjs'

test('sweep removes stale .part files but keeps a recent one and named files', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-parts-'))
  try {
    const id = 'f0e1d2c3b4a5968778695a4b3c2d1e0f'
    const dir = join(root, `${id}.files`)
    mkdirSync(dir)
    const hash = 'a'.repeat(64)
    writeFileSync(join(dir, hash), 'pdf')
    writeFileSync(join(dir, '.0123456789abcdef.part'), 'stale')
    writeFileSync(join(dir, '.fedcba9876543210.part'), 'running')
    const old = new Date(Date.now() - 3 * 3_600_000)
    utimesSync(join(dir, '.0123456789abcdef.part'), old, old)
    utimesSync(join(dir, hash), old, old)
    const files = createShareFiles({ root })
    await files.sweep(id, { notes: [{ file: { hash, mime: 'application/pdf', size: 3 } }] })
    assert.deepEqual(readdirSync(dir).sort(), ['.fedcba9876543210.part', hash])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an upload of a file the share already holds drains a bounded body only', async () => {
  const root = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-drain-'))
  const previous = process.env.FANOTES_SHARE_FILE_BYTES
  process.env.FANOTES_SHARE_FILE_BYTES = '1024'
  try {
    const id = 'f0e1d2c3b4a5968778695a4b3c2d1e0f'
    const dir = join(root, `${id}.files`)
    mkdirSync(dir)
    const hash = 'b'.repeat(64)
    writeFileSync(join(dir, hash), 'pdf')
    const files = createShareFiles({ root })
    let sent = 0
    const endless = { headers: {}, async *[Symbol.asyncIterator]() { for (;;) { sent += 512; yield Buffer.alloc(512); if (sent > 1_000_000) return } } }
    await assert.rejects(files.put(id, hash, 'application/pdf', endless), (error) => error.status === 413)
    assert.ok(sent <= 4096, `read ${sent} bytes of an endless body`)
  } finally {
    if (previous === undefined) delete process.env.FANOTES_SHARE_FILE_BYTES
    else process.env.FANOTES_SHARE_FILE_BYTES = previous
    rmSync(root, { recursive: true, force: true })
  }
})
