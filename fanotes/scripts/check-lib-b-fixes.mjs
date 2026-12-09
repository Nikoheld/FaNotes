// Regression checks for the beta8 "lib-b" findings (#74 #76 #77 #78 #79 #80 #81 #82), all on synthetic data.
// Run: node scripts/check-lib-b-fixes.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const workspace = path.join(appRoot, '..')
const require = createRequire(import.meta.url)
const JSZip = require('jszip')
const server = await createServer({ root: workspace, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}
const read = (relative) => fs.readFileSync(path.join(workspace, relative), 'utf8')

try {
  const sanitize = await server.ssrLoadModule('/fanotes/src/writing/model/sanitize.ts')
  const storage = await server.ssrLoadModule('/fanotes/src/writing/storage.ts')
  const exporter = await server.ssrLoadModule('/fanotes/src/writing/export/index.ts')
  const defaults = await server.ssrLoadModule('/fanotes/src/writing/model/defaults.ts')
  const keys = await server.ssrLoadModule('/fanotes/src/writing/model/keys.ts')
  const gestures = await server.ssrLoadModule('/src/lib/handGestures.ts')

  await test('#81 a paragraph over 200,000 characters and over 20,000 runs keeps every character', () => {
    const long = 'a'.repeat(250_000)
    assert.equal(sanitize.sanitizeRuns([{ text: long }]).map((run) => run.text).join('').length, 250_000)
    const many = Array.from({ length: 25_000 }, (_, index) => ({ text: 'x', m: index % 2 ? { b: true } : undefined }))
    assert.equal(sanitize.sanitizeRuns(many).map((run) => run.text).join('').length, 25_000)
  })

  const scene = (patch = {}) => ({
    format: 'fanotes-story-scene-v1', id: 'scene00000001',
    paragraphs: [{ id: 'para00000001', key: 'a', v: { dev1: 1 }, style: 'body', runs: [{ text: 'Hallo' }] }],
    comments: { comm00000001: { id: 'comm00000001', author: 'A', at: '2026-12-01T10:00:00.000Z', text: 'Text' } },
    ...patch,
  })
  const withComment = (resolved, text = 'Text') => scene({ comments: { comm00000001: { id: 'comm00000001', author: 'A', at: '2026-12-01T10:00:00.000Z', text, ...(resolved ? { resolved: true } : {}) } } })
  const journalStore = new Map()
  globalThis.localStorage = { getItem: (key) => journalStore.get(key) ?? null, setItem: (key, value) => { journalStore.set(key, value) }, removeItem: (key) => { journalStore.delete(key) } }
  const manifest = defaults.newStory({ title: 'J', author: 'A', language: 'de', deviceId: 'dev1', now: new Date('2026-12-01T00:00:00Z') }).manifest
  const recover = (journalScene, base, diskScene) => {
    storage.writeJournal('/v/J.story', { manifest: null, scenes: [journalScene], bases: [base] })
    const project = { manifest, scenes: new Map([[diskScene.id, diskScene]]) }
    return storage.recoverJournal('/v/J.story', project)
  }

  await test('#80 a stale journal comment does not override a newer disk flag', () => {
    // Journal is unchanged since its base (open); another device resolved the comment on disk.
    const result = recover(withComment(false), withComment(false), withComment(true))
    assert.equal(result.scenes.get('scene00000001').comments.comm00000001.resolved, true)
  })
  await test('#80 a comment the writer really changed before the crash still wins', () => {
    const result = recover(withComment(false, 'Neu'), withComment(false), withComment(false))
    assert.equal(result.scenes.get('scene00000001').comments.comm00000001.text, 'Neu')
  })

  await test('#74 a chapter break after a drop-cap paragraph stays in the last paragraph', async () => {
    const base = defaults.newStory({ title: 'D', author: 'A', language: 'de-CH', deviceId: 'dev1', now: new Date('2026-12-01T00:00:00Z') })
    const book = structuredClone(base.manifest)
    book.styles.first = { ...book.styles.first, dropCap: 3 }
    const scenes = new Map()
    const make = (sceneId, texts) => {
      const list = keys.keysBetween(null, null, texts.length)
      scenes.set(sceneId, { format: 'fanotes-story-scene-v1', id: sceneId, paragraphs: texts.map((text, index) => ({ id: `${sceneId}p${index}`, key: list[index], v: { dev1: 1 }, style: index === 0 ? 'first' : 'body', runs: [{ text }] })) })
      return { id: sceneId, kind: 'scene', title: sceneId }
    }
    book.binder = [
      { id: 'chap00000001', kind: 'chapter', title: 'Eins', children: [make('scene00000001', ['Erster Absatz.']), make('scene00000002', ['Der letzte Absatz des Kapitels.'])] },
      { id: 'chap00000002', kind: 'chapter', title: 'Zwei', children: [make('scene00000003', ['Neues Kapitel.'])] },
    ]
    const loadFont = async (file) => new Uint8Array(fs.readFileSync(path.join(appRoot, 'public/writing/fonts', file)))
    const result = await exporter.exportStory({ manifest: book, scenes }, 'docx', { loadFont, now: new Date('2026-12-01T00:00:00Z') })
    const xml = await (await JSZip.loadAsync(result.bytes)).file('word/document.xml').async('string')
    assert.ok(xml.includes('w:dropCap="drop"'), 'drop cap present')
    const paragraphs = xml.match(/<w:p>[\s\S]*?<\/w:p>/gu) ?? []
    const withBreak = paragraphs.filter((entry) => entry.includes('<w:sectPr'))
    assert.ok(withBreak.length >= 1)
    assert.ok(withBreak.every((entry) => !entry.includes('w:framePr')), 'the section break is not inside a frame paragraph')
    assert.ok(withBreak.some((entry) => entry.includes('letzte Absatz') || entry.includes('etzte Absatz')), 'it sits in the rest-of-text paragraph')
  })

  await test('#79 a third finger added or lifted never jumps the sheet', () => {
    let state = gestures.createHandGestureState()
    const step = (id, phase, x, y) => { const update = gestures.handGestureSample(state, { id, phase, pointerType: 'touch', x, y }); state = update.state; return update }
    step(1, 'down', 0, 0)
    step(2, 'down', 100, 0)
    assert.equal(step(3, 'down', 400, 300).frame, null, 'adding a finger re-baselines')
    assert.equal(step(3, 'up', 400, 300).frame, null, 'lifting it re-baselines')
    assert.ok(step(2, 'move', 160, 0).frame.pinch > 1, 'the two-finger pinch continues')
  })

  await test('#78 putSample settles on commit, and rejects when the transaction aborts', async () => {
    const make = (outcome) => {
      const calls = []
      globalThis.indexedDB = {
        open: () => {
          const request = {}
          queueMicrotask(() => {
            const database = {
              objectStoreNames: { contains: () => true },
              close: () => calls.push('close'),
              transaction: () => {
                const transaction = {}
                const putRequest = { result: 'key' }
                transaction.objectStore = () => ({ put: () => { queueMicrotask(() => { putRequest.onsuccess?.() ; queueMicrotask(() => (outcome === 'commit' ? transaction.oncomplete?.() : transaction.onabort?.())) }); return putRequest } })
                return transaction
              },
            }
            request.result = database
            request.onsuccess?.()
          })
          return request
        },
      }
      return calls
    }
    const db = await server.ssrLoadModule('/src/lib/db.ts')
    make('commit')
    assert.equal(await db.putSample({ id: 's' }), 'key')
    make('abort')
    await assert.rejects(db.putSample({ id: 's' }), /abgebrochen/u)
  })

  await test('#77 every German recognition reason has an English catalog entry', () => {
    const catalog = JSON.parse(read('fanotes/resources/i18n/en.json'))
    const source = read('src/lib/recognition.ts')
    const region = source.slice(source.indexOf('const textReasons: string[]'), source.indexOf('const confidence = Math.round(clamp(54 + margin'))
    const reasons = new Set([...region.matchAll(/(?:Reasons\.(?:push|unshift)\(\s*|\?\s*|:\s*|\?\?\s*)'([^'$]{4,})'/gu)].map((match) => match[1]))
    for (const known of ['zusammenhängende Buchstaben', 'sinnvolle Wortfolge', 'Wortabstände', 'Buchstabenfolge', 'Zeichenanordnung', 'zuletzt verwendeter Modus', 'bekanntes vollständiges Wort', 'stabiler Textpräfix', 'gemeinsame Textgrundlinie']) assert.ok(reasons.has(known), `scan finds ${known}`)
    const missing = [...reasons].filter((reason) => !['math', 'text'].includes(reason) && !(reason in catalog))
    assert.deepEqual(missing, [])
  })

  await test('#82 the feature cache key includes the augmentation flag', () => {
    const line = read('src/lib/recognition.ts').split('\n').find((entry) => entry.includes('const cacheKey = `${sample.id}'))
    assert.ok(line && line.includes('augment'), line)
  })

  await test('#76 main.tsx renders even when the catalog promise rejects', () => {
    assert.match(read('src/main.tsx'), /initializeGlyphenWerkLocalization\(\)\.then\(render, render\)|\.catch\(/u)
  })
} finally {
  await server.close()
}

for (const [status, name, error] of results) {
  console.log(`${status}  ${name}`)
  if (error) console.log(`      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`)
}
const failed = results.filter(([status]) => status === 'FAIL').length
console.log(`${results.length - failed}/${results.length} passed`)
if (failed) process.exit(1)
