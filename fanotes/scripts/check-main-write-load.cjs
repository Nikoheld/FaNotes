// Unit checks for the main-process write load of editing: the sync-state housekeeping (electron/sync-state-gc.cjs),
// the coalesced tree-cache writer, the page-statistics store and the CPU-profile switch.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { compactSyncStates, slotName } = require('../electron/sync-state-gc.cjs')
const { createCoalescedWriter } = require('../electron/coalesced-write.cjs')
const { createLocalPageStats } = require('../electron/page-stats-local.cjs')
const { requestedSeconds } = require('../electron/cpu-profile.cjs')

const DAY = 24 * 60 * 60 * 1000
const hex = (seed, length = 64) => require('node:crypto').createHash('sha256').update(String(seed)).digest('hex').slice(0, length)

async function syncStateGc() {
  const directory = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sync-gc-'))
  const now = Date.now()
  const put = (name, text, ageMs = 0) => {
    const file = path.join(directory, name)
    fs.writeFileSync(file, text)
    const when = new Date(now - ageMs)
    fs.utimesSync(file, when, when)
    return file
  }
  const accountId = 'acct1'
  const liveVault = hex('live', 32)
  const goneVault = hex('gone', 32)
  const base = (id, revision, sha, pad = 10) => JSON.stringify({ v: 1, kind: 'merge-base', id, revision, sha256: sha, blob: 'x'.repeat(pad) })
  const state = (files) => JSON.stringify({ version: 1, accountId, cursor: 3, lastSyncAt: null, files, conflicts: [], pendingDeletes: [], skipped: [] })
  const sha = hex('content')
  put(`state-${liveVault}.json`, state({ 'A.famd': { id: 'f1', revision: 4, sha256: sha, size: 1, mtimeMs: 1 }, 'B.famd': { id: 'f2', revision: 2, sha256: sha, size: 1, mtimeMs: 1 }, 'C.famd': { id: 'f4', revision: 1, sha256: sha, size: 1, mtimeMs: 1 } }), 1000)
  put(`state-${goneVault}.json`, state({ 'Z.famd': { id: 'z1', revision: 1, sha256: sha, size: 1, mtimeMs: 1 } }), 200 * DAY)
  const tracked = put(`state-${slotName(accountId, liveVault, 'f1')}.json`, base('f1', 4, sha), 5 * DAY)
  const outdated = put(`state-${slotName(accountId, liveVault, 'f2')}.json`, base('f2', 1, sha), 5 * DAY)
  const fresh = put(`state-${slotName(accountId, liveVault, 'f4')}.json`, base('f4', 0, sha), 1000)
  const orphan = put(`state-${slotName(accountId, liveVault, 'deleted-file')}.json`, base('deleted-file', 9, sha, 5000), 5 * DAY)
  const freshOrphan = put(`state-${slotName(accountId, liveVault, 'just-written')}.json`, base('just-written', 1, sha), 1000)
  const ofGoneVault = put(`state-${slotName(accountId, goneVault, 'z1')}.json`, base('z1', 1, sha), 150 * DAY)
  const liveStore = put(`state-${hex('live-room')}.json`, JSON.stringify({ s: 'AAAA', p: null, q: 3 }), 400 * DAY)
  const shares = put(`state-${hex('shares')}.json`, JSON.stringify({ v: 1, accountId, shares: {} }), 400 * DAY)
  const temp = put('.fanotes-123.abc.tmp', 'x', 3 * DAY)
  const secrets = put('account.secret', 'safe1:abc', 400 * DAY)

  // Dry run: nothing is touched.
  const dry = await compactSyncStates({ directory, configuredVaultIds: new Set([liveVault]), now, dryRun: true })
  assert.ok(dry.removedSlots >= 3 && fs.existsSync(orphan) && fs.existsSync(ofGoneVault))

  const report = await compactSyncStates({ directory, configuredVaultIds: new Set([liveVault]), now })
  assert.equal(report.skipped, null)
  assert.ok(fs.existsSync(tracked), 'the base of a tracked file at the tracked version stays')
  assert.ok(!fs.existsSync(outdated), 'a base of an older revision can never be used')
  assert.ok(fs.existsSync(fresh), 'a recent slot stays whatever it says (it is written before the state)')
  assert.ok(!fs.existsSync(orphan), 'the base of a file nobody tracks goes')
  assert.ok(fs.existsSync(freshOrphan), 'a slot written a moment ago stays')
  assert.ok(fs.existsSync(`${directory}/state-${goneVault}.json`) === false, 'the state of a vault that is gone and unused goes')
  assert.ok(!fs.existsSync(ofGoneVault), 'and so do its bases')
  assert.ok(fs.existsSync(`${directory}/state-${liveVault}.json`), 'the configured vault state stays')
  for (const kept of [liveStore, shares, secrets]) assert.ok(fs.existsSync(kept), `${path.basename(kept)} is not a merge base and stays`)
  assert.ok(!fs.existsSync(temp), 'an old temp file of an interrupted write goes')
  assert.equal(report.removedVaultStates, 1)

  // An unreadable vault state stops the slot collection altogether (the references are unknown).
  put(`state-${hex('broken', 32)}.json`, '{"version":1,"accountId":"a","files":{', 1000)
  const orphan2 = put(`state-${slotName(accountId, liveVault, 'another')}.json`, base('another', 2, sha), 9 * DAY)
  const stopped = await compactSyncStates({ directory, configuredVaultIds: new Set([liveVault]), now })
  assert.ok(stopped.skipped && fs.existsSync(orphan2), 'unknown references: nothing is removed')

  // Over the size limit: nothing a tracked file can still use is deleted, it is only reported.
  const capDir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sync-gc-cap-'))
  const files = {}
  for (let index = 0; index < 5; index += 1) {
    files[`N${index}.famd`] = { id: `n${index}`, revision: 1, sha256: sha, size: 1, mtimeMs: 1 }
    fs.writeFileSync(path.join(capDir, `state-${slotName(accountId, liveVault, `n${index}`)}.json`), base(`n${index}`, 1, sha, 1000))
  }
  fs.writeFileSync(path.join(capDir, `state-${liveVault}.json`), state(files))
  const capped = await compactSyncStates({ directory: capDir, configuredVaultIds: new Set([liveVault]), now, limits: { maxBaseBytes: 2500 } })
  assert.equal(capped.removedSlots, 0, 'tracked bases are never removed for size')
  assert.ok(capped.overCapBytes > 0)

  // Who is "in use": a vault is judged by when its state was last written, never by whether its disk is plugged in, and
  // a slot is kept when ANY remaining vault state (configured or not, with notes in linked folders or not) tracks it.
  const multi = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'sync-gc-multi-'))
  const usb = hex('usb-vault', 32)
  const lastWeek = hex('last-week-vault', 32)
  const writeIn = (name, text, ageMs) => { const file = path.join(multi, name); fs.writeFileSync(file, text); const when = new Date(now - ageMs); fs.utimesSync(file, when, when); return file }
  const linked = { 'Linked/Heft.famd': { id: 'u1', revision: 2, sha256: sha, size: 1, mtimeMs: 1 } }
  // The configured vault is on an unplugged drive and was not written for a year: its state and bases stay.
  writeIn(`state-${usb}.json`, state(linked), 400 * DAY)
  const usbBase = writeIn(`state-${slotName(accountId, usb, 'u1')}.json`, base('u1', 2, sha), 400 * DAY)
  // Another vault that is not configured but was used last week: stays, with its bases.
  writeIn(`state-${lastWeek}.json`, state({ 'W.famd': { id: 'w1', revision: 1, sha256: sha, size: 1, mtimeMs: 1 } }), 7 * DAY)
  const weekBase = writeIn(`state-${slotName(accountId, lastWeek, 'w1')}.json`, base('w1', 1, sha), 7 * DAY)
  const configured = await compactSyncStates({ directory: multi, configuredVaultIds: new Set([usb]), now })
  assert.equal(configured.removedVaultStates, 0)
  assert.ok(fs.existsSync(usbBase) && fs.existsSync(weekBase), 'bases of offline and of recently used vaults stay')
  // Even when it is no longer configured, a vault used less than the stale limit ago keeps everything.
  const unconfigured = await compactSyncStates({ directory: multi, configuredVaultIds: new Set([lastWeek]), now, limits: { staleVaultMs: 500 * DAY } })
  assert.equal(unconfigured.removedVaultStates, 0)
  assert.ok(fs.existsSync(usbBase), 'last-used time decides, not whether the vault is available')
  fs.rmSync(multi, { recursive: true, force: true })
  fs.rmSync(directory, { recursive: true, force: true })
  fs.rmSync(capDir, { recursive: true, force: true })
  console.log('sync state housekeeping checks passed')
}

