// Changed and deleted grades stay in a FaNotes account after its school is disconnected, when the app asks for it.
// The real sync API and Schulnetz runtime over HTTP; synthetic accounts and grades only.
import assert from 'node:assert/strict'
import { AsyncResource } from 'node:async_hooks'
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
const { createKantiWebApi, createKantiWebAppRoutes, createKantiWebStore } = await import('./kanti-web-api.mjs')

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

/** Runs [action] while the server is about to read [file] of [who], and lets it finish first when nothing holds it back. */
const duringRead = (t, who, file, action) => {
  const read = fsp.readFile
  const state = { running: null }
  t.mock.method(fsp, 'readFile', async (path, ...rest) => {
    if (!state.running && path === join(dirOf(who), file)) {
      state.running = action()
      await Promise.race([state.running, new Promise((done) => setTimeout(done, 400))])
    }
    return read(path, ...rest)
  })
  return state
}

test('a read of the kept grades that overlaps a disconnect never sends a hidden mark', async (t) => {
  const who = await hiddenAtA()
  const state = duringRead(t, who, 'link.json', () => disconnect(who, '?history=keep&hidden=1'))
  const read = await keptGrades(who)
  await state.running
  assert.deepEqual(summary(read).filter((line) => line.startsWith('Probe')), ['Probe >'])
  assert.deepEqual(await probeLines(who), ['Probe >'])
})

/** Kanti+ im Browser on its own runtime: a guest with a hidden mark, paired. */
const browserOfHiddenGrade = async () => {
  const root = await mkdtemp(join(tmpdir(), 'grade-kept-web-'))
  const host = 'schulnetz.fasrv.ch'
  const store = createKantiWebStore({ root })
  const runtime = createSchulnetzRuntime({ root, key: randomBytes(32), autostart: false, log: () => {}, fetch: async () => { throw new Error('no network in tests') }, web: createKantiWebAppRoutes(store) })
  const web = createKantiWebApi({ store, access: runtime.webAccess, hosts: [host], log: () => {} })
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost')
    if (await runtime.handle(request, response, url)) return
    if (await web.handle(request, response, url)) return
    response.writeHead(404).end('{}')
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}`
  const created = await (await fetch(`${base}/api/v1/schulnetz/guest`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json()
  const app = async (method, path, body) => {
    const response = await fetch(`${base}/api/v1/schulnetz${path}`, { method, headers: { 'X-Kanti-Guest': created.accountId, Authorization: `Bearer ${created.token}`, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    return { status: response.status, body: await response.json() }
  }
  const jar = new Map()
  let csrf = ''
  const browse = async (method, path, body) => {
    const headers = { 'X-Forwarded-Host': host, Cookie: [...jar].map(([name, value]) => `${name}=${value}`).join('; ') }
    if (method !== 'GET') Object.assign(headers, { Origin: `https://${host}`, 'Content-Type': 'application/json', 'X-Kanti-CSRF': csrf })
    const response = await fetch(`${base}/api/v1/kanti-web${path}`, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body || {}) })
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';')[0]
      jar.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1))
    }
    return { status: response.status, body: await response.json() }
  }
  assert.equal((await app('PUT', '/link', { mode: 'web', baseUrl: SCHOOL, deviceId: DEVICE, userAgent: 'Test', ssoCookies: { 'login.microsoftonline.com': 'ESTSAUTHPERSISTENT=synthetic-cookie-value' }, guessGrades: true })).status, 200)
  const uploaded = { fetchedAt: '2026-11-10T08:00:00.000Z', gradesReadComplete: true, grades: [grade('p', 'Probe', 5.5)], events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], startMessages: [] }
  assert.equal((await app('PUT', '/snapshot', uploaded)).status, 200)
  assert.equal((await app('PUT', '/settings', { guessGrades: true })).status, 200)
  assert.equal((await app('PUT', '/reveals', { hidden: [PROBE] })).status, 200)
  const started = await browse('POST', '/pair')
  assert.equal((await app('POST', '/web-pair', { code: started.body.code, connectionId: 'c0', label: 'Schule', provider: 'schulnetz', finish: true })).status, 200)
  await browse('GET', '/pair')
  const session = await browse('GET', '/session')
  csrf = session.body.csrf
  const close = async () => { await new Promise((done) => server.close(done)); await rm(root, { recursive: true, force: true }) }
  return { browse, app, runtime, token: created.token, dir: join(root, 'accounts', created.accountId), accountId: created.accountId, connection: session.body.connections[0].id, close }
}

