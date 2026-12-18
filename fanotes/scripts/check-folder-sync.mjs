// The headless folder sync (folder-sync/): the real service, engine and host against the real sync server module, with
// a desktop as the second device. Synthetic data in temp folders only.
// Run: node scripts/check-folder-sync.mjs [--only <text>] [--unprotected guard|limit] [--large]
//   --unprotected   takes one protection out, to show that the checks for it fail without it
//   --large         adds the big folder: 20000 files, memory and the cost of a look (not in CI)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { makeAccount, makeDesktop, makeFolder, ORIGIN, PASSWORD, real, requests, scratch, sleep, sync } from './lib/folder-sync-harness.mjs'

const argument = (name) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1] }
const only = argument('--only')
const unprotected = argument('--unprotected')
const results = { passed: 0, failed: [] }
const started = Date.now()
const check = async (name, body) => {
  if (only && !name.includes(only)) return
  const at = Date.now()
  try {
    await body()
    results.passed += 1
    console.log(`  ok   ${name} (${Date.now() - at} ms)`)
  } catch (error) {
    results.failed.push(name)
    console.log(`  FAIL ${name}: ${(error?.stack ?? String(error)).split('\n').slice(0, 24).join('\n       ')}`)
  }
}
const folderOf = (account, options = {}) => makeFolder(account, { unprotected, ...options })
/** Names in the account, as the desktop has them after a sync. */
const inAccount = async (account) => { await account.desktop.sync(); return account.desktop.list() }
const fill = (place, count, prefix = 'notes') => { for (let index = 0; index < count; index += 1) place.write(`${prefix}/n${index}.md`, `# Note ${index}\n\nText ${index}\n`) }
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } })

// ── Two devices ───────────────────────────────────────────────────────────────────────────────────────────────────

await check('two-way sync with a desktop', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  account.desktop.write('Physik/Kräfte 😀.md', '# Kräfte\n')
  account.desktop.write('Physik/photo.png', 'not really a picture')
  await account.desktop.sync()
  nas.write('Copied in/letter.docx', 'office bytes')
  nas.write('Copied in/plain.md', '# Copied\n')
  assert.equal(await nas.turns(), 'ok')
  assert.equal(nas.read('Physik/Kräfte 😀.md'), '# Kräfte\n')
  assert.equal(nas.read('Physik/photo.png'), 'not really a picture')
  assert.deepEqual(await inAccount(account), ['Copied in/letter.docx', 'Copied in/plain.md', 'Physik/Kräfte 😀.md', 'Physik/photo.png'])
  assert.equal(account.desktop.read('Copied in/letter.docx'), 'office bytes')
  // Edit on each side, rename in the folder.
  account.desktop.write('Physik/Kräfte 😀.md', '# Kräfte\n\nvom Laptop\n')
  await account.desktop.sync()
  nas.write('Copied in/plain.md', '# Copied\n\nedited in the folder\n')
  fs.renameSync(nas.at('Copied in/letter.docx'), nas.at('letter renamed.docx'))
  await nas.turns(3)
  assert.equal(nas.read('Physik/Kräfte 😀.md'), '# Kräfte\n\nvom Laptop\n')
  assert.deepEqual(await inAccount(account), ['Copied in/plain.md', 'Physik/Kräfte 😀.md', 'Physik/photo.png', 'letter renamed.docx'])
  assert.equal(account.desktop.read('Copied in/plain.md'), '# Copied\n\nedited in the folder\n')
  // Its own device, its own name, and it says that it reads .fanote: it never holds up the account's conversion.
  const info = await account.desktop.engine.refreshAccount()
  assert.ok(info.devices.some((device) => device.name === 'Network folder'))
  assert.ok(requests.some(({ client }) => client === 'desktop/2026.12.1 (linux); formats=fanote1'))
  // The marker, the trash and the service's own files stay here.
  assert.ok(!account.desktop.list({ all: true }).some((name) => /marker|trash/u.test(name)))
  // Nothing changed: a turn costs no transfer.
  const before = { ...nas.current.counters }
  await nas.turns()
  for (const key of ['uploads', 'downloads', 'written', 'deletes']) assert.equal(nas.current.counters[key], before[key], key)
  // No name of a file in the log or in the status.
  const said = nas.logs.join('\n') + JSON.stringify(nas.statusFile())
  for (const word of ['Physik', 'Kräfte', 'photo', 'letter', 'plain']) assert.ok(!said.includes(word), word)
})

let shared = null
let sharedSince = 0
/** Another account: the server allows one 1200 requests in a minute. */
const nextAccount = async () => { shared = await makeAccount(); sharedSince = requests.length }
const fresh = async (options) => {
  if (!shared || requests.length - sharedSince > 400) await nextAccount()
  // The shared account is emptied, so each check starts with a small one.
  for (const name of shared.desktop.list()) await shared.desktop.removeNote(name)
  await shared.desktop.sync()
  return folderOf(shared, options)
}

await check('temporary and system files stay out', async () => {
  const nas = await fresh()
  for (const name of ['~$letter.docx', 'film.mp4.part', 'x.crdownload', 'y.tmp', '.DS_Store', '._plain.md', 'Thumbs.db', 'THUMBS.DB', 'desktop.ini', 'Desktop.ini', '#recycle/old.md', '@eaDir/a.md', '$RECYCLE.BIN/b.md', 'sub/.hidden', 'sub/~$x.xlsx', 'a\\b.md', 'con.md', 'what?.md']) nas.write(name, 'junk')
  nas.write('sub/real.md', '# real\n')
  assert.equal(await nas.turns(), 'ok')
  assert.deepEqual(await inAccount(shared), ['sub/real.md'])
  // The other way round: a file another device did put into the account under such a name is synced, and not being
  // listed is never taken for a delete.
  shared.desktop.write('download.part', 'kept by somebody')
  await shared.desktop.sync()
  await nas.turns(3)
  assert.equal(nas.read('download.part'), 'kept by somebody')
  nas.remove('download.part')
  await nas.turns(4)
  assert.ok((await inAccount(shared)).includes('download.part'))
})

