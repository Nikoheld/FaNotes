// A shared note's file changed without the session (a tablet, a closed note). Opened together again, the file's text and the live
// document's text are merged: nothing of either is lost, nothing is there twice, handwriting anchors stay whole.
// Two devices drive the real share manager against the real server module; each scene is a process of its own (`--scene name`).
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer as createHttpServer } from 'node:http'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const FORMS = ['md', 'fanote']
const PER_FORM = ['line', 'line-end', 'ink', 'together', 'twice', 'first-start', 'unreadable', 'older-file', 'offline-join', 'late-room', 'deleted', 'crash', 'normal', 'unknown-origin', 'reader', 'typed-on', 'server-lost', 'unsent', 'slow-room', 'window-behind', 'no-memory', 'taken-for-me', 'taken-ink']
const SCENES = ['rules', 'rename', 'two-shares', ...FORMS.flatMap((form) => PER_FORM.map((name) => `${name}:${form}`))]
const wanted = process.argv.includes('--scene') ? process.argv[process.argv.indexOf('--scene') + 1] : null

if (!wanted) {
  const only = process.argv.includes('--only') ? process.argv[process.argv.indexOf('--only') + 1] : ''
  const queue = SCENES.filter((name) => name.includes(only))
  const failed = []
  const next = async () => {
    for (let name = queue.shift(); name; name = queue.shift()) {
      const started = Date.now()
      const { code, output } = await new Promise((resolve) => {
        const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--scene', name], { stdio: ['ignore', 'pipe', 'pipe'] })
        const limit = setTimeout(() => child.kill('SIGKILL'), 90_000)
        let text = ''
        for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => { text += chunk })
        child.on('close', (exit) => { clearTimeout(limit); resolve({ code: exit, output: text }) })
      })
      console.log(`${code === 0 ? 'ok  ' : 'FAIL'} ${name} (${Math.round((Date.now() - started) / 1000)} s)`)
      if (code !== 0) { failed.push(name); console.log(output.split('\n').filter((line) => /Error|Anna|Ben|at .*check-share/u.test(line)).slice(0, 8).join('\n')) }
    }
  }
  await Promise.all(Array.from({ length: Number(process.env.SCENES_AT_ONCE) || 4 }, next))
  console.log(failed.length ? `${failed.length} of ${SCENES.length} failed: ${failed.join(', ')}` : 'share file into live: all passed')
  process.exit(failed.length ? 1 : 0)
}

const [scene, form = 'md'] = wanted.split(':')
const directory = mkdtempSync(join(tmpdir(), 'fanotes-file-live-'))
globalThis.window = Object.assign(Object.create(null), {
  setTimeout: (...args) => setTimeout(...args), clearTimeout: (...args) => clearTimeout(...args),
  setInterval: (...args) => setInterval(...args), clearInterval: (...args) => clearInterval(...args),
  addEventListener: () => undefined, removeEventListener: () => undefined, fanotes: { platform: 'test' }, location: { origin: 'http://127.0.0.1' },
})
const nodeFetch = globalThis.fetch
globalThis.fetch = (input, init = {}) => { const headers = new Headers(init.headers); headers.set('Accept-Language', 'de-CH'); return nodeFetch(input, { ...init, headers }) }
const log = console.log
console.log = (...args) => { if (typeof args[0] === 'string' && args[0].startsWith('{"time"')) return; log(...args) }
const vite = await createServer({ root: appRoot, cacheDir: join(directory, 'vite'), appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const until = async (check, what, ms = 15_000) => {
  const end = Date.now() + ms
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`timed out: ${what}`)
    await sleep(25)
  }
}
const lines = (text) => (text ?? '').split('\n').filter((line) => line.trim())
const INK = '<!-- fanotes-ink:0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9 -->'
const INK2 = '<!-- fanotes-ink:0a1b2c3d-4e5f-6071-9999-000000000001 -->'

const finish = async (code) => { await vite.close(); rmSync(directory, { recursive: true, force: true }); process.exit(code) }

