// Many events at once cost few saves, and every event is in the file when its call returns. Temp directories only.
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createAnalyticsService } from './analytics.mjs'

test('concurrent downloads share saves and none is lost', async () => {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'analytics-persist-'))
  const probe = await fs.open(join(dir, 'probe'), 'w')
  const proto = Object.getPrototypeOf(probe)
  await probe.close()
  const original = proto.sync
  let syncs = 0
  proto.sync = function counted(...args) { syncs += 1; return original.apply(this, args) }
  try {
    const analytics = await createAnalyticsService({ directory: dir })
    const calls = Array.from({ length: 25 }, (_, index) => analytics.recordDownload({ method: 'GET', headers: { 'x-real-ip': `203.0.113.${index + 1}` }, socket: { remoteAddress: '127.0.0.1' } }, { artifact: 'appimage', version: '2026.12.1' }))
    assert.ok((await Promise.all(calls)).every(Boolean))
    const saved = JSON.parse(readFileSync(join(dir, 'aggregates.json'), 'utf8'))
    assert.equal(Object.values(saved.days).reduce((sum, day) => sum + day.downloads, 0), 25)
    assert.ok(syncs <= 6, `25 events used ${syncs} fsyncs`)
  } finally {
    proto.sync = original
    rmSync(dir, { recursive: true, force: true })
  }
})
