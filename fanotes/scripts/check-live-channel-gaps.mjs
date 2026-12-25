// LiveChannel must not skip server messages it has never seen. The server sequence is global (shared by
// every note of the user), so a number jumping ahead proves nothing: only a fetch may advance the cursor.
// Here a peer's update reaches the server (and its push is lost) between two of our own sends.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import * as Y from 'yjs'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root: appRoot, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
try {
  const crypto = await vite.ssrLoadModule('/src/lib/sync/crypto.ts')
  const { LiveChannel } = await vite.ssrLoadModule('/src/lib/collab/liveChannel.ts')
  const keys = await crypto.deriveShareKeys(crypto.newShareKey())
  const channel = 'share-1'
  const seal = async (bytes) => crypto.toBase64(await crypto.encryptBytes(keys, `live:${channel}:u`, bytes))

  const server = { seq: 0, snap: null, updates: [] }
  const port = {
    async send(body) {
      if (body.k === 'i') { server.seq += 1; server.snap = { q: server.seq, d: body.d }; return { q: server.seq, seq: server.seq } }
      if (body.k === 'u') { server.seq += 1; server.updates.push({ q: server.seq, d: body.d }); return { q: server.seq, seq: server.seq } }
      return { q: server.seq, seq: server.seq }
    },
    async fetch(since) {
      return { seq: server.seq, snapshot: server.snap && server.snap.q > since ? server.snap : null, updates: server.updates.filter((item) => item.q > since) }
    },
  }

  const live = new LiveChannel({ port, keys, channel, deviceId: 'a', canWrite: true })
  const opened = await live.open('hello', false)
  assert.equal(opened.ok, true)

  // A peer (own lineage) writes through the server; the push to us is lost.
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(live.doc))
  const captured = []
  peer.on('update', (update) => captured.push(update))
  peer.getText('text').insert(5, ' from peer')
  server.seq += 1
  server.updates.push({ q: server.seq, d: await seal(captured[0]) })

  // We type and our update is sent: its sequence number lies after the peer's.
  live.text.insert(0, 'X')
  await live.flush()
  await live.catchUp()
  assert.ok(live.text.toString().includes('from peer'), `the peer's update was skipped: ${JSON.stringify(live.text.toString())}`)
  await live.close()

  // FN-24: a large message is only announced, not pushed. Announced while a fetch already runs (which asked before it was
  // there), with a small message right behind it that moves the cursor past it, it must still arrive; also when the next fetch fails.
  for (const failOnce of [false, true]) {
    const remote = { seq: 0, snap: null, updates: [] }
    let hold = null
    let fail = false
    const slow = {
      async send(body) { remote.seq += 1; if (body.k === 'i') remote.snap = { q: remote.seq, d: body.d }; else if (body.k === 'u') remote.updates.push({ q: remote.seq, d: body.d }); return { q: remote.seq, seq: remote.seq } },
      async fetch(since) {
        if (fail) { fail = false; throw Object.assign(new Error('busy'), { status: 503 }) }
        const answer = { seq: remote.seq, snapshot: remote.snap && remote.snap.q > since ? remote.snap : null, updates: remote.updates.filter((item) => item.q > since) }
        if (hold) await hold
        return answer
      },
    }
    const ch = new LiveChannel({ port: slow, keys, channel, deviceId: 'a', canWrite: true })
    assert.equal((await ch.open('', false)).ok, true)
    const writers = ['first ', 'LARGE ', 'small '].map((text) => { const doc = new Y.Doc(); doc.getText('text').insert(0, text); return Y.encodeStateAsUpdate(doc) })
    const put = async (update) => { remote.seq += 1; const item = { q: remote.seq, d: await seal(update) }; remote.updates.push(item); return item }
    const first = await put(writers[0])
    let open
    hold = new Promise((resolve) => { open = resolve })
    void ch.handlePush({ c: channel, k: 'u', q: first.q, f: 'b', big: true })
    await new Promise((resolve) => setTimeout(resolve, 20))
    const large = await put(writers[1])
    void ch.handlePush({ c: channel, k: 'u', q: large.q, f: 'b', big: true })
    const small = await put(writers[2])
    await ch.handlePush({ c: channel, k: 'u', q: small.q, f: 'b', d: small.d })
    fail = failOnce
    hold = null
    open()
    const end = Date.now() + 5000
    while (!ch.text.toString().includes('LARGE') && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 20))
    assert.ok(['first', 'LARGE', 'small'].every((text) => ch.text.toString().includes(text)), `FN-24${failOnce ? ' (a fetch failed)' : ''}: ${JSON.stringify(ch.text.toString())}`)
    await ch.close()
  }

  // N1-CO1: close() during an in-flight send that then fails must keep the update as pending.
  {
    let saved = null
    const store = { async load() { return null }, async save(value) { saved = value } }
    // Every send from here on fails, but only once released: on a busy computer close() may send a second time.
    const waiting = []
    let released = false
    const release = () => { released = true; for (const refuse of waiting) refuse() }
    let failNext = false
    const slow = {
      ...port,
      send(body) {
        if (body.k === 'u' && failNext) {
          return new Promise((_, reject) => { const refuse = () => reject(Object.assign(new Error('network'), { status: 500 })); if (released) refuse(); else waiting.push(refuse) })
        }
        return port.send(body)
      },
    }
    const ch = new LiveChannel({ port: slow, keys, channel: 'co1', deviceId: 'c', canWrite: true, store })
    assert.equal((await ch.open('base', false)).ok, true)
    failNext = true
    ch.text.insert(4, '!')
    const flushing = ch.flush()
    const end = Date.now() + 10_000
    while (!waiting.length && Date.now() < end) await new Promise((resolve) => setTimeout(resolve, 5))
    assert.ok(waiting.length, 'the update is being sent (test setup)')
    const closing = ch.close()
    await new Promise((resolve) => setTimeout(resolve, 20))
    release()
    await flushing
    await closing
    assert.ok(saved && saved.pending, 'N1-CO1: the in-flight update was not saved as pending')
    const probe = new Y.Doc()
    Y.applyUpdate(probe, saved.state)
    Y.applyUpdate(probe, saved.pending)
    assert.equal(probe.getText('text').toString(), 'base!')
  }

  // N1-CO2: a lost first-writer race rebuilds the document; the joiner's presence must survive it.
  {
    const raceServer = { seq: 0, snap: null, updates: [] }
    const posted = []
    const racePort = {
      async send(body) {
        if (body.k === 'p') { posted.push(body); return { q: raceServer.seq, seq: raceServer.seq } }
        if (body.k === 'i') {
          if (raceServer.snap) throw Object.assign(new Error('exists'), { status: 409 })
          raceServer.seq += 1; raceServer.snap = { q: raceServer.seq, d: body.d }; return { q: raceServer.seq, seq: raceServer.seq }
        }
        raceServer.seq += 1; raceServer.updates.push({ q: raceServer.seq, d: body.d }); return { q: raceServer.seq, seq: raceServer.seq }
      },
      async fetch(since) {
        // The first fetch sees an empty server; the rival then wins before we initialise.
        if (!racePort.raced) {
          racePort.raced = true
          const rival = new Y.Doc(); rival.getText('text').insert(0, 'theirs')
          raceServer.seq += 1
          raceServer.snap = { q: raceServer.seq, d: crypto.toBase64(await crypto.encryptBytes(keys, 'live:race:u', Y.encodeStateAsUpdate(rival))) }
          return { seq: 0, snapshot: null, updates: [] }
        }
        return { seq: raceServer.seq, snapshot: raceServer.snap && raceServer.snap.q > since ? raceServer.snap : null, updates: raceServer.updates.filter((item) => item.q > since) }
      },
    }
    const ch = new LiveChannel({ port: racePort, keys, channel: 'race', deviceId: 'r', canWrite: true })
    const user = { name: 'joiner', color: '#000', colorLight: '#0003' }
    let changes = 0
    ch.awareness.on('change', () => { changes += 1 })
    ch.awareness.setLocalState({ user, cursor: null, pen: null })
    const oldId = ch.doc.clientID
    const result = await ch.open('mine', false)
    assert.equal(result.ok, true)
    assert.equal(ch.text.toString(), 'theirs', 'the rival session was joined')
    assert.notEqual(ch.doc.clientID, oldId, 'the race did not rebuild the document (test setup)')
    assert.equal(ch.awareness.getLocalState()?.user?.name, 'joiner', 'N1-CO2: the local presence was lost')
    assert.ok(ch.awareness.getStates().has(ch.doc.clientID), 'the state is not keyed by the new client id')
    assert.ok(changes >= 2, 'listeners attached before the rebuild still fire')
    await new Promise((resolve) => setTimeout(resolve, 300))
    assert.ok(posted.length >= 1, 'N1-CO2: no presence was posted after open')
    await ch.close()
  }

  // Closing the channel itself (the room key rotated, the share ended, access withdrawn) must reach the
  // note's close listeners: they release the sync guard of the file and let the editor join again.
  const { openLiveNote } = await vite.ssrLoadModule('/src/lib/collab/liveNotes.ts')
  const info = { shareId: 's', rel: 'a.md', canWrite: true, role: 'owner', peer: 'p', username: 'anna', deviceId: 'b' }
  const outcome = await openLiveNote({ info, port, keys, channelId: channel, store: undefined }, 'hello', false)
  assert.ok(outcome.note, 'the note opens')
  let closed = 0
  outcome.note.onClosed(() => { closed += 1 })
  await outcome.note.channel.close()
  assert.equal(closed, 1, 'closing the channel directly did not notify the note listeners')
  await outcome.note.close()
  assert.equal(closed, 1, 'the listeners run once')
  console.log('live channel checks passed')
} finally {
  await vite.close()
}
