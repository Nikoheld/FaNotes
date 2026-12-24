// Live co-editing of editable link shares (share-live.mjs through share-api.mjs): migration of a share made
// before live editing, two people typing at once, long polls, editor tokens, older clients' POST /edit,
// size caps, restart persistence and stopping. Temp directories and synthetic notes only.
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import * as Y from './vendor/yjs.mjs'

// These tests check the strict owner-key mode (the server default is the transition mode for older apps).
process.env.FANOTES_SHARE_KEYLESS_WRITES = '0'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-live-'))
const shareDir = join(scratch, 'shares')
const profileDir = join(scratch, 'profiles')
mkdirSync(shareDir, { recursive: true })
mkdirSync(profileDir, { recursive: true })
process.env.FANOTES_SHARE_DIR = shareDir
process.env.FANOTES_PROFILE_DIR = profileDir
process.env.FANOTES_SHARE_LIVE_MATERIALIZE_MS = '60'
process.env.FANOTES_SHARE_LIVE_MATERIALIZE_MAX_MS = '200'
process.env.FANOTES_SHARE_LIVE_WAIT_MS = '1500'
process.env.FANOTES_SHARE_LIVE_NOTE_CHARS = '20000'
process.env.FANOTES_SHARE_LIVE_COMPACT_LINES = '5'
process.env.FANOTES_SHARE_LIVE_STATE_BYTES = '60000'
process.env.FANOTES_SHARE_LIVE_WAITERS = '3'

const { handleShareRequest, releaseShareLive } = await import('./share-api.mjs')