await check('names Windows cannot hold, and names that differ only in case', async () => {
  const nas = await fresh()
  shared.desktop.write('a:b.md', '# colon\n')
  shared.desktop.write('Note.md', '# upper\n')
  await shared.desktop.sync()
  await nas.turns()
  shared.desktop.write('note.md', '# lower\n')
  await shared.desktop.sync()
  await nas.turns(3)
  assert.deepEqual(nas.list(), ['Note.md'])
  assert.equal(nas.read('Note.md'), '# upper\n')
  assert.deepEqual(await inAccount(shared), ['Note.md', 'a:b.md', 'note.md'])
  assert.equal(nas.statusFile().notSynced.name, 2)
})

await check('a file that grows is left alone until it rests', async () => {
  const nas = await fresh()
  for (let part = 1; part <= 5; part += 1) {
    nas.write('slow.bin', 'data\n'.padEnd(part * 400, 'x'))
    await nas.turn()
    await sleep(35)
    assert.equal(nas.current.counters.uploads, 0)
    assert.equal(nas.statusFile().stillBeingWritten, 1)
  }
  await nas.turns(2)
  assert.deepEqual(await inAccount(shared), ['slow.bin'])
  assert.equal(shared.desktop.read('slow.bin').length, 2000)
  // Coarse times: the same size and the same time, but the change time moved.
  const time = fs.statSync(nas.at('slow.bin')).mtimeMs
  nas.write('slow.bin', 'data\n'.padEnd(2000, 'y'), time)
  await nas.turns(3)
  await shared.desktop.sync()
  assert.ok(shared.desktop.read('slow.bin').endsWith('y'))
  // Grows while another device changes it: the version from there waits, nothing is written over the copy under way.
  shared.desktop.write('slow.bin', 'from the laptop')
  await shared.desktop.sync()
  nas.write('slow.bin', 'half a')
  await nas.turn()
  assert.equal(nas.read('slow.bin'), 'half a')
  nas.write('slow.bin', 'half a file is whole now')
  await nas.turns(3)
  const texts = nas.list().map((name) => nas.read(name)).sort()
  assert.deepEqual(texts, ['from the laptop', 'half a file is whole now'])
})

await check('a file another program has open', async () => {
  const nas = await fresh()
  nas.write('open.md', '# open\n')
  nas.context.fault = ({ op, target }) => { if (op === 'open' && target.endsWith('open.md')) throw Object.assign(new Error('busy'), { code: 'EBUSY' }) }
  assert.equal(await nas.turns(3), 'ok')
  assert.equal(nas.statusFile().notSynced.unreadable, 1)
  assert.deepEqual(await inAccount(shared), [])
  nas.context.fault = null
  await nas.turns(1)
  assert.deepEqual(await inAccount(shared), ['open.md'])
  // And the version from another device waits while the file cannot be replaced.
  shared.desktop.write('open.md', '# newer\n')
  await shared.desktop.sync()
  nas.context.fault = ({ op, target, to }) => { if (op === 'rename' && to === nas.at('open.md') && target !== to) throw Object.assign(new Error('busy'), { code: 'EACCES' }) }
  assert.equal(await nas.turns(), 'ok')
  assert.equal(nas.read('open.md'), '# open\n')
  nas.context.fault = null
  await nas.turns()
  assert.equal(nas.read('open.md'), '# newer\n')
})

// ── The folder goes away ──────────────────────────────────────────────────────────────────────────────────────────

const filled = async (options) => {
  const nas = await fresh(options)
  fill(nas, 12)
  fill(shared.desktop, 3, 'laptop')
  await shared.desktop.sync()
  assert.equal(await nas.turns(), 'ok')
  assert.equal((await inAccount(shared)).length, 15)
  return nas
}
const untouched = async (nas, label) => {
  assert.equal((await inAccount(shared)).filter((name) => !name.startsWith('new')).length, 15, `${label}: nothing deleted in the account`)
}

await check('the folder vanishes before the look', async () => {
  const nas = await filled()
  nas.unplug()
  shared.desktop.write('new.md', '# new\n')
  await shared.desktop.sync()
  assert.equal(await nas.turns(4), 'paused:not-mounted')
  await untouched(nas, 'before')
  assert.deepEqual(nas.plug(), [], 'nothing is written where the share was')
  assert.equal(await nas.turns(2), 'ok')
  assert.equal(nas.read('new.md'), '# new\n')
  await untouched(nas, 'back')
})

