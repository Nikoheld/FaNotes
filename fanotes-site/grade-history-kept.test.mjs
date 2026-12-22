// Changed and deleted grades stay in a FaNotes account after its school is disconnected, when the app asks for it.
// The real sync API and Schulnetz runtime over HTTP; synthetic accounts and grades only.
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import fsp from 'node:fs/promises'
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import test from 'node:test'

const syncDir = await mkdtemp(join(tmpdir(), 'grade-kept-sync-'))
process.env.FANOTES_SYNC_DIR = syncDir

const { handleSyncRequest, setAccountDeletedHook } = await import('./sync-api.mjs')
const { accountDeletionHook, createSchulnetzRuntime } = await import('./schulnetz-api.mjs')
const { gradeTargetId, mergeGradeHistories, recordSchoolGrades } = await import('./schulnetz-logic.mjs')

const SCHOOL = 'https://www.schulnetz-ag.ch/aksa'
const OTHER = 'https://www.schulnetz-ag.ch/aksb'
const TAM = 'https://intranet.tam.ch/bmz'
const DEVICE = '0123456789abcdef01234567'
const TOKEN = 'synthetic-refresh-token-long-enough'

const grade = (id, title, mark, date = '2026-10-01') => ({ id, course: 'Mathematik', courseId: 'M-2a', subject: 'Mathematik', title, date, mark, weight: 1, comment: '', confirmed: true, courseGrade: null })
const FIRST = [grade('p', 'Probe', 5), grade('q', 'Vortrag', 4), grade('r', 'Kurztest', 3, '2026-10-05')]
// Probe changed, Kurztest deleted, Vortrag as it was.
const CHANGED = [grade('p', 'Probe', 5.5), grade('q', 'Vortrag', 4)]

const env = await (async () => {
  const root = await mkdtemp(join(tmpdir(), 'grade-kept-'))
  const pushes = []
  const runtime = createSchulnetzRuntime({
    root,
    key: randomBytes(32),
    autostart: false,
    pruneOrphans: true,
    log: () => {},
    fetch: async () => { throw new Error('no network in tests') },
    fcmSend: async (message) => { pushes.push(message); return { status: 200 } },
  })
  const webStore = { forgetAccount: async () => undefined }
  const profiles = { fail: false }
  setAccountDeletedHook(accountDeletionHook({
    removeProfile: async () => { if (profiles.fail) throw new Error('profile step failed') },
    schulnetz: runtime,
    webStore,
  }))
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
  return { root, pushes, runtime, profiles, server, base: `http://127.0.0.1:${server.address().port}` }
})()

test.after(async () => {
  await new Promise((done) => env.server.close(done))
  await rm(env.root, { recursive: true, force: true })
  await rm(syncDir, { recursive: true, force: true })
})