let server
let origin = ''
before(async () => {
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1')
    if (!(await handleShareRequest(request, response, url))) { response.writeHead(404); response.end() }
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  origin = `http://127.0.0.1:${server.address().port}`
})
after(async () => {
  releaseShareLive()
  await new Promise((resolve) => server.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
})

const api = async (method, path, body, headers = {}) => {
  const response = await fetch(`${origin}/api/v1/share/${path}`, {
    method,
    headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  return { status: response.status, body: text ? JSON.parse(text) : null }
}
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, timeout = 4000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return
    await sleep(40)
  }
  assert.fail(`timed out: ${what}`)
}

const HOTEL_START = "# À l'hôtel: faire une réservation\n\nA) Bonjour, je voudrais réserver une chambre.\nB) Pour combien de nuits ?\n"
const HOTEL_FULL = `${HOTEL_START}A) Pour trois nuits, s'il vous plaît.\nB) Très bien. Une chambre double ?\nA) Oui, avec salle de bains.\nB) C'est noté. Bonne journée !\nA) Au revoir.\n`

/** A share record as the site stored it before live editing (schema 1, revision 17, four history entries). */
const legacyRecord = (id, content = HOTEL_START) => ({
  schemaVersion: 1,
  id,
  mode: 'edit',
  kind: 'note',
  rootPath: 'Französisch/Hotel.md',
  title: "À l'hôtel: faire une réservation",
  notes: [{ path: 'Französisch/Hotel.md', title: "À l'hôtel: faire une réservation", content }],
  updatedAt: '2026-11-24T11:11:54.000Z',
  stopped: false,
  editors: [{ name: 'fabio' }],
  present: [{ name: 'fabio', clientId: 'cold', seenAt: Date.parse('2026-11-24T11:11:54.000Z') }],
  revision: 17,
  history: [13, 14, 15, 16].map((revision) => ({ revision, notes: [{ path: 'Französisch/Hotel.md', title: 'x', content: content.slice(0, 40 + revision) }] })),
})

const newId = () => Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const writeLegacy = (id, content) => writeFileSync(join(shareDir, `${id}.json`), JSON.stringify(legacyRecord(id, content)))
const PATH = 'Französisch/Hotel.md'

/** A desktop-like client: a Yjs document kept in step through the live endpoints. */
const client = async (id, name, extra = {}, path = PATH) => {
  const joined = await api('POST', `${id}/join`, { name, token: true, ...extra })
  assert.equal(joined.status, 200, JSON.stringify(joined.body))
  const token = joined.body.token
  const doc = new Y.Doc()
  const f = `client-${name}-${Math.random().toString(16).slice(2, 8)}`
  const state = await api('GET', `${id}/live/state?c=${encodeURIComponent(path)}&since=0`)
  assert.equal(state.status, 200)
  Y.applyUpdate(doc, Buffer.from(state.body.snapshot.d, 'base64'), 'remote')
  let seq = state.body.seq
  let pseq = 0
  const text = () => doc.getText('text').toString()
  const send = async (change) => {
    const vector = Y.encodeStateVector(doc)
    change(doc.getText('text'))
    const update = Y.encodeStateAsUpdate(doc, vector)
    return api('POST', `${id}/live/send`, { c: path, k: 'u', d: b64(update), f }, { 'X-FaNotes-Share-Token': token })
  }
  const poll = async () => {
    const answer = await api('GET', `${id}/live/poll?since=${seq}&p=${pseq}&f=${f}`)
    if (answer.status !== 200) return answer
    for (const event of answer.body.events) if (event.k === 'u' && event.d) Y.applyUpdate(doc, Buffer.from(event.d, 'base64'), 'remote')
    seq = answer.body.seq
    pseq = answer.body.pseq
    return answer
  }
  return { token, doc, f, text, send, poll, lineage: state.body.lineage }
}

test('a share made before live editing migrates and the owner grown text is uploaded', async () => {
  const id = newId()
  writeLegacy(id)
  const owner = await client(id, 'fabio')
  assert.equal(owner.text(), HOTEL_START, 'the document starts from the record text')
  assert.ok(existsSync(join(shareDir, `${id}.live.json`)), 'the seeded state is on disk before anyone edits')
  // The owner's local note grew to the full dialogue while nothing was uploaded: the app sends the difference.
  const sent = await owner.send((ytext) => ytext.insert(ytext.length, HOTEL_FULL.slice(HOTEL_START.length)))
  assert.equal(sent.status, 200)
  await until(async () => (await api('GET', id)).body.notes[0].content === HOTEL_FULL, 'record holds the full dialogue')
  const record = (await api('GET', id)).body
  assert.equal(record.revision, 18)
  assert.equal(record.history, undefined, 'history stays private')
  const stored = JSON.parse(readFileSync(join(shareDir, `${id}.json`), 'utf8'))
  assert.equal(stored.history.length, 4)
  assert.equal(stored.history.at(-1).revision, 17)
  assert.equal(stored.history.at(-1).notes[0].content, HOTEL_START)
  assert.ok(record.editors.every((editor) => !('tokens' in editor)), 'token hashes never leave the server')
  assert.ok(stored.editors.find((editor) => editor.name === 'fabio').tokens.length === 1)
})

test('two people typing at once in different places both survive', async () => {
  const id = newId()
  writeLegacy(id, HOTEL_FULL)
  const fabio = await client(id, 'fabio')
  const anna = await client(id, 'anna')
  // Neither has seen the other's change when sending.
  const [one, two] = await Promise.all([
    fabio.send((ytext) => ytext.insert(ytext.toString().indexOf('A) Au revoir.'), 'B) Merci, à bientôt.\n')),
    anna.send((ytext) => ytext.insert(0, '<!-- Dialog 4 -->\n')),
  ])
  assert.equal(one.status, 200)
  assert.equal(two.status, 200)
  await fabio.poll()
  await anna.poll()
  assert.equal(fabio.text(), anna.text(), 'both documents converge')
  assert.ok(fabio.text().startsWith('<!-- Dialog 4 -->\n'))
  assert.ok(fabio.text().includes('B) Merci, à bientôt.\nA) Au revoir.'))
  await until(async () => (await api('GET', id)).body.notes[0].content === fabio.text(), 'record has the merged text')
  // Same characters typed in the same place at the same moment: both stay (no lost keystrokes).
  const at = fabio.text().length
  await Promise.all([fabio.send((ytext) => ytext.insert(at, 'X')), anna.send((ytext) => ytext.insert(at, 'Y'))])
  await fabio.poll()
  await anna.poll()
  assert.equal(fabio.text(), anna.text())
  assert.ok(/XY$|YX$/u.test(fabio.text()))
})

test('a waiting poll answers within a fraction of a second, without echoing the sender', async () => {
  const id = newId()
  writeLegacy(id)
  const fabio = await client(id, 'fabio')
  const anna = await client(id, 'anna')
  const started = Date.now()
  const waiting = anna.poll()
  await sleep(100)
  await fabio.send((ytext) => ytext.insert(ytext.length, 'B) Live!\n'))
  const answer = await waiting
  assert.ok(Date.now() - started < 1000, `poll answered after ${Date.now() - started} ms`)
  assert.equal(answer.body.events.filter((event) => event.k === 'u').length, 1)
  assert.ok(anna.text().endsWith('B) Live!\n'))
  const own = await api('GET', `${id}/live/poll?since=${answer.body.seq - 1}&p=${answer.body.pseq}&f=${fabio.f}`)
  assert.equal(own.body.events.length, 0, 'the sender does not get its own update back')
  // Presence goes through the poll and carries the editor's own name only.
  const presence = (name) => b64(Buffer.from(JSON.stringify({ c: 7, s: { user: { name, color: '#123456', colorLight: '#12345633' }, cursor: null } })))
  const ok = await api('POST', `${id}/live/send`, { c: PATH, k: 'p', d: presence('fabio'), f: fabio.f }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(ok.status, 200)
  const spoof = await api('POST', `${id}/live/send`, { c: PATH, k: 'p', d: presence('anna'), f: fabio.f }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(spoof.status, 403, 'nobody shows up under another name')
  const people = await anna.poll()
  assert.deepEqual(people.body.people, ['fabio'])
  assert.equal(people.body.events.filter((event) => event.k === 'p').length, 1)
  const session = await api('GET', `${id}/session`)
  assert.ok(session.body.present.some((person) => person.name === 'fabio'), 'older clients see live editors too')
})

test('editor tokens: no token no edit, a held name stays with its holder, a verified username may join again', async () => {
  const id = newId()
  writeLegacy(id)
  const update = b64(Y.encodeStateAsUpdate(new Y.Doc()))
  assert.equal((await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: update, f: 'x' })).status, 403)
  assert.equal((await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: update, f: 'x' }, { 'X-FaNotes-Share-Token': 'a'.repeat(32) })).status, 403)
  const fabio = await client(id, 'fabio')
  const stranger = await api('POST', `${id}/join`, { name: 'fabio', token: true })
  assert.equal(stranger.status, 409)
  assert.equal(stranger.body.taken, true)
  const again = await api('POST', `${id}/join`, { name: 'fabio', token: true }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(again.status, 200)
  assert.equal(again.body.token, fabio.token, 'the same device keeps its token')
  // The owner's second device proves the FaNotes username with the profile's owner secret.
  const ownerId = 'ab'.repeat(16)
  mkdirSync(join(profileDir, 'names'), { recursive: true })
  writeFileSync(join(profileDir, 'names', 'fabio.json'), JSON.stringify({ username: 'fabio', ownerId, joinedAt: '2026-11-01T00:00:00.000Z' }))
  const wrong = await api('POST', `${id}/join`, { name: 'fabio', account: 'fabio', ownerId: 'cd'.repeat(16), token: true })
  assert.equal(wrong.status, 409)
  const second = await api('POST', `${id}/join`, { name: 'fabio', account: 'fabio', ownerId, token: true })
  assert.equal(second.status, 200)
  assert.notEqual(second.body.token, fabio.token)
  // An older client's name-only POST /edit is refused for a held name (it cannot prove it is that person).
  const legacy = await api('POST', `${id}/edit`, { name: 'fabio', clientId: 'old', baseRevision: 17, notes: [{ path: PATH, title: 't', content: 'gone' }] })
  assert.equal(legacy.status, 403)
  // A stopped share or a view-only share has no live editing.
  const viewId = newId()
  writeFileSync(join(shareDir, `${viewId}.json`), JSON.stringify({ ...legacyRecord(viewId), mode: 'live' }))
  assert.equal((await api('GET', `${viewId}/live/state?c=${encodeURIComponent(PATH)}`)).status, 409)
  assert.equal((await api('GET', `${viewId}/watch?rev=0`)).status, 400)
})

