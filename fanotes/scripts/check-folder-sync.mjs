// The headless folder sync (folder-sync/): the real service, engine and host against the real sync server module, with
// a desktop as the second device. Synthetic data in temp folders only.
// Run: node scripts/check-folder-sync.mjs [--only <text>] [--unprotected guard|limit|all] [--large]
//   --unprotected   takes one protection out, to show that the checks for it fail without it
//   --large         only the big folder: 20100 files, 1 GB, memory and the cost of a look (takes minutes, not in CI)
// FOLDER_SYNC_FOLDERS=<directory>: the synced folders go there, for a run on a real share (much slower).
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const fanoteStore = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const { serializeFamd } = createRequire(import.meta.url)('../electron/famd.cjs')

const PARTS = 4
const HERE = fileURLToPath(import.meta.url)
const argument = (name) => { const at = process.argv.indexOf(name); return at < 0 ? null : process.argv[at + 1] }
const unprotected = argument('--unprotected')
const large = process.argv.includes('--large')
const only = large ? '20000 files' : argument('--only')
const part = argument('--part')
const started = Date.now()
if (!only && !part && !large) {
  // Every check has its own account and folder, so they run in a few processes side by side.
  const codes = await Promise.all(Array.from({ length: PARTS }, (_, index) => new Promise((resolve) => {
    const child = spawn(process.execPath, [HERE, ...process.argv.slice(2), '--part', String(index)], { stdio: ['ignore', 'pipe', 'inherit'] })
    let text = ''
    child.stdout.on('data', (chunk) => { text += chunk })
    child.on('close', (code) => { process.stdout.write(text); resolve(code) })
  })))
  console.log(`folder sync: ${codes.every((code) => code === 0) ? 'all checks passed' : 'FAILED'} (${Math.round((Date.now() - started) / 1000)} s)`)
  process.exit(codes.every((code) => code === 0) ? 0 : 1)
}
const { buildCommand, canLink, convertAccount, hasChangeTime, makeAccount, makeDesktop, makeFolder, onShare, ORIGIN, PASSWORD, placeFor, possible, requests, scratch, signIn, skipped, sleep, sync, world } = await import('./lib/folder-sync-harness.mjs')

const results = { passed: 0, failed: [] }
let position = 0
const check = async (name, body) => {
  if (part && (position += 1) % PARTS !== Number(part)) return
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
/** Turns until `test` holds. Files that were not ready are only looked at again after a pause. */
const until = async (nas, test, what) => { for (const end = Date.now() + (onShare ? 120_000 : 15_000); Date.now() < end;) { if (await test()) return; await nas.turns(1) } assert.fail(what) }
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
  await shared.desktop.sync()
  for (const name of shared.desktop.list()) await shared.desktop.removeNote(name)
  await shared.desktop.sync()
  return folderOf(shared, options)
}

await check('temporary and system files stay out', async () => {
  const nas = await fresh()
  for (const name of possible(['~$letter.docx', 'film.mp4.part', 'x.crdownload', 'y.tmp', '.DS_Store', '._plain.md', 'Thumbs.db', 'THUMBS.DB', 'desktop.ini', 'Desktop.ini', '#recycle/old.md', '@eaDir/a.md', '$RECYCLE.BIN/b.md', 'sub/.hidden', 'sub/~$x.xlsx', 'a\\b.md', 'con.md', 'what?.md'])) nas.write(name, 'junk')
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
  assert.deepEqual(nas.list(), ['.fnw-a：b.md', '.fnw1-note.md', 'Note.md'])
  assert.equal(nas.read('.fnw-a：b.md'), '# colon\n')
  assert.equal(nas.read('.fnw1-note.md'), '# lower\n')
  assert.equal(nas.read('Note.md'), '# upper\n')
  assert.deepEqual(await inAccount(shared), ['Note.md', 'a:b.md', 'note.md'])
  assert.equal(nas.statusFile().notSynced.name, undefined)
})

await check('Windows names are editable after a restart and arrive from a pre-mapping state', async () => {
  const nas = await fresh()
  const reported = () => nas.current.engine.getState().failed.map((entry) => entry.path).sort()
  shared.desktop.write('a:b.md', '# colon\n')
  shared.desktop.write('c?d.md', '# question\n')
  shared.desktop.write('plain.md', '# plain\n')
  await shared.desktop.sync()
  await nas.turns()
  assert.deepEqual(reported(), [])
  assert.equal(nas.read('.fnw-c？d.md'), '# question\n')
  // Old cursor, with one saved refusal and one older than the bounded list.
  const file = fs.readdirSync(nas.config.stateDir, { recursive: true }).map((name) => path.join(nas.config.stateDir, name))
    .find((name) => { try { return JSON.parse(fs.readFileSync(name, 'utf8')).windowsMapped } catch { return false } })
  const state = JSON.parse(fs.readFileSync(file, 'utf8'))
  delete state.windowsMapped
  state.unsupported = [{ id: state.files['.fnw-c？d.md'].id, path: 'c?d.md' }]
  for (const name of ['.fnw-c？d.md', '.fnw-a：b.md']) {
    nas.remove(name)
    delete state.files[name]
  }
  fs.writeFileSync(file, JSON.stringify(state))
  await nas.restart()
  await nas.turns()
  assert.deepEqual(reported(), [])
  assert.equal(nas.read('.fnw-c？d.md'), '# question\n')
  assert.equal(nas.read('.fnw-a：b.md'), '# colon\n')
  await nas.restart()
  nas.write('.fnw-c？d.md', '# question after restart\n')
  await nas.turns(3)
  assert.deepEqual(await inAccount(shared), ['a:b.md', 'c?d.md', 'plain.md'])
  assert.equal(shared.desktop.read('c?d.md'), '# question after restart\n')
  // Renamed on another device to a name that works, and deleted there.
  shared.desktop.write('a b.md', '# colon\n')
  await shared.desktop.removeNote('a:b.md')
  await shared.desktop.removeNote('c?d.md')
  await shared.desktop.sync()
  await nas.turns(3)
  assert.deepEqual(nas.list(), ['a b.md', 'plain.md'])
  assert.deepEqual(reported(), [])
  await nas.restart()
  await nas.turns()
  assert.deepEqual(reported(), [])
  assert.equal(nas.statusFile().notSynced.name, undefined)
})