await check('the folder comes back empty, or without the marker, or as another one', async () => {
  const nas = await filled()
  // Still mounted, the metadata folder there, everything else gone.
  nas.unplug({ keep: '.fanotes' })
  shared.desktop.write('new.md', '# new\n')
  await shared.desktop.sync()
  const state = await nas.turns(4)
  await untouched(nas, 'empty')
  assert.equal(state, 'paused:marker-missing')
  assert.deepEqual(nas.list({ all: true }), [], 'nothing is created')
  fs.writeFileSync(path.join(nas.folder, sync.MARKER_PATH), JSON.stringify({ v: 1, id: 'f'.repeat(64) }))
  assert.equal(await nas.turns(2), 'paused:marker-mismatch')
  nas.plug()
  nas.mounts.type = 'ext4'
  assert.equal(await nas.turns(2), 'paused:wrong-file-system')
  nas.mounts.type = 'cifs'
  // Everything is there but the marker.
  fs.renameSync(path.join(nas.folder, sync.MARKER_PATH), path.join(nas.root, 'marker'))
  nas.write('notes/n1.md', '# Note 1\n\nedited meanwhile\n')
  assert.equal(await nas.turns(3), 'paused:marker-missing')
  await untouched(nas, 'no marker')
  assert.ok(!shared.desktop.read('notes/n1.md').includes('meanwhile'))
  fs.renameSync(path.join(nas.root, 'marker'), path.join(nas.folder, sync.MARKER_PATH))
  assert.equal(await nas.turns(2), 'ok')
  await shared.desktop.sync()
  assert.ok(shared.desktop.read('notes/n1.md').includes('meanwhile'))
})

await check('the folder vanishes during the look', async () => {
  const nas = await filled()
  for (const at of ['notes', 'laptop', '.fanotes']) {
    let done = false
    nas.context.fault = ({ op, target }) => { if (!done && op === 'readdir' && target === nas.at(at)) { done = true; nas.unplug() } }
    assert.match(await nas.turns(1), /^paused:/u, at)
    nas.context.fault = null
    await nas.turns(2)
    await untouched(nas, at)
    assert.deepEqual(nas.plug(), [])
    assert.equal(await nas.turns(1), 'ok')
  }
})

await check('the folder vanishes after the look', async () => {
  const nas = await filled()
  // Before an upload: the request is held back.
  nas.write('new-1.md', '# one\n')
  await nas.turn()
  await sleep(35)
  let gone = false
  nas.context.fault = ({ op, target }) => { if (!gone && op === 'open' && target.endsWith('new-1.md')) return (handle) => { gone = true; nas.unplug(); return handle } }
  assert.equal(await nas.turns(1), 'paused:not-mounted')
  nas.context.fault = null
  assert.ok(!(await inAccount(shared)).includes('new-1.md'))
  assert.deepEqual(nas.plug(), [])
  // Before a delete.
  await nas.turns(2)
  nas.remove('notes/n3.md')
  await nas.turn()
  await sleep(35)
  const changes = nas.current.counters.deletes
  let looks = 0
  nas.context.fault = ({ op, target }) => { if (op === 'lstat' && target === nas.at('notes/n3.md')) { looks += 1; if (looks === 1) nas.unplug() } }
  assert.equal(await nas.turns(1), 'paused:not-mounted')
  nas.context.fault = null
  assert.equal(nas.current.counters.deletes, changes)
  nas.plug()
  await nas.turns(2)
  assert.ok(!(await inAccount(shared)).includes('notes/n3.md'))
  // While a version from another device is being written: nothing lands where the share was, and it arrives later.
  for (const step of ['open', 'writeFile', 'utimes', 'rename']) {
    shared.desktop.write('new-2.md', `# ${step}\n`)
    await shared.desktop.sync()
    let hit = false
    nas.context.fault = ({ op, write, target }) => { if (!hit && write && op === step && target.startsWith(`${nas.folder}/.fanotes-`)) { hit = true; nas.unplug() } }
    assert.match(await nas.turns(1), /^paused:/u, step)
    nas.context.fault = null
    assert.ok(hit, step)
    assert.ok(!nas.plug().includes('new-2.md'), step)
    assert.equal(await nas.turns(2), 'ok', step)
    assert.equal(nas.read('new-2.md'), `# ${step}\n`)
  }
})

await check('input/output errors and half listings', async () => {
  const nas = await filled()
  const failing = (code, ops, ending) => ({ op, target }) => { if (ops.includes(op) && target.endsWith(ending)) throw Object.assign(new Error(`${code}: ${target}`), { code }) }
  for (const [code, op, ending, expected] of [
    ['EIO', 'lstat', 'n4.md', 'paused:io-error'], ['EIO', 'readdir', '/notes', 'paused:io-error'], ['ENOENT', 'readdir', '/notes', 'paused:listing-incomplete'],
    ['EACCES', 'readdir', '/notes', 'paused:listing-incomplete'], ['ESTALE', 'lstat', 'notes', 'paused:io-error'], ['EHOSTDOWN', 'readFile', 'marker.json', 'paused:io-error'],
  ]) {
    nas.context.fault = failing(code, [op], ending)
    assert.equal(await nas.turns(3), expected, `${code} on ${op}`)
    nas.context.fault = null
    await untouched(nas, code)
    assert.equal(await nas.turns(1), 'ok')
  }
  // ENOENT for single files that are listed: they are there, just not now.
  nas.context.fault = failing('ENOENT', ['lstat'], 'n4.md')
  assert.equal(await nas.turns(4), 'ok')
  await untouched(nas, 'ENOENT')
  // A listing that silently lacks files: each one is looked at by name before a delete leaves.
  nas.context.fault = ({ op, target }) => { if (op === 'readdir' && target === nas.at('notes')) return (entries) => entries.filter((entry) => entry.name !== 'n5.md') }
  assert.equal(await nas.turns(4), 'ok')
  nas.context.fault = ({ op, target }) => { if (op === 'readdir' && target === nas.at('notes')) return () => [] }
  await nas.turns(4)
  nas.context.fault = ({ op, target }) => { if (op === 'readdir' && target === nas.folder) return () => [] }
  assert.equal(await nas.turns(2), 'paused:listing-incomplete')
  nas.context.fault = null
  assert.equal(await nas.turns(2), 'ok')
  await untouched(nas, 'half listing')
  assert.equal(nas.current.counters.deletes, 0)
})

