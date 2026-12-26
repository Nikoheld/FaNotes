// Live rooms belong to one owner: nobody writes into a room through a share that is not part of it (FN-09), what an older
// server let in is withdrawn, and a confirmed change survives two requests at once and a restart (FN-23).
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer, request as httpRequest } from 'node:http'
import { existsSync, mkdirSync, promises as fsPromises, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

const dataDirectory = mkdtempSync(join(tmpdir(), 'fanotes-live-rooms-'))
process.env.FANOTES_SYNC_DIR = dataDirectory
process.env.FANOTES_PUBLIC_ORIGIN = 'http://127.0.0.1'
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
const { handleSyncRequest } = await import('./sync-api.mjs')
const { resetUserSharesForTests } = await import('./user-shares.mjs')
const relay = await import('./live-relay.mjs')

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://127.0.0.1')
  if (await handleSyncRequest(request, response, url)) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port

const b64 = (size) => randomBytes(size).toString('base64')

const call = (method, path, { session, headers = {}, body, raw } = {}) => new Promise((resolve, reject) => {
  const payload = raw ?? (body === undefined ? null : JSON.stringify(body))
  const req = httpRequest({
    hostname: '127.0.0.1',
    port,
    path,
    method,
    headers: {
      ...(session ? { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(payload ? { 'Content-Length': Buffer.byteLength(payload) } : {}),
      ...headers,
    },
  }, (res) => {
    const chunks = []
    res.on('data', (chunk) => chunks.push(chunk))
    res.on('end', () => {
      const text = Buffer.concat(chunks)
      let json = null
      try { json = JSON.parse(text.toString('utf8')) } catch { /* binary */ }
      resolve({ status: res.statusCode, json, body: text, headers: res.headers })
    })
  })
  req.on('error', reject)
  if (payload) req.write(payload)
  req.end()
})

/** Opens GET /events and collects parsed events. */
const openEvents = (session) => new Promise((resolve, reject) => {
  const events = []
  const waiters = []
  const req = httpRequest({ hostname: '127.0.0.1', port, path: '/api/v1/sync/events', method: 'GET', headers: { Authorization: `Bearer ${session.token}`, 'X-FaNotes-Account': session.accountId } }, (res) => {
    if (res.statusCode !== 200) { reject(new Error(`events ${res.statusCode}`)); return }
    let buffer = ''
    res.setEncoding('utf8')
    res.on('data', (chunk) => {
      buffer += chunk
      let index
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index)
        buffer = buffer.slice(index + 2)
        const type = /^event: (.*)$/mu.exec(block)?.[1]
        const data = /^data: (.*)$/mu.exec(block)?.[1]
        if (!type) continue
        const event = { type, data: data ? JSON.parse(data) : null }
        events.push(event)
        for (const waiter of [...waiters]) waiter()
      }
    })
    const api = {
      events,
      close: () => req.destroy(),
      waitFor: (predicate, ms = 2000) => new Promise((done, fail) => {
        const check = () => {
          const hit = events.find(predicate)
          if (hit) { clearTimeout(timer); waiters.splice(waiters.indexOf(check), 1); done(hit); return true }
          return false
        }
        const timer = setTimeout(() => { waiters.splice(waiters.indexOf(check), 1); fail(new Error('timed out waiting for push event')) }, ms)
        if (!check()) waiters.push(check)
      }),
    }
    resolve(api)
  })
  req.on('error', (error) => { if (error.code !== 'ECONNRESET') reject(error) })
  req.end()
})

const kdf = () => ({ algorithm: 'pbkdf2-sha256', iterations: 300_000, salt: b64(16) })
const userKeyFields = () => ({ publicKey: b64(65), userKeyWrap: { iv: b64(12), data: b64(48) } })
const device = { name: 'Test', platform: 'linux' }

const register = async (username, extra = {}) => {
  const authKey = b64(32)
  const keys = userKeyFields()
  const result = await call('POST', '/api/v1/sync/register', { body: { username, authKey, kdf: kdf(), vaultKeyWrap: { iv: b64(12), data: b64(48) }, device, credential: 'device-key', ...keys, ...extra } })
  return { result, authKey, keys, session: result.json ? { accountId: result.json.accountId, token: result.json.token } : null }
}

const wrap = () => ({ epk: b64(65), iv: b64(12), data: b64(48) })
const shareBody = (recipient, extra = {}) => ({ recipient, kind: 'note', permission: 'read', keyWrap: wrap(), ownerKeyWrap: wrap(), nameEnc: { iv: b64(12), data: b64(40) }, ...extra })

const channel = () => randomBytes(16).toString('hex')
const cipher = (text) => Buffer.concat([randomBytes(12), Buffer.from(text), randomBytes(16)]).toString('base64')
const live = (session, shareId, ch, body) => call('POST', `/api/v1/sync/shares/${shareId}/live/${ch}`, { session, body })
const fetchLive = (session, shareId, ch, since = 0) => call('GET', `/api/v1/sync/shares/${shareId}/live/${ch}?since=${since}`, { session })

const hex32 = () => randomBytes(16).toString('hex')
const roomWrap = () => ({ iv: b64(12), data: b64(48) })
const putRoom = (session, shareId, body) => call('PUT', `/api/v1/sync/shares/${shareId}/live-room`, { session, body: { wrap: roomWrap(), ...body } })
const getRoom = (session, shareId, ch) => call('GET', `/api/v1/sync/shares/${shareId}/live-room?channel=${ch}`, { session })
const shareWith = async (from, to, name, permission) => {
  const created = await call('POST', '/api/v1/sync/shares', { session: from.session, body: shareBody(name, { permission }) })
  assert.equal(created.status, 201, created.body.toString())
  if (created.json.share.status === 'pending') await call('POST', `/api/v1/sync/shares/${created.json.share.id}/respond`, { session: to.session, body: { accept: true } })
  return created.json.share.id
}
const recordPath = (shareId) => join(dataDirectory, 'user-shares', shareId, 'share.json')
const record = (shareId) => JSON.parse(readFileSync(recordPath(shareId), 'utf8'))
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

/** An owner with a running room, a friend who writes, and a guest who may only read it. */
const session = async () => {
  const tag = randomBytes(3).toString('hex')
  const owner = await register(`o_${tag}`)
  const guest = await register(`g_${tag}`)
  const friend = await register(`f_${tag}`)
  const readShare = await shareWith(owner, guest, `g_${tag}`, 'read')
  const friendShare = await shareWith(owner, friend, `f_${tag}`, 'edit')
  const room = hex32()
  const readChannel = channel()
  const friendChannel = channel()
  assert.equal((await putRoom(owner.session, readShare, { channel: readChannel, room })).status, 200)
  assert.equal((await putRoom(owner.session, friendShare, { channel: friendChannel, room })).status, 200)
  return { tag, owner, guest, friend, readShare, friendShare, room, readChannel, friendChannel }
}

const nothingArrives = async (s, attempt) => {
  const events = await openEvents(s.owner.session)
  await events.waitFor((event) => event.type === 'ready')
  await attempt()
  // The owner's own message comes last: whatever was let through is before it.
  const own = await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('own') })
  assert.equal(own.status, 200)
  await events.waitFor((event) => event.type === 'live' && event.data.q === own.json.q)
  assert.equal(events.events.filter((event) => event.type === 'live' && event.data.c === s.room).length, 1, 'the owner receives nothing but the own message')
  assert.equal((await fetchLive(s.friend.session, s.friendShare, s.room)).json.updates.length, 1, 'the room holds nothing but that message')
  events.close()
}