test('a browser read that overlaps a disconnect never gets a hidden mark', async (t) => {
  const env = await browserOfHiddenGrade()
  try {
    const marks = async () => (await env.browse('GET', `/connections/${env.connection}/snapshot`)).body.grades.map((item) => item.mark)
    assert.deepEqual(await marks(), [null])
    const read = fsp.readFile
    let running = null
    t.mock.method(fsp, 'readFile', async (path, ...rest) => {
      // The link is read for the hide setting; the disconnect gets in before that.
      if (!running && path === join(env.dir, 'link.json')) {
        running = env.app('DELETE', '/link')
        await Promise.race([running, new Promise((done) => setTimeout(done, 400))])
      }
      return read(path, ...rest)
    })
    const seen = await marks()
    assert.ok(running)
    assert.equal((await running).status, 200)
    assert.equal(seen.includes(5.5), false)
  } finally { await env.close() }
})

/** A paired browser reads while [remove] takes the guest's folder away, just before the hide setting is read. */
const readWhileRemoved = async (t, remove) => {
  const env = await browserOfHiddenGrade()
  try {
    const marks = async () => (await env.browse('GET', `/connections/${env.connection}/snapshot`)).body.grades?.map((item) => item.mark) || []
    assert.deepEqual(await marks(), [null])
    const read = fsp.readFile
    let running = null
    // Its own request, not part of the read it interrupts (which the lock would let straight through).
    const elsewhere = AsyncResource.bind(() => remove(env))
    t.mock.method(fsp, 'readFile', async (path, ...rest) => {
      if (!running && path === join(env.dir, 'link.json')) {
        running = elsewhere()
        await Promise.race([running, new Promise((done) => setTimeout(done, 400))])
      }
      return read(path, ...rest)
    })
    const seen = await marks()
    assert.ok(running)
    await running
    assert.equal(seen.includes(5.5), false)
  } finally { await env.close() }
}

test('a browser read that overlaps an adoption of the guest never gets a hidden mark', async (t) => {
  await readWhileRemoved(t, (env) => env.runtime.adoptGuest(randomBytes(16).toString('hex'), { guestAccountId: env.accountId, guestToken: env.token }))
})

test('a browser read that overlaps the deletion of the guest never gets a hidden mark', async (t) => {
  await readWhileRemoved(t, (env) => env.app('DELETE', '/guest'))
})

test('a phone that hides marks keeps them hidden on the account it signs in to, unless the account chose later', async () => {
  const later = () => new Promise((done) => setTimeout(done, 5))
  const hiding = async (who, on) => { await later(); assert.equal((await school(who, 'PUT', '/settings', { guessGrades: on })).status, 200) }
  const adoptedSetting = async (who, from) => {
    assert.equal((await school(who, 'POST', '/adopt', { guestAccountId: from.accountId, guestToken: from.token, guessGrades: true })).status, 200)
    return (await school(who, 'GET', '/status')).body.settings.guessGrades === true
  }
  const guestThatHides = async () => { const one = await guest(); await link(one); await hiding(one, true); return one }

  const older = await account()
  await link(older)
  await hiding(older, false)
  assert.equal(await adoptedSetting(older, await guestThatHides()), true)

  const never = await account()
  await link(never)
  assert.equal(await adoptedSetting(never, await guestThatHides()), true)

  const newer = await account()
  await link(newer)
  const before = await guestThatHides()
  await hiding(newer, false)
  assert.equal(await adoptedSetting(newer, before), false)
})

