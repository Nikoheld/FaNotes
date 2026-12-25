// Another note took the place of an open one (src/lib/replacedNote.ts): the order of the steps, with a made-up window that
// holds text and strokes. The working copies and the refusals are in electron/fanote-archive-writers.test.cjs.
import assert from 'node:assert/strict'
import { test, after } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
after(() => vite.close())
const { takeReplacedNote } = await vite.ssrLoadModule('/src/lib/replacedNote.ts')

/** `typedDuringSave`: rounds in which something is typed or drawn between the save and the lock. */
const world = ({ text = 'alt', ink = [], typedDuringSave = 0, saves = true, take = null, late = '', shares = false } = {}) => {
  const steps = []
  const state = { window: { text, ink: [...ink] }, work: { text: 'alt', ink: [] }, copy: null, locked: false, slips: typedDuringSave }
  const unsaved = () => state.window.text !== state.work.text || state.window.ink.join() !== state.work.ink.join()
  return {
    state, steps,
    io: {
      saveAndLock: async () => {
        steps.push('save')
        if (saves) state.work = { text: state.window.text, ink: [...state.window.ink] }
        if (state.slips > 0) { state.slips -= 1; state.window.text += '+'; state.window.ink.push(`s${state.slips}`) }
        state.locked = true
      },
      unsaved,
      unlock: () => { state.locked = false },
      leaveShares: async () => { steps.push('leave shares'); if (shares) throw new Error('shares') },
      take: async () => {
        steps.push('take')
        assert.ok(state.locked && !unsaved(), 'nothing is taken while the window holds something')
        if (take) return take()
        if (state.work.text !== 'alt' || state.work.ink.length) state.copy = state.work
        return { taken: true, notePath: 'X.md', ...(state.copy ? { copyPath: 'X (Konflikt).md' } : {}) }
      },
      load: async (notePath, copyPath) => {
        steps.push('load')
        if (late) { state.copy = { ...(state.copy ?? state.work), text: state.window.text + late }; copyPath ??= 'X (Konflikt).md' }
        state.window = { text: `neu:${notePath}`, ink: [] }
        return copyPath
      },
      loaded: async () => { steps.push('loaded'); assert.ok(state.locked, 'the tab is locked until the new note is there') },
    },
  }
}

test('unsaved text and strokes are in the copy of the old note before the new one is loaded', async () => {
  const { io, state, steps } = world({ text: 'alt, getippt', ink: ['strich'] })
  assert.deepEqual(await takeReplacedNote(io), { taken: true, copyPath: 'X (Konflikt).md' })
  assert.deepEqual(state.copy, { text: 'alt, getippt', ink: ['strich'] })
  assert.deepEqual(state.window, { text: 'neu:X.md', ink: [] })
  assert.deepEqual(steps, ['save', 'leave shares', 'take', 'load', 'loaded'])
  assert.equal(state.locked, false)
})
test('nothing unsaved: no copy to tell about', async () => {
  const { io, state } = world()
  assert.deepEqual(await takeReplacedNote(io), { taken: true })
  assert.equal(state.copy, null)
})
test('what slips in between the save and the lock is saved in another round', async () => {
  const { io, state, steps } = world({ typedDuringSave: 2 })
  await takeReplacedNote(io)
  assert.deepEqual(state.copy, { text: 'alt++', ink: ['s1', 's0'] })
  assert.deepEqual(steps, ['save', 'save', 'save', 'leave shares', 'take', 'load', 'loaded'])
})
test('keys that waited in the locked editor get a copy of their own when there was none', async () => {
  const { io, state } = world({ late: ' und mehr' })
  assert.deepEqual(await takeReplacedNote(io), { taken: true, copyPath: 'X (Konflikt).md' })
  assert.equal(state.copy.text, 'alt und mehr')
})
for (const [what, options] of [
  ['the text cannot be saved', { text: 'alt, getippt', saves: false }],
  ['the strokes cannot be saved', { ink: ['strich'], saves: false }],
  ['the main process could not write the copy', { text: 'alt, getippt', take: () => ({ taken: false }) }],
  ['its shares cannot be left', { text: 'alt, getippt', shares: true }],
  ['it fails with an error', { text: 'alt, getippt', take: () => { throw new Error('ENOSPC') } }],
]) {
  test(`${what}: the window keeps everything and can be edited again`, async () => {
    const { io, state, steps } = world(options)
    const before = structuredClone(state.window)
    assert.deepEqual(await takeReplacedNote(io), { taken: false })
    assert.deepEqual(state.window, before)
    assert.equal(state.locked, false)
    assert.ok(!steps.includes('load') && !steps.includes('loaded'))
  })
}