test('a read-only guest cannot reach the room through a share of their own', async () => {
  const s = await session()
  const own = await shareWith(s.guest, s.owner, `o_${s.tag}`, 'edit')
  await nothingArrives(s, async () => {
    assert.equal((await putRoom(s.guest.session, own, { channel: channel(), room: s.room })).status, 403)
    // Not registered, only named: the owner's app would match the message by its room id.
    for (const k of ['u', 'i', 's', 'p']) assert.equal((await live(s.guest.session, own, s.room, { k, d: cipher('forged'), upTo: 0 })).status, 404, k)
    assert.equal((await fetchLive(s.guest.session, own, s.room)).status, 404)
  })
  assert.equal((await fetchLive(s.guest.session, s.readShare, s.room)).status, 200, 'the guest still reads')
})

test('a read-only guest cannot reach the room through another share of the same owner they may edit', async () => {
  const s = await session()
  const other = await shareWith(s.owner, s.guest, `g_${s.tag}`, 'edit')
  await nothingArrives(s, async () => {
    assert.equal((await putRoom(s.guest.session, other, { channel: channel(), room: s.room })).status, 403)
    assert.equal((await live(s.guest.session, other, s.room, { k: 'u', d: cipher('forged') })).status, 404)
  })
})

test('what the apps do still works: a writer starts a room, the owner puts it on the other shares and changes the key', async () => {
  const s = await session()
  const ch = channel()
  const room = hex32()
  assert.equal((await putRoom(s.friend.session, s.friendShare, { channel: ch, room })).status, 200)
  assert.equal((await putRoom(s.friend.session, s.friendShare, { channel: ch, room: hex32() })).status, 409)
  assert.equal((await putRoom(s.owner.session, s.readShare, { channel: ch, room })).status, 200)
  const sent = await live(s.friend.session, s.friendShare, room, { k: 'u', d: cipher('x') })
  assert.equal(sent.status, 200)
  assert.equal((await fetchLive(s.guest.session, s.readShare, room)).json.updates.length, 1)
  const fresh = hex32()
  assert.equal((await putRoom(s.owner.session, s.friendShare, { channel: ch, room: fresh })).status, 200)
  assert.equal((await putRoom(s.owner.session, s.readShare, { channel: ch, room: fresh })).status, 200)
  assert.equal((await live(s.friend.session, s.friendShare, fresh, { k: 'u', d: cipher('y') })).status, 200)
  // An app from before rooms uses its own channel, which no share registers.
  assert.equal((await live(s.friend.session, s.friendShare, channel(), { k: 'u', d: cipher('z') })).status, 200)
})

