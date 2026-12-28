// .fanote working copies (electron/fanote-sessions.cjs, docs/FANOTE_FORMAT.md section 7): open, edit, pack,
// deterministic bytes, no rewrite without change, verified atomic writes, preview state, crash recovery, merges with
// an archive that changed on disk, conflict copies, a deleted archive, and a 50 MB PDF note (timing + memory).
// Data-loss review #1: kept working copies are never wiped, partly failed deletes (injected EBUSY/EPERM) never strip
// entries, `.tmp` entries survive, worksheets survive the idle close, case-insensitive paths, concurrent recovery, the
// bounded quit pack and moved vaults.
// Synthetic data in temp directories only.
// Run: node scripts/check-fanote-sessions.mjs [--big]   (--big adds the 50 MB measurement)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import fsp from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'

const require = createRequire(import.meta.url)
const store = require('../electron/fanote-store.cjs')
const { FanoteSessions, sessionIdFor } = require('../electron/fanote-sessions.cjs')
const { core } = store

const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}
const utf8 = (text) => new TextEncoder().encode(text)
const text = (bytes) => new TextDecoder().decode(bytes)
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const scratch = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), 'fanote-sessions-'))
let counter = 0
const fresh = async () => {
  counter += 1
  const dir = path.join(scratch, `case-${counter}`)
  await fsp.mkdir(path.join(dir, 'vault'), { recursive: true })
  return { vault: path.join(dir, 'vault'), work: path.join(dir, 'work') }
}
const GENERATOR = { app: 'FaNotes', version: 'test', platform: 'linux' }
const makeArchive = async (target, { kind = 'markdown', entries, preview = null }) => {
  const all = new Map(Object.entries(entries))
  if (preview) all.set('preview.pdf', preview.bytes)
  const { bytes } = await core.writeFanote({
    kind, title: path.basename(target, '.fanote'), created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z',
    generator: GENERATOR, entries: all, preview: preview ? preview.input : null,
  })
  await fsp.writeFile(target, bytes)
  return bytes
}
const manager = (work, extra = {}) => new FanoteSessions({ workRoot: work, appVersion: 'test', deviceName: 'Testgerät', timings: { tickMs: 1_000_000 }, ...extra })
const readArchive = async (file) => (await store.readFanoteFile(file)).archive
const { FanoteVault } = require('../electron/fanote-mount.cjs')

await test('open extracts every entry; an edit packs into a verified archive; unchanged content is not rewritten', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Zelle.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('# Zelle\n'), 'note.famd': utf8('{"v":1}') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), '# Zelle\n')
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'preview.pdf')).catch(() => utf8(''))), '')
  // First pack of an archive without preview adds the placeholder (the format always carries preview.pdf).
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), '# Zelle\n\nMembran\n')
  assert.equal(await sessions.markEdited(file), true)
  const packed = await sessions.pack(file)
  assert.equal(packed.written, true)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.md'), '# Zelle\n\nMembran\n')
  assert.ok(archive.has('preview.pdf'))
  assert.equal(archive.manifest.preview.source, store.PLACEHOLDER_PREVIEW_SOURCE)
  assert.equal(archive.manifest.preview.stale, true)
  const before = await fsp.readFile(file)
  const again = await sessions.pack(file)
  assert.equal(again.written, false)
  assert.deepEqual(await fsp.readFile(file), before)
  assert.equal(session.dirty, false)
  sessions.stop()
})

await test('same content gives byte-identical archives (deterministic writer through the session)', async () => {
  const { vault, work } = await fresh()
  const a = path.join(vault, 'A.fanote')
  const b = path.join(vault, 'B.fanote')
  await makeArchive(a, { entries: { 'note.md': utf8('x') } })
  await makeArchive(b, { entries: { 'note.md': utf8('x') } })
  const sessions = manager(work, { now: () => Date.parse('2026-02-02T10:00:00.000Z') })
  for (const file of [a, b]) {
    const session = await sessions.open(file)
    await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'same text')
    await sessions.markEdited(file)
    await sessions.pack(file)
  }
  const [left, right] = [await readArchive(a), await readArchive(b)]
  assert.equal(left.manifest.contentHash, right.manifest.contentHash)
  // Titles differ (file names), so compare the entries' bytes rather than the archives.
  assert.equal(await left.readText('note.md'), await right.readText('note.md'))
  sessions.stop()
})

await test('a fresh preview marks it current; a later edit keeps the bytes and marks it stale', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'P.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('eins') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  const pdf = utf8('%PDF-1.4 fake preview')
  const hash = (await readArchive(file)).manifest.contentHash
  const result = await sessions.pack(file, { preview: pdf, previewFor: hash })
  assert.equal(result.written, true)
  let archive = await readArchive(file)
  assert.equal(archive.manifest.preview.source, archive.manifest.contentHash)
  assert.equal(archive.manifest.preview.stale, false)
  assert.equal(text(await archive.read('preview.pdf')), '%PDF-1.4 fake preview')
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'zwei')
  await sessions.markEdited(file)
  await sessions.pack(file)
  archive = await readArchive(file)
  assert.equal(archive.manifest.preview.source, hash)
  assert.equal(archive.manifest.preview.stale, true)
  assert.equal(text(await archive.read('preview.pdf')), '%PDF-1.4 fake preview')
  // A preview rendered for older content is never attached to newer content.
  const stale = await sessions.pack(file, { preview: utf8('%PDF old'), previewFor: hash })
  assert.equal(stale.written, false)
  sessions.stop()
})

await test('crash recovery: an unpacked edit survives a crash and is packed at the next start', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Crash.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('alt') } })
  const first = manager(work)
  const session = await first.open(file)
  await fsp.writeFile(first.entryPath(session, 'note.md'), 'neu, nie gepackt')
  // No markEdited, no pack: the process dies here.
  first.stop()
  const second = manager(work)
  const recovered = await second.recoverAll()
  assert.equal(recovered.length, 1)
  assert.equal(recovered[0].action, 'packed')
  assert.equal(await (await readArchive(file)).readText('note.md'), 'neu, nie gepackt')
  assert.equal(await fsp.readdir(work).then((names) => names.length), 0)
  second.stop()
})

await test('crash recovery: a clean leftover session is removed; an unreadable one is kept', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Clean.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('x') } })
  const first = manager(work)
  await first.open(file)
  first.stop()
  await fsp.mkdir(path.join(work, 'f'.repeat(24)), { recursive: true })
  await fsp.writeFile(path.join(work, 'f'.repeat(24), 'session.json'), '{broken')
  const second = manager(work)
  const actions = (await second.recoverAll()).map((item) => item.action).sort()
  assert.deepEqual(actions, ['kept-unreadable', 'removed-clean'])
  assert.ok(await fsp.lstat(path.join(work, 'f'.repeat(24))).then(() => true, () => false))
  second.stop()
})

await test('a kill in the middle of a pack leaves the old archive intact and the edit recoverable', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Kill.fanote')
  const original = await makeArchive(file, { entries: { 'note.md': utf8('vorher') } })
  const script = `
    const { FanoteSessions } = require(${JSON.stringify(path.resolve('electron/fanote-sessions.cjs'))})
    const store = require(${JSON.stringify(path.resolve('electron/fanote-store.cjs'))})
    const fs = require('node:fs/promises')
    const real = store.writeFanoteFile
    store.writeFanoteFile = async () => { process.kill(process.pid, 'SIGKILL') }
    ;(async () => {
      const sessions = new FanoteSessions({ workRoot: ${JSON.stringify(work)}, appVersion: 't', timings: { tickMs: 1e9 } })
      const session = await sessions.open(${JSON.stringify(file)})
      await fs.writeFile(sessions.entryPath(session, 'note.md'), 'nachher')
      await sessions.markEdited(${JSON.stringify(file)})
      await sessions.pack(${JSON.stringify(file)})
    })()
  `
  const run = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8' })
  assert.equal(run.signal, 'SIGKILL', run.stderr)
  assert.deepEqual(new Uint8Array(await fsp.readFile(file)), original)
  const sessions = manager(work)
  const recovered = await sessions.recoverAll()
  assert.equal(recovered[0].action, 'packed')
  assert.equal(await (await readArchive(file)).readText('note.md'), 'nachher')
  sessions.stop()
})

await test('the archive changed on disk: a clean session reloads, a dirty one merges entry-wise', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Merge.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('text'), 'note.famd': utf8('ink-1') } })
  const reloaded = []
  const sessions = manager(work, { onReloaded: (info) => reloaded.push(info) })
  const session = await sessions.open(file)
  await makeArchive(file, { entries: { 'note.md': utf8('text von Gerät B'), 'note.famd': utf8('ink-1') } })
  assert.equal((await sessions.archiveChanged(file)).action, 'reloaded')
  assert.equal(reloaded.length, 1)
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), 'text von Gerät B')
  // Now a local ink edit while the other device changes the text again.
  await fsp.writeFile(sessions.entryPath(session, 'note.famd'), 'ink-2 lokal')
  await sessions.markEdited(file)
  await makeArchive(file, { entries: { 'note.md': utf8('text v3'), 'note.famd': utf8('ink-1') } })
  assert.equal((await sessions.archiveChanged(file)).action, 'pending')
  const packed = await sessions.pack(file)
  assert.equal(packed.written, true)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.md'), 'text v3')
  assert.equal(await archive.readText('note.famd'), 'ink-2 lokal')
  // The working copy now holds the merged text too.
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), 'text v3')
  assert.equal(session.dirty, false)
  sessions.stop()
})

await test('an archive replaced without any watcher event: the tick reloads a clean copy and names the companion', async () => {
  // Release beta.5: the window fetched the tree right after a sync wrote the archive, the watcher took that tree as
  // its baseline and never reported the change. The open PDF kept showing the old boxes.
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Blatt.fanote')
  await makeArchive(file, { kind: 'pdf', entries: { 'document.pdf': utf8('%PDF-1.4 a'), 'note.famd': utf8('boxes-1') } })
  const reloaded = []
  const sessions = manager(work, { onReloaded: (info) => reloaded.push(info) })
  const session = await sessions.open(file)
  assert.equal((await sessions.archiveChanged(file)).action, 'none', 'an untouched archive is not reloaded')
  const replacement = `${file}.sync`
  await makeArchive(replacement, { kind: 'pdf', entries: { 'document.pdf': utf8('%PDF-1.4 a'), 'note.famd': utf8('boxes-2 von Gerät B') } })
  await fsp.rename(replacement, file)
  await sessions.tick()
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.famd'))), 'boxes-2 von Gerät B')
  assert.equal(reloaded.length, 1)
  assert.equal(reloaded[0].kind, 'pdf')
  assert.deepEqual([...reloaded[0].entries].sort(), ['document.pdf', 'note.famd'])
  // Nothing changed since: the next ticks only look (no second reload).
  await sessions.tick()
  assert.equal(reloaded.length, 1)
  // A dirty copy is never replaced by the tick; its next pack merges.
  await fsp.writeFile(sessions.entryPath(session, 'document.pdf'), '%PDF-1.4 lokal')
  await sessions.markEdited(file)
  await makeArchive(replacement, { kind: 'pdf', entries: { 'document.pdf': utf8('%PDF-1.4 a'), 'note.famd': utf8('boxes-3') } })
  await fsp.rename(replacement, file)
  session.lastEditAt = Date.now()
  await sessions.tick()
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'document.pdf'))), '%PDF-1.4 lokal')
  assert.equal(reloaded.length, 1)
  const packed = await sessions.pack(file)
  assert.equal(packed.written, true)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.famd'), 'boxes-3')
  assert.equal(await archive.readText('document.pdf'), '%PDF-1.4 lokal')
  sessions.stop()
})

await test('both sides changed the same entry: both versions are kept (conflict copy), nothing is dropped', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Konflikt.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('basis') } })
  const conflicts = []
  const sessions = manager(work, { onConflict: (info) => conflicts.push(info) })
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'lokal')
  await sessions.markEdited(file)
  await makeArchive(file, { entries: { 'note.md': utf8('remote') } })
  const result = await sessions.pack(file)
  assert.ok(result.conflictPath, 'conflict copy path')
  assert.match(path.basename(result.conflictPath), /^Konflikt \(Konflikt Testgerät \d{4}-\d{2}-\d{2} \d{2}-\d{2}\)\.fanote$/u)
  assert.equal(await (await readArchive(result.conflictPath)).readText('note.md'), 'lokal')
  assert.equal(await (await readArchive(file)).readText('note.md'), 'remote')
  assert.equal(text(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.md'))), 'remote')
  assert.equal(conflicts.length, 1)
  assert.match((await store.peekFanote(result.conflictPath)).writtenBack, /^[0-9a-f]{16}$/u)
  assert.equal((await store.peekFanote(file)).writtenBack, undefined)
  sessions.stop()
})

