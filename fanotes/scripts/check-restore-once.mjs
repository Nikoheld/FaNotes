// An unsaved edit is put back exactly once, however many routes bring it. A live-shared note that could not be saved at
// the close has its edit in three places at the next start: the recovered file, the live state on the server, and
// (only when the app ran a second longer) the local live cache. CI 2026-12-14 (desktop flow "Closing when a save fails,
// part 2", live-shared): the sentence ended up twice in the note. Two routes did that:
//   1. The editor took the shared text over (counted as typing, reported 90 ms later); the recovered file with the same
//      edit came in as outside text meanwhile and was merged on top of it (lib/outsideText.ts).
//   2. The live cache was saved before the typing, so the file (saved or recovered) looked like an offline edit of the
//      cache; it was made again on the cached lineage although the server had it already (lib/collab/liveChannel.ts).
// Both with the texts of the flow, plus the cases next to them: the other side wrote more, an ordinary offline edit
// still merges, typing in between stays. Then 50,000 random inserts from both sides at the same place, each route: a
// short insert of the other side is never taken for the same edit, nothing of either side is lost.
// Run: node scripts/check-restore-once.mjs
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createServer } from 'vite'
import * as Y from 'yjs'
import { noFileWatcher } from './lib/vite-no-watch.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const server = await createServer({
  root, appType: 'custom', logLevel: 'error',
  cacheDir: mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-restore-once-vite-')),
  server: { middlewareMode: true, hmr: false, ws: false },
  optimizeDeps: { noDiscovery: true, entries: [] },
  plugins: [noFileWatcher()],
})
let failed = 0
const test = async (name, body) => {
  try { await body(); console.log(`PASS  ${name}`) } catch (error) { failed += 1; console.log(`FAIL  ${name}\n      ${String(error?.stack ?? error).split('\n').slice(0, 8).join('\n      ')}`) }
}

const ORIGINAL = '# Notiz\n\nErster Satz äöü.'
const ADDED = 'Ungespeichert: ß und 12 Wörter.'
const EXPECTED = `${ORIGINAL}${ADDED}`