test("an older client's POST /edit reaches the live document and live text reaches its merge", async () => {
  const id = newId()
  writeLegacy(id, HOTEL_FULL)
  const fabio = await client(id, 'fabio')
  // Live text not yet in the record when the older client merges.
  await fabio.send((ytext) => ytext.insert(0, 'LIVE\n'))
  const join = await api('POST', `${id}/join`, { name: 'otto' })
  assert.equal(join.status, 200)
  assert.equal(join.body.token, undefined, 'an older client gets no token, so its name stays usable')
  const base = (await api('GET', `${id}/session`)).body
  const changed = base.notes[0].content.replace('B) Pour combien de nuits ?', 'B) Pour combien de nuits, madame ?')
  const edit = await api('POST', `${id}/edit`, { name: 'otto', clientId: 'otto-1', baseRevision: base.revision, baseNotes: base.notes, notes: [{ ...base.notes[0], content: changed }] })
  assert.equal(edit.status, 200, JSON.stringify(edit.body))
  await fabio.poll()
  assert.ok(fabio.text().startsWith('LIVE\n'), 'the live edit survived the older merge')
  assert.ok(fabio.text().includes('B) Pour combien de nuits, madame ?'), 'the older edit is in the live document')
  // A new client sending ink only (liveText) does not touch the text.
  const ink = await api('POST', `${id}/edit`, {
    name: 'fabio', clientId: 'ink', baseRevision: edit.body.revision, baseNotes: edit.body.notes, liveText: true,
    notes: [{ ...edit.body.notes[0], content: 'stale text', ink: { width: 900, height: 1273, strokes: [{ color: '#20222b', width: 3, opacity: 1, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }] } }],
  }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(ink.status, 200)
  assert.equal(ink.body.notes[0].content, fabio.text())
  assert.equal(ink.body.notes[0].ink.strokes.length, 1)
})

test('size caps, bad updates and the state after a restart', async () => {
  const id = newId()
  writeLegacy(id)
  const fabio = await client(id, 'fabio')
  for (let index = 0; index < 8; index += 1) await fabio.send((ytext) => ytext.insert(ytext.length, `Zeile ${index}\n`))
  const huge = await fabio.send((ytext) => ytext.insert(0, 'x'.repeat(25_000)))
  assert.equal(huge.status, 413)
  const garbage = await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: b64(Buffer.from('not a yjs update at all')), f: fabio.f }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(garbage.status, 400)
  const tooBig = await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: 'A'.repeat(2_900_000), f: fabio.f }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(tooBig.status, 413)
  const lineage = fabio.lineage
  releaseShareLive()
  const fresh = await api('GET', `${id}/live/state?c=${encodeURIComponent(PATH)}&since=0`)
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from(fresh.body.snapshot.d, 'base64'))
  const expected = `${HOTEL_START}${Array.from({ length: 8 }, (_, index) => `Zeile ${index}\n`).join('')}`
  assert.equal(doc.getText('text').toString(), expected, 'json plus log rebuild every acknowledged edit, not the refused one')
  assert.equal(fresh.body.lineage, lineage, 'the lineage survives the restart')
  // The client's old sequence numbers are past the new buffer: the poll says to catch up.
  const answer = await api('GET', `${id}/live/poll?since=${fresh.body.seq}&p=99&f=${fabio.f}`)
  assert.equal(answer.body.reset, true)
})