await test('an edit typed while a pack writes is not overwritten by the entry taken from the archive', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Tippen.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('basis'), 'extra.md': utf8('eins') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'extra.md'), 'lokal geaendert')
  await sessions.markEdited(file)
  // Sync replaced the archive: note.md changed remotely, the working copy's note.md still is the merge base.
  await makeArchive(file, { entries: { 'note.md': utf8('remote neu'), 'extra.md': utf8('eins') } })
  const realWrite = store.writeFanoteFile
  store.writeFanoteFile = async (...args) => {
    // The editor writes note.md while the archive is being written.
    await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'getippt waehrend des Packens')
    return realWrite(...args)
  }
  try {
    const packed = await sessions.pack(file)
    assert.equal(packed.written, true)
  } finally {
    store.writeFanoteFile = realWrite
  }
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), 'getippt waehrend des Packens', 'the typed text stays in the working copy')
  assert.equal(session.dirty, true, 'the session stays dirty so the edit is packed next')
  const next = await sessions.pack(file)
  assert.equal(next.written, true)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.md'), 'getippt waehrend des Packens', 'the typed text reaches the archive')
  assert.equal(await archive.readText('extra.md'), 'lokal geaendert', 'the other local edit is kept')
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), 'getippt waehrend des Packens')
  const copies = (await fsp.readdir(vault)).filter((name) => name.includes('Konflikt'))
  assert.equal(copies.length, 1, 'the text of the other device, which the typed text replaced, is kept beside it')
  assert.equal(await (await readArchive(path.join(vault, copies[0]))).readText('note.md'), 'remote neu')
  sessions.stop()
})

await test('without a concurrent edit the entry taken from the archive still reaches the working copy', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Remote.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('basis'), 'extra.md': utf8('eins') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'extra.md'), 'lokal geaendert')
  await sessions.markEdited(file)
  await makeArchive(file, { entries: { 'note.md': utf8('remote neu'), 'extra.md': utf8('eins') } })
  await sessions.pack(file)
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), 'remote neu')
  assert.equal(session.dirty, false)
  sessions.stop()
})

const famdModule = require('../electron/famd.cjs')
const famdWith = (markdown, stats, ink = { strokes: [{ id: 'a' }], sourceWidth: 100, sourceHeight: 100 }) => famdModule.serializeFamd(markdown, { updatedAt: `2026-12-07T08:${String(stats.opens % 60).padStart(2, '0')}:00.000Z`, ink, pageStats: { version: 1, createdAt: '2026-12-01T08:00:00.000Z', modifiedAt: '2026-12-07T08:00:00.000Z', firstOpenedAt: '2026-12-01T08:00:00.000Z', lastOpenedAt: '2026-12-07T08:00:00.000Z', lastClosedAt: null, lastSavedAt: null, openCount: stats.opens, saveCount: 0, dwellMs: stats.opens * 1000, focusMs: 0, longestSessionMs: 0, lastSessionMs: 0, activeDays: [], opensByHour: Array.from({ length: 24 }, () => 0) } }, 'v2')

await test('opening and closing a note (statistics only) never rewrites the archive and never conflicts', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Statistik.fanote')
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Skizze\n', { opens: 1 })) } })
  const conflicts = []
  const sessions = manager(work, { onConflict: (info) => conflicts.push(info) })
  // The first pack adds the placeholder preview a hand-made archive lacks; from then on a visit writes nothing.
  await sessions.open(file)
  await sessions.pack(file, { force: true })
  const before = await store.readFanoteFile(file)
  for (let round = 2; round < 8; round += 1) {
    const session = await sessions.open(file)
    await fsp.writeFile(sessions.entryPath(session, 'note.famd'), famdWith('# Skizze\n', { opens: round }))
    await sessions.markEdited(file)
    const result = await sessions.pack(file)
    assert.equal(result.written, false, `round ${round}: nothing to write`)
  }
  assert.equal((await store.readFanoteFile(file)).sha256, before.sha256, 'the archive is byte-identical')
  assert.equal(conflicts.length, 0)
  sessions.stop()
})

await test('statistics here, a real edit from sync there: the edit wins without a conflict copy', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Stat-Edit.fanote')
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Skizze\n', { opens: 1 })) } })
  const conflicts = []
  const sessions = manager(work, { onConflict: (info) => conflicts.push(info) })
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.famd'), famdWith('# Skizze\n', { opens: 2 }))
  await sessions.markEdited(file)
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Skizze\n\nneu von Gerät B\n', { opens: 5 })) } })
  const result = await sessions.pack(file)
  assert.equal(result.conflictPath, undefined, 'no conflict copy')
  assert.match(text(await (await readArchive(file)).read('note.famd')), /neu von Gerät B/u)
  assert.equal(conflicts.length, 0)
  sessions.stop()
})

await test('the same note with other statistics on both sides: no conflict copy; a real edit on both sides still keeps both', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Stat-Stat.fanote')
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Skizze\n', { opens: 1 })) } })
  const conflicts = []
  const sessions = manager(work, { onConflict: (info) => conflicts.push(info) })
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.famd'), famdWith('# Skizze\n', { opens: 2 }))
  await sessions.markEdited(file)
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Skizze\n', { opens: 9 })) } })
  const result = await sessions.pack(file)
  assert.equal(result.conflictPath, undefined)
  assert.equal(conflicts.length, 0)
  // Now a real edit here and a different real edit there.
  await fsp.writeFile(sessions.entryPath(session, 'note.famd'), famdWith('# Skizze\n\nlokal\n', { opens: 3 }))
  await sessions.markEdited(file)
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Skizze\n\nremote\n', { opens: 10 })) } })
  const clash = await sessions.pack(file)
  assert.ok(clash.conflictPath, 'a real concurrent edit keeps both versions')
  assert.equal(conflicts.length, 1)
  assert.match(text(await (await readArchive(clash.conflictPath)).read('note.famd')), /lokal/u)
  assert.match(text(await (await readArchive(file)).read('note.famd')), /remote/u)
  sessions.stop()
})

await test('an archive deleted on disk: a dirty session writes it back, a clean one closes', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Weg.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('a') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'b')
  await sessions.markEdited(file)
  await fsp.rm(file)
  assert.equal((await sessions.archiveChanged(file)).action, 'pending')
  assert.equal((await sessions.pack(file)).written, true)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'b')
  // Written back: marked, and the mark stays with the next saves. Gone and written back again: another mark.
  const mark = (await store.peekFanote(file)).writtenBack
  assert.match(mark, /^[0-9a-f]{16}$/u)
  await fsp.writeFile(sessions.entryPath(sessions.get(file), 'note.md'), 'c')
  await sessions.markEdited(file)
  assert.equal((await sessions.pack(file)).written, true)
  assert.equal((await store.peekFanote(file)).writtenBack, mark)
  await fsp.writeFile(sessions.entryPath(sessions.get(file), 'note.md'), 'd')
  await sessions.markEdited(file)
  await fsp.rm(file)
  assert.equal((await sessions.pack(file)).written, true)
  assert.notEqual((await store.peekFanote(file)).writtenBack, mark)
  await fsp.rm(file)
  assert.equal((await sessions.archiveChanged(file)).action, 'closed')
  assert.equal(sessions.get(file), null)
  sessions.stop()
})

await test('the previous archive goes to the history hook before it is replaced', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Hist.fanote')
  const first = await makeArchive(file, { entries: { 'note.md': utf8('v1') } })
  const snapshots = []
  const sessions = manager(work, { snapshotPrevious: async (archivePath, bytes, manifest) => { snapshots.push({ archivePath, sha: sha(bytes), kind: manifest.kind }) } })
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'v2')
  await sessions.markEdited(file)
  await sessions.pack(file)
  assert.deepEqual(snapshots, [{ archivePath: file, sha: sha(first), kind: 'markdown' }])
  sessions.stop()
})

await test('paced history: idle packs may skip a restore point, closing, quitting and a pull keep one', async () => {
  const { vault, work } = await fresh()
  const kept = []
  let lastAt = 0
  // Same contract as FanoteVault.snapshotPrevious: at most one per pace unless forced; a skipped one reports { paced: true }.
  const hook = async (archivePath, bytes, manifest, options = {}) => {
    if (!options.force && Date.now() - lastAt < 600_000 && lastAt) return { paced: true }
    lastAt = Date.now()
    kept.push({ sha: sha(bytes), forced: options.force === true })
  }
  const edit = async (sessions, file, text, reason) => {
    const session = sessions.get(file)
    await fsp.writeFile(sessions.entryPath(session, 'note.md'), text)
    await sessions.markEdited(file)
    return sessions.pack(file, { reason })
  }
  // Close: three idle packs cut one snapshot; closing keeps the version the last idle pack wrote.
  const closeFile = path.join(vault, 'Close.fanote')
  await makeArchive(closeFile, { entries: { 'note.md': utf8('v0') } })
  let sessions = manager(work, { snapshotPrevious: hook })
  await sessions.open(closeFile)
  for (const text of ['v1', 'v2', 'v3']) await edit(sessions, closeFile, text, 'idle')
  assert.equal(kept.length, 1, 'the pace cut one snapshot for three idle packs')
  const onDisk = sha(await fsp.readFile(closeFile))
  const closed = await sessions.close(closeFile)
  assert.equal(closed.closed, true)
  assert.equal(kept.length, 2, 'closing the note kept its newest version')
  assert.equal(kept[1].sha, onDisk)
  assert.equal(kept[1].forced, true)
  // Quit: the same through packAll.
  const quitFile = path.join(vault, 'Quit.fanote')
  await makeArchive(quitFile, { entries: { 'note.md': utf8('q0') } })
  lastAt = 0
  kept.length = 0
  await sessions.open(quitFile)
  for (const text of ['q1', 'q2']) await edit(sessions, quitFile, text, 'idle')
  assert.equal(kept.length, 1)
  await sessions.packAll({ reason: 'quit' })
  assert.equal(kept.length, 2, 'quitting kept the newest version')
  assert.equal(kept[1].sha, sha(await fsp.readFile(quitFile)))
  // Edits that are still dirty at quit are packed with a forced snapshot of the version they replace.
  const dirtyFile = path.join(vault, 'Dirty.fanote')
  await makeArchive(dirtyFile, { entries: { 'note.md': utf8('d0') } })
  lastAt = Date.now()
  kept.length = 0
  await sessions.open(dirtyFile)
  const dirtySession = sessions.get(dirtyFile)
  await fsp.writeFile(sessions.entryPath(dirtySession, 'note.md'), 'd1')
  await sessions.markEdited(dirtyFile)
  await sessions.packAll({ reason: 'quit' })
  assert.equal(kept.length, 1)
  assert.equal(kept[0].forced, true)
  // Unchanged notes cost nothing: closing a note that never changed keeps no snapshot.
  const calm = path.join(vault, 'Calm.fanote')
  await makeArchive(calm, { entries: { 'note.md': utf8('c') } })
  kept.length = 0
  await sessions.open(calm)
  await sessions.close(calm)
  assert.equal(kept.length, 0)
  sessions.stop()
})

await test('idle timer: a dirty session packs after the idle pause; close packs and removes the working copy', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Idle.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('a') } })
  let clock = 1_000_000
  const sessions = manager(work, { now: () => clock })
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'b')
  await sessions.tick()
  assert.equal(session.dirty, true)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'a')
  clock += 10_001
  await sessions.tick()
  assert.equal(await (await readArchive(file)).readText('note.md'), 'b')
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'c')
  assert.equal((await sessions.close(file)).closed, true)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'c')
  assert.equal(await fsp.lstat(session.directory).then(() => true, () => false), false)
  sessions.stop()
})

