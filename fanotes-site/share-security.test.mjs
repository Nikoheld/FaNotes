// Link shares: owner keys (shares without one, stored before keys or made by older apps), client-chosen ids and
// keys, the tombstone of an ended share, notes leaving an editable share, removing editors, join and poll limits,
// and the size bound of POST /edit. Temp directories and synthetic shares only.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'

// These tests check the strict owner-key mode (the server default is the transition mode for older apps).
process.env.FANOTES_SHARE_KEYLESS_WRITES = '0'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-security-'))
const shareDir = join(scratch, 'shares')
mkdirSync(shareDir, { recursive: true })
process.env.FANOTES_SHARE_DIR = shareDir
process.env.FANOTES_PROFILE_DIR = join(scratch, 'profiles')
process.env.FANOTES_SHARE_LIVE_WAIT_MS = '4000'
process.env.FANOTES_MIN_FREE_BYTES = '0'
process.env.FANOTES_SHARE_FILES_BYTES = String(100 * 1024)

const { handleShareRequest, releaseShareLive } = await import('./share-api.mjs')

let server
let origin = ''
before(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (!(await handleShareRequest(request, response, url))) { response.writeHead(404); response.end() }
  })
  server.keepAliveTimeout = 1
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  releaseShareLive()
  server.closeAllConnections?.()
  await new Promise((resolve) => server.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

let addressCounter = 1
/** Each test talks from its own address, so the per-address limits of one test do not reach the next. */
const nextAddress = () => `198.51.100.${addressCounter++}`
let address = nextAddress()

const api = async (method, path, body, headers = {}) => {
  const response = await fetch(`${origin}/api/v1/share/${path}`, {
    method,
    headers: { Accept: 'application/json', 'X-Real-IP': address, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let parsed = null
  try { parsed = text ? JSON.parse(text) : null } catch { parsed = text }
  return { status: response.status, body: parsed }
}
const newId = () => randomBytes(16).toString('hex')
const newKey = () => randomBytes(32).toString('base64url')
const owner = (key) => ({ 'X-FaNotes-Share-Owner': key })
const payload = (id, notes = [{ path: 'a.md', title: 'A', content: 'Hallo\n' }], mode = 'live') => ({
  schemaVersion: 1, id, mode, kind: notes.length > 1 ? 'folder' : 'note', rootPath: notes.length > 1 ? '' : notes[0].path, title: 'Titel', notes, updatedAt: new Date().toISOString(),
})
/** A record as the server stored it before owner keys (no ownerHash), like the production shares made by Android. */
const writeOwnerless = (id, extra = {}) => writeFileSync(join(shareDir, `${id}.json`), JSON.stringify({ ...payload(id), stopped: false, ...extra }))
const stored = (id) => JSON.parse(readFileSync(join(shareDir, `${id}.json`), 'utf8'))

test('a share stored without an owner key: readable, not writable by link holders, adopted by the first owner key', async () => {
  address = nextAddress()
  const id = newId()
  writeOwnerless(id)
  assert.equal((await api('GET', id)).status, 200, 'still readable')
  const hijack = payload(id, [{ path: 'a.md', title: 'HIJACK', content: 'phishing' }])
  assert.equal((await api('PUT', id, hijack)).status, 403, 'a rewrite without a key')
  assert.equal((await api('DELETE', id)).status, 403, 'an end without a key')
  assert.equal((await api('GET', id)).body.notes[0].content, 'Hallo\n')
  // The owner's updated app sends its key: the share is adopted, and from then on only that key changes it.
  const key = newKey()
  assert.equal((await api('PUT', id, payload(id, [{ path: 'a.md', title: 'A', content: 'Neu\n' }]), owner(key))).status, 200)
  assert.equal(typeof stored(id).ownerHash, 'string')
  assert.equal((await api('PUT', id, hijack, owner(newKey()))).status, 403, 'another key after the adoption')
  assert.equal((await api('PUT', id, hijack)).status, 403)
  assert.equal((await api('GET', id)).body.notes[0].content, 'Neu\n')
  assert.equal((await api('DELETE', id, undefined, owner(key))).status, 200)
})

test('a share made without a key gets one from the server; the transition switch keeps the old behaviour', async () => {
  address = nextAddress()
  const id = newId()
  const made = await api('PUT', id, payload(id))
  assert.equal(made.status, 200)
  assert.match(made.body.ownerKey, /^[A-Za-z0-9_-]{43}$/u)
  assert.equal((await api('PUT', id, payload(id))).status, 403)
  assert.equal((await api('PUT', id, payload(id), owner(made.body.ownerKey))).status, 200)
  assert.equal((await api('PUT', id, payload(id), owner(newKey()))).status, 403)

  process.env.FANOTES_SHARE_KEYLESS_WRITES = '1'
  try {
    const legacy = newId()
    const old = await api('PUT', legacy, payload(legacy))
    assert.equal(old.status, 200)
    assert.equal(old.body.ownerKey, undefined)
    assert.equal((await api('PUT', legacy, payload(legacy))).status, 200)
    assert.equal((await api('DELETE', legacy)).status, 200)
  } finally {
    process.env.FANOTES_SHARE_KEYLESS_WRITES = '0'
  }
})

test('guessable share ids and owner keys are refused', async () => {
  address = nextAddress()
  const simple = `${'0'.repeat(31)}1`
  assert.equal((await api('PUT', simple, payload(simple), owner(newKey()))).status, 400)
  assert.equal(existsSync(join(shareDir, `${simple}.json`)), false)
  const id = newId()
  assert.equal((await api('PUT', id, payload(id), owner('a'.repeat(32)))).status, 400)
  const legacy = newId()
  writeOwnerless(legacy)
  assert.equal((await api('PUT', legacy, payload(legacy), owner('ab'.repeat(20)))).status, 400, 'nor can a weak key adopt a share')
})

test('ending a share keeps only a tombstone', async () => {
  address = nextAddress()
  const id = newId()
  const key = newKey()
  assert.equal((await api('PUT', id, { ...payload(id), title: 'Private title', rootPath: 'secret/dir/path' }, owner(key))).status, 200)
  assert.equal((await api('DELETE', id, undefined, owner(key))).status, 200)
  assert.deepEqual(Object.keys(stored(id)).sort(), ['id', 'schemaVersion', 'stopped', 'stoppedAt'])
  assert.equal((await api('GET', id)).status, 410)
  assert.equal((await api('PUT', id, payload(id), owner(key))).status, 410, 'an ended link is not made again')
  assert.equal((await api('DELETE', id)).status, 200, 'ending it again needs no key')
})

test('the owner removes a note from an editable share: it is no longer public', async () => {
  address = nextAddress()
  const id = newId()
  const key = newKey()
  const notes = [{ path: 'a.md', title: 'A', content: 'eins\n' }, { path: 'b.md', title: 'B', content: 'geheim\n' }]
  assert.equal((await api('PUT', id, payload(id, notes, 'edit'), owner(key))).status, 200)
  const first = await api('GET', id)
  assert.deepEqual(first.body.notes.map((note) => note.path), ['a.md', 'b.md'])
  // A live editor opens the note that is about to go.
  const joined = await api('POST', `${id}/join`, { name: 'Lea', token: true })
  assert.equal((await api('GET', `${id}/live/state?c=b.md&since=0`)).status, 200)
  assert.equal(joined.status, 200)
  assert.equal((await api('PUT', id, payload(id, notes.slice(0, 1), 'edit'), owner(key))).status, 200)
  const after = await api('GET', id)
  assert.deepEqual(after.body.notes.map((note) => note.path), ['a.md'])
  assert.ok(after.body.revision > first.body.revision, 'open editors see a new revision')
  const live = existsSync(join(shareDir, `${id}.live.json`)) ? JSON.parse(readFileSync(join(shareDir, `${id}.live.json`), 'utf8')) : { notes: {} }
  assert.equal('b.md' in live.notes, false, 'the live state of the removed note is gone')
  assert.equal((await api('GET', `${id}/live/state?c=b.md&since=0`)).status, 404)
  // A request without the owner key still cannot change the note list.
  assert.equal((await api('PUT', id, payload(id, notes, 'edit'))).status, 403)
})

test('the owner removes an editor; joins of new names from one address are limited', async () => {
  address = nextAddress()
  const id = newId()
  const key = newKey()
  assert.equal((await api('PUT', id, payload(id, undefined, 'edit'), owner(key))).status, 200)
  for (const name of ['Lea', 'Bot 1']) assert.equal((await api('POST', `${id}/join`, { name, token: true })).status, 200)
  assert.equal((await api('POST', `${id}/editors`, { remove: 'Bot 1' })).status, 403, 'only the owner')
  assert.equal((await api('POST', `${id}/editors`, { remove: 'Bot 1' }, owner(newKey()))).status, 403)
  const removed = await api('POST', `${id}/editors`, { remove: 'Bot 1' }, owner(key))
  assert.equal(removed.status, 200)
  assert.deepEqual(removed.body.editors.map((person) => person.name), ['Lea'])
  assert.deepEqual((await api('GET', id)).body.editors.map((person) => person.name), ['Lea'])
  const statuses = []
  for (let index = 0; index < 14; index += 1) statuses.push((await api('POST', `${id}/join`, { name: `Bot ${index + 10}`, token: true })).status)
  assert.ok(statuses.includes(429), 'a script cannot fill the editor list from one address')
  assert.ok(statuses.filter((status) => status === 200).length <= 11)
})

test('POST /edit with more strokes than a note can hold is refused before it is merged', async () => {
  address = nextAddress()
  const id = newId()
  const key = newKey()
  assert.equal((await api('PUT', id, payload(id, undefined, 'edit'), owner(key))).status, 200)
  const joined = await api('POST', `${id}/join`, { name: 'Lea', token: true })
  const strokes = Array.from({ length: 5001 }, (_, index) => ({ color: '#20222b', width: 3, opacity: 1, points: [{ x: index / 6000, y: 0.5 }] }))
  const answer = await api('POST', `${id}/edit`, {
    name: 'Lea', clientId: 'c1', baseRevision: 1,
    notes: [{ path: 'a.md', title: 'A', content: 'Hallo\n', ink: { width: 900, height: 1273, strokes } }],
  }, { 'X-FaNotes-Share-Token': joined.body.token })
  assert.equal(answer.status, 413)
  const fine = await api('POST', `${id}/edit`, {
    name: 'Lea', clientId: 'c1', baseRevision: 1,
    notes: [{ path: 'a.md', title: 'A', content: 'Hallo\n', ink: { width: 900, height: 1273, strokes: strokes.slice(0, 100) } }],
  }, { 'X-FaNotes-Share-Token': joined.body.token })
  assert.equal(fine.status, 200)
})

test('one address cannot hold an unbounded number of long polls', async () => {
  address = nextAddress()
  const id = newId()
  const key = newKey()
  assert.equal((await api('PUT', id, payload(id, undefined, 'edit'), owner(key))).status, 200)
  const state = await api('GET', `${id}/live/state?c=a.md&since=0`)
  const controller = new AbortController()
  const open = Array.from({ length: 128 }, (_, index) => fetch(`${origin}/api/v1/share/${id}/live/poll?since=${state.body.seq}&p=0&f=p${index}`, {
    headers: { 'X-Real-IP': address }, signal: controller.signal,
  }).then((response) => response.status, () => 'aborted'))
  await new Promise((resolve) => setTimeout(resolve, 300))
  const extra = await api('GET', `${id}/live/poll?since=${state.body.seq}&p=0&f=extra`)
  assert.equal(extra.status, 429)
  address = nextAddress()
  const other = fetch(`${origin}/api/v1/share/${id}/live/poll?since=${state.body.seq}&p=0&f=other`, { headers: { 'X-Real-IP': address }, signal: controller.signal }).then((response) => response.status, () => 'aborted')
  await new Promise((resolve) => setTimeout(resolve, 100))
  controller.abort()
  await Promise.all([...open, other])
  assert.notEqual(await other, 429, 'another address is not affected')
})

test('files uploaded side by side cannot together pass the share\'s byte cap', async () => {
  address = nextAddress()
  const id = newId()
  const key = newKey()
  const pdf = (tag) => Buffer.concat([Buffer.from(`%PDF-1.7\n%${tag}\n`), randomBytes(60 * 1024)])
  const files = [pdf('a'), pdf('b')]
  const hash = (bytes) => createHash('sha256').update(bytes).digest('hex')
  const notes = files.map((bytes, index) => ({ path: `p${index}.pdf`, title: `P${index}`, content: '', type: 'pdf', file: { hash: hash(bytes), mime: 'application/pdf', size: bytes.length } }))
  assert.equal((await api('PUT', id, payload(id, notes, 'copy'), owner(key))).status, 200)
  const slow = (bytes) => new ReadableStream({
    async start(controller) {
      controller.enqueue(bytes.subarray(0, 1024))
      await new Promise((resolve) => setTimeout(resolve, 300))
      controller.enqueue(bytes.subarray(1024))
      controller.close()
    },
  })
  const statuses = await Promise.all(files.map((bytes) => fetch(`${origin}/api/v1/share/${id}/files/${hash(bytes)}`, {
    method: 'PUT', duplex: 'half', body: slow(bytes), headers: { 'Content-Type': 'application/pdf', 'X-Real-IP': address, ...owner(key) },
  }).then((response) => response.status)))
  assert.deepEqual(statuses.sort(), [201, 413])
})