for (const [name, lose] of [['damaged', (file) => writeFile(file, '{')], ['missing', (file) => rm(file)]]) {
  test(`a ${name} link.json and the same school again keeps the read, so a new grade is still announced`, async () => {
    const who = await account()
    await connected(who)
    await lose(join(dirOf(who), 'link.json'))
    await link(who)
    assert.equal((await filesOf(who)).includes('snapshot.json'), true)
    await upload(who, [...CHANGED, grade('n', 'Neu', 4.5)])
    const changes = (await school(who, 'GET', '/changes?since=0')).body.changes
    assert.equal(changes.some((change) => JSON.stringify(change).includes('Neu')), true)
    // Another school than the history names: the read goes.
    await lose(join(dirOf(who), 'link.json'))
    await link(who, OTHER)
    assert.equal((await filesOf(who)).includes('snapshot.json'), false)
  })
}

test('detaching onto a guest of another school drops its reveals, also when the account has none', async () => {
  const who = await account()
  await connected(who)
  const device = await guest()
  await connected(device, OTHER)
  assert.equal((await school(device, 'PUT', '/reveals', { revealed: [PROBE] })).status, 200)
  assert.equal((await filesOf(who)).includes('reveals.json'), false)
  assert.equal((await filesOf(device)).includes('reveals.json'), true)
  assert.equal((await school(who, 'POST', '/detach', { guestAccountId: device.accountId, guestToken: device.token })).status, 200)
  assert.equal((await filesOf(device)).includes('reveals.json'), false)
})

test('a read that names another school gets nothing of this one', async () => {
  const who = await account()
  await connected(who)
  const read = async (path, at) => (await fetch(`${env.base}/api/v1/schulnetz${path}`, { headers: { Authorization: `Bearer ${who.token}`, 'X-FaNotes-Account': who.accountId, ...(at ? { 'X-Kanti-School': at } : {}) } })).status
  for (const path of ['/snapshot', '/changes?since=0']) {
    assert.equal(await read(path, OTHER), 409, path)
    assert.equal(await read(path, `${SCHOOL}/`), 200, path)
    assert.equal(await read(path, ''), 200, path)
  }
})

test('linking says that this phone hides marks, from the first moment', async () => {
  const who = await account()
  const linked = await school(who, 'PUT', '/link', { baseUrl: SCHOOL, deviceId: DEVICE, refreshToken: TOKEN, guessGrades: true })
  assert.equal(linked.body.settings.guessGrades, true)
  // Without the flag, as before.
  await disconnect(who, '')
  assert.equal((await school(who, 'PUT', '/link', { baseUrl: SCHOOL, deviceId: DEVICE, refreshToken: TOKEN })).body.settings.guessGrades === true, false)
  // Synced settings are not overruled by a later sign-in hand-over of the same school.
  await school(who, 'PUT', '/settings', { guessGrades: false })
  const again = await school(who, 'PUT', '/link', { baseUrl: SCHOOL, deviceId: DEVICE, refreshToken: TOKEN, guessGrades: true })
  assert.equal(again.body.settings.guessGrades, false)
})

test('a school change seals what the phone reports hidden, also when the server setting is off', async () => {
  const who = await account()
  await connected(who)
  await school(who, 'PUT', '/reveals', { hidden: [PROBE] })
  assert.equal((await school(who, 'PUT', '/link', { baseUrl: OTHER, deviceId: DEVICE, refreshToken: TOKEN, guessGrades: true })).status, 200)
  assert.ok((await historyFile(who)).kept[0].tracks.find((track) => track.title === 'Probe').sealed.length)
  assert.deepEqual(await probeLines(who), ['Probe >'])
})

test('adoption seals by the flag too, and a sealed grade it brings can be revealed', async () => {
  const who = await account()
  const other = await guest()
  await connected(other, OTHER)
  await school(other, 'PUT', '/reveals', { hidden: [PROBE] })
  await connected(who)
  const adopted = await school(who, 'POST', '/adopt', { guestAccountId: other.accountId, guestToken: other.token, guessGrades: true })
  assert.equal(adopted.status, 200)
  assert.ok((await historyFile(who)).kept[0].tracks.find((track) => track.title === 'Probe').sealed.length)

  const sealedSame = await account()
  const holding = await guest()
  await connected(holding)
  await guessing(holding)
  await school(holding, 'PUT', '/reveals', { hidden: [PROBE] })
  await disconnect(holding, '')
  await link(holding)
  await upload(holding, FIRST)
  await upload(holding, CHANGED)
  const file = await historyFile(holding)
  file.tracks.find((track) => track.title === 'Probe').sealed = [PROBE]
  await writeFile(join(dirOf(holding), 'grade-history.json'), JSON.stringify(file))
  await adopt(sealedSame, holding)
  assert.ok((await school(sealedSame, 'GET', '/reveals')).body.hidden.includes(PROBE))
})

