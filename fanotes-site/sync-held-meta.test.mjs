// A body that reached the live slot without its log line (a crash or a failed log write between placeDurable and
// appendChange) is recorded with copied, hidden metadata. These checks prove that no device waits on such a row for
// good, also for rows an older server wrote, and that the body is never dropped. Fixtures are anonymous random bytes.
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-sync-held-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
process.env.FANOTES_SYNC_LOG = 'off'
const { handleSyncRequest } = await import('./sync-api.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${server.address().port}`
test.after(() => new Promise((resolve) => server.close(() => { rmSync(dataDirectory, { recursive: true, force: true }); resolve() })))

const b64 = (size) => randomBytes(size).toString('base64')
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
const call = (method, path, { account, headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const url = new URL(path, origin)
  const req = httpRequest({
    hostname: url.hostname,
    port: url.port,
    path: `${url.pathname}${url.search}`,
    method,
    headers: { ...(account ? { Authorization: `Bearer ${account.token}`, 'X-FaNotes-Account': account.id } : {}), ...headers },
  }, (response) => {
    const chunks = []
    response.on('data', (chunk) => chunks.push(chunk))
    response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks) }))
  })
  req.on('error', reject)
  if (body) req.end(body)
  else req.end()
})
const json = (response) => JSON.parse(response.body.toString('utf8'))
let registered = 0
const register = async () => {
  registered += 1
  const body = Buffer.from(JSON.stringify({
    email: `held${registered}@example.com`,
    authKey: b64(32),
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 300000, salt: b64(16) },
    vaultKeyWrap: { iv: b64(12), data: b64(32) },
    device: { name: 'Check', platform: 'linux' },
  }))
  const response = await call('POST', '/api/v1/sync/register', { body, headers: { 'Content-Type': 'application/json', 'Content-Length': body.length } })
  assert.equal(response.status, 201, response.body.toString('utf8'))
  const { token, accountId } = json(response)
  return { token, id: accountId, directory: join(dataDirectory, 'accounts', accountId) }
}
const put = (account, id, bytes, base, meta) => call('PUT', `/api/v1/sync/files/${id}`, {
  account,
  body: bytes,
  headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'If-Match': String(base), 'X-FaNotes-Meta': meta, 'X-FaNotes-Sha256': sha256(bytes), 'X-FaNotes-Blank': '0' },
})
const listed = async (account, id) => json(await call('GET', '/api/v1/sync/changes?since=0', { account })).entries.find((entry) => entry.id === id)
const archived = (account, id) => {
  const directory = join(account.directory, 'revisions', id)
  return readdirSync(directory).filter((name) => /^(?:c-)?\d+$/u.test(name)).map((name) => readFileSync(join(directory, name)))
}
const holds = (list, bytes) => list.some((item) => item.equals(bytes))
// Kept for good: the revision archive drops old versions, held/ does not.
const keptForGood = (account, id) => {
  const directory = join(account.directory, 'held', id)
  return readdirSync(directory).map((name) => readFileSync(join(directory, name)))
}

// The live slot gets the new body, the log line fails: the state a crash between placeDurable and appendChange leaves.
const crashedWrite = async (account, id, bytes, base, meta) => {
  process.env.FANOTES_SYNC_APPEND_FAIL = '1'
  try {
    const failed = await put(account, id, bytes, base, meta)
    assert.equal(failed.status, 500)
  } finally {
    delete process.env.FANOTES_SYNC_APPEND_FAIL
  }
  assert.ok(readFileSync(join(account.directory, 'blobs', id)).equals(bytes), 'the crashed write left its body in the live slot')
}

