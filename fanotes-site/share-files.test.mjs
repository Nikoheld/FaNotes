// PDFs, pictures and handwriting in link shares: binary uploads and downloads (owner key, membership, caps,
// headers, paths), the ink of a note in the live Yjs document (strokes, erases, text boxes, caps, refused
// updates), the record kept for older clients both ways, and the shares made before (a markdown share like the
// production f57a… one, and an ink share made by an older version). Temp directories and synthetic files only.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import * as Y from './vendor/yjs.mjs'

// These tests check the strict owner-key mode (the server default is the transition mode for older apps).
process.env.FANOTES_SHARE_KEYLESS_WRITES = '0'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-files-'))
const shareDir = join(scratch, 'shares')
const profileDir = join(scratch, 'profiles')
mkdirSync(shareDir, { recursive: true })
mkdirSync(profileDir, { recursive: true })
process.env.FANOTES_SHARE_DIR = shareDir
process.env.FANOTES_PROFILE_DIR = profileDir
process.env.FANOTES_SHARE_LIVE_MATERIALIZE_MS = '40'
process.env.FANOTES_SHARE_LIVE_MATERIALIZE_MAX_MS = '150'
process.env.FANOTES_SHARE_LIVE_WAIT_MS = '1500'
process.env.FANOTES_SHARE_LIVE_STROKES = '40'
process.env.FANOTES_SHARE_LIVE_STROKE_POINTS = '300'
process.env.FANOTES_SHARE_FILE_BYTES = String(64 * 1024)
process.env.FANOTES_SHARE_FILES_BYTES = String(100 * 1024)
process.env.FANOTES_SHARE_FILES_ORPHAN_MS = '1'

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
  let parsed = null
  try { parsed = text ? JSON.parse(text) : null } catch { parsed = text }
  return { status: response.status, body: parsed, headers: response.headers }
}
const raw = (method, path, bytes, headers = {}) => fetch(`${origin}/api/v1/share/${path}`, { method, headers, body: bytes })
const b64 = (bytes) => Buffer.from(bytes).toString('base64')
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, timeout = 4000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return
    await sleep(30)
  }
  assert.fail(`timed out: ${what}`)
}
const newId = () => Array.from({ length: 32 }, () => '0123456789abcdef'[Math.floor(Math.random() * 16)]).join('')
const OWNER = 'o'.repeat(20) + 'wnerKeyOwnerKey1234'
const pdfBytes = (extra = '') => Buffer.from(`%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n${extra}\n%%EOF\n`)
const PDF_PATH = 'Mathe/Blatt 3.pdf'

const sharePdf = async (id, { mode = 'edit', bytes = pdfBytes(), key = OWNER, extraNotes = [] } = {}) => {
  const payload = {
    schemaVersion: 1,
    id,
    mode,
    kind: extraNotes.length ? 'folder' : 'note',
    rootPath: extraNotes.length ? 'Mathe' : PDF_PATH,
    title: 'Blatt 3',
    notes: [
      {
        path: PDF_PATH,
        title: 'Blatt 3',
        content: '',
        type: 'pdf',
        file: { hash: sha(bytes), mime: 'application/pdf', size: bytes.length, name: 'Blatt 3.pdf' },
        sheet: { sourceWidth: 900, sourceHeight: 2546, pdfFrame: 2, strokes: [{ points: [] }] },
      },
      ...extraNotes,
    ],
    updatedAt: new Date().toISOString(),
  }
  const put = await api('PUT', id, payload, key ? { 'X-FaNotes-Share-Owner': key } : {})
  return { put, bytes, hash: sha(bytes), payload }
}