if (scene === 'rules') {
  const Y = await import('yjs')
  const { fileUpdate, spanUpdate } = await vite.ssrLoadModule('/src/lib/collab/fileIntoLive.ts')
  const { holdsChanges, lineEdits, mergeFileText } = await vite.ssrLoadModule('/src/lib/sync/liveText.ts')
  const { applyTextEdits } = await vite.ssrLoadModule('/src/lib/sync/shareMerge.mjs')
  let seed = 7
  const random = (below) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor(seed / 2147483648 * below) }
  const some = (max) => Array.from({ length: random(max + 1) }, () => ['eins', 'zwei Wörter', 'drei', '', INK, INK2, '![Bild](a.png)', '- [ ] Aufgabe'][random(8)])
  const change = (list, own) => { const out = [...list]; for (let n = random(3); n >= 0; n -= 1) out.splice(random(out.length + 1), random(2), `${own} ${random(9)}`); return out }
  const all = (text) => text.split('\n').filter((line) => line.trim())
  for (let round = 0; round < 4000; round += 1) {
    const base = some(6)
    const [shared, file] = [change(base, 'geteilt').join('\n'), change(base, 'Datei').join('\n')]
    const start = random(3) ? base.join('\n') : null
    const merged = mergeFileText(start, shared, file)
    const told = JSON.stringify({ base: start, shared, file, merged })
    assert.equal(applyTextEdits(shared, lineEdits(shared, merged)), merged, told)
    const kept = new Set(all(merged))
    for (const line of [...all(shared), ...all(file)]) if (start === null || !base.includes(line)) assert.ok(kept.has(line), `lost ${JSON.stringify(line)}: ${told}`)
    for (const line of kept) assert.ok(shared.split('\n').includes(line) || file.split('\n').includes(line), `a new line ${JSON.stringify(line)}: ${told}`)
    // Two devices take the same file into the same room: one edit, whichever arrives first.
    const room = new Y.Doc()
    room.getText('text').insert(0, shared)
    const state = Y.encodeStateAsUpdate(room)
    const [one, two] = [new Y.Doc(), new Y.Doc()]
    for (const doc of [one, two]) Y.applyUpdate(doc, state)
    const [first, second] = [fileUpdate(one, state, start, file), fileUpdate(two, state, start, file)]
    for (const doc of [one, two]) for (const update of doc === one ? [first, second] : [second, first]) if (update) Y.applyUpdate(doc, update)
    assert.equal(one.getText('text').toString(), merged, told)
    assert.equal(two.getText('text').toString(), merged, told)
    // Looked at once more (a crash before it was remembered): nothing is added again.
    assert.equal(mergeFileText(start, merged, file), merged, told)
  }
  const doc = new Y.Doc()
  doc.getText('text').insert(0, `a\n${INK}\nb`)
  assert.equal(spanUpdate(Y.encodeStateAsUpdate(doc), `a\n${INK}\nb`, `a\n${INK2}\nb`), null, 'an anchor is never changed letter by letter')
  assert.equal(spanUpdate(Y.encodeStateAsUpdate(doc), 'a\n<!-- x\n{"k":1}\n-->', 'a\n<!-- x\n{"k":2}\n-->'), null, 'nor data inside a comment')
  assert.equal(mergeFileText(null, 'eins zwei\ndrei', 'eins\ndrei'), 'eins zwei\ndrei', 'a line that was only typed on is not there twice')
  for (const [base, shared, file] of [[null, 'a\nb', 'a\n'], ['a\n', 'a\nb', 'a\nb\n'], ['a', 'a\nb', 'a\n'], [null, 'a', 'a\n']]) assert.equal(mergeFileText(base, shared, file), shared, 'the line break a file ends with is no line')
  assert.equal(mergeFileText('a\n', 'a\nb', 'x\na\n'), 'x\na\nb', 'nor beside a real change')
  assert.equal(holdsChanges('a\nb', 'a\nb\nneu', 'a\nb\nneu'), true, 'the room has the line')
  assert.equal(holdsChanges('a\nneu', 'a\nneu', 'a\nneu\nneu'), false, 'the same line typed once more is a line of its own')
  assert.equal(holdsChanges('a\nb', 'a\nb\nneu', 'a\nneu'), false, 'a line taken out here does not come back')
  await finish(0)
}