async function coalescedWriter() {
  let clock = 1000
  const timers = []
  const writes = []
  const writer = createCoalescedWriter({
    minIntervalMs: 10_000, now: () => clock,
    setTimerFn: (fn, ms) => { const timer = { fn, ms }; timers.push(timer); return timer },
    clearTimerFn: () => undefined,
    write: async (key, text) => { writes.push([key, text]) },
  })
  let builds = 0
  const request = (value) => writer.request('k', () => { builds += 1; return { body: value, text: `T:${value}` } })
  request('a')
  assert.equal(builds, 0, 'a request builds nothing')
  assert.equal(timers.at(-1).ms, 0, 'the first write is due at once')
  await timers.pop().fn(); await writer.flush('k')
  assert.deepEqual(writes, [['k', 'T:a']])
  clock += 1000
  request('b'); request('c'); request('d')
  assert.equal(timers.length, 1, 'requests inside the interval share one timer')
  assert.equal(timers[0].ms, 9000, 'the next write waits for the interval')
  clock += 9000
  await timers.pop().fn(); await writer.flush('k')
  assert.deepEqual(writes.at(-1), ['k', 'T:d'])
  assert.equal(builds, 2, 'only the newest request is built')
  clock += 20_000
  request('d'); await timers.pop().fn(); await writer.flush('k')
  assert.equal(writes.length, 2, 'an unchanged body is not written again')
  request('e'); await writer.drop()
  assert.equal(writes.length, 2, 'drop forgets what waits')
  console.log('coalesced writer checks passed')
}