/** Writes mappings as the server before this change stored them, without `by`. */
const oldMappings = (shareId, rooms) => {
  const stored = record(shareId)
  stored.liveRooms = Object.fromEntries(Object.entries(rooms).map(([ch, room]) => [ch, { room, wrap: roomWrap(), gen: 1 }]))
  delete stored.withdrawnLiveRooms
  writeFileSync(recordPath(shareId), JSON.stringify(stored))
}

for (const kind of ['a share of the guest', 'another share of the same owner']) {
  test(`first start: a room that an older server let onto ${kind} is withdrawn, the others stay`, async () => {
    const s = await session()
    const wrong = kind === 'a share of the guest' ? await shareWith(s.guest, s.owner, `o_${s.tag}`, 'edit') : await shareWith(s.owner, s.guest, `g_${s.tag}`, 'edit')
    const goodRoom = hex32()
    const goodChannel = channel()
    const soloRoom = hex32()
    const soloChannel = channel()
    assert.equal((await live(s.friend.session, s.friendShare, s.room, { k: 'u', d: cipher('kept') })).status, 200)
    await relay.flushLiveRelay?.()
    resetUserSharesForTests()
    oldMappings(s.readShare, { [s.readChannel]: s.room, [goodChannel]: goodRoom })
    oldMappings(s.friendShare, { [s.friendChannel]: s.room, [goodChannel]: goodRoom, [soloChannel]: soloRoom })
    const wrongChannel = channel()
    oldMappings(wrong, { [wrongChannel]: s.room })

    assert.equal((await getRoom(s.friend.session, s.friendShare, s.friendChannel)).json.room, null)
    assert.equal((await getRoom(s.guest.session, wrong, wrongChannel)).json.room, null)
    for (const [who, share] of [[s.guest, wrong], [s.friend, s.friendShare], [s.owner, s.readShare]]) {
      assert.equal((await live(who.session, share, s.room, { k: 'u', d: cipher('late') })).status, 404)
      assert.equal((await fetchLive(who.session, share, s.room)).status, 404, 'an app that still has the room open is told to join again')
    }
    assert.equal((await putRoom(s.guest.session, wrong, { channel: channel(), room: s.room })).status, 403)
    // Rooms without doubt are untouched, on disk too.
    assert.equal((await getRoom(s.friend.session, s.friendShare, goodChannel)).json.room, goodRoom)
    assert.equal((await getRoom(s.friend.session, s.friendShare, soloChannel)).json.room, soloRoom)
    assert.deepEqual(Object.keys(record(s.friendShare).liveRooms).sort(), [goodChannel, soloChannel].sort())
    assert.equal(JSON.parse(readFileSync(join(dataDirectory, 'live-rooms', s.room, 'live.json'), 'utf8')).channels[s.room].updates.length, 1, 'the old buffer stays')
    // The note gets a new room, and that one survives the next start.
    const fresh = hex32()
    assert.equal((await putRoom(s.owner.session, s.friendShare, { channel: s.friendChannel, room: fresh })).status, 200)
    assert.equal((await putRoom(s.owner.session, s.readShare, { channel: s.readChannel, room: fresh })).status, 200)
    resetUserSharesForTests()
    assert.equal((await getRoom(s.friend.session, s.friendShare, s.friendChannel)).json.room, fresh)
    assert.equal((await fetchLive(s.guest.session, wrong, s.room)).status, 404)
  })
}