process.env.FANOTES_SYNC_DIR = directory
process.env.FANOTES_MCP_DIR = join(directory, 'mcp')
process.env.FANOTES_SYNC_REGISTER_PER_HOUR = '1000'
let handleSyncRequest = null
const httpServer = createHttpServer(async (request, response) => {
  if (await handleSyncRequest(request, response, new URL(request.url, 'http://localhost'))) return
  response.writeHead(404)
  response.end()
})
await new Promise((resolve, reject) => { httpServer.once('error', reject); httpServer.listen(0, '127.0.0.1', resolve) })
const ORIGIN = `http://127.0.0.1:${httpServer.address().port}`
process.env.FANOTES_PUBLIC_ORIGIN = ORIGIN
;({ handleSyncRequest } = await import('../../fanotes-site/sync-api.mjs'))
const { SyncApi, SyncApiError } = await vite.ssrLoadModule('/src/lib/sync/api.ts')
const { SyncEngine } = await vite.ssrLoadModule('/src/lib/sync/engine.ts')
const { UserShareManager } = await vite.ssrLoadModule('/src/lib/sync/userShares.ts')
const { openFanote } = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
const { core, generatorFor, placeholderPreviewPdf, PLACEHOLDER_PREVIEW_SOURCE } = createRequire(import.meta.url)('../electron/fanote-store.cjs')
const encoder = new TextEncoder()
const pack = async (text, title = 'Eins') => (form === 'md' ? encoder.encode(text) : (await core.writeFanote({
  kind: 'markdown', title, created: '2026-03-02T08:00:00.000Z', modified: '2026-03-02T08:00:00.000Z', generator: generatorFor('test'),
  entries: new Map([['note.md', encoder.encode(text)], ['preview.pdf', placeholderPreviewPdf()]]), preview: { source: PLACEHOLDER_PREVIEW_SOURCE },
})).bytes)
const unpack = async (bytes) => (form === 'md' ? new TextDecoder().decode(bytes) : openFanote(bytes).readText('note.md'))

/** A computer: its disk, state and keychain stay, the app on it can be started again. */
const createDevice = async (name) => {
  const files = new Map()
  const store = { state: new Map(), secrets: new Map() }
  let clock = 1_700_000_000_000
  const host = {
    files, store, secretsProtected: true,
    async unavailable() { return [] },
    async vaultId() { return `vault-${name}` },
    async vaultMark() { return `mark-${name}` },
    async scan() { return [...files.entries()].map(([path, file]) => ({ path, size: file.bytes.byteLength, mtimeMs: file.mtimeMs })) },
    async read(path) { if (!files.has(path)) throw new Error(`missing ${path}`); return files.get(path).bytes },
    async write(path, bytes, mtimeMs) { files.set(path, { bytes: new Uint8Array(bytes), mtimeMs: mtimeMs || (clock += 1000) }); return { path, size: bytes.byteLength, mtimeMs: files.get(path).mtimeMs } },
    async remove(path) { files.delete(path) },
    async readState(id) { return store.state.get(id) ?? null },
    async writeState(id, json) { if (json === null) store.state.delete(id); else store.state.set(id, json) },
    async readSecrets(slot = 'account') { return store.secrets.get(slot) ?? null },
    async writeSecrets(json, slot = 'account') { if (json === null) store.secrets.delete(slot); else store.secrets.set(slot, json) },
  }
  const device = { name, host, archives: new Map(), note: null, offline: false }
  device.file = (path) => device.archives.get(path) ?? path
  device.put = async (path, text) => { files.set(device.file(path), { bytes: await pack(text), mtimeMs: (clock += 1000) }) }
  device.text = async (path) => (files.has(device.file(path)) ? unpack(files.get(device.file(path)).bytes) : null)
  device.copies = async (dir) => Promise.all([...files.keys()].filter((path) => path.startsWith(dir) && /Konflikt/u.test(path)).map((path) => unpack(files.get(path).bytes)))
  device.start = async () => {
    const api = () => {
      const made = new SyncApi(ORIGIN)
      return new Proxy(made, { get: (target, key) => {
        const value = target[key]
        return typeof value !== 'function' ? value : (...args) => {
          if (device.offline) return Promise.reject(new SyncApiError(0, 'offline'))
          const slow = device.slow?.[key]
          return slow ? sleep(slow).then(() => value.apply(target, args)) : value.apply(target, args)
        }
      } })
    }
    device.engine = new SyncEngine(api())
    device.engine.attach(host, { platform: 'linux', deviceName: () => name, automatic: () => false, vaultSync: () => false, setVaultSync: () => undefined, onApplied: () => undefined })
    device.shares = new UserShareManager(device.engine, api())
    device.shares.attach(host, { archiveOf: (path) => device.archives.get(path) ?? null, isPathBusy: () => false, prepareFiles: async () => undefined })
    await device.engine.start()
    if (device.engine.getSession()) device.shares.start()
  }
  /** The app is gone, with everything only its memory had. `hard`: without leaving the note. */
  device.stop = async (hard = false) => {
    if (device.note && !hard) await device.leave()
    if (hard) { host.writeState = async () => undefined; host.write = async () => { throw new Error('gone') } }
    device.shares.dispose()
    device.engine.dispose()
  }
  /** The editor: takes the session's text over, and every change of it is saved a moment later. */
  device.open = async (path, { tries = 40 } = {}) => {
    // `asApp`: a note is shown without the line break at its end and saved with one, as the app does it.
    const show = async () => { const text = await device.text(path); return device.asApp ? text.trimEnd() : text }
    device.shown = await show()
    let outcome
    for (let turn = 0; turn < tries; turn += 1) {
      outcome = await device.shares.openLive(path, () => device.shown)
      if (outcome.note) break
      await sleep(150)
      device.shown = await show()
    }
    if (!outcome.note) { console.log(name, 'not joined:', outcome.reason, `after ${tries} tries`, JSON.stringify(device.shares.getState())); return outcome }
    const note = outcome.note
    device.note = note
    note.mergeLateTyping(device.shown)
    let timer = null
    const save = async () => { timer = null; device.shown = note.ytext.toString(); await device.put(path, device.asApp ? `${device.shown.trimEnd()}\n` : device.shown); device.engine.notifyLocalChange() }
    if (note.ytext.toString() !== device.shown) await save()
    note.ytext.observe(() => { timer ??= setTimeout(save, 150) })
    device.flush = async () => { if (timer) { clearTimeout(timer); await save() } }
    return outcome
  }
  device.leave = async () => { const { note } = device; device.note = null; await device.flush?.(); await note?.close(); await sleep(100) }
  device.type = (text) => device.note.ytext.insert(device.note.ytext.length, text)
  await device.start()
  return device
}