/** A desktop-like live client of one note: strokes as liveInk.ts writes them. */
const client = async (id, name, path = PDF_PATH) => {
  const joined = await api('POST', `${id}/join`, { name, token: true })
  assert.equal(joined.status, 200, JSON.stringify(joined.body))
  const token = joined.body.token
  const doc = new Y.Doc()
  const f = `client-${name}-${Math.random().toString(16).slice(2, 8)}`
  const state = await api('GET', `${id}/live/state?c=${encodeURIComponent(path)}&since=0`)
  assert.equal(state.status, 200)
  assert.equal(state.body.ink, 1, 'the server says it keeps ink live')
  Y.applyUpdate(doc, Buffer.from(state.body.snapshot.d, 'base64'), 'remote')
  let seq = state.body.seq
  const send = async (change) => {
    const vector = Y.encodeStateVector(doc)
    doc.transact(() => change(doc))
    const update = Y.encodeStateAsUpdate(doc, vector)
    return api('POST', `${id}/live/send`, { c: path, k: 'u', d: b64(update), f }, { 'X-FaNotes-Share-Token': token })
  }
  const sendRaw = (update) => api('POST', `${id}/live/send`, { c: path, k: 'u', d: b64(update), f }, { 'X-FaNotes-Share-Token': token })
  const poll = async () => {
    const answer = await api('GET', `${id}/live/poll?since=${seq}&p=0&f=${f}`)
    if (answer.status !== 200) return answer
    for (const event of answer.body.events) if (event.k === 'u' && event.d) Y.applyUpdate(doc, Buffer.from(event.d, 'base64'), 'remote')
    seq = answer.body.seq
    return answer
  }
  return { token, doc, f, send, sendRaw, poll }
}

const strokeJson = (x, y, count = 5, color = '#1d4ed8') => JSON.stringify({
  points: Array.from({ length: count }, (_unused, index) => ({ x: x + index * 0.001, y, t: index * 8, pressure: 0.5 })),
  baseWidth: 3,
  color,
  pressureEnabled: true,
})
const addStroke = (doc, id, x, y, count) => {
  const entry = new Y.Map()
  entry.set('j', strokeJson(x, y, count))
  entry.set('o', Date.now())
  doc.getMap('strokes').set(id, entry)
}
const setPage = (doc) => { doc.getMap('meta').set('w', 900); doc.getMap('meta').set('h', 2546) }
const stored = async (id) => (await api('GET', id)).body

test('the owner uploads a PDF once; members download it with safe headers', async () => {
  const id = newId()
  const { put, bytes, hash } = await sharePdf(id)
  assert.equal(put.status, 200)
  const record = await stored(id)
  assert.equal(record.notes[0].type, 'pdf')
  assert.equal(record.notes[0].file.hash, hash)
  assert.equal(record.notes[0].sheet.strokes, undefined, 'the page geometry carries no strokes')
  assert.equal(record.ownerHash, undefined, 'the owner key hash never leaves the server')

  assert.equal((await raw('HEAD', `${id}/files/${hash}`)).status, 404, 'not uploaded yet')
  assert.equal((await raw('PUT', `${id}/files/${hash}`, bytes, { 'Content-Type': 'application/pdf' })).status, 403, 'no owner key')
  assert.equal((await raw('PUT', `${id}/files/${hash}`, bytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': `${OWNER}x` })).status, 403, 'wrong owner key')
  const wrongBytes = pdfBytes('other')
  assert.equal((await raw('PUT', `${id}/files/${hash}`, wrongBytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })).status, 400, 'bytes must match the hash')
  assert.equal((await raw('PUT', `${id}/files/${sha(wrongBytes)}`, wrongBytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })).status, 409, 'a file no note names')
  assert.equal((await raw('PUT', `${id}/files/${hash}`, bytes, { 'Content-Type': 'image/png', 'X-FaNotes-Share-Owner': OWNER })).status, 415, 'the type the note names')
  assert.ok(!existsSync(join(shareDir, `${id}.files`)) || readdirSync(join(shareDir, `${id}.files`)).length === 0, 'refused uploads leave nothing')

  const first = await raw('PUT', `${id}/files/${hash}`, bytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })
  assert.equal(first.status, 201)
  const again = await raw('PUT', `${id}/files/${hash}`, bytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })
  assert.equal(again.status, 200, 'the same bytes are stored once')
  assert.equal((await raw('HEAD', `${id}/files/${hash}`)).status, 200)

  const download = await raw('GET', `${id}/files/${hash}`)
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)
  assert.equal(download.headers.get('content-type'), 'application/pdf')
  assert.match(download.headers.get('content-disposition'), /^attachment; filename="Blatt 3\.pdf"/u)
  assert.equal(download.headers.get('x-content-type-options'), 'nosniff')
  assert.match(download.headers.get('content-security-policy'), /sandbox/u)
  assert.equal(download.headers.get('etag'), `"${hash}"`)
  assert.equal((await raw('GET', `${id}/files/${hash}`, undefined, { 'If-None-Match': `"${hash}"` })).status, 304)
  assert.equal((await raw('GET', `${id}/files/${'0'.repeat(64)}`)).status, 404, 'only files a note names')
  for (const bad of [`${id}/files/..%2F..%2Fetc%2Fpasswd`, `${id}/files/${hash.slice(1)}`, `${id}/files/${hash}/x`, `${id}/files/${hash.toUpperCase()}`]) {
    assert.equal((await raw('GET', bad)).status, 400, `refused path ${bad}`)
  }
})