await check('a share that stops answering', async () => {
  const nas = await filled()
  const held = []
  await nas.restart({ folderIo: sync.createFolderIo({ callMs: 60 }), fault: ({ op, target }) => (op === 'readdir' && target === nas.at('notes') ? new Promise((resolve) => { held.push(resolve) }) : undefined) })
  assert.equal(await nas.turns(3), 'paused:not-answering')
  assert.equal(held.length, 1, 'no second call while one hangs')
  nas.context.fault = null
  for (const answer of held) answer()
  await sleep(20)
  assert.equal(await nas.turns(2), 'ok')
  await untouched(nas, 'hang')
})

// ── Deletes ───────────────────────────────────────────────────────────────────────────────────────────────────────

await check('few deletes go through, many wait for the owner', async () => {
  const nas = await fresh()
  fill(nas, 60)
  assert.equal(await nas.turns(), 'ok')
  // One look is not enough: programs delete and write again.
  nas.remove('notes/n0.md')
  await nas.turn()
  assert.equal(nas.current.counters.deletes, 0)
  nas.write('notes/n0.md', '# Note 0\n\nsaved again\n')
  await nas.turns(3)
  assert.equal(nas.current.counters.deletes, 0)
  nas.remove('notes/n0.md')
  nas.remove('notes/n1.md')
  assert.equal(await nas.turns(3), 'ok')
  assert.equal((await inAccount(shared)).length, 58)
  // 5 more are above 10 % together with the 2 of a moment ago.
  for (let index = 10; index < 15; index += 1) nas.remove(`notes/n${index}.md`)
  nas.write('new.md', '# new\n')
  shared.desktop.write('from-laptop.md', '# laptop\n')
  await shared.desktop.sync()
  assert.equal(await nas.turns(4), 'attention:deletions-need-confirmation')
  assert.equal(nas.statusFile().heldDeletions.count, 5)
  // Everything else goes on, in both directions, and nothing is put back by itself.
  assert.ok((await inAccount(shared)).includes('new.md'))
  assert.equal(nas.read('from-laptop.md'), '# laptop\n')
  assert.ok(!nas.has('notes/n10.md'))
  assert.equal(shared.desktop.list().length, 60)
  // It stays so over a restart, and later deletes join.
  nas.remove('notes/n20.md')
  await nas.restart()
  assert.equal(await nas.turns(3), 'attention:deletions-need-confirmation')
  const { token, count } = nas.statusFile().heldDeletions
  assert.equal(count, 6)
  assert.equal(nas.current.deletions.confirm('something else', 'delete').ok, false)
  assert.equal((await inAccount(shared)).length, 60)
  // Edited on the laptop meanwhile: that note comes back instead of being deleted.
  shared.desktop.write('notes/n10.md', '# Note 10\n\nstill needed\n')
  await shared.desktop.sync()
  assert.deepEqual(nas.current.deletions.confirm(token, 'delete'), { ok: true, count: 6 })
  assert.equal(await nas.turns(3), 'ok')
  assert.equal((await inAccount(shared)).length, 55)
  assert.ok(nas.read('notes/n10.md').includes('still needed'))
})

await check('a mass delete is held, slowly or at once, and can be taken back', async () => {
  const nas = await fresh({ config: { maxDeletePercent: 50 } })
  fill(nas, 100)
  assert.equal(await nas.turns(), 'ok')
  // Seven at a time, look after look: together more than 20.
  for (let round = 0; round < 8; round += 1) {
    for (let index = 0; index < 7; index += 1) nas.remove(`notes/n${round * 7 + index}.md`)
    await nas.turns(2)
  }
  assert.ok((await inAccount(shared)).length >= 80, `left: ${shared.desktop.list().length}`)
  assert.equal(nas.state(), 'attention:deletions-need-confirmation')
  nas.remove('notes')
  await nas.turns(3)
  assert.ok((await inAccount(shared)).length >= 80)
  const { token, count } = nas.statusFile().heldDeletions
  assert.equal(nas.current.deletions.confirm(token, 'restore').ok, true)
  assert.equal(await nas.turns(2), 'ok')
  assert.equal(nas.list().length, count)
  assert.equal((await inAccount(shared)).length, count)
})

await check('a renamed folder is not a mass delete', async () => {
  const nas = await fresh()
  fill(nas, 40)
  assert.equal(await nas.turns(), 'ok')
  fs.renameSync(nas.at('notes'), nas.at('renamed'))
  assert.equal(await nas.turns(4), 'ok')
  const names = await inAccount(shared)
  assert.equal(names.length, 40)
  assert.ok(names.every((name) => name.startsWith('renamed/')))
})