await test('vault mount: logical paths resolve into the working copy; sync hooks pack settled edits and reload pulled archives', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Bio', 'Zelle.fanote')
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await makeArchive(file, { entries: { 'note.md': utf8('# Zelle\n') } })
  let clock = 1_000_000
  const mount = new FanoteVault({ userDataDir: work, appVersion: 'test', deviceName: () => 'Testgerät', now: () => clock, timings: { tickMs: 1_000_000 } })
  const resolveArchive = async (relative) => {
    const target = path.join(vault, ...relative.split('/'))
    const info = await fsp.lstat(target)
    if (!info.isFile()) throw Object.assign(new Error('not a file'), { code: 'ENOENT' })
    return { root: vault, target, relativePath: relative }
  }
  const mapped = await mount.resolve('Bio/Zelle.md', resolveArchive)
  assert.equal(mapped.entry, 'note.md')
  assert.ok(mount.isWorkPath(mapped.target) && !mapped.target.startsWith(vault))
  assert.equal(text(await fsp.readFile(mapped.target)), '# Zelle\n')
  assert.equal(await mount.resolve('Bio/Zelle.pdf', resolveArchive).catch(() => null), null, 'a markdown archive is not a PDF note')
  // An editor save: under the session lock, then marked dirty.
  clock += 10
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Zelle\n\nKern\n'))
  // Before a sync scan only settled edits are packed.
  assert.deepEqual(await mount.packSettled(vault, 2_000), [])
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Zelle\n')
  clock += 2_500
  const settled = await mount.packSettled(vault, 2_000)
  assert.equal(settled.length, 1)
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Zelle\n\nKern\n')
  // Someone who writes by hand without a pause is synced too: a copy with edits older than 10 s is packed though it was
  // just edited. Typed text (no third argument) waits for its pause.
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Zelle\n\nKern, 1\n'))
  clock += 9_000
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Zelle\n\nKern, 12\n'))
  assert.deepEqual(await mount.packSettled(vault, 2_000, 10_000), [])
  clock += 1_500
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Zelle\n\nKern\n\n\n'))
  assert.deepEqual(await mount.packSettled(vault, 2_000), [])
  assert.equal((await mount.packSettled(vault, 2_000, 10_000)).length, 1)
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Zelle\n\nKern\n\n\n')
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Zelle\n\nKern\n'))
  clock += 2_500
  await mount.packSettled(vault, 2_000)
  // The sync wrote a newer archive: the clean working copy reloads at once.
  await new Promise((resolve) => setTimeout(resolve, 20))
  await makeArchive(file, { entries: { 'note.md': utf8('# Zelle\n\nKern und Membran\n') } })
  assert.equal((await mount.archiveChanged(vault, file)).action, 'reloaded')
  assert.equal(text(await fsp.readFile(mapped.target)), '# Zelle\n\nKern und Membran\n')
  // The sync removed it: the clean session closes; nothing is written back.
  await fsp.rm(file)
  assert.equal((await mount.archiveChanged(vault, file)).action, 'closed')
  assert.equal(existsSync(file), false)
  mount.stop()
})

await test('page statistics saved beside a stroke are no edit: the next sync takes the stroke along, not the idle pack 12 s later', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Heft.fanote')
  await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8('{"strokes":0}') } })
  let clock = 1_000_000
  const mount = new FanoteVault({ userDataDir: work, appVersion: 'test', deviceName: () => 'Testgerät', now: () => clock, timings: { tickMs: 1_000_000 } })
  const { target } = await mount.resolve('Heft.famd', async (relativePath) => ({ root: vault, target: path.join(vault, relativePath), relativePath }))
  const save = (content, options) => mount.guardWrite(target, () => fsp.writeFile(target, content), options)
  const held = async () => (await readArchive(file)).readText('note.famd')
  // The pen rests, its save starts the sync 3 s later (inkPace.ts). The app saves the statistics of the open note every
  // 90 s, whatever the user does: here 2 s after the stroke.
  await save('{"strokes":1}')
  clock += 2_000
  await save('{"strokes":1,"seconds":90}', { statisticsOnly: true })
  await save('{"strokes":1,"seconds":90,"visits":1}', { statisticsOnly: true })
  clock += 1_000
  assert.equal((await mount.packSettled(vault, 2_000, 10_000)).length, 1, 'the stroke goes with this sync')
  assert.equal(await held(), '{"strokes":1,"seconds":90,"visits":1}')
  // The other way round, a stroke right after the statistics is an edit and waits for its own pause.
  clock += 60_000
  await save('{"strokes":1,"seconds":180}', { statisticsOnly: true })
  clock += 1_900
  await save('{"strokes":2,"seconds":180}')
  clock += 1_000
  assert.deepEqual(await mount.packSettled(vault, 2_000, 10_000), [], 'not in the middle of writing')
  clock += 1_000
  assert.equal((await mount.packSettled(vault, 2_000, 10_000)).length, 1)
  assert.equal(await held(), '{"strokes":2,"seconds":180}')
  // On a copy without edits the statistics are the first change, with a time of their own.
  await save('{"strokes":2,"seconds":270}', { statisticsOnly: true })
  clock += 1_000
  assert.deepEqual(await mount.packSettled(vault, 2_000, 10_000), [])
  mount.stop()
  // The way from the window to here: only the save nobody typed says so, and it does not count as typing either.
  const app = await fsp.readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
  const main = await fsp.readFile(new URL('../electron/main.cjs', import.meta.url), 'utf8')
  const { isStatisticsOnlySave } = await import('../src/lib/externalTabs.mjs')
  const note = { untyped: true, quiet: true, historyInk: false, pdf: false, content: 'Zelle', savedContent: 'Zelle' }
  const pdf = { ...note, pdf: true }
  const cases = [
    [true, 'the 90 s statistics of a note', note],
    [true, 'the 90 s statistics of a PDF', pdf],
    [true, 'a PDF nobody typed in, closed or at quit', { ...pdf, quiet: undefined }],
    [false, 'typed in a note', { ...note, untyped: undefined, quiet: undefined }],
    [false, 'typed in a PDF', { ...pdf, untyped: undefined, quiet: undefined, content: 'Zelle, Kern' }],
    [false, 'typed in a PDF back to the saved text', { ...pdf, untyped: undefined, quiet: undefined }],
    [false, 'the last typed text of a PDF, closed or at quit', { ...pdf, quiet: undefined, content: 'Zelle, Kern' }],
    [false, 'typed text of a PDF in a quiet save', { ...pdf, content: 'Zelle, Kern' }],
    [false, 'one more space typed in a PDF', { ...pdf, quiet: undefined, content: 'Zelle ' }],
    [false, 'the last typed text of a note at quit', { ...note, quiet: undefined, content: 'Zelle, Kern' }],
    [false, 'a stroke put back in a note', { ...note, historyInk: true }],
    [false, 'a stroke put back in a PDF', { ...pdf, historyInk: true }],
    [false, 'a PDF without a tab to compare with', { ...pdf, savedContent: undefined }],
  ]
  for (const [expected, name, input] of cases) assert.equal(isStatisticsOnlySave(input), expected, name)
  // The window asks this rule with what it has at hand, and nothing else decides.
  assert.match(app, /const statisticsOnly = isStatisticsOnlySave\(\{ untyped: options\?\.untyped, quiet: options\?\.quiet, historyInk: Boolean\(historyInk\), pdf: isPdfNotePath\(path\), content, savedContent: loaded\?\.savedContent \}\)/u)
  assert.match(app, /const loaded = options\?\.untyped \? tabsRef\.current\.find\(\(candidate\) => candidate\.path === path\) : undefined/u)
  assert.match(app, /\.\.\.\(statisticsOnly \? \{ statisticsOnly \} : \{\}\)/u)
  assert.match(app, /untyped: options\?\.untyped && latest === content,/u, 'a retry with other text is an edit')
  assert.match(main, /channel === IPC\.writeFile && args\[2\]\?\.statisticsOnly !== true\) lastTextSaveAt/u)
  assert.match(main, /guardWrite\(targetPath, .+, \{ statisticsOnly: options\.statisticsOnly === true \}\)/u)
})

await test('a pack reads and replaces the archive inside the per-path write queue (no sync write in between)', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Queue.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('# Queue\n') } })
  const order = []
  let tail = Promise.resolve()
  const queue = (archivePath, operation) => {
    const next = tail.then(async () => { order.push(`start ${path.basename(archivePath)}`); try { return await operation() } finally { order.push('end') } })
    tail = next.catch(() => {})
    return next
  }
  const sessions = manager(work, { serializeWrite: queue })
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), '# Queue\n\nmehr\n')
  await sessions.markEdited(file)
  // A "sync write" queued first replaces the archive; the pack that follows must see it and merge, not overwrite it.
  const syncWrite = queue(file, async () => { await makeArchive(file, { entries: { 'note.md': utf8('# Queue\n'), 'note.famd': utf8('{"v":2}') } }) })
  const packed = sessions.pack(file)
  await syncWrite
  await packed
  assert.deepEqual(order, ['start Queue.fanote', 'end', 'start Queue.fanote', 'end'])
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.md'), '# Queue\n\nmehr\n', 'our edit')
  assert.equal(await archive.readText('note.famd'), '{"v":2}', 'and the entry the sync brought')
  sessions.stop()
})

