// Pages of handwriting that are in no file and on no board that saves them (src/lib/unsavedInk.ts): saved again until it works,
// begun with by the next board of the note, stored for the next start, told at closing. Every page counts by its own key, never by
// the name of its note. No clock is waited for: `flush` is what the timer calls.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import work from '../electron/unsaved-work.cjs'
import { createServer } from 'vite'

const vite = await createServer({ configFile: false, server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { AnotherNoteError, isAnotherNote, UnsavedInk } = await vite.ssrLoadModule('/src/lib/unsavedInk.ts')
  const make = ({ room = () => true } = {}) => {
    const told = [], stored = new Map()
    const ink = new UnsavedInk({
      pathOf: (page) => page.notePath, onChange: () => {}, onSay: (path, word) => told.push(`${path} ${word}`),
      keep: async (key, entry) => { if (!entry) { stored.delete(key); return false } if (!room()) return false; stored.set(key, `${entry.page.drawingJson}${entry.apart ? ' apart' : ''}`); return true },
    })
    return { ink, told, stored }
  }
  const page = (pageKey, drawingJson, more = {}) => ({ pageKey, notePath: 'a', drawingJson, title: 'T', ...more })
  const refuse = async () => { throw new Error('EIO') }
  const other = async () => { throw new AnotherNoteError('eine andere Notiz') }
  const soon = () => new Promise((resolve) => { setTimeout(resolve, 0) })
  const what = (ink) => ink.unsaved().map(({ key, page: { drawingJson }, apart }) => `${key} ${drawingJson}${apart ? ' apart' : ''}`)
  const test = async (name, body) => { await body(); console.log(`PASS  ${name}`) }

  await test('it goes on waiting, whole, and is saved once the disk works; stored only from the second failed try', async () => {
    const { ink, told, stored } = make()
    let works = false
    const written = []
    ink.put(page('k1', '1'), 'retry', async (one) => { if (!works) throw new Error('EIO'); written.push(one.drawingJson) })
    assert.equal(await ink.flush(), false)
    assert.equal(stored.size, 0)
    await ink.flush()
    assert.deepEqual([...stored], [['k1', '1']])
    assert.deepEqual(what(ink), ['k1 1'])
    works = true
    assert.equal(await ink.flush(), true)
    await soon()
    assert.deepEqual([written, ink.size, told, stored.size], [['1'], 0, ['a waits', 'a saved'], 0])
  })
  await test('only a save of exactly this page takes it away; a board that began with it saves it with its own', async () => {
    const { ink } = make()
    ink.put(page('k1', '1'), 'retry', refuse)
    await ink.write(page('k9', 'of a board that never saw it'), async () => ({ inkVersion: 'v9' }))
    assert.equal(ink.size, 1)
    assert.equal(ink.pageFor('b'), null, 'no other note begins with it')
    assert.equal(ink.pageFor('a').key, 'k1')
    await ink.write(page('k2', '1 less a stroke', { pageHolds: ['k1'] }), async () => ({ inkVersion: 'v2' }))
    assert.equal(ink.size, 0, 'an erased stroke does not come back with a later try')
    ink.put(page('k1', '1'), 'retry', refuse)
    ink.put(page('k2', '1 2', { pageHolds: ['k1'] }), 'retry', refuse)
    assert.deepEqual(what(ink), ['k2 1 2'], 'that board failed too: its page has everything')
    await ink.write(page('k2', '1 2'), async () => ({}))
  })
  await test('a retry finds a replacement during close: the page is stored once even when its identity arrives late', async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'fanotes-close-ink-'))
    try {
      const store = work.createUnsavedStore({ directory })
      const waiting = page('k1', 'old')
      const batch = { vaultPath: '/v', items: [{ kind: 'ink', path: 'a', key: 'ink\0a\0k1', base: work.APART, data: waiting }] }
      let release
      const gate = new Promise((resolve) => { release = resolve })
      const ink = new UnsavedInk({
        pathOf: (one) => one.notePath, onChange: () => {}, onSay: () => {},
        keep: async (key) => { await gate; return store.keep(key, batch) },
      })
      ink.put(waiting, 'retry', other)
      const closing = ink.flush().then(() => store.save(batch))
      await soon()
      release()
      assert.equal(await closing, true)
      // A fresh process sees everything on disk, also after a kill while the question is open.
      const recovered = () => work.createUnsavedStore({ directory }).list().flatMap(({ items }) => items.map(({ data }) => data.drawingJson))
      assert.deepEqual(recovered(), ['old'])
      store.sealSession()
      assert.deepEqual(recovered(), ['old'])
    } finally { fs.rmSync(directory, { recursive: true, force: true }) }
  })
  await test('two notes of one name: the page set apart stays when the other is kept, saved, or set apart as well', async () => {
    const { ink, told, stored } = make()
    ink.put(page('k1', 'old'), 'retry', other)
    assert.equal(await ink.flush(), false)
    assert.deepEqual([what(ink), [...stored.values()], ink.pageFor('a'), ink.waitsFor('a'), ink.stuck], [['k1 old apart'], ['old apart'], null, false, 'a'])
    let works = false
    ink.put(page('k2', 'new'), 'retry', async () => { if (!works) throw new Error('EIO') })
    assert.deepEqual(what(ink), ['k1 old apart', 'k2 new'])
    assert.equal(ink.pageFor('a').key, 'k2')
    works = true
    await ink.flush()
    assert.deepEqual(what(ink), ['k1 old apart'])
    ink.put(page('k3', 'third'), 'apart', refuse)
    ink.put(page('k1', 'old and one more'), 'retry', refuse)
    assert.deepEqual(what(ink), ['k3 third apart', 'k1 old and one more apart'], 'once it belongs to no note, a later state of it does not either')
    await soon()
    assert.deepEqual([...stored.values()].sort(), ['old and one more apart', 'third apart'])
    assert.equal(told.filter((word) => word === 'a stored').length, 2, 'said once for each')
  })
  await test('a full disk of the profile: it is never said to be kept, and it is once there is room', async () => {
    let room = false
    const { ink, told, stored } = make({ room: () => room })
    ink.put(page('k1', '1'), 'apart', refuse)
    await soon()
    assert.deepEqual([told, stored.size], [['a memory'], 0])
    await ink.flush()
    assert.deepEqual(told, ['a memory'], 'said once')
    room = true
    await ink.flush()
    assert.deepEqual([told, stored.size], [['a memory', 'a stored'], 1])
    const broken = make({ room: () => { throw new Error('gone') } })
    broken.ink.put(page('k1', '1'), 'apart', refuse)
    await soon()
    assert.deepEqual(broken.told, ['a memory'])
  })
  await test('saves of one page go one after the other, and each starts from what the one before has written', async () => {
    const { ink } = make()
    const bases = []
    let let_go
    const first = ink.write(page('k1', '1', { inkBase: 'v0' }), async (base) => { bases.push(base); await new Promise((resolve) => { let_go = resolve }); return { inkVersion: 'v1' } })
    const second = ink.write(page('k2', '1 2', { inkBase: 'v0', pageHolds: ['k1'] }), async (base) => { bases.push(base); return { inkVersion: 'v2' } })
    await soon()
    assert.deepEqual(bases, ['v0'])
    let_go()
    await Promise.all([first, second])
    assert.deepEqual(bases, ['v0', 'v1'])
    await ink.write(page('k2', '1 2 3', { inkBase: 'v2' }), async (base) => { bases.push(base); return {} })
    assert.equal(bases.at(-1), 'v2', 'a board that knows its last version is not sent back')
    await assert.rejects(ink.write(page('k4', 'x'), refuse))
    await ink.write(page('k4', 'x'), async () => ({}))
  })
  await test('strokes beside a PDF are kept on their own: a save of the page does not take them away', async () => {
    const { ink } = make()
    ink.put(page('k1', 'beside'), 'retry', refuse, { whole: false, stuck: true, key: 'k1|' })
    ink.put(page('k1', 'on the PDF'), 'retry', refuse)
    await ink.write(page('k1', 'on the PDF'), async () => ({}))
    assert.deepEqual([what(ink), ink.pageFor('a'), ink.stuck], [['k1| beside'], null, 'a'])
    ink.setApart('k1|')
    assert.deepEqual(what(ink), ['k1| beside apart'])
  })
  await test('the error of the main process is known through the bridge', () => {
    assert.equal(isAnotherNote(new Error("Error invoking remote method 'fanotes:save-drawing': Error: ANOTHER_NOTE: Heft.md is not the note")), true)
    assert.equal(isAnotherNote(new Error('EIO')), false)
  })
  console.log('unsaved ink ok')
} finally { await vite.close() }
process.exit(0)