await check('the first round after a sign-in is not called signed out', async () => {
  await fresh()
  fill(shared.desktop, 3, 'laptop')
  await shared.desktop.sync()
  const nas = await folderOf(shared, { signIn: false })
  const during = []
  await nas.restart({ fetchImpl: (url, init) => { if (String(url).includes('/changes')) during.push(nas.statusFile().state); return fetch(url, init) } })
  assert.equal(await nas.turns(1), 'signed-out:not-signed-in')
  // As the `login` command does it, in another process.
  await signIn(nas.folder, nas.config.stateDir, shared.desktop.engine.getState().account.username)
  assert.equal(await nas.turns(1), 'ok')
  assert.ok(during.length, 'the account was read')
  assert.deepEqual(during.filter((state) => !['starting', 'syncing'].includes(state)), [])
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
  // Coarse times: the same size and the same time, but the change time moved. In whole milliseconds, as the service
  // sees them: a fraction cut off here would change the time.
  if (await hasChangeTime()) {
    const time = Math.round(fs.statSync(nas.at('slow.bin')).mtimeMs)
    nas.write('slow.bin', 'data\n'.padEnd(2000, 'y'), time)
    assert.equal(Math.round(fs.statSync(nas.at('slow.bin')).mtimeMs), time)
    await nas.turns(3)
    await shared.desktop.sync()
    assert.ok(shared.desktop.read('slow.bin').endsWith('y'))
  } else skipped('an edit that keeps size and date, since it has no change time of its own')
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
  assert.equal(nas.statusFile().notSynced['open-elsewhere'], 1)
  assert.deepEqual(await inAccount(shared), [])
  nas.context.fault = null
  await until(nas, async () => (await inAccount(shared)).length === 1, 'it arrives once it is closed')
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
  fs.renameSync(path.join(nas.folder, sync.MARKER_PATH), nas.beside('marker'))
  nas.write('notes/n1.md', '# Note 1\n\nedited meanwhile\n')
  assert.equal(await nas.turns(3), 'paused:marker-missing')
  await untouched(nas, 'no marker')
  assert.ok(!shared.desktop.read('notes/n1.md').includes('meanwhile'))
  fs.renameSync(nas.beside('marker'), path.join(nas.folder, sync.MARKER_PATH))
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
    ['EIO', 'readdir', '/notes', 'paused:io-error'], ['ENOENT', 'readdir', '/notes', 'paused:listing-incomplete'],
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
  await nas.restart({ folderIo: sync.createFolderIo({ callMs: 1000 }), fault: ({ op, target }) => (op === 'readdir' && target === nas.at('notes') ? new Promise((resolve) => { held.push(resolve) }) : undefined) })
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

for (let first = 1; first <= PARTS; first += 1) await check(`a crash at every write step (${first} of ${PARTS})`, async () => {
  let nas = null
  let steps = 0
  let finished = false
  for (let kill = first; !finished; kill += PARTS) {
    assert.ok(kill < 200, 'the run ends')
    if (!nas || requests.length - sharedSince > 700) {
      await nextAccount()
      nas = await folderOf(shared, { config: { maxDeletePercent: 100, maxDeletes: 100_000 } })
      nas.write('edit-here.md', '# start\n')
      nas.write('edit-there.md', '# start\n')
      await nas.turns()
    }
    nas.write(`gone-here-${kill}.md`, `# gone here ${kill}\n`)
    nas.write(`gone-there-${kill}.md`, `# gone there ${kill}\n`)
    nas.write(`moved-${kill}.md`, `# moved ${kill}\n`)
    await nas.restart()
    assert.equal(await nas.turns(), 'ok', `before step ${kill}: ${JSON.stringify([requests.length - sharedSince, ...requests.filter(({ status }) => status >= 420).slice(-2)])}`)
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
    assert.equal(await nas.turns(3), 'ok', `step ${kill} ${JSON.stringify(requests.filter(({ status }) => status >= 420).slice(-2))}`)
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
  assert.ok(fs.readFileSync(shared.desktop.at('big.bin')).equals(big))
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
  answer = (method) => (method === 'PUT' ? json(507, { error: 'voll', reason: 'server-full' }, { 'Retry-After': '300' }) : null)
  sent = []
  assert.equal(await nas.turns(2), 'attention:server-full')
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

/** Stands in for electron/fanote-import.cjs: looks through the whole folder by itself, as that one does. */
const stubImporter = (calls) => ({
  createImporter: (options) => ({
    async run(root, { exclude, maxArchiveBytes }) {
      if (!await options.accountReady(root)) return { waiting: 'account-not-ready' }
      calls.push({ exclude, maxArchiveBytes })
      const result = { imported: 0, duplicates: 0, left: [], more: false, removedPaths: [] }
      const names = fs.readdirSync(root, { recursive: true }).filter((name) => !name.startsWith('.fanotes') && fs.statSync(path.join(root, name)).isFile())
      for (const name of names) {
        if (!/\.(?:md|pdf)$/u.test(name) || exclude.some((prefix) => name === prefix || name.startsWith(`${prefix}/`))) continue
        if (name.startsWith('damaged')) { result.left.push({ path: name, reason: 'damaged' }); continue }
        if (await options.isBusy(name)) { result.left.push({ path: name, reason: 'busy' }); continue }
        let text
        try { text = await fs.promises.readFile(path.join(root, name)) } catch { result.left.push({ path: name, reason: 'unreadable' }); continue }
        const created = '2026-12-01T08:00:00.000Z'
        const { bytes: archive } = await sync.writeFanote({ kind: 'markdown', title: path.basename(name), created, modified: created, generator: { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }, entries: { 'note.md': text } })
        fs.writeFileSync(path.join(root, '.stub.tmp'), archive)
        await fs.promises.rename(path.join(root, '.stub.tmp'), path.join(root, name.replace(/\.\w+$/u, '.fanote')))
        fs.rmSync(path.join(root, name))
        result.imported += 1
        result.removedPaths.push(name)
      }
      return result
    },
    removedByImport: async () => [],
  }),
})
const anyImporter = () => sync.bundledImporter ?? stubImporter([])

const converted = await makeAccount()
await check('old notes are converted when the account allows it', async () => {
  const calls = []
  const nas = await folderOf(converted, { importer: stubImporter(calls) })
  nas.write('before.md', '# before\n')
  assert.equal(await nas.turns(3), 'ok')
  assert.equal(calls.length, 0, 'the account still has the old format')
  assert.deepEqual(await inAccount(converted), ['before.md'])
  // This service is no obstacle for the conversion, and it never takes part in it.
  await convertAccount(converted)
  assert.equal((await converted.desktop.engine.fanoteFormatState()).state, 'converted')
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
  assert.ok(nas.has('copied.fanote') && !nas.has('copied.md'))
  const names = await inAccount(converted)
  // The damaged one syncs as it is; Office files are never touched; the old file that had synced stays.
  assert.deepEqual(names, ['before.md', 'copied.fanote', 'damaged.pdf', 'table.xlsx'])
  assert.equal(nas.current.counters.converted, 1)
})

await check('the importer does not use up the limit for deletes, and does not lift it', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account, { importer: anyImporter() })
  // 60 old notes that have synced, and 60 other files.
  const old = (place, name) => place.write(name, `# ${name}\n`, Date.now() - 60_000)
  for (let index = 0; index < 60; index += 1) { old(nas, `synced ${index}.md`); nas.write(`files/f${index}.bin`, `file ${index}`) }
  assert.equal(await nas.turns(2), 'ok')
  await convertAccount(account)
  // Offline, refused, an error: the account's state, or what it shares, is not known, and nothing is converted.
  for (const [what, status] of [[/formats\/fanote/u, 500], [/formats\/fanote/u, 403], [/formats\/fanote/u, 0], [/\/shares$/u, 500]]) {
    await nas.restart({ fetchImpl: async (url, init) => {
      if (!what.test(String(url))) return fetch(url, init)
      if (!status) throw new TypeError('fetch failed')
      return json(status, { error: 'nein' })
    } })
    old(nas, 'copied 0.md')
    await nas.turns(3)
    assert.ok(nas.has('copied 0.md') && !nas.list().some((name) => name.endsWith('.fanote')), `not known: ${what} ${status}`)
  }
  await nas.restart()
  // 60 more are copied in, and handwriting for the 60 that have synced; at the same time 30 files are deleted by hand.
  for (let index = 0; index < 60; index += 1) {
    old(nas, `copied ${index}.md`)
    nas.write(`synced ${index}.famd`, serializeFamd(`# synced ${index}.md\n`, { ink: { version: 1, strokes: [] } }), Date.now() - 60_000)
  }
  for (let index = 0; index < 30; index += 1) nas.remove(`files/f${index}.bin`)
  await nas.turns(5)
  for (let wait = 0; wait < 10 && nas.statusFile().waitingForConversion; wait += 1) await nas.turns(1)
  await nas.turns(2)
  let names = await inAccount(account)
  assert.equal(names.filter((name) => name.endsWith('.fanote')).length, 120)
  assert.equal(names.filter((name) => name.endsWith('.md')).length, 0, 'the old files are deleted without a question')
  assert.equal(nas.state(), 'attention:deletions-need-confirmation')
  assert.equal(nas.statusFile().heldDeletions.count, 30, 'only the files deleted by hand are held')
  assert.equal(names.filter((name) => name.endsWith('.bin')).length, 60)
  assert.ok(nas.current.deletions.confirm(nas.statusFile().heldDeletions.token, 'restore').ok)
  assert.equal(await nas.turns(2), 'ok')
  // The 60 deletes of the importer were a moment ago; a few by hand still go through.
  nas.remove('files/f1.bin')
  nas.remove('files/f2.bin')
  assert.equal(await nas.turns(3), 'ok')
  names = await inAccount(account)
  assert.equal(names.filter((name) => name.endsWith('.bin')).length, 58)
})

await check('with the real importer', async () => {
  if (!sync.bundledImporter) { console.log('       the importer is not in this tree: skipped'); return }
  await convertAccount(converted)
  const nas = await folderOf(converted, { importer: sync.bundledImporter })
  nas.write('Fach/real.md', '# real\n\ntext\n')
  nas.write('Fach/scan.pdf', Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5000, 'x'), Buffer.from('\n%%EOF\n')]))
  for (const name of ['Fach/real.md', 'Fach/scan.pdf']) fs.utimesSync(nas.at(name), new Date(Date.now() - 60_000), new Date(Date.now() - 60_000))
  await nas.turns(6)
  const names = (await inAccount(converted)).filter((name) => name.startsWith('Fach/'))
  assert.deepEqual(names, ['Fach/real.fanote', 'Fach/scan.fanote'])
  assert.ok(nas.list({ all: true }).some((name) => name.startsWith('.fanotes/legacy-backup/') && name.endsWith('real.md')))
  assert.equal(nas.state(), 'ok')
  // Killed after the importer took 30 synced files away, before the sync heard of it: its log says so, and the limit
  // does not hold them. 30 files deleted by hand at the same time are held.
  const second = await makeAccount()
  const other = await folderOf(second, { importer: sync.bundledImporter })
  for (let index = 0; index < 30; index += 1) { other.write(`old ${index}.md`, `# old ${index}\n`, Date.now() - 60_000); other.write(`files/f${index}.bin`, `file ${index}`) }
  assert.equal(await other.turns(2), 'ok')
  await convertAccount(second)
  const importer = sync.bundledImporter.createImporter({ accountReady: async () => true, settleMs: 10 })
  assert.equal((await importer.run(other.folder, { exclude: [] })).imported, 30)
  other.remove('files')
  await other.restart()
  await other.turns(4)
  const left = await inAccount(second)
  assert.equal(left.filter((name) => name.endsWith('.fanote')).length, 30)
  assert.equal(left.filter((name) => name.endsWith('.md')).length, 0)
  assert.equal(left.filter((name) => name.endsWith('.bin')).length, 30)
  assert.equal(other.statusFile().heldDeletions.count, 30)
})