const [anna, ben] = [await createDevice('anna'), await createDevice('ben')]
const START = '# Vektoren\n\nSkalarprodukt\n'
const apath = 'Neu/Eins.md'
let bpath = 'Mit mir geteilt/Anna_F/Eins/Eins.md'
const FILE = (path) => (form === 'md' ? path : path.replace(/\.md$/u, '.fanote'))
if (form === 'fanote') { anna.archives.set(apath, FILE(apath)); ben.archives.set(bpath, FILE(bpath)) }
await anna.engine.createAccount({ username: 'Anna_F' })
await ben.engine.createAccount({ username: 'ben.k' })
for (const device of [anna, ben]) device.shares.start()
await anna.put(apath, START)
await until(() => anna.shares.getState().ready && ben.shares.getState().ready, 'both are signed in')
let share = ''
const begin = async (permission = 'edit') => {
  share = await anna.shares.share({ path: apath, ...(form === 'fanote' ? { archivePath: FILE(apath) } : {}), kind: 'note', username: 'ben.k', permission })
  await until(() => ben.shares.getState().pending.length === 1, 'the share is offered')
  await ben.shares.respond(share, true)
  await until(async () => await ben.text(bpath) === START, 'the note arrives')
  await until(() => anna.shares.getState().shares[0]?.status === 'accepted', 'the owner sees it')
}
const has = (text, ...wantedLines) => wantedLines.every((line) => lines(text).filter((found) => found === line).length === 1)
const say = async () => `Anna ${JSON.stringify(await anna.text(apath))}, Ben ${JSON.stringify(await ben.text(bpath))}, rooms ${JSON.stringify([anna, ben].map(({ note }) => note?.ytext.toString()))}, copies ${JSON.stringify([await anna.copies('Neu'), await ben.copies('Mit')])}`
/** Both computers show the same text with each of these lines once. */
const both = (...wantedLines) => until(async () => { const [a, b] = [await anna.text(apath), await ben.text(bpath)]; return a === b && has(a, ...wantedLines) }, `${wantedLines.join(' | ')} once on both computers`, 20_000)
/** The server has the file of this computer as it is. */
const synced = async (device, path) => {
  const revision = () => Object.values(device.shares.persisted.shares[share].files).find((file) => FILE(path).endsWith(file.rel))
  const { createHash } = await import('node:crypto')
  await until(() => revision()?.sha256 === createHash('sha256').update(device.host.files.get(device.file(path)).bytes).digest('hex'), `${device.name}'s file is on the server`)
}
const restart = async (device, hard) => {
  await device.stop(hard)
  const again = { files: device.host.files }
  assert.ok(again.files.size)
  await device.start()
  await until(() => device.shares.getState().ready, `${device.name} is back`)
}
/** The network is back (the window's `online` event). */
const online = async (device) => { device.offline = false; await device.shares.refresh() }
/** Both were in the session once; then Ben left. */
const session = async (last = 'Aus der Sitzung') => {
  await anna.open(apath)
  await ben.open(bpath)
  ben.type(`${last}\n`)
  await both(last)
  await synced(ben, bpath)
  await synced(anna, apath)
  await sleep(1_300)
  await ben.leave()
  await anna.leave()
}
/** Anna's file is written without the session (her tablet), Ben typed something that only his live document has yet. */
const apart = async (annaLine, benLine) => {
  ben.offline = false
  await ben.open(bpath)
  ben.offline = true
  ben.type(`${benLine}\n`)
  await sleep(1_200)
  await ben.leave()
  await anna.put(apath, `${await anna.text(apath)}${annaLine}\n`)
  anna.engine.notifyLocalChange()
  await synced(anna, apath)
  await online(ben)
}