await check('a delete from another device goes to the trash, for 30 days', async () => {
  const nas = await filled()
  await shared.desktop.removeNote('notes/n2.md')
  await shared.desktop.sync()
  shared.desktop.write('notes/n4.md', '# changed on the laptop\n')
  await shared.desktop.sync()
  assert.equal(await nas.turns(), 'ok')
  assert.ok(!nas.has('notes/n2.md'))
  assert.deepEqual(nas.trashed('deleted'), ['notes/n2.md'])
  // The version that was replaced is kept too, once a day.
  assert.deepEqual(nas.trashed('replaced'), ['notes/n4.md'])
  const day = fs.readdirSync(path.join(nas.folder, sync.TRASH_PATH))[0]
  assert.equal(fs.readFileSync(path.join(nas.folder, sync.TRASH_PATH, day, 'replaced/notes/n4.md'), 'utf8'), '# Note 4\n\nText 4\n')
  // A second file of the same name does not push the first one out.
  shared.desktop.write('notes/n2.md', '# second life\n')
  await shared.desktop.sync()
  await nas.turns()
  await shared.desktop.removeNote('notes/n2.md')
  await shared.desktop.sync()
  await nas.turns()
  assert.deepEqual(nas.trashed('deleted'), ['notes/n2 (2).md', 'notes/n2.md'])
  // Emptied by date, and only when the name and the folder's own time agree.
  const io = sync.createFolderIo()
  const trash = (now) => sync.createTrash({ folder: nas.folder, io, days: 30, now: () => now })
  const future = Date.now() + 40 * 86_400_000
  assert.equal(await trash(Date.now()).empty(async () => undefined), 0)
  assert.equal(await trash(Date.now() + 29 * 86_400_000).empty(async () => undefined), 0)
  await assert.rejects(trash(future).empty(async () => { throw new Error('guard') }), /guard/u)
  assert.equal(fs.existsSync(path.join(nas.folder, sync.TRASH_PATH, day)), true)
  assert.equal(await trash(future).empty(async () => undefined), 1)
  await untouchedButOne()
  async function untouchedButOne() { assert.equal((await inAccount(shared)).length, 14) }
})

await check('edits on both sides, and a delete against an edit', async () => {
  const nas = await filled()
  nas.write('notes/n1.md', '# folder version\n')
  shared.desktop.write('notes/n1.md', '# laptop version\n')
  // Deleted in the folder, edited on the laptop; and the other way round.
  nas.remove('notes/n2.md')
  shared.desktop.write('notes/n2.md', '# edited on the laptop\n')
  nas.write('notes/n3.md', '# edited in the folder\n')
  await shared.desktop.removeNote('notes/n3.md')
  await shared.desktop.sync()
  assert.equal(await nas.turns(4), 'ok')
  await shared.desktop.sync()
  for (const place of [nas, shared.desktop]) {
    assert.equal(place.read('notes/n1.md'), '# laptop version\n')
    const copy = place.list().find((name) => name.startsWith('notes/n1 (Konflikt Network folder'))
    assert.equal(place.read(copy), '# folder version\n')
    assert.equal(place.read('notes/n2.md'), '# edited on the laptop\n')
    assert.equal(place.read('notes/n3.md'), '# edited in the folder\n')
  }
  assert.equal(nas.statusFile().conflictCopies, 1)
  // Saved in the folder at the very moment a new version is about to take the name.
  shared.desktop.write('notes/n5.md', '# laptop again\n')
  await shared.desktop.sync()
  let hit = false
  nas.context.fault = ({ op, target }) => { if (!hit && op === 'utimes' && target.includes('/notes/.fanotes-')) { hit = true; nas.write('notes/n5.md', '# saved in between\n') } }
  await nas.turns(1)
  nas.context.fault = null
  assert.ok(hit)
  assert.equal(nas.read('notes/n5.md'), '# saved in between\n')
  await nas.turns(3)
  assert.deepEqual(nas.list().filter((name) => name.startsWith('notes/n5')).map((name) => nas.read(name)).sort(), ['# laptop again\n', '# saved in between\n'])
})

// ── Crashes and stops ─────────────────────────────────────────────────────────────────────────────────────────────

await check('a crash at every write step', async () => {
  let nas = null
  let steps = 0
  let finished = false
  for (let kill = 1; !finished; kill += 1) {
    assert.ok(kill < 200, 'the run ends')
    if (!nas || requests.length - sharedSince > 700) {
      await nextAccount()
      nas = await folderOf(shared, { config: { maxDeletePercent: 100 } })
      nas.write('edit-here.md', '# start\n')
      nas.write('edit-there.md', '# start\n')
      await nas.turns()
    }
    nas.write(`gone-here-${kill}.md`, `# gone here ${kill}\n`)
    nas.write(`gone-there-${kill}.md`, `# gone there ${kill}\n`)
    nas.write(`moved-${kill}.md`, `# moved ${kill}\n`)
    await nas.restart()
    assert.equal(await nas.turns(), 'ok')
    await shared.desktop.sync()
    // Six changes at once, three on each side.
    shared.desktop.write(`new-there-${kill}.md`, `# new there ${kill}\n`)
    shared.desktop.write('edit-there.md', `# version ${kill}\n`)
    await shared.desktop.removeNote(`gone-there-${kill}.md`)
    await shared.desktop.sync()
    nas.write(`new-here-${kill}.md`, `# new here ${kill}\n`)
    nas.write('edit-here.md', `# version ${kill}\n`)
    nas.remove(`gone-here-${kill}.md`)
    fs.renameSync(nas.at(`moved-${kill}.md`), nas.at(`moved to ${kill}.md`))
    // Every file call that changes something, and every request that changes something (before it leaves, and after it
    // arrived but before the answer), is a step.
    let count = 0
    let crashed = () => undefined
    const crash = new Promise((resolve) => { crashed = resolve })
    const step = (context) => { count += 1; if (count === kill) { context.dead = true; crashed() } return context.dead }
    await nas.restart()
    const { context } = nas
    context.fault = ({ write, op, data }) => { if (write && step(context) && op === 'writeFile') return data.subarray ? data.subarray(0, data.length >> 1) : data.slice(0, data.length >> 1) }
    context.fetch = async (url, init) => {
      const changes = (init?.method ?? 'GET') !== 'GET'
      if (changes && step(context)) return new Promise(() => undefined)
      const response = await fetch(url, init)
      if (changes && step(context)) return new Promise(() => undefined)
      return response
    }
    await Promise.race([crash, nas.turns(3)])
    finished = !context.dead
    steps = kill
    await nas.restart()
    assert.equal(await nas.turns(3), 'ok', `step ${kill}`)
    await shared.desktop.sync()
    await nas.turns(1)
    for (const place of [nas, shared.desktop]) {
      assert.equal(place.read(`new-there-${kill}.md`), `# new there ${kill}\n`, `step ${kill}`)
      assert.equal(place.read(`new-here-${kill}.md`), `# new here ${kill}\n`, `step ${kill}`)
      assert.equal(place.read('edit-there.md'), `# version ${kill}\n`, `step ${kill}`)
      assert.equal(place.read('edit-here.md'), `# version ${kill}\n`, `step ${kill}`)
      assert.equal(place.read(`moved to ${kill}.md`), `# moved ${kill}\n`, `step ${kill}`)
      assert.ok(!place.has(`gone-here-${kill}.md`) && !place.has(`gone-there-${kill}.md`), `step ${kill}`)
      assert.ok(!place.list().some((name) => name.includes('Konflikt')), `step ${kill}: no copy`)
    }
    assert.deepEqual(nas.list().filter((name) => !name.includes('.fanotes-')), shared.desktop.list(), `step ${kill}`)
    assert.ok(nas.trashed('deleted').includes(`gone-there-${kill}.md`), `step ${kill}: in the trash`)
    // Small again for the next step.
    for (const name of nas.list()) if (/-\d+\.md$|^moved to/u.test(name)) { nas.remove(name); await shared.desktop.removeNote(name) }
    await shared.desktop.sync()
  }
  assert.ok(steps > 30, `${steps} steps`)
  console.log(`       ${steps - 1} steps`)
})