await check('old notes that have synced are not converted because of a new one, whole or broken', async () => {
  if (!sync.bundledImporter) { console.log('       the importer is not in this tree: skipped'); return }
  const account = await makeAccount()
  const nas = await folderOf(account, { importer: sync.bundledImporter })
  const at = Date.now() - 60_000
  const loose = ['Loose/a.md', 'Loose/b.md', 'Loose/c.md']
  for (const name of loose) nas.write(name, `# ${name}\n`, at)
  assert.equal(await nas.turns(3), 'ok')
  await convertAccount(account)
  await nas.restart()
  // Cut off, empty, and no handwriting at all.
  nas.write('Odd/cut.pdf', '%PDF-1.4 half', at)
  nas.write('Odd/empty.md', '', at)
  nas.write('Odd/broken.famd', 'no famd', at)
  for (const again of [false, true]) {
    if (again) await nas.restart()
    await nas.turns(10)
    assert.ok(loose.every((name) => nas.has(name)), `the synced notes stay${again ? ', also after a restart' : ''}`)
    assert.ok(!nas.list({ all: true }).some((name) => /^(?:Loose\/.*\.fanote|\.fanotes\/legacy-backup\/.*Loose\/.*)$/u.test(name)), 'and are not converted')
    assert.deepEqual((await inAccount(account)).filter((name) => name.startsWith('Loose/')), loose)
    assert.equal(nas.current.counters.deletes, 0)
  }
  // A whole note that is copied in, and new handwriting of a synced one: only these two become archives.
  nas.write('Loose/new.md', '# new\n', at)
  nas.write('Loose/a.famd', serializeFamd('# Loose/a.md\n', { ink: { version: 1, id: 'ink-t', strokes: [{ id: 'one', points: [{ x: 0.1, y: 0.2 }, { x: 0.15, y: 0.25 }] }] } }), at)
  const expected = ['Loose/a.fanote', 'Loose/b.md', 'Loose/c.md', 'Loose/new.fanote']
  await until(nas, async () => (await inAccount(account)).filter((name) => name.startsWith('Loose/')).join() === expected.join(), 'the account follows')
  await nas.turns(5)
  assert.deepEqual(nas.list().filter((name) => name.startsWith('Loose/')), expected)
  assert.match(Buffer.from(await (await fanoteStore.readFanoteFile(nas.at('Loose/a.fanote'))).archive.read('note.famd')).toString('utf8'), /"one"/u)
  assert.equal(nas.state(), 'ok')
})

await check('handwriting and side pages that come after their PDF was converted go into its archive', async () => {
  if (!sync.bundledImporter) { console.log('       the importer is not in this tree: skipped'); return }
  const account = await makeAccount()
  await convertAccount(account)
  const nas = await folderOf(account, { importer: sync.bundledImporter })
  const at = Date.now() - 60_000
  const pdf = (seed) => Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5000, seed), Buffer.from('\n%%EOF\n')])
  for (const name of ['one', 'two', 'three']) nas.write(`${name}.pdf`, pdf(name), at)
  await until(nas, async () => ['one', 'two', 'three'].every((name) => nas.has(`${name}.fanote`)), 'converted')
  const entries = async (name) => (await fanoteStore.readFanoteFile(nas.at(name))).archive.names
  // What an import wrote counts as quiet after 15 s.
  for (const name of ['one', 'two', 'three']) fs.utimesSync(nas.at(`${name}.fanote`), new Date(at), new Date(at))
  nas.write('.fanotes/pdf-side/two.pdf.famd', serializeFamd('', { ink: { version: 1, strokes: [] } }), at)
  await until(nas, async () => (await entries('two.fanote')).includes('side-pages.famd'), 'side pages alone start a run')
  nas.write('one.famd', serializeFamd('', { pdfFrame: 2, ink: { version: 1, strokes: [] } }), at)
  nas.write('three.famd', serializeFamd('', { ink: { version: 1, strokes: [] } }), at)
  await until(nas, async () => (await entries('one.fanote')).includes('note.famd'), 'handwriting')
  await until(nas, async () => (await inAccount(account)).includes('three.famd'), 'what is not certain syncs as it is')
  await until(nas, async () => !(await inAccount(account)).some((name) => /(?:one|two)\.(?:pdf\.)?famd$/u.test(name)), 'the loose ones are gone')
  assert.deepEqual((await inAccount(account)).sort(), ['one.fanote', 'three.famd', 'three.fanote', 'two.fanote'])
  assert.deepEqual(await entries('three.fanote'), ['document.pdf', 'preview.pdf'])
})

