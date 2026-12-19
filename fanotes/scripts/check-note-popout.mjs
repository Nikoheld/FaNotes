// Notes in windows of their own, the parts without a window: which tabs the tab bar shows, what closing one means,
// edits by position, the settings that are handed over (never a key or token), and the remembered windows.
import assert from 'node:assert/strict'
import { createServer } from 'vite'

const server = await createServer({ configFile: false, logLevel: 'error', server: { middlewareMode: true, hmr: false, ws: false }, appType: 'custom', optimizeDeps: { noDiscovery: true } })
try {
  const popout = await server.ssrLoadModule('/src/lib/notePopout.ts')
  const nav = await server.ssrLoadModule('/src/lib/workspaceNav.ts')
  const defaultSettings = (await server.ssrLoadModule('/src/defaults.ts')).defaultSettingsForPlatform('linux')

  const tabs = [{ path: 'a.md' }, { path: 'b.md', popout: 'id-b', hidden: true }, { path: 'c.pdf', popout: 'id-c', hidden: false }]
  assert.deepEqual(popout.visibleTabs(tabs).map((tab) => tab.path), ['a.md', 'c.pdf'])
  assert.deepEqual(popout.tabsAfterClose(tabs, 'c.pdf', true)[2], { path: 'c.pdf', popout: 'id-c', hidden: true }, 'a note with a window only leaves the tab bar')
  assert.deepEqual(popout.tabsAfterClose(tabs, 'c.pdf', false).map((tab) => tab.path), ['a.md', 'b.md'])
  assert.deepEqual(popout.tabsAfterClose(tabs, 'a.md', true).map((tab) => tab.path), ['b.md', 'c.pdf'], 'a note without one is closed')

  assert.equal(popout.applyTextChanges('eins zwei drei', [{ from: 0, to: 0, insert: '==' }, { from: 4, to: 4, insert: '==' }, { from: 10, to: 14, insert: 'DREI' }]), '==eins== zwei DREI')
  for (const bad of [[{ from: 3, to: 99, insert: '' }], [{ from: 5, to: 2, insert: '' }], [{ from: -1, to: 2, insert: '' }], [{ from: 0, to: 4, insert: '' }, { from: 2, to: 6, insert: '' }], [{ from: 0, to: 1, insert: 5 }], [{ from: 0.5, to: 1, insert: '' }]]) {
    assert.equal(popout.applyTextChanges('eins zwei', bad), null, JSON.stringify(bad))
  }

  const handed = popout.popoutSettings({ ...defaultSettings, openAiApiKey: 'sk-secret', syncPassword: 'secret', anthropicApiKey: 'secret' })
  assert.ok(!JSON.stringify(handed).includes('secret'))
  assert.deepEqual(Object.keys(handed).filter((key) => /key|token|password|secret|sync|account/iu.test(key)), [])
  assert.equal(handed.theme, defaultSettings.theme)

  assert.equal(popout.notePopoutId('#note-popout=ab%2Dcd'), 'ab-cd')
  for (const hash of ['', '#note-popout=', '#subject-book=x', '#note-popout=%E0%A4%A']) assert.equal(popout.notePopoutId(hash), null, hash)
  for (const [path, can] of [['a.md', true], ['x/b.PDF', true], ['c.markdown', true], ['d.story', false], ['e.html', false], ['f.docx', false], ['', false], [null, false]]) assert.equal(popout.canPopOut(path), can, String(path))
  assert.ok(popout.touchesNoteLayers('x/a.pdf', 'x/a.famd') && popout.touchesNoteLayers('a.md', 'a.md'))
  assert.ok(!popout.touchesNoteLayers('x/a.pdf', 'x/ab.famd'))

  const memory = nav.normalizeWorkspaceMemory({ tabs: ['a.md'], pinned: [], active: 'a.md', split: null, popouts: ['b.md', 'b.md', 5, 'gone.md'] })
  assert.deepEqual(memory.popouts, ['b.md', 'gone.md'])
  assert.deepEqual(nav.pruneWorkspaceMemory(memory, (path) => path !== 'gone.md').popouts, ['b.md'])
  assert.deepEqual(nav.normalizeWorkspaceMemory({ tabs: ['a.md'] }), { tabs: ['a.md'], pinned: [], active: null, split: null }, 'what an older version wrote reads as before')
  console.log('note-popout ok')
} finally {
  await server.close()
}