// A program outside the app (Syncthing, a cloud folder, another computer on a network drive) does not know the app's write
// queue: it can replace the archive after a pack read it and before the pack puts its own in place.
const inkOf = (...ids) => ({ strokes: ids.map((id) => ({ id })), sourceWidth: 100, sourceHeight: 100 })
const strokeIds = (source) => famdModule.parseFamd(source).payload.ink.strokes.map((stroke) => stroke.id)
/** An open ink note with one stroke of our own (`mine`) not packed yet; `during` runs once a pack is about to replace the archive. */
const packWhile = async (name, during, { local = inkOf('a', 'b', 'mine'), extra = {}, before = null } = {}) => {
  const { vault, work } = await fresh()
  const file = path.join(vault, `${name}.fanote`)
  const archive = (ink, more = {}) => ({ kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Ink\n', { opens: 1 }, ink)), ...more } })
  await makeArchive(file, archive(inkOf('a', 'b')))
  let calls = 0
  // The history hook is the last thing before the rename: the new archive is written, read back and verified.
  const sessions = manager(work, { snapshotPrevious: async () => { calls += 1; await during({ calls, file, outside: async (ink, more) => { const next = path.join(vault, 'outside.part'); await makeArchive(next, archive(ink, more)); await fsp.rename(next, file) } }) } })
  const session = await sessions.open(file)
  if (local) await fsp.writeFile(sessions.entryPath(session, 'note.famd'), famdWith('# Ink\n', { opens: 2 }, local))
  for (const [entry, value] of Object.entries(extra)) { await fsp.mkdir(path.dirname(sessions.entryPath(session, entry)), { recursive: true }); await fsp.writeFile(sessions.entryPath(session, entry), value) }
  await sessions.markEdited(file)
  before?.({ sessions, session })
  const result = await sessions.pack(file).catch((error) => { if (error.message !== 'killed') throw error; return { killed: true } })
  const onDisk = async (target = file) => strokeIds(await (await readArchive(target)).readText('note.famd'))
  const leftovers = (await fsp.readdir(vault)).filter((entry) => entry.endsWith('.tmp'))
  assert.deepEqual(leftovers, [], 'no temp file stays')
  return { file, sessions, session, result, onDisk, calls: () => calls }
}

await test('ink written by another program while a pack writes is not lost: both versions are kept', async () => {
  const { sessions, session, result, onDisk, file } = await packWhile('Fremde Tinte', async ({ calls, outside }) => { if (calls === 1) await outside(inkOf('a', 'b', 'tablet')) })
  assert.deepEqual(await onDisk(), ['a', 'b', 'tablet'], 'the stroke of the other device is in the note')
  assert.ok(result.conflictPath, 'ours is in a conflict copy')
  assert.deepEqual(await onDisk(result.conflictPath), ['a', 'b', 'mine'])
  assert.deepEqual(strokeIds(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.famd'), 'utf8')), ['a', 'b', 'tablet'], 'and the open note shows the file')
  assert.equal(session.dirty, false)
  sessions.stop()
})

await test('a stroke another program removed while a pack writes stays removed, ours is kept', async () => {
  const { sessions, result, onDisk } = await packWhile('Geloescht', async ({ calls, outside }) => { if (calls === 1) await outside(inkOf('a')) })
  assert.deepEqual(await onDisk(), ['a'])
  assert.deepEqual(await onDisk(result.conflictPath), ['a', 'b', 'mine'])
  sessions.stop()
})

// The pack takes the page of the other device; the board (or the page statistics) saves the page from before once more in that
// moment. That save won the next pack: the other device's stroke was gone from the note, and nothing kept it.
for (const [what, ink, copies, last] of [
  ['a stroke', inkOf('a', 'b', 'mine'), 1, ['a', 'b', 'mine']],
  ['page statistics', inkOf('a', 'b'), 0, ['a', 'b', 'tablet']],
  ['the same strokes', inkOf('a', 'b', 'tablet'), 0, ['a', 'b', 'tablet']],
]) {
  for (const killed of [false, true]) {
    await test(`${what} saved while a pack takes ink of another device: that ink is never lost${killed ? ', also after a kill' : ''}`, async () => {
      let running = null
      const { sessions, onDisk, file } = await packWhile(`Moment ${what}`, async ({ calls, outside }) => {
        if (calls === 1) await outside(inkOf('a', 'b', 'tablet'))
        if (calls !== 2) return
        await fsp.writeFile(running.path, famdWith('# Ink\n', { opens: 9 }, ink))
        if (killed) running.stop()
      }, { local: null, extra: { 'pictures/ws1.json': '{"id":"ws1"}' }, before: ({ sessions: own, session: open }) => {
        running = { path: own.entryPath(open, 'note.famd'), stop: () => { own.afterPack = async () => { throw new Error('killed') } } }
      } })
      if (killed) delete sessions.afterPack
      await sessions.markEdited(file)
      await sessions.pack(file)
      await sessions.pack(file)
      const kept = (await fsp.readdir(path.dirname(file))).filter((name) => name.includes('Konflikt'))
      assert.deepEqual(await onDisk(), last)
      assert.equal(kept.length, copies)
      if (copies) assert.deepEqual(await onDisk(path.join(path.dirname(file), kept[0])), ['a', 'b', 'tablet'])
      assert.equal(await (await readArchive(file)).readText('pictures/ws1.json'), '{"id":"ws1"}')
      assert.equal(sessions.get(file).dirty, false)
      sessions.stop()
    })
  }
}

await test('changes to different parts by another program while a pack writes are merged without a conflict copy', async () => {
  const { sessions, session, result, onDisk, file } = await packWhile('Teile', async ({ calls, outside }) => { if (calls === 1) await outside(inkOf('a', 'b', 'tablet')) }, { local: null, extra: { 'pictures/ws1.json': '{"id":"ws1"}' } })
  assert.equal(result.written, true)
  assert.equal(result.conflictPath, undefined)
  assert.deepEqual(await onDisk(), ['a', 'b', 'tablet'])
  assert.equal(await (await readArchive(file)).readText('pictures/ws1.json'), '{"id":"ws1"}')
  assert.deepEqual(strokeIds(await fsp.readFile(sessions.entryPath(session, 'note.famd'), 'utf8')), ['a', 'b', 'tablet'])
  sessions.stop()
})

await test('the same bytes put in place again while a pack writes are no change', async () => {
  const { sessions, result, onDisk, calls } = await packWhile('Gleich', async ({ file }) => { const bytes = await fsp.readFile(file); await fsp.writeFile(`${file}.part`, bytes); await fsp.rename(`${file}.part`, file); await fsp.utimes(file, new Date(), new Date(Date.now() + 5000)) })
  assert.equal(result.written, true)
  assert.equal(calls(), 1, 'one attempt')
  assert.deepEqual(await onDisk(), ['a', 'b', 'mine'])
  sessions.stop()
})

await test('an archive another program deletes while a pack writes comes back with our edit', async () => {
  const real = store.writeFanoteFile
  const writes = []
  store.writeFanoteFile = (target, bytes, options) => { writes.push({ exclusive: options.exclusive, made: options.replaces ? 'from the file' : 'without one' }); return real(target, bytes, options) }
  const { sessions, result, onDisk } = await packWhile('Weg', async ({ file }) => { await fsp.rm(file, { force: true }) }).finally(() => { store.writeFanoteFile = real })
  assert.equal(result.written, true)
  assert.deepEqual(await onDisk(), ['a', 'b', 'mine'])
  // The pack knows that it writes a file that is gone: it never takes the place of the one it read.
  assert.deepEqual(writes, [{ exclusive: false, made: 'from the file' }, { exclusive: true, made: 'without one' }])
  sessions.stop()
})

await test('an archive that turns unreadable while a pack writes is left alone; the edit stays and is packed later', async () => {
  let good = null
  const { sessions, session, result, onDisk, file } = await packWhile('Unlesbar', async ({ calls, file: target }) => { if (calls > 1) return; good = await fsp.readFile(target); await fsp.writeFile(`${target}.part`, 'half a file'); await fsp.rename(`${target}.part`, target) })
  assert.equal(result.written, false)
  assert.equal(result.reason, 'archive-unreadable')
  assert.equal(await fsp.readFile(file, 'utf8'), 'half a file', 'nothing is written over it')
  assert.equal(session.dirty, true)
  await fsp.writeFile(file, good)
  assert.equal((await sessions.pack(file)).written, true)
  assert.deepEqual(await onDisk(), ['a', 'b', 'mine'])
  assert.equal(session.dirty, false)
  sessions.stop()
})

// Killed after our archive was put in place and before the working copy took what it had from the other device: the copy still
// has the old text, `pending` knows it. The next save finishes that first, whatever happens to it.
for (const [what, trouble] of [
  ['meets another program', async ({ outside }) => { await outside({ 'note.md': utf8('remote text'), 'pictures/a.json': utf8('2'), 'pictures/b.json': utf8('9') }) }],
  ['fails', async () => { throw Object.assign(new Error('ENOSPC'), { code: 'ENOSPC' }) }],
]) {
  await test(`text taken from another device before a kill is not turned back by a save that ${what}`, async () => {
    const { vault, work } = await fresh()
    const file = path.join(vault, 'Pending.fanote')
    await makeArchive(file, { entries: { 'note.md': utf8('alt'), 'pictures/a.json': utf8('1'), 'pictures/b.json': utf8('1') } })
    const outside = async (entries) => { const next = path.join(vault, 'outside.part'); await makeArchive(next, { entries }); await fsp.rename(next, file) }
    let armed = false
    const real = store.writeFanoteFile
    const sessions = manager(work)
    const session = await sessions.open(file)
    await fsp.writeFile(sessions.entryPath(session, 'pictures/a.json'), '2')
    await outside({ 'note.md': utf8('remote text'), 'pictures/a.json': utf8('2'), 'pictures/b.json': utf8('1') })
    const hashOf = (text) => createHash('sha256').update(text).digest('hex')
    session.pending = {
      archiveSha256: createHash('sha256').update(await fsp.readFile(file)).digest('hex'),
      baseEntries: { 'note.md': hashOf('remote text'), 'pictures/a.json': hashOf('2'), 'pictures/b.json': hashOf('1') },
      taken: { 'note.md': hashOf('alt') },
    }
    await fsp.writeFile(sessions.entryPath(session, 'pictures/a.json'), '3') // edited after the kill
    await sessions.markEdited(file)
    armed = true
    store.writeFanoteFile = async (...args) => { if (armed) { armed = false; await trouble({ outside }) } return real(...args) }
    try {
      await sessions.pack(file).catch((error) => assert.equal(error.code, 'ENOSPC'))
      await sessions.pack(file)
    } finally {
      store.writeFanoteFile = real
    }
    const { archive } = await store.readFanoteFile(file)
    assert.equal(await archive.readText('note.md'), 'remote text')
    assert.equal(await archive.readText('pictures/a.json'), '3')
    assert.equal(await archive.readText('pictures/b.json'), what === 'fails' ? '1' : '9')
    assert.equal(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'remote text', 'the open note shows it')
    assert.equal(sessions.get(file).dirty, false)
    sessions.stop()
  })
}

await test('an archive that changes at every attempt is left alone; the edit stays and is packed later', async () => {
  let busyFile = true
  const { sessions, session, result, onDisk, file } = await packWhile('Unruhig', async ({ calls, outside }) => { if (busyFile) await outside(inkOf('a', 'b'), { 'pictures/ws1.json': utf8(`{"n":${calls}}`) }) })
  assert.equal(result.written, false)
  assert.equal(result.reason, 'archive-changed')
  assert.deepEqual(await onDisk(), ['a', 'b'], 'the other program keeps its version')
  assert.equal(session.dirty, true)
  assert.deepEqual(strokeIds(await fsp.readFile(sessions.entryPath(session, 'note.famd'), 'utf8')), ['a', 'b', 'mine'])
  busyFile = false
  assert.equal((await sessions.pack(file)).written, true)
  assert.deepEqual(await onDisk(), ['a', 'b', 'mine'])
  assert.ok((await readArchive(file)).has('pictures/ws1.json'))
  assert.equal(session.dirty, false)
  sessions.stop()
})

// The moment after the archive was compared or put in place and before the pack remembers which file it knows.
for (const [what, local] of [['found nothing to write', inkOf('a', 'b')], ['has just written', inkOf('a', 'b', 'mine')]]) {
  await test(`an archive another program replaces when a pack ${what} is noticed and loaded`, async () => {
    const { vault, work } = await fresh()
    const file = path.join(vault, 'Bekannt.fanote')
    await makeArchive(file, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Ink\n', { opens: 1 }, inkOf('a', 'b'))) } })
    const sessions = manager(work)
    const session = await sessions.open(file)
    await sessions.markEdited(file)
    await sessions.pack(file) // the preview the test archive has not got
    // With the ink unchanged this is what undo and redo, or page statistics, leave behind: a save without an edit.
    await fsp.writeFile(sessions.entryPath(session, 'note.famd'), famdWith('# Ink\n', { opens: 2 }, local))
    await sessions.markEdited(file)
    const afterPack = sessions.afterPack.bind(sessions)
    sessions.afterPack = async (...args) => {
      const next = path.join(vault, 'outside.part')
      await makeArchive(next, { kind: 'famd', entries: { 'note.famd': utf8(famdWith('# Ink\n', { opens: 1 }, inkOf('a'))) } })
      await fsp.rename(next, file)
      return afterPack(...args)
    }
    const result = await sessions.pack(file)
    assert.equal(result.written, local.strokes.length === 3)
    assert.equal(session.dirty, false)
    assert.equal(await sessions.archiveMoved(session), true, 'the file is not the one this pack read or wrote')
    assert.deepEqual(await sessions.archiveChanged(file), { action: 'reloaded' })
    assert.deepEqual(strokeIds(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.famd'), 'utf8')), ['a'], 'the open note shows the file')
    assert.equal(await sessions.archiveMoved(sessions.get(file)), false, 'and it is known now')
    sessions.stop()
  })
}

await test('an archive replaced while a busy rename is retried (Windows) is not overwritten', async () => {
  const { vault } = await fresh()
  const file = path.join(vault, 'Belegt.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('basis') } })
  const read = await store.readFanoteFile(file)
  const ours = (await core.writeFanote({ kind: 'markdown', title: 'Belegt', created: '2026-01-01T00:00:00.000Z', modified: '2026-01-01T00:00:00.000Z', generator: GENERATOR, entries: new Map([['note.md', utf8('lokal')]]) })).bytes
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  const theirs = path.join(path.dirname(vault), 'Belegt.fremd')
  await makeArchive(theirs, { entries: { 'note.md': utf8('von aussen') } })
  const files = require('node:fs')
  const realRename = files.renameSync
  let attempts = 0
  Object.defineProperty(process, 'platform', { ...platform, value: 'win32' })
  files.renameSync = (from, to) => {
    if (from !== file && to !== file) return realRename(from, to)
    attempts += 1
    if (attempts > 1) return realRename(from, to)
    // Busy because the other program is just putting its own version there.
    realRename(theirs, file)
    throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' })
  }
  try {
    await assert.rejects(store.writeFanoteFile(file, ours, { replaces: read }), { code: 'fanote-archive-changed' })
  } finally {
    files.renameSync = realRename
    Object.defineProperty(process, 'platform', platform)
  }
  assert.ok(attempts > 0)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'von aussen')
  assert.deepEqual(await fsp.readdir(vault), ['Belegt.fanote'])
})

// ---- A part of the note that the list names is missing in the file ------------------------------------------------
const history = require('../electron/fanote-history.cjs')
const PART = 'assets/bild.png'
const picture = utf8('PNG so gross wie es ist')
/** Another program takes `without` out of the archive (`edits`: writes others anew); the list stays as it was. */
const tamper = async (file, without, edits = {}) => {
  const archive = await readArchive(file)
  const entries = [{ name: 'mimetype', data: utf8(core.FANOTE_MIME_TYPE), method: 0 }, { name: 'manifest.json', data: utf8(core.canonicalJson(archive.manifest)), method: 8 }]
  for (const name of archive.names) if (!without.includes(name)) entries.push({ name, data: edits[name] ?? await archive.read(name), method: core.isStoredByName(name) ? 0 : 8 })
  await fsp.writeFile(file, core.writeZip(entries))
}
const withParts = async (extra = {}) => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Teil.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('# Teil\n'), [PART]: picture } })
  const where = { root: vault, relative: 'Teil.fanote' }
  const sessions = manager(work, {
    snapshotPrevious: (_file, bytes, manifest, options) => history.recordSnapshot({ ...where, bytes, manifest, ...options }),
    findLost: (_file, name, sha256) => history.findEntry({ ...where, name, sha256 }),
    ...extra,
  })
  const edit = async (value) => { await fsp.writeFile(sessions.entryPath(sessions.get(file), 'note.md'), value); await sessions.markEdited(file) }
  const versions = async () => {
    const folder = path.join(vault, '.fanotes', 'history')
    const [name] = await fsp.readdir(folder).catch(() => [])
    const ids = name ? (await fsp.readdir(path.join(folder, name))).filter((item) => item.endsWith('.fanote-snapshot')).sort().map((item) => item.replace('.fanote-snapshot', '')) : []
    return Promise.all(ids.map((id) => history.readVersion(vault, name, id)))
  }
  return { vault, work, file, sessions, edit, versions }
}

await test('a part is missing in the file: opening, looking, a preview, closing and quitting write nothing', async () => {
  let rendered = 0
  const { file, work, sessions, versions } = await withParts({ renderPreview: async () => { rendered += 1; return utf8('%PDF-1.4 x') }, timings: { tickMs: 1_000_000, previewIdleMs: 0, previewRetryMs: 0 } })
  await tamper(file, [PART])
  const before = await fsp.readFile(file)
  const session = await sessions.open(file)
  assert.equal(text(await fsp.readFile(sessions.entryPath(session, 'note.md'))), '# Teil\n')
  for (let round = 0; round < 3; round += 1) { await sessions.tick(); await new Promise((resolve) => setTimeout(resolve, 20)) }
  assert.equal((await sessions.pack(file, { reason: 'sync' })).reason, 'incomplete')
  // Typed and undone again: as if nothing had happened.
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), '# Teil\n')
  await sessions.markEdited(file)
  assert.equal((await sessions.pack(file)).reason, 'incomplete')
  await sessions.packAll({ reason: 'quit' })
  assert.equal(session.dirty, false)
  assert.equal((await sessions.close(file)).closed, true)
  assert.deepEqual(await fsp.readFile(file), before)
  assert.equal(rendered, 0)
  assert.equal((await versions()).length, 0)
  await sessions.open(file)
  sessions.stop()
  await manager(work).recoverAll()
  assert.deepEqual(await fsp.readFile(file), before)
})

await test('a part is missing and no version has it: an edit is saved, the version before it can be read', async () => {
  const { file, sessions, edit, versions } = await withParts()
  await tamper(file, [PART])
  await sessions.open(file)
  await edit('# Teil\n\nneu\n')
  assert.equal((await sessions.pack(file)).written, true)
  const archive = await readArchive(file)
  await archive.readAll()
  assert.deepEqual(archive.warnings, [])
  assert.equal(await archive.readText('note.md'), '# Teil\n\nneu\n')
  const [kept, ...others] = await versions()
  assert.equal(others.length, 0)
  assert.equal(text(kept.entries.get('note.md')), '# Teil\n')
  assert.deepEqual(Object.keys(kept.manifest.entries), ['note.md'])
  // From here on it is a note like any other.
  assert.equal((await sessions.pack(file)).reason, 'unchanged')
  sessions.stop()
})

await test('a part is missing and a kept version has it: it comes back with the first edit', async () => {
  const { file, sessions, edit } = await withParts()
  await sessions.open(file)
  await edit('# Teil 2\n')
  await sessions.pack(file, { reason: 'close' })
  await sessions.close(file)
  await tamper(file, [PART])
  const session = await sessions.open(file)
  await edit('# Teil 3\n')
  assert.equal((await sessions.pack(file)).written, true)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.md'), '# Teil 3\n')
  assert.deepEqual(new Uint8Array(await archive.read(PART)), new Uint8Array(picture))
  assert.deepEqual(new Uint8Array(await fsp.readFile(sessions.entryPath(session, PART))), new Uint8Array(picture))
  await sessions.refreshDirty(session)
  assert.equal(session.dirty, false)
  sessions.stop()
})

for (const edited of [false, true]) await test(`a part goes missing while the note is open (${edited ? 'edited' : 'only looked at'}): the open copy still has it and puts it back`, async () => {
  const { file, sessions, edit } = await withParts()
  await sessions.open(file)
  if (edited) await edit('# Teil 2\n')
  await tamper(file, [PART])
  assert.equal((await sessions.archiveChanged(file)).action, 'pending')
  assert.equal((await sessions.pack(file)).written, true)
  const archive = await readArchive(file)
  await archive.readAll()
  assert.deepEqual(archive.warnings, [])
  assert.equal(await archive.readText('note.md'), edited ? '# Teil 2\n' : '# Teil\n')
  assert.deepEqual(new Uint8Array(await archive.read(PART)), new Uint8Array(picture))
  sessions.stop()
})

await test('text changed by another program inside the file, and a part missing: the version kept is that text', async () => {
  const { file, sessions, edit, versions } = await withParts()
  await tamper(file, [PART], { 'note.md': utf8('# von aussen\n') })
  await sessions.open(file)
  await edit('# hier\n')
  assert.equal((await sessions.pack(file)).written, true)
  assert.deepEqual((await versions()).map((kept) => text(kept.entries.get('note.md'))), ['# von aussen\n'])
  sessions.stop()
})

await test('text changed by another program inside the file, nothing missing: the list is written anew once, and what was there can be read', async () => {
  const { file, sessions, versions } = await withParts()
  await tamper(file, [], { 'note.md': utf8('# von aussen\n') })
  await sessions.open(file)
  await sessions.tick()
  const archive = await readArchive(file)
  await archive.readAll()
  assert.deepEqual(archive.warnings, [])
  assert.equal(await archive.readText('note.md'), '# von aussen\n')
  assert.deepEqual((await versions()).map((kept) => text(kept.entries.get('note.md'))), ['# von aussen\n'])
  sessions.stop()
})

await test('only the preview is missing: it is made again as before', async () => {
  const { file, sessions } = await withParts()
  await sessions.open(file)
  await fsp.appendFile(sessions.entryPath(sessions.get(file), 'note.md'), 'x')
  await sessions.markEdited(file)
  await sessions.pack(file)
  await sessions.close(file)
  await tamper(file, ['preview.pdf'])
  await sessions.open(file)
  await sessions.tick()
  assert.ok((await readArchive(file)).has('preview.pdf'))
  sessions.stop()
})

await test('hostile archive: a zip-slip entry never leaves the working copy', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Slip.fanote')
  // writeZip refuses such names, so write `aa/evil.md` and patch both headers to `../evil.md` (same length).
  const bytes = Buffer.from(core.writeZip([
    { name: 'mimetype', data: utf8(core.FANOTE_MIME_TYPE), method: 0 },
    { name: 'aa/evil.md', data: utf8('x'), method: 0 },
  ]))
  const patched = Buffer.from(bytes.toString('latin1').replaceAll('aa/evil.md', '../evil.md'), 'latin1')
  await fsp.writeFile(file, patched)
  const sessions = manager(work)
  await assert.rejects(sessions.open(file), (error) => error.code === 'bad-entry-name')
  assert.equal(await fsp.lstat(path.join(vault, 'evil.md')).then(() => true, () => false), false)
  sessions.stop()
})