async function pageStats() {
  const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'page-stats-'))
  let writes = 0
  const store = createLocalPageStats({ directory: dir, delayMs: 5, atomicWrite: async (file, text) => { writes += 1; fs.writeFileSync(file, text) } })
  store.set('/v', 'a.md', { words: 3 })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(writes, 1)
  for (let index = 0; index < 5; index += 1) store.set('/v', 'a.md', { words: 3 })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(writes, 1, 'the same statistics are not written again')
  store.set('/v', 'a.md', { words: 4 })
  await new Promise((resolve) => setTimeout(resolve, 40))
  assert.equal(writes, 2)
  fs.rmSync(dir, { recursive: true, force: true })
  console.log('page statistics checks passed')
}

function profileSwitch() {
  assert.equal(requestedSeconds(['electron', '.'], {}), 0)
  assert.equal(requestedSeconds(['electron', '--fanotes-profile'], {}), 30)
  assert.equal(requestedSeconds(['electron', '--fanotes-profile=12'], {}), 12)
  assert.equal(requestedSeconds(['electron', '--fanotes-profile=99999'], {}), 300)
  assert.equal(requestedSeconds([], { FANOTES_INSPECT: '1' }), 30)
  assert.equal(requestedSeconds([], { FANOTES_INSPECT: '1', FANOTES_PROFILE_SECONDS: '45' }), 45)
  console.log('profile switch checks passed')
}