test('a room the owner put on a read-only and a writable share of one person stays once this server checked it', async () => {
  const s = await session()
  const folder = await shareWith(s.owner, s.guest, `g_${s.tag}`, 'edit')
  const ch = channel()
  assert.equal((await putRoom(s.owner.session, folder, { channel: ch, room: s.room })).status, 200)
  resetUserSharesForTests()
  assert.equal((await getRoom(s.guest.session, folder, ch)).json.room, s.room)
  assert.equal((await live(s.guest.session, folder, s.room, { k: 'u', d: cipher('x') })).status, 200)
})

test('a confirmed change is never lost when several requests read the room at once', async () => {
  const s = await session()
  const settle = () => (relay.flushLiveRelay ? relay.flushLiveRelay() : pause(900))
  // A buffer of some size makes reading take long enough to overlap.
  for (let index = 0; index < 40; index += 1) assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('x'.repeat(4000)) })).status, 200)
  for (let round = 0; round < 12; round += 1) {
    await settle()
    relay.evictIdleLiveForTests(Date.now() + 24 * 60 * 60_000)
    const answers = await Promise.all([
      fetchLive(s.friend.session, s.friendShare, s.room),
      live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher(`round ${round}`) }),
      fetchLive(s.friend.session, s.friendShare, s.room),
      fetchLive(s.guest.session, s.readShare, s.room),
    ])
    const sent = answers[1]
    assert.equal(sent.status, 200)
    const seen = await fetchLive(s.friend.session, s.friendShare, s.room, sent.json.q - 1)
    assert.deepEqual(seen.json.updates.map((item) => item.q), [sent.json.q], `round ${round}`)
  }
})

test('a stop writes what was confirmed just before', async () => {
  const s = await session()
  const sent = await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('last word') })
  assert.equal(sent.status, 200)
  await relay.flushLiveRelay()
  resetUserSharesForTests()
  assert.deepEqual((await fetchLive(s.friend.session, s.friendShare, s.room)).json.updates.map((item) => item.q), [sent.json.q])
  assert.match(readFileSync(new URL('./server.mjs', import.meta.url), 'utf8'), /flush: \(\) => Promise\.all\(\[flushShareLive\(\), flushLiveRelay\(\)\]\)/u)
})