// ---- Data-loss review #1 (2026-12-03): working copies are never wiped, truncated or orphaned -----------------------
const sessionsModule = require('../electron/fanote-sessions.cjs')
if (sessionsModule.RETRY) Object.assign(sessionsModule.RETRY, { platform: 'win32', delays: [1, 1, 2, 2, 4] })
const exists = (target) => fsp.lstat(target).then(() => true, () => false)
/** Replaces fs/promises functions (the modules call them through the shared object) for the duration of `body`. */
const withFsFaults = async (patches, body) => {
  const saved = {}
  for (const [name, make] of Object.entries(patches)) {
    saved[name] = fsp[name]
    fsp[name] = make(saved[name])
  }
  try {
    return await body()
  } finally {
    Object.assign(fsp, saved)
  }
}
const busy = (code = 'EBUSY') => Object.assign(new Error(`${code}: resource busy or locked (injected)`), { code })
/** An rm that deletes the ink and the pictures of the directory it is given, then fails (a half-done Windows delete). */
const partialRm = (realRm, under) => async (target, options) => {
  if (options?.recursive && String(target).startsWith(under)) {
    for (const name of ['entries/note.famd', 'entries/pictures']) await realRm(path.join(target, name), { recursive: true, force: true })
    throw busy()
  }
  return realRm(target, options)
}
const workDirs = async (work) => (await fsp.readdir(work).catch(() => [])).filter((name) => /^[0-9a-f]{24}$/u.test(name))
const inkArchive = async (file) => makeArchive(file, { entries: {
  'note.md': utf8('# Notiz\n'),
  'note.famd': utf8('{"ink":"wichtig"}'),
  'pictures/ws1.json': utf8('{"id":"ws1"}'),
  'pictures/ws1.png': utf8('PNG-bytes'),
} })
const assertInkKept = async (file) => {
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.famd'), '{"ink":"wichtig"}', 'ink kept')
  assert.equal(await archive.readText('pictures/ws1.json'), '{"id":"ws1"}', 'worksheet kept')
  assert.ok(archive.has('pictures/ws1.png'), 'picture kept')
}

await test('blocker 4: open() never wipes a working copy whose session.json is unreadable (moved to kept/)', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Kaputt.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('alt') } })
  const first = manager(work)
  const session = await first.open(file)
  await fsp.writeFile(first.entryPath(session, 'note.md'), 'einzige Kopie dieser Änderung')
  first.stop()
  await fsp.writeFile(path.join(session.directory, 'session.json'), '{kaputt')
  const second = manager(work)
  const reopened = await second.open(file)
  assert.equal(text(await fsp.readFile(second.entryPath(reopened, 'note.md'))), 'alt')
  const kept = await fsp.readdir(path.join(work, 'kept')).catch(() => [])
  assert.equal(kept.length, 1, 'the unreadable working copy is kept aside')
  assert.equal(text(await fsp.readFile(path.join(work, 'kept', kept[0], 'entries', 'note.md'))), 'einzige Kopie dieser Änderung')
  second.stop()
})

await test('blocker 4: open() never wipes a working copy that recovery could not pack (disk full): it opens it as is', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Voll.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('alt') } })
  const first = manager(work)
  const session = await first.open(file)
  await fsp.writeFile(first.entryPath(session, 'note.md'), 'ungepackt')
  first.stop()
  const second = manager(work)
  const realWrite = store.writeFanoteFile
  store.writeFanoteFile = async () => { throw Object.assign(new Error('ENOSPC: no space left on device (injected)'), { code: 'ENOSPC' }) }
  let reopened
  try {
    reopened = await second.open(file)
  } finally {
    store.writeFanoteFile = realWrite
  }
  assert.equal(text(await fsp.readFile(second.entryPath(reopened, 'note.md'))), 'ungepackt', 'the editor sees the unpacked edit')
  assert.equal(reopened.dirty, true)
  assert.equal((await second.pack(file)).written, true)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'ungepackt')
  second.stop()
})

await test('blocker 5: a partly failed delete while reloading a pulled archive never strips ink or pictures', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Reload.fanote')
  await inkArchive(file)
  const sessions = manager(work)
  const session = await sessions.open(file)
  // Sync pulls a newer text; the reload's delete of the old working copy half fails (EBUSY on Windows).
  await makeArchive(file, { entries: { 'note.md': utf8('# Notiz\n\nvon Gerät B\n'), 'note.famd': utf8('{"ink":"wichtig"}'), 'pictures/ws1.json': utf8('{"id":"ws1"}'), 'pictures/ws1.png': utf8('PNG-bytes') } })
  await withFsFaults({ rm: (real) => partialRm(real, work) }, () => sessions.archiveChanged(file).catch(() => null))
  // The next idle pack must not take the files the failed delete removed for deletions.
  const live = sessions.get(file) ?? await sessions.open(file)
  await sessions.markEdited(file)
  await sessions.pack(file)
  await assertInkKept(file)
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Notiz\n\nvon Gerät B\n')
  // And the reloaded working copy is whole: a local edit packs with the ink and pictures.
  await fsp.writeFile(sessions.entryPath(live, 'note.md'), '# Notiz\n\nvon Gerät B\n\nlokal\n')
  await sessions.markEdited(file)
  await sessions.pack(file)
  await assertInkKept(file)
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Notiz\n\nvon Gerät B\n\nlokal\n')
  assert.equal(session.directory, live.directory)
  sessions.stop()
})