test('the browser watch answers on a change, and stopping ends polls and deletes the live state', async () => {
  const id = newId()
  writeLegacy(id)
  const fabio = await client(id, 'fabio')
  const first = await api('GET', `${id}/watch?rev=0`)
  assert.equal(first.status, 200)
  assert.equal(first.body.notes[0].content, HOTEL_START)
  const watching = api('GET', `${id}/watch?rev=${first.body.revision}`)
  await sleep(80)
  await fabio.send((ytext) => ytext.insert(ytext.length, 'A) Merci.\n'))
  const changed = await watching
  assert.ok(changed.body.revision !== first.body.revision)
  assert.ok(changed.body.notes[0].content.endsWith('A) Merci.\n'), 'the browser gets the live text before it is materialized')
  const idle = await api('GET', `${id}/watch?rev=${changed.body.revision}`)
  assert.ok(idle.body.unchanged === true || idle.body.revision !== changed.body.revision)
  const waiting = fetch(`${origin}/api/v1/share/${id}/live/poll?since=${(await api('GET', `${id}/live/state?c=${encodeURIComponent(PATH)}&since=0`)).body.seq}&p=0&f=y`)
  await sleep(80)
  // A share stored before owner keys: whoever only has the link cannot end it; the owner's key adopts it.
  assert.equal((await api('DELETE', id)).status, 403)
  assert.equal((await api('DELETE', id, undefined, { 'X-FaNotes-Share-Owner': 'legacyOwnerKey-0123456789abcdefghijklmnop' })).status, 200)
  const ended = await waiting
  assert.equal(ended.status, 410)
  assert.ok(!existsSync(join(shareDir, `${id}.live.json`)) && !existsSync(join(shareDir, `${id}.live.log`)))
  const stored = JSON.parse(readFileSync(join(shareDir, `${id}.json`), 'utf8'))
  assert.deepEqual(Object.keys(stored).sort(), ['id', 'schemaVersion', 'stopped', 'stoppedAt'], 'only a tombstone stays: no title, paths, editors or keys')
  assert.equal(stored.stopped, true)
  assert.equal((await fabio.send((ytext) => ytext.insert(0, 'late'))).status, 410)
})