test('owner key: changes need it, a share made without one takes no files, stopping deletes the files', async () => {
  const id = newId()
  const { bytes, hash, payload } = await sharePdf(id)
  await raw('PUT', `${id}/files/${hash}`, bytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })
  assert.equal((await api('PUT', id, payload)).status, 403, 'replacing the share needs the key')
  assert.equal((await api('DELETE', id)).status, 403, 'stopping it too')
  // An app without owner keys: the server makes the key and answers it. Nobody without it changes the share.
  const keyless = newId()
  const old = await sharePdf(keyless, { key: '' })
  assert.equal(old.put.status, 200)
  assert.match(old.put.body.ownerKey, /^[A-Za-z0-9_-]{43}$/u)
  assert.equal((await raw('PUT', `${keyless}/files/${old.hash}`, old.bytes, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })).status, 403)
  assert.equal((await api('PUT', keyless, old.payload)).status, 403, 'a keyless rewrite')
  assert.equal((await api('PUT', keyless, old.payload, { 'X-FaNotes-Share-Owner': OWNER })).status, 403, 'another key does not adopt it')
  assert.equal((await api('DELETE', keyless)).status, 403)
  assert.equal((await api('DELETE', keyless, undefined, { 'X-FaNotes-Share-Owner': old.put.body.ownerKey })).status, 200)

  assert.equal((await api('DELETE', id, undefined, { 'X-FaNotes-Share-Owner': OWNER })).status, 200)
  assert.equal((await raw('GET', `${id}/files/${hash}`)).status, 410)
  assert.ok(!existsSync(join(shareDir, `${id}.files`)), 'the files are gone with the share')
})

test('caps: per file and per share; a picture must be a picture', async () => {
  const id = newId()
  const big = Buffer.concat([pdfBytes(), Buffer.alloc(70 * 1024, 32)])
  const shared = await sharePdf(id, { bytes: big })
  assert.equal((await raw('PUT', `${id}/files/${shared.hash}`, big, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })).status, 413)

  const id2 = newId()
  const one = Buffer.concat([pdfBytes('a'), Buffer.alloc(60 * 1024, 32)])
  const two = Buffer.concat([pdfBytes('b'), Buffer.alloc(60 * 1024, 32)])
  const png = Buffer.from('not really a png')
  const notes = [
    { path: 'Mathe/b.pdf', title: 'b', content: '', type: 'pdf', file: { hash: sha(two), mime: 'application/pdf', size: two.length } },
    { path: 'Mathe/Bild.png', title: 'Bild', content: '', type: 'image', file: { hash: sha(png), mime: 'image/png', size: png.length } },
  ]
  const shared2 = await sharePdf(id2, { bytes: one, extraNotes: notes })
  assert.equal(shared2.put.status, 200)
  assert.equal((await raw('PUT', `${id2}/files/${sha(one)}`, one, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })).status, 201)
  assert.equal((await raw('PUT', `${id2}/files/${sha(two)}`, two, { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER })).status, 413, 'the share is full')
  assert.equal((await raw('PUT', `${id2}/files/${sha(png)}`, png, { 'Content-Type': 'image/png', 'X-FaNotes-Share-Owner': OWNER })).status, 415)
  // A record may not name SVG (or any other type): the note is kept as plain text without a file.
  const id3 = newId()
  const svg = { path: 'x.svg', title: 'x', content: '', type: 'image', file: { hash: '1'.repeat(64), mime: 'image/svg+xml', size: 10 } }
  await sharePdf(id3, { extraNotes: [svg] })
  const record = await stored(id3)
  assert.equal(record.notes.find((note) => note.path === 'x.svg').file, undefined)
})

