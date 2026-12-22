// The window's part of the journal (src/lib/audit): the sync log reaches it as sentence templates, names only as
// values that the main process turns into pseudonyms, and nothing starts without the desktop app.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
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
  // The clock was set back: what follows a known entry is new all the same.
  state = { log: [...state.log] }; listener()
  state = { log: [...state.log, { ...old }] }; listener()
  await settle()
  assert.equal(reported.at(-1), 'Sync fehlgeschlagen.')
  assert.equal(reported.length, 3)
  stop()

  // A vault that holds the profile: nothing of the journal takes part in sync or shares.
  const { isSyncablePath } = await server.ssrLoadModule('/src/lib/sync/engine.ts')
  const { choiceFile, journalFolder } = createRequire(import.meta.url)('../electron/audit/journal.cjs')
  const { keyFile } = createRequire(import.meta.url)('../electron/audit/pseudonyms.cjs')
  for (const profile of ['', 'AppData/Roaming/FaNotes', 'Library/Application Support/FaNotes', 'anders']) {
    for (const file of [keyFile(profile), choiceFile(profile), `${keyFile(profile)}.0a1b2c3d.tmp`, `${journalFolder(profile)}/2026-12-22-1.jsonl`, `${journalFolder(profile)}/metrics-2026-12.jsonl.gz`]) {
      for (const options of [{}, { windowsNames: true, foldCase: true }, { includeHistory: true, includeAttachments: true }]) assert.equal(isSyncablePath(file.replace(/\\/gu, '/'), options), false, file)
    }
  }
  // The folder sync reads the disk itself.
  const { createIgnore, listFolder } = await server.ssrLoadModule('/folder-sync/src/scan.mjs')
  const { createFolderIo } = await server.ssrLoadModule('/folder-sync/src/io.mjs')
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-home-'))
  try {
    const profile = path.join(vault, 'AppData/Roaming/FaNotes')
    for (const folder of [path.join(vault, '.fanotes'), journalFolder(profile)]) fs.mkdirSync(folder, { recursive: true })
    for (const file of [keyFile(profile), choiceFile(profile), path.join(journalFolder(profile), '2026-12-22-1.jsonl'), path.join(profile, 'config.json')]) fs.writeFileSync(file, 'x')
    const found = await listFolder({ folder: vault, io: createFolderIo(), ignore: createIgnore() })
    assert.deepEqual([...found.files.keys()], ['AppData/Roaming/FaNotes/config.json'])
  } finally { fs.rmSync(vault, { recursive: true, force: true }) }
  assert.ok(!choiceFile('p').includes('.audit'), 'the choice outlives a reset, which removes that folder')

  // Questions for the tools of the audit access: an answer to each, none to one that nobody waits for any more.
  {
    const answers = []
    let ask = () => {}
    window.fanotes = { audit: { record() {}, requests: { onAsk: (listener) => { ask = listener; return () => {} }, answer: (id, text) => answers.push([id, JSON.parse(text)]) } } }
    document.hasFocus = () => true
    document.querySelector = () => null
    const { installAuditBridge } = await server.ssrLoadModule('/src/lib/audit/bridge.ts')
    installAuditBridge()
    ask({ id: 1, what: 'state', wish: { open: 'Schulheft/Geheimplan.md' } })
    ask({ id: 2, what: 'compare', wish: {} })
    ask({ id: 3, what: 'write' })
    ask({ id: 4, what: 'state' }); ask({ id: 4, what: 'cancel' })
    ask({ id: 5, what: 'cancel' })
    for (let turn = 0; turn < 200 && answers.length < 3; turn += 1) await settle()
    await settle()
    answers.sort(([left], [right]) => left - right)
    assert.deepEqual(answers.map(([id, { ok }]) => [id, ok]), [[1, true], [2, true], [3, false]])
    assert.deepEqual([answers[0][1].value.sync.signedIn, answers[0][1].value.sync.openWork, answers[0][1].value.focused, answers[0][1].value.bar], [false, null, true, false])
    assert.ok(!('account' in answers[0][1].value.sync) && !('log' in answers[0][1].value.sync), 'nothing of the account')
    assert.deepEqual(answers[1][1].value, { ok: false, why: 'signed-out' })
  }

  const { installAuditClient } = await server.ssrLoadModule('/src/lib/audit/client.ts')
  window.fanotes = { bootstrap() {} }
  window.addEventListener = () => { throw new Error('nothing starts without the journal') }
  installAuditClient({ mainWindow: true })
  console.log(`audit-client ok: ${SYNC_LOG_RULES.length} sync sentences`)
} finally {
  await server.close()
}