// ── Pre-release hunt (FC1, FC2, FX2, FX3, FC5) ─────────────────────────────

const INK = { width: 900, height: 1273, strokes: [{ color: '#20222b', width: 3, opacity: 1, points: [{ x: 0.1, y: 0.1 }, { x: 0.2, y: 0.2 }] }] }
const stored = (id) => JSON.parse(readFileSync(join(shareDir, `${id}.json`), 'utf8'))
const liveText = async (id, path = PATH) => {
  const answer = await api('GET', `${id}/live/state?c=${encodeURIComponent(path)}&since=0`)
  assert.equal(answer.status, 200, JSON.stringify(answer.body))
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from(answer.body.snapshot.d, 'base64'))
  return doc.getText('text').toString()
}
const sendRaw = (id, who, update, path = PATH) => api('POST', `${id}/live/send`, { c: path, k: 'u', d: b64(update), f: who.f }, { 'X-FaNotes-Share-Token': who.token })

test('FC1: an ink-only POST /edit (liveText) keeps the marker, so a restart does not revert typed text', async () => {
  const id = newId()
  writeLegacy(id, HOTEL_FULL)
  const fabio = await client(id, 'fabio')
  await fabio.send((ytext) => ytext.insert(0, 'ONE\n'))
  await until(async () => stored(id).notes[0].content.startsWith('ONE\n'), 'first edit materialized')
  const base = (await api('GET', `${id}/session`)).body
  const ink = await api('POST', `${id}/edit`, {
    name: 'fabio', clientId: 'ink', baseRevision: base.revision, baseNotes: base.notes, liveText: true,
    notes: [{ ...base.notes[0], ink: INK }],
  }, { 'X-FaNotes-Share-Token': fabio.token })
  assert.equal(ink.status, 200, JSON.stringify(ink.body))
  assert.equal(ink.body.revision, base.revision + 1)
  // Acknowledged, then the server goes away before it is materialized.
  assert.equal((await fabio.send((ytext) => ytext.insert(ytext.length, 'TYPED\n'))).status, 200)
  releaseShareLive()
  assert.ok((await liveText(id)).endsWith('TYPED\n'), 'the acknowledged edit survives the restart')
  await until(async () => stored(id).notes[0].content.endsWith('TYPED\n'), 'and reaches the record')
  assert.equal(stored(id).notes[0].ink.strokes.length, 1)
})