await check('loose handwriting beside a typed note that is an archive goes into it, without the app; a version that cannot be united stays visible', async () => {
  if (!sync.bundledImporter) { console.log('       the importer is not in this tree: skipped'); return }
  const account = await makeAccount()
  await convertAccount(account)
  const nas = await folderOf(account, { importer: sync.bundledImporter })
  const at = Date.now() - 60_000
  const ink = (id, x = 0.1) => ({ version: 1, id: 'ink-t', strokes: [{ id, points: [{ x, y: 0.2 }, { x: x + 0.05, y: 0.25 }, ...(id === 'three' ? [{ x: x + 0.1, y: 0.2 }] : [])] }] })
  const texts = { plain: '# plain\n', drawn: '# drawn\n', moved: '# moved\n', '.markdown': '# long\n' }
  nas.write('plain.md', texts.plain, at)
  nas.write('long.markdown', texts['.markdown'], at)
  nas.write('drawn.md', texts.drawn, at)
  nas.write('drawn.famd', serializeFamd(texts.drawn, { updatedAt: '2026-01-01T00:00:00.000Z', ink: ink('one') }), at)
  // A stroke of the same shape somewhere else on the paper: moved, or another one? Nobody can say.
  nas.write('moved.md', texts.moved, at)
  nas.write('moved.famd', serializeFamd(texts.moved, { updatedAt: '2026-01-01T00:00:00.000Z', ink: ink('one') }), at)
  const notes = ['plain', 'long', 'drawn', 'moved']
  await until(nas, async () => notes.every((name) => nas.has(`${name}.fanote`)), 'converted')
  for (const name of notes) fs.utimesSync(nas.at(`${name}.fanote`), new Date(at), new Date(at))
  nas.write('plain.famd', serializeFamd(texts.plain, { ink: ink('two') }), at)
  nas.write('long.famd', serializeFamd(texts['.markdown'], { ink: ink('two') }), at)
  nas.write('drawn.famd', serializeFamd(texts.drawn, { updatedAt: '2026-01-02T00:00:00.000Z', ink: ink('three', 0.5) }), at)
  nas.write('moved.famd', serializeFamd(texts.moved, { updatedAt: '2026-01-02T00:00:00.000Z', ink: ink('four', 0.7) }), at)
  const inside = async (name) => Buffer.from(await (await fanoteStore.readFanoteFile(nas.at(name))).archive.read('note.famd')).toString('utf8')
  await until(nas, async () => notes.every((name) => !nas.has(`${name}.famd`)), 'the loose handwriting is in its notes')
  assert.match(await inside('plain.fanote'), /two/u)
  assert.match(await inside('long.fanote'), /two/u)
  assert.match(await inside('drawn.fanote'), /"one"/u)
  assert.match(await inside('drawn.fanote'), /"three"/u)
  await until(nas, async () => (await inAccount(account)).every((name) => name.endsWith('.fanote')) && (await inAccount(account)).length === 5, 'the account has the same notes')
  const [copy] = (await inAccount(account)).filter((name) => name.includes('(Konflikt'))
  assert.match(copy, /^moved/u)
  const places = await Promise.all(['moved.fanote', copy].map(async (name) => /"x":(0\.\d)/u.exec(await inside(name))?.[1]))
  assert.deepEqual(places.sort(), ['0.1', '0.7'], 'both places are kept')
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
  assert.notEqual(written[1][1].ownerId, written[0][1].ownerId)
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

// ── What the review of the first version found ─────────────────────────────────────────────────────────────────────

await check('a kill right after a delete does not reset the limit', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  fill(nas, 300)
  assert.equal(await nas.turns(), 'ok')
  for (let index = 0; index < 20; index += 1) nas.remove(`notes/n${index}.md`)
  let deletes = 0
  let killed = () => undefined
  const kill = new Promise((resolve) => { killed = resolve })
  nas.context.fetch = async (url, init) => {
    const response = await fetch(url, init)
    if (init?.method === 'DELETE' && response.ok && (deletes += 1) === 20) { nas.context.dead = true; killed(); return new Promise(() => undefined) }
    return response
  }
  void nas.turns(3)
  await kill
  await nas.restart()
  for (let index = 20; index < 40; index += 1) nas.remove(`notes/n${index}.md`)
  await nas.turns(4)
  assert.equal((await inAccount(account)).length, 280)
  assert.equal(nas.state(), 'attention:deletions-need-confirmation')
  assert.equal(nas.statusFile().heldDeletions.count, 20)
  assert.ok(nas.current.deletions.confirm(nas.statusFile().heldDeletions.token, 'restore').ok)
  assert.equal(await nas.turns(2), 'ok')
  // Deletes that failed are tried again and do not add up; after the ten minutes they count no more.
  nas.clockAhead += 11 * 60_000
  for (let index = 100; index < 115; index += 1) nas.remove(`notes/n${index}.md`)
  nas.context.fetch = async (url, init) => (init?.method === 'DELETE' ? json(403, { error: 'nein' }) : fetch(url, init))
  await nas.turns(4)
  assert.equal(nas.statusFile().heldDeletions.count, 0)
  assert.equal((await inAccount(account)).length, 280)
  nas.context.fetch = null
  await nas.turns(2)
  assert.equal((await inAccount(account)).length, 265)
  nas.clockAhead += 11 * 60_000
  for (let index = 120; index < 135; index += 1) nas.remove(`notes/n${index}.md`)
  assert.equal(await nas.turns(3), 'ok')
  assert.equal((await inAccount(account)).length, 250)
})

await check('a write that the share lost is not a delete', async () => {
  const nas = await filled()
  shared.desktop.write('new.md', '# new\n')
  shared.desktop.write('notes/n1.md', '# edited\n')
  await shared.desktop.sync()
  await nas.turns(1)
  // Gone before anybody looked: the server's copy comes again.
  nas.remove('new.md')
  nas.remove('notes/n1.md')
  assert.equal(await nas.turns(4), 'ok')
  assert.equal(nas.read('new.md'), '# new\n')
  assert.equal(nas.read('notes/n1.md'), '# edited\n')
  assert.equal((await inAccount(shared)).length, 16)
  // Deleted after it was seen: a delete.
  nas.remove('new.md')
  await nas.turns(3)
  assert.ok(!(await inAccount(shared)).includes('new.md'))
  // A share that loses every write: not for ever, and still nothing is deleted.
  const { written } = nas.current.counters
  shared.desktop.write('never.md', '# never\n')
  await shared.desktop.sync()
  for (let round = 0; round < 8; round += 1) { await nas.turns(1); nas.remove('never.md') }
  await nas.turns(3)
  assert.ok((await inAccount(shared)).includes('never.md'))
  assert.equal(nas.state(), 'attention:deletions-need-confirmation')
  assert.ok(nas.current.counters.written - written <= 4, `${nas.current.counters.written - written} writes`)
})

await check('names that cannot sync are counted', async () => {
  await convertAccount(converted)
  const nas = await folderOf(converted, { importer: anyImporter() })
  const pdf = `%PDF-1.4\n${'x'.repeat(3000)}\n%%EOF\n`
  const names = possible(['Scan 12:30.pdf', 'x.pdf.', 'CON.pdf', 'what?.pdf', 'dir:1/note.md', 'a\\b.pdf'])
  for (const name of [...names, 'good.bin']) nas.write(name, pdf, Date.now() - 60_000)
  await nas.turns(6)
  assert.deepEqual(nas.statusFile().notSynced, { name: names.length })
  assert.equal(nas.state(), 'ok')
  for (const name of names) assert.equal(nas.read(name), pdf, `${name} is as it was`)
  const there = await inAccount(converted)
  assert.ok(there.includes('good.bin') && !there.some((name) => /Scan|CON|what/u.test(name)))
})

await check('a folder that became a link stops nothing else', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account, { config: { maxDeletePercent: 100 } })
  fill(nas, 5, 'Docs')
  fill(nas, 5, 'Plan')
  nas.write('other.md', '# other\n')
  assert.equal(await nas.turns(), 'ok')
  const away = nas.beside('elsewhere')
  const linked = canLink()
  if (linked) {
    fs.renameSync(nas.at('Docs'), away)
    fs.symlinkSync(away, nas.at('Docs'))
  } else skipped('a link in place of a folder; a file in place of one is checked')
  fs.renameSync(nas.at('Plan'), `${away}-2`)
  nas.write('Plan', 'a file now')
  await account.desktop.sync()
  nas.write('other.md', '# other, edited\n')
  account.desktop.write('Docs/n1.md', '# from the laptop\n')
  account.desktop.write('new.md', '# new\n')
  await account.desktop.sync()
  assert.equal(await nas.turns(5), 'ok')
  const names = await inAccount(account)
  assert.equal(names.filter((name) => /^(?:Docs|Plan)\//u.test(name)).length, 10, 'nothing is deleted')
  assert.equal(account.desktop.read('other.md'), '# other, edited\n')
  assert.equal(nas.read('new.md'), '# new\n')
  if (linked) assert.equal(fs.readFileSync(path.join(away, 'n1.md'), 'utf8'), '# Note 1\n\nText 1\n', 'nothing is written through the link')
  assert.ok(nas.statusFile().notSynced.link >= 1)
  // The folder is back: everything goes on.
  if (linked) {
    fs.rmSync(nas.at('Docs'))
    fs.renameSync(away, nas.at('Docs'))
  }
  nas.remove('Plan')
  fs.renameSync(`${away}-2`, nas.at('Plan'))
  assert.equal(await nas.turns(3), 'ok')
  assert.equal(nas.read('Docs/n1.md'), '# from the laptop\n')
  assert.equal(nas.statusFile().notSynced.link, undefined)
})

await check('folders and names that stay out are not converted', async () => {
  await convertAccount(converted)
  const nas = await folderOf(converted, { importer: anyImporter(), config: { localFolders: ['Private', 'deep/er'], ignore: ['draft*', 'Attic'] } })
  const stay = ['Private/a.md', 'Private/sub/b.md', 'private/c.md', 'deep/er/d.md', 'draft one.md', 'Attic/e.md', 'x/Attic/f.md', '#recycle/g.md', 'x/#recycle/h.md', '$RECYCLE.BIN/i.md', '@eaDir/j.md', 'System Volume Information/k.md', '.hidden/l.md']
  for (const name of stay) nas.write(name, `# ${name}\n`, Date.now() - 60_000)
  nas.write('deep/go.md', '# go\n', Date.now() - 60_000)
  await until(nas, async () => nas.has('deep/go.fanote'), 'the other note is converted')
  await nas.turns(3)
  for (const name of stay) assert.equal(nas.read(name), `# ${name}\n`, name)
  assert.ok(!nas.list({ all: true }).some((name) => /legacy-backup\/.*\/(?:[a-f]|[h-l]|draft one)\.md$/u.test(name)))
  assert.ok(!(await inAccount(converted)).some((name) => /Private|private|draft|Attic|recycle/iu.test(name)))
})

await check('a story that is copied in is converted as a whole', async () => {
  if (!sync.bundledImporter) { console.log('       the importer is not in this tree: skipped'); return }
  await convertAccount(converted)
  const nas = await folderOf(converted, { importer: sync.bundledImporter })
  const at = Date.now() - 60_000
  nas.write('My story.story/story.json', JSON.stringify({ version: 1, title: 'My story', items: [{ id: 'a', type: 'scene', title: 'One', file: 'one.md' }] }), at)
  nas.write('My story.story/one.md', '# One\n\ntext\n', at)
  await until(nas, async () => nas.has('My story.fanote'), 'converted')
  assert.ok(!nas.has('My story.story/one.md'))
})

/** Size and times as they were first seen, whatever happens to the file: what SMB can show while a copy runs. */
const freeze = (nas, ...names) => {
  const seen = new Map()
  nas.context.fault = ({ op, target }) => {
    if (op !== 'lstat' || !names.some((name) => target === nas.at(name))) return undefined
    return (info) => {
      if (!seen.has(target)) seen.set(target, { mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs })
      return Object.assign(info, seen.get(target))
    }
  }
}

await check('half copied files neither leave nor get converted', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account, { importer: anyImporter(), longWaitMs: 4000 })
  const at = Date.now() - 60_000
  const whole = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200_000, 'x'), Buffer.from('\n%%EOF\n')])
  const half = Buffer.alloc(whole.length)
  whole.copy(half, 0, 0, 90_000)
  const { bytes: archive } = await sync.writeFanote({ kind: 'markdown', title: 'a', created: '2026-12-01T08:00:00.000Z', modified: '2026-12-01T08:00:00.000Z', generator: { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }, entries: { 'note.md': Buffer.from('# a\n'.repeat(50)) } })
  const cut = Buffer.alloc(archive.length)
  Buffer.from(archive).copy(cut, 0, 0, archive.length >> 1)
  const other = Buffer.alloc(50_000)
  Buffer.alloc(20_000, 'y').copy(other)
  nas.write('half.pdf', half, at)
  nas.write('end missing.pdf', whole.subarray(0, 100_000), at)
  nas.write('other.bin', other, at)
  nas.write('good.bin', 'good', at)
  freeze(nas, 'half.pdf', 'end missing.pdf', 'other.bin')
  await nas.turns(5)
  assert.deepEqual(await inAccount(account), ['good.bin'])
  assert.equal(nas.statusFile().notSynced.incomplete, 3)
  assert.equal(nas.state(), 'ok')
  // The rest of one arrives; size and times still look the same.
  fs.writeFileSync(nas.at('half.pdf'), whole)
  await until(nas, async () => (await inAccount(account)).includes('half.pdf'), 'it goes up when it is whole')
  assert.ok(fs.readFileSync(account.desktop.at('half.pdf')).equals(whole))
  // Zeros at the end exist in good files too: after a long rest it goes up as it is. A PDF without its end never does.
  await until(nas, async () => (await inAccount(account)).includes('other.bin'), 'zeros at the end only wait')
  assert.ok(!account.desktop.has('end missing.pdf'))
  // It is not read again and again: the pauses grow.
  let reads = 0
  const frozen = nas.context.fault
  nas.context.fault = (call) => { if (call.op === 'open' && call.target.endsWith('end missing.pdf')) reads += 1; return frozen(call) }
  await nas.turns(25)
  assert.ok(reads <= 3, `${reads} reads in 25 looks`)
  assert.equal(nas.statusFile().notSynced.incomplete, 1)
  assert.ok(fs.readFileSync(nas.at('end missing.pdf')).equals(whole.subarray(0, 100_000)), 'and never changed')

  // Converting takes the original away: stricter still.
  await convertAccount(account)
  await nas.restart()
  for (const name of ['note.md', 'open.md', 'zeros.md']) nas.write(name, '# begin\n', at)
  fs.writeFileSync(nas.at('zeros.md'), Buffer.concat([Buffer.from('# begin\n'), Buffer.alloc(100)]))
  nas.write('broken.fanote', cut, at)
  freeze(nas, 'note.md', 'zeros.md', 'end missing.pdf')
  const frozenNotes = nas.context.fault
  nas.context.fault = (call) => {
    if (call.op === 'open' && call.target.endsWith('open.md')) throw Object.assign(new Error('sharing violation'), { code: 'ETXTBSY' })
    return frozenNotes(call)
  }
  // The text grows under the same size and times as far as the share tells.
  for (let round = 0; round < 6; round += 1) { nas.write('note.md', `# begi${round}\n`, at); await nas.turns(1) }
  assert.ok(nas.has('note.md') && nas.has('open.md') && nas.has('zeros.md') && nas.has('end missing.pdf'))
  assert.ok(!nas.list().some((name) => /^(?:note|open|zeros|end missing)\.fanote$/u.test(name)))
  assert.equal(nas.statusFile().notSynced['open-elsewhere'], 1)
  await until(nas, async () => nas.has('note.fanote'), 'converted once two reads agree')
  nas.context.fault = frozenNotes
  await until(nas, async () => nas.has('open.fanote'), 'converted once it is closed')
  assert.ok(nas.has('zeros.md') && nas.has('end missing.pdf'))
  const names = await inAccount(account)
  assert.ok(!names.includes('broken.fanote') && !names.includes('end missing.pdf'))
  assert.ok(nas.statusFile().notSynced.incomplete >= 2)
})