await check('a stop in the middle of a large transfer', async () => {
  const nas = await fresh()
  const big = Buffer.alloc(24 * 1024 * 1024)
  for (let offset = 0; offset < big.length; offset += 4096) big.writeUInt32LE(offset, offset)
  nas.write('big.bin', big)
  let chunks = 0
  let arrived = () => undefined
  const slow = async (url, init) => {
    if (init?.method === 'PATCH' || (String(url).includes('/files/') && (init?.method ?? 'GET') === 'GET')) {
      chunks += 1
      arrived()
      await new Promise((resolve, reject) => { const timer = setTimeout(resolve, 60_000); init.signal.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal.reason) }) })
    }
    return fetch(url, init)
  }
  const stopped = async () => {
    const reached = new Promise((resolve) => { arrived = resolve })
    const turn = nas.turns(2)
    await reached
    const at = performance.now()
    await nas.current.stop()
    assert.ok(performance.now() - at < 3000, 'within seconds')
    await turn
  }
  await nas.restart({ fetchImpl: slow })
  await stopped()
  assert.equal(chunks, 1)
  await nas.restart()
  assert.equal(await nas.turns(2), 'ok')
  await shared.desktop.sync()
  assert.ok(real.readFile && fs.readFileSync(shared.desktop.at('big.bin')).equals(big))
  // And while it arrives.
  const other = await folderOf(shared)
  await other.restart({ fetchImpl: slow })
  const reached = new Promise((resolve) => { arrived = resolve })
  const turn = other.turns(1)
  await reached
  const at = performance.now()
  await other.current.stop()
  assert.ok(performance.now() - at < 3000)
  await turn
  assert.ok(!other.has('big.bin'))
  await other.restart()
  assert.equal(await other.turns(1), 'ok')
  assert.ok(fs.readFileSync(other.at('big.bin')).equals(big))
})

// ── The server says no ────────────────────────────────────────────────────────────────────────────────────────────

await check('the session is revoked', async () => {
  const nas = await filled()
  const before = nas.list({ all: true }).map((name) => [name, fs.statSync(nas.at(name)).mtimeMs])
  const info = await shared.desktop.engine.refreshAccount()
  const me = JSON.parse(fs.readFileSync(path.join(nas.config.stateDir, 'status.json'), 'utf8'))
  assert.equal(me.state, 'ok')
  const { deviceId } = nas.current.engine.getSession()
  assert.ok(info.devices.some((device) => device.id === deviceId))
  await shared.desktop.engine.removeDevice(deviceId)
  const asked = requests.length
  assert.equal(await nas.turns(4), 'signed-out:session-ended')
  assert.ok(requests.length - asked <= 3, 'it does not keep asking')
  assert.deepEqual(nas.list({ all: true }).map((name) => [name, fs.statSync(nas.at(name)).mtimeMs]), before)
  await untouched(nas, 'revoked')
})