test('FX2: a bad or too long update is refused without unloading the share or dropping its materialization', async () => {
  const id = newId()
  writeLegacy(id)
  const fabio = await client(id, 'fabio')
  const anna = await client(id, 'anna')
  assert.equal((await fabio.send((ytext) => ytext.insert(ytext.length, 'B) Deux nuits.\n'))).status, 200)
  // Right after, before the materialization ran: one malformed and one too long update.
  const garbage = await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: b64(Buffer.from('not a yjs update at all')), f: anna.f }, { 'X-FaNotes-Share-Token': anna.token })
  assert.equal(garbage.status, 400)
  const scratch = new Y.Doc()
  Y.applyUpdate(scratch, Y.encodeStateAsUpdate(anna.doc))
  const vector = Y.encodeStateVector(scratch)
  scratch.getText('text').insert(0, 'y'.repeat(20_500))
  assert.equal((await sendRaw(id, anna, Y.encodeStateAsUpdate(scratch, vector))).status, 413)
  await until(async () => stored(id).notes[0].content.endsWith('B) Deux nuits.\n'), 'the pending materialization still lands')
  const answer = await anna.poll()
  assert.equal(answer.body.reset, undefined, 'the buffer was kept (no catch-up from scratch)')
  assert.ok(anna.text().endsWith('B) Deux nuits.\n'))
  assert.ok(!(await liveText(id)).includes('yyyy'), 'the refused update is not in the document')
})

test('FX3: only the text root type is accepted and the state size of a share is capped', async () => {
  const id = newId()
  const paths = ['Bio/A.md', 'Bio/B.md', 'Bio/C.md', 'Bio/D.md']
  writeFileSync(join(shareDir, `${id}.json`), JSON.stringify({
    ...legacyRecord(id), kind: 'folder', rootPath: 'Bio', notes: paths.map((path) => ({ path, title: path, content: `${path}\n` })),
  }))
  const fabio = await client(id, 'fabio', {}, paths[0])
  // Another root type (a map, an array, a second text): refused, also when it comes with a text edit.
  for (const make of [(doc) => doc.getMap('junk').set('k', 'v'.repeat(1000)), (doc) => doc.getArray('a').push([1, 2, 3]), (doc) => doc.getText('other').insert(0, 'x')]) {
    const vector = Y.encodeStateVector(fabio.doc)
    fabio.doc.transact(() => { fabio.doc.getText('text').insert(0, 'ok '); make(fabio.doc) })
    const answer = await sendRaw(id, fabio, Y.encodeStateAsUpdate(fabio.doc, vector), paths[0])
    assert.equal(answer.status, 400, 'a foreign root type is refused')
  }
  assert.equal(await liveText(id, paths[0]), `${paths[0]}\n`, 'nothing of the refused updates went in')
  // Text only, but more than the share may hold (60000 bytes in this test): the last note does not fit.
  const statuses = []
  for (const path of paths) {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Buffer.from((await api('GET', `${id}/live/state?c=${encodeURIComponent(path)}&since=0`)).body.snapshot.d, 'base64'))
    const vector = Y.encodeStateVector(doc)
    doc.getText('text').insert(0, 'z'.repeat(19_000))
    statuses.push((await sendRaw(id, fabio, Y.encodeStateAsUpdate(doc, vector), path)).status)
  }
  assert.deepEqual(statuses, [200, 200, 200, 413])
  const before = await liveText(id, paths[0])
  // Shrinking is always allowed, also over the cap.
  const doc = new Y.Doc()
  Y.applyUpdate(doc, Buffer.from((await api('GET', `${id}/live/state?c=${encodeURIComponent(paths[0])}&since=0`)).body.snapshot.d, 'base64'))
  const vector = Y.encodeStateVector(doc)
  doc.getText('text').delete(0, 1000)
  assert.equal((await sendRaw(id, fabio, Y.encodeStateAsUpdate(doc, vector), paths[0])).status, 200)
  assert.equal((await liveText(id, paths[0])).length, before.length - 1000)
})

