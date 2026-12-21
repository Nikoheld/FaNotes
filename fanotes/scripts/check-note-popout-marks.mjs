// A mark made in a note's own window while the main window already sent a newer state of the same note (a moved file,
// a layer read again): the main window must still take it (same text), and a mark that really is out of date is
// refused with a message, never dropped. Drives the main window's side (lib/useNotePopouts.ts) without Electron.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const alias = path.join(root, 'scripts', 'lib', 'mini-react.mjs')
const hookFile = process.env.POPOUT_HOOK || 'src/lib/useNotePopouts.ts'
const server = await createServer({ configFile: false, root, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true }, resolve: { alias: { react: alias } }, ssr: { noExternal: ['react'] } })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
try {
  const react = await server.ssrLoadModule('/scripts/lib/mini-react.mjs')
  const { useNotePopouts } = await server.ssrLoadModule(`/${hookFile}`)

  const published = []
  let onRequest = null
  const told = []
  globalThis.window = globalThis
  globalThis.window.fanotes = {
    notePopout: {
      publish: async (update) => { published.push(update); return true },
      tell: async (id, message) => { told.push({ id, message }); return true },
      focus: async () => true,
      onRequest: (callback) => { onRequest = callback; return () => { onRequest = null } },
    },
    onNoteLayerSaved: () => () => {},
    onVaultChanged: () => () => {},
  }
  const text = 'Ein erster Absatz mit Energie darin.'
  const tabsRef = { current: [{ path: 'Lesen.md', title: 'Lesen', kind: 'markdown', content: text, popout: 'win-1', hidden: true }] }
  const writes = []
  const saves = []
  const host = () => ({
    tabs: tabsRef.current, tabsRef, setTabs: () => {}, activePath: null, splitPath: null, holds: {}, holdsRef: { current: {} },
    settings: {}, paperByPath: {}, vaultSession: () => 1, readTab: async () => { throw new Error('unused') }, openNote: async () => true, closeTab: async () => {},
    currentText: (file) => tabsRef.current.find((tab) => tab.path === file).content,
    write: (file, content) => { writes.push({ file, content }) },
    save: async (file, content) => { saves.push({ file, content }); return true },
    resolveLink: () => null, openLink: async () => {}, toast: () => {},
  })
  const render = () => { react.beginRender(); useNotePopouts(host()); react.flushEffects() }
  const lastState = () => published.flatMap((update) => update.states ?? []).filter((state) => state.id === 'win-1').at(-1)
  const send = (request) => onRequest({ id: 'win-1', ...request })
  const mark = (seq) => ({ type: 'mark-text', seq, changes: [{ from: 22, to: 22, insert: '==' }, { from: 29, to: 29, insert: '==' }] })

  render()
  await sleep(50)
  const first = lastState()
  assert.ok(first && first.path === 'Lesen.md', 'the window got its first state')

  // The file is moved: a state with the new path goes out (the window takes it) ...
  tabsRef.current = [{ ...tabsRef.current[0], path: 'Ordner/Lesen.md' }]
  render()
  await sleep(400)
  const moved = lastState()
  assert.equal(moved.path, 'Ordner/Lesen.md')
  assert.ok(moved.seq > first.seq)

  // ... and the layers are read again afterwards: a newer state with the same text, which the window has not got yet.
  const holdsBefore = lastState().seq
  // (a state changes when its rev, path, title, hold, paper or text does: here the title)
  tabsRef.current = [{ ...tabsRef.current[0], title: 'Lesen (2)' }]
  render()
  await sleep(400)
  const newest = lastState()
  assert.ok(newest.seq > holdsBefore, 'a newer state was sent')
  assert.equal(newest.content, moved.content)

  // The window marks a word in the state it still shows (`moved`).
  writes.length = 0; saves.length = 0; told.length = 0
  send(mark(moved.seq))
  await sleep(100)
  assert.equal(told.length, 0, `the mark was refused as out of date although the text is the same: ${JSON.stringify(told)}`)
  assert.deepEqual(saves.map((entry) => entry.file), ['Ordner/Lesen.md'], 'the mark was saved into the moved file')
  assert.equal(saves[0].content, 'Ein erster Absatz mit ==Energie== darin.')

  // A mark from a text that really is old is refused, and the window is told.
  writes.length = 0; saves.length = 0; told.length = 0
  tabsRef.current = [{ ...tabsRef.current[0], content: `${text}\nNeu getippt.` }]
  render()
  await sleep(400)
  send(mark(newest.seq))
  await sleep(100)
  assert.equal(saves.length, 0, 'a mark made from older text was not applied')
  assert.deepEqual(told.map((entry) => entry.message.type), ['stale'], 'the window was told that the mark was refused')
  console.log('note-popout marks ok')
} finally {
  await server.close()
}