await check('a clock that jumps does not empty the trash', async () => {
  const nas = await filled()
  await shared.desktop.removeNote('notes/n2.md')
  await shared.desktop.sync()
  await nas.turns()
  const kept = () => nas.trashed('deleted').length
  assert.equal(kept(), 1)
  const HOUR = 60 * 60_000
  // Half a day at a time, the clock is believed.
  for (let step = 0; step < 4; step += 1) { nas.clockAhead += 12 * HOUR; await nas.turns(1) }
  nas.clockAhead += 31 * 24 * HOUR
  await nas.turns(3)
  assert.equal(kept(), 1, 'a jump of 31 days')
  await nas.restart()
  await nas.turns(2)
  assert.equal(kept(), 1, 'and a restart')
  // The wrong time is put right: nothing happened.
  nas.clockAhead -= 31 * 24 * HOUR
  for (let step = 0; step < 3; step += 1) { nas.clockAhead += 12 * HOUR; await nas.turns(1) }
  assert.equal(kept(), 1)
  // Time that passes as usual does empty it.
  for (let step = 0; step < 62; step += 1) { nas.clockAhead += 12 * HOUR; await nas.turn() }
  assert.equal(kept(), 0)
})

await check('one state directory per folder, one process per state directory', async () => {
  const account = await makeAccount()
  const first = await folderOf(account)
  fill(first, 5)
  assert.equal(await first.turns(), 'ok')
  await assert.rejects(folderOf(account, { folder: first.folder }), /set up before/u)
  const second = await folderOf(account, { folder: first.folder, adopt: true })
  assert.equal(await second.turns(), 'ok')
  first.remove('notes/n1.md')
  const { deletes } = first.current.counters
  assert.equal(await first.turns(3), 'paused:folder-taken-over')
  assert.equal(first.current.counters.deletes, deletes)
  // A state directory that was copied to another computer.
  const anchorFile = path.join(second.config.stateDir, 'folder.json')
  const anchor = JSON.parse(fs.readFileSync(anchorFile, 'utf8'))
  if (anchor.machine) {
    sync.writeJson(second.config.stateDir, 'folder.json', { ...anchor, machine: '0'.repeat(32) })
    assert.throws(() => sync.readAnchor(second.config.stateDir), /another computer/u)
  }
  // The lock: a name that any local user could take first does not matter, and a stale file does not block.
  const { stateDir } = first.config
  const name = createHash('sha256').update(`fanotes-folder-sync\0${process.geteuid()}\0state:${stateDir}`).digest('hex')
  const squatter = createServer()
  await new Promise((resolve) => { squatter.listen({ path: `\0fanotes-folder-sync-${name}` }, resolve) })
  const lock = await sync.takeLock(stateDir)
  squatter.close()
  assert.ok(lock, 'a socket of somebody else does not keep the service from starting')
  assert.ok(lock.held() && sync.isLocked(stateDir))
  assert.equal(await sync.takeLock(stateDir), null)
  const file = path.join(stateDir, 'service.lock')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const held = JSON.parse(fs.readFileSync(file, 'utf8'))
  fs.writeFileSync(file, JSON.stringify({ ...held, id: 'other', started: '1' }))
  assert.ok(!lock.held() && !sync.isLocked(stateDir), 'the number of the process was given out again')
  const next = await sync.takeLock(stateDir)
  assert.ok(next.held())
  lock()
  assert.ok(next.held(), 'the old holder does not remove the new lock')
  next()
  assert.ok(!fs.existsSync(file))
  assert.deepEqual(fs.readdirSync(stateDir).filter((entry) => entry.startsWith('service.lock')), [])
})

await check('a sign-in that cannot be sealed is not stored', async () => {
  const stateDir = path.join(scratch, 'sealed')
  fs.mkdirSync(stateDir, { mode: 0o700 })
  const config = { stateDir, secretKeyCredential: 'key' }
  const storage = { isEncryptionAvailable: () => true, encryptString: () => { throw new Error('no') }, decryptString: () => '' }
  const host = (safeStorage) => sync.strictSecrets(sync.createSyncHost({ vaultRoot: async () => stateDir, userDataDirectory: stateDir, safeStorage }), config, safeStorage)
  await assert.rejects(host(storage).writeSecrets('{"token":"t"}'), /cannot be sealed/u)
  assert.deepEqual(fs.readdirSync(stateDir), [], 'no key file, no sign-in')
  // Stored before the setting was added.
  await sync.createSyncHost({ vaultRoot: async () => stateDir, userDataDirectory: stateDir, safeStorage: { isEncryptionAvailable: () => false } }).writeSecrets('{"token":"t"}')
  await assert.rejects(host(storage).readSecrets(), /without the key/u)
  assert.match(fs.readFileSync(new URL('../folder-sync/fanotes-folder-sync.service', import.meta.url), 'utf8'), /^LimitCORE=0$/mu)
})

// ── Trouble with one file, with a PDF, with the state directory ───────────────────────────────────────────────────────

const errorOf = (code) => Object.assign(new Error(`${code}: i/o error`), { code })
/** EIO for these files, as from a damaged sector. */
const unreadableFiles = (nas, ...names) => ({ op, target }) => { if (['open', 'readFile'].includes(op) && names.some((name) => target === nas.at(name))) throw errorOf('EIO') }

