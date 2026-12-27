// Bug hunt 4 regressions (desktop): sync cycles bound to the vault they started in (V1), trash undo per vault (V2),
// exclusion lists per vault (V3), the vault switch config rollback (V5), PDFium re-open after the sidecar dropped a
// document (PD1), one /Rotate model for view, raster and export (PD2), German PDF messages (PD4/PD5), and the
// add-on hardening (AD1-AD5). The AD1/AD2 part also runs a real module worker from a blob: URL in Electron on a
// file:// page under Xvfb (skipped without Electron or xvfb-run unless FANOTES_CHECK_REQUIRE_ELECTRON=1).
// Everything is synthetic, in a temp dir.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

const vite = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bughunt-4-'))
try {
  await test('V1 sync host: a cycle bound to vault A cannot read, write, remove or scan once the root is B', async () => {
    const { createSyncHost } = require('../electron/sync.cjs')
    const rootA = path.join(tmp, 'A'); const rootB = path.join(tmp, 'B')
    fs.mkdirSync(rootA); fs.mkdirSync(rootB)
    fs.writeFileSync(path.join(rootA, 'a.md'), 'from A')
    fs.writeFileSync(path.join(rootB, 'b.md'), 'from B')
    let current = rootA
    const host = createSyncHost({ vaultRoot: async () => current, userDataDirectory: path.join(tmp, 'ud'), safeStorage: { isEncryptionAvailable: () => false } })
    const idA = await host.vaultId()
    assert.equal(Buffer.from(await host.read('a.md', idA)).toString(), 'from A')
    assert.equal((await host.scan(idA)).some((entry) => entry.path === 'a.md'), true)
    current = rootB // the vault switch happened in main while the cycle is still running
    await assert.rejects(host.read('b.md', idA), /Vault wurde gewechselt/u)
    await assert.rejects(host.scan(idA), /Vault wurde gewechselt/u)
    await assert.rejects(host.write('from-remote-A.md', new Uint8Array([1, 2, 3]), Date.now(), idA), /Vault wurde gewechselt/u)
    await assert.rejects(host.remove('b.md', idA), /Vault wurde gewechselt/u)
    assert.equal(fs.existsSync(path.join(rootB, 'from-remote-A.md')), false, 'nothing of vault A is written into vault B')
    assert.equal(fs.readFileSync(path.join(rootB, 'b.md'), 'utf8'), 'from B', 'vault B file untouched')
    const idB = await host.vaultId()
    assert.notEqual(idA, idB)
    await host.write('ok.md', new Uint8Array([1]), Date.now(), idB)
    assert.equal(fs.existsSync(path.join(rootB, 'ok.md')), true, 'the id of the current vault is accepted')
    await host.write('legacy.md', new Uint8Array([1]), Date.now()) // callers without an id keep working
  })

  await test('V1 engine: every file operation carries the id of the vault the engine is bound to', async () => {
    globalThis.window ??= { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }
    const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
    const calls = []
    const host = {
      vaultId: async () => 'vault-a',
      scan: async (...args) => { calls.push(['scan', args]); return [] },
      read: async (...args) => { calls.push(['read', args]); return new Uint8Array() },
      write: async (...args) => { calls.push(['write', args]); return { path: args[0], size: 0, mtimeMs: 0, ctimeMs: 0 } },
      remove: async (...args) => { calls.push(['remove', args]) },
      readState: async () => null, writeState: async () => {}, readSecrets: async () => null, writeSecrets: async () => {},
    }
    const engine = new SyncEngine({})
    engine.attach(host, { automatic: () => false })
    engine.vaultId = 'vault-a'
    await engine.host.scan(); await engine.host.read('x.md'); await engine.host.write('x.md', new Uint8Array(), 5); await engine.host.remove('x.md')
    assert.deepEqual(calls.map(([name, args]) => [name, args.at(-1)]), [['scan', 'vault-a'], ['read', 'vault-a'], ['write', 'vault-a'], ['remove', 'vault-a']])
    assert.equal(calls[2][1][0], 'x.md'); assert.equal(calls[2][1][2], 5)
    engine.vaultId = 'vault-b' // switchVault() after the running cycle ended
    await engine.host.read('y.md')
    assert.equal(calls.at(-1)[1].at(-1), 'vault-b')
    engine.dispose()
  })

  await test('V2 trash undo: snapshots are per vault, a token of vault A restores nothing in vault B', async () => {
    const trashUndo = require('../electron/trash-undo.cjs')
    const main = read('electron/main.cjs')
    assert.match(main, /const trashUndoDir = \(\) => path\.join\(trashUndoRoot\(\), `vault-\$\{vaultExclusionLists\.vaultKey\(currentVaultPath \|\| ''\)\}`\)/u)
    const base = path.join(tmp, 'undo')
    const dirA = path.join(base, 'vault-a'); const dirB = path.join(base, 'vault-b')
    const source = path.join(tmp, 'note.md'); fs.writeFileSync(source, 'secret of A')
    const token = await trashUndo.snapshot(dirA, [{ relativePath: 'Note.md', absolutePath: source }])
    assert.ok(token)
    const rootB = path.join(tmp, 'restoreB'); fs.mkdirSync(rootB)
    await assert.rejects(trashUndo.restore(dirB, token, async (rel) => path.join(rootB, rel)), /Rückgängig ist nicht mehr möglich/u)
    assert.deepEqual(fs.readdirSync(rootB), [], 'nothing restored into vault B')
    const rootA = path.join(tmp, 'restoreA'); fs.mkdirSync(rootA)
    assert.deepEqual(await trashUndo.restore(dirA, token, async (rel) => path.join(rootA, rel)), ['Note.md'])
  })

  await test('V3 exclusion lists: per vault, migrated to the current vault only, other vaults start empty', async () => {
    const lists = require('../electron/vault-exclusions.cjs')
    const base = { syncExcludedFolders: 'Privat\nTresor', mcpExcludedFolders: 'Geheim', theme: 'dark' }
    // Legacy config (no map): the global values move to the current vault.
    const migrated = lists.recordFor({}, '/vaults/a', base)
    assert.deepEqual(lists.applyFor(migrated, '/vaults/a', { theme: 'dark' }), { theme: 'dark', syncExcludedFolders: 'Privat\nTresor', mcpExcludedFolders: 'Geheim' })
    assert.deepEqual(lists.applyFor(migrated, '/vaults/b', base), { theme: 'dark', syncExcludedFolders: '', mcpExcludedFolders: '' }, 'vault B does not inherit vault A paths')
    // Switch A -> B -> edit B -> back to A.
    let map = lists.recordFor(migrated, '/vaults/a', base)
    const inB = lists.applyFor(map, '/vaults/b', base)
    map = lists.recordFor(map, '/vaults/b', { ...inB, syncExcludedFolders: 'Nur-B' })
    assert.equal(lists.applyFor(map, '/vaults/a', inB).syncExcludedFolders, 'Privat\nTresor')
    assert.equal(lists.applyFor(map, '/vaults/b', base).syncExcludedFolders, 'Nur-B')
    assert.deepEqual(lists.sanitizeMap({ 'not-a-key': { syncExcludedFolders: 'x' }, [lists.vaultKey('/v')]: { syncExcludedFolders: 5, mcpExcludedFolders: 'ok' } }), { [lists.vaultKey('/v')]: { mcpExcludedFolders: 'ok' } })
    const main = read('electron/main.cjs')
    assert.match(main, /vaultExclusions = vaultExclusionLists\.recordFor\(vaultExclusions, vaultPath, settings\)/u, 'every config write records the lists of its vault')
    assert.match(main, /parsed\.vaultExclusions === undefined/u, 'legacy configs are migrated on load')
    assert.match(main, /applyFor\(vaultExclusions, validatedVaultPath, previousSettings\)/u, 'the vault switch loads the lists of the new vault')
  })

  await test('V5 vault switch: a failure after the config write puts the old vault back into the config', async () => {
    const main = read('electron/main.cjs')
    assert.match(main, /configPointsToCandidate = true/u)
    assert.match(main, /if \(configPointsToCandidate\) \{\s*await persistConfig\(\{\s*vaultPath: previousVaultPath,/u)
  })

  await test('PD1 PDFium: a document the sidecar evicted is sent again instead of failing the page', async () => {
    const stub = path.join(tmp, 'fanotes-pdfium'); fs.writeFileSync(stub, '#!/bin/sh\nexit 0\n'); fs.chmodSync(stub, 0o755)
    process.env.FANOTES_PDFIUM_BIN = stub
    const { createPdfiumHost } = require('../electron/pdfium.cjs')
    const frame = (header, payload = Buffer.alloc(0)) => {
      const json = Buffer.from(JSON.stringify(header)); const out = Buffer.alloc(8 + json.length + payload.length)
      out.writeUInt32LE(json.length, 0); json.copy(out, 4); out.writeUInt32LE(payload.length, 4 + json.length); payload.copy(out, 8 + json.length); return out
    }
    const opens = []
    const sidecar = () => {
      const child = new EventEmitter(); child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {}
      const held = []; let buffered = Buffer.alloc(0)
      child.stdin.on('data', (chunk) => {
        buffered = Buffer.concat([buffered, chunk])
        for (;;) {
          if (buffered.length < 4) return
          const hl = buffered.readUInt32LE(0); if (buffered.length < 8 + hl) return
          const pl = buffered.readUInt32LE(4 + hl); if (buffered.length < 8 + hl + pl) return
          const header = JSON.parse(buffered.toString('utf8', 4, 4 + hl)); buffered = buffered.subarray(8 + hl + pl)
          if (header.op === 'open') {
            opens.push(header.key); held.push(header.key)
            while (held.length > 4) held.shift() // MAX_DOCS = 4: the oldest is dropped
            child.stdout.write(frame({ id: header.id, ok: true }))
          } else if (!held.includes(header.key)) child.stdout.write(frame({ id: header.id, ok: false, error: 'Das PDF ist nicht geöffnet.' }))
          else child.stdout.write(frame({ id: header.id, ok: true, width: 1, height: 1 }, Buffer.from([1, 2, 3, 4])))
        }
      })
      return child
    }
    const host = createPdfiumHost(sidecar)
    const request = (key) => ({ key, pageIndex: 0, pixelWidth: 1, pixelHeight: 1, pagePixelWidth: 1, pagePixelHeight: 1, originX: 0, originY: 0, rotation: 0, password: '', readBytes: async () => Buffer.from('%PDF') })
    for (let index = 0; index < 6; index += 1) assert.ok((await host.renderPdfPage(request(`doc${index}.pdf`))).rgba)
    const again = await host.renderPdfPage(request('doc0.pdf')) // evicted by now
    assert.ok(again.rgba, 'the first document renders again')
    assert.equal(opens.filter((key) => key === 'doc0.pdf').length, 2, 'it was opened a second time')
    assert.equal(again.unavailable, undefined)
  })

  await test('PD2 rotation frames: existing ink keeps its place on /Rotate pages, new notes get the page frame', async () => {
    const pdfLib = await import(path.join(root, 'node_modules/pdf-lib/cjs/index.js')).then((module) => module.default ?? module)
    const pdfjs = await import(path.join(root, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs'))
    const { pdfViewRotation, pdfiumRotation, pdfHasOwnRotation } = await vite.ssrLoadModule('/src/lib/pdfViewRotation.ts')
    const doc = await pdfLib.PDFDocument.create()
    doc.addPage([600, 800]).setRotation(pdfLib.degrees(90))
    doc.addPage([600, 800])
    const loaded = await pdfjs.getDocument({ data: new Uint8Array(await doc.save()), useSystemFonts: false, verbosity: 0 }).promise
    const rotated = await loaded.getPage(1); const plain = await loaded.getPage(2)
    const sameMatrix = (a, b, message) => assert.deepEqual(a.transform.map((value) => Math.round(value * 1e6) / 1e6), b.transform.map((value) => Math.round(value * 1e6) / 1e6), message)

    // Before the fix every viewer asked pdf.js for rotation = viewer turn, which drops the page's /Rotate.
    const before = (turn) => rotated.getViewport({ scale: 1, rotation: turn })
    assert.equal(before(0).width, 600, 'premise: the old viewer showed the page without its /Rotate')
    // A note that already has ink (legacy frame): the same viewport as before, so the ink sits on the same content.
    for (const turn of [0, 90, 180, 270]) {
      const legacy = rotated.getViewport({ scale: 1, rotation: pdfViewRotation(rotated, turn, true) })
      sameMatrix(legacy, before(turn), `legacy frame, turn ${turn}: same viewport as the old viewer`)
      const inkAt = [0.3 * before(turn).width, 0.2 * before(turn).height] // where the user put ink, on screen
      assert.deepEqual(legacy.convertToPdfPoint(...inkAt).map(Math.round), before(turn).convertToPdfPoint(...inkAt).map(Math.round), `turn ${turn}: the ink still sits on the same spot of the page content`)
    }
    // New notes: the page shows the way it prints, and /Rotate 90 is the same view as a viewer turn of 90.
    const fresh = rotated.getViewport({ scale: 1, rotation: pdfViewRotation(rotated, 0, false) })
    assert.equal(fresh.width, 800)
    sameMatrix(fresh, plain.getViewport({ scale: 1, rotation: 90 }), '/Rotate 90 == viewer turn 90 on an unrotated page')
    sameMatrix(rotated.getViewport({ scale: 1, rotation: pdfViewRotation(rotated, 90, false) }), plain.getViewport({ scale: 1, rotation: 180 }))
    // Unrotated pages are the same in both frames.
    for (const legacy of [true, false]) sameMatrix(plain.getViewport({ scale: 1, rotation: pdfViewRotation(plain, 90, legacy) }), plain.getViewport({ scale: 1, rotation: 90 }))
    // PDFium adds /Rotate itself: the page frame hands it the bare turn, the legacy frame cancels /Rotate.
    assert.equal(pdfiumRotation(rotated, 0, false), 0)
    assert.equal(pdfiumRotation(rotated, 0, true), 270)
    assert.equal(pdfiumRotation(rotated, 90, true), 0)
    assert.equal(pdfiumRotation(plain, 90, true), 90)
    assert.equal(pdfHasOwnRotation([plain]), false); assert.equal(pdfHasOwnRotation([plain, rotated]), true)
    for (const file of ['src/lib/pdfPagePainter.ts', 'src/lib/pdfPrepare.ts', 'src/components/PdfNoteView.tsx']) {
      assert.doesNotMatch(read(file), /getViewport\(\{[^}]*rotation: (?:0|rotation|used|usedRotation)\b/u, `${file}: no viewer viewport ignores /Rotate by accident`)
    }
  })

  await test('PD2 frame marker: old notes with ink stay legacy, blank notes get the page frame, the marker survives saves', async () => {
    const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
    const frame = await vite.ssrLoadModule('/src/lib/pdfFrame.ts')
    const famdCjs = require('../electron/famd.cjs')
    const ink = { strokes: [{ points: [{ x: 0.2, y: 0.3 }] }] }
    const note = (payload, encoding = 'v1') => famd.serializeFamd('', { ...famd.emptyFamdPayload(), ...payload }, encoding)
    const blank = note({})
    const withInk = note({ ink })
    const withFields = note({ textFields: [{ id: 'a', page: 1, left: 1, top: 1, width: 10, fontSize: 12, text: 'hello', color: '#000' }] })
    assert.equal(frame.pdfNoteFrame(blank), 'page', 'a note nobody wrote on gets the new frame')
    for (const existing of [withInk, withFields]) assert.equal(frame.pdfNoteFrame(existing), 'legacy', 'a note that holds placed content keeps the old frame')
    assert.equal(frame.pdfNoteFrame(blank, true), 'legacy', 'side pages in use keep the old frame')
    for (const encoding of ['v1', 'v2']) {
      const stamped = frame.writePdfFrameIntoNote(note({ ink }, encoding), 'legacy')
      assert.equal(frame.pdfFrameMarker(stamped), 1)
      assert.equal(frame.pdfNoteFrame(stamped), 'legacy')
      const newer = frame.writePdfFrameIntoNote(note({}, encoding), 'page')
      assert.equal(frame.pdfFrameMarker(newer), 2)
      // The first stroke of a note stamped as new does not turn it into an old one.
      const drawn = famdCjs.composeFamdCompanion(newer, '', ink, 'blank')
      assert.equal(famdCjs.parseFamd(drawn).payload.pdfFrame, 2, `${encoding}: the main-process save keeps the marker`)
      assert.equal(frame.pdfNoteFrame(drawn), 'page', `${encoding}: still the new frame with ink in it`)
      const resaved = famd.serializeFamd('text', famd.parseFamd(drawn).payload, encoding)
      assert.equal(famd.parseFamd(resaved).payload.pdfFrame, 2, `${encoding}: the renderer save keeps the marker`)
    }
    const main = read('electron/main.cjs')
    assert.match(main, /payload\?\.pdfFrame === 1 \|\| payload\?\.pdfFrame === 2\) return \{ frame: payload\.pdfFrame === 1 \? 'legacy' : 'page', marked: true \}/u, 'the marker wins in the main process')
    assert.match(main, /holds \|\| sideExists \? 'legacy' : 'page'/u)
    const view = read('src/components/PdfNoteView.tsx')
    assert.match(read('src/components/SubjectBookPane.tsx'), /frameMode="legacy"/u, 'a subject book keeps the old frame (its ink lives elsewhere)')
    assert.match(view, /adoptWhenFrameKnownRef\.current = \(\) =>/u, 'the document is adopted only once the frame is known, so no page is laid out in the wrong frame')
    assert.match(read('src/lib/noteExport/nonTextNote.ts'), /frame: await noteInkFrame\(context\.pdfPath\)/u, 'the export uses the same frame')
  })

  await test('PD4/PD5 encrypted PDFs: German messages instead of a broken export or pdf-lib English', async () => {
    const pdfLib = await import(path.join(root, 'node_modules/pdf-lib/cjs/index.js')).then((module) => module.default ?? module)
    const doc = await pdfLib.PDFDocument.create(); doc.addPage([200, 200])
    doc.context.trailerInfo.Encrypt = doc.context.register(doc.context.obj({ Filter: 'Standard', V: 1, R: 2 }))
    const encrypted = new Uint8Array(await doc.save({ useObjectStreams: false }))
    const { buildPdfWithPages, ENCRYPTED_PDF_PAGES_MESSAGE } = await vite.ssrLoadModule('/src/lib/pdfPageOrder.ts')
    await assert.rejects(buildPdfWithPages(encrypted, [1]), (error) => error.message === ENCRYPTED_PDF_PAGES_MESSAGE && /Passwort/u.test(error.message))
    const { exportAnnotatedPdfNote, ENCRYPTED_PDF_EXPORT_MESSAGE } = await vite.ssrLoadModule('/src/lib/noteExport/pdfNote.ts')
    // Nothing to draw: the protected file is exported as it is (the default export dialog has annotations on).
    const plainExport = await exportAnnotatedPdfNote({ original: encrypted, snapshot: null, marks: [], loadFont: async () => new Uint8Array() })
    assert.deepEqual([...plainExport], [...encrypted], 'an encrypted PDF without marks exports unchanged')
    // Marks cannot be drawn into it: the German message.
    const marked = { paperWidth: 100, paperHeight: 100, smoothing: 0, pages: [{ page: 1, side: false, left: 0, top: 0, width: 100, height: 100, rotation: 0 }], strokes: [], fields: [{ id: 'f', page: 1, left: 5, top: 5, width: 50, fontSize: 12, text: 'Hallo' }] }
    await assert.rejects(exportAnnotatedPdfNote({ original: encrypted, snapshot: marked, marks: [], loadFont: async () => new Uint8Array() }), (error) => error.message === ENCRYPTED_PDF_EXPORT_MESSAGE)
  })

  await test('PD3 page organizer: thumbnails only exist near the viewport', async () => {
    const source = read('src/components/PdfPageOrganizer.tsx')
    assert.match(source, /new IntersectionObserver/u)
    assert.match(source, /if \(!near\) \{\s*if \(canvas\) \{ canvas\.width = 0; canvas\.height = 0 \}/u, 'far tiles release their bitmap')
  })

  await test('AD3 commands permission is an allow-list', async () => {
    const { addonMayRunAppCommand } = await vite.ssrLoadModule('/src/lib/addons/appBridge.ts')
    for (const id of ['insert-date', 'duplicate-note', 'toggle-task', 'new-note', 'daily']) assert.equal(addonMayRunAppCommand(id), false, id)
    assert.equal(addonMayRunAppCommand('calendar'), true)
  })

  await test('AD5 add-on net fetch: every hop stays inside networkHosts (initial check; redirects reuse it)', async () => {
    const { fetchForAddon, hostMatchesPattern } = require('../electron/addons.cjs')
    assert.equal(hostMatchesPattern('api.example.com', '*.example.com'), true)
    assert.equal(hostMatchesPattern('example.com', '*.example.com'), false)
    assert.equal(hostMatchesPattern('Api.Example.com', 'api.example.com'), true)
    await assert.rejects(fetchForAddon('https://other.example.net/x', { method: 'GET', headers: {}, allowedHosts: ['api.example.com'] }), /networkHosts/u)
    const source = read('electron/addons.cjs')
    assert.match(source, /resolve\(fetchForAddon\(next, init, redirectsLeft - 1\)\)/u, 'the redirect target goes through the same check, with the same allowedHosts')
    assert.match(read('src/lib/addons/runtime.ts'), /allowedHosts: \[\.\.\.instance\.record\.manifest\.networkHosts\]/u)
  })

  await test('AD1/AD2 live: a module worker from a blob: URL on a file:// page in Electron has no storage, network or nested workers', async () => {
    const electronBinary = (() => { try { return require('electron') } catch { return null } })()
    const needsDisplay = process.platform === 'linux' && !process.env.DISPLAY
    const xvfb = needsDisplay ? spawnSync('xvfb-run', ['--help'], { encoding: 'utf8' }) : null
    const skip = (why) => {
      if (process.env.FANOTES_CHECK_REQUIRE_ELECTRON === '1') throw new Error(`Electron part cannot run: ${why}`)
      console.log(`bughunt 4: AD1/AD2 live part skipped (${why})`)
      process.exitCode = 77
    }
    if (typeof electronBinary !== 'string' || !fs.existsSync(electronBinary)) return skip('no Electron binary')
    if (needsDisplay && (!xvfb || xvfb.error)) return skip('no display and no xvfb-run')
    const live = path.join(tmp, 'live'); fs.mkdirSync(live)
    const { ADDON_WORKER_BOOTSTRAP } = await vite.ssrLoadModule('/src/lib/addons/workerBootstrap.ts')
    fs.writeFileSync(path.join(live, 'page.html'), '<!doctype html><meta charset="utf-8"><body><script src="run.js"></script>')
    fs.writeFileSync(path.join(live, 'run.js'), `
window.run = async (bootstrapSource, locked) => {
  await new Promise((done) => { const open = indexedDB.open('fanotes-docindex', 1); open.onupgradeneeded = () => open.result.createObjectStore('s'); open.onsuccess = () => { open.result.close(); done() } })
  const probe = \`
    const out = {}
    const t = (name, f) => { try { out[name] = f() } catch (e) { out[name] = 'ERR' } }
    t('indexedDB', () => typeof indexedDB); t('caches', () => typeof caches); t('fetch', () => typeof fetch)
    t('XMLHttpRequest', () => typeof XMLHttpRequest); t('WebSocket', () => typeof WebSocket); t('Worker', () => typeof Worker)
    t('storage', () => typeof navigator.storage)
    try { out.databases = (await indexedDB.databases()).length } catch (e) { out.databases = 'ERR' }
    try { await fetch('https://fanotes.fasrv.ch/', { mode: 'no-cors' }); out.network = 'sent' } catch (e) { out.network = 'ERR' }
    try { const w = new Worker(URL.createObjectURL(new Blob(['postMessage(typeof indexedDB)'], { type: 'text/javascript' }))); out.nested = await new Promise((r) => { w.onmessage = (e) => r(e.data); w.onerror = () => r('error') }) } catch (e) { out.nested = 'ERR' }
    console.log('PROBE ' + JSON.stringify(out))
    export const done = 1\`
  const source = locked ? bootstrapSource : 'self.addEventListener("message", (event) => { if (event.data.t === "init") import(event.data.codeUrl).then(() => { self.postMessage({ t: "log", text: "x" }); self.postMessage({ t: "ready" }) }) }); const log = console.log; console.log = (...a) => self.postMessage({ t: "log", text: a.join(" ") });'
  return await new Promise((resolve) => {
    const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })), { type: 'module' })
    const logs = []
    worker.onmessage = (event) => { if (event.data.t === 'log') logs.push(event.data.text); if (event.data.t === 'ready' || event.data.t === 'fatal') resolve({ type: event.data.t, logs }) }
    worker.onerror = () => resolve({ type: 'error', logs })
    worker.postMessage({ t: 'init', codeUrl: URL.createObjectURL(new Blob([probe], { type: 'text/javascript' })), addon: { id: 'probe', name: 'p', version: '1', permissions: [] }, context: {} })
  })
}`)
    fs.writeFileSync(path.join(live, 'main.cjs'), `
const { app, BrowserWindow, session } = require('electron')
const fs = require('node:fs'); const path = require('node:path')
const { applySecurityHeaders } = require(${JSON.stringify(path.join(root, 'electron/content-security-policy.cjs'))})
app.disableHardwareAcceleration(); app.setPath('userData', path.join(__dirname, 'ud'))
app.whenReady().then(async () => {
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => callback({ responseHeaders: applySecurityHeaders(details) }))
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } })
  await win.loadFile(path.join(__dirname, 'page.html'))
  const boot = fs.readFileSync(path.join(__dirname, 'bootstrap.js'), 'utf8')
  const control = await win.webContents.executeJavaScript('window.run(' + JSON.stringify(boot) + ', false)')
  const locked = await win.webContents.executeJavaScript('window.run(' + JSON.stringify(boot) + ', true)')
  fs.writeFileSync(path.join(__dirname, 'result.json'), JSON.stringify({ control, locked }))
  app.exit(0)
})
setTimeout(() => app.exit(2), 60000)`)
    fs.writeFileSync(path.join(live, 'bootstrap.js'), ADDON_WORKER_BOOTSTRAP)
    const args = [...(process.platform === 'linux' ? ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage'] : []), path.join(live, 'main.cjs')]
    const [command, commandArgs] = needsDisplay ? ['xvfb-run', ['-a', electronBinary, ...args]] : [electronBinary, args]
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE
    const child = spawnSync(command, commandArgs, { encoding: 'utf8', timeout: 120_000, env })
    const resultFile = path.join(live, 'result.json')
    assert.ok(fs.existsSync(resultFile), `Electron run produced no result (status ${child.status}): ${String(child.stderr).slice(-400)}`)
    const { control, locked } = JSON.parse(fs.readFileSync(resultFile, 'utf8'))
    const probeOf = (run) => JSON.parse(run.logs.find((line) => line.startsWith('PROBE ')).slice(6))
    const before = probeOf(control)
    assert.equal(before.indexedDB, 'object', 'control: without the lock the add-on worker sees IndexedDB')
    assert.equal(before.databases, 1, 'control: and can list the databases of the app origin')
    assert.equal(before.network, 'sent', 'control: and can send a raw request')
    assert.equal(before.nested, 'object', 'control: and a nested worker sees IndexedDB as well')
    assert.equal(locked.type, 'ready')
    const after = probeOf(locked)
    for (const name of ['indexedDB', 'caches', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'storage']) assert.equal(after[name], 'undefined', `${name} is gone in the locked worker`)
    assert.equal(after.databases, 'ERR')
    assert.equal(after.network, 'ERR')
    assert.equal(after.nested, 'ERR')
  })
} finally {
  await vite.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

for (const [status, name, error] of results) console.log(`${status} ${name}${error ? ` -> ${String(error.stack ?? error).split('\n').slice(0, 5).join(' | ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
if (failed) { console.log(`bughunt 4: ${failed} failed`); process.exit(1) }
console.log('bughunt 4: all checks passed')
