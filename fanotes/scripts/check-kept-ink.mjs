// Pages of handwriting whose board has closed and could not write them (src/lib/keptInk.ts): saved again until it works, begun
// with by the next board of the note, told at closing. No clock is waited for: `flush` is what the timer calls.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { ANOTHER_NOTE, KeptInk } = await vite.ssrLoadModule('/src/lib/keptInk.ts')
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
    assert.equal(kept.stuck, 'a', 'and named to whoever cannot go on because of it')
  }
  {
    // Another note took the name while the page waited: it is never written there, no board begins with it, the recovery gets it.
    const { kept, told } = make()
    let tries = 0
    const old = page('a', 'of the old note')
    kept.add(old, 'failed', async () => { tries += 1; return ANOTHER_NOTE })
    assert.equal(kept.waitsFor('a'), true)
    assert.equal(await kept.flush(), false)
    await kept.flush()
    assert.deepEqual([tries, kept.waitsFor('a'), kept.pageFor('a'), kept.stuck], [1, false, null, 'a'])
    assert.deepEqual([kept.unsaved(), told], [[{ path: 'a', page: old }], ['kept a failed', 'kept a unread']])
  }
  {
    // A PDF and the strokes beside it wait each on their own: a board begins with the page, the other part is no page of the note.
    const { kept, told } = make()
    let works = false
    const written = []
    const save = (name) => async () => { if (!works) throw new Error('EIO'); written.push(name) }
    const sheet = page('b.pdf', 'on the PDF')
    kept.add(page('b.pdf', 'all'), 'failed', save('beside'), false)
    assert.equal(kept.pageFor('b.pdf'), null)
    kept.add(sheet, 'failed', save('page'))
    assert.equal(kept.pageFor('b.pdf'), sheet)
    // The board that began with it draws beside the PDF only, and fails as well: the page on the PDF still waits.
    kept.add(page('b.pdf', 'more'), 'failed', save('more beside'), false)
    assert.deepEqual(kept.unsaved().map((entry) => entry.page), [null, sheet, null])
    assert.equal(kept.stuck, null, 'a retry can still help')
    works = true
    assert.equal(await kept.flush(), true)
    assert.deepEqual(written, ['beside', 'page', 'more beside'])
    assert.deepEqual(told.filter((line) => line.startsWith('saved')), ['saved b.pdf'], 'said once, when all of it is saved')
  }
  {
    // The file beside the PDF is damaged: saving again does not help as things are, until the file is whole again.
    const { kept, told } = make()
    let whole = false
    const { unreadableSidePagesError } = await vite.ssrLoadModule('/electron/sidePagesMerge.mjs')
    kept.add(page('b.pdf', 'beside'), 'failed', async () => { if (!whole) throw new Error(`Error invoking remote method: ${unreadableSidePagesError('damaged')}`) }, false)
    assert.equal(kept.stuck, null)
    assert.equal(await kept.flush(), false)
    assert.equal(kept.stuck, 'b.pdf', 'whoever cannot go on is told to quit and restore')
    whole = true
    assert.equal(await kept.flush(), true)
    assert.deepEqual([kept.stuck, told.at(-1)], [null, 'saved b.pdf'])
  }
  console.log('kept ink: ok')
} finally {
  await vite.close()
}
process.exit(0)
