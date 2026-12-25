// The nightly backup stores only what changed: unchanged note bodies are hard links between finished backups. Made-up data only.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, closeSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { root as auditRoot, walk } from './site-audit/read.mjs'
import { checkBackups, isBody, linkBackups, listBackups, readManifest, restoreBackup, runBackup } from './scripts/sync-backup.mjs'

const SCRIPT = fileURLToPath(new URL('./scripts/sync-backup.mjs', import.meta.url))
const flush = async () => {}
const night = (number) => new Date(Date.UTC(2026, 10, number, 3, 45))
const names = (root, prefix = '') => readdirSync(join(root, prefix), { withFileTypes: true })
  .flatMap((entry) => (entry.isDirectory() ? names(root, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`])).sort()
const inode = (path) => { const info = lstatSync(path); return `${info.dev}:${info.ino}` }
const inodes = (root) => new Set(names(root).map((name) => inode(join(root, name))))
/** Every file with its content, as one comparable value. */
const state = (root) => Object.fromEntries(names(root).map((name) => [name, createHash('sha256').update(readFileSync(join(root, name))).digest('hex')]))
/** Content, inode, mode and times: nothing about a file may change. */
const exact = (root) => Object.fromEntries(names(root).map((name) => { const info = lstatSync(join(root, name)); return [name, `${inode(join(root, name))} ${info.mode} ${info.mtimeMs} ${info.nlink} ${info.size}`] }))

const world = (t) => {
  const root = mkdtempSync(join(tmpdir(), 'sync-backup-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const source = join(root, 'sync')
  const dest = join(root, 'backups')
  const account = `accounts/${'a'.repeat(32)}`
  const put = (name, content) => {
    // As the server does it: a new file under a temporary name, renamed over the old one.
    const path = join(source, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(`${path}.x`, content, { mode: 0o600 })
    renameSync(`${path}.x`, path)
  }
  let revision = 0
  const row = (id, deleted = false) => { revision += 1; const line = `${JSON.stringify({ id, revision, deleted })}\n`; mkdirSync(join(source, account), { recursive: true }); appendFileSync(join(source, account, 'changes.jsonl'), line) }
  /** A saved note: the old body goes to `revisions`, the log is written in place. */
  const save = (id, content) => {
    const body = join(source, account, 'blobs', id)
    if (existsSync(body)) put(`${account}/revisions/${id}/${revision}`, readFileSync(body))
    put(`${account}/blobs/${id}`, content)
    row(id)
  }
  const remove = (id) => { unlinkSync(join(source, account, 'blobs', id)); row(id, true) }
  put(`${account}/account.json`, '{"v":2}')
  put(`${account}/index.json`, '{"revision":0,"entries":[]}')
  const backup = (options = {}) => runBackup({ source, dest, flush, ...options })
  return { root, source, dest, account, put, save, remove, backup, day: (stamp) => join(dest, stamp), body: (stamp, id) => join(dest, stamp, account, 'blobs', id) }
}
const damage = (path) => {
  // The disk changes bytes: same file, same size, same time.
  const info = statSync(path)
  const file = openSync(path, 'r+')
  writeSync(file, Buffer.from([readFileSync(path)[0] ^ 0xff]), 0, 1, 0)
  closeSync(file)
  utimesSync(path, info.atime, info.mtime)
}

test('ten nights: every kept night is whole, only changes are stored, the live store is never touched', async (t) => {
  const { root, source, dest, save, remove, put, account, backup, day, body } = world(t)
  const states = new Map()
  for (let note = 0; note < 40; note += 1) save(`n${note}`, randomBytes(3000 + note))
  put('user-shares/s1/files.json', '{}')
  put('user-shares/s1/blobs/f.v1', randomBytes(5000))
  let damagedOn = null
  for (let number = 1; number <= 10; number += 1) {
    if (number > 1) {
      save('n1', randomBytes(3100))
      save(`n${number}`, randomBytes(2900))
      save(`new${number}`, randomBytes(4000))
      remove(`n${30 + number - 1}`)
    }
    if (number === 5) {
      // This night breaks off in the middle.
      let links = 0
      const linkFile = async (from, to) => { links += 1; if (links === 10) throw Object.assign(new Error('gone'), { code: 'EIO' }); linkSync(from, to) }
      const before = await listBackups(dest)
      await assert.rejects(backup({ now: night(number), linkFile }), /^Error: Sicherung unvollständig \(EIO\)\.$/u)
      assert.equal(links, 10)
      assert.deepEqual(await listBackups(dest), before)
      continue
    }
    if (number === 7) { damagedOn = (await listBackups(dest)).at(-1); damage(body(damagedOn, 'n20')) }
    const live = exact(source)
    const done = await backup({ now: night(number) })
    assert.deepEqual(exact(source), live, 'nothing in the live store changed')
    states.set(done.stamp, state(source))
    assert.deepEqual(state(day(done.stamp)), states.get(done.stamp))
    const shared = [...inodes(source)].filter((one) => inodes(dest).has(one))
    assert.deepEqual(shared, [], 'no file is shared with the live store')
    assert.equal(done.damaged, number === 7 ? 1 : 0)
    if (number === 1) assert.equal(done.linked, 0)
    else {
      // Three new bodies for each day since the last backup and the four tables. The old versions that moved to `revisions` were
      // in that backup under another name and are linked. The damaged file is copied anew.
      assert.equal(done.copied, 3 * (number === 6 ? 2 : 1) + 4 + (number === 7 ? 1 : 0), `night ${number}: only what changed is copied`)
      assert.equal(done.linked + done.copied, done.files)
      assert.ok(done.copiedBytes < 30_000, String(done.copiedBytes))
    }
  }
  const kept = await listBackups(dest)
  assert.equal(kept.length, 7)
  assert.deepEqual(kept, [...states.keys()].slice(-7))
  for (const stamp of kept) {
    const wanted = states.get(stamp)
    const got = state(day(stamp))
    // The damaged file lives on in the days that share it, and nowhere else.
    if (stamp <= damagedOn) { const place = `${account}/blobs/n20`; assert.notEqual(got[place], wanted[place]); delete got[place]; delete wanted[place] }
    assert.deepEqual(got, wanted, `${stamp} is as it was that night`)
  }
  const checked = await checkBackups({ dest, names: true })
  assert.deepEqual(checked.backups.filter((one) => one.damaged).map((one) => [one.stamp, one.names]), kept.filter((stamp) => stamp <= damagedOn).map((stamp) => [stamp, [`${account}/blobs/n20`]]))
  for (const [index, stamp] of [kept[0], kept.at(-1)].entries()) {
    const target = join(root, `restored${index}`)
    const restored = await restoreBackup({ archive: day(stamp), dest: target })
    const got = state(target)
    if (!index) delete got[`${account}/blobs/n20`]
    assert.deepEqual(got, states.get(stamp))
    assert.deepEqual([restored.checkedByList, restored.damaged], [true, index ? 0 : 1])
    assert.deepEqual([...inodes(target)].filter((one) => inodes(dest).has(one)), [], 'a restore copies')
    assert.equal(names(target).some((name) => name.includes('manifest')), false)
  }
})

test('writing into a restored store changes no backup', async (t) => {
  const { root, dest, account, save, backup, day } = world(t)
  save('a', 'one')
  const first = await backup({ now: night(1) })
  const second = await backup({ now: night(2) })
  const before = exact(dest)
  const target = join(root, 'restored')
  await restoreBackup({ archive: day(second.stamp), dest: target })
  damage(join(target, account, 'blobs', 'a'))
  appendFileSync(join(target, account, 'changes.jsonl'), 'x')
  chmodSync(join(target, account, 'blobs', 'a'), 0o400)
  assert.deepEqual(exact(dest), before)
  assert.deepEqual(state(day(first.stamp)), state(day(second.stamp)))
  await assert.rejects(restoreBackup({ archive: day(second.stamp), dest: join(day(second.stamp), 'inside') }))
})

test('same size and same time is not the same content', async (t) => {
  const { source, account, save, backup, body } = world(t)
  save('a', 'AAAA')
  const time = new Date('2026-01-01T00:00:00Z')
  utimesSync(join(source, account, 'blobs', 'a'), time, time)
  const first = await backup({ now: night(1) })
  utimesSync(body(first.stamp, 'a'), time, time)
  writeFileSync(join(source, account, 'blobs', 'a'), 'BBBB')
  utimesSync(join(source, account, 'blobs', 'a'), time, time)
  const second = await backup({ now: night(2) })
  assert.equal(readFileSync(body(second.stamp, 'a'), 'utf8'), 'BBBB')
  assert.equal(readFileSync(body(first.stamp, 'a'), 'utf8'), 'AAAA')
  assert.equal(second.damaged, 0, 'a changed file is not a damaged one')
})

test('only bodies are linked: tables, logs, unfinished uploads and unknown files are copied every night', async (t) => {
  const { account, put, save, backup, day } = world(t)
  save('a', 'body')
  put(`${account}/held/a/3`, 'held')
  put(`${account}/quarantine/a/4`, 'refused')
  const copied = [`${account}/account.json`, `${account}/changes.jsonl`, `${account}/index.json`, `${account}/partials/u/body.bin`, `${account}/partials/u/meta.json`, `${account}/blobs/a.1.ff.tmp`, `${account}/blobs/a.ff.upload`, 'live-rooms/r/live.json', 'emails/e', 'store.db']
  for (const name of copied) if (!name.endsWith('changes.jsonl')) put(name, 'x')
  const first = await backup({ now: night(1) })
  const second = await backup({ now: night(2) })
  const shared = names(day(first.stamp)).filter((name) => inode(join(day(first.stamp), name)) === inode(join(day(second.stamp), name)))
  assert.deepEqual(shared, [`${account}/blobs/a`, `${account}/held/a/3`, `${account}/quarantine/a/4`])
  assert.ok(copied.every((name) => !isBody(name)))
})

test('a damaged backup file is not linked, also without a list, and is reported when there is one', async (t) => {
  for (const list of [true, false]) {
    const { dest, save, backup, body } = world(t)
    save('a', 'the note')
    const first = await backup({ now: night(1) })
    damage(body(first.stamp, 'a'))
    if (!list) unlinkSync(join(dest, `${first.stamp}.manifest`))
    const second = await backup({ now: night(2) })
    assert.equal(readFileSync(body(second.stamp, 'a'), 'utf8'), 'the note')
    assert.deepEqual([second.checkedByList, second.damaged], [list, list ? 1 : 0])
    assert.equal((await backup({ now: night(3) })).damaged, 0, 'the new copy is good')
    assert.equal(lstatSync(body(second.stamp, 'a')).nlink, 2, 'and is linked from then on')
  }
})

test('a damaged file that the store does not hold any more is reported too', async (t) => {
  const { save, remove, backup, body } = world(t)
  save('a', 'the note')
  save('b', 'stays')
  const first = await backup({ now: night(1) })
  damage(body(first.stamp, 'a'))
  remove('a')
  assert.equal((await backup({ now: night(2) })).damaged, 1)
})

test('a list that is damaged is not believed', async (t) => {
  const { dest, save, backup, day } = world(t)
  save('a', 'the note')
  const first = await backup({ now: night(1) })
  assert.equal((await readManifest(day(first.stamp))).size, 4)
  // Still readable, but one hash is another one.
  const list = join(dest, `${first.stamp}.manifest`)
  writeFileSync(list, readFileSync(list, 'utf8').replace(/"h":"(.)/u, (_, digit) => `"h":"${digit === '0' ? '1' : '0'}`))
  assert.equal(await readManifest(day(first.stamp)), null)
  const second = await backup({ now: night(2) })
  assert.deepEqual([second.checkedByList, second.linked, second.damaged], [false, 1, 0])
})

test('a backup that shares files with the live store is no source of links', async (t) => {
  const { source, dest, account, save, backup, body } = world(t)
  save('a', 'the note')
  // Somebody made this "backup" with links.
  mkdirSync(join(dest, '20261031T034500Z', account, 'blobs'), { recursive: true })
  linkSync(join(source, account, 'blobs', 'a'), body('20261031T034500Z', 'a'))
  const done = await backup({ now: night(1) })
  assert.equal(done.linked, 0)
  assert.notEqual(inode(body(done.stamp, 'a')), inode(join(source, account, 'blobs', 'a')))
})

test('another mode gives a new file, the old backup keeps its own', async (t) => {
  const { source, account, save, backup, body } = world(t)
  save('a', 'the note')
  const first = await backup({ now: night(1) })
  chmodSync(join(source, account, 'blobs', 'a'), 0o640)
  const second = await backup({ now: night(2) })
  assert.deepEqual([first, second].map(({ stamp }) => lstatSync(body(stamp, 'a')).mode & 0o777), [0o600, 0o640])
})

test('without hard links everything is copied as before', async (t) => {
  for (const code of ['EXDEV', 'EPERM', 'ENOTSUP']) {
    const { source, save, backup, day } = world(t)
    for (const id of ['a', 'b', 'c']) save(id, `note ${id}`)
    await backup({ now: night(1) })
    let asked = 0
    const done = await backup({ now: night(2), linkFile: async () => { asked += 1; throw Object.assign(new Error('no'), { code }) } })
    // EPERM can be about one file (another owner), so the others are still tried.
    assert.deepEqual([asked, done.linked, done.copied], [code === 'EPERM' ? 3 : 1, 0, done.files])
    assert.deepEqual(state(day(done.stamp)), state(source))
  }
})

test('the disk needs room for what is written, not for the whole store', async (t) => {
  const { source, dest, save, backup, day } = world(t)
  for (let note = 0; note < 20; note += 1) save(`n${note}`, randomBytes(100_000))
  await backup({ now: night(1) })
  save('new', randomBytes(100_001))
  const before = exact(dest)
  const reserve = 1_000_000
  // 2.1 MB store, 140 kB really new.
  let links = 0
  await assert.rejects(backup({ now: night(2), reserve, free: async () => reserve + 100_000, linkFile: async (from, to) => { links += 1; linkSync(from, to) } }), /zu wenig freier Speicherplatz/u)
  assert.equal(links, 0, 'known before the first file')
  assert.deepEqual(exact(dest), before, 'nothing is left behind')
  const done = await backup({ now: night(2), reserve, free: async () => reserve + 140_000 })
  assert.deepEqual(state(day(done.stamp)), state(source))
  // It becomes full while the backup runs: links that turn out to be impossible need room as well.
  await assert.rejects(backup({ now: night(3), reserve, free: async () => reserve + 60_000, linkFile: async () => { throw Object.assign(new Error('no'), { code: 'EXDEV' }) } }), /zu wenig freier Speicherplatz/u)
  assert.deepEqual(await listBackups(dest), [night(1), night(2)].map((date) => date.toISOString().replace(/[-:]|\.\d{3}/gu, '')))
})

test('a killed run counts for nothing: not as a backup, not as a source, and its lock does not last', async (t) => {
  const { source, dest, save, backup, day } = world(t)
  for (let note = 0; note < 30; note += 1) save(`n${note}`, `note ${note}`)
  const first = await backup({ now: night(1) })
  save('n1', 'changed')
  const code = `import { runBackup } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}; import { linkSync, writeFileSync } from 'node:fs'
    let links = 0
    await runBackup({ source: ${JSON.stringify(source)}, dest: ${JSON.stringify(dest)}, now: new Date(${night(2).getTime()}), linkFile: async (a, b) => { linkSync(a, b); links += 1; if (links === 12) { process.stdout.write('half'); await new Promise((resolve) => setTimeout(resolve, 60_000)) } } })`
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', 'inherit'] })
  await new Promise((resolve) => child.stdout.once('data', resolve))
  await assert.rejects(backup({ now: night(3) }), /Eine andere Sicherung läuft gerade/u, 'one run at a time')
  await assert.rejects(linkBackups({ dest, flush }), /Eine andere Sicherung läuft gerade/u)
  const ended = new Promise((resolve) => child.once('exit', resolve))
  child.kill('SIGKILL')
  await ended
  const left = readdirSync(dest)
  assert.ok(left.some((name) => name.endsWith('.partial')) && left.includes('.lock'))
  assert.deepEqual(await listBackups(dest), [first.stamp])
  const next = await backup({ now: night(3) })
  assert.equal(next.linkedTo, first.stamp)
  assert.deepEqual(state(day(next.stamp)), state(source))
  assert.deepEqual(readdirSync(dest).sort(), [first.stamp, `${first.stamp}.manifest`, next.stamp, `${next.stamp}.manifest`])
})

test('a rotation that was cut short never leaves half a day that counts', async (t) => {
  const { dest, save, backup } = world(t)
  save('a', 'the note')
  await backup({ now: night(1) })
  const second = await backup({ now: night(2) })
  // Where a killed rotation stops: the name is gone first, the files after.
  renameSync(join(dest, '20261101T034500Z'), join(dest, '20261101T034500Z.partial'))
  assert.deepEqual(await listBackups(dest), [second.stamp])
  const third = await backup({ now: night(3) })
  assert.deepEqual(readdirSync(dest).filter((name) => name.startsWith('20261101')), [])
  assert.equal((await checkBackups({ dest })).damaged, 0)
  assert.equal(third.linked, 1)
})

test('a rotation that fails halfway: the day does not count, the new backup does', { skip: process.getuid?.() === 0 }, async (t) => {
  const { dest, account, save, backup, day } = world(t)
  save('a', 'the note')
  const first = await backup({ now: night(1) })
  const stuck = (stamp) => join(day(stamp), account, 'blobs')
  chmodSync(stuck(first.stamp), 0o500)
  await assert.rejects(backup({ now: night(2), keep: 1 }), /^Error: Sicherung unvollständig \((?:EACCES|EPERM)\)\.$/u)
  assert.deepEqual(await listBackups(dest), [night(2).toISOString().replace(/[-:]|\.\d{3}/gu, '')])
  assert.equal((await checkBackups({ dest })).damaged, 0)
  chmodSync(stuck(`${first.stamp}.partial`), 0o700)
  assert.equal((await backup({ now: night(3), keep: 1 })).kept, 1)
  assert.equal(readdirSync(dest).length, 2)
})

test('a note saved during the backup: the table and the bodies belong together', async (t) => {
  const { source, save, backup, day, put } = world(t)
  for (const id of ['a', 'b', 'c']) save(id, `${id} one`)
  // The table names the body a share holds; the server writes the new body, then the table, then removes the old body.
  const table = 'user-shares/s1/files.json'
  put('user-shares/s1/blobs/f.v1', 'version one')
  put(table, JSON.stringify({ blob: 'f.v1' }))
  await backup({ now: night(1) })
  let changed = false
  const linkFile = async (from, to) => {
    linkSync(from, to)
    if (changed || !to.endsWith('f.v1')) return
    changed = true
    put('user-shares/s1/blobs/f.v2', 'version two')
    put(table, JSON.stringify({ blob: 'f.v2' }))
    unlinkSync(join(source, 'user-shares/s1/blobs/f.v1'))
  }
  const done = await backup({ now: night(2), linkFile })
  assert.equal(changed, true)
  assert.equal(done.busyFolders, 0)
  const copy = join(day(done.stamp), 'user-shares/s1')
  assert.equal(readFileSync(join(copy, 'blobs', JSON.parse(readFileSync(join(copy, 'files.json'), 'utf8')).blob), 'utf8'), 'version two')
  assert.deepEqual(names(copy), ['blobs/f.v2', 'files.json'])
  assert.deepEqual(state(day(done.stamp)), state(source))
  assert.equal((await checkBackups({ dest: dirname(day(done.stamp)) })).damaged, 0, 'the list describes what is there')
})

test('the audit counts the bytes of a file that several days share once', async (t) => {
  const { dest, save, backup } = world(t)
  save('a', randomBytes(50_000))
  for (const number of [1, 2, 3]) await backup({ now: night(number) })
  const [each, once] = [walk(auditRoot(dest)), walk(auditRoot(dest), { once: true })]
  assert.equal(each.files, once.files)
  assert.equal(each.bytes - once.bytes, 100_000)
})

test('a dry run reads and counts, and writes nothing', async (t) => {
  const { dest, save, backup } = world(t)
  save('a', 'the note')
  assert.equal((await backup({ now: night(1), dryRun: true })).copied, 4)
  assert.equal(existsSync(dest), false)
  await backup({ now: night(1) })
  save('b', 'another')
  const before = exact(dest)
  const plan = await backup({ now: night(2), dryRun: true })
  assert.deepEqual([plan.linked, plan.copied], [1, 4])
  assert.deepEqual(exact(dest), before)
  assert.deepEqual(((done) => [done.linked, done.copied])(await backup({ now: night(2) })), [1, 4])
})

test('link: full copies of finished days become links, every day stays byte for byte', async (t) => {
  const { dest, account, save, backup, day, body } = world(t)
  const noLinks = async () => { throw Object.assign(new Error('no'), { code: 'EXDEV' }) }
  for (let note = 0; note < 10; note += 1) save(`n${note}`, randomBytes(9000))
  const stamps = []
  for (let number = 1; number <= 4; number += 1) {
    save('n0', randomBytes(9000))
    stamps.push((await backup({ now: night(number), linkFile: noLinks })).stamp)
  }
  chmodSync(body(stamps[2], 'n5'), 0o640)
  damage(body(stamps[1], 'n6'))
  mkdirSync(join(dest, '20261105T034500Z.partial', account, 'blobs'), { recursive: true })
  writeFileSync(body('20261105T034500Z.partial', 'n1'), readFileSync(body(stamps[0], 'n1')))
  const days = () => stamps.map((stamp) => [state(day(stamp)), names(day(stamp)).map((name) => lstatSync(join(day(stamp), name)).mode)])
  const content = days()
  const before = exact(dest)
  const plan = await linkBackups({ dest, dryRun: true, flush })
  assert.deepEqual(exact(dest), before, 'the dry run changes nothing')
  assert.equal(plan.otherOwnerOrMode, 1)
  const done = await linkBackups({ dest, flush })
  assert.deepEqual({ ...done, dryRun: true }, plan, 'the dry run told what happens')
  assert.deepEqual(days(), content, 'content and modes of every day')
  assert.equal(new Set(stamps.map((stamp) => inode(body(stamp, 'n1')))).size, 1)
  assert.equal(new Set(stamps.map((stamp) => inode(body(stamp, 'n0')))).size, 4, 'different versions stay apart')
  assert.notEqual(inode(body(stamps[1], 'n6')), inode(body(stamps[0], 'n6')), 'a damaged file is not equal and stays apart')
  assert.equal(new Set(stamps.map((stamp) => inode(join(day(stamp), account, 'account.json')))).size, 4, 'tables are not linked')
  assert.equal(done.freedBytes, done.linked * 12288)
  assert.equal(readdirSync(dest).some((name) => name.startsWith('.')), false)
  assert.deepEqual(((again) => [again.linked, again.freedBytes])(await linkBackups({ dest, flush })), [0, 0])
  // Removing the oldest day leaves the others whole.
  await backup({ now: night(6), keep: 2 })
  assert.deepEqual(state(day(stamps[3])), content[3][0])
})

test('many small files and a large one: little memory, and the second night writes almost nothing', { timeout: 300_000 }, async (t) => {
  const { source, dest, account, put, day } = world(t)
  const SMALL = 4000
  const LARGE = 300 * 1024 * 1024
  for (let note = 0; note < SMALL; note += 1) put(`${account}/blobs/s${note}`, `small ${note} `.repeat(20))
  put(`${account}/blobs/large`, '')
  const file = openSync(join(source, account, 'blobs', 'large'), 'w')
  const piece = randomBytes(1024 * 1024)
  for (let at = 0; at < LARGE; at += piece.length) { piece.writeUInt32LE(at, 0); writeSync(file, piece) }
  closeSync(file)
  const run = (number) => {
    const code = `import { runBackup } from ${JSON.stringify(pathToFileURL(SCRIPT).href)}
      const done = await runBackup({ source: ${JSON.stringify(source)}, dest: ${JSON.stringify(dest)}, now: new Date(${night(number).getTime()}), reserve: 0 })
      process.stdout.write(JSON.stringify({ ...done, memory: process.resourceUsage().maxRSS * 1024 }))`
    const start = Date.now()
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    return { ...JSON.parse(child.stdout), ms: Date.now() - start }
  }
  const first = run(1)
  const second = run(2)
  t.diagnostic(`first ${first.ms} ms, second ${second.ms} ms, memory ${Math.round(Math.max(first.memory, second.memory) / 1048576)} MB`)
  assert.deepEqual([second.linked, second.copied], [SMALL + 1, 2])
  assert.ok(second.copiedBytes < 1000)
  assert.ok(Math.max(first.memory, second.memory) < 220 * 1024 * 1024, 'the large file is never held in memory')
  assert.equal(inode(join(day(first.stamp), account, 'blobs/large')), inode(join(day(second.stamp), account, 'blobs/large')))
})

test('the command line: backup with the real disk flush, check, link', async (t) => {
  const { source, dest, save, body } = world(t)
  save('a', 'the note')
  const run = (...args) => { const done = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, FANOTES_SYNC_DIR: source, FANOTES_SYNC_BACKUP_DIR: dest } }); return { status: done.status, error: done.stderr, result: done.stdout && JSON.parse(done.stdout) } }
  const done = run('backup', '--keep', '7')
  assert.deepEqual([done.status, done.error, done.result.copied], [0, '', 4])
  assert.deepEqual([run('check').status, run('link', '--dry-run').result.linked], [0, 0])
  damage(body(done.result.stamp, 'a'))
  const bad = run('check')
  assert.equal(bad.status, 3)
  assert.doesNotMatch(bad.error + JSON.stringify(bad.result), /blobs/u, 'names only when asked for')
  assert.match(JSON.stringify(run('check', '--names').result), /blobs\/a/u)
})
