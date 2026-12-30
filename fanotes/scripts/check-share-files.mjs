// PDFs, handwriting and text boxes in editable link shares, desktop half, against the real share server module
// (fanotes-site/share-api.mjs + share-live.mjs + share-files.mjs) in this process. Temp dirs, synthetic notes.
//   - liveInk.ts: a stroke drawn live (random id) and read back from a file (content id) is not doubled; an erase
//     reaches a stale copy of the file; strokes erased while no session ran are erased in the share (ink basis).
//   - liveFields.ts: text boxes join, change and are deleted (tombstones keep a stale copy from bringing one back).
//   - publicShareLive.ts: a bound note that is not open gets the others' strokes and boxes into its file, its own
//     offline strokes join the share, and the server says it keeps ink live (`ink: 1`).
//   - share.ts: a share is made with an owner key, its files are uploaded once, the record keeps what a note is.
// Usage: node scripts/check-share-files.mjs
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { createServer as createHttpServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const scratch = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'share-files-check-'))
const shareDir = join(scratch, 'shares')
mkdirSync(shareDir, { recursive: true })
Object.assign(process.env, {
  FANOTES_SHARE_DIR: shareDir,
  FANOTES_PROFILE_DIR: join(scratch, 'profiles'),
  FANOTES_SHARE_LIVE_MATERIALIZE_MS: '60',
  FANOTES_SHARE_LIVE_MATERIALIZE_MAX_MS: '200',
  FANOTES_SHARE_LIVE_WAIT_MS: '3000',
})
const deadline = setTimeout(() => { console.log('not ok - the whole check timed out'); process.exit(1) }, 150_000)
deadline.unref()
let failures = 0
const ok = (label, condition, detail = '') => {
  if (condition) console.log(`ok - ${label}`)
  else { failures += 1; console.log(`not ok - ${label}${detail ? `: ${detail}` : ''}`) }
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, timeout = 6000) => {
  const start = Date.now()
  while (Date.now() - start < timeout) {
    if (await check()) return true
    await sleep(40)
  }
  return false
}

const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\n%%EOF\n')
const vaultFiles = new Map([['Mathe/Blatt.pdf', PDF]])
globalThis.window ??= Object.assign(Object.create(null), {
  fanotes: { platform: 'linux', readAssetBytes: async (path) => new Uint8Array(vaultFiles.get(path) ?? Buffer.alloc(0)) },
})

const { handleShareRequest, releaseShareLive } = await import('../../fanotes-site/share-api.mjs')
const site = createHttpServer(async (request, response) => {
  if (!(await handleShareRequest(request, response, new URL(request.url, 'http://127.0.0.1')))) { response.writeHead(404); response.end() }
})
await new Promise((resolve) => site.listen(0, '127.0.0.1', resolve))
const origin = `http://127.0.0.1:${site.address().port}`
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const Y = await vite.ssrLoadModule('yjs')
const { LiveInk } = await vite.ssrLoadModule('/src/lib/collab/liveInk.ts')
const { LiveFields } = await vite.ssrLoadModule('/src/lib/collab/liveFields.ts')
const { PublicShareLive } = await vite.ssrLoadModule('/src/lib/collab/publicShareLive.ts')
const share = await vite.ssrLoadModule('/src/lib/sync/share.ts')
const shareFiles = await vite.ssrLoadModule('/src/lib/sync/shareFiles.ts')

const stroke = (x, y, color = '#1d4ed8') => ({ points: [0, 1, 2, 3].map((index) => ({ x: x + index * 0.01, y, pressure: 0.5 })), baseWidth: 3, color })