test('a buffer that cannot be read is an error, a damaged one is set aside: neither is replaced by an empty one', async () => {
  const s = await session()
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('a') })).status, 200)
  await relay.flushLiveRelay()
  const directory = join(dataDirectory, 'live-rooms', s.room)
  const file = join(directory, 'live.json')
  const text = readFileSync(file, 'utf8')
  resetUserSharesForTests()
  rmSync(file)
  mkdirSync(file)
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('b') })).status, 500)
  rmSync(file, { recursive: true })
  writeFileSync(file, text.slice(0, 40))
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('c') })).status, 200)
  assert.ok(readdirSync(directory).some((name) => name.startsWith('live.json.damaged-')))
})

test('a share that ends while its buffer is read or written does not come back', async () => {
  const s = await session()
  const ch = channel()
  assert.equal((await live(s.owner.session, s.friendShare, ch, { k: 'u', d: cipher('a') })).status, 200)
  await Promise.all([relay.flushLiveRelay(), call('DELETE', `/api/v1/sync/shares/${s.friendShare}`, { session: s.owner.session }), fetchLive(s.friend.session, s.friendShare, ch)])
  await pause(100)
  assert.equal(existsSync(join(dataDirectory, 'user-shares', s.friendShare)), false)
})

// ── The end of a share while something is being written ──────────────────────

const endShare = (session, shareId) => call('DELETE', `/api/v1/sync/shares/${shareId}`, { session })
const listed = async (session, shareId) => {
  const { json } = await call('GET', '/api/v1/sync/shares', { session })
  return [...json.incoming, ...json.outgoing].some((share) => share.id === shareId)
}
const sharesOnDisk = (shareId) => readdirSync(join(dataDirectory, 'user-shares')).filter((name) => name.startsWith(shareId))
const roomFolder = (room) => join(dataDirectory, 'live-rooms', room)
const diskError = (code) => Object.assign(new Error(code), { code })

/**
 * Stops the first call of `method` for a path that matches, until `release`. `reached` resolves when it is there. Set it
 * before the message whose write it is for: after a flush the relay writes at once.
 */
const hold = (t, method, matches) => {
  const original = fsPromises[method]
  const held = { active: false }
  let arrived
  held.reached = new Promise((resolve) => { arrived = resolve })
  const gate = new Promise((resolve) => { held.release = resolve })
  let used = false
  t.mock.method(fsPromises, method, async (...args) => {
    if (!used && matches(String(args[0]))) {
      used = true
      held.active = true
      arrived()
      await gate
      try { return await original.apply(fsPromises, args) } finally { held.active = false }
    }
    return original.apply(fsPromises, args)
  })
  return held
}

/** Makes `method` fail for the paths that match, as long as `failing.on`. */
const failFor = (t, method, matches, code) => {
  const original = fsPromises[method]
  const failing = { on: true, hits: 0 }
  t.mock.method(fsPromises, method, async (...args) => {
    if (failing.on && matches(String(args[0]))) { failing.hits += 1; throw diskError(code) }
    return original.apply(fsPromises, args)
  })
  return failing
}

/** The answer if it comes by itself, else what is held is let go first. */
const settle = async (request, held) => {
  await Promise.race([request, pause(300)])
  held.release()
  return request
}

test('a share that ends while its buffer is being written: the owner gets a success, nothing is left, its rooms go too', async (t) => {
  const s = await session()
  const ch = channel()
  assert.equal((await endShare(s.owner.session, s.readShare)).status, 200)
  const held = hold(t, 'writeFile', (path) => path.includes(s.friendShare) && path.includes('live.json'))
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('room') })).status, 200)
  assert.equal((await live(s.owner.session, s.friendShare, ch, { k: 'u', d: cipher('a') })).status, 200)
  // What the system does when a file appears in a folder that is being removed, made certain instead of left to timing.
  failFor(t, 'rm', (path) => held.active && path.includes(s.friendShare) && !path.endsWith('.tmp'), 'ENOTEMPTY')
  const flushed = relay.flushLiveRelay()
  await held.reached
  const ended = await settle(endShare(s.owner.session, s.friendShare), held)
  await flushed
  assert.equal(ended.status, 200, ended.body.toString())
  assert.deepEqual(sharesOnDisk(s.friendShare), [])
  assert.equal(existsSync(roomFolder(s.room)), false, 'the room no share has any more is gone')
  resetUserSharesForTests()
  assert.equal(await listed(s.friend.session, s.friendShare), false, 'not back after a restart')
})

