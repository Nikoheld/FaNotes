// The window's part of the journal (src/lib/audit): the sync log reaches it as sentence templates, names only as
// values that the main process turns into pseudonyms, and nothing starts without the desktop app.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createServer } from 'vite'

const { BOUNDS } = createRequire(import.meta.url)('../electron/audit/metrics.cjs')
const sent = []
globalThis.window = {
  fanotes: { audit: { record: (event) => sent.push(event) } },
  requestIdleCallback: (run) => queueMicrotask(run),
  addEventListener() {}, localStorage: { getItem: () => null, setItem() {} }, location: { hash: '', search: '' },
}
globalThis.document = { hidden: false, addEventListener() {}, documentElement: { lang: 'de', dataset: {} } }

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { FIGURE_BOUNDS, addFigure, sendFigures } = await server.ssrLoadModule('/src/lib/audit/figures.ts')
  assert.deepEqual(FIGURE_BOUNDS, [...BOUNDS], 'both sides count in the same buckets')
  for (let index = 0; index < 1999; index += 1) addFigure('pen.delay', index % 7)
  for (const odd of [Number.NaN, -1, undefined]) addFigure('pen.delay', odd)
  assert.equal(sent.length, 0, 'no message per sample')
  addFigure('pen.delay', 60_000)
  assert.equal(sent.length, 1)
  assert.equal(sent[0].buckets.reduce((sum, value) => sum + value, 0), 2000)
  assert.equal(sent[0].buckets.at(-1), 1)
  addFigure('input.slow', 120)
  sendFigures()
  sendFigures()
  assert.deepEqual(sent.slice(1).map((event) => [event.name, event.sum]), [['input.slow', 120]])

  const { SYNC_LOG_RULES } = await server.ssrLoadModule('/src/lib/sync/logText.ts')
  const { describeSyncEntry, followSyncLog } = await server.ssrLoadModule('/src/lib/audit/syncLog.ts')
  const names = { p1: 'Schulheft/Geheimplan.md', p2: 'Schulheft/Lena.md' }
  const planted = /Geheimplan|Lena|Schulheft/u
  for (const [german] of SYNC_LOG_RULES) {
    const text = german.replace(/\{([pcnv]\d)\}/gu, (_all, name) => names[name] ?? (name.startsWith('n') ? '42' : 'Geheimplan von Lena kaputt'))
    const { msg, values, ...rest } = await describeSyncEntry({ at: '', level: 'warn', text })
    assert.ok(msg, `not recognised: ${text}`)
    assert.ok(!planted.test(msg) && !planted.test(JSON.stringify(rest)), msg)
    for (const [name, value] of Object.entries(values ?? {})) if (!name.startsWith('p')) assert.ok(!planted.test(String(value)), `${name}: ${value}`)
  }
  const unknown = await describeSyncEntry({ at: '', level: 'error', text: 'ENOSPC: Geheimplan passt nicht' })
  assert.deepEqual(unknown, { k: 'sync', level: 'error', code: 'ENOSPC' }, 'an unknown sentence comes without its text')
  assert.equal((await describeSyncEntry({ at: '', level: 'info', text: 'Sync fehlgeschlagen.' })).msg, 'Sync fehlgeschlagen.')

  const old = { at: '2026-01-01T00:00:00.000Z', level: 'info', text: 'Sync fehlgeschlagen.' }
  const entry = (second, text) => ({ at: `2026-02-01T00:00:0${second}.000Z`, level: 'info', text })
  let state = { log: [old] }
  let listener = () => {}
  const reported = []
  const stop = followSyncLog({ getState: () => state, subscribe: (next) => { listener = next; return () => { listener = () => {} } } }, (event) => reported.push(event.msg), Date.parse('2026-01-15'))
  const settle = () => new Promise((resolve) => setTimeout(resolve, 60))
  const first = entry(1, 'Synchronisierung angehalten.')
  state = { log: [old, first] }; listener()
  state = { ...state, progress: 1 }; listener()
  state = { log: [old, first, entry(1, 'Sync abgeschlossen (1 hochgeladen, 2 gelöscht).')] }; listener()
  // Restored from the saved state: equal entries, but other objects.
  state = { log: state.log.map((item) => ({ ...item })).slice(0, 2) }
  await settle()
  assert.deepEqual(reported, ['Synchronisierung angehalten.', 'Sync abgeschlossen ({n1} hochgeladen, {n2} gelöscht).'])
  stop()

  const { installAuditClient } = await server.ssrLoadModule('/src/lib/audit/client.ts')
  window.fanotes = { bootstrap() {} }
  window.addEventListener = () => { throw new Error('nothing starts without the journal') }
  installAuditClient({ mainWindow: true })
  console.log(`audit-client ok: ${SYNC_LOG_RULES.length} sync sentences`)
} finally {
  await server.close()
}