test('the ink of a PDF note is live: strokes, erases and text boxes reach the others, the record and the browser', async () => {
  const id = newId()
  await sharePdf(id)
  const owner = await client(id, 'fabio')
  const anna = await client(id, 'anna')
  assert.equal((await owner.send((doc) => { setPage(doc); addStroke(doc, 'fa1', 0.2, 0.1) })).status, 200)
  // Both draw at the same moment, neither has seen the other's stroke.
  const [one, two] = await Promise.all([
    owner.send((doc) => addStroke(doc, 'fa2', 0.3, 0.2)),
    anna.send((doc) => addStroke(doc, 'an1', 0.6, 0.4)),
  ])
  assert.equal(one.status, 200)
  assert.equal(two.status, 200)
  await anna.poll()
  assert.deepEqual([...anna.doc.getMap('strokes').keys()].sort(), ['an1', 'fa1', 'fa2'])
  await until(async () => (await stored(id)).notes[0].ink?.strokes?.length === 3, 'record holds all strokes')
  const record = await stored(id)
  assert.equal(record.notes[0].ink.width, 900)
  assert.equal(record.notes[0].ink.height, 2546)
  assert.deepEqual(Object.keys(record.notes[0].ink.strokes[0]).sort(), ['color', 'opacity', 'points', 'width'])

  // Erase (delete + tombstone) and a text box.
  await anna.send((doc) => {
    doc.getMap('strokes').delete('fa2')
    doc.getMap('dead').set('fa2', true)
    doc.getMap('fields').set('tf-1', JSON.stringify({ id: 'tf-1', page: 1, x: 0.4, y: 0.3, width: 0.3, fontSize: 16, text: 'Lösung: x = 4' }))
  })
  await until(async () => {
    const note = (await stored(id)).notes[0]
    return note.ink.strokes.length === 2 && note.textFields?.[0]?.text === 'Lösung: x = 4'
  }, 'erase and text box reach the record')
  const watched = await api('GET', `${id}/watch?rev=0`)
  assert.equal(watched.body.notes[0].ink.strokes.length, 2, 'the browser gets the ink from the document')
  assert.equal(watched.body.notes[0].textFields[0].text, 'Lösung: x = 4')

  // A move that races with an erase: accepted, and the stroke stays erased.
  await owner.poll()
  const racer = new Y.Doc()
  Y.applyUpdate(racer, Y.encodeStateAsUpdate(owner.doc))
  const vector = Y.encodeStateVector(racer)
  racer.getMap('strokes').get('fa1').set('j', strokeJson(0.25, 0.15))
  const move = Y.encodeStateAsUpdate(racer, vector)
  assert.equal((await owner.send((doc) => { doc.getMap('strokes').delete('fa1'); doc.getMap('dead').set('fa1', true) })).status, 200)
  assert.equal((await owner.sendRaw(move)).status, 200)
  await until(async () => (await stored(id)).notes[0].ink.strokes.length === 1, 'erase wins over the move')
})