test('a buffer write that has yet to make its folder does not bring an ended share or room back', async (t) => {
  const s = await session()
  const ch = channel()
  const share = hold(t, 'mkdir', (path) => path.endsWith(s.friendShare))
  assert.equal((await live(s.owner.session, s.friendShare, ch, { k: 'u', d: cipher('a') })).status, 200)
  let flushed = relay.flushLiveRelay()
  await share.reached
  assert.equal((await settle(endShare(s.owner.session, s.friendShare), share)).status, 200)
  await flushed
  assert.deepEqual(sharesOnDisk(s.friendShare), [])

  const room = hold(t, 'mkdir', (path) => path.endsWith(s.room))
  assert.equal((await live(s.owner.session, s.readShare, s.room, { k: 'u', d: cipher('b') })).status, 200)
  flushed = relay.flushLiveRelay()
  await room.reached
  assert.equal((await settle(endShare(s.owner.session, s.readShare), room)).status, 200)
  await flushed
  assert.equal(existsSync(roomFolder(s.room)), false)
})

test('a key change removes the old room although its buffer is being written', async (t) => {
  const s = await session()
  assert.equal((await endShare(s.owner.session, s.readShare)).status, 200)
  const held = hold(t, 'mkdir', (path) => path.endsWith(s.room))
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('a') })).status, 200)
  const flushed = relay.flushLiveRelay()
  await held.reached
  assert.equal((await settle(putRoom(s.owner.session, s.friendShare, { channel: s.friendChannel, room: hex32() }), held)).status, 200)
  await flushed
  assert.equal(existsSync(roomFolder(s.room)), false)
})

test('files that cannot be removed: the share has ended all the same, also after a restart, and the next start clears them', async (t) => {
  const s = await session()
  assert.equal((await endShare(s.owner.session, s.readShare)).status, 200)
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('room') })).status, 200)
  await relay.flushLiveRelay()
  const failing = failFor(t, 'rm', (path) => path.includes(join('user-shares', s.friendShare)), 'EIO')
  const ended = await endShare(s.owner.session, s.friendShare)
  assert.ok(failing.hits > 0)
  assert.equal(ended.status, 200, ended.body.toString())
  assert.equal(existsSync(roomFolder(s.room)), false, 'the room is removed anyway')
  resetUserSharesForTests()
  assert.equal(await listed(s.friend.session, s.friendShare), false, 'not back after a restart')
  assert.equal(sharesOnDisk(s.friendShare).length, 1)
  failing.on = false
  resetUserSharesForTests()
  assert.equal(await listed(s.friend.session, s.friendShare), false)
  assert.deepEqual(sharesOnDisk(s.friendShare), [], 'cleared at the next start')
})

test('a share that cannot be ended is still there, with everything in it', async (t) => {
  const s = await session()
  const ch = channel()
  assert.equal((await live(s.owner.session, s.friendShare, ch, { k: 'u', d: cipher('a') })).status, 200)
  const failing = failFor(t, 'rename', (path) => path.endsWith(s.friendShare), 'EACCES')
  assert.equal((await endShare(s.owner.session, s.friendShare)).status, 500)
  assert.equal(failing.hits, 1)
  assert.equal((await fetchLive(s.friend.session, s.friendShare, ch)).json.updates.length, 1)
  assert.equal(await listed(s.friend.session, s.friendShare), true)
  await relay.flushLiveRelay()
  resetUserSharesForTests()
  assert.equal((await fetchLive(s.friend.session, s.friendShare, ch)).json.updates.length, 1)
  failing.on = false
  assert.equal((await endShare(s.owner.session, s.friendShare)).status, 200)
  assert.deepEqual(sharesOnDisk(s.friendShare), [])
})