await check('507, 429 and 426 with Retry-After', async () => {
  const nas = await fresh()
  let answer = null
  let sent = []
  await nas.restart({ fetchImpl: async (url, init) => {
    const method = init?.method ?? 'GET'
    sent.push(method)
    const refused = answer?.(method, String(url))
    return refused ?? fetch(url, init)
  } })
  fill(nas, 30)
  shared.desktop.write('from-laptop.md', '# laptop\n')
  shared.desktop.write('old.md', '# old\n')
  await shared.desktop.sync()
  await nas.turns(1)
  // No room: a few uploads are tried, then none; downloads and deletes go on.
  answer = (method) => (method === 'PUT' ? json(507, { error: 'voll' }, { 'Retry-After': '300' }) : null)
  sent = []
  assert.equal(await nas.turns(2), 'attention:no-room-in-account')
  assert.ok(sent.filter((method) => method === 'PUT').length <= 10, `${sent.filter((method) => method === 'PUT').length} uploads`)
  assert.equal(nas.read('from-laptop.md'), '# laptop\n')
  sent = []
  nas.remove('old.md')
  nas.current.config.maxDeletePercent = 100
  await nas.turns(3)
  assert.equal(sent.filter((method) => method === 'PUT').length, 0, 'no upload before Retry-After is over')
  assert.ok(!(await inAccount(shared)).includes('old.md'), 'a delete makes room')
  answer = null
  nas.current.server.retryUploads()
  assert.equal(await nas.turns(2), 'ok')
  assert.equal((await inAccount(shared)).length, 31)
  // Asked to slow down, or to be updated: not one request before the time is over.
  for (const [status, state] of [[429, 'waiting:server-busy'], [426, 'waiting:update-required'], [503, 'waiting:server-busy']]) {
    answer = () => json(status, { error: 'nein' }, { 'Retry-After': '1' })
    sent = []
    assert.equal(await nas.turns(1), state, String(status))
    const asked = sent.length
    assert.ok(asked <= 2, `${status}: ${asked} requests`)
    await nas.turns(4)
    assert.equal(sent.length, asked, `${status}: silent`)
    answer = null
    await sleep(1000)
    for (let wait = 0; wait < 20 && nas.state() !== 'ok'; wait += 1) { await sleep(100); await nas.turns(1) }
    assert.equal(nas.state(), 'ok', String(status))
  }
  assert.equal(sync.retryAfterMs('120'), 120_000)
  assert.equal(sync.retryAfterMs(new Date(10_000).toUTCString(), 0), 10_000)
  assert.equal(sync.retryAfterMs('999999'), 3_600_000)
  assert.equal(sync.retryAfterMs('soon'), null)
})

// ── Conversion ────────────────────────────────────────────────────────────────────────────────────────────────────

const stubImporter = (calls) => ({
  createImporter: (options) => ({
    async run(root, { exclude, maxArchiveBytes }) {
      calls.push({ exclude, maxArchiveBytes })
      const result = { imported: 0, duplicates: 0, left: [], more: false, removedPaths: [] }
      for (const name of fs.readdirSync(root)) {
        if (!/\.(?:md|pdf)$/u.test(name)) continue
        if (name.startsWith('damaged')) { result.left.push({ path: name, reason: 'damaged' }); continue }
        if (await options.isBusy(name)) { result.left.push({ path: name, reason: 'busy' }); continue }
        fs.writeFileSync(path.join(root, name.replace(/\.\w+$/u, '.fanote')), `archive of ${fs.readFileSync(path.join(root, name), 'utf8')}`)
        fs.rmSync(path.join(root, name))
        result.imported += 1
        result.removedPaths.push(name)
      }
      return result
    },
    removedByImport: async () => [],
  }),
})

const converted = await makeAccount()
await check('old notes are converted when the account allows it', async () => {
  const calls = []
  const nas = await folderOf(converted, { importer: stubImporter(calls) })
  nas.write('before.md', '# before\n')
  assert.equal(await nas.turns(3), 'ok')
  assert.equal(calls.length, 0, 'the account still has the old format')
  assert.deepEqual(await inAccount(converted), ['before.md'])
  // This service is no obstacle for the conversion, and it never takes part in it.
  const { engine } = converted.desktop
  for (const step of [['request'], ['claim'], ['progress', { done: 0, total: 1 }], ['done']]) await engine.fanoteFormatStep(...step)
  assert.equal((await engine.fanoteFormatState()).state, 'converted')
  assert.ok(!requests.some(({ url, client }) => /formats\/fanote\/\w+/u.test(url) && client?.includes('Network')))
  await nas.restart()
  nas.write('copied.md', '# copied\n')
  nas.write('damaged.pdf', 'no pdf')
  nas.write('table.xlsx', 'office')
  await nas.turns(1)
  assert.equal(calls.length, 0, 'not before the file rests')
  await nas.turns(5)
  assert.ok(calls.length >= 1)
  assert.deepEqual(calls[0].exclude, [])
  assert.ok(calls[0].maxArchiveBytes > 0)
  assert.equal(nas.read('copied.fanote'), 'archive of # copied\n');console.log(nas.logs, nas.current.engine.getState().failed, nas.list(), calls, nas.state())
  const names = await inAccount(converted)
  // The damaged one syncs as it is (listed as a problem, if the sync refuses it); Office files are never touched.
  assert.ok(names.includes('table.xlsx') && !names.includes('copied.md') && !names.includes('before.md'), names.join(', '))
  assert.equal(nas.current.counters.converted, 2)
})