await check('one file with input/output errors does not stop the rest', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  fill(nas, 8)
  assert.equal(await nas.turns(), 'ok')
  await account.desktop.sync()
  nas.write('bad.pdf', '%PDF-1.4\nbad\n%%EOF\n')
  nas.write('good.md', '# good\n')
  nas.write('notes/n3.md', '# edited here\n')
  let reads = 0
  const bad = unreadableFiles(nas, 'bad.pdf', 'notes/n1.md', 'notes/n2.md', 'notes/n3.md')
  nas.context.fault = (call) => { if (call.op !== 'lstat' && call.target === nas.at('bad.pdf')) reads += 1; return bad(call) }
  account.desktop.write('notes/n1.md', '# from the laptop\n')
  await account.desktop.removeNote('notes/n2.md')
  account.desktop.write('from-laptop.md', '# laptop\n')
  await account.desktop.sync()
  await until(nas, async () => (await inAccount(account)).includes('good.md') && nas.has('from-laptop.md'), 'the other files sync in both directions')
  await nas.turns(20)
  assert.equal(nas.state(), 'ok')
  assert.ok(nas.statusFile().notSynced.unreadable >= 2, 'the status counts it')
  assert.ok(reads <= 8, `${reads} reads in more than 20 looks`)
  // Present, so nothing about it is decided: not gone, not replaced, not uploaded.
  assert.equal(nas.read('notes/n1.md'), '# Note 1\n\nText 1\n')
  assert.ok(nas.has('notes/n2.md') && nas.has('bad.pdf'))
  const there = await inAccount(account)
  assert.ok(!there.includes('bad.pdf') && there.includes('notes/n3.md'))
  assert.equal(nas.current.counters.deletes, 0)
  // Names only in the private list, for `status --names`.
  const names = JSON.parse(fs.readFileSync(path.join(nas.config.stateDir, 'not-synced.json'), 'utf8'))
  assert.ok(names.some(({ kind, name }) => kind === 'unreadable' && name === 'bad.pdf'))
  assert.equal(fs.statSync(path.join(nas.config.stateDir, 'not-synced.json')).mode & 0o777, 0o600)
  assert.ok(!/bad\.pdf|n1\.md/u.test(fs.readFileSync(path.join(nas.config.stateDir, 'status.json'), 'utf8') + nas.logs.join('')))
  nas.context.fault = null
  await world.run(nas.context, () => nas.current.syncOnce())
  await nas.turns(3)
  assert.equal(nas.read('notes/n1.md'), '# from the laptop\n')
  assert.ok(!nas.has('notes/n2.md'))
  assert.ok((await inAccount(account)).includes('bad.pdf'))
  assert.equal(account.desktop.read('notes/n3.md'), '# edited here\n')
  assert.deepEqual(nas.statusFile().notSynced, {})

  // A file that cannot even be looked at: listed, so there.
  nas.context.fault = ({ op, target }) => { if (op === 'lstat' && target === nas.at('notes/n4.md')) throw errorOf('EIO') }
  nas.write('after.md', '# after\n')
  assert.equal(await nas.turns(4), 'ok')
  assert.ok((await inAccount(account)).includes('after.md') && account.desktop.has('notes/n4.md'))
  assert.deepEqual(nas.statusFile().notSynced, { unreadable: 1 })
  assert.equal(nas.statusFile().stillBeingWritten, 0)
})

await check('one file that cannot be written does not stop the rest', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  fill(nas, 5)
  assert.equal(await nas.turns(), 'ok')
  await account.desktop.sync()
  account.desktop.write('new.md', '# new\n')
  account.desktop.write('notes/n1.md', '# n1 from the laptop\n')
  account.desktop.write('other.md', '# other\n')
  await account.desktop.sync()
  nas.context.fault = ({ op, to }) => { if (op === 'rename' && [nas.at('new.md'), nas.at('notes/n1.md')].includes(to)) throw errorOf('EIO') }
  nas.write('mine.md', '# mine\n')
  await until(nas, async () => nas.has('other.md') && (await inAccount(account)).includes('mine.md'), 'the other files sync')
  assert.equal(await nas.turns(3), 'ok')
  assert.deepEqual(nas.statusFile().notSynced, { unreadable: 2 })
  assert.ok(!nas.has('new.md'))
  assert.equal(nas.read('notes/n1.md'), '# Note 1\n\nText 1\n')
  assert.ok(!nas.list({ all: true }).some((name) => name.endsWith('.tmp')), 'no temporary files are left')
  nas.context.fault = null
  await world.run(nas.context, () => nas.current.syncOnce())
  await nas.turns(3)
  assert.equal(nas.read('new.md'), '# new\n')
  assert.equal(nas.read('notes/n1.md'), '# n1 from the laptop\n')
  assert.deepEqual(nas.statusFile().notSynced, {})
})

await check('input/output errors that are about the share still pause', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  fill(nas, 12)
  assert.equal(await nas.turns(), 'ok')
  // Five different files in one round.
  const five = [0, 1, 2, 3, 4].map((index) => `bad${index}.bin`)
  for (const name of five) nas.write(name, `bytes of ${name}`)
  nas.context.fault = unreadableFiles(nas, ...five)
  const states = []
  for (let turn = 0; turn < 3; turn += 1) states.push(await nas.turns(1))
  assert.ok(states.includes('paused:io-error'), states.join(' '))
  // Five bad files for ever do not stop the rest for ever, not even one that takes longer than their errors.
  const bad = unreadableFiles(nas, ...five)
  nas.context.fault = async (call) => { if (call.target === nas.at('good.md') && call.op !== 'lstat') await sleep(50); return bad(call) }
  nas.write('good.md', '# good\n')
  await until(nas, async () => (await inAccount(account)).includes('good.md'), 'the good file arrives')
  assert.equal((await inAccount(account)).length, 13)
  nas.context.fault = null
  await world.run(nas.context, () => nas.current.syncOnce())
  await nas.turns(2)
  assert.equal((await inAccount(account)).length, 18)
  // One file, and then the marker or the listing fails as well.
  for (const [op, at] of [['readFile', path.join('.fanotes', '.folder-sync-marker.json')], ['readdir', 'notes']]) {
    nas.write('once.bin', `once ${op}`)
    let hit = false
    nas.context.fault = (call) => {
      if (!call.write && ['open', 'readFile'].includes(call.op) && call.target === nas.at('once.bin')) { hit = true; throw errorOf('EIO') }
      if (hit && call.op === op && call.target === path.join(nas.folder, at)) throw errorOf('EIO')
    }
    const { uploads } = nas.current.counters
    for (let turn = 0; turn < 5 && !hit; turn += 1) await nas.turns(1)
    assert.ok(hit)
    assert.equal(nas.state(), 'paused:io-error', op)
    assert.equal(nas.current.counters.uploads, uploads)
    nas.context.fault = null
    assert.equal(await nas.turns(2), 'ok')
  }
  assert.equal(nas.current.counters.deletes, 0)
})

await check('a note with input/output errors is not converted', async () => {
  await convertAccount(converted)
  const nas = await folderOf(converted, { importer: anyImporter() })
  const at = Date.now() - 60_000
  for (const name of ['sick.md', 'pale.md', 'well.md']) nas.write(name, `# ${name}\n`, at)
  // The second one fails only when the importer reads it, after the service has read it twice.
  const sick = unreadableFiles(nas, 'sick.md')
  const pale = unreadableFiles(nas, 'pale.md')
  nas.context.fault = (call) => { sick(call); if (!call.write) pale(call) }
  await until(nas, async () => nas.has('well.fanote'), 'the other one is converted')
  await nas.turns(5)
  assert.equal(nas.state(), 'ok')
  assert.ok(nas.has('sick.md') && nas.has('pale.md') && !nas.has('sick.fanote') && !nas.has('pale.fanote'))
  assert.ok(!(await inAccount(converted)).some((name) => /^(?:sick|pale)/u.test(name)))
  assert.ok(nas.statusFile().notSynced.unreadable >= 1)
  nas.context.fault = null
  await world.run(nas.context, () => nas.current.syncOnce())
  await until(nas, async () => nas.has('sick.fanote') && nas.has('pale.fanote'), 'and these later')
  // The archive cannot be written: the note stays, the rest syncs, and the importer is not started again at once.
  nas.write('stuck.md', '# stuck\n', at)
  let tries = 0
  nas.context.fault = ({ op, target, to, write }) => {
    if (op === 'open' && write && /\/\.fanotes-[^/]*\.tmp$/u.test(target) && path.dirname(target) === nas.folder) { tries += 1; throw errorOf('EIO') }
    if (to === nas.at('stuck.fanote')) { tries += 1; throw errorOf('EIO') }
  }
  nas.write('beside.bin', 'beside')
  await until(nas, async () => (await inAccount(converted)).includes('beside.bin'), 'the rest syncs')
  await nas.turns(20)
  assert.ok(nas.has('stuck.md') && !nas.has('stuck.fanote'))
  assert.ok(tries <= 12, `${tries} tries`)
})

await check('PDFs with more behind their end, and damaged ones', async () => {
  await convertAccount(converted)
  const account = await makeAccount()
  const nas = await folderOf(account, { pdfWaitMs: 2500 })
  const at = Date.now() - 60_000
  const body = `%PDF-1.4\n${'x'.repeat(3000)}\n`
  const long = `${body}%%EOF\n${'<!-- added by a server -->\n'.repeat(4000)}`
  nas.write('long tail.pdf', long, at)
  nas.write('damaged.pdf', body, at)
  nas.write('half update.pdf', `${body}%%EOF\n12 0 obj\n<< /Length 5000 >>\nstream\nabc`, at)
  const started = Date.now()
  await until(nas, async () => (await inAccount(account)).includes('long tail.pdf'), 'bytes behind the end mark do not matter')
  assert.equal(account.desktop.read('long tail.pdf'), long)
  if (Date.now() - started < 2000) assert.deepEqual(await inAccount(account), ['long tail.pdf'], 'the others wait')
  assert.equal(nas.statusFile().notSynced.incomplete, 2)
  await until(nas, async () => (await inAccount(account)).length === 3, 'after the long wait they go as they are')
  assert.ok(Date.now() - started >= 2400, 'not early')
  assert.equal(account.desktop.read('damaged.pdf'), body)
  assert.deepEqual(nas.statusFile().notSynced, {})

  // While its bytes still change, the wait starts over, even when size and times look frozen.
  nas.write('moving.pdf', body, at)
  freeze(nas, 'moving.pdf')
  for (const until = Date.now() + 4000; Date.now() < until;) { nas.write('moving.pdf', `%PDF-1.4\n${String(Date.now()).padStart(3000, 'y')}\n`, at); await nas.turns(1) }
  assert.ok(!(await inAccount(account)).includes('moving.pdf'))

  // A damaged one is not converted: it goes as it is.
  const other = await folderOf(converted, { importer: anyImporter(), pdfWaitMs: 1500 })
  other.write('sick.pdf', body, at)
  await until(other, async () => (await inAccount(converted)).includes('sick.pdf'), 'it arrives')
  await other.turns(5)
  assert.equal(other.read('sick.pdf'), body)
  assert.ok(!other.has('sick.fanote'))
})

