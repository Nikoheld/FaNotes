// Account statistics (src/lib/accountStats.ts, accountStatsStore.ts): one synced file per device, summed on every
// client. Synthetic data and temp dirs only. Run: node scripts/check-account-stats.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-account-stats-'))
let failures = 0
const test = async (name, body) => {
  try {
    await body()
    console.log(`ok - ${name}`)
  } catch (error) {
    failures += 1
    console.error(`not ok - ${name}\n${error?.stack ?? error}`)
  }
}

try {
  const stats = await server.ssrLoadModule('/src/lib/accountStats.ts')
  const { createAccountStatsStore } = await server.ssrLoadModule('/src/lib/accountStatsStore.ts')
  const { aggregateVault } = await server.ssrLoadModule('/src/lib/vaultStats.mjs')
  const pageStats = await server.ssrLoadModule('/src/lib/pageStats.ts')
  const {
    emptyAccountStats, recordAccountActivity, recordAccountMove, serializeAccountStats, parseAccountStats, mergeAccountStats,
    compactAccountStats, buildAccountBaseline, applyPendingAccountStats, ACCOUNT_STATS_MAX_NOTES, ACCOUNT_STATS_DAILY_DAYS, accountStatsPath,
    deviceOfAccountStatsPath,
  } = stats

  const at = (day, hour = 10) => new Date(`${day}T${String(hour).padStart(2, '0')}:00:00`)
  const roundTrip = (doc) => parseAccountStats(serializeAccountStats(doc), doc.device)

  await test('file name, format and a round trip that keeps unknown fields', () => {
    assert.equal(accountStatsPath('laptop01'), '.fanotes/stats/laptop01.json')
    assert.equal(deviceOfAccountStatsPath('.fanotes/stats/laptop01.json'), 'laptop01')
    assert.equal(deviceOfAccountStatsPath('.fanotes/stats/laptop01 (Konflikt Tablet 2026-12-02 10-00).json'), null)
    const doc = emptyAccountStats('laptop01', 'desktop', at('2026-12-01'))
    recordAccountActivity(doc, { path: 'Mathe/Algebra.md', dwellMs: 60_000, opened: true }, at('2026-12-01'))
    const raw = JSON.parse(serializeAccountStats(doc))
    raw.future = { keep: true }
    raw.days['2026-12-01'].x = 7
    const parsed = parseAccountStats(JSON.stringify(raw), 'laptop01')
    recordAccountActivity(parsed, { path: 'Mathe/Algebra.md', dwellMs: 1000 }, at('2026-12-01', 11))
    const again = JSON.parse(serializeAccountStats(parsed))
    assert.deepEqual(again.future, { keep: true }, 'a newer version\'s field survives a write')
    assert.equal(again.days['2026-12-01'].x, 7)
    assert.equal(again.days['2026-12-01'].t, 61_000)
    assert.equal(again.days['2026-12-01'].o, 1, 'opened once per note and day')
    assert.equal(serializeAccountStats(parsed), serializeAccountStats(roundTrip(parsed)), 'stable bytes: no needless upload')
  })

  await test('damaged, foreign and mismatched files are skipped, never fatal', () => {
    assert.equal(parseAccountStats('{"format":"fanotes-account-stats","v":1,"device":"abc', 'x'), null)
    assert.equal(parseAccountStats('null'), null)
    assert.equal(parseAccountStats(JSON.stringify({ format: 'other', v: 1, device: 'laptop01' })), null)
    assert.equal(parseAccountStats(JSON.stringify({ format: 'fanotes-account-stats', v: 1, device: 'laptop01' }), 'tablet01'), null, 'device must match its file name')
    const odd = parseAccountStats(JSON.stringify({ format: 'fanotes-account-stats', v: 1, device: 'laptop01', days: { 'not-a-day': { t: 5 }, '2026-12-01': { t: -4, w: 'x', s: 3 } }, notes: [], moves: [[1, 2]] }))
    assert.ok(odd)
    assert.deepEqual(Object.keys(odd.days), ['2026-12-01'])
    assert.equal(odd.days['2026-12-01'].t, undefined)
    assert.equal(odd.days['2026-12-01'].s, 3)
    const merged = mergeAccountStats([odd])
    assert.equal(merged.strokes, 3)
  })

  await test('the sum over several device files', () => {
    const laptop = emptyAccountStats('laptop01', 'desktop')
    const tablet = emptyAccountStats('tablet01', 'tablet')
    const phone = emptyAccountStats('phone001', 'phone')
    recordAccountActivity(laptop, { path: 'Mathe/Algebra.md', dwellMs: 10 * 60_000, wordsTyped: 40, opened: true }, at('2026-11-30'))
    recordAccountActivity(tablet, { path: 'Mathe/Algebra.md', dwellMs: 5 * 60_000, strokes: 12, penMs: 9000, opened: true }, at('2026-11-30'))
    recordAccountActivity(phone, { path: 'Deutsch/Gedicht.md', dwellMs: 2 * 60_000, opened: true }, at('2026-12-01'))
    const totals = mergeAccountStats([laptop, tablet, phone].map(roundTrip))
    assert.equal(totals.devices, 3)
    assert.equal(totals.dwellMs, 17 * 60_000)
    assert.equal(totals.wordsTyped, 40)
    assert.equal(totals.strokes, 12)
    assert.equal(totals.penMs, 9000)
    assert.equal(totals.notes['Mathe/Algebra.md'].t, 15 * 60_000)
    assert.equal(totals.opensByDay['2026-11-30'], 2, 'one per device that opened it')
    assert.deepEqual(totals.activeDays, ['2026-11-30', '2026-12-01'])
    const monday = at('2026-11-30').getDay()
    assert.equal(totals.byWeekday[monday], 15 * 60_000)
    const own = mergeAccountStats([roundTrip(laptop)])
    assert.equal(own.dwellMs, 10 * 60_000, 'this device only')
  })

  await test('renames and moves on one device carry the other devices\' entries; deletes keep the time', () => {
    const laptop = emptyAccountStats('laptop01', 'desktop')
    const tablet = emptyAccountStats('tablet01', 'tablet')
    recordAccountActivity(tablet, { path: 'Mathe/Alt.md', dwellMs: 30_000 }, at('2026-11-20'))
    recordAccountActivity(tablet, { path: 'Bio/Zelle.md', dwellMs: 20_000 }, at('2026-11-20'))
    recordAccountActivity(laptop, { path: 'Mathe/Alt.md', dwellMs: 10_000 }, at('2026-11-21'))
    recordAccountMove(laptop, 'Mathe/Alt.md', 'Mathe/Neu.md', at('2026-11-22'))
    recordAccountMove(laptop, 'Bio', 'Biologie', at('2026-11-22'))
    assert.ok(laptop.notes['Mathe/Neu.md'], 'own entries follow at once')
    const exists = new Set(['Mathe/Neu.md', 'Biologie/Zelle.md'])
    const totals = mergeAccountStats([laptop, tablet].map(roundTrip), { exists: (p) => exists.has(p) })
    assert.equal(totals.notes['Mathe/Neu.md'].t, 40_000)
    assert.equal(totals.notes['Biologie/Zelle.md'].t, 20_000, 'a folder move carries the notes inside')
    // A new note under the old name after the move: it takes the entry the tablet kept for that name, nothing counts twice.
    recordAccountActivity(tablet, { path: 'Mathe/Alt.md', dwellMs: 5000 }, at('2026-11-25'))
    exists.add('Mathe/Alt.md')
    const later = mergeAccountStats([laptop, tablet].map(roundTrip), { exists: (p) => exists.has(p) })
    assert.equal(later.notes['Mathe/Alt.md'].t + later.notes['Mathe/Neu.md'].t, 45_000)
    assert.equal(later.dwellMs, 65_000)
    // A note converted to another note format keeps its time.
    const converted = mergeAccountStats([roundTrip(tablet)], { exists: (p) => p === 'Bio/Zelle.fanote' })
    assert.equal(converted.notes['Bio/Zelle.fanote'].t, 20_000)
    // Deleted: still in the totals and under its folder.
    const deleted = mergeAccountStats([roundTrip(tablet)], { exists: () => false })
    assert.equal(deleted.dwellMs, 55_000)
    const vault = aggregateVault({ tree: [{ kind: 'folder', name: 'Mathe', relativePath: 'Mathe', children: [] }], account: deleted, now: at('2026-12-01') })
    assert.equal(vault.time.dwellMs, 55_000)
    assert.deepEqual(vault.time.bySubject.map((row) => [row.name, row.dwellMs]), [['Mathe', 35_000], ['Bio', 20_000]])
  })

  await test('size bound: old days fold into months, the note list is capped, totals stay', () => {
    const doc = emptyAccountStats('laptop01', 'desktop')
    const start = new Date(2022, 0, 1, 10)
    let expected = 0
    for (let index = 0; index < 1500; index += 1) {
      const when = new Date(start.getFullYear(), start.getMonth(), start.getDate() + index, 10)
      recordAccountActivity(doc, { path: `Fach${index % 9}/Notiz ${index}.md`, dwellMs: 60_000, strokes: 1, opened: true }, when)
      expected += 60_000
    }
    for (let index = 0; index < ACCOUNT_STATS_MAX_NOTES + 300; index += 1) recordAccountActivity(doc, { path: `Viele/N${index}.md`, dwellMs: 1000 }, new Date(2026, 1, 1, 10))
    expected += (ACCOUNT_STATS_MAX_NOTES + 300) * 1000
    const before = mergeAccountStats([roundTrip(doc)])
    compactAccountStats(doc, new Date(2026, 1, 10, 12))
    assert.ok(Object.keys(doc.days).length <= ACCOUNT_STATS_DAILY_DAYS + 1)
    assert.ok(Object.keys(doc.notes).length <= ACCOUNT_STATS_MAX_NOTES)
    const text = serializeAccountStats(doc)
    assert.ok(text.length < 400_000, `file is ${text.length} bytes`)
    const after = mergeAccountStats([parseAccountStats(text, 'laptop01')])
    assert.equal(after.dwellMs, expected)
    assert.equal(after.dwellMs, before.dwellMs)
    assert.deepEqual(after.byWeekday, before.byWeekday, 'months keep the weekday split')
    assert.deepEqual(after.activeDays, before.activeDays, 'months keep the active days (streaks)')
    assert.equal(after.strokes, 1500)
  })

  await test('baseline from page statistics: stamps and lineage keep inherited history from counting twice', () => {
    const record = (patch) => ({ ...pageStats.emptyPageStats(Date.parse('2026-10-01T10:00:00Z')), ...patch })
    const own = record({ dwellMs: 600_000, dwellByWeekday: [0, 600_000, 0, 0, 0, 0, 0], activeDays: ['2026-10-05', '2026-10-06'], typing: { ...pageStats.emptyTypingStats(), wordsTyped: 50 } })
    const laptopBase = buildAccountBaseline([{ path: 'Mathe/A.md', stats: own }], at('2026-12-01'))
    // The tablet inherited the same record with the note (same lineage) and added 2 minutes of its own before updating.
    const inherited = { ...own, dwellMs: 720_000, dwellByWeekday: [0, 720_000, 0, 0, 0, 0, 0] }
    const tabletBase = buildAccountBaseline([{ path: 'Mathe/A.md', stats: inherited }], at('2026-12-03'))
    const laptop = { ...emptyAccountStats('laptop01', 'desktop'), base: laptopBase }
    const tablet = { ...emptyAccountStats('tablet01', 'tablet'), base: tabletBase }
    const totals = mergeAccountStats([laptop, tablet].map(roundTrip))
    assert.equal(totals.dwellMs, 720_000, 'one copy of the shared history, the largest')
    assert.equal(totals.opensByDay['2026-10-05'], 1)
    // Independent history (another lineage) adds up.
    const other = record({ createdAt: '2026-09-01T10:00:00.000Z', firstOpenedAt: '2026-09-01T10:00:00.000Z', dwellMs: 60_000 })
    const tablet2 = { ...emptyAccountStats('tablet01', 'tablet'), base: buildAccountBaseline([{ path: 'Mathe/A.md', stats: inherited }, { path: 'Mathe/B.md', stats: other }], at('2026-12-03')) }
    assert.equal(mergeAccountStats([laptop, tablet2].map(roundTrip)).dwellMs, 780_000)
    // A record stamped when a device started booking it: only the part up to the stamp is history.
    const session = pageStats.openPageStats(pageStats.idlePageStatsSession(own), Date.parse('2026-12-01T10:00:00Z'))
    const ticked = pageStats.tickPageStats(pageStats.tickPageStats(session, Date.parse('2026-12-01T10:00:01Z'), true), Date.parse('2026-12-01T10:01:00Z'), true)
    const written = pageStats.parsePageStats(JSON.parse(JSON.stringify(pageStats.snapshotPageStats(ticked))))
    assert.equal(written.accounted.t, 600_000, 'the stamp travels with the record')
    assert.ok(written.dwellMs > 600_000)
    const newDevice = buildAccountBaseline([{ path: 'Mathe/A.md', stats: written }], at('2026-12-05'))
    assert.equal(newDevice.notes['Mathe/A.md'].t, 600_000)
    // A note created after a device started booking carries a zero stamp: a device that inherits it imports nothing.
    const fresh = pageStats.snapshotPageStats(pageStats.tickPageStats(pageStats.openPageStats(pageStats.emptyPageStats(Date.parse('2026-12-02T10:00:00Z')), Date.parse('2026-12-02T10:00:00Z')), Date.parse('2026-12-02T10:01:00Z'), true))
    assert.ok(fresh.dwellMs > 0)
    assert.equal(Object.keys(buildAccountBaseline([{ path: 'Neu.md', stats: fresh }]).notes).length, 0)
  })

  // ---------- the desktop store over a fake host (the real IPC writes the same text to the vault) ----------
  const fakeHost = (files, tree, pageStatsByPath) => ({
    async readAccountStats() { return [...files].map(([device, text]) => ({ device, text })) },
    async writeAccountStats(device, text) { files.set(device, text); return true },
    async getTree() { return tree },
    async readNotePageStats(p) { return pageStatsByPath[p] ?? null },
  })
  const tree = [{ kind: 'folder', name: 'Mathe', relativePath: 'Mathe', children: [{ kind: 'file', name: 'A.md', relativePath: 'Mathe/A.md' }, { kind: 'file', name: 'B.md', relativePath: 'Mathe/B.md' }] }]
  const legacy = { 'Mathe/A.md': { ...pageStats.emptyPageStats(Date.parse('2026-10-01T10:00:00Z')), dwellMs: 300_000, activeDays: ['2026-10-02'] } }

  await test('migration: once, idempotent, and run again (reinstall with the same id) adds nothing', async () => {
    const files = new Map()
    let clock = at('2026-12-01').getTime()
    const make = () => createAccountStatsStore({ host: () => fakeHost(files, tree, legacy), device: 'laptop01', now: () => clock, flushDelayMs: 60_000 })
    const store = make()
    store.setVault('/vault')
    store.setCanCreate(true)
    await store.migrate()
    const first = mergeAccountStats([parseAccountStats(files.get('laptop01'), 'laptop01')])
    assert.equal(first.dwellMs, 300_000)
    await store.migrate()
    const second = make()
    second.setVault('/vault')
    second.setCanCreate(true)
    await second.migrate()
    await second.flush()
    const again = mergeAccountStats([parseAccountStats(files.get('laptop01'), 'laptop01')])
    assert.equal(again.dwellMs, 300_000, 'run twice -> same totals')
    // Activity after the import is added on top, once.
    second.record({ path: 'Mathe/A.md', dwellMs: 60_000, opened: true })
    clock += 1000
    await second.flush()
    await second.flush()
    assert.equal(mergeAccountStats([parseAccountStats(files.get('laptop01'), 'laptop01')]).dwellMs, 360_000)
    // Reinstalled with a new id and the old file still in the account: the same history is not added twice.
    const reinstall = createAccountStatsStore({ host: () => fakeHost(files, tree, legacy), device: 'laptop02', now: () => clock })
    reinstall.setVault('/vault')
    reinstall.setCanCreate(true)
    await reinstall.migrate()
    const both = (await reinstall.snapshot()).docs
    assert.equal(both.length, 2)
    assert.equal(mergeAccountStats(both).dwellMs, 360_000)
  })

  await test('signed in: no own file is created before the first sync cycle, activity is kept and written after', async () => {
    const files = new Map()
    const store = createAccountStatsStore({ host: () => fakeHost(files, tree, {}), device: 'tablet01', flushDelayMs: 60_000 })
    store.setVault('/vault')
    store.record({ path: 'Mathe/B.md', dwellMs: 45_000, opened: true })
    await store.flush()
    assert.equal(files.size, 0, 'waits: the account may already hold this device\'s file')
    assert.equal(mergeAccountStats((await store.snapshot()).docs).dwellMs, 45_000, 'the page still shows it')
    // The first cycle brings this device's earlier file back from the account.
    const earlier = emptyAccountStats('tablet01', 'desktop')
    recordAccountActivity(earlier, { path: 'Mathe/B.md', dwellMs: 15_000 }, at('2026-11-01'))
    files.set('tablet01', serializeAccountStats(earlier))
    store.setCanCreate(true)
    await store.flush()
    assert.equal(mergeAccountStats([parseAccountStats(files.get('tablet01'), 'tablet01')]).dwellMs, 60_000, 'continued, not replaced')
  })

  await test('a vault switch drops nothing into the wrong vault', async () => {
    const vaults = { a: new Map(), b: new Map() }
    let current = 'a'
    const store = createAccountStatsStore({ host: () => fakeHost(vaults[current], tree, {}), device: 'laptop01', flushDelayMs: 60_000 })
    store.setVault('/a')
    store.setCanCreate(true)
    store.record({ path: 'Mathe/A.md', dwellMs: 10_000 })
    await store.flush()
    store.record({ path: 'Mathe/A.md', dwellMs: 99_000 })
    current = 'b'
    store.setVault('/b')
    store.setCanCreate(true)
    await store.flush()
    assert.equal(vaults.b.size, 0)
    assert.equal(mergeAccountStats([parseAccountStats(vaults.a.get('laptop01'))]).dwellMs, 10_000)
  })

  await test('page-stats sessions report activity deltas only', () => {
    const before = pageStats.openPageStats(pageStats.emptyPageStats(0), 0)
    const after = pageStats.recordEditActivity(pageStats.tickPageStats(pageStats.tickPageStats(before, 1000, true), 61_000, true), { kind: 'type', inserted: 3, deleted: 0, wordsCompleted: 1, lineBreaks: 0 }, 61_500)
    assert.deepEqual(stats.pageStatsActivity(before, after), { dwellMs: 61_000, typingMs: 0, wordsTyped: 1, strokes: 0, penMs: 0 })
    assert.deepEqual(stats.pageStatsActivity(after, before), { dwellMs: 0, typingMs: 0, wordsTyped: 0, strokes: 0, penMs: 0 })
  })

  await test('pending activity applied twice over a failed write is still counted once', async () => {
    const files = new Map()
    let fail = true
    const host = fakeHost(files, tree, {})
    const flaky = { ...host, async writeAccountStats(device, text) { if (fail) throw new Error('disk full'); return host.writeAccountStats(device, text) } }
    const store = createAccountStatsStore({ host: () => flaky, device: 'laptop01', flushDelayMs: 60_000 })
    store.setVault('/v')
    store.setCanCreate(true)
    store.record({ path: 'Mathe/A.md', dwellMs: 1000, opened: true })
    await store.flush()
    store.record({ path: 'Mathe/A.md', dwellMs: 2000 })
    fail = false
    await store.flush()
    const doc = parseAccountStats(files.get('laptop01'))
    assert.equal(mergeAccountStats([doc]).dwellMs, 3000)
    assert.equal(Object.values(doc.days)[0].o, 1)
    applyPendingAccountStats(doc, emptyAccountStats('laptop01', 'desktop'))
    assert.equal(mergeAccountStats([doc]).dwellMs, 3000)
  })
} finally {
  await server.close()
  fs.rmSync(temporary, { recursive: true, force: true })
}

if (failures) {
  console.error(`${failures} account statistics check(s) failed`)
  process.exit(1)
}
console.log('account statistics checks passed')