await check('with the real importer', async () => {
  if (!sync.bundledImporter) { console.log('       the importer is not in this tree: skipped'); return }
  const nas = await folderOf(converted, { importer: undefined })
  nas.write('Fach/real.md', '# real\n\ntext\n')
  nas.write('Fach/scan.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5000, 'x'), Buffer.from('\n%%EOF\n')]))
  for (const name of ['Fach/real.md', 'Fach/scan.pdf']) fs.utimesSync(nas.at(name), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
  await nas.turns(6)
  const names = (await inAccount(converted)).filter((name) => name.startsWith('Fach/'))
  assert.deepEqual(names, ['Fach/real.fanote', 'Fach/scan.fanote'])
  assert.ok(nas.list({ all: true }).some((name) => name.startsWith('.fanotes/legacy-backup/') && name.endsWith('real.md')))
  assert.equal(nas.state(), 'ok')
})

await check('another account on the same folder is refused', async () => {
  const nas = await filled()
  await nas.current.engine.logout()
  const before = nas.list()
  await nas.current.engine.login(converted.username, PASSWORD)
  assert.equal(await nas.turns(2), 'paused:folder-of-another-account')
  assert.deepEqual(nas.list(), before)
  assert.ok(!(await inAccount(converted)).some((name) => name.startsWith('notes/')))
})

// ── Setup, state directory, lock ──────────────────────────────────────────────────────────────────────────────────

await check('setup, private files, one process', async () => {
  const root = path.join(scratch, 'setup')
  const folder = path.join(root, 'notes')
  fs.mkdirSync(folder, { recursive: true })
  const base = { folder, stateDir: path.join(root, 'state'), server: ORIGIN }
  for (const [bad, message] of [
    [{ ...base, stateDir: path.join(folder, 'state') }, /outside/u], [{ ...base, folder: 'relative' }, /absolute/u], [{ ...base, pasword: 'x' }, /Unknown/u],
    [{ ...base, server: 'http://example.org' }, /https/u], [{ ...base, maxDeletes: '5' }, /number/u], [{ ...base, mount: { type: 'cifs' } }, /mount\.type/u],
  ]) assert.throws(() => sync.checkConfig(bad), message)
  const mounts = async () => `1 0 8:1 / / rw - ext4 /dev/root rw\n2 1 0:40 / ${folder} rw - autofs systemd-1 rw\n`
  const config = sync.checkConfig({ ...base, mount: { types: ['cifs'] } })
  const written = []
  const set = (options = {}) => sync.setUpFolder({ config, readMounts: mounts, writeState: (...args) => written.push(args), ...options })
  await assert.rejects(set(), /file system/u)
  await assert.rejects(set({ readMounts: async () => '1 0 8:1 / / rw - ext4 /dev/root rw\n' }), /not-mounted/u)
  assert.deepEqual(fs.readdirSync(folder), [], 'a refused setup leaves nothing')
  const cifs = { readMounts: async () => `${await mounts()}3 2 0:50 / ${folder} rw - cifs //server/share rw\n` }
  await assert.rejects(set({ ...cifs, adopt: true }), /no marker/u)
  await set(cifs)
  assert.equal(written[0][1].fsType, 'cifs')
  await assert.rejects(set(cifs), /set up before/u)
  await set({ ...cifs, adopt: true })
  assert.equal(written[1][1].markerId, written[0][1].markerId)
  assert.deepEqual(sync.mountOf('/a b/c', '1 0 8:1 / / rw - ext4 x rw\n2 1 0:5 / /a\\040b rw - cifs x rw\n3 1 0:6 / /a rw - nfs x rw\n'), { point: '/a b', type: 'cifs' })
  // Looser rights than 0700 and 0600 are refused.
  const state = config.stateDir
  sync.makeStateDir(state)
  fs.mkdirSync(path.join(state, 'sync'), { mode: 0o700 })
  fs.writeFileSync(path.join(state, 'sync', 'account.secret'), 'x', { mode: 0o600 })
  sync.checkStateDir(state)
  for (const [target, loose, right] of [[state, 0o750, 0o700], [path.join(state, 'sync'), 0o701, 0o700], [path.join(state, 'sync', 'account.secret'), 0o640, 0o600]]) {
    fs.chmodSync(target, loose)
    assert.throws(() => sync.checkStateDir(state), /open to other users/u)
    fs.chmodSync(target, right)
  }
  sync.checkStateDir(state)
  const first = await sync.takeLock('a', 'b')
  assert.equal(await sync.takeLock('c', 'b'), null)
  first()
  await sleep(10)
  const second = await sync.takeLock('c', 'b')
  assert.ok(second)
  second()
  // The sign-in sealed with a key from the systemd credentials directory.
  const credentials = path.join(root, 'credentials')
  fs.mkdirSync(credentials)
  fs.writeFileSync(path.join(credentials, 'key'), Buffer.alloc(32, 7))
  const sealed = { ...config, secretKeyCredential: 'key' }
  const storage = sync.createSafeStorage(sealed, { CREDENTIALS_DIRECTORY: credentials })
  assert.equal(storage.decryptString(storage.encryptString('secret text')), 'secret text')
  assert.ok(!storage.encryptString('secret text').includes('secret text'))
  assert.throws(() => sync.createSafeStorage(sealed, {}), /systemd/u)
})

if (process.argv.includes('--large')) {
  await check('20000 files: memory and the cost of a look', async () => {
    const account = await makeAccount()
    const nas = await folderOf(account, { config: { maxDeletes: 100_000, maxDeletePercent: 100 } })
    for (let index = 0; index < 20_000; index += 1) nas.write(`d${index % 200}/f${index}.bin`, `file ${index}`)
    const at = Date.now()
    await nas.turns(2)
    while (nas.state() !== 'ok') { console.log(`       ${nas.state()} ${nas.statusFile().syncedFiles}`); await sleep(1000); await nas.turns(1) }
    console.log(`       first sync: ${Date.now() - at} ms`)
    const heap = () => { globalThis.gc?.(); return Math.round(process.memoryUsage().heapUsed / 1024 / 1024) }
    const opens = { count: 0 }
    nas.context.fault = ({ op, target }) => { if ((op === 'open' || op === 'readFile') && target.endsWith('.bin')) opens.count += 1 }
    await nas.turns(3)
    const start = heap()
    let slowest = 0
    for (let round = 0; round < 60; round += 1) { const t = performance.now(); await nas.turn(); slowest = Math.max(slowest, performance.now() - t) }
    const end = heap()
    console.log(`       look ${nas.current.counters.lookMs} ms, slowest turn ${Math.round(slowest)} ms, heap ${start} -> ${end} MB after 60 turns, ${opens.count} files opened`)
    assert.equal(opens.count, 0)
    assert.ok(end - start < 20, 'no growth')
  })
}

void makeDesktop
console.log(`folder sync${unprotected ? ` WITHOUT ${unprotected}` : ''}: ${results.passed} passed, ${results.failed.length} failed (${Math.round((Date.now() - started) / 1000)} s)`)
process.exit(results.failed.length ? 1 : 0)