await check('nothing is sent while the state cannot be recorded', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  fill(nas, 5)
  assert.equal(await nas.turns(), 'ok')
  const inner = path.join(nas.config.stateDir, 'sync')
  const { uploads } = nas.current.counters
  // Only the directory of the engine's state, not the one above it.
  fs.chmodSync(inner, 0o500)
  try {
    fill(nas, 60, 'new')
    assert.equal(await nas.turns(3), 'paused:state-not-writable')
    assert.equal(nas.current.counters.uploads, uploads)
    assert.equal((await inAccount(account)).length, 5)
  } finally { fs.chmodSync(inner, 0o700) }
  // No room, from one moment to the next.
  nas.context.fault = ({ op, target }) => { if (op === 'writeFile' && target.startsWith(`${inner}/`)) throw errorOf('ENOSPC') }
  assert.equal(await nas.turns(3), 'paused:state-full')
  assert.equal(nas.current.counters.uploads, uploads)
  nas.context.fault = null
  assert.equal(await nas.turns(3), 'ok')
  assert.equal((await inAccount(account)).length, 65)
})

await check('a full disk and a state directory that cannot be written have their own words', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  fill(nas, 5)
  assert.equal(await nas.turns(), 'ok')
  const { stateDir } = nas.config
  // Full while the state is written; then full for everything.
  nas.context.fault = ({ op, target }) => { if (op === 'writeFile' && target.startsWith(`${stateDir}/`)) throw errorOf('ENOSPC') }
  nas.write('one.md', '# one\n')
  assert.equal(await nas.turns(3), 'paused:state-full')
  assert.equal(nas.statusFile().reason, 'state-full')
  nas.context.fault = null
  assert.equal(await nas.turns(2), 'ok')
  assert.ok((await inAccount(account)).includes('one.md'))
  // Rights taken away.
  fs.chmodSync(path.join(stateDir, 'sync'), 0o500)
  fs.chmodSync(stateDir, 0o500)
  try {
    nas.write('two.md', '# two\n')
    assert.equal(await nas.turns(3), 'paused:state-not-writable')
    const { uploads } = nas.current.counters
    for (let index = 0; index < 4; index += 1) { nas.write(`more${index}.md`, '# more\n'); await nas.turns(1) }
    assert.equal(nas.current.counters.uploads, uploads, 'what cannot be recorded is not done')
    // The status file could not be written either: the command finds out by itself.
    const file = path.join(nas.root, 'config.json')
    fs.writeFileSync(file, JSON.stringify({ folder: nas.folder, stateDir }))
    const command = await buildCommand()
    const answer = await new Promise((resolve) => { execFile(process.execPath, [command, 'status', '--config', file], (_error, stdout, stderr) => resolve(stdout + stderr)) })
    assert.match(answer, /paused - the state directory cannot be read or written/u)
  } finally {
    fs.chmodSync(stateDir, 0o700)
    fs.chmodSync(path.join(stateDir, 'sync'), 0o700)
  }
  assert.equal(await nas.turns(3), 'ok')
  assert.equal((await inAccount(account)).length, 11)
  // The share itself is full.
  account.desktop.write('big.md', '# big\n')
  await account.desktop.sync()
  nas.context.fault = ({ op, target }) => { if (op === 'writeFile' && target.startsWith(`${nas.folder}/`)) throw errorOf('ENOSPC') }
  assert.equal(await nas.turns(3), 'paused:folder-full')
  nas.context.fault = null
  assert.equal(await nas.turns(2), 'ok')
  assert.equal(nas.read('big.md'), '# big\n')
})

// ── The hooks in the engine and the host ──────────────────────────────────────────────────────────────────────────

await check('the hooks are off in the apps', async () => {
  // Without `reviewMissing` a file that only vanished is put back, as ever; and no limit of names applies on Linux.
  const { desktop } = await makeAccount()
  desktop.write('a.md', '# a\n')
  desktop.write('A.md', '# other a\n')
  desktop.write('b:c.md', '# colon\n')
  await desktop.sync()
  desktop.remove('a.md')
  await desktop.sync()
  assert.equal(desktop.read('a.md'), '# a\n')
  const second = await makeDesktop('Second')
  await second.engine.login(desktop.engine.getState().account.username, PASSWORD)
  second.allow()
  await second.sync()
  assert.deepEqual(second.list(), ['A.md', 'a.md', 'b:c.md'])
  // The host's `beforeRename`: a refusal leaves the old file and no temporary one.
  const vault = path.join(scratch, 'hook', 'vault')
  fs.mkdirSync(vault, { recursive: true })
  let refuse = false
  const host = sync.createSyncHost({ vaultRoot: async () => vault, userDataDirectory: path.join(scratch, 'hook', 'data'), safeStorage: { isEncryptionAvailable: () => false }, beforeRename: async (root, relative) => {
    assert.deepEqual([root, relative], [vault, 'note.md'])
    if (refuse) throw new Error('not now')
  } })
  await host.write('note.md', Buffer.from('one'), 0)
  refuse = true
  await assert.rejects(host.write('note.md', Buffer.from('two'), 0), /not now/u)
  assert.deepEqual(fs.readdirSync(vault), ['note.md'])
  assert.equal(fs.readFileSync(path.join(vault, 'note.md'), 'utf8'), 'one')
})

// ── The command, as it is installed ───────────────────────────────────────────────────────────────────────────────

await check('the installed command, from setup to logout', async () => {
  const { username, desktop } = await makeAccount()
  const command = await buildCommand()
  assert.deepEqual(fs.readdirSync(path.dirname(command)).sort(), ['README.md', 'config.example.json', 'fanotes-folder-sync.mjs', 'fanotes-folder-sync.service'])
  const root = path.join(scratch, 'installed')
  const folder = path.join(placeFor('installed'), 'notes')
  fs.mkdirSync(root, { recursive: true })
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(root, 'config.json')
  sync.checkConfig(JSON.parse(fs.readFileSync(path.join(path.dirname(command), 'config.example.json'), 'utf8')))
  fs.writeFileSync(file, JSON.stringify({ folder, stateDir: path.join(root, 'state'), server: ORIGIN, mount: { required: false }, pollSeconds: 1, settleSeconds: onShare ? 6 : 1, remoteSeconds: 1, maxDeletes: 1 }))
  const env = { PATH: process.env.PATH, FANOTES_PASSWORD: 'never read' }
  /** Runs the command; `answers` are typed on a real terminal, each after its question was shown. */
  const call = (args, answers = null) => new Promise((resolve) => {
    const words = [process.execPath, command, ...args, '--config', file]
    const child = answers
      ? spawn('script', ['-qec', words.map((word) => `'${word}'`).join(' '), '/dev/null'], { env: { ...env, TERM: 'dumb', SHELL: '/bin/sh' } })
      : spawn(words[0], words.slice(1), { env })
    let text = ''
    const left = [...(answers ?? [])]
    const onText = (chunk) => {
      text += chunk
      if (left.length && text.includes(left[0][0])) child.stdin.write(`${left.shift()[1]}\r`)
    }
    child.stdout.on('data', onText)
    child.stderr.on('data', onText)
    child.on('close', (code) => resolve({ code, text }))
  })
  const expect = async (args, code, pattern, answers) => {
    const result = await call(args, answers)
    assert.equal(result.code, code, `${args[0]}: ${result.text}`)
    assert.match(result.text, pattern)
    return result.text
  }
  await expect(['run'], 2, /Run the "setup" command first/u)
  await expect(['setup'], 0, /set up/u)
  await expect(['login'], 2, /only works in a terminal/u)
  const refused = await expect(['login', 'secret-argument'], 2, /as an argument/u)
  assert.ok(!refused.includes('secret-argument'))
  const wrong = await expect(['login'], 2, /name or the password is wrong/u, [['e-mail: ', username], ['shown): ', 'falsches passwort 123']])
  assert.ok(!wrong.includes('falsches'))
  const said = await expect(['login'], 0, /Signed in/u, [['e-mail: ', username], ['shown): ', PASSWORD]])
  assert.ok(said.includes(username) && !said.includes(PASSWORD), 'the password is not shown')
  // Nothing in the state directory is open to others, and the password is nowhere.
  const walk = (directory) => fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? [path.join(directory, entry.name), ...walk(path.join(directory, entry.name))] : [path.join(directory, entry.name)]))
  for (const target of walk(path.join(root, 'state'))) {
    const info = fs.statSync(target)
    assert.equal(info.mode & 0o777, info.isDirectory() ? 0o700 : 0o600, target)
    if (info.isFile()) assert.ok(!fs.readFileSync(target, 'latin1').includes(PASSWORD))
  }
  const service = spawn(process.execPath, [command, 'run', '--config', file], { env })
  let log = ''
  service.stdout.on('data', (chunk) => { log += chunk })
  service.stderr.on('data', (chunk) => { log += chunk })
  const ended = new Promise((resolve) => { service.on('close', resolve) })
  const until = async (test, what) => { for (let wait = 0; wait < (onShare ? 900 : 200); wait += 1) { if (await test()) return; await sleep(100) } assert.fail(`${what}\n${log}`) }
  for (const name of ['one', 'two', 'three', 'four']) fs.writeFileSync(path.join(folder, `${name}.md`), `# ${name}\n`)
  await until(async () => (await desktop.sync(), desktop.list().length === 4), 'the notes arrive')
  await expect(['run'], 2, /Another folder sync is running/u)
  await expect(['login'], 2, /running and signed in/u, [])
  await expect(['sync-now'], 0, /^ok; 4 files/u)
  const shown = await expect(['status'], 0, /State: +ok/u)
  assert.ok(!/one|two|three|four/u.test(shown.replace(/^.*:/gmu, '')))
  assert.equal(JSON.parse((await call(['status', '--json'])).text).syncedFiles, 4)
  for (const name of ['one', 'two', 'three']) fs.rmSync(path.join(folder, `${name}.md`))
  await until(async () => (await call(['status', '--json'])).text.includes('deletions-need-confirmation'), 'the deletes are held')
  await expect(['confirm-deletions'], 2, /only works in a terminal/u)
  await expect(['confirm-deletions'], 1, /Nothing was changed/u, [['Type yes: ', 'no']])
  assert.equal((await desktop.sync(), desktop.list().length), 4)
  await until(async () => /Confirmed for 3 files/u.test((await call(['confirm-deletions'], [['Type yes: ', 'yes']])).text), 'confirmed')
  await until(async () => (await desktop.sync(), desktop.list().length === 1), 'the deletes arrive')
  service.kill('SIGTERM')
  const at = Date.now()
  assert.equal(await ended, 0)
  assert.ok(Date.now() - at < 5000)
  for (const line of log.trim().split('\n')) assert.ok(JSON.parse(line).event, line)
  assert.ok(!/one\.md|two|three|four/u.test(log))
  await expect(['status'], 3, /not running/u)
  fs.chmodSync(path.join(root, 'state'), 0o750)
  await expect(['run'], 2, /open to other users/u)
  fs.chmodSync(path.join(root, 'state'), 0o700)
  await expect(['logout'], 0, /All files stay/u)
  await expect(['sync-now'], 1, /signed-out/u)
  assert.deepEqual(fs.readdirSync(folder).sort(), ['.fanotes', 'four.md'])
})