test('a write from the revision every device has replaces a body nobody can name; that body stays archived', async () => {
  const account = await register()
  const id = randomBytes(32).toString('hex')
  const original = randomBytes(300)
  const originalMeta = b64(40)
  const created = await put(account, id, original, 0, originalMeta)
  assert.equal(created.status, 200, created.body.toString('utf8'))
  const revision = json(created).revision
  const orphan = randomBytes(320)
  const orphanMeta = b64(40)
  await crashedWrite(account, id, orphan, revision, orphanMeta)
  // Another device edits the note it has (revision `revision`). Before: a 409 naming a revision without metadata,
  // which every device then waited on for good.
  const edited = randomBytes(340)
  const editedMeta = b64(44)
  const other = await put(account, id, edited, revision, editedMeta)
  assert.equal(other.status, 200, other.body.toString('utf8'))
  const entry = await listed(account, id)
  assert.equal(entry.meta, editedMeta)
  assert.equal(entry.sha256, sha256(edited))
  assert.deepEqual((await call('GET', `/api/v1/sync/files/${id}`, { account })).body, edited)
  const archive = archived(account, id)
  assert.ok(holds(archive, orphan), 'the body nobody could name is in the archive')
  assert.ok(holds(keptForGood(account, id), orphan), 'and kept for good')
  assert.ok(holds(archive, original), 'the previous note is in the archive')
  // The crashed writer comes back with its body: a normal stale 409 with an entry it can apply (and merge).
  const retried = await put(account, id, orphan, revision, orphanMeta)
  assert.equal(retried.status, 409, retried.body.toString('utf8'))
  assert.equal(json(retried).reason, 'stale')
  assert.equal(json(retried).entry.meta, editedMeta)
  assert.equal(json(retried).entry.metaHeld, undefined)
})

test('the shrink guard judges such a write against the note its writer had, not the held body', async () => {
  const account = await register()
  const id = randomBytes(32).toString('hex')
  const original = randomBytes(300)
  const created = await put(account, id, original, 0, b64(40))
  const revision = json(created).revision
  // A much larger crashed body: an ordinary edit of the 300-byte note looks like a collapse next to it.
  const orphan = randomBytes(6000)
  await crashedWrite(account, id, orphan, revision, b64(40))
  const edited = randomBytes(320)
  const other = await put(account, id, edited, revision, b64(40))
  assert.equal(other.status, 200, other.body.toString('utf8'))
  assert.ok(holds(keptForGood(account, id), orphan))
  // A real collapse of the note the writer had is still refused, and nothing is replaced.
  const second = randomBytes(32).toString('hex')
  const large = randomBytes(6000)
  const made = await put(account, second, large, 0, b64(40))
  const base = json(made).revision
  await crashedWrite(account, second, randomBytes(6100), base, b64(40))
  const tiny = await put(account, second, randomBytes(200), base, b64(40))
  assert.equal(tiny.status, 409, tiny.body.toString('utf8'))
  assert.equal(json(tiny).reason, 'guard')
})

test('the crashed writer still names its own body with its retry', async () => {
  const account = await register()
  const id = randomBytes(32).toString('hex')
  const original = randomBytes(300)
  const created = await put(account, id, original, 0, b64(40))
  const revision = json(created).revision
  const orphan = randomBytes(320)
  const orphanMeta = b64(40)
  await crashedWrite(account, id, orphan, revision, orphanMeta)
  // A download records the body (held) before the writer is back.
  const read = await call('GET', `/api/v1/sync/files/${id}`, { account })
  assert.equal(read.status, 200)
  assert.equal((await listed(account, id)).meta, null)
  const retried = await put(account, id, orphan, revision, orphanMeta)
  assert.equal(retried.status, 200, retried.body.toString('utf8'))
  const entry = await listed(account, id)
  assert.equal(entry.meta, orphanMeta)
  assert.equal(entry.sha256, sha256(orphan))
})

