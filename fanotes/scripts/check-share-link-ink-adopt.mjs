// The first device that opens a note of an editable link brings its handwriting, and the server adds what only the share
// record has (an older app writes it there). The record is the same handwriting on another page: longer when the text needs
// it (share.ts sharePageFromCompanion), with fewer points per stroke when the page is full. None of it may come twice.
// Real record maker, real server (fanotes-site), real live ink; made-up notes in a temp directory.
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-link-adopt-'))
for (const name of ['shares', 'profiles']) mkdirSync(join(scratch, name))
Object.assign(process.env, { FANOTES_SHARE_DIR: join(scratch, 'shares'), FANOTES_PROFILE_DIR: join(scratch, 'profiles'), FANOTES_SHARE_KEYLESS_WRITES: '0' })
const vite = await createServer({ root, logLevel: 'error', appType: 'custom', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
const { handleShareRequest, releaseShareLive } = await import('../../fanotes-site/share-api.mjs')
const http = createHttpServer(async (request, response) => {
  if (!(await handleShareRequest(request, response, new URL(request.url, 'http://127.0.0.1')))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => http.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${http.address().port}/api/v1/share`

try {
  const Y = await vite.ssrLoadModule('yjs')
  const { LiveInk } = await vite.ssrLoadModule('/src/lib/collab/liveInk.ts')
  const { sharePageFromCompanion } = await vite.ssrLoadModule('/src/lib/sync/share.ts')
  const api = async (method, path, body, headers = {}) => {
    const response = await fetch(`${origin}/${path}`, { method, headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers }, body: body && JSON.stringify(body) })
    const answer = JSON.parse(await response.text() || 'null')
    assert.equal(response.status, 200, `${method} ${path}: ${JSON.stringify(answer)}`)
    return answer
  }
  const PATH = 'Blatt.famd'
  let made = 0
  const stroke = (n, points = 24, color = '#20222b') => ({
    color, width: 3, baseWidth: 3, opacity: 1,
    points: Array.from({ length: points }, (_, i) => ({ x: 0.1 + (n % 8) * 0.1 + 0.03 * Math.sin(i / 3 + n), y: 0.05 + Math.floor(n / 8) * 0.09 + 0.02 * (i / points) + 0.01 * Math.cos(i + n), pressure: 0.5, t: 1000 + n * 900 + i * 8 })),
  })
  const page = (strokes, height = 1273) => ({ schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: height, sourceOriginX: 0, sourceOriginY: 0, strokes })

  /** The strokes of the live note once a device brought `drawing`; `change` is made to the record before. */
  const liveAfter = async (drawing, lines, change = () => undefined, board = drawing, friendFirst = false) => {
    const id = (made += 1).toString(16).padStart(32, '0')
    const content = Array.from({ length: lines }, (_, i) => `Zeile ${i + 1}`).join('\n')
    const { ink } = sharePageFromCompanion(drawing, [], content)
    change(ink)
    const at = new Date().toISOString()
    writeFileSync(join(scratch, 'shares', `${id}.json`), JSON.stringify({ schemaVersion: 1, id, mode: 'edit', kind: 'note', title: 'Blatt', revision: 1, createdAt: at, updatedAt: at, history: [], notes: [{ path: PATH, title: 'Blatt', type: 'famd', content, ink }] }))
    const state = () => api('GET', `${id}/live/state?c=${encodeURIComponent(PATH)}&since=0`)
    const open = async () => {
      const doc = new Y.Doc()
      const answer = await state()
      Y.applyUpdate(doc, Buffer.from(answer.snapshot.d, 'base64'), 'remote')
      for (const update of answer.updates ?? []) if (update.d) Y.applyUpdate(doc, Buffer.from(update.d, 'base64'), 'remote')
      return doc
    }
    const bring = async (name, { sourceWidth: w, sourceHeight: h, strokes }) => {
      const { token } = await api('POST', `${id}/join`, { name, token: true })
      const doc = await open()
      const before = Y.encodeStateVector(doc)
      const live = new LiveInk(doc, () => undefined, undefined, { frame: () => ({ w, h, ox: 0, oy: 0 }), hints: () => { const meta = doc.getMap('meta'); return meta.has('w') ? [{ w: meta.get('w'), h: meta.get('h') }] : [] } })
      live.attach(strokes)
      doc.getMap('meta').set('w', w)
      doc.getMap('meta').set('h', h)
      await api('POST', `${id}/live/send`, { c: PATH, k: 'u', d: Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString('base64'), f: `${name}-1` }, { 'X-FaNotes-Share-Token': token })
    }
    // Whoever joins by the link starts with an empty page and gets the record's strokes from the server.
    if (friendFirst) await bring('zwei', { ...board, strokes: [] })
    await bring('eins', board)
    const there = await open()
    return { count: there.getMap('strokes').size, height: ink.height, points: ink.strokes[0].points.length }
  }

  const failures = []
  const check = async (name, expected, ...how) => {
    const { count, height, points } = await liveAfter(...how)
    console.log(`${count === expected ? 'ok  ' : 'FAIL'} ${name}: ${count} strokes, expected ${expected} (record: ${height} px high, ${points} points in the first)`)
    if (count !== expected) failures.push(name)
  }
  const sixty = Array.from({ length: 62 }, (_, n) => stroke(n))
  await check('text shorter than the page', 62, page(sixty), 5)
  await check('text longer than the page, so the record is longer', 62, page(sixty), 80)
  await check('the page grew on the board before it joined', 62, page(sixty), 5, undefined, page(sixty.map((one) => ({ ...one, points: one.points.map((point) => ({ ...point, y: point.y / 2 })) })), 2546))
  await check('a long stroke, thinned in the record', 2, page([stroke(3, 1201), stroke(12)]), 5)
  const dot = (y) => ({ color: '#20222b', width: 3, baseWidth: 3, opacity: 1, points: [{ x: 0.5, y }] })
  await check('two dots', 2, page([dot(0.2), dot(0.6)]), 80)
  // What an older app added to the record still comes in: another stroke, a copy at another place, another dot.
  await check('three strokes only the record has', 65, page(sixty), 80, (ink) => {
    ink.strokes.push({ color: '#20222b', width: 3, opacity: 1, points: stroke(200, 31).points.map(({ x }) => ({ x: x / 4, y: 0.7 })) })
    ink.strokes.push({ ...ink.strokes[4], points: ink.strokes[4].points.map(({ x, y }) => ({ x, y: y + 0.2 })) })
    ink.strokes.push({ color: '#20222b', width: 3, opacity: 1, points: [{ x: 0.9, y: 0.9 }] })
  })
  await check('a dot only the record has', 3, page([dot(0.2), dot(0.6)]), 80, (ink) => { ink.strokes.push({ ...ink.strokes[0], points: [{ x: 0.5, y: 0.8 }] }) })
  const twice = [...sixty.slice(0, 5), stroke(2), dot(0.3), dot(0.3)]
  await check('two equal strokes and two equal dots stay two', 8, page(twice), 80)
  // The owner erased since the link was made: what comes back is only what has no other copy, as before.
  await check('one of two equal strokes erased before the join', 7, page(twice), 80, undefined, page(twice.slice(0, 7)))
  await check('one of two equal dots erased, same page', 7, page(twice), 5, undefined, page(twice.slice(0, 7)))
  for (const [name, height, lines] of [['same page', 1273, 5], ['longer record', 1273, 80], ['tall page', 12000, 600]]) {
    await check(`the friend opens it first, ${name}`, 62, page(sixty, height), lines, undefined, undefined, true)
  }
  assert.deepEqual(failures, [])
  console.log('share link ink adopt ok')
} finally {
  releaseShareLive()
  await new Promise((resolve) => http.close(resolve))
  await vite.close()
  rmSync(scratch, { recursive: true, force: true })
}
