// The preview tab (FN-57) and the name of a new note (FN-43), without a browser.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false, ws: false } })
try {
  const load = (file) => server.ssrLoadModule(file)

  const nav = await load('/src/lib/workspaceNav.ts')

  // ── FN-57: the preview tab ──────────────────────────────────────────────
  const tab = (path, extra = {}) => ({ path, title: path, content: '', savedContent: '', ...extra })
  const three = [tab('a.md'), tab('p.md', { preview: true }), tab('b.md')]
  assert.deepEqual(nav.addTab(three, tab('n.md', { preview: true }), 'p.md').map((item) => item.path), ['a.md', 'p.md', 'n.md', 'b.md'], 'the next preview stands where the last one was')
  assert.deepEqual(nav.addTab(three, tab('n.md')).map((item) => item.path), ['a.md', 'p.md', 'b.md', 'n.md'])
  assert.equal(nav.addTab(three, tab('a.md', { preview: true }), 'p.md'), three, 'an open note gets no second tab')
  assert.equal(nav.keepTab(three, 'p.md')[1].preview, undefined, 'a kept tab is no preview')
  assert.equal(nav.keepTab(three, 'a.md'), three, 'nothing changes for a normal tab')
  const pinned = nav.togglePinnedTab(three, 'p.md').find((item) => item.path === 'p.md')
  assert.ok(pinned.pinned && !pinned.preview, 'pinning keeps the tab')
  const memory = nav.normalizeWorkspaceMemory({ tabs: ['a.md', 'p.md'], pinned: [], active: 'p.md', split: null, preview: 'p.md' })
  assert.equal(memory.preview, 'p.md', 'a preview is one after a restart too')
  assert.equal(nav.normalizeWorkspaceMemory({ tabs: ['a.md'], pinned: [], active: null, split: null, preview: 'gone.md' }).preview, undefined)
  assert.equal(nav.normalizeWorkspaceMemory({ tabs: ['a.md'], pinned: [], active: null, split: null }).preview, undefined, 'a workspace saved by an earlier version')

  // ── FN-43: the name of a new note ───────────────────────────────────────
  const { fileNameFromHeading } = await load('/src/lib/autoHeading.ts')
  assert.equal(fileNameFromHeading('# Optik\n\nText', 'Unbenannte Notiz'), 'Optik')
  assert.equal(fileNameFromHeading('# Unbenannte Notiz\n\nText', 'Unbenannte Notiz'), null, 'the first title gives no new name')
  assert.equal(fileNameFromHeading('Text ohne Titel', 'Unbenannte Notiz'), null)
  assert.equal(fileNameFromHeading('# \n\nText', 'Unbenannte Notiz'), null)
  assert.equal(fileNameFromHeading('# **Kraft** / Weg: [[Physik|heute]]?\n', 'x'), 'Kraft Weg heute')
  assert.equal(fileNameFromHeading('# ../..\n', 'x'), null, 'no name that leaves the folder')

  console.log('ui tabs ok')
} finally {
  await server.close()
}