await test('blocker 5: EBUSY/EPERM while swapping and deleting working copies are retried', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Retry.fanote')
  await inkArchive(file)
  const sessions = manager(work)
  await sessions.open(file)
  await makeArchive(file, { entries: { 'note.md': utf8('neu'), 'note.famd': utf8('{"ink":"wichtig"}'), 'pictures/ws1.json': utf8('{"id":"ws1"}'), 'pictures/ws1.png': utf8('PNG-bytes') } })
  const failures = { rm: 0, rename: 0 }
  const action = await withFsFaults({
    rm: (real) => async (target, options) => {
      if (String(target).startsWith(work) && failures.rm < 2) { failures.rm += 1; throw busy('EPERM') }
      return real(target, options)
    },
    rename: (real) => async (from, to) => {
      if (String(from).startsWith(work) && failures.rename < 2) { failures.rename += 1; throw busy('EBUSY') }
      return real(from, to)
    },
  }, () => sessions.archiveChanged(file))
  assert.equal(action.action, 'reloaded')
  assert.equal(text(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.md'))), 'neu')
  assert.ok(failures.rm + failures.rename >= 2, 'the faults were hit')
  assert.deepEqual(await fsp.readdir(work).then((names) => names.filter((name) => name.startsWith('.'))), [], 'nothing left in .trash/.staging')
  sessions.stop()
})

await test('blocker 5: a partly failed delete when a clean copy closes is never packed later (trash, then dropped record)', async () => {
  for (const renameFails of [false, true]) {
    const { vault, work } = await fresh()
    const file = path.join(vault, 'Schliessen.fanote')
    await inkArchive(file)
    const first = manager(work)
    const session = await first.open(file)
    await withFsFaults({
      rm: (real) => partialRm(real, work),
      rename: (real) => async (from, to) => {
        if (renameFails && path.resolve(from) === session.directory) throw busy('EPERM')
        return real(from, to)
      },
    }, () => first.close(file).catch(() => null))
    first.stop()
    const second = manager(work)
    await second.recoverAll()
    await assertInkKept(file)
    assert.deepEqual(await workDirs(work), [], `no working copy left behind (rename fails: ${renameFails})`)
    second.stop()
  }
})

await test('high: pack keeps entries ending in .tmp (only our own temp files are skipped)', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Tmp.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('a'), 'attachments/messwerte.tmp': utf8('Messreihe 1') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'b')
  // An atomic write of ours in progress is not an entry.
  await fsp.writeFile(path.join(session.entriesDir, `.fanotes-${process.pid}.0123456789abcdef.tmp`), 'halb')
  await sessions.markEdited(file)
  assert.equal((await sessions.pack(file)).written, true)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('attachments/messwerte.tmp'), 'Messreihe 1')
  assert.equal(archive.names.some((name) => name.includes('.fanotes-')), false)
  sessions.stop()
})

await test('high: worksheets of an archive note still resolve after its clean working copy closed for being idle', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Blatt.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('![[ws1]]'), 'pictures/ws1.json': utf8('{"id":"ws1"}'), 'pictures/ws1.png': utf8('PNG') } })
  let clock = 1_000_000
  const mount = new FanoteVault({ userDataDir: work, appVersion: 'test', now: () => clock, timings: { tickMs: 1_000_000 } })
  const resolveArchive = async (relative) => ({ root: vault, target: path.join(vault, ...relative.split('/')), relativePath: relative })
  await mount.resolve('Blatt.md', resolveArchive)
  assert.ok(await mount.worksheetDirectory(vault, 'ws1'))
  clock += 11 * 60_000
  await mount.sessions(vault).tick()
  assert.equal(mount.sessions(vault).list().length, 0, 'the idle clean session closed')
  const directory = await mount.worksheetDirectory(vault, 'ws1')
  assert.ok(directory, 'worksheet directory after the idle close')
  assert.equal(text(await fsp.readFile(path.join(directory, 'ws1.json'))), '{"id":"ws1"}')
  assert.equal(await mount.worksheetDirectory(vault, 'unbekannt'), null)
  mount.stop()
})

await test('high: on a case-insensitive file system two spellings of a path share one working copy', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Gross.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('x') } })
  // On this case-sensitive test file system a hard link stands in for the second spelling of the same file.
  await fsp.link(file, path.join(vault, 'GROSS.FANOTE'))
  const sessions = manager(work, { caseInsensitive: true })
  const a = await sessions.open(file)
  const b = await sessions.open(path.join(vault, 'GROSS.FANOTE')).catch((error) => error)
  assert.equal(b, a, 'one session for both spellings')
  assert.equal(sessions.list().length, 1)
  assert.equal(sessions.get(path.join(vault, 'gross.fanote')), a)
  assert.equal(await workDirs(work).then((names) => names.length), 1)
  // A different file whose name only folds to the same key is refused, never shown with this note's copy.
  await makeArchive(path.join(vault, 'grOSS.fanote'), { entries: { 'note.md': utf8('anders') } })
  await assert.rejects(sessions.open(path.join(vault, 'grOSS.fanote')), (error) => error.code === 'fanote-path-ambiguous')
  sessions.stop()
  const mount = new FanoteVault({ userDataDir: work, appVersion: 'test', caseInsensitive: true })
  assert.equal(mount.workRoot(vault), mount.workRoot(vault.toUpperCase()))
  assert.equal(mount.sessions(vault), mount.sessions(vault.toLowerCase()))
  // The real probe: this test's temp folder is on a case-sensitive Linux file system.
  if (process.platform === 'linux') assert.equal(sessionsModule.probeCaseInsensitive?.(vault), false)
  // A working copy an older version keyed by the path as typed is recovered, not orphaned.
  const legacyFile = path.join(vault, 'Alt.fanote')
  await makeArchive(legacyFile, { entries: { 'note.md': utf8('vorher') } })
  const old = manager(path.join(work, 'legacy'), { caseInsensitive: false })
  const oldSession = await old.open(legacyFile)
  await fsp.writeFile(old.entryPath(oldSession, 'note.md'), 'nachher')
  old.stop()
  const folded = manager(path.join(work, 'legacy'), { caseInsensitive: true })
  const reopened = await folded.open(legacyFile)
  assert.equal(text(await fsp.readFile(folded.entryPath(reopened, 'note.md'))), 'nachher')
  assert.equal(await (await readArchive(legacyFile)).readText('note.md'), 'nachher')
  folded.stop()
})

await test('medium: crash recovery and open() of the same note do not recover it twice or open a removed copy', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Parallel.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('alt') } })
  const first = manager(work)
  const session = await first.open(file)
  await fsp.writeFile(first.entryPath(session, 'note.md'), 'neu')
  first.stop()
  // Hold the recovery's pack until the note is opened (a recovery 3 s after start meets a note the user opens).
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const second = manager(work, { serializeWrite: (_archivePath, operation) => gate.then(operation) })
  const recovering = second.recoverAll()
  for (const end = Date.now() + 20_000; Date.now() < end && !second.get(file);) await new Promise((resolve) => setImmediate(resolve))
  assert.ok(second.get(file), 'recovery is packing the note')
  const opening = second.open(file)
  release()
  const [, opened] = await Promise.all([recovering, opening])
  assert.equal(second.get(file), opened, 'the opened session is the live one')
  assert.ok(await exists(opened.entriesDir), 'its working copy exists')
  assert.equal(text(await fsp.readFile(second.entryPath(opened, 'note.md'))), 'neu')
  assert.equal(await (await readArchive(file)).readText('note.md'), 'neu')
  assert.deepEqual((await fsp.readdir(vault)).filter((name) => name.includes('Konflikt')), [])
  await fsp.writeFile(second.entryPath(opened, 'note.md'), 'noch neuer')
  await second.markEdited(file)
  await second.pack(file)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'noch neuer')
  second.stop()
})

await test('medium: the quit pack is bounded; what is not packed in time stays and is packed at the next start', async () => {
  const { vault, work } = await fresh()
  const quick = path.join(vault, 'Schnell.fanote')
  const stuck = path.join(vault, 'Haengt.fanote')
  await makeArchive(quick, { entries: { 'note.md': utf8('a') } })
  await makeArchive(stuck, { entries: { 'note.md': utf8('a') } })
  const never = new Promise(() => {})
  const sessions = manager(work, { serializeWrite: (archivePath, operation) => (archivePath === stuck ? never : operation()) })
  for (const file of [quick, stuck]) {
    const session = await sessions.open(file)
    await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'b')
  }
  const started = Date.now()
  const results = await Promise.race([sessions.packAll({ budgetMs: 300, reason: 'quit' }), new Promise((resolve) => setTimeout(() => resolve('hung'), 3000))])
  assert.notEqual(results, 'hung', 'packAll returned within its budget')
  assert.ok(Date.now() - started < 2000)
  assert.equal(results.find((item) => item.archivePath === quick)?.written, true)
  assert.equal(results.find((item) => item.archivePath === stuck)?.skipped, true)
  assert.ok(await exists(path.join(sessions.get(stuck).directory, 'session.json')), 'the dirty copy stays on disk')
  sessions.stop()
  const next = manager(work)
  await next.recoverAll()
  assert.equal(await (await readArchive(stuck)).readText('note.md'), 'b')
  next.stop()
})

await test('medium: a moved or renamed vault recovers the working copies left under its old path', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Bio', 'Zelle.fanote')
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await makeArchive(file, { entries: { 'note.md': utf8('alt'), 'note.famd': utf8('ink') } })
  const resolveIn = (root) => async (relative) => ({ root, target: path.join(root, ...relative.split('/')), relativePath: relative })
  const before = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
  const mapped = await before.resolve('Bio/Zelle.md', resolveIn(vault))
  await fsp.writeFile(mapped.target, 'ungepackt vor dem Verschieben')
  before.stop()
  // The app is closed (crash), the vault folder is moved, the app opens it at its new place.
  const moved = path.join(path.dirname(vault), 'vault-verschoben')
  await fsp.rename(vault, moved)
  // Another vault with the same relative path but a different note is never touched.
  const other = path.join(path.dirname(vault), 'anderer')
  await fsp.mkdir(path.join(other, 'Bio'), { recursive: true })
  const otherBytes = await (async () => {
    const { bytes } = await core.writeFanote({ kind: 'markdown', title: 'Zelle', created: '2025-05-05T00:00:00.000Z', modified: '2025-05-05T00:00:00.000Z', generator: GENERATOR, entries: new Map([['note.md', utf8('fremd')]]), preview: null })
    await fsp.writeFile(path.join(other, 'Bio', 'Zelle.fanote'), bytes)
    return bytes
  })()
  const after = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
  await after.recover(other)
  assert.deepEqual(new Uint8Array(await fsp.readFile(path.join(other, 'Bio', 'Zelle.fanote'))), otherBytes)
  const results = await after.recover(moved)
  assert.ok(results.some((item) => item.action === 'packed'), JSON.stringify(results))
  const archive = await readArchive(path.join(moved, 'Bio', 'Zelle.fanote'))
  assert.equal(await archive.readText('note.md'), 'ungepackt vor dem Verschieben')
  assert.equal(await archive.readText('note.famd'), 'ink')
  after.stop()
})

// ---- Re-review of #1692 -------------------------------------------------------------------------------------------
await test('N1: an edit saved while a pulled archive is being extracted is kept and merged, never deleted', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Waehrend.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('text'), 'note.famd': utf8('ink-1') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await makeArchive(file, { entries: { 'note.md': utf8('text von Gerät B'), 'note.famd': utf8('ink-1') } })
  // The editor saves ink while the reload extracts the pulled archive (the second archive read is the extraction).
  const realRead = store.readFanoteFile
  let reads = 0
  store.readFanoteFile = async (...args) => {
    const result = await realRead(...args)
    reads += 1
    if (reads === 2) writeFileSync(path.join(session.entriesDir, 'note.famd'), 'ink-2 lokal, während des Ladens')
    return result
  }
  let action
  try {
    action = await sessions.archiveChanged(file)
  } finally {
    store.readFanoteFile = realRead
  }
  assert.equal(action.action, 'pending')
  const live = sessions.get(file)
  assert.equal(text(await fsp.readFile(sessions.entryPath(live, 'note.famd'))), 'ink-2 lokal, während des Ladens')
  assert.equal(live.dirty, true)
  await sessions.pack(file)
  const archive = await readArchive(file)
  assert.equal(await archive.readText('note.md'), 'text von Gerät B')
  assert.equal(await archive.readText('note.famd'), 'ink-2 lokal, während des Ladens')
  assert.deepEqual((await fsp.readdir(vault)).filter((name) => name.includes('Konflikt')), [])
  sessions.stop()
})