try {
  // ── 1. The editor: shared text taken over, then the recovered file as outside text ──
  const { outsideUpdate } = await server.ssrLoadModule('/src/lib/outsideText.ts')
  const { ChangeSet, EditorState } = await import('@codemirror/state')
  /** The editor holds `base` (what the app has), takes `shared` over unreported, then gets `outside` from the app. */
  const editor = (base, shared, outside, typedAfter = null) => {
    let state = EditorState.create({ doc: base })
    const takeover = state.update(outsideUpdate(state, base, null, shared))
    state = takeover.state
    let unsent = takeover.changes
    if (typedAfter) {
      const keys = state.update({ changes: { from: typedAfter.at, insert: typedAfter.keys } })
      unsent = unsent.compose(keys.changes)
      state = keys.state
    }
    return state.update(outsideUpdate(state, base, unsent, outside)).state.doc.toString()
  }
  await test('editor: the recovered file brings the edit the shared text already has: it is there once', () => {
    assert.equal(editor(`${ORIGINAL}\n`, EXPECTED, EXPECTED), EXPECTED)
    assert.equal(editor(`${ORIGINAL}\n`, EXPECTED, `${EXPECTED}\n`), EXPECTED)
  })
  await test('editor: the other person wrote more behind it or before it: both are kept, the edit once', () => {
    assert.equal(editor(ORIGINAL, `${EXPECTED} Anna.`, EXPECTED), `${EXPECTED} Anna.`)
    assert.equal(editor(ORIGINAL, `${ORIGINAL}Anna. ${ADDED}`, EXPECTED), `${ORIGINAL}Anna. ${ADDED}`)
  })
  await test('editor: different outside text at the same place is still merged in, nothing is lost', () => {
    const merged = editor(ORIGINAL, `${ORIGINAL} Anna.`, `${ORIGINAL} Ben.`)
    assert.ok(merged.includes(' Anna.') && merged.includes(' Ben.'), JSON.stringify(merged))
  })
  await test('editor: keys typed after the takeover stay, the edit comes once', () => {
    const merged = editor(ORIGINAL, EXPECTED, EXPECTED, { at: 2, keys: 'XY' })
    assert.equal(merged, `# XYNotiz\n\nErster Satz äöü.${ADDED}`)
  })
  await test('editor: keys typed meanwhile and an outside edit elsewhere are both kept', () => {
    const base = 'eins zwei drei'
    let state = EditorState.create({ doc: `${base}!` })
    const unsent = ChangeSet.of({ from: base.length, insert: '!' }, base.length)
    state = state.update(outsideUpdate(state, base, unsent, `EINS ${base.slice(5)}`)).state
    assert.equal(state.doc.toString(), 'EINS zwei drei!')
  })

  // ── 2. The live channel: a cache from before the typing, the server and the file with the edit ──
  const { LiveChannel } = await server.ssrLoadModule('/src/lib/collab/liveChannel.ts')
  const b64 = (bytes) => Buffer.from(bytes).toString('base64')
  /**
   * Bob's first session seeds ORIGINAL (cached), types `typed` (sent, never cached), Anna optionally writes `peer` behind
   * it. Bob opens again with `local` as his file. Returns the live text after the open and what Anna sees after the sync.
   */
  const reopen = async ({ typed = ADDED, peer = '', local, modified = true, sent = true }) => {
    const bob = new Y.Doc()
    bob.getText('text').insert(0, ORIGINAL)
    const cache = Y.encodeStateAsUpdate(bob)
    const updates = [{ q: 1, d: b64(cache) }]
    let vector = Y.encodeStateVector(bob)
    if (typed) {
      bob.getText('text').insert(ORIGINAL.length, typed)
      if (sent) updates.push({ q: updates.length + 1, d: b64(Y.encodeStateAsUpdate(bob, vector)) })
      vector = Y.encodeStateVector(bob)
    }
    const anna = new Y.Doc()
    for (const update of updates) Y.applyUpdate(anna, Buffer.from(update.d, 'base64'))
    if (peer) {
      const before = Y.encodeStateVector(anna)
      anna.getText('text').insert(anna.getText('text').length, peer)
      updates.push({ q: updates.length + 1, d: b64(Y.encodeStateAsUpdate(anna, before)) })
    }
    const port = {
      async send(body) { if (body.k === 'u') { updates.push({ q: updates.length + 1, d: body.d }); return { q: updates.length } } return { q: updates.length } },
      async fetch(since) { return { seq: updates.length, snapshot: null, updates: updates.filter((item) => item.q > since) } },
    }
    const store = { async load() { return { state: cache, pending: null, seq: 1 } }, async save() {} }
    const channel = new LiveChannel({ port, keys: null, channel: 'restore-once', deviceId: 'bob', canWrite: true, store })
    const opened = await channel.open(local, modified)
    assert.equal(opened.ok, true)
    await channel.flush()
    const text = channel.text.toString()
    await channel.close()
    for (const update of updates) Y.applyUpdate(anna, Buffer.from(update.d, 'base64'))
    return { text, anna: anna.getText('text').toString() }
  }
  await test('live: the file has the edit the server got before the cache was saved: it is there once', async () => {
    const { text, anna } = await reopen({ local: EXPECTED })
    assert.equal(text, EXPECTED)
    assert.equal(anna, EXPECTED)
  })
  await test('live: the file has more than the server got: only the rest is added', async () => {
    const { text, anna } = await reopen({ local: `${EXPECTED} Danach.` })
    assert.equal(text, `${EXPECTED} Danach.`)
    assert.equal(anna, `${EXPECTED} Danach.`)
  })
  await test('live: the server got only the first words: the rest is added once', async () => {
    const { text } = await reopen({ typed: 'Ungespeichert: ', local: EXPECTED })
    assert.equal(text, EXPECTED)
  })
  await test('live: the other person wrote behind it meanwhile: both are kept, the edit once', async () => {
    const { text, anna } = await reopen({ local: EXPECTED, peer: ' Anna.' })
    assert.equal(text, `${EXPECTED} Anna.`)
    assert.equal(anna, `${EXPECTED} Anna.`)
  })
  await test('live: an edit that never reached the server is merged as before', async () => {
    const { text, anna } = await reopen({ local: EXPECTED, sent: false })
    assert.equal(text, EXPECTED)
    assert.equal(anna, EXPECTED)
  })
  await test('live: an offline edit elsewhere merges with what the other person wrote', async () => {
    const { text } = await reopen({ typed: '', local: `# Notiz offline\n\nErster Satz äöü.`, peer: ' Anna.' })
    assert.equal(text, '# Notiz offline\n\nErster Satz äöü. Anna.')
  })
  // ── 3. Two people writing at the same place: nothing of either is dropped ──
  // Random inserts of 1-20 characters (words, umlauts, punctuation, list markers, digits, spaces, line breaks) from both
  // sides at the same place. Every character of both stays, except where one insert is the same edit as the start or end
  // of the other: at least 8 characters, cut between words (identical inserts of 8 or more are the plain case).
  // RESTORE_ONCE_ROUNDS (default 50000) and RESTORE_ONCE_SEED change the run.
  const rounds = Number(process.env.RESTORE_ONCE_ROUNDS) || 50_000
  let seed = Number(process.env.RESTORE_ONCE_SEED) || 11
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const pick = (list) => list[Math.floor(random() * list.length)]
  const PIECES = ['und', 'Hallo', 'Wörter', 'äöü', 'Übung', 'ß', 'e', 'a', 'He', 'llo', 'and more', '.', ',', '!', '- ', '- [ ] ', '1. ', '12', '7', ' ', ' ', '\n', 'Satz', 'Ungespeichert:']
  const write = (min, max) => {
    const length = min + Math.floor(random() * (max - min + 1))
    let text = ''
    while (text.length < length) text += pick(PIECES)
    return text.slice(0, length)
  }
  /** Two inserts: unrelated, identical, or one the start or end of the other. */
  const pair = () => {
    const a = write(1, 20)
    const mode = random()
    if (mode < 0.2) return [a, a]
    if (mode < 0.4) {
      const cut = 1 + Math.floor(random() * a.length)
      const part = random() < 0.5 ? a.slice(0, cut) : a.slice(a.length - cut)
      return random() < 0.5 ? [a, part] : [part, a]
    }
    return [a, write(1, 20)]
  }
  const WORD = /[\p{L}\p{N}_]/u
  const cutBetweenWords = (text, at) => at <= 0 || at >= text.length || !(WORD.test(text[at - 1]) && WORD.test(text[at]))
  /** The shorter insert may stand for a part of the longer one only as the same edit (written out here, not imported). */
  const sameEdit = (whole, part) => part.length >= 8 && ((whole.startsWith(part) && cutBetweenWords(whole, part.length)) || (whole.endsWith(part) && cutBetweenWords(whole, whole.length - part.length)))
  const counted = (text) => [...text].sort().join('')
  /** Null when the merge kept everything (or merged a same edit), else what went wrong. */
  const judge = (base, a, b, result) => {
    if (counted(result) === counted(base + a + b)) return null
    const [long, short] = a.length >= b.length ? [a, b] : [b, a]
    if (sameEdit(long, short) && counted(result) === counted(base + long)) return null
    return `lost text: base ${JSON.stringify(base)}, mine ${JSON.stringify(a)}, theirs ${JSON.stringify(b)} -> ${JSON.stringify(result)}`
  }
  const insertAt = (text, at, insert) => `${text.slice(0, at)}${insert}${text.slice(at)}`
  await test('short inserts of the other side are never taken for the same edit', async () => {
    const editorWith = (base, at, mine, theirs) => {
      let state = EditorState.create({ doc: base })
      const first = state.update(outsideUpdate(state, base, null, insertAt(base, at, mine)))
      state = first.state
      return state.update(outsideUpdate(state, base, first.changes, insertAt(base, at, theirs))).state.doc.toString()
    }
    for (const [mine, theirs] of [['Satz.', '.'], ['Wörter e', 'e'], ['- [ ] Einkaufen', '- [ ] '], ['and more', 'a'], ['12', '1']]) {
      const result = editorWith('Liste:\n', 7, mine, theirs)
      assert.equal(result.length, 'Liste:\n'.length + mine.length + theirs.length, `editor ${JSON.stringify(mine)} / ${JSON.stringify(theirs)} -> ${JSON.stringify(result)}`)
    }
    // Offline on the laptop, live on the phone, at the same place.
    for (const [offline, phone] of [['a', 'and more'], ['Hello world', 'He'], ['- ', '- [ ] x'], ['7', '8']]) {
      const base = 'Notiz: '
      const cached = new Y.Doc()
      cached.getText('text').insert(0, base)
      const cache = Y.encodeStateAsUpdate(cached)
      const other = new Y.Doc()
      Y.applyUpdate(other, cache)
      const vector = Y.encodeStateVector(other)
      other.getText('text').insert(base.length, phone)
      const updates = [{ q: 1, d: b64(cache) }, { q: 2, d: b64(Y.encodeStateAsUpdate(other, vector)) }]
      const port = { async send() { return { q: 3 } }, async fetch(since) { return { seq: 2, snapshot: null, updates: updates.filter((item) => item.q > since) } } }
      const store = { async load() { return { state: cache, pending: null, seq: 1 } }, async save() {} }
      const channel = new LiveChannel({ port, keys: null, channel: 'restore-once-short', deviceId: 'laptop', canWrite: true, store, serverCompacts: true })
      await channel.open(`${base}${offline}`, true)
      const result = channel.text.toString()
      await channel.close()
      assert.equal(result.length, base.length + offline.length + phone.length, `live ${JSON.stringify(offline)} / ${JSON.stringify(phone)} -> ${JSON.stringify(result)}`)
    }
  })
  const cases = () => Array.from({ length: rounds }, () => {
    const base = write(0, 30)
    const at = Math.floor(random() * (base.length + 1))
    const [a, b] = pair()
    return { base, at, a, b }
  })
  await test(`editor: ${rounds} inserts at the same place from both sides lose nothing`, () => {
    const losses = []
    let merged = 0
    for (const { base, at, a, b } of cases()) {
      // Mine arrives first (shared text taken over, or typed), theirs as outside text on the same base.
      let state = EditorState.create({ doc: base })
      const mine = state.update(outsideUpdate(state, base, null, insertAt(base, at, a)))
      state = mine.state
      const result = state.update(outsideUpdate(state, base, mine.changes, insertAt(base, at, b))).state.doc.toString()
      const problem = judge(base, a, b, result)
      if (problem) losses.push(problem)
      else if (result.length < base.length + a.length + b.length) merged += 1
    }
    console.log(`      ${merged} merged as the same edit, ${losses.length} losses`)
    assert.equal(losses.length, 0, losses.slice(0, 5).join('\n'))
  })

  await test(`live: ${rounds} offline inserts against the other person's live inserts at the same place lose nothing`, async () => {
    const losses = []
    let merged = 0
    for (const { base, at, a, b } of cases()) {
      const cached = new Y.Doc()
      cached.getText('text').insert(0, base)
      const cache = Y.encodeStateAsUpdate(cached)
      const phone = new Y.Doc()
      Y.applyUpdate(phone, cache)
      const vector = Y.encodeStateVector(phone)
      phone.getText('text').insert(at, b)
      const updates = [{ q: 1, d: b64(cache) }, { q: 2, d: b64(Y.encodeStateAsUpdate(phone, vector)) }]
      const port = { async send() { return { q: 3 } }, async fetch(since) { return { seq: 2, snapshot: null, updates: updates.filter((item) => item.q > since) } } }
      const store = { async load() { return { state: cache, pending: null, seq: 1 } }, async save() {} }
      const channel = new LiveChannel({ port, keys: null, channel: 'restore-once-fuzz', deviceId: 'laptop', canWrite: true, store, serverCompacts: true })
      const opened = await channel.open(insertAt(base, at, a), true)
      const result = channel.text.toString()
      await channel.close()
      if (!opened.ok) { losses.push(`not opened: ${JSON.stringify({ base, at, a, b })}`); continue }
      // The file is, letter for letter, what the room holds: there is nothing to add, however short the edit was.
      const equal = a === b && result === insertAt(base, at, a)
      const problem = equal ? null : judge(base, a, b, result)
      if (problem) losses.push(problem)
      else if (result.length < base.length + a.length + b.length) merged += 1
    }
    console.log(`      ${merged} merged as the same edit, ${losses.length} losses`)
    assert.equal(losses.length, 0, losses.slice(0, 5).join('\n'))
  })
} finally {
  await server.close()
}
console.log(failed ? `restore once: ${failed} failed` : 'restore once: all passed')
process.exit(failed ? 1 : 0)
