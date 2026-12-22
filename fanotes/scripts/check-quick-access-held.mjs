// The held-back "recent" list: a renamed note keeps its row (new path and title), a deleted one is not opened, and the
// "opened from the tab/sidebar" mark belongs to one path (a click on the already active tab leaves nothing behind).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { reconcileHeldList } = await server.ssrLoadModule('/src/lib/quickAccessList.ts')
  const { markNoteOpenOrigin, takeNoteOpenOrigin } = await server.ssrLoadModule('/src/lib/sidebarCalm.ts')
  const note = (path) => ({ path, title: path.replace(/\.md$/u, '') })
  const held = ['A.md', 'B.md', 'C.md'].map(note)
  const exists = (alive) => (path) => alive.includes(path)

  // Renamed (the app remaps its history): the row stays at its place with the new path and title.
  assert.deepEqual(reconcileHeldList(held, ['A.md', 'B2.md', 'C.md'].map(note), exists(['A.md', 'B2.md', 'C.md'])).map((entry) => entry.path), ['A.md', 'B2.md', 'C.md'])
  assert.equal(reconcileHeldList(held, ['A.md', 'B2.md', 'C.md'].map(note), exists(['A.md', 'B2.md', 'C.md']))[1].title, 'B2')
  // Deleted: the row stays (nothing moves) until it is clicked; the click sees `exists` false and applies the current list.
  assert.deepEqual(reconcileHeldList(held, ['A.md', 'C.md', 'D.md'].map(note), exists(['A.md', 'C.md', 'D.md'])).map((entry) => entry.path), ['A.md', 'B.md', 'C.md'])
  // Trashed by the person: it keeps its place even when an older note moves up into the current list at that position.
  const heldPaths = (trashed) => reconcileHeldList(held, ['A.md', 'B.md', 'D.md'].map(note), exists(['A.md', 'B.md', 'D.md']), trashed).map((entry) => entry.path)
  assert.deepEqual(heldPaths((path) => path === 'C.md'), ['A.md', 'B.md', 'C.md'])
  assert.deepEqual(heldPaths(), ['A.md', 'B.md', 'D.md'])
  // A note that only fell out of the current list but still exists is kept and still opens.
  assert.deepEqual(reconcileHeldList(held, ['A.md', 'C.md', 'D.md'].map(note), exists(['A.md', 'B.md', 'C.md', 'D.md'])).map((entry) => entry.path), ['A.md', 'B.md', 'C.md'])
  // A new note at the same position is not mistaken for a rename when the old one still exists.
  assert.deepEqual(reconcileHeldList(held, ['X.md', 'B.md', 'C.md'].map(note), exists(['A.md', 'X.md', 'B.md', 'C.md'])).map((entry) => entry.path), ['A.md', 'B.md', 'C.md'])

  // The open mark belongs to its path.
  markNoteOpenOrigin('tab', 'A.md')
  assert.equal(takeNoteOpenOrigin('A.md'), 'tab')
  assert.equal(takeNoteOpenOrigin('A.md'), 'other', 'taken once')
  markNoteOpenOrigin('tab', 'A.md') // a click on the tab that is already active: no note changes
  assert.equal(takeNoteOpenOrigin('Q.md'), 'other', 'a note opened by search right afterwards is not a tab switch')
  markNoteOpenOrigin('sidebar', 'B.md')
  assert.equal(takeNoteOpenOrigin('B.md'), 'sidebar')

  const quick = readFileSync(new URL('../src/components/SidebarQuickAccess.tsx', import.meta.url), 'utf8')
  assert.ok(quick.includes('reconcileHeldList(') && quick.includes('if (exists(path))'), 'a click on a missing note applies the current list')
  console.log('quick access held ok')
} finally {
  await server.close()
}
