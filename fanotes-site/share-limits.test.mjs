// How much one note of a public link may hold: the same numbers in all three programs, a note at the limit is kept whole,
// one over it is refused, an app from before is served as before, and large uploads take turns. Synthetic notes only.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { createLargeBodyGate, SHARE_BODY_BYTES, SHARE_LIMITS, SHARE_LIMITS_V1 } from './share-limits.mjs'

const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-limits-'))
const shareDir = join(scratch, 'shares')
mkdirSync(shareDir, { recursive: true })
process.env.FANOTES_SHARE_DIR = shareDir
process.env.FANOTES_MIN_FREE_BYTES = '0'
const { handleShareRequest, releaseShareLive } = await import('./share-api.mjs')

let server
let origin = ''
before(async () => {
  server = createServer(async (request, response) => {
    if (!(await handleShareRequest(request, response, new URL(request.url, 'http://127.0.0.1')))) { response.writeHead(404); response.end() }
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

let address = 1
const key = randomBytes(32).toString('base64url')
const newId = () => randomBytes(16).toString('hex')
const put = async (id, note, { version = 2, mode = 'live' } = {}) => (await fetch(`${origin}/api/v1/share/${id}`, {
  method: 'PUT',
  headers: { 'Content-Type': 'application/json', 'X-Real-IP': `198.51.100.${address++}`, 'X-FaNotes-Share-Owner': key },
  body: JSON.stringify({ schemaVersion: version, id, mode, kind: 'note', rootPath: 'a.md', title: 'A', notes: [{ path: 'a.md', title: 'A', content: 'Hallo\n', ...note }] }),
})).status
const page = async (id) => (await fetch(`${origin}/api/v1/share/${id}`)).json()
const ink = (strokes, points) => ({ ink: { width: 900, height: 38190, strokes: Array.from({ length: strokes }, (_, index) => ({ color: '#20222b', width: 2.1234, opacity: 1, points: Array.from({ length: points }, (_, at) => ({ x: (1234 + at) / 10000, y: Math.round((index / strokes) * 10000) / 10000 })) })) } })
const boxes = (count, length) => ({ textFields: Array.from({ length: count }, (_, index) => ({ page: 1, x: 0.1, y: index / 1000, width: 0.3, fontSize: 16, text: 'x'.repeat(length) })) })

test('server, desktop and tablet hold the same numbers', () => {
  const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const number = (source, name) => Number(new RegExp(`\\b${name}(?:: \\w+)? = ([\\d_]+)`, 'u').exec(source)?.[1].replaceAll('_', ''))
  for (const path of ['fanotes/src/lib/sync/share.ts', 'android/core/src/main/kotlin/ch/fasrv/fanotes/share/ShareApi.kt']) {
    const source = read(path)
    assert.deepEqual({
      strokes: number(source, 'SHARE_INK_STROKES'),
      points: number(source, 'SHARE_INK_POINTS'),
      pointsPerStroke: number(source, 'SHARE_INK_POINTS_PER_STROKE'),
      textFields: number(source, 'SHARE_TEXT_FIELDS'),
      textFieldChars: number(source, 'SHARE_TEXT_FIELD_CHARS'),
    }, { ...SHARE_LIMITS }, path)
    assert.deepEqual([number(source, 'SHARE_INK_STROKES_V1'), number(source, 'SHARE_INK_POINTS_V1')], [SHARE_LIMITS_V1.strokes, SHARE_LIMITS_V1.points], path)
  }
  // nginx refuses a larger body before Node sees it.
  assert.match(read('fanotes-site/deploy/fanotes-fasrv.conf'), new RegExp(`location \\^~ /api/v1/share/ \\{\\s*client_max_body_size ${SHARE_BODY_BYTES / 1024 / 1024}m;`, 'u'))
})

test('a note at the limits is kept whole, for a copy and a live link', async () => {
  for (const mode of ['copy', 'live']) {
    const id = newId()
    const note = ink(SHARE_LIMITS.strokes, SHARE_LIMITS.points / SHARE_LIMITS.strokes)
    assert.equal(await put(id, note, { mode }), 200)
    const stored = await page(id)
    assert.equal(stored.schemaVersion, 1, 'every app and page can read it')
    assert.ok(JSON.stringify(stored.notes[0].ink.strokes) === JSON.stringify(note.ink.strokes), 'every stroke and point')
  }
  const id = newId()
  assert.equal(await put(id, { ...ink(2, 500), ...boxes(200, 8000) }), 200)
  const { notes: [note] } = await page(id)
  assert.deepEqual([note.ink.strokes[0].points.length, note.textFields.length, note.textFields[199].text.length], [500, 200, 8000])
})

test('one over any limit is refused, and the page stays as it was', async () => {
  const id = newId()
  assert.equal(await put(id, ink(3000, 5)), 200)
  const whole = ink(SHARE_LIMITS.strokes, 12)
  whole.ink.strokes[7].points.push({ x: 0.5, y: 0.5 })
  for (const [name, note] of [['strokes', ink(SHARE_LIMITS.strokes + 1, 2)], ['points', whole], ['points of a stroke', ink(1, 501)], ['text boxes', boxes(201, 3)], ['a text box', boxes(1, 8001)]]) {
    assert.equal(await put(id, note), 413, name)
    const fresh = newId()
    assert.equal(await put(fresh, note), 413, name)
    assert.ok(!existsSync(join(shareDir, `${fresh}.json`)), `${name}: nothing is stored`)
  }
  assert.equal((await page(id)).notes[0].ink.strokes.length, 3000)
  assert.equal(await put(id, { content: 'x'.repeat(SHARE_BODY_BYTES) }), 413, 'the body')
})

test('an app from before is served as before', async () => {
  const id = newId()
  assert.equal(await put(id, ink(2500, 16), { version: 1 }), 200)
  assert.equal((await page(id)).notes[0].ink.strokes.length, 2500)
  // Those apps cut a note themselves; whatever else sends more with version 1 gets the old cut.
  assert.equal(await put(id, ink(2501, 2), { version: 1 }), 200)
  assert.equal((await page(id)).notes[0].ink.strokes.length, 2500)
})

test('an editable link keeps the old limits: its live document could not take more', async () => {
  const id = newId()
  assert.equal(await put(id, ink(2501, 2), { mode: 'edit' }), 413)
  assert.equal(await put(id, ink(2500, 16), { mode: 'edit' }), 200)
  assert.equal((await page(id)).notes[0].ink.strokes.length, 2500)
})

test('large bodies take turns, small ones do not wait, and a long queue is refused', async () => {
  const turn = createLargeBodyGate({ atOnce: 2, waiting: 1 })
  const large = { headers: { 'content-length': String(5 * 1024 * 1024) } }
  const first = await turn(large)
  await turn({ headers: {} })
  let got = false
  const third = turn(large).then((end) => { got = true; return end })
  assert.equal(await turn(large), null, 'the queue is full')
  await turn({ headers: { 'content-length': '900' } })
  assert.equal(got, false)
  first()
  first()
  await third
  assert.equal(got, true)
  const fourth = turn(large).then(() => 'in')
  assert.equal(await Promise.race([fourth, new Promise((resolve) => setTimeout(resolve, 30, 'waits'))]), 'waits', 'ending a turn twice frees one place')
})

test('many large uploads at once are all stored', async () => {
  const ids = Array.from({ length: 10 }, newId)
  const note = ink(6000, 12)
  assert.deepEqual([...new Set(await Promise.all(ids.map((id) => put(id, note))))], [200])
  assert.equal((await page(ids[9])).notes[0].ink.strokes.length, 6000)
})