await test('M5: a reload that fails after a conflict copy does not write another copy at every pack', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Belegt.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('basis') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await fsp.writeFile(sessions.entryPath(session, 'note.md'), 'lokal')
  await sessions.markEdited(file)
  await makeArchive(file, { entries: { 'note.md': utf8('remote') } })
  const conflictCopies = async () => (await fsp.readdir(vault)).filter((name) => name.includes('Konflikt'))
  await withFsFaults({
    mkdir: (real) => async (target, options) => {
      if (String(target).startsWith(work) && String(target).endsWith(`${path.sep}entries`)) throw busy('EBUSY')
      return real(target, options)
    },
  }, async () => {
    for (let round = 0; round < 4; round += 1) await sessions.pack(file).catch(() => null)
  })
  assert.equal((await conflictCopies()).length, 1, 'one conflict copy')
  assert.equal(await (await readArchive(path.join(vault, (await conflictCopies())[0]))).readText('note.md'), 'lokal')
  assert.equal(await (await readArchive(file)).readText('note.md'), 'remote')
  // Once the folder is free, the next pack reloads; still one copy.
  await sessions.pack(file)
  assert.equal((await conflictCopies()).length, 1)
  assert.equal(text(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.md'))), 'remote')
  assert.equal(sessions.get(file).dirty, false)
  sessions.stop()
})

await test('M1: the working copies of a vault that is only offline (USB stick) never go to a copy of that vault', async () => {
  const { vault, work } = await fresh()
  const stick = path.join(path.dirname(vault), 'stick')
  const notes = path.join(stick, 'Notizen')
  const file = path.join(notes, 'Zelle.fanote')
  await fsp.mkdir(notes, { recursive: true })
  await makeArchive(file, { entries: { 'note.md': utf8('alt') } })
  const resolveIn = (root) => async (relative) => ({ root, target: path.join(root, ...relative.split('/')), relativePath: relative })
  const before = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
  const mapped = await before.resolve('Zelle.md', resolveIn(notes))
  await fsp.writeFile(mapped.target, 'auf dem Stick, ungepackt')
  before.stop()
  // A copy of the vault on the computer, and the stick is unplugged (its mount folder is gone).
  const copy = path.join(path.dirname(vault), 'kopie', 'Notizen')
  await fsp.mkdir(copy, { recursive: true })
  await fsp.copyFile(file, path.join(copy, 'Zelle.fanote'))
  const copyBytes = await fsp.readFile(path.join(copy, 'Zelle.fanote'))
  const unplugged = path.join(path.dirname(vault), 'stick-ausgesteckt')
  await fsp.rename(stick, unplugged)
  const after = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
  await after.recover(copy)
  assert.deepEqual(await fsp.readFile(path.join(copy, 'Zelle.fanote')), copyBytes, 'the copy is untouched')
  // The stick comes back: its vault recovers the edit.
  await fsp.rename(unplugged, stick)
  await after.recover(notes)
  assert.equal(await (await readArchive(file)).readText('note.md'), 'auf dem Stick, ungepackt')
  after.stop()
})

await test('M2: release() before a rename finds the note under another spelling of its path (case-insensitive)', async () => {
  const { vault, work } = await fresh()
  const file = path.join(vault, 'Bio', 'Zelle.fanote')
  await fsp.mkdir(path.dirname(file), { recursive: true })
  await makeArchive(file, { entries: { 'note.md': utf8('# Zelle\n'), 'pictures/ws1.json': utf8('{}') } })
  const mount = new FanoteVault({ userDataDir: work, appVersion: 'test', caseInsensitive: true, timings: { tickMs: 1_000_000 } })
  const mapped = await mount.resolve('Bio/Zelle.md', async (relative) => ({ root: vault, target: path.join(vault, ...relative.split('/')), relativePath: relative }))
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Zelle\n\nvor dem Umbenennen\n'))
  await mount.release(vault, path.join(vault, 'BIO'))
  assert.equal(mount.sessions(vault).list().length, 0, 'the session was flushed and forgotten')
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Zelle\n\nvor dem Umbenennen\n')
  assert.equal(mount.worksheetOwners.get(mount.rootKey(vault))?.has('ws1') ?? false, false, 'its worksheets are forgotten too')
  mount.stop()
})

await test('M3: releasing every session of a vault also packs notes in linked folders outside the vault root', async () => {
  const { vault, work } = await fresh()
  const linked = path.join(path.dirname(vault), 'linked-folder')
  await fsp.mkdir(linked, { recursive: true })
  const file = path.join(linked, 'Draussen.fanote')
  await makeArchive(file, { entries: { 'note.md': utf8('# Draussen\n') } })
  const mount = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
  const mapped = await mount.resolve('Draussen.md', async () => ({ root: vault, target: file, relativePath: 'Draussen.fanote' }))
  await mount.guardWrite(mapped.target, () => fsp.writeFile(mapped.target, '# Draussen\n\nneueste Aenderung\n'))
  await mount.releaseAll(vault)
  assert.equal(mount.sessions(vault).list().length, 0, 'no session outlives the release')
  assert.equal(await (await readArchive(file)).readText('note.md'), '# Draussen\n\nneueste Aenderung\n')
  mount.stop()
})

await test('M4: one hung pack does not stop the tick from packing the other notes', async () => {
  const { vault, work } = await fresh()
  const hung = path.join(vault, 'Haengt.fanote')
  const other = path.join(vault, 'Andere.fanote')
  await makeArchive(hung, { entries: { 'note.md': utf8('# A\n') } })
  await makeArchive(other, { entries: { 'note.md': utf8('# B\n') } })
  const sessions = manager(work, { timings: { tickMs: 1_000_000, idleMs: 0, sessionTickMs: 100 } })
  const first = await sessions.open(hung)
  const second = await sessions.open(other)
  for (const [session, body] of [[first, 'a'], [second, 'b']]) {
    await fsp.writeFile(sessions.entryPath(session, 'note.md'), `# ${body}\n\nedit\n`)
    await sessions.markEdited(session.archivePath)
    session.lastEditAt = Date.now() - 60_000
  }
  first.lastAccessAt = Date.now() + 1000 // ticked first
  const realPack = sessions.pack.bind(sessions)
  sessions.pack = (archivePath, options) => (archivePath === hung ? new Promise(() => {}) : realPack(archivePath, options))
  void sessions.tick()
  // The tick must not wait for the hung pack. Poll instead of a fixed 3 s race: slow CI runners can need longer to pack.
  let packed = ''
  for (const deadline = Date.now() + 30_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 100))) {
    packed = await (await readArchive(other)).readText('note.md').catch(() => '')
    if (packed === '# b\n\nedit\n') break
  }
  assert.equal(packed, '# b\n\nedit\n', 'the other note was packed')
  sessions.stop()
})

/** Two open notes; the preview of `Langsam` is being rendered until `finish(bytes)`. */
const slowPreview = async () => {
  const { vault, work } = await fresh()
  const slow = path.join(vault, 'Langsam.fanote')
  const other = path.join(vault, 'Andere.fanote')
  for (const file of [slow, other]) await makeArchive(file, { entries: { 'note.md': utf8('# A\n') }, preview: { bytes: store.placeholderPreviewPdf(), input: { source: store.PLACEHOLDER_PREVIEW_SOURCE } } })
  const asked = []
  let finish = null
  const sessions = manager(work, {
    timings: { tickMs: 1_000_000, idleMs: 0, previewIdleMs: 60_000, sessionTickMs: 20_000 },
    renderPreview: (session) => { asked.push(path.basename(session.archivePath)); return new Promise((resolve) => { finish = resolve }) },
  })
  const first = await sessions.open(slow)
  const second = await sessions.open(other)
  const edit = async (session, body) => {
    await fsp.writeFile(sessions.entryPath(session, 'note.md'), body)
    await sessions.markEdited(session.archivePath)
    session.lastEditAt = Date.now() - 1_000
  }
  first.lastEditAt = Date.now() - 600_000
  first.lastAccessAt = Date.now() + 1000 // ticked first
  second.lastEditAt = Date.now() - 1_000
  return { vault, work, slow, other, sessions, first, second, edit, asked, finish: (bytes) => finish(bytes), finisher: () => finish }
}
const RENDERED = utf8('%PDF-1.4\nfertig\n%%EOF\n')
/** The render begins right after the tick. */
const asks = async (a, names) => {
  for (const end = Date.now() + 10_000; a.asked.length < names.length && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 5) })
  assert.deepEqual(a.asked, names)
}
/** A tick that waits for the render would last 20 s here. */
const quickly = (work, what) => Promise.race([work, new Promise((_resolve, reject) => { setTimeout(() => reject(new Error(`${what} waits for the preview`)), 10_000).unref() })])

await test('a slow preview does not hold up the saving of other notes, nor of its own', async () => {
  const a = await slowPreview()
  await a.edit(a.second, '# B\n\nedit\n')
  await quickly(a.sessions.tick(), 'saving another note')
  await asks(a, ['Langsam.fanote'])
  assert.equal(await (await readArchive(a.other)).readText('note.md'), '# B\n\nedit\n')
  // One at a time: the other note's preview is due as well.
  a.second.lastEditAt = Date.now() - 600_000
  await quickly(a.sessions.tick(), 'a tick')
  assert.deepEqual(a.asked, ['Langsam.fanote'])
  a.finish(RENDERED)
  await a.sessions.previewWork
  const done = await readArchive(a.slow)
  assert.deepEqual([text(await done.read('preview.pdf')), done.manifest.preview.source], [text(RENDERED), done.manifest.contentHash])
  await quickly(a.sessions.tick(), 'a tick')
  await asks(a, ['Langsam.fanote', 'Andere.fanote'])
  // Edited while its preview is made: the edit is saved at once and the preview of the old text is not used.
  await a.edit(a.second, '# B\n\nnewer\n')
  await quickly(a.sessions.tick(), 'saving the note itself')
  assert.equal(await (await readArchive(a.other)).readText('note.md'), '# B\n\nnewer\n')
  a.finish(RENDERED)
  await a.sessions.previewWork
  const newer = await readArchive(a.other)
  assert.equal(await newer.readText('note.md'), '# B\n\nnewer\n')
  assert.notEqual(newer.manifest.preview.source, newer.manifest.contentHash, 'the preview still counts as old')
  a.sessions.stop()
})

await test('a note is not closed by a tick while its preview is made; closed by the app, the preview is dropped', async () => {
  const a = await slowPreview()
  a.sessions.timings.closeCleanAfterMs = 0
  await quickly(a.sessions.tick(), 'a tick')
  await asks(a, ['Langsam.fanote'])
  await quickly(a.sessions.tick(), 'a tick')
  assert.equal(a.sessions.get(a.slow), a.first)
  assert.equal(a.sessions.get(a.other), null)
  await quickly(a.sessions.close(a.slow), 'closing')
  const before = sha(await fsp.readFile(a.slow))
  a.finish(RENDERED)
  await a.sessions.previewWork
  assert.equal(sha(await fsp.readFile(a.slow)), before)
  a.sessions.stop()
})

/** No preview is being made any more: the next note may have one. */
const free = async (a, what) => {
  for (const end = Date.now() + 5_000; a.sessions.previewOf && Date.now() < end;) await new Promise((resolve) => { setTimeout(resolve, 5) })
  assert.equal(a.sessions.previewOf, null, what)
}