const scenes = {
  async line(annaLine = 'von Anna', benLine = 'LOKAL') {
    await session()
    await apart(annaLine, benLine)
    await restart(ben)
    await ben.open(bpath)
    assert.ok(has(ben.note.ytext.toString(), annaLine, benLine, 'Aus der Sitzung'), 'shown on opening')
    await both(annaLine, benLine, 'Skalarprodukt', 'Aus der Sitzung')
    // After Ben's restart, and with Anna in it.
    await restart(ben)
    await ben.open(bpath)
    await anna.open(apath)
    await sleep(1_500)
    await both(annaLine, benLine, 'Skalarprodukt', 'Aus der Sitzung')
    assert.equal(ben.note.ytext.toString(), await ben.text(bpath))
  },
  // Both type at the end of a note whose text has no line break there, while the other one's file arrives: no empty line, no copy.
  async 'line-end'() {
    anna.asApp = ben.asApp = true
    let expected = START.trimEnd()
    await ben.open(bpath)
    ben.type('\nvon')
    await sleep(400)
    ben.type(' Ben')
    // Anna's file is still the one from before the session.
    await anna.open(apath)
    await until(() => anna.note.ytext.toString().includes('von Ben'), 'Anna sees the line')
    expected += '\nvon Ben'
    assert.equal(anna.note.ytext.toString(), expected, 'nothing is added on opening')
    for (let turn = 1; turn <= 3; turn += 1) {
      anna.type(`\nAnna ${turn}`)
      expected += `\nAnna ${turn}`
      await until(() => ben.note.ytext.toString() === expected, `Ben sees line ${turn} of Anna`)
      ben.type('\nBen')
      await sleep(250)
      ben.type(` ${turn}`)
      expected += `\nBen ${turn}`
      await until(() => anna.note.ytext.toString() === expected, `Anna sees line ${turn} of Ben`)
      // Left right after the last letter, and opened again.
      await anna.leave()
      await sleep(turn * 300)
      await anna.open(apath)
      assert.equal(anna.note.ytext.toString(), expected, `opened again, turn ${turn}`)
    }
    await until(async () => await anna.text(apath) === `${expected}\n` && await ben.text(bpath) === `${expected}\n`, 'both files hold it')
    await sleep(3_500)
    assert.equal(ben.note.ytext.toString(), expected)
    assert.deepEqual([await anna.copies('Neu/'), await ben.copies('Mit mir geteilt/')], [[], []], 'no copies')
  },
  // An anchor of a handwriting record on both sides.
  async ink() { await scenes.line(INK, INK2) },
  async together() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    await Promise.all([ben.open(bpath), anna.open(apath)])
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
    await sleep(1_500)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
  },
  // The connection breaks off right after the merge, before anything is remembered; then once more.
  async twice() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    for (let turn = 0; turn < 3; turn += 1) {
      const kept = new Map(ben.host.store.state)
      await ben.open(bpath)
      await sleep(200)
      const { note } = ben
      ben.note = null
      await note.close()
      ben.host.store.state.clear()
      for (const [key, value] of kept) ben.host.store.state.set(key, value)
    }
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
  },
  // The first start after the update: nothing is remembered, and the records do not say where a file comes from.
  async 'first-start'() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    forget(ben)
    await restart(ben)
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung', 'Skalarprodukt')
  },
  async unreadable() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    for (const [key, value] of ben.host.store.state) if (/"v":1,"share":/u.test(value)) ben.host.store.state.set(key, value.slice(0, 25))
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung', 'Skalarprodukt')
  },
  // Ben's file is an earlier save of the session: the room is ahead of it, and stays as it is.
  async 'older-file'() {
    await session()
    await ben.stop()
    await anna.open(apath)
    anna.note.ytext.delete(anna.note.ytext.toString().indexOf('Skalarprodukt'), 'Skalarprodukt\n'.length)
    anna.type('Später\n')
    await sleep(1_300)
    await ben.start()
    ben.slow = { shareChanges: 1_000 }
    await ben.open(bpath)
    ben.slow = null
    assert.equal(ben.note.ytext.toString(), anna.note.ytext.toString())
    await both('Später', 'Aus der Sitzung')
    assert.ok(!(await ben.text(bpath)).includes('Skalarprodukt'), 'a line taken out in the session does not come back')
  },
  // The room does not answer: the note stays a plain file, and what is typed meanwhile comes along later.
  async 'offline-join'() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    ben.slow = { liveFetch: 60_000 }
    const before = Date.now()
    const outcome = await ben.open(bpath, { tries: 1 })
    assert.equal(outcome.note, null, 'no session on an old state')
    assert.equal(outcome.reason, 'offline')
    assert.ok(Date.now() - before < 8_000, 'no long wait')
    await ben.put(bpath, `${await ben.text(bpath)}Als Datei getippt\n`)
    ben.engine.notifyLocalChange()
    await synced(ben, bpath)
    ben.slow = null
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Als Datei getippt')
  },
  // The room answers late: only then is anything merged.
  async 'late-room'() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    ben.slow = { liveFetch: 2_500 }
    await ben.open(bpath, { tries: 1 })
    ben.slow = null
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
  },
  // Ben took a line out in the session while Anna's file, written without it, still has it and one line more.
  async deleted() {
    await session()
    await anna.stop()
    await ben.open(bpath)
    ben.note.ytext.delete(ben.note.ytext.toString().indexOf('Aus der Sitzung'), 'Aus der Sitzung\n'.length)
    // The session has it, the file is not uploaded yet.
    await sleep(500)
    ben.offline = true
    await ben.leave()
    await anna.put(apath, `${await anna.text(apath)}von Anna\n`)
    await anna.start()
    await anna.open(apath)
    assert.ok(has(anna.note.ytext.toString(), 'von Anna', 'Skalarprodukt'))
    assert.ok(!anna.note.ytext.toString().includes('Aus der Sitzung'), 'the line does not come back')
    await online(ben)
    await ben.open(bpath)
    await both('von Anna', 'Skalarprodukt')
    assert.ok(!(await anna.text(apath)).includes('Aus der Sitzung'), await say())
  },
  // The app ends in the middle of typing: the file is a moment behind the session. The line is there once, as it was typed last.
  async crash() {
    await session()
    await ben.open(bpath)
    ben.type('Ein ang')
    await sleep(1_400)
    ben.type('efangener Satz\n')
    const { note } = ben
    await sleep(60)
    const behind = `${START}Aus der Sitzung\nEin ang`
    await sleep(1_300)
    ben.note = null
    await note.close()
    await ben.put(bpath, behind)
    await restart(ben)
    await ben.open(bpath)
    await both('Ein angefangener Satz', 'Aus der Sitzung')
    assert.ok(!lines(await ben.text(bpath)).includes('Ein ang'), 'not a second time')
  },
  // Nothing special: open, type, leave, open again, on both sides. No copy, nothing twice.
  async normal() {
    await session()
    for (let turn = 1; turn < 4; turn += 1) {
      const [device, path] = turn % 2 ? [anna, apath] : [ben, bpath]
      await device.open(path)
      device.type(`Runde ${turn}\n`)
      await both(`Runde ${turn}`)
      await synced(device, path)
      await device.leave()
      await restart(device)
    }
    await Promise.all([anna.open(apath), ben.open(bpath)])
    await sleep(1_500)
    await both('Runde 1', 'Runde 2', 'Runde 3', 'Aus der Sitzung', 'Skalarprodukt')
    assert.deepEqual([await anna.copies('Neu'), await ben.copies('Mit')], [[], []], 'no conflict copy')
  },
  // An older record, and the server cannot be asked: no guess, the note stays a plain file until it can.
  async 'unknown-origin'() {
    await session()
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    forget(ben)
    const { api } = ben.shares
    ben.shares.api = new Proxy(api, { get: (target, key) => (key === 'shareChanges' ? () => Promise.reject(new SyncApiError(0, 'offline')) : target[key]) })
    const outcome = await ben.open(bpath, { tries: 1 })
    assert.equal(outcome.note, null)
    ben.shares.api = api
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
  },
  // Who may only read cannot bring it into the room: the plain file shows it, until one who may write has taken it in.
  async reader() {
    await anna.open(apath)
    anna.type('Aus der Sitzung\n')
    await until(async () => has(await ben.text(bpath), 'Aus der Sitzung'), 'the first line')
    await ben.open(bpath)
    await sleep(1_300)
    await ben.leave()
    await anna.leave()
    await anna.put(apath, `${await anna.text(apath)}von Anna\n`)
    anna.engine.notifyLocalChange()
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    const outcome = await ben.open(bpath, { tries: 1 })
    assert.ok(!outcome.note || has(outcome.note.ytext.toString(), 'von Anna'), 'the line is not hidden')
    await anna.open(apath)
    await ben.open(bpath)
    assert.ok(has(ben.note.ytext.toString(), 'von Anna', 'Aus der Sitzung'))
  },
  // Ben opens the note for the first time, with the file from before Anna went on typing in the same line.
  async 'typed-on'() {
    ben.slow = { shareChanges: 3_000 }
    await anna.open(apath)
    anna.note.ytext.insert(anna.note.ytext.toString().indexOf('\nSkalarprodukt') + '\nSkalarprodukt'.length, ' zweier Vektoren')
    await sleep(400)
    await ben.open(bpath)
    ben.slow = null
    assert.equal(ben.note.ytext.toString(), anna.note.ytext.toString())
    await both('Skalarprodukt zweier Vektoren')
  },
  // The server has no session any more: the file, written from it, is ahead of Ben's live document.
  async 'server-lost'() {
    await session()
    await anna.open(apath)
    anna.type('Später\n')
    await until(async () => has(await ben.text(bpath), 'Später'), 'the line reaches Ben\'s file')
    await synced(anna, apath)
    await anna.stop()
    const { api } = ben.shares
    ben.shares.api = new Proxy(api, { get: (target, key) => (key === 'liveFetch' ? async () => ({ seq: 0, snapshot: null, updates: [] }) : typeof target[key] === 'function' ? target[key].bind(target) : target[key]) })
    await ben.open(bpath)
    assert.ok(has(ben.note.ytext.toString(), 'Später', 'Aus der Sitzung', 'Skalarprodukt'), 'nothing of the file is lost')
  },
  // Anna wrote in the session while Ben was away. His file has the line, his live document not yet, and the room does not answer.
  async 'slow-room'() {
    await session()
    await anna.open(apath)
    anna.type('Später\n')
    await until(async () => has(await ben.text(bpath), 'Später'), 'the line reaches Ben\'s file')
    ben.slow = { liveFetch: 60_000 }
    const outcome = await ben.open(bpath, { tries: 1 })
    assert.ok(!outcome.note || has(outcome.note.ytext.toString(), 'Später'), 'the note never shows less than its file')
    assert.ok(has(await ben.text(bpath), 'Später'))
    ben.slow = null
    await ben.open(bpath)
    await both('Später', 'Aus der Sitzung')
  },
  // The sync has just written Anna's file, the window still shows the text before it.
  async 'window-behind'() {
    await session()
    await apart('von Anna', 'LOKAL')
    const behind = `${START}Aus der Sitzung\nLOKAL\n`
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    const outcome = await ben.shares.openLive(bpath, () => behind)
    assert.ok(has(outcome.note.ytext.toString(), 'von Anna', 'LOKAL', 'Aus der Sitzung'), JSON.stringify(outcome.note.ytext.toString()))
    await outcome.note.close()
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
  },
  // Anna's file arrives while Ben is in the session, and the text both had last is not known here any more.
  async 'no-memory'() {
    await session()
    await restart(ben)
    ben.offline = true
    await ben.put(bpath, `${await ben.text(bpath)}Als Datei getippt\n`)
    await anna.put(apath, `${await anna.text(apath)}von Anna\n`)
    anna.engine.notifyLocalChange()
    await synced(anna, apath)
    forget(ben)
    ben.slow = { shareUpload: 3_000 }
    ben.offline = false
    await ben.open(bpath)
    ben.slow = null
    await both('von Anna', 'Als Datei getippt', 'Aus der Sitzung')
  },
  // Anna is in the session. Ben's line, typed in it without a connection, reaches her by his file first; then he comes back with the
  // same line still unsent in his live document.
  async 'taken-for-me'(line = 'LOKAL') {
    await session()
    await anna.open(apath)
    await ben.open(bpath)
    ben.offline = true
    ben.type(`${line}\n`)
    await sleep(1_300)
    await ben.leave()
    anna.type('Anna tippt weiter\n')
    await online(ben)
    if (form === 'md') await until(() => has(anna.note.ytext.toString(), line), 'Anna has it from his file')
    else await sleep(5_000)
    await ben.open(bpath)
    await sleep(2_000)
    await both(line, 'Anna tippt weiter', 'Aus der Sitzung', 'Skalarprodukt')
    assert.equal(ben.note.ytext.toString(), anna.note.ytext.toString())
  },
  async 'taken-ink'() { await scenes['taken-for-me'](INK) },
  // A line Ben typed into the plain file goes into the session, but his file never reaches the share before Anna's does.
  async unsent() {
    await session()
    await ben.put(bpath, `${await ben.text(bpath)}Als Datei getippt\n`)
    ben.shares.api = new Proxy(ben.shares.api, { get: (target, key) => (key === 'shareUpload' ? () => Promise.reject(new SyncApiError(0, 'offline')) : target[key]) })
    await ben.open(bpath)
    assert.ok(has(ben.note.ytext.toString(), 'Als Datei getippt'))
    await sleep(300)
    await ben.leave()
    await anna.put(apath, `${await anna.text(apath)}von Anna\n`)
    anna.engine.notifyLocalChange()
    await synced(anna, apath)
    await restart(ben)
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    await ben.open(bpath)
    await both('von Anna', 'Als Datei getippt', 'Aus der Sitzung')
  },
  // What is remembered belongs to one share and one path.
  async rename() {
    await session()
    const before = [...ben.host.store.state].filter(([, value]) => /"v":1,"share":/u.test(value))
    assert.equal(before.length, 1, 'one text is remembered')
    const memory = JSON.parse(before[0][1])
    assert.equal(memory.share, share)
    assert.equal(memory.rel, 'Eins.md')
    // The record of another path under this key (a mix-up) counts as not known.
    ben.host.store.state.set(before[0][0], JSON.stringify({ ...memory, rel: 'Zwei.md', text: `${START}Aus der Sitzung\nvon Anna\n` }))
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
  },
  async 'two-shares'() {
    await session()
    await anna.put('Alt/Eins.md', '# Andere\n')
    const other = await anna.shares.share({ path: 'Alt/Eins.md', kind: 'note', username: 'ben.k', permission: 'edit' })
    // (From somebody whose share was accepted before, it is accepted by itself.)
    await until(() => ben.shares.getState().shares.some((view) => view.id === other), 'the second share')
    if (ben.shares.getState().pending.some((view) => view.id === other)) await ben.shares.respond(other, true)
    const second = await until(async () => { for (const path of ben.host.files.keys()) if (await ben.text(path) === '# Andere\n') return path; return null }, 'the second note')
    await ben.open(second)
    ben.type('zweite\n')
    await until(async () => has(await anna.text('Alt/Eins.md'), 'zweite'), 'it reaches Anna')
    await ben.leave()
    const texts = [...ben.host.store.state.values()].filter((value) => /"v":1,"share":/u.test(value)).map((value) => JSON.parse(value))
    assert.deepEqual(new Set(texts.map((memory) => memory.share)), new Set([share, other]))
    await apart('von Anna', 'LOKAL')
    await until(async () => has(await ben.text(bpath), 'von Anna'), 'Anna\'s file reaches Ben')
    await ben.open(bpath)
    await both('von Anna', 'LOKAL', 'Aus der Sitzung')
    assert.ok(!(await ben.text(bpath)).includes('zweite'))
  },
}
/** The state as an app from before this change left it. */
function forget(device) {
  for (const [key, value] of device.host.store.state) {
    if (/"v":1,"share":/u.test(value)) device.host.store.state.delete(key)
    else if (value.startsWith('{"s":')) { const { s, p, q } = JSON.parse(value); device.host.store.state.set(key, JSON.stringify({ s, p, q })) }
  }
  for (const local of Object.values(device.shares.persisted.shares)) for (const file of Object.values(local.files)) delete file.live
}

try {
  await begin(scene === 'reader' ? 'read' : 'edit')
  await scenes[scene]()
  log('passed')
  await finish(0)
} catch (error) {
  log(error?.stack ?? error)
  log(await say().catch(() => ''))
  await finish(1)
}
