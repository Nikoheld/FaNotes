// The later action of the user wins: a disconnect sent late, a sign-in the server had not confirmed, a lost link.json.
// The real sync API and Schulnetz runtime over HTTP; synthetic accounts and grades only.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'

const syncDir = await mkdtemp(join(tmpdir(), 'disconnect-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir

const { handleSyncRequest, setAccountDeletedHook } = await import('./sync-api.mjs')
const { accountDeletionHook, createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { sameSchool } = await import('./schulnetz-logic.mjs')

const SCHOOL = 'https://www.schulnetz-ag.ch/aksa'
const OTHER = 'https://www.schulnetz-ag.ch/aksb'
const TAM = 'https://intranet.tam.ch/bmz'
const DEVICE = '0123456789abcdef01234567'
const TOKEN = 'synthetic-refresh-token-long-enough'
const HOUR = 3600

const grade = (id, title, mark) => ({ id, course: 'Mathematik', courseId: 'M-2a', subject: 'Mathematik', title, date: '2026-10-01', mark, weight: 1, comment: '', confirmed: true, courseGrade: null })

const env = await (async () => {
  const root = await mkdtemp(join(tmpdir(), 'disconnect-'))
  const runtime = createSchulnetzRuntime({
    root,
    key: randomBytes(32),
    autostart: false,
    log: () => {},
    fetch: async () => { throw new Error('no network in tests') },
    fcmSend: async () => ({ status: 200 }),
  })
  setAccountDeletedHook(accountDeletionHook({ removeProfile: async () => {}, schulnetz: runtime, webStore: { forgetAccount: async () => undefined } }))
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    try {
      if (await handleSyncRequest(request, response, url)) return
      if (await runtime.handle(request, response, url)) return
      response.writeHead(404).end('{}')
    } catch {
      response.writeHead(500).end('{}')
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { root, runtime, server, base: `http://127.0.0.1:${server.address().port}` }
})()

test.after(async () => {
  await new Promise((done) => env.server.close(done))
  await rm(env.root, { recursive: true, force: true })
  await rm(syncDir, { recursive: true, force: true })
})

const call = async (who, method, path, body, extra = {}) => {
  const headers = { 'Content-Type': 'application/json', 'X-Kanti-Grades': 'history', ...extra }
  if (who) {
    headers.Authorization = `Bearer ${who.token}`
    headers[who.guest ? 'X-Kanti-Guest' : 'X-FaNotes-Account'] = who.accountId
  }
  const response = await fetch(`${env.base}/api/v1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : {} }
}
const school = (who, method, path, body, extra) => call(who, method, `schulnetz${path}`, body, extra)

const account = async () => {
  const registered = await call(null, 'POST', 'sync/register', {
    email: `leave-${randomBytes(6).toString('hex')}@example.test`,
    authKey: randomBytes(32).toString('base64'),
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') },
    vaultKeyWrap: { iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') },
    device: { name: 'Test', platform: 'android' },
  })
  assert.equal(registered.status, 201)
  return { accountId: registered.body.accountId, token: registered.body.token }
}
const guest = async () => ({ ...(await env.runtime.createGuest(`198.51.100.${Math.floor(Math.random() * 250)}`)), guest: true })

/** PUT /link as a phone sends it; `signInAge` absent is the released app. */
const signIn = (who, baseUrl = SCHOOL, extra = {}) => school(who, 'PUT', '/link', { baseUrl, deviceId: DEVICE, refreshToken: TOKEN, ...extra })
const link = async (who, baseUrl, extra) => assert.equal((await signIn(who, baseUrl, extra)).status, 200)
const webSignIn = (who, extra = {}) => school(who, 'PUT', '/link', { mode: 'web', baseUrl: SCHOOL, deviceId: DEVICE, ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic' }, ...extra })
const disconnect = async (who, query = '') => {
  const gone = await school(who, 'DELETE', `/link${query}`)
  assert.equal(gone.status, 200)
  return gone.body
}
const status = async (who) => (await school(who, 'GET', '/status')).body
let clock = Date.parse('2026-11-01T08:00:00.000Z')
const upload = async (who, grades, headers = {}) => {
  clock += 60_000
  return school(who, 'PUT', '/snapshot', { fetchedAt: new Date(clock).toISOString(), gradesReadComplete: true, grades, events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], startMessages: [] }, headers)
}
const dirOf = (who) => join(env.root, 'accounts', who.accountId)
const filesOf = async (who) => readdir(dirOf(who)).catch(() => [])
const jsonOf = async (who, name) => JSON.parse(await readFile(join(dirOf(who), name), 'utf8'))
const marker = async (who) => readFile(join(env.root, 'disconnects', `${who.accountId}.json`), 'utf8').then(JSON.parse, () => null)

test('the status says the server orders late disconnects, connected or not', async () => {
  for (const who of [await account(), await guest()]) {
    assert.equal((await status(who)).lateDisconnect, true)
    await link(who)
    assert.equal((await status(who)).lateDisconnect, true)
  }
})

test('a disconnect sent late leaves a school signed in to after it', async () => {
  for (const who of [await account(), await guest()]) {
    // The released app says nothing about the sign-in: it counts as made now.
    await link(who)
    assert.deepEqual(await disconnect(who, `?history=keep&age=${HOUR}`), { linked: true, superseded: true })
    assert.equal((await status(who)).linked, true)
    // A phone that says its user signed in ten minutes ago: newer than a disconnect of an hour ago too.
    await link(who, SCHOOL, { signInAge: 600 })
    assert.equal((await disconnect(who, `?age=${HOUR}`)).superseded, true)
    assert.equal((await status(who)).linked, true)
  }
})

test('a disconnect sent late ends what was there when the user made it', async () => {
  for (const who of [await account(), await guest()]) {
    await link(who, SCHOOL, { signInAge: 2 * HOUR })
    assert.equal((await upload(who, [grade('p', 'Probe', 5)])).status, 200)
    assert.deepEqual(await disconnect(who, `?age=${HOUR}`), { linked: false })
    assert.equal((await status(who)).linked, false)
    assert.equal((await filesOf(who)).includes('snapshot.json'), false)
  }
})

test('a link an older server wrote counts by when its cookies came', async () => {
  const who = await account()
  assert.equal((await webSignIn(who)).status, 200)
  const { signedInAt, ...older } = await jsonOf(who, 'link.json')
  assert.ok(signedInAt)
  await writeFile(join(dirOf(who), 'link.json'), JSON.stringify(older))
  assert.equal((await disconnect(who, `?age=${HOUR}`)).superseded, true)
  assert.deepEqual(await disconnect(who, '?age=0'), { linked: false })
})

test('a sign-in the server had not confirmed does not undo a later disconnect', async () => {
  const who = await account()
  await link(who)
  // Disconnected on another phone, here with the released app.
  await disconnect(who)
  const late = await signIn(who, SCHOOL, { signInAge: 600 })
  assert.equal(late.status, 410)
  assert.equal((await status(who)).linked, false)
  // A sign-in the user makes now links again.
  await link(who, SCHOOL, { signInAge: 0 })
  assert.equal((await status(who)).linked, true)
})

test('a sign-in made after a disconnect that arrived late links', async () => {
  const who = await account()
  await link(who, SCHOOL, { signInAge: 3 * HOUR })
  await disconnect(who, `?age=${2 * HOUR}`)
  assert.equal((await signIn(who, SCHOOL, { signInAge: 2.5 * HOUR })).status, 410)
  await link(who, SCHOOL, { signInAge: HOUR })
})

test('an older sign-in does not switch the school back', async () => {
  for (const who of [await account(), await guest()]) {
    await link(who, OTHER, { signInAge: 0 })
    assert.equal((await signIn(who, SCHOOL, { signInAge: 600 })).status, 410)
    assert.equal((await status(who)).baseUrl, OTHER)
    // The same school again is only a repair, however old the sign-in.
    await link(who, OTHER, { signInAge: HOUR })
    assert.equal((await disconnect(who, '?age=60')).superseded, true)
  }
})

test('the released app links and disconnects as before', async () => {
  const who = await account()
  await link(who)
  assert.deepEqual(await disconnect(who), { linked: false })
  await link(who)
  await link(who, OTHER)
  assert.equal((await status(who)).baseUrl, OTHER)
  assert.deepEqual(await disconnect(who), { linked: false })
  assert.deepEqual(await filesOf(who), [])
})

test('a time that cannot be read ends nothing', async () => {
  const who = await account()
  await link(who)
  for (const age of ['', 'soon', '-5', '-0.5', 'NaN', 'Infinity', '1e400']) assert.equal((await school(who, 'DELETE', `/link?age=${age}`)).status, 400, age)
  assert.equal((await status(who)).linked, true)
})

test('a TAM share that ends leaves a Schulnetz link alone and refuses no sign-in', async () => {
  const who = await account()
  await link(who)
  assert.equal((await disconnect(who, '?age=0&only=device')).superseded, true)
  assert.equal((await status(who)).linked, true)
  const tam = await account()
  assert.equal((await school(tam, 'PUT', '/link', { mode: 'device', provider: 'tam', baseUrl: TAM, deviceId: DEVICE, signInAge: 0 })).status, 200)
  assert.deepEqual(await disconnect(tam, '?age=0&only=device'), { linked: false })
  assert.equal(await marker(tam), null)
  await link(tam, SCHOOL, { signInAge: HOUR })
})

test('what a disconnect leaves behind says only when, and goes with the account', async () => {
  const who = await account()
  await link(who)
  await upload(who, [grade('p', 'Probe', 5)])
  await disconnect(who)
  assert.deepEqual(await filesOf(who), [])
  assert.deepEqual(Object.keys(await marker(who)).sort(), ['at', 'revision', 'v'])
  await env.runtime.forgetAccount(who.accountId)
  assert.equal(await marker(who), null)
})

test('a leading www. does not make a second school, and requests keep their address', async () => {
  const bare = 'https://schulnetz-ag.ch/aksa'
  assert.equal(sameSchool(SCHOOL, bare), true)
  assert.equal(sameSchool(SCHOOL, 'https://schulnetz-ag.ch/aksb'), false)
  assert.equal(sameSchool(SCHOOL, 'https://www2.schulnetz-ag.ch/aksa'), false)
  const who = await account()
  await link(who)
  assert.equal((await upload(who, [grade('p', 'Probe', 5)])).status, 200)
  assert.equal((await upload(who, [grade('p', 'Probe', 5)], { 'X-Kanti-School': bare })).status, 200)
  await link(who, bare)
  assert.equal((await status(who)).baseUrl, bare)
  // The read of the same school stays.
  assert.equal((await filesOf(who)).includes('snapshot.json'), true)
})

test('signing out onto a guest of another school leaves no history of that school', async () => {
  const who = await account()
  await link(who)
  const phone = await guest()
  await link(phone, OTHER)
  await upload(phone, [grade('p', 'Probe', 5)])
  await upload(phone, [grade('p', 'Probe', 5.5)])
  assert.equal((await filesOf(phone)).includes('grade-history.json'), true)
  const moved = await school(who, 'POST', '/detach', { guestAccountId: phone.accountId, guestToken: phone.token })
  assert.equal(moved.status, 200)
  assert.equal((await status(phone)).baseUrl, SCHOOL)
  assert.equal((await filesOf(phone)).includes('grade-history.json'), false)
})

test('after a lost link.json the change feed goes on from where it was', async () => {
  for (const keepsHistory of [true, false]) {
    const who = await account()
    await link(who)
    for (const count of [1, 2, 3]) await upload(who, Array.from({ length: count }, (_, i) => grade(`g${i}`, `Probe ${i}`, 5)))
    const cursor = (await status(who)).revision
    assert.equal(cursor, 3)
    await rm(join(dirOf(who), 'link.json'))
    // Without the history nothing says whose read is stored: it goes, the count does not.
    if (!keepsHistory) await rm(join(dirOf(who), 'grade-history.json'), { force: true })
    await link(who)
    const sent = await upload(who, Array.from({ length: 4 }, (_, i) => grade(`g${i}`, `Probe ${i}`, 5)))
    assert.equal(sent.body.revision, cursor + 1)
    const changes = (await school(who, 'GET', `/changes?since=${cursor}`)).body.changes
    assert.equal(changes.length > 0, keepsHistory)
  }
})

test('a new link after a disconnect counts on too', async () => {
  const who = await account()
  await link(who)
  await upload(who, [grade('p', 'Probe', 5)])
  await upload(who, [grade('p', 'Probe', 5.5)])
  await disconnect(who)
  await link(who)
  assert.equal((await upload(who, [grade('p', 'Probe', 5.5)])).body.revision, 3)
})

// What a phone sends that never signed in visibly with an app that notes the time.
const TEN_YEARS = 10 * 365 * 86_400
const DAY = 86_400

test('an old sign-in repairs the school another phone connected again after a disconnect', async () => {
  for (const age of [30 * DAY, TEN_YEARS]) {
    const who = await account()
    assert.equal((await webSignIn(who, { signInAge: age })).status, 200)
    // Another phone disconnects, and connects the same school again.
    await disconnect(who)
    assert.equal((await webSignIn(who, { signInAge: 0 })).status, 200)
    const connected = (await jsonOf(who, 'link.json')).signedInAt
    // The first phone renews the cookies by itself, with the age of its old sign-in.
    assert.equal((await webSignIn(who, { signInAge: age })).status, 200, String(age))
    assert.equal((await status(who)).linked, true)
    // The newer sign-in stays the one that counts.
    assert.equal((await jsonOf(who, 'link.json')).signedInAt, connected)
    assert.equal((await disconnect(who, '?age=60')).superseded, true)
  }
})

test('an old sign-in stays refused without a link since, for another school, and for a link older than the disconnect', async () => {
  for (const age of [3 * HOUR, TEN_YEARS]) {
    const gone = await account()
    await link(gone, SCHOOL, { signInAge: age })
    await disconnect(gone)
    assert.equal((await signIn(gone, SCHOOL, { signInAge: age })).status, 410, 'no link since')
    assert.equal((await status(gone)).linked, false)
    await link(gone, OTHER, { signInAge: 0 })
    assert.equal((await signIn(gone, SCHOOL, { signInAge: age })).status, 410, 'another school')
    assert.equal((await status(gone)).baseUrl, OTHER)

    const older = await account()
    await link(older, SCHOOL, { signInAge: 2 * HOUR })
    await mkdir(join(env.root, 'disconnects'), { recursive: true })
    await writeFile(join(env.root, 'disconnects', `${older.accountId}.json`), JSON.stringify({ v: 1, at: new Date(Date.now() - HOUR * 1000).toISOString() }))
    assert.equal((await signIn(older, SCHOOL, { signInAge: age })).status, 410, 'a link older than the disconnect')
  }
})

test('a huge or fractional age never ends a newer sign-in', async () => {
  const who = await account()
  await link(who, SCHOOL, { signInAge: 600 })
  for (const age of ['1e12', '99999999999999999999', String(TEN_YEARS + 1), '900.5']) {
    assert.deepEqual(await disconnect(who, `?age=${age}`), { linked: true, superseded: true }, age)
  }
  assert.deepEqual(await disconnect(who, '?age=300.5'), { linked: false })
})

test('a disconnect without an age is one made now', async () => {
  // Only a disconnect sent at once carries none; the app sends one that waited with its age (DisconnectWaitingTest).
  const who = await account()
  await link(who, SCHOOL, { signInAge: 0 })
  assert.deepEqual(await disconnect(who), { linked: false })
})

test('a disconnect sent twice never ends what was signed in between', async () => {
  const who = await account()
  await link(who, SCHOOL, { signInAge: 2 * HOUR })
  assert.deepEqual(await disconnect(who, `?age=${HOUR}`), { linked: false })
  const first = Date.parse((await marker(who)).at)
  assert.deepEqual(await disconnect(who, `?age=${HOUR}`), { linked: false })
  assert.ok(Math.abs(Date.parse((await marker(who)).at) - first) < 5000)
  for (const extra of [{ signInAge: 600 }, {}]) {
    await link(who, SCHOOL, extra)
    assert.equal((await disconnect(who, `?age=${HOUR}`)).superseded, true)
    assert.equal((await status(who)).linked, true)
  }
})

test('two phones in any order: the later action wins', async () => {
  // Phone A disconnected an hour ago and sends it late. Phone B signed in before or after that and sends late too.
  for (const made of [30 * 60, 2 * HOUR]) {
    for (const disconnectFirst of [true, false]) {
      const who = await account()
      await link(who, SCHOOL, { signInAge: 5 * HOUR })
      const phoneA = () => disconnect(who, `?age=${HOUR}`)
      const phoneB = () => signIn(who, SCHOOL, { signInAge: made })
      for (const act of disconnectFirst ? [phoneA, phoneB] : [phoneB, phoneA]) await act()
      assert.equal((await status(who)).linked, made < HOUR, `made=${made} disconnectFirst=${disconnectFirst}`)
    }
  }
})

test('the disconnect note is written like the other account files and replaced whole', async () => {
  const who = await account()
  await link(who)
  const account_ = await stat(join(dirOf(who), 'link.json'))
  const folder = await stat(dirOf(who))
  await disconnect(who)
  const path = join(env.root, 'disconnects', `${who.accountId}.json`)
  const note = await stat(path)
  assert.equal(note.mode & 0o777, 0o600)
  assert.equal(note.mode & 0o777, account_.mode & 0o777)
  assert.deepEqual([note.uid, note.gid], [account_.uid, account_.gid])
  const notes = await stat(join(env.root, 'disconnects'))
  assert.equal(notes.mode & 0o077, 0)
  assert.equal(notes.mode & 0o777 & ~folder.mode, 0, 'no more open than an account folder')
  await link(who)
  await disconnect(who)
  // Renamed into place: a new file each time, and no temporary one left.
  assert.notEqual((await stat(path)).ino, note.ino)
  assert.deepEqual((await readdir(join(env.root, 'disconnects'))).filter((name) => !name.endsWith('.json')), [])
})

test('a missing, empty, damaged or unreadable note says nothing and fails no request', async () => {
  const works = async (who, label) => {
    // The oldest sign-in there is, so any disconnect taken from the note would refuse it.
    assert.equal((await signIn(who, SCHOOL, { signInAge: TEN_YEARS })).status, 200, label)
    assert.deepEqual(await disconnect(who, '?age=0'), { linked: false }, label)
  }
  await mkdir(join(env.root, 'disconnects'), { recursive: true })
  const path = (who) => join(env.root, 'disconnects', `${who.accountId}.json`)
  await works(await account(), 'missing')
  for (const content of ['', '{', 'null', '"text"', '[]', '{}', '{"at":"soon"}', '{"at":7}', Buffer.from([0, 255, 1, 2])]) {
    const who = await account()
    await writeFile(path(who), content)
    await works(who, String(content))
    await env.runtime.forgetAccount(who.accountId)
  }
  // Unreadable as a file, and impossible to replace.
  const blocked = await account()
  await mkdir(path(blocked), { recursive: true })
  await works(blocked, 'a folder in its place')
  await env.runtime.forgetAccount(blocked.accountId)
  assert.equal(await marker(blocked), null)
  // The whole folder is not one.
  const folder = join(env.root, 'disconnects')
  await rename(folder, `${folder}.away`)
  await writeFile(folder, 'not a folder')
  try {
    await works(await account(), 'no folder')
  } finally {
    await rm(folder, { force: true })
    await rename(`${folder}.away`, folder)
  }
})
