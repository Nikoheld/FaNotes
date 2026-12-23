// What a save brings to the live links (queueLiveShareRefresh): the last state always arrives, also when saves come faster
// than a large page uploads, when the server refuses for a moment, and when another link is stopped meanwhile.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root, configFile: false, logLevel: 'silent', server: { middlewareMode: true, hmr: false, watch: null }, optimizeDeps: { noDiscovery: true } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const origin = 'https://share.example'
const link = (letter, rootPath, more = {}) => ({ id: letter.repeat(32), link: `${origin}/share/?id=${letter.repeat(32)}`, title: rootPath, rootPath, mode: 'live', kind: 'note', createdAt: '', stopped: false, ...more })
/** Each scene has a module of its own: the queue is one per window. */
const scene = async (name, run) => {
  vite.moduleGraph.invalidateAll()
  const share = await vite.ssrLoadModule('/src/lib/sync/share.ts')
  await run(share)
  share.cancelQueuedLiveShareRefresh()
  console.log(`ok ${name}`)
}
const setup = (share, links, answer = async () => 200) => {
  const text = Object.fromEntries(links.map((item) => [item.id, 'start']))
  const puts = []
  const page = {}
  const input = {
    settingsRecent: () => share.serializeShareDirectory({ shares: links }),
    loadEntries: async () => links.flatMap((item) => (item.kind === 'folder' ? [{ path: item.rootPath, kind: 'folder' }, { path: `${item.rootPath}/N.md`, kind: 'file', content: text[item.id] }] : [{ path: item.rootPath, kind: 'file', content: text[item.id] }])),
    origin,
    port: { exchange: async (request) => {
      if (request.method !== 'PUT') return { status: 200, body: '{}' }
      const body = JSON.parse(request.body)
      puts.push({ id: body.id, text: body.notes[0].content })
      const status = await answer(puts.length)
      if (status === 200) page[body.id] = body.notes[0].content
      return { status, body: '{}' }
    } },
  }
  return { text, puts, page, input }
}
try {
  await scene('saves that come faster than the page uploads', async (share) => {
    const a = link('a', 'A.md')
    const { text, puts, page, input } = setup(share, [a], async () => { await sleep(1200); return 200 })
    // A save every 0.7 s, for longer than one upload with its rest takes.
    for (let turn = 1; turn <= 8; turn += 1) {
      text[a.id] = `stand ${turn}`
      share.queueLiveShareRefresh(input)
      await sleep(turn % 4 === 0 ? 1600 : 700)
    }
    await sleep(6500)
    assert.equal(page[a.id], 'stand 8', 'the last state is on the page')
    assert.ok(puts.length <= 5, `${puts.length} uploads for 8 saves`)
  })
  await scene('a save during an upload does not end it, and goes out after it', async (share) => {
    const a = link('a', 'A.md')
    let release
    const first = new Promise((resolve) => { release = resolve })
    const { text, puts, page, input } = setup(share, [a], async (count) => { if (count === 1) await first; return 200 })
    text[a.id] = 'eins'
    share.queueLiveShareRefresh(input)
    await sleep(1700)
    assert.equal(puts.length, 1)
    text[a.id] = 'zwei'
    share.queueLiveShareRefresh(input)
    await sleep(1700)
    assert.equal(puts.length, 1, 'never two at a time: the older could arrive last')
    release()
    await sleep(100)
    assert.equal(page[a.id], 'eins')
    await sleep(1900)
    assert.equal(page[a.id], 'zwei')
  })
  await scene('a refused upload is sent again, without another save', async (share) => {
    for (const status of [503, 429, 403]) {
      share.cancelQueuedLiveShareRefresh()
      const a = link('a', 'A.md')
      const { text, puts, page, input } = setup(share, [a], async (count) => (count === 1 ? status : 200))
      text[a.id] = 'spät'
      share.queueLiveShareRefresh(input)
      await sleep(7200)
      assert.equal(puts.length, 2, `${status}: once more, then no more`)
      assert.equal(page[a.id], 'spät')
    }
  })
  await scene('a save of the handwriting goes to the links that show the note', async (share) => {
    const [a, b, folder, copy] = [link('a', 'Fach/A.famd'), link('b', 'Fach/AB.famd'), link('c', 'Fach', { kind: 'folder' }), link('d', 'Fach/A.famd', { mode: 'copy' })]
    const { puts, input } = setup(share, [a, b, folder, copy])
    share.queueLiveShareRefresh({ ...input, note: 'Fach/A.famd' })
    await sleep(1900)
    assert.deepEqual(puts.map((put) => put.id).sort(), [a.id, folder.id])
    share.queueLiveShareRefresh({ ...input, note: 'Anderes/A.famd' })
    await sleep(1900)
    assert.equal(puts.length, 2, 'another note sends nothing')
  })
  await scene('stopping one link does not lose what waits for another', async (share) => {
    const [a, b] = [link('a', 'A.md'), link('b', 'B.md')]
    const { text, puts, page, input } = setup(share, [a, b])
    text[b.id] = 'neu'
    share.queueLiveShareRefresh(input)
    await share.stopShare({ id: a.id, port: input.port, origin, directory: { shares: [a, b] } })
    await sleep(1900)
    assert.deepEqual(puts.map((put) => put.id), [b.id], 'the stopped one gets nothing')
    assert.equal(page[b.id], 'neu')
  })
  console.log('live share queue: ok')
} finally {
  await vite.close()
}