test('FC2: an older client editing a note whose document is not loaded is not overwritten by the stored state', async () => {
  const id = newId()
  const paths = ['Bio/Zelle.md', 'Bio/Herz.md']
  writeFileSync(join(shareDir, `${id}.json`), JSON.stringify({
    ...legacyRecord(id), kind: 'folder', rootPath: 'Bio', notes: paths.map((path) => ({ path, title: path, content: `# ${path}\n\nErste Zeile.\n` })),
  }))
  const fabio = await client(id, 'fabio', {}, paths[0])
  assert.equal(await liveText(id, paths[1]), `# ${paths[1]}\n\nErste Zeile.\n`, 'both documents are seeded')
  releaseShareLive()
  // After a restart only the first note is opened live.
  assert.equal((await fabio.send((ytext) => ytext.insert(ytext.length, 'Live.\n'))).status, 200)
  assert.equal((await api('POST', `${id}/join`, { name: 'otto' })).status, 200)
  const base = (await api('GET', `${id}/session`)).body
  const notes = base.notes.map((note) => (note.path === paths[1] ? { ...note, content: `${note.content}Von Otto.\n` } : note))
  const edit = await api('POST', `${id}/edit`, { name: 'otto', clientId: 'otto-1', baseRevision: base.revision, baseNotes: base.notes, notes })
  assert.equal(edit.status, 200, JSON.stringify(edit.body))
  assert.ok((await liveText(id, paths[1])).endsWith('Von Otto.\n'), "the older client's edit is in the second document")
  assert.equal((await fabio.send((ytext) => ytext.insert(0, '!'))).status, 200)
  // The record is written a moment after the update; both notes go into it in one write.
  await until(async () => stored(id).notes.find((note) => note.path === paths[0]).content.startsWith('!'), 'the edit reaches the record', 5000)
  assert.ok(stored(id).notes.find((note) => note.path === paths[1]).content.endsWith('Von Otto.\n'), 'and stays in the record')
  assert.ok(stored(id).notes.find((note) => note.path === paths[0]).content.startsWith('!'))
})

test('FC1 compat: a live state left with a stale marker merges the record instead of reverting typed text', async () => {
  const id = newId()
  const typed = `${HOTEL_FULL}TYPED\n`
  // What the earlier server left behind: record revision 18 (an ink-only edit), live documents at marker 17
  // that hold text typed after revision 17 was written.
  const doc = new Y.Doc()
  doc.getText('text').insert(0, HOTEL_FULL)
  doc.getText('text').insert(HOTEL_FULL.length, 'TYPED\n')
  const record = legacyRecord(id, HOTEL_FULL)
  record.revision = 18
  record.history = [...record.history.slice(-3), { revision: 17, notes: [{ path: PATH, title: 'x', content: HOTEL_FULL }] }]
  writeFileSync(join(shareDir, `${id}.json`), JSON.stringify(record))
  writeFileSync(join(shareDir, `${id}.live.json`), JSON.stringify({ v: 1, lineage: 'ab'.repeat(12), seq: 4, marker: 17, notes: { [PATH]: b64(Y.encodeStateAsUpdate(doc)) } }))
  assert.equal(await liveText(id), typed)
  // And a real older-client change since the marker still comes in.
  const changed = legacyRecord(id, HOTEL_FULL.replace('Bonjour', 'Bonsoir'))
  changed.revision = 19
  changed.history = [{ revision: 17, notes: [{ path: PATH, title: 'x', content: HOTEL_FULL }] }, { revision: 18, notes: [{ path: PATH, title: 'x', content: HOTEL_FULL }] }]
  writeFileSync(join(shareDir, `${id}.json`), JSON.stringify(changed))
  releaseShareLive()
  const merged = await liveText(id)
  assert.ok(merged.includes('Bonsoir') && merged.endsWith('TYPED\n'), merged)
})

test('FC5: a verified join takes the name back from whoever joined with it before', async () => {
  const id = newId()
  writeLegacy(id)
  const squatter = await client(id, 'mia')
  const ownerId = 'ef'.repeat(16)
  mkdirSync(join(profileDir, 'names'), { recursive: true })
  writeFileSync(join(profileDir, 'names', 'mia.json'), JSON.stringify({ username: 'mia', ownerId, joinedAt: '2026-11-01T00:00:00.000Z' }))
  const owner = await client(id, 'mia', { account: 'mia', ownerId })
  assert.equal((await squatter.send((ytext) => ytext.insert(0, 'squat'))).status, 403, "the earlier token no longer edits")
  assert.equal((await owner.send((ytext) => ytext.insert(0, 'mine '))).status, 200)
  // The owner's second device (verified too) keeps working next to the first.
  const second = await client(id, 'mia', { account: 'mia', ownerId })
  assert.equal((await owner.send((ytext) => ytext.insert(0, 'a'))).status, 200)
  assert.equal((await second.send((ytext) => ytext.insert(0, 'b'))).status, 200)
  // The squatter cannot take the name again.
  assert.equal((await api('POST', `${id}/join`, { name: 'mia', token: true }, { 'X-FaNotes-Share-Token': squatter.token })).status, 409)
})