if (large) {
  await check('20000 files in the installed command', async () => {
    const { username } = await makeAccount()
    const command = await buildCommand()
    const start = async (name, fill) => {
      const root = path.join(scratch, name)
      const folder = path.join(placeFor(name), 'notes')
      fs.mkdirSync(root, { recursive: true })
      fs.mkdirSync(folder, { recursive: true })
      fill(folder)
      const stateDir = path.join(root, 'state')
      const file = path.join(root, 'config.json')
      const settings = { folder, stateDir, server: ORIGIN, mount: { required: false }, pollSeconds: 2, settleSeconds: onShare ? 6 : 1, remoteSeconds: 10 }
      fs.writeFileSync(file, JSON.stringify(settings))
      const config = sync.checkConfig(settings)
      sync.makeStateDir(stateDir)
      await sync.setUpFolder({ config, writeState: (key, value) => sync.writeJson(stateDir, key, value) })
      await signIn(folder, stateDir, username)
      // On SIGUSR2 the process collects its garbage and writes down what is left: only that shows a leak.
      const heapFile = path.join(root, 'heap')
      const probe = `import fs from 'node:fs'; process.on('SIGUSR2', () => { gc(); gc(); fs.writeFileSync(${JSON.stringify(heapFile)}, String(process.memoryUsage().heapUsed)) })`
      const child = spawn(process.execPath, ['--expose-gc', '--import', `data:text/javascript,${encodeURIComponent(probe)}`, command, 'run', '--config', file], { stdio: 'ignore' })
      const heap = async () => {
        fs.rmSync(heapFile, { force: true })
        child.kill('SIGUSR2')
        while (!fs.existsSync(heapFile) || !fs.statSync(heapFile).size) await sleep(50)
        return Number(fs.readFileSync(heapFile, 'utf8')) / 1024 / 1024
      }
      const proc = (what) => fs.readFileSync(`/proc/${child.pid}/${what}`, 'utf8')
      const rss = () => Math.round(Number(/VmRSS:\s+(\d+)/u.exec(proc('status'))[1]) / 1024)
      const status = () => { try { return JSON.parse(fs.readFileSync(path.join(stateDir, 'status.json'), 'utf8')) } catch { return {} } }
      const begun = Date.now()
      for (let wait = 0; !(status().state === 'ok' && status().syncedFiles >= 20_100); wait += 1) {
        assert.equal(child.exitCode, null)
        if (wait % 30 === 29) console.log(`       ${name}: ${status().state}, ${status().syncedFiles} files, ${rss()} MB`)
        await sleep(1000)
      }
      const peak = () => Math.round(Number(/VmHWM:\s+(\d+)/u.exec(proc('status'))[1]) / 1024)
      console.log(`       ${name}: first sync ${Math.round((Date.now() - begun) / 1000)} s, peak ${peak()} MB`)
      await sleep(5000)
      const ticks = () => { const fields = proc('stat').split(') ')[1].split(' '); return Number(fields[11]) + Number(fields[12]) }
      const read = () => Number(/rchar: (\d+)/u.exec(proc('io'))[1])
      const heapBefore = await heap()
      const from = { ticks: ticks(), read: read(), rss: rss() }
      const samples = []
      for (let sample = 0; sample < 6; sample += 1) { await sleep(10_000); samples.push(rss()) }
      console.log(`       ${name}: 60 s at rest, a look every 2 s: ${((ticks() - from.ticks) / 60).toFixed(1)} % of a core, ${Math.round((read() - from.read) / 1024)} KB read, a look takes ${status().sinceStart.lookMs} ms, ${from.rss} MB then ${samples.join(', ')} MB`)
      const heapAfter = await heap()
      console.log(`       ${name}: heap in use ${heapBefore.toFixed(1)} MB, after the 60 s ${heapAfter.toFixed(1)} MB`)
      assert.ok(heapAfter - heapBefore < 5, 'no growth at rest')
      assert.ok(read() - from.read < 100 * 1024 * 1024, 'contents are not read again')
      const at = Date.now()
      const closed = new Promise((resolve) => { child.on('close', resolve) })
      child.kill('SIGTERM')
      assert.equal(await closed, 0)
      assert.ok(Date.now() - at < 5000)
      return folder
    }
    const first = await start('upload', (folder) => {
      for (let index = 0; index < 20_000; index += 1) {
        if (index < 200) fs.mkdirSync(path.join(folder, `d${index}`))
        fs.writeFileSync(path.join(folder, `d${index % 200}`, `f${index}.bin`), `file ${index} `.repeat(200))
      }
      for (let index = 0; index < 100; index += 1) fs.writeFileSync(path.join(folder, `d${index}`, 'big.bin'), Buffer.alloc(10 * 1024 * 1024, `big ${index} `))
    })
    const second = await start('download', () => undefined)
    for (const name of ['d7/f7.bin', 'd199/f19999.bin', 'd42/big.bin']) assert.ok(fs.readFileSync(path.join(first, name)).equals(fs.readFileSync(path.join(second, name))), name)
  })
}

await check('the round log for an audit holds counts and fixed words, never a name', async () => {
  const account = await makeAccount()
  const nas = await folderOf(account)
  nas.write('Geheimfach/Zeugnis Muster.md', '# vertraulich\n')
  await nas.turns(4)
  nas.unplug()
  await nas.turns(2)
  nas.plug()
  await nas.turns(3)
  nas.current.stop && await nas.current.stop()
  const file = path.join(nas.config.stateDir, 'rounds.jsonl')
  const text = fs.readFileSync(file, 'utf8')
  assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  assert.ok(!/Geheimfach|Zeugnis|Muster|vertraulich/u.test(text))
  const lines = text.trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(lines.some((line) => line.k === 'round' && line.uploads >= 1 && line.ok === true), text)
  assert.ok(lines.some((line) => line.k === 'state' && line.state === 'paused'), text)
  // And the audit command of the server reads it.
  const audit = await import('../../fanotes-site/scripts/site-audit.mjs')
  const answer = await audit.callTool(audit.createContext({ options: { root: nas.root, stateDir: nas.config.stateDir }, env: {} }), 'folder_sync', {})
  assert.equal(answer.ok, true, JSON.stringify(answer))
  assert.ok(answer.data.totals.uploads >= 1 && answer.data.status.syncedFiles >= 1, JSON.stringify(answer.data))
  assert.ok(!/Geheimfach|Zeugnis|Muster/u.test(JSON.stringify(answer)))
})

console.log(`folder sync${unprotected ? ` WITHOUT ${unprotected}` : ''}: ${results.passed} passed, ${results.failed.length} failed (${Math.round((Date.now() - started) / 1000)} s)`)
process.exit(results.failed.length ? 1 : 0)
