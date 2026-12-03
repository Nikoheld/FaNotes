// .fanote working copies (electron/fanote-sessions.cjs, docs/FANOTE_FORMAT.md section 7): open, edit, pack,
// deterministic bytes, no rewrite without change, verified atomic writes, preview state, crash recovery, merges with
// an archive that changed on disk, conflict copies, a deleted archive, and a 50 MB PDF note (timing + memory).
// Synthetic data in temp directories only.
// Run: node scripts/check-fanote-sessions.mjs [--big]   (--big adds the 50 MB measurement)
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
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