test('an upload that arrives while the share ends leaves no folder behind', async (t) => {
  const s = await session()
  const body = randomBytes(64)
  const held = hold(t, 'mkdir', (path) => path.endsWith(join(s.friendShare, 'blobs')))
  const upload = call('PUT', `/api/v1/sync/shares/${s.friendShare}/files/${randomBytes(32).toString('hex')}`, {
    session: s.owner.session, raw: body, headers: { 'Content-Type': 'application/octet-stream', 'If-Match': '0', 'X-FaNotes-Meta': b64(40), 'X-FaNotes-Sha256': randomBytes(32).toString('hex') },
  })
  await held.reached
  assert.equal((await endShare(s.owner.session, s.friendShare)).status, 200)
  held.release()
  assert.equal((await upload).status, 404)
  assert.deepEqual(sharesOnDisk(s.friendShare), [])
})

const deleteAccount = (person) => call('DELETE', '/api/v1/sync/account', { session: person.session, body: { authKey: person.authKey } })

test('deleting an account ends all its shares, also when one is being written or its files cannot be removed', async (t) => {
  const s = await session()
  const ch = channel()
  const held = hold(t, 'mkdir', (path) => path.endsWith(s.friendShare))
  assert.equal((await live(s.owner.session, s.friendShare, ch, { k: 'u', d: cipher('a') })).status, 200)
  assert.equal((await live(s.owner.session, s.friendShare, s.room, { k: 'u', d: cipher('b') })).status, 200)
  const failing = failFor(t, 'rm', (path) => path.includes(join('user-shares', s.readShare)), 'EIO')
  const flushed = relay.flushLiveRelay()
  await held.reached
  const deleted = await settle(deleteAccount(s.owner), held)
  await flushed
  assert.equal(deleted.status, 204, deleted.body.toString())
  assert.ok(failing.hits > 0)
  assert.deepEqual(sharesOnDisk(s.friendShare), [])
  assert.equal(existsSync(roomFolder(s.room)), false)
  resetUserSharesForTests()
  assert.equal(await listed(s.guest.session, s.readShare), false)
  assert.equal(await listed(s.friend.session, s.friendShare), false)
})

test('deleting an account: one share that cannot be ended does not keep the others, and the deletion can be repeated', async (t) => {
  const s = await session()
  const received = await shareWith(s.friend, s.owner, `o_${s.tag}`, 'edit')
  const ending = failFor(t, 'rename', (path) => path.endsWith(s.readShare), 'EACCES')
  assert.equal((await deleteAccount(s.owner)).status, 500)
  assert.equal(await listed(s.guest.session, s.readShare), true)
  assert.equal(await listed(s.friend.session, s.friendShare), false, 'the other share has ended')
  assert.equal(record(received).status, 'left')
  ending.on = false
  assert.equal((await deleteAccount(s.owner)).status, 204)
  assert.equal(await listed(s.guest.session, s.readShare), false)
})

test('two requests at once after a start work on the same share records', async () => {
  const s = await session()
  for (let round = 0; round < 25; round += 1) {
    resetUserSharesForTests()
    const permission = round % 2 ? 'edit' : 'read'
    await Promise.all([
      call('GET', '/api/v1/sync/shares', { session: s.guest.session }),
      call('PATCH', `/api/v1/sync/shares/${s.friendShare}`, { session: s.owner.session, body: { permission } }),
      call('GET', '/api/v1/sync/shares', { session: s.friend.session }),
    ])
    const listed = await call('GET', '/api/v1/sync/shares', { session: s.friend.session })
    assert.equal(listed.json.incoming.find((share) => share.id === s.friendShare).permission, permission, `round ${round}`)
  }
})

test.after(() => { server.closeAllConnections?.(); server.close(); rmSync(dataDirectory, { recursive: true, force: true }) })