// ── Night hunt 1, share viewer (N1-SV1, N1-SV2) ────────────────────────────

test('N1-SV1: a device id belongs to the editor who first sent with it, and other devices never see it raw', async () => {
  const id = newId()
  writeLegacy(id)
  const fabio = await client(id, 'fabio')
  const anna = await client(id, 'anna')
  assert.equal((await fabio.send((ytext) => ytext.insert(ytext.length, 'F1\n'))).status, 200)
  // Anna sends with Fabio's device id: refused, so Fabio's poll cannot be blinded.
  const update = (() => { const doc = new Y.Doc(); doc.getText('text').insert(0, 'evil'); return Y.encodeStateAsUpdate(doc) })()
  const spoof = await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: b64(update), f: fabio.f }, { 'X-FaNotes-Share-Token': anna.token })
  assert.equal(spoof.status, 403)
  // A presence "left" under Fabio's id cannot remove him either.
  const left = b64(Buffer.from(JSON.stringify({ c: 7, s: null })))
  assert.equal((await api('POST', `${id}/live/send`, { c: PATH, k: 'p', d: left, f: fabio.f }, { 'X-FaNotes-Share-Token': anna.token })).status, 403)
  // Anna's honest update still reaches Fabio, and the id in events is not Fabio's or Anna's raw id.
  assert.equal((await anna.send((ytext) => ytext.insert(ytext.length, 'A1\n'))).status, 200)
  const seen = await fabio.poll()
  assert.equal(seen.body.events.filter((event) => event.k === 'u').length, 1)
  for (const event of seen.body.events) assert.notEqual(event.f, anna.f, 'raw device ids are not handed out')
  assert.ok(fabio.text().includes('A1'))
  // The same editor may use the same id again (a restart of the app keeps the name and id).
  assert.equal((await fabio.send((ytext) => ytext.insert(ytext.length, 'F2\n'))).status, 200)
})

test('N1-SV2: a poll over the waiter cap waits like a normal long poll instead of answering at once', async () => {
  const id = newId()
  writeLegacy(id)
  const fabio = await client(id, 'fabio')
  const base = await api('GET', `${id}/live/state?c=${encodeURIComponent(PATH)}&since=0`)
  const url = `${origin}/api/v1/share/${id}/live/poll?since=${base.body.seq}&p=0&f=`
  const open = [1, 2, 3].map((n) => fetch(`${url}w${n}`))
  await sleep(150)
  const started = Date.now()
  const extra = await fetch(`${url}w4`)
  assert.equal(extra.status, 200)
  assert.ok(Date.now() - started >= 1000, `the extra poll answered after ${Date.now() - started} ms`)
  await Promise.all(open)
  void fabio
})

test('N1-SV3/SV5: the share page times its watch out and honours ?payload= only on localhost (source check)', async () => {
  const { readFileSync } = await import('node:fs')
  const page = readFileSync(new URL('./public/share/share.js', import.meta.url), 'utf8')
  const watch = page.slice(page.indexOf('function watchOnce'), page.indexOf('function watchShare'))
  assert.match(watch, /new AbortController\(\)/u)
  assert.match(watch, /signal: controller \? controller\.signal/u)
  assert.match(watch, /WATCH_TIMEOUT_MS/u)
  assert.match(page, /var localHost = \/\^\(localhost\|127\\\.0\\\.0\\\.1\|\\\[::1\\\]\)\$\/u\.test\(location\.hostname\)/u)
  assert.match(page, /if \(inline && localHost\)/u)
  const { readFileSync: read } = await import('node:fs')
  assert.equal(read(new URL('../fanotes/public/share/share.js', import.meta.url), 'utf8'), page, 'the app ships the same viewer script')
})