async function historyPace() {
  const { FanoteVault } = require('../electron/fanote-mount.cjs')
  const store = require('../electron/fanote-store.cjs')
  const root = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanote-history-'))
  const archivePath = path.join(root, 'A', 'Note.fanote')
  fs.mkdirSync(path.dirname(archivePath), { recursive: true })
  const now = new Date().toISOString()
  const make = async (text) => {
    const body = new TextEncoder().encode(text)
    const entries = new Map([['note.md', body], ['preview.pdf', store.placeholderPreviewPdf()]])
    const source = await store.core.fanoteContentHash({ 'note.md': { sha256: require('node:crypto').createHash('sha256').update(body).digest('hex'), size: body.length } })
    const { bytes } = await store.core.writeFanote({ kind: 'markdown', title: 'Note', created: now, modified: now, generator: store.generatorFor('0.0.0'), entries, preview: { source } })
    return bytes
  }
  const vault = Object.create(FanoteVault.prototype)
  vault.options = {}
  vault.lastSnapshotAt = new Map()
  const directory = () => path.join(root, '.fanotes', 'history')
  const count = () => (fs.existsSync(directory()) ? fs.readdirSync(directory(), { recursive: true }).filter((name) => String(name).endsWith('.fanote-snapshot')).length : 0)
  // Thirty packs of a note being typed into (an idle pack, a sync pack, ...) cut one snapshot, not thirty.
  for (let index = 0; index < 30; index += 1) {
    const bytes = await make(`# Note\n\nversion ${index}\n`)
    await vault.snapshotPrevious(root, archivePath, bytes, store.core.openFanote(bytes).manifest)
  }
  assert.equal(count(), 1, 'one snapshot for thirty packs in a row')
  // A later pack (the pace is over) cuts the next one; a restart (no memory of the last one) reads the index.
  const index = fs.readdirSync(directory(), { recursive: true }).map(String).find((name) => name.endsWith('fanote-index.json'))
  const indexFile = path.join(directory(), index)
  const parsed = JSON.parse(fs.readFileSync(indexFile, 'utf8'))
  parsed.snapshots[0].at = new Date(Date.now() - 11 * 60_000).toISOString()
  fs.writeFileSync(indexFile, JSON.stringify(parsed))
  vault.lastSnapshotAt = new Map()
  const later = await make('# Note\n\nafter ten minutes\n')
  await vault.snapshotPrevious(root, archivePath, later, store.core.openFanote(later).manifest)
  assert.equal(count(), 2, 'a pack after the pace cuts the next snapshot')
  // A pull that is about to replace the archive keeps its version at once, whatever the pace says (and only once).
  const pulled = await make('# Note\n\nbefore the pull\n')
  fs.writeFileSync(archivePath, pulled)
  await vault.snapshotBeforeReplace(root, archivePath)
  assert.equal(count(), 3, 'a pull keeps the version it replaces')
  await vault.snapshotBeforeReplace(root, archivePath)
  assert.equal(count(), 3, 'the same version is not kept twice')
  // Forced snapshots (close, quit) pass the pace; the pace itself reports { paced: true }.
  const typed = await make('# Note\n\ntyped\n')
  assert.deepEqual(await vault.snapshotPrevious(root, archivePath, typed, store.core.openFanote(typed).manifest), { paced: true })
  await vault.snapshotPrevious(root, archivePath, typed, store.core.openFanote(typed).manifest, { force: true })
  assert.equal(count(), 4, 'a forced snapshot ignores the pace')
  fs.rmSync(root, { recursive: true, force: true })
  console.log('fanote history pace checks passed')
}

function liveTree() {
  const { createTreeScanCache } = require('../electron/tree-scan.cjs')
  let clock = 1000
  const cache = createTreeScanCache({ now: () => clock })
  const file = (name, relativePath, modifiedAt) => ({ name, relativePath, kind: 'file', extension: 'md', modifiedAt, size: 1 })
  const folder = (name, relativePath, children) => ({ name, relativePath, kind: 'folder', children })
  const tree = [folder('A', 'A', [file('x.md', 'A/x.md', '1'), folder('Sub', 'A/Sub', [file('d.md', 'A/Sub/d.md', '1')])]), file('top.md', 'top.md', '1')]
  const token = cache.begin()
  cache.setLive(token, '/v', tree)
  assert.equal(cache.liveTree('/v'), tree)
  assert.equal(cache.liveTree('/other'), null, 'another vault')
  // The watcher's folder pass: x.md changed, y.md arrived; the subfolder keeps its notes.
  assert.equal(cache.patchLive('/v', new Map([['A', [file('x.md', 'A/x.md', '2'), file('y.md', 'A/y.md', '1'), folder('Sub', 'A/Sub', [])]]])), true)
  assert.deepEqual(tree[0].children.map((entry) => `${entry.name}:${entry.modifiedAt ?? entry.children.length}`), ['x.md:2', 'y.md:1', 'Sub:1'])
  assert.equal(cache.patchLive('/v', new Map([['', [folder('A', 'A', []), file('top.md', 'top.md', '9')]]])), true)
  assert.equal(tree[1].modifiedAt, '9')
  // A folder that is not known (a structure change the full walk has to see) drops the live tree.
  assert.equal(cache.patchLive('/v', new Map([['A', [folder('Neu', 'A/Neu', [])]]])), false)
  assert.equal(cache.liveTree('/v'), null)
  cache.setLive(cache.begin(), '/v', tree)
  assert.notEqual(cache.liveTree('/v'), null)
  cache.bump()
  assert.equal(cache.liveTree('/v'), null, 'an own mutation drops it')
  cache.setLive(cache.begin(), '/v', tree)
  clock += 200_000
  assert.equal(cache.liveTree('/v'), null, 'and so does its age')
  console.log('live tree checks passed')
}

syncStateGc().then(liveTree).then(historyPace).then(coalescedWriter).then(pageStats).then(profileSwitch).catch((error) => { console.error(error); process.exit(1) })