test('bad ink updates are refused and change nothing; caps hold', async () => {
  const id = newId()
  await sharePdf(id)
  const owner = await client(id, 'fabio')
  assert.equal((await owner.send((doc) => { setPage(doc); addStroke(doc, 'a1', 0.1, 0.1) })).status, 200)
  const refused = async (change, status = 400) => {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(owner.doc))
    const vector = Y.encodeStateVector(doc)
    doc.transact(() => change(doc))
    const answer = await owner.sendRaw(Y.encodeStateAsUpdate(doc, vector))
    assert.equal(answer.status, status, JSON.stringify(answer.body))
  }
  await refused((doc) => doc.getMap('evil').set('x', 'y'))
  await refused((doc) => doc.getArray('strokes2').push([1]))
  await refused((doc) => doc.getMap('fields').set('x', new Y.Map()))
  await refused((doc) => doc.getMap('fields').set('x', 'not json'))
  await refused((doc) => doc.getMap('dead').set('x', 'yes'))
  await refused((doc) => doc.getMap('meta').set('script', 'x'))
  await refused((doc) => doc.getMap('strokes').set('bad', 'a string, not an entry'))
  await refused((doc) => doc.getMap('strokes').get('a1').set('z', 1))
  await refused((doc) => doc.getMap('strokes').get('a1').set('j', '{"no":"points"}'))
  await refused((doc) => doc.getMap('strokes').get('a1').set('o', 'first'))
  await refused((doc) => doc.getText('text').insertEmbed(0, { image: 'x' }))
  await refused((doc) => doc.getText('text').insert(0, 'ab', { bold: true }))
  await refused((doc) => addStroke(doc, 'huge', 0.1, 0.1, 301), 413)
  await refused((doc) => { for (let index = 0; index < 40; index += 1) addStroke(doc, `many${index}`, 0.1, 0.1) }, 413)
  // Nothing of the refused updates arrived; the share still works.
  const answer = await api('GET', `${id}/live/state?c=${encodeURIComponent(PDF_PATH)}&since=0`)
  const check = new Y.Doc()
  Y.applyUpdate(check, Buffer.from(answer.body.snapshot.d, 'base64'))
  assert.deepEqual([...check.getMap('strokes').keys()], ['a1'])
  assert.equal(check.getMap('evil').size, 0)
  assert.equal((await owner.send((doc) => addStroke(doc, 'a2', 0.2, 0.2))).status, 200)
  assert.equal((await owner.send((doc) => doc.getText('text').insert(0, 'Hinweis\n'))).status, 200)
})

test('an older client keeps working through the record: its strokes join the document, its erases reach it', async () => {
  const id = newId()
  await sharePdf(id)
  const owner = await client(id, 'fabio')
  await owner.send((doc) => { setPage(doc); addStroke(doc, 'fa1', 0.2, 0.1) })
  await until(async () => (await stored(id)).notes[0].ink?.strokes?.length === 1, 'materialized')
  const join = await api('POST', `${id}/join`, { name: 'oldclient' })
  assert.equal(join.status, 200)
  const session = await api('GET', `${id}/session`)
  const notes = session.body.notes
  const added = { color: '#dc2626', width: 2, opacity: 1, points: [{ x: 0.5, y: 0.5 }, { x: 0.52, y: 0.51 }] }
  const edit = await api('POST', `${id}/edit`, {
    name: 'oldclient',
    clientId: 'old-1',
    baseRevision: session.body.revision,
    notes: notes.map((note) => ({ ...note, ink: { ...note.ink, strokes: [...note.ink.strokes, added] } })),
  })
  assert.equal(edit.status, 200, JSON.stringify(edit.body))
  assert.equal(edit.body.notes[0].type, 'pdf', 'POST /edit keeps what the note is')
  assert.equal(edit.body.notes[0].file.mime, 'application/pdf')
  await owner.poll()
  const strokes = [...owner.doc.getMap('strokes').values()].map((entry) => JSON.parse(entry.get('j')))
  assert.equal(strokes.length, 2)
  assert.ok(strokes.some((stroke) => stroke.color === '#dc2626'), 'the older client\'s stroke is live')
  // The older client erases the owner's stroke.
  const later = await api('GET', `${id}/session`)
  const erase = await api('POST', `${id}/edit`, {
    name: 'oldclient',
    clientId: 'old-1',
    baseRevision: later.body.revision,
    notes: later.body.notes.map((note) => ({ ...note, ink: { ...note.ink, strokes: note.ink.strokes.filter((stroke) => stroke.color === '#dc2626') } })),
  })
  assert.equal(erase.status, 200)
  await owner.poll()
  assert.deepEqual([...owner.doc.getMap('strokes').values()].map((entry) => JSON.parse(entry.get('j')).color), ['#dc2626'])
  assert.ok(owner.doc.getMap('dead').has('fa1'))
})