await test('a preview that never ends blocks no other note, before or after its note is closed', async () => {
  // Its time is up: the others go on, and what comes later is not used and does not end the preview made by then.
  const a = await slowPreview()
  Object.assign(a.sessions.timings, { previewLimitMs: 300, previewRetryMs: 0 })
  await quickly(a.sessions.tick(), 'a tick')
  await asks(a, ['Langsam.fanote'])
  const late = a.finisher()
  const work = a.sessions.previewWork
  const before = sha(await fsp.readFile(a.slow))
  await free(a, 'the time is up')
  a.sessions.timings.previewLimitMs = 60_000
  a.second.lastEditAt = Date.now() - 600_000
  await quickly(a.sessions.tick(), 'a tick')
  await asks(a, ['Langsam.fanote', 'Andere.fanote'])
  const next = a.sessions.previewOf
  assert.equal(next.session, a.second)
  late(RENDERED)
  await work
  assert.equal(sha(await fsp.readFile(a.slow)), before, 'the late preview is dropped')
  assert.equal(a.sessions.previewOf, next, 'and the next one still has the place')
  a.finish(RENDERED)
  await a.sessions.previewWork
  assert.equal(text(await (await readArchive(a.other)).read('preview.pdf')), text(RENDERED))
  a.sessions.stop()

  // Closed, or renamed by the app, meanwhile: the place is free at once.
  for (const leave of ['close', 'forget']) {
    const b = await slowPreview()
    await quickly(b.sessions.tick(), 'a tick')
    await asks(b, ['Langsam.fanote'])
    await quickly(b.sessions[leave](b.slow), leave)
    assert.equal(b.sessions.previewOf, null, leave)
    b.second.lastEditAt = Date.now() - 600_000
    await quickly(b.sessions.tick(), 'a tick')
    await asks(b, ['Langsam.fanote', 'Andere.fanote'])
    b.sessions.stop()
  }
})

await test('a preview stuck before its render (a drive that does not answer) blocks no other note and is not started again', async () => {
  const a = await slowPreview()
  Object.assign(a.sessions.timings, { previewLimitMs: 300, previewRetryMs: 0, closeCleanAfterMs: 0, sessionTickMs: 200 })
  const flush = a.sessions.flush.bind(a.sessions)
  let hung = 0
  a.sessions.flush = (archivePath, reason) => {
    if (reason !== 'preview' || archivePath !== a.slow) return flush(archivePath, reason)
    hung += 1
    return new Promise(() => {})
  }
  a.second.lastEditAt = Date.now() - 600_000
  a.second.lastAccessAt = Date.now() + 500
  await quickly(a.sessions.tick(), 'a tick')
  await free(a, 'the time is up')
  assert.equal(a.sessions.get(a.slow), a.first)
  a.first.lastAccessAt = Date.now() - 1_000
  await quickly(a.sessions.tick(), 'a tick')
  await asks(a, ['Andere.fanote'])
  assert.equal(hung, 1, 'not started a second time')
  assert.equal(a.sessions.get(a.slow), null, 'the tick closes the note again')
  a.sessions.stop()
})

await test('quitting does not wait for a preview, saves every edit, and a preview that comes later writes nothing', async () => {
  const a = await slowPreview()
  await quickly(a.sessions.tick(), 'a tick')
  await asks(a, ['Langsam.fanote'])
  await a.edit(a.first, '# A\n\nlast\n')
  await a.edit(a.second, '# B\n\nlast\n')
  const results = await quickly(a.sessions.packAll({ budgetMs: 15_000 }), 'quitting')
  assert.deepEqual(results.map((item) => [item.error, item.skipped]), [[undefined, undefined], [undefined, undefined]])
  a.sessions.stop()
  const hashes = () => Promise.all([a.slow, a.other].map(async (file) => sha(await fsp.readFile(file))))
  const before = await hashes()
  a.finish(RENDERED)
  await a.sessions.previewWork
  assert.deepEqual(await hashes(), before)
  assert.equal(await (await readArchive(a.slow)).readText('note.md'), '# A\n\nlast\n')
  assert.equal(await (await readArchive(a.other)).readText('note.md'), '# B\n\nlast\n')
  // The next start finds nothing to repair.
  const next = manager(a.work)
  await next.recoverAll()
  assert.deepEqual((await fsp.readdir(a.vault)).sort(), ['Andere.fanote', 'Langsam.fanote'])
  next.stop()
})

await test('L1: moving the working copies of a moved vault is crash-safe (a failure at either step loses nothing)', async () => {
  for (const failing of ['record', 'folder']) {
    const { vault, work } = await fresh()
    const file = path.join(vault, 'Zelle.fanote')
    await makeArchive(file, { entries: { 'note.md': utf8('alt') } })
    const before = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
    const mapped = await before.resolve('Zelle.md', async (relative) => ({ root: vault, target: path.join(vault, ...relative.split('/')), relativePath: relative }))
    await fsp.writeFile(mapped.target, `ungepackt (${failing})`)
    const oldDirectory = before.sessions(vault).sessionDir(file)
    before.stop()
    const moved = `${vault}-neu`
    await fsp.rename(vault, moved)
    let tripped = false
    await withFsFaults({
      rename: (real) => async (from, to) => {
        const hit = failing === 'record'
          ? path.basename(String(to)) === 'session.json' && path.basename(String(from)).startsWith('.fanotes-')
          : path.resolve(String(from)) === oldDirectory
        if (hit && !tripped) {
          tripped = true
          throw Object.assign(new Error('EIO: the app was killed here (injected)'), { code: 'EIO' })
        }
        return real(from, to)
      },
    }, async () => {
      const crashed = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
      await crashed.recover(moved).catch(() => null)
      crashed.stop()
    })
    assert.ok(tripped, `the ${failing} step failed`)
    const next = new FanoteVault({ userDataDir: work, appVersion: 'test', timings: { tickMs: 1_000_000 } })
    await next.recover(moved)
    assert.equal(await (await readArchive(path.join(moved, 'Zelle.fanote'))).readText('note.md'), `ungepackt (${failing})`)
    next.stop()
  }
})

/** `slow` moves the working copy `directory` into `.trash/`; after that folder was made, and before the move, `other` runs to its end. */
const whileMovedToTrash = async (directory, slow, other) => {
  const files = require('node:fs/promises')
  const rename = files.rename
  let came = false
  files.rename = async (from, to) => {
    if (!came && from === directory && path.basename(path.dirname(to)) === '.trash') { came = true; await other() }
    return rename(from, to)
  }
  try { return await slow() } finally { files.rename = rename; assert.ok(came, 'the other note came in between') }
}
const twoOpen = async () => {
  const { vault, work } = await fresh()
  const [file, other] = ['Eins.fanote', 'Zwei.fanote'].map((name) => path.join(vault, name))
  for (const target of [file, other]) await makeArchive(target, { entries: { 'note.md': utf8('alt') } })
  const sessions = manager(work)
  const session = await sessions.open(file)
  await sessions.open(other)
  return { work, file, other, sessions, session }
}

await test('a note reloads after a sync while another one is closed: the new version is shown at once', async () => {
  const { work, file, other, sessions, session } = await twoOpen()
  await makeArchive(file, { entries: { 'note.md': utf8('vom Tablet') } })
  assert.deepEqual(await whileMovedToTrash(session.directory, () => sessions.archiveChanged(file), () => sessions.close(other)), { action: 'reloaded' })
  assert.equal(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'vom Tablet')
  assert.deepEqual(await fsp.readdir(work), [path.basename(session.directory)])
  sessions.stop()
})

await test('two notes are closed at the same time: no working copy is left behind', async () => {
  const { work, file, other, sessions, session } = await twoOpen()
  assert.deepEqual(await whileMovedToTrash(session.directory, () => sessions.close(file), () => sessions.close(other)), { closed: true })
  assert.deepEqual(await fsp.readdir(work), [])
  sessions.stop()
})

/** The next `mkdir` that makes `name` finds it there, and another note removes it before `mkdir` has looked at it: ENOENT, as Node says it. */
const removedWithinMkdir = async (name, action) => {
  const files = require('node:fs/promises')
  const { mkdir } = files
  let times = 0
  files.mkdir = async (target, options) => {
    if (!times && String(target).split(path.sep).includes(name)) { times += 1; throw Object.assign(new Error(`ENOENT: no such file or directory, mkdir '${target}'`), { code: 'ENOENT' }) }
    return mkdir(target, options)
  }
  try { return await action() } finally { files.mkdir = mkdir; assert.equal(times, 1, `${name} was removed once`) }
}

await test('the folder for old or new working copies goes away within mkdir: a note is closed, opened and reloaded all the same', async () => {
  const { work, file, other, sessions } = await twoOpen()
  assert.deepEqual(await removedWithinMkdir('.trash', () => sessions.close(file)), { closed: true })
  assert.deepEqual(await fsp.readdir(work), [path.basename(sessions.get(other).directory)])
  const again = await removedWithinMkdir('.staging', () => sessions.open(file))
  assert.equal(await fsp.readFile(sessions.entryPath(again, 'note.md'), 'utf8'), 'alt')
  await makeArchive(file, { entries: { 'note.md': utf8('vom Tablet') } })
  assert.deepEqual(await removedWithinMkdir('.trash', () => sessions.archiveChanged(file)), { action: 'reloaded' })
  assert.equal(await fsp.readFile(sessions.entryPath(sessions.get(file), 'note.md'), 'utf8'), 'vom Tablet')
  sessions.stop()
})

await test('a working copy that is gone already is not waited for', async () => {
  const { sessions, session } = await twoOpen()
  await fsp.rm(session.directory, { recursive: true })
  await assert.rejects(sessions.moveToTrash(session.directory), { code: 'ENOENT' })
  sessions.stop()
})

await test('L2: open() never returns the recovered working copy of another file whose name folds to the same key', async () => {
  const { vault, work } = await fresh()
  const kelvin = path.join(vault, 'Kelvin.fanote')
  const plain = path.join(vault, 'kelvin.fanote')
  await makeArchive(kelvin, { entries: { 'note.md': utf8('Kelvin-Zeichen') } })
  await makeArchive(plain, { entries: { 'note.md': utf8('kleines k') } })
  const first = manager(work, { caseInsensitive: true })
  const session = await first.open(kelvin)
  await fsp.writeFile(first.entryPath(session, 'note.md'), 'Kelvin-Zeichen, ungepackt')
  first.stop()
  const second = manager(work, { caseInsensitive: true })
  const realWrite = store.writeFanoteFile
  store.writeFanoteFile = async () => { throw Object.assign(new Error('ENOSPC (injected)'), { code: 'ENOSPC' }) }
  try {
    await assert.rejects(second.open(plain), (error) => error.code === 'fanote-path-ambiguous')
  } finally {
    store.writeFanoteFile = realWrite
  }
  const own = await second.open(kelvin)
  assert.equal(text(await fsp.readFile(second.entryPath(own, 'note.md'))), 'Kelvin-Zeichen, ungepackt')
  assert.equal(await (await readArchive(plain)).readText('note.md'), 'kleines k')
  second.stop()
})

if (process.argv.includes('--big')) {
  await test('50 MB PDF note: open, edit ink, pack, and memory', async () => {
    const { vault, work } = await fresh()
    const file = path.join(vault, 'Gross.fanote')
    const pdf = Buffer.concat([Buffer.from('%PDF-1.7\n'), randomBytes(50 * 1024 * 1024)])
    await makeArchive(file, { kind: 'pdf', entries: { 'document.pdf': new Uint8Array(pdf), 'note.famd': utf8('{"ink":[]}') }, preview: { bytes: new Uint8Array(pdf), input: 'current' } })
    global.gc?.()
    const rssBefore = process.memoryUsage().rss
    const sessions = manager(work)
    let started = performance.now()
    const session = await sessions.open(file)
    const openMs = performance.now() - started
    await fsp.writeFile(sessions.entryPath(session, 'note.famd'), '{"ink":[{"points":[1,2,3]}]}')
    await sessions.markEdited(file)
    started = performance.now()
    const packed = await sessions.pack(file)
    const packMs = performance.now() - started
    const rssPeak = process.memoryUsage().rss
    assert.equal(packed.written, true)
    started = performance.now()
    await sessions.close(file)
    const closeMs = performance.now() - started
    const archive = await readArchive(file)
    assert.equal(sha(await archive.read('document.pdf')), sha(pdf))
    console.log(`  50 MB PDF note: open ${openMs.toFixed(0)} ms, pack ${packMs.toFixed(0)} ms, close ${closeMs.toFixed(0)} ms, archive ${(archive.directory.entries.length)} entries, RSS +${((rssPeak - rssBefore) / 1048576).toFixed(0)} MB`)
    sessions.stop()
  })
}

rmSync(scratch, { recursive: true, force: true })
for (const [status, name, error] of results) {
  console.log(`${status} ${name}`)
  if (error) console.log(error)
}
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`\nfanote sessions: ${results.length - failed}/${results.length} passed`)
process.exit(failed ? 1 : 0)