const call = async (who, method, path, body) => {
  const headers = { 'Content-Type': 'application/json', 'X-Kanti-Grades': 'history' }
  if (who) {
    headers.Authorization = `Bearer ${who.token}`
    headers[who.guest ? 'X-Kanti-Guest' : 'X-FaNotes-Account'] = who.accountId
  }
  const response = await fetch(`${env.base}/api/v1/${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : {} }
}
const school = (who, method, path, body) => call(who, method, `schulnetz${path}`, body)

const account = async () => {
  const authKey = randomBytes(32).toString('base64')
  const registered = await call(null, 'POST', 'sync/register', {
    email: `kept-${randomBytes(6).toString('hex')}@example.test`,
    authKey,
    kdf: { algorithm: 'pbkdf2-sha256', iterations: 600000, salt: randomBytes(16).toString('base64') },
    vaultKeyWrap: { iv: randomBytes(12).toString('base64'), data: randomBytes(48).toString('base64') },
    device: { name: 'Test', platform: 'android' },
  })
  assert.equal(registered.status, 201)
  return { accountId: registered.body.accountId, token: registered.body.token, authKey }
}
const guest = async () => ({ ...(await env.runtime.createGuest(`198.51.100.${Math.floor(Math.random() * 250)}`)), guest: true })

const link = async (who, baseUrl = SCHOOL) => {
  const linked = await school(who, 'PUT', '/link', { baseUrl, deviceId: DEVICE, refreshToken: TOKEN })
  assert.equal(linked.status, 200)
}
let clock = Date.parse('2026-11-01T08:00:00.000Z')
const upload = async (who, grades, extra = {}) => {
  clock += 60_000
  const sent = await school(who, 'PUT', '/snapshot', { fetchedAt: new Date(clock).toISOString(), gradesReadComplete: true, grades, events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], startMessages: [], ...extra })
  assert.equal(sent.status, 200)
  return sent.body
}
/** A connected school whose teacher changed one grade and deleted another. */
const connected = async (who, baseUrl = SCHOOL) => {
  await link(who, baseUrl)
  await upload(who, FIRST)
  await upload(who, CHANGED)
}
const disconnect = async (who, query = '?history=keep') => {
  const gone = await school(who, 'DELETE', `/link${query}`)
  assert.equal(gone.status, 200)
}
const dirOf = (who) => join(env.root, 'accounts', who.accountId)
const filesOf = async (who) => readdir(dirOf(who)).catch(() => [])
const historyFile = async (who) => JSON.parse(await readFile(join(dirOf(who), 'grade-history.json'), 'utf8'))
const liveHistory = async (who) => (await school(who, 'GET', '/snapshot')).body.gradeHistory || []
const keptGrades = async (who) => (await school(who, 'GET', '/grade-history')).body.tracks
const summary = (tracks) => tracks.map((track) => `${track.title} ${track.versions.map((version) => version.mark).join('>')}${track.removedAt ? ' deleted' : ''}`).sort()

test('an app that does not ask gets everything deleted, as before', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who, '')
  assert.deepEqual(await filesOf(who), [])
  assert.deepEqual(await keptGrades(who), [])
})

test('asked to keep it, only the changed and deleted grades stay', async () => {
  const who = await account()
  await connected(who)
  assert.equal((await school(who, 'GET', '/status')).body.keepsGradeHistory, true)
  await disconnect(who)
  assert.deepEqual(await filesOf(who), ['grade-history.json'])
  const stored = await historyFile(who)
  assert.deepEqual(stored.tracks, [])
  assert.deepEqual(stored.kept.map((item) => item.baseUrl), [SCHOOL])
  assert.deepEqual(summary(stored.kept[0].tracks), ['Kurztest 3 deleted', 'Probe 5>5.5'])
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
  assert.equal((await school(who, 'GET', '/status')).body.linked, false)
  assert.deepEqual(await liveHistory(who), [])
  // Disconnecting again, still asking, loses nothing; an older app doing it deletes the rest.
  await disconnect(who)
  assert.equal((await keptGrades(who)).length, 2)
  await disconnect(who, '')
  assert.deepEqual(await filesOf(who), [])
})

test('reconnecting the same school continues the history, with no false entry and no notification', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  env.pushes.length = 0
  await link(who)
  assert.equal((await upload(who, CHANGED)).changes, 0)
  assert.equal((await upload(who, CHANGED)).changes, 0)
  const history = await liveHistory(who)
  assert.deepEqual(summary(history), ['Kurztest 3 deleted', 'Probe 5>5.5', 'Vortrag 4'])
  assert.equal(new Set(history.map((track) => track.id)).size, history.length)
  assert.equal((await historyFile(who)).kept, undefined)
  assert.equal(env.pushes.length, 0)
})

test('a grade changed while disconnected adds one version, a deleted one that returns loses its mark', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  await link(who)
  await upload(who, [grade('p9', 'Probe', 6), grade('r9', 'Kurztest', 3, '2026-10-05')])
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3', 'Probe 5>5.5>6'])
})

test('a new semester after reconnecting marks no kept grade as deleted', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  await link(who)
  const next = [grade('s', 'Semesterprobe', 4.5, '2027-02-20')]
  await upload(who, next)
  await upload(who, next)
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3 deleted', 'Semesterprobe 4.5'])
  // The changed grade of last semester is still kept, not marked, and comes back with the next disconnect.
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
  await disconnect(who)
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})

test('another school is never matched against the kept grades', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  await link(who, OTHER)
  await upload(who, [grade('p', 'Probe', 2)])
  await upload(who, [grade('p', 'Probe', 2.5)])
  assert.deepEqual(summary(await liveHistory(who)), ['Probe 2>2.5'])
  assert.deepEqual(summary((await historyFile(who)).kept[0].tracks), ['Kurztest 3 deleted', 'Probe 5>5.5'])
  await disconnect(who)
  const stored = await historyFile(who)
  assert.deepEqual(stored.kept.map((item) => [item.baseUrl, summary(item.tracks)]), [[SCHOOL, ['Kurztest 3 deleted', 'Probe 5>5.5']], [OTHER, ['Probe 2>2.5']]])
})

test('changing the school without disconnecting sets the old history aside', async () => {
  const who = await account()
  await connected(who)
  await link(who, OTHER)
  assert.deepEqual(await liveHistory(who), [])
  await upload(who, [grade('z', 'Aufsatz', 4)])
  assert.deepEqual(summary(await liveHistory(who)), ['Aufsatz 4'])
  assert.deepEqual(summary((await historyFile(who)).kept[0].tracks), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})

test('a history file of an older server, without a school, keeps working', async () => {
  const who = await account()
  await connected(who)
  const file = join(dirOf(who), 'grade-history.json')
  const { version, tracks } = await historyFile(who)
  await writeFile(file, JSON.stringify({ version, tracks }))
  await link(who, OTHER)
  assert.deepEqual((await historyFile(who)).kept.map((item) => item.baseUrl), [SCHOOL])
  await writeFile(file, JSON.stringify({ version, tracks }))
  await link(who)
  await writeFile(file, JSON.stringify({ version, tracks }))
  await disconnect(who)
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})

test('a hidden grade never shows its value again, until it is revealed after reconnecting', async () => {
  const who = await account()
  await link(who)
  await upload(who, FIRST)
  await upload(who, CHANGED)
  const probe = gradeTargetId(grade('p', 'Probe', 5.5))
  const test3 = gradeTargetId(grade('r', 'Kurztest', 3, '2026-10-05'))
  await school(who, 'PUT', '/reveals', { hidden: [probe, test3] })
  await disconnect(who, '?history=keep&hidden=1')
  assert.deepEqual(await filesOf(who), ['grade-history.json'])
  const marks = async (tracks) => tracks.flatMap((track) => track.versions.map((version) => version.mark))
  const kept = await keptGrades(who)
  assert.deepEqual(await marks(kept), [null, null, null])
  assert.ok(kept.every((track) => track.hidden === true && track.sealed === undefined && !/:(3|5|5\.5)\b/.test(track.gradeId)))
  await link(who)
  await upload(who, CHANGED)
  assert.deepEqual(await marks(await liveHistory(who)).then((list) => list.filter((mark) => mark !== 4)), [null, null, null])
  assert.deepEqual((await school(who, 'GET', '/reveals')).body.hidden.sort(), [probe, test3].sort())
  await school(who, 'PUT', '/reveals', { revealed: [probe] })
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest  deleted', 'Probe 5>5.5', 'Vortrag 4'])
  // Revealed now, so a later disconnect keeps the value readable; the other one stays sealed.
  await disconnect(who, '?history=keep&hidden=1')
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest  deleted', 'Probe 5>5.5'])
})

test('without hidden grades on, a disconnect seals nothing', async () => {
  const who = await account()
  await connected(who)
  await school(who, 'PUT', '/reveals', { hidden: [gradeTargetId(grade('p', 'Probe', 5.5))] })
  await disconnect(who)
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})

test('hidden grades switched on in the account settings seal without the app saying so', async () => {
  const who = await account()
  await connected(who)
  await school(who, 'PUT', '/settings', { guessGrades: true })
  await school(who, 'PUT', '/reveals', { hidden: [gradeTargetId(grade('p', 'Probe', 5.5))] })
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe >'])
  await disconnect(who)
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe >'])
})

test('deleting the history alone, connected or not', async () => {
  const who = await account()
  await connected(who)
  assert.equal((await school(who, 'DELETE', '/grade-history')).status, 200)
  assert.deepEqual(await liveHistory(who), [])
  assert.equal((await school(who, 'GET', '/status')).body.linked, true)
  await upload(who, CHANGED)
  assert.deepEqual(summary(await liveHistory(who)), ['Probe 5.5', 'Vortrag 4'])
  await upload(who, [grade('p', 'Probe', 6), grade('q', 'Vortrag', 4)])
  await disconnect(who)
  assert.equal((await school(who, 'DELETE', '/grade-history')).status, 200)
  assert.deepEqual(await filesOf(who), [])
  assert.deepEqual(await keptGrades(who), [])
})

test('deleting the account removes the kept history, also when an earlier step fails', async () => {
  for (const fail of [false, true]) {
    const who = await account()
    await connected(who)
    await disconnect(who)
    assert.deepEqual(await filesOf(who), ['grade-history.json'])
    env.profiles.fail = fail
    try {
      const deleted = await call(who, 'DELETE', 'sync/account', { authKey: who.authKey })
      assert.equal(deleted.status < 300, !fail)
    } finally {
      env.profiles.fail = false
    }
    await assert.rejects(readdir(dirOf(who)))
  }
})

test('the start-up clean-up keeps a disconnected account and removes a deleted one', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  assert.equal((await env.runtime.pollAccount(who.accountId)).skipped, true)
  assert.deepEqual(await filesOf(who), ['grade-history.json'])
  await rm(join(syncDir, 'accounts', who.accountId), { recursive: true, force: true })
  await env.runtime.pollAccount(who.accountId)
  await assert.rejects(readdir(dirOf(who)))
})

test('the kept history belongs to the account, not to the school sign-in', async () => {
  const first = await account()
  const second = await account()
  await connected(first)
  await disconnect(first)
  await link(second)
  assert.deepEqual(await keptGrades(second), [])
  assert.deepEqual(await liveHistory(second), [])
})

test('a guest never keeps a history', async () => {
  const who = await guest()
  await connected(who)
  assert.equal((await school(who, 'GET', '/status')).body.keepsGradeHistory, undefined)
  await disconnect(who)
  assert.deepEqual(await filesOf(who), ['guest.json'])
  assert.equal((await school(who, 'GET', '/grade-history')).status, 403)
  assert.equal((await school(who, 'DELETE', '/grade-history')).status, 403)
})

test('TAM history is never kept, and ending a TAM share leaves the other school’s history', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  const linked = await school(who, 'PUT', '/link', { mode: 'device', provider: 'tam', baseUrl: TAM, deviceId: DEVICE })
  assert.equal(linked.status, 200)
  await upload(who, [grade('t', 'Bio', 4)])
  await upload(who, [grade('t', 'Bio', 5)])
  await disconnect(who, '?history=earlier')
  assert.deepEqual((await historyFile(who)).kept.map((item) => item.baseUrl), [SCHOOL])
})

test('ending a share with earlier keeps nothing of the school being disconnected', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who, '?history=earlier')
  assert.deepEqual(await filesOf(who), [])
})

test('a disconnect that adds nothing keeps an earlier school’s grades and deletes this school’s changes', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  await connected(who, OTHER)
  await disconnect(who, '?history=earlier')
  assert.deepEqual(await filesOf(who), ['grade-history.json'])
  const stored = await historyFile(who)
  assert.deepEqual(stored.tracks, [])
  assert.deepEqual(stored.kept.map((item) => item.baseUrl), [SCHOOL])
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
  assert.equal((await school(who, 'GET', '/status')).body.linked, false)
})

// The same course, date and title at two schools give the same reveal id (no school in gradeTargetId).
const PROBE = gradeTargetId(grade('p', 'Probe', 5.5))
const guessing = async (who) => { await school(who, 'PUT', '/settings', { guessGrades: true }) }
const reveal = async (who, ...hidden) => school(who, 'PUT', '/reveals', { hidden, revealed: hidden })
/** School A, with Probe changed and still hidden. */
const hiddenAtA = async () => {
  const who = await account()
  await connected(who)
  await guessing(who)
  await school(who, 'PUT', '/reveals', { hidden: [PROBE] })
  return who
}
const probeLines = async (who) => summary(await keptGrades(who)).filter((line) => line.startsWith('Probe'))

test('a reveal at another school never shows a kept hidden grade, also after disconnecting again', async () => {
  const who = await hiddenAtA()
  await disconnect(who)
  await link(who, OTHER)
  await upload(who, FIRST)
  await reveal(who, PROBE)
  assert.deepEqual(await probeLines(who), ['Probe >'])
  await upload(who, CHANGED)
  await disconnect(who)
  const stored = await historyFile(who)
  assert.ok(stored.kept.find((item) => item.baseUrl === SCHOOL).tracks.find((track) => track.title === 'Probe').sealed.length)
  assert.deepEqual(await probeLines(who), ['Probe 5>5.5', 'Probe >'])
})

test('switching the school without disconnecting seals the old hidden grades and forgets its reveals', async () => {
  const who = await hiddenAtA()
  // Revealed at A: must not count at B. Vortrag changes so it has a history too.
  const vortrag = gradeTargetId(grade('q', 'Vortrag', 4))
  await reveal(who, vortrag)
  await link(who, OTHER)
  const ledger = (await school(who, 'GET', '/reveals')).body
  assert.deepEqual(ledger.revealed, [])
  assert.deepEqual(ledger.hidden, [PROBE])
  await upload(who, FIRST)
  await reveal(who, PROBE)
  assert.deepEqual(await probeLines(who), ['Probe >'])
  // And the reverse: revealed at B, then back at A.
  await link(who, SCHOOL)
  assert.deepEqual((await school(who, 'GET', '/reveals')).body.revealed, [])
  assert.deepEqual(await probeLines(who), ['Probe >'])
  await reveal(who, PROBE)
  assert.deepEqual(await probeLines(who), ['Probe 5>5.5'])
})

test('the first read after a switch matches nothing of the old school’s list', async () => {
  const who = await account()
  await connected(who)
  await link(who, OTHER)
  await upload(who, [grade('p', 'Probe', 3)])
  assert.deepEqual(summary(await liveHistory(who)), ['Probe 3'])
  assert.equal((await historyFile(who)).switched, undefined)
})

test('adopting a guest of another school does not take over its reveals, nor lend it the account’s', async () => {
  const who = await hiddenAtA()
  await disconnect(who)
  await connected(who, OTHER)
  const other = await guest()
  await connected(other, SCHOOL.replace('aksa', 'aksc'))
  await guessing(other)
  await reveal(other, PROBE)
  await adopt(who, other)
  assert.deepEqual((await school(who, 'GET', '/reveals')).body.revealed, [])
  assert.ok((await probeLines(who)).includes('Probe >'))
})

/** Every file of the school connection is gone, whatever the history code did. */
const assertSignInGone = async (who) => {
  const left = await filesOf(who)
  assert.deepEqual(left.filter((name) => name !== 'grade-history.json'), [])
  assert.equal((await school(who, 'GET', '/status')).body.linked, false)
  return left
}
const broken = JSON.stringify({ baseUrl: 42, settings: 'no' })
/** A history that cannot be read or replaced: a folder where the file belongs. */
const wreck = async (who) => {
  await rm(join(dirOf(who), 'grade-history.json'), { force: true, recursive: true })
  await mkdir(join(dirOf(who), 'grade-history.json', 'x'), { recursive: true })
}

test('a disconnect with a broken link.json still removes the sign-in, and the unsealable history', async () => {
  const who = await account()
  await connected(who)
  await writeFile(join(dirOf(who), 'link.json'), broken)
  await disconnect(who)
  assert.deepEqual(await assertSignInGone(who), [])
})

test('a disconnect with a broken reveal ledger removes the sign-in and seals every mark', async () => {
  const who = await account()
  await connected(who)
  await writeFile(join(dirOf(who), 'reveals.json'), broken)
  await disconnect(who)
  assert.deepEqual(await assertSignInGone(who), ['grade-history.json'])
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest  deleted', 'Probe >'])
})

test('a disconnect with an unreadable history file or a failing write removes everything', async (t) => {
  const unreadable = await account()
  await connected(unreadable)
  await wreck(unreadable)
  await disconnect(unreadable)
  assert.deepEqual(await filesOf(unreadable), [])

  const unwritable = await account()
  await connected(unwritable)
  const rename = fsp.rename
  let refused = 0
  t.mock.method(fsp, 'rename', async (from, to) => {
    if (to !== join(dirOf(unwritable), 'grade-history.json')) return rename(from, to)
    refused += 1
    throw Object.assign(new Error('disk full'), { code: 'ENOSPC' })
  })
  await disconnect(unwritable)
  assert.equal(refused, 1)
  assert.deepEqual(await filesOf(unwritable), [])
})

test('a second disconnect finishes one that stopped half way', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  // As if it had stopped after the history was written and link.json removed.
  await writeFile(join(dirOf(who), 'snapshot.json'), '{}')
  await disconnect(who)
  assert.deepEqual(await filesOf(who), ['grade-history.json'])
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})

test('a broken history never blocks linking, adopting, detaching or an upload', async () => {
  const who = await account()
  await connected(who)
  await wreck(who)
  await link(who, OTHER)
  await upload(who, FIRST)

  const other = await guest()
  await connected(other, OTHER)
  await wreck(other)
  await adopt(who, other)

  await wreck(who)
  const target = await guest()
  const detached = await school(who, 'POST', '/detach', { guestAccountId: target.accountId, guestToken: target.token })
  assert.equal(detached.status, 200)

  const signingIn = await account()
  await connected(signingIn)
  await disconnect(signingIn)
  const holding = await guest()
  await connected(holding, OTHER)
  await writeFile(join(dirOf(holding), 'reveals.json'), broken)
  await adopt(signingIn, holding)
  assert.deepEqual(summary(await keptGrades(signingIn)).filter((line) => line.includes('deleted')).length >= 1, true)
})

test('adopting a guest that has no grades keeps what the account kept', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  const other = await guest()
  await link(other, OTHER)
  await writeFile(join(dirOf(other), 'grade-history.json'), JSON.stringify({ version: 1, tracks: [], switched: true }))
  await adopt(who, other)
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})

test('the scheduler keeps a disconnected history while the account exists and removes it afterwards', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  // Its own root, so the rounds read this account only.
  const root = await mkdtemp(join(tmpdir(), 'grade-kept-tick-'))
  await cp(dirOf(who), join(root, 'accounts', who.accountId), { recursive: true })
  let at = Date.parse('2030-01-01T00:00:00.000Z')
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, pruneOrphans: true, spacingMs: 0, now: () => new Date(at), log: () => {}, fetch: async () => { throw new Error('no network in tests') } })
  const rounds = async () => {
    for (let round = 0; round < 3; round += 1) {
      await runtime.scheduler.tick()
      at += 24 * 3_600_000
    }
  }
  const files = () => readdir(join(root, 'accounts', who.accountId)).catch(() => null)
  try {
    await rounds()
    assert.deepEqual(await files(), ['grade-history.json'])
    // The deletion hook did not reach the files: the account is gone, the folder is not.
    await rm(join(syncDir, 'accounts', who.accountId), { recursive: true, force: true })
    await rounds()
    assert.equal(await files(), null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

const adopt = async (who, from) => {
  const adopted = await school(who, 'POST', '/adopt', { guestAccountId: from.accountId, guestToken: from.token })
  assert.equal(adopted.status, 200)
}

test('adopting a guest of the same school merges both histories without a double', async () => {
  const who = await account()
  await connected(who)
  const other = await guest()
  await link(other)
  await upload(other, FIRST)
  await upload(other, [...CHANGED, grade('n', 'Neu', 4.5)])
  await upload(other, [grade('p', 'Probe', 5.5), grade('q', 'Vortrag', 4.25), grade('n', 'Neu', 4.5)])
  await adopt(who, other)
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3 deleted', 'Neu 4.5', 'Probe 5>5.5', 'Vortrag 4>4.25'])
})

test('signing out and in again (detach, then adopt) doubles nothing', async () => {
  const who = await account()
  await connected(who)
  const device = await guest()
  assert.equal((await school(who, 'POST', '/detach', { guestAccountId: device.accountId, guestToken: device.token })).status, 200)
  await adopt(who, device)
  const history = await liveHistory(who)
  assert.deepEqual(summary(history), ['Kurztest 3 deleted', 'Probe 5>5.5', 'Vortrag 4'])
  assert.equal((await historyFile(who)).kept, undefined)
})

test('a guest copy never holds what the account set aside', async () => {
  const who = await account()
  await connected(who)
  await link(who, OTHER)
  await upload(who, [grade('z', 'Aufsatz', 4)])
  const device = await guest()
  await school(who, 'POST', '/detach', { guestAccountId: device.accountId, guestToken: device.token })
  assert.equal((await historyFile(device)).kept, undefined)
})

test('adopting a guest of another school keeps both apart and drops no change', async () => {
  const who = await account()
  await connected(who)
  const other = await guest()
  await link(other, OTHER)
  await upload(other, [grade('p', 'Probe', 2)])
  await upload(other, [grade('p', 'Probe', 2.5)])
  await adopt(who, other)
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3 deleted', 'Probe 5>5.5', 'Vortrag 4'])
  const stored = await historyFile(who)
  assert.deepEqual(stored.kept.map((item) => [item.baseUrl, summary(item.tracks)]), [[OTHER, ['Probe 2>2.5']]])
})

test('a disconnected account that adopts a guest of the same school continues its history', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  const other = await guest()
  await link(other)
  await upload(other, CHANGED)
  await adopt(who, other)
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3 deleted', 'Probe 5>5.5', 'Vortrag 4'])
  assert.equal((await historyFile(who)).kept, undefined)
})

test('a hidden grade of the adopted guest stays hidden', async () => {
  const who = await account()
  const other = await guest()
  await connected(other, OTHER)
  await school(other, 'PUT', '/settings', { guessGrades: true })
  await school(other, 'PUT', '/reveals', { hidden: [gradeTargetId(grade('p', 'Probe', 5.5))] })
  await connected(who)
  await adopt(who, other)
  const stored = await historyFile(who)
  assert.ok(stored.kept[0].tracks.find((track) => track.title === 'Probe').sealed.length)
  assert.deepEqual(summary(await keptGrades(who)).filter((line) => line.startsWith('Probe >')), ['Probe >'])
})

test('a read that was not taken over does not move another school’s grades into the new one', () => {
  const at = '2026-11-20T08:00:00.000Z'
  const file = recordSchoolGrades({ baseUrl: '', tracks: [], kept: [] }, SCHOOL, [], FIRST, { at, trusted: true }).file
  assert.equal(recordSchoolGrades(file, OTHER, FIRST, FIRST, { at, trusted: false }).file, file)
})

test('two same-named grades are not joined by name alone', () => {
  const track = (id, mark, seenAt) => ({ id, courseId: 'c', course: 'C', title: 'Test', date: '2026-10-01', firstSeenAt: seenAt, versions: [{ mark, weight: 1, title: 'Test', date: '2026-10-01', seenAt }] })
  const merged = mergeGradeHistories([track('g1', 5, '2026-10-02'), track('g2', 4, '2026-10-02')], [track('g1', 3, '2026-10-03')])
  assert.equal(merged.unmatched.length, 1)
  assert.deepEqual(merged.tracks.map((item) => item.versions.length), [1, 1])
})