test('a held body nobody claims gives way to the previous note after the grace period; the body stays archived', async () => {
  const account = await register()
  const id = randomBytes(32).toString('hex')
  const original = randomBytes(300)
  const originalMeta = b64(40)
  const created = await put(account, id, original, 0, originalMeta)
  const revision = json(created).revision
  const orphan = randomBytes(5200)
  await crashedWrite(account, id, orphan, revision, b64(40))
  const read = await call('GET', `/api/v1/sync/files/${id}`, { account })
  assert.equal(read.status, 200)
  const heldRevision = Number(read.headers['x-fanotes-revision'])
  const held = await listed(account, id)
  assert.equal(held.meta, null)
  assert.equal(held.revision, heldRevision)
  // Inside the grace period nothing changes.
  assert.equal((await listed(account, id)).revision, heldRevision)
  process.env.FANOTES_SYNC_HELD_GRACE_MS = '0'
  try {
    const released = await listed(account, id)
    assert.ok(released.revision > heldRevision, 'a new revision every device can apply')
    assert.equal(released.meta, originalMeta)
    assert.equal(released.sha256, sha256(original))
    assert.equal(released.size, original.length)
    const live = await call('GET', `/api/v1/sync/files/${id}`, { account })
    assert.deepEqual(live.body, original)
    assert.equal(live.headers['x-fanotes-meta'], originalMeta)
    assert.ok(holds(archived(account, id), orphan), 'the held body is in the archive')
    assert.ok(holds(keptForGood(account, id), orphan), 'and kept for good')
    // Idempotent: the next read changes nothing.
    assert.equal((await listed(account, id)).revision, released.revision)
    // The writer applies that revision (its own base content) and uploads its body on top.
    const again = await put(account, id, orphan, released.revision, b64(40))
    assert.equal(again.status, 200, again.body.toString('utf8'))
  } finally {
    delete process.env.FANOTES_SYNC_HELD_GRACE_MS
  }
})

// Rows an older server wrote have no record of the note they displaced, and the log may be compacted.
const craftAccount = async ({ live, archive, heldRevision, heldBody, meta }) => {
  const account = await register()
  const id = randomBytes(32).toString('hex')
  mkdirSync(join(account.directory, 'blobs'), { recursive: true })
  mkdirSync(join(account.directory, 'revisions', id), { recursive: true })
  writeFileSync(join(account.directory, 'blobs', id), live)
  for (const [name, bytes] of Object.entries(archive)) writeFileSync(join(account.directory, 'revisions', id, name), bytes)
  const row = { id, revision: heldRevision, deleted: false, size: heldBody.length, sha256: sha256(heldBody), meta, updatedAt: '2026-01-01T00:00:00.000Z', deviceId: null, metaHeld: true }
  writeFileSync(join(account.directory, 'index.json'), JSON.stringify({ revision: heldRevision, entries: { [id]: row } }))
  return { account, id }
}

test('a held row an older server wrote is released too (no record, compacted log)', async () => {
  const original = randomBytes(400)
  const orphan = randomBytes(420)
  const meta = b64(40)
  const { account, id } = await craftAccount({ live: orphan, archive: { 5: original }, heldRevision: 6, heldBody: orphan, meta })
  const released = await listed(account, id)
  assert.ok(released.revision > 6)
  assert.equal(released.meta, meta)
  assert.equal(released.sha256, sha256(original))
  assert.deepEqual((await call('GET', `/api/v1/sync/files/${id}`, { account })).body, original)
  assert.ok(holds(archived(account, id), orphan))
  assert.ok(holds(keptForGood(account, id), orphan))
  // A device of an older build that holds revision 5 and edited the note uploads it on top of the new revision.
  const stale = await put(account, id, randomBytes(450), 5, b64(40))
  assert.equal(stale.status, 409)
  assert.equal(json(stale).entry.meta, meta)
})

test('a release that stopped after the previous note was put back is finished, not undone', async () => {
  const original = randomBytes(400)
  const orphan = randomBytes(420)
  const meta = b64(40)
  // The held body is archived under its revision and the live slot already holds the previous note again.
  const { account, id } = await craftAccount({ live: original, archive: { 5: original, 6: orphan }, heldRevision: 6, heldBody: orphan, meta })
  const released = await listed(account, id)
  assert.ok(released.revision > 6)
  assert.equal(released.meta, meta)
  assert.equal(released.sha256, sha256(original))
  assert.ok(holds(archived(account, id), orphan))
  assert.ok(holds(archived(account, id), original))
})

test('a held row whose bytes are nowhere but the live slot is never released over them', async () => {
  const orphan = randomBytes(420)
  const meta = b64(40)
  // Nothing archived: the previous note is unknown, so the held body stays live and nothing is replaced.
  const { account, id } = await craftAccount({ live: orphan, archive: {}, heldRevision: 6, heldBody: orphan, meta })
  const entry = await listed(account, id)
  assert.equal(entry.revision, 6)
  assert.equal(entry.meta, null)
  assert.deepEqual(readFileSync(join(account.directory, 'blobs', id)), orphan)
})