test('compatibility: a markdown share like f57a and an ink share made by an older version', async () => {
  // Markdown only (as the production f57a… share): text is live as before, no ink appears in the record.
  const id = newId()
  const record = {
    schemaVersion: 1, id, mode: 'edit', kind: 'note', rootPath: 'Französisch/Hotel.md', title: "À l'hôtel",
    notes: [{ path: 'Französisch/Hotel.md', title: "À l'hôtel", content: "# À l'hôtel\n\nA) Bonjour.\n" }],
    updatedAt: '2026-11-24T11:11:54.000Z', stopped: false, editors: [{ name: 'fabio' }], revision: 17, history: [],
  }
  writeFileSync(join(shareDir, `${id}.json`), JSON.stringify(record))
  const fabio = await client(id, 'fabio', 'Französisch/Hotel.md')
  await fabio.send((doc) => doc.getText('text').insert(doc.getText('text').length, 'B) Bonsoir.\n'))
  await until(async () => (await stored(id)).notes[0].content.endsWith('B) Bonsoir.\n'), 'text materialized')
  const after = await stored(id)
  assert.equal(after.notes[0].ink, undefined)
  assert.equal(after.notes[0].type, undefined)
  assert.equal(after.revision, 18)

  // A markdown note with ink shared by an older version: the first live desktop adopts the record's strokes
  // that the document has no copy of, and the strokes it brings itself are not doubled.
  const inkId = newId()
  const strokeA = { color: '#1d4ed8', width: 3, opacity: 1, points: [{ x: 0.1, y: 0.1 }, { x: 0.12, y: 0.11 }, { x: 0.14, y: 0.13 }] }
  const strokeB = { color: '#dc2626', width: 2, opacity: 1, points: [{ x: 0.5, y: 0.5 }, { x: 0.55, y: 0.52 }] }
  writeFileSync(join(shareDir, `${inkId}.json`), JSON.stringify({
    ...record, id: inkId,
    notes: [{ path: 'Französisch/Hotel.md', title: 'x', content: 'Text\n', ink: { width: 900, height: 1273, strokes: [strokeA, strokeB] } }],
  }))
  const desk = await client(inkId, 'fabio', 'Französisch/Hotel.md')
  // The desktop brings strokeA from its own file (full precision, a board stroke).
  await desk.send((doc) => {
    setPage(doc)
    const entry = new Y.Map()
    entry.set('j', JSON.stringify({ points: strokeA.points.map((point) => ({ x: point.x + 0.00001, y: point.y, pressure: 0.5 })), baseWidth: 3, color: '#1d4ed8' }))
    entry.set('o', 1)
    doc.getMap('strokes').set('fabc', entry)
  })
  await desk.poll()
  const colors = [...desk.doc.getMap('strokes').values()].map((entry) => JSON.parse(entry.get('j')).color).sort()
  assert.deepEqual(colors, ['#1d4ed8', '#dc2626'], 'strokeB was adopted, strokeA not doubled')
  await until(async () => (await stored(inkId)).notes[0].ink.strokes.length === 2, 'record keeps both')
})

test('N1-SV4: an upload that meets a stop is refused, leaves no directory and logs no share id', async () => {
  const id = newId()
  const { put, bytes, hash } = await sharePdf(id)
  assert.ok(put.status < 300)
  const logged = []
  const original = console.error
  console.error = (...args) => { logged.push(args.map(String).join(' ')); }
  try {
    const half = Math.floor(bytes.length / 2)
    let release
    const gate = new Promise((resolve) => { release = resolve })
    const body = new ReadableStream({
      async start(controller) { controller.enqueue(bytes.subarray(0, half)); await gate; controller.enqueue(bytes.subarray(half)); controller.close() },
    })
    const upload = fetch(`${origin}/api/v1/share/${id}/files/${hash}`, { method: 'PUT', headers: { 'Content-Type': 'application/pdf', 'X-FaNotes-Share-Owner': OWNER }, body, duplex: 'half' })
    await sleep(200)
    assert.equal((await api('DELETE', id, undefined, { 'X-FaNotes-Share-Owner': OWNER })).status, 200)
    release()
    const answer = await upload
    assert.equal(answer.status, 410)
    await answer.text()
  } finally {
    console.error = original
  }
  assert.ok(!existsSync(join(shareDir, `${id}.files`)), 'no files directory for a stopped share')
  assert.ok(!logged.join('\n').includes(id), `the log names the share: ${logged.join(' | ')}`)
})
