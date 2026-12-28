// Pages of handwriting whose board has closed and could not write them (src/lib/keptInk.ts): saved again until it works, begun
// with by the next board of the note, told at closing. No clock is waited for: `flush` is what the timer calls.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { KeptInk } = await vite.ssrLoadModule('/src/lib/keptInk.ts')
  const make = () => {
    const told = []
    const kept = new KeptInk({ pathOf: (page) => page.notePath, onKept: (path, reason) => told.push(`kept ${path} ${reason}`), onSaved: (path) => told.push(`saved ${path}`) })
    return { kept, told }
  }
  const page = (notePath, drawingJson) => ({ notePath, drawingJson, title: 'T' })
  {
    const { kept, told } = make()
    let works = false
    const written = []
    const first = page('a', '1')
    kept.add(first, 'failed', async (one) => { if (!works) throw new Error('EIO'); written.push(one.drawingJson) })
    assert.equal(await kept.flush(), false, 'the disk still refuses')
    assert.deepEqual(kept.unsaved(), [{ path: 'a', page: first }], 'it goes on waiting, whole')
    works = true
    assert.equal(await kept.flush(), true)
    assert.deepEqual([written, kept.size, told], [['1'], 0, ['kept a failed', 'saved a']])
  }
  {
    // The next board began with the kept page: what it saves has that page in it, less what was erased.
    const { kept } = make()
    const refuse = async () => { throw new Error('EIO') }
    const first = page('a', '1')
    kept.add(first, 'failed', refuse)
    kept.saved('a', page('a', 'of a board that opened before'))
    assert.equal(kept.size, 1, 'a board that never saw the page takes nothing from it')
    assert.equal(kept.pageFor('b'), null, 'no other note begins with it')
    assert.equal(kept.pageFor('a'), first)
    kept.saved('b', page('b', 'x'))
    assert.equal(kept.size, 1)
    kept.saved('a', page('a', '1 less a stroke'))
    assert.equal(kept.size, 0, 'an erased stroke does not come back with a later try')
    kept.add(first, 'failed', refuse)
    kept.pageFor('a')
    const second = page('a', '1 2')
    kept.add(second, 'failed', refuse)
    assert.deepEqual(kept.unsaved(), [{ path: 'a', page: second }], 'that board failed too: its page has everything')
    await kept.flush()
    await kept.flush()
  }
  {
    // Drawn before the page of the note was read: never saved over it, never shown as it, told at closing.
    const { kept } = make()
    const strokes = page('a', 'new strokes only')
    kept.add(strokes, 'unread', async () => assert.fail('never written over the page of the note'))
    assert.equal(await kept.flush(), false)
    assert.equal(kept.pageFor('a'), null)
    assert.deepEqual(kept.unsaved(), [{ path: 'a', page: strokes }])
    // A PDF with its side pages: its page belongs to two files, so no board begins with it and it is only named.
    kept.add(page('b.pdf', 'wide'), 'failed', async () => { throw new Error('EIO') }, false)
    assert.equal(kept.pageFor('b.pdf'), null)
    assert.deepEqual(kept.unsaved().at(-1), { path: 'b.pdf', page: null })
  }
  console.log('kept ink: ok')
} finally {
  await vite.close()
}
process.exit(0)