try {
  // ── liveInk.ts ──────────────────────────────────────────────────────────
  {
    const doc = new Y.Doc()
    const drawn = stroke(0.2, 0.2)
    const a = new LiveInk(doc, () => undefined)
    a.attach([])
    a.push([drawn])
    const liveId = [...doc.getMap('strokes').keys()][0]
    ok('a stroke drawn live gets a random id', liveId.startsWith('n'), liveId)
    a.destroy()
    // After a restart the file holds the stroke without its id: attaching must not add it again.
    const b = new LiveInk(doc, () => undefined)
    const merged = b.attach([JSON.parse(JSON.stringify(drawn))])
    ok('a live-drawn stroke read back from a file is not doubled', doc.getMap('strokes').size === 1 && merged.length === 1, String(doc.getMap('strokes').size))
    b.destroy()
    // The file may store the points a little rounded (v2 packs them to 1/65535): still the same stroke.
    const rounded = { ...drawn, points: drawn.points.map((point) => ({ ...point, x: Math.round(point.x * 65535) / 65535 + 0.00001, y: Math.round(point.y * 65535) / 65535 })) }
    const b2 = new LiveInk(doc, () => undefined)
    ok('a rounded copy of a live-drawn stroke is not doubled', b2.attach([rounded]).length === 1 && doc.getMap('strokes').size === 1)
    b2.push([])
    ok('an erase also marks the loose ids dead', doc.getMap('dead').size >= 2)
    b2.destroy()
    const c = new LiveInk(doc, () => undefined)
    ok('a stale copy of the file cannot bring an erased stroke back', c.attach([JSON.parse(JSON.stringify(drawn))]).length === 0 && doc.getMap('strokes').size === 0)
    c.destroy()
    // Offline erase: the stroke was in both at the last sync, the file lost it, the share still has it.
    const doc2 = new Y.Doc()
    const kept = stroke(0.1, 0.5)
    const erased = stroke(0.1, 0.6)
    const d = new LiveInk(doc2, () => undefined)
    d.attach([kept, erased])
    const basis = new Set(d.looseIds())
    d.destroy()
    const e = new LiveInk(doc2, () => undefined)
    e.eraseMissing([kept], basis)
    ok('a stroke erased while offline is erased in the share', e.attach([kept]).length === 1 && doc2.getMap('strokes').size === 1)
    e.destroy()
  }

  // ── liveFields.ts ───────────────────────────────────────────────────────
  {
    const docA = new Y.Doc()
    const docB = new Y.Doc()
    docA.on('update', (update, origin) => { if (origin !== 'b') Y.applyUpdate(docB, update, 'a') })
    docB.on('update', (update, origin) => { if (origin !== 'a') Y.applyUpdate(docA, update, 'b') })
    let seenByB = []
    const a = new LiveFields(docA, () => undefined)
    const b = new LiveFields(docB, (fields) => { seenByB = fields })
    a.attach([])
    b.attach([])
    const box = { id: 'tf-1', page: 1, x: 0.4, y: 0.3, width: 0.3, fontSize: 16, text: 'Lösung', updatedAt: 1 }
    a.push([box, { id: 'tf-empty', page: 1, x: 0, y: 0, width: 0.3, fontSize: 16, text: '' }])
    ok('a text box reaches the other side (an empty one does not)', seenByB.length === 1 && seenByB[0].text === 'Lösung')
    a.push([{ ...box, text: 'Lösung: 4', updatedAt: 2 }])
    ok('a changed text box reaches the other side', seenByB[0]?.text === 'Lösung: 4')
    a.push([])
    ok('a deleted text box is deleted on the other side', seenByB.length === 0 && docB.getMap('fdead').has('tf-1'))
    ok('a stale copy cannot bring a deleted box back', b.attach([{ ...box, updatedAt: 9 }]).length === 0)
    a.destroy()
    b.destroy()
  }

  // ── share.ts: owner key, file upload once, extras ───────────────────────
  shareFiles.enableShareFiles()
  await (await import('./lib/share-pdf-owner.mjs')).checkPdfOwner({ share, shareFiles, vite, origin, stroke, ok })
  const entry = await shareFiles.describeShareFile('Mathe/Blatt.pdf').catch(() => null)
  void entry
  const hash = createHash('sha256').update(PDF).digest('hex')
  const entries = [{ path: 'Mathe/Blatt.pdf', kind: 'file', type: 'pdf', content: '', file: { hash, mime: 'application/pdf', size: PDF.length, name: 'Blatt.pdf' }, sheet: { sourceWidth: 900, sourceHeight: 2546, pdfFrame: 2 } }]
  const published = await share.publishShare({ entries, rootPath: 'Mathe/Blatt.pdf', mode: 'edit', port: share.createFetchSharePort(), origin, vaultId: null })
  const record = published.directory.shares[0]
  ok('a share is made with an owner key, kept in the share list', /^[A-Za-z0-9_-]{43}$/u.test(record.ownerKey ?? ''))
  ok('the share list keeps the owner key', share.parseShareDirectory(share.serializeShareDirectory(published.directory)).shares[0].ownerKey === record.ownerKey)
  const head = await fetch(`${origin}/api/v1/share/${record.id}/files/${hash}`, { method: 'HEAD' })
  ok('the PDF is uploaded with the share', head.status === 200, String(head.status))
  const parsed = share.parseSharePayload(JSON.stringify((await (await fetch(`${origin}/api/v1/share/${record.id}`)).json())))
  ok('the joiner reads what the note is and its file', parsed?.notes[0]?.type === 'pdf' && parsed.notes[0].file?.hash === hash && parsed.notes[0].sheet?.pdfFrame === 2)
  ok('the title of a PDF note is its file name', parsed?.notes[0]?.title === 'Blatt')
  const bytes = await shareFiles.downloadShareFile(record.id, parsed.notes[0].file, origin)
  ok('the joiner downloads the same bytes', Buffer.from(bytes).equals(PDF))
  const stoppedWithoutKey = await fetch(`${origin}/api/v1/share/${record.id}`, { method: 'DELETE' })
  ok('nobody without the owner key stops the share', stoppedWithoutKey.status === 403)

  // N1-SH1: the record is stored, then the file upload fails (too big, network): the owner key never reaches the
  // share list, so the share would stay on the server with nobody able to stop it.
  const failedId = createHash('sha256').update('a share whose file upload fails').digest('hex').slice(0, 32)
  const seen = []
  const watching = { exchange: async (request) => { const response = await share.createFetchSharePort().exchange(request); seen.push(`${request.method} ${response.status}`); return response } }
  const failure = await share.publishShare({
    entries, rootPath: 'Mathe/Blatt.pdf', mode: 'edit', port: watching, origin, vaultId: null, id: failedId,
    uploadFiles: async () => { throw new Error('Die Datei ist zu groß.') },
  }).then(() => null, (error) => error)
  ok('a failed file upload fails the share', failure instanceof Error && failure.message.includes('Die Datei ist zu groß.'), String(failure?.message))
  const leftover = await fetch(`${origin}/api/v1/share/${failedId}`)
  ok('a share whose upload failed is not left on the server', leftover.status === 404 || leftover.status === 410, `${leftover.status} ${seen.join(', ')}`)

  // ── publicShareLive.ts: a bound PDF note that is not open ───────────────
  const pages = new Map()
  const written = []
  const device = (name) => {
    const state = new Map()
    const files = new Map([['Mathe/Blatt.pdf', '']])
    const host = {
      vaultId: async () => `${name}`.padEnd(16, 'a').replace(/[^a-f0-9]/gu, 'a'),
      readState: async (id) => state.get(id) ?? null,
      writeState: async (id, json) => { if (json === null) state.delete(id); else state.set(id, json) },
      readFile: async (path) => (files.has(path) ? files.get(path) : null),
      writeFile: async (path, text) => { files.set(path, text) },
      readPage: async (path) => pages.get(`${name}:${path}`) ?? { drawing: null, fields: [] },
      writePage: async (path, page) => {
        const current = pages.get(`${name}:${path}`) ?? { drawing: null, fields: [] }
        pages.set(`${name}:${path}`, { drawing: page.drawing ?? current.drawing, fields: page.fields ?? current.fields })
        written.push(`${name}:${path}`)
      },
      isOpen: () => false,
      origin: () => origin,
    }
    return { host, files, state }
  }
  const ownerDevice = device('a1')
  const ownerLive = new PublicShareLive()
  await ownerLive.attach(ownerDevice.host)
  const join = (name) => ownerLive.join(record.id, { name })
  const { token } = await join('fabio')
  // The owner drew two strokes while no session ran.
  // Beside them, handwriting of a section nobody can read: an entry without id and edges (src/lib/inkSections.ts).
  const unread = [{ hidden: { widthPx: 900, heightPx: 200, strokes: [stroke(0.3, 0.3)] } }]
  pages.set('a1:Mathe/Blatt.pdf', { drawing: { schemaVersion: 1, title: 'Handschrift', sourceWidth: 900, sourceHeight: 2546, strokes: [stroke(0.2, 0.1), stroke(0.2, 0.2)], sections: structuredClone(unread) }, fields: [] })
  await ownerLive.bind({ shareId: record.id, sharePath: 'Mathe/Blatt.pdf', vaultPath: 'Mathe/Blatt.pdf', role: 'owner', name: 'fabio', token, basis: '' })
  ok('the server keeps the note\'s ink live', await until(() => ownerLive.inkLiveFor('Mathe/Blatt.pdf')))
  const stateOf = async () => {
    const answer = await (await fetch(`${origin}/api/v1/share/${record.id}/live/state?c=${encodeURIComponent('Mathe/Blatt.pdf')}&since=0`)).json()
    const doc = new Y.Doc()
    Y.applyUpdate(doc, Buffer.from(answer.snapshot.d, 'base64'))
    return doc
  }
  ok('strokes drawn while no session ran join the share', await until(async () => (await stateOf()).getMap('strokes').size === 2))

  // Somebody else draws and adds a text box; the owner's note is not open: its file gets them.
  const other = new Y.Doc()
  Y.applyUpdate(other, Y.encodeStateAsUpdate(await stateOf()))
  const { token: annaToken } = await join('anna')
  const vector = Y.encodeStateVector(other)
  other.transact(() => {
    const item = new Y.Map()
    item.set('j', JSON.stringify(stroke(0.5, 0.5, '#dc2626')))
    item.set('o', Date.now())
    other.getMap('strokes').set('nanna1', item)
    other.getMap('fields').set('tf-anna', JSON.stringify({ id: 'tf-anna', page: 1, x: 0.5, y: 0.5, width: 0.3, fontSize: 16, text: 'von Anna', updatedAt: 5 }))
  })
  const sent = await fetch(`${origin}/api/v1/share/${record.id}/live/send`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-FaNotes-Share-Token': annaToken },
    body: JSON.stringify({ c: 'Mathe/Blatt.pdf', k: 'u', d: Buffer.from(Y.encodeStateAsUpdate(other, vector)).toString('base64'), f: 'anna-device' }),
  })
  ok('the other person\'s stroke is accepted', sent.status === 200, String(sent.status))
  const ownerPage = () => pages.get('a1:Mathe/Blatt.pdf')
  ok('the owner\'s file gets the other person\'s stroke (note not open)', await until(() => ownerPage()?.drawing?.strokes?.length === 3), JSON.stringify(ownerPage()?.drawing?.strokes?.length))
  ok('the owner\'s file gets the other person\'s text box', await until(() => ownerPage()?.fields?.some((field) => field.text === 'von Anna')))
  ok('the page geometry of the owner\'s file stays', ownerPage()?.drawing?.sourceHeight === 2546)
  ok('what the owner\'s app cannot read of a section stays in the owner\'s file, once', JSON.stringify(ownerPage()?.drawing?.sections) === JSON.stringify(unread), JSON.stringify(ownerPage()?.drawing?.sections)?.slice(0, 120))

  // The owner quits, erases one of the first strokes offline, starts again: the erase reaches the share.
  await ownerLive.persistNow()
  ownerLive.detach()
  await sleep(100)
  const page = ownerPage()
  pages.set('a1:Mathe/Blatt.pdf', { ...page, drawing: { ...page.drawing, strokes: page.drawing.strokes.filter((item) => item.points?.[0]?.y !== 0.1) } })
  const again = new PublicShareLive()
  await again.attach(ownerDevice.host)
  ok('a stroke erased offline is erased in the share after the restart', await until(async () => (await stateOf()).getMap('strokes').size === 2, 8000), String((await stateOf()).getMap('strokes').size))
  const recordStrokes = async () => (await (await fetch(`${origin}/api/v1/share/${record.id}`)).json()).notes[0].ink?.strokes?.length
  ok('the record for older clients follows', await until(async () => (await recordStrokes()) === 2), String(await recordStrokes()))
  again.detach()
  assert.ok(true)
} catch (error) {
  ok('check finished', false, error instanceof Error ? error.stack?.slice(0, 600) : String(error))
} finally {
  releaseShareLive()
  await vite.close()
  await new Promise((resolve) => site.close(resolve))
  rmSync(scratch, { recursive: true, force: true })
}
console.log(failures ? `${failures} check(s) failed` : 'share files checks passed')
process.exit(failures ? 1 : 0)