test('a kept deleted grade is not taken over by another course’s grade of the same name', async () => {
  const who = await account()
  await link(who)
  await upload(who, [grade('m', 'Probe', 5), grade('q', 'Vortrag', 4)])
  await upload(who, [grade('q', 'Vortrag', 4)])
  await disconnect(who)
  assert.deepEqual(summary(await keptGrades(who)), ['Probe 5 deleted'])
  await link(who)
  await upload(who, [grade('q', 'Vortrag', 4), { ...grade('x', 'Probe', 5), course: 'Physik', courseId: 'PH-2a', subject: 'Physik' }])
  const live = await liveHistory(who)
  assert.deepEqual(live.filter((track) => track.title === 'Probe').map((track) => `${track.course} ${track.removedAt ? 'deleted' : 'listed'}`).sort(), ['Mathematik deleted', 'Physik listed'])
})

test('an upload read from another school is refused and changes nothing', async () => {
  const who = await account()
  await connected(who, OTHER)
  const before = [await historyFile(who), await readFile(join(dirOf(who), 'snapshot.json'), 'utf8')]
  const send = (named) => fetch(`${env.base}/api/v1/schulnetz/snapshot`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${who.token}`, 'X-FaNotes-Account': who.accountId, ...(named ? { 'X-Kanti-School': named } : {}) },
    body: JSON.stringify({ fetchedAt: new Date(clock += 60_000).toISOString(), gradesReadComplete: true, grades: CHANGED, events: [], exams: [], absences: [], homework: [], messages: [], vacations: [], konto: [], startMessages: [] }),
  })
  assert.equal((await send(SCHOOL)).status, 409)
  assert.deepEqual([await historyFile(who), await readFile(join(dirOf(who), 'snapshot.json'), 'utf8')], before)
  assert.equal((await send(`${OTHER.toUpperCase().replace('HTTPS://WWW.SCHULNETZ-AG.CH', 'https://www.schulnetz-ag.ch')}/index.php`)).status, 200)
  assert.equal((await send('')).status, 200)
})

test('a new school starts without the old read, and says nothing about it', async () => {
  const who = await account()
  await link(who)
  assert.equal((await school(who, 'PUT', '/push-token', { token: `synthetic-push-token-${'x'.repeat(40)}` })).status, 200)
  await upload(who, FIRST)
  await upload(who, CHANGED)
  await link(who, OTHER)
  assert.deepEqual((await filesOf(who)).filter((name) => name === 'snapshot.json' || name === 'changes.jsonl'), [])
  const sent = env.pushes.length
  await upload(who, [grade('n', 'Neu', 4.5)])
  assert.equal(env.pushes.length, sent)
  assert.deepEqual((await school(who, 'GET', '/changes?since=0')).body.changes, [])
  assert.deepEqual(summary(await liveHistory(who)), ['Neu 4.5'])
})

test('a snapshot left by a stopped disconnect is not compared with the next school', async () => {
  const who = await account()
  await connected(who)
  const left = await readFile(join(dirOf(who), 'snapshot.json'), 'utf8')
  await disconnect(who)
  await writeFile(join(dirOf(who), 'snapshot.json'), left)
  await link(who, OTHER)
  await upload(who, [], { gradesReadComplete: false })
  await upload(who, [grade('n', 'Neu', 4.5)])
  assert.deepEqual(summary(await liveHistory(who)), ['Neu 4.5'])
})

test('a guest that switched school before signing in does not mix the two', async () => {
  const who = await account()
  const other = await guest()
  await connected(other)
  await link(other, OTHER)
  await adopt(who, other)
  await upload(who, [], { gradesReadComplete: false })
  await upload(who, [grade('n', 'Neu', 4.5)])
  assert.deepEqual(summary(await liveHistory(who)), ['Neu 4.5'])
})

test('a disconnect removes the school data first, then the sign-in, then the reveal ledger', async (t) => {
  const who = await hiddenAtA()
  const rm = fsp.rm
  const gone = []
  let refuse = 'snapshot.json'
  t.mock.method(fsp, 'rm', async (path, ...rest) => {
    const name = path.startsWith(`${dirOf(who)}/`) ? path.slice(dirOf(who).length + 1) : ''
    if (name && name === refuse) throw Object.assign(new Error('busy'), { code: 'EBUSY' })
    if (name) gone.push(name)
    return rm(path, ...rest)
  })
  // One file that stays keeps neither the sign-in nor the others, and the request says it failed.
  assert.equal((await school(who, 'DELETE', '/link?history=keep')).status, 500)
  assert.deepEqual((await filesOf(who)).sort(), ['grade-history.json', 'reveals.json', 'snapshot.json'])
  refuse = ''
  gone.length = 0
  await disconnect(who)
  assert.deepEqual(await filesOf(who), ['grade-history.json'])

  const next = await hiddenAtA()
  const order = []
  t.mock.method(fsp, 'rm', async (path, ...rest) => {
    if (path.startsWith(`${dirOf(next)}/`)) order.push(path.slice(dirOf(next).length + 1))
    return rm(path, ...rest)
  })
  await disconnect(next, '')
  assert.ok(order.indexOf('snapshot.json') < order.indexOf('link.json'))
  assert.ok(order.indexOf('changes.jsonl') < order.indexOf('link.json'))
  assert.ok(order.indexOf('link.json') < order.indexOf('reveals.json'))
  assert.deepEqual(await filesOf(next), [])
})

test('a mark set back while signed out stays one change and one change back', () => {
  const version = (mark, seenAt) => ({ mark, weight: 1, title: 'Test', date: '2026-10-01', seenAt })
  const track = (...versions) => [{ id: 'g1', courseId: 'c', course: 'C', title: 'Test', date: '2026-10-01', firstSeenAt: versions[0].seenAt, versions }]
  const short = track(version(5, '2026-10-02'), version(6, '2026-10-03'))
  const long = track(version(5, '2026-10-02'), version(6, '2026-10-03'), version(5, '2026-10-04'))
  for (const [base, incoming] of [[short, long], [long, short]]) {
    assert.deepEqual(mergeGradeHistories(base, incoming).tracks[0].versions.map((item) => item.mark), [5, 6, 5])
  }
})

test('a guest’s disconnect with a folder in place of its history still removes everything', async () => {
  const who = await guest()
  await connected(who)
  await school(who, 'PUT', '/reveals', { hidden: [PROBE] })
  await wreck(who)
  await disconnect(who, '')
  assert.deepEqual((await filesOf(who)).filter((name) => name !== 'guest.json'), [])
})

test('the same school written another way is the same school', async () => {
  const who = await account()
  await connected(who)
  await disconnect(who)
  await link(who, 'https://www.schulnetz-ag.ch//AKSA')
  await upload(who, CHANGED)
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3 deleted', 'Probe 5>5.5', 'Vortrag 4'])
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

test('a new semester: nothing is called deleted or announced as gone, and only changed and deleted grades outlive a disconnect', async () => {
  const who = await account()
  await connected(who)
  const before = (await school(who, 'GET', '/changes?since=0')).body.changes
  // Schulnetz empties the list, then the first grade of the new semester arrives.
  await upload(who, [])
  await upload(who, [grade('n', 'Neustart', 5, '2027-02-22')])
  assert.deepEqual(summary(await liveHistory(who)), ['Kurztest 3 deleted', 'Neustart 5', 'Probe 5>5.5', 'Vortrag 4'])
  const added = (await school(who, 'GET', '/changes?since=0')).body.changes.filter((change) => !before.some((old) => old.id === change.id))
  assert.deepEqual(added.map((change) => [change.title, change.body.includes('Neustart')]), [['Neue Note', true]])
  await disconnect(who)
  assert.deepEqual(summary(await keptGrades(who)), ['Kurztest 3 deleted', 'Probe 5>5.5'])
})
