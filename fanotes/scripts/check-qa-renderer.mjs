import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EditorState } from '@codemirror/state'
import { history, undo, undoDepth } from '@codemirror/commands'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(root, file), 'utf8')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const cache = await server.ssrLoadModule('/src/lib/editorHistoryCache.ts')
  const guards = await server.ssrLoadModule('/src/lib/shortcutGuards.ts')
  const dpr = await server.ssrLoadModule('/src/lib/devicePixelRatio.ts')

  // D-25: undo history survives an editor remount for the same text, and is dropped when the text differs.
  const extensions = [history()]
  let state = EditorState.create({ doc: 'a', extensions })
  state = state.update({ changes: { from: 1, insert: 'b' }, userEvent: 'input.type' }).state
  assert.equal(undoDepth(state), 1)
  cache.rememberHistoryState('note.md', state)
  const restored = cache.restoreHistoryState('note.md', 'ab', extensions)
  assert.ok(restored, 'history restored for identical text')
  assert.equal(undoDepth(restored), 1, 'undo depth kept after the remount')
  let undone = restored
  undo({ state: restored, dispatch: (tr) => { undone = tr.state } })
  assert.equal(undone.doc.toString(), 'a', 'Ctrl+Z undoes the typing after a tab switch')
  assert.equal(cache.restoreHistoryState('note.md', 'changed elsewhere', extensions), null, 'stale history is never applied to different text')
  assert.equal(cache.restoreHistoryState('other.md', 'ab', extensions), null)

  // D-24 / D-42: the editor keymap leaves Ctrl+/, Ctrl+D and Alt+Left/Right to the app.
  const keys = [...cache.editorDefaultKeymap, ...cache.editorSearchKeymap].map((binding) => binding.key)
  for (const key of ['Mod-/', 'Mod-d', 'Alt-ArrowLeft', 'Alt-ArrowRight']) assert.ok(!keys.includes(key), `${key} is not bound in the editor`)
  assert.ok(keys.includes('Mod-f') || keys.includes('Mod-a'), 'other bindings stay')

  // D-23: letters follow the physical key on non-Latin layouts.
  assert.equal(guards.shortcutLetter({ key: 'n', code: 'KeyN' }), 'n')
  assert.equal(guards.shortcutLetter({ key: 'т', code: 'KeyN' }), 'n')
  assert.equal(guards.shortcutLetter({ key: ',', code: 'Comma' }), ',')
  assert.equal(guards.shortcutLetter({ code: 'KeyN' }), '', 'a keydown without key (autofill, IME) must not throw')
  assert.equal(guards.shortcutLetter({ key: undefined, code: undefined }), '')
  assert.equal(guards.keyOf({}), '')
  assert.equal(guards.keyOf({ key: 'Tab' }), 'Tab')
  const field = (selector) => ({ closest: (query) => (query.includes(selector) ? {} : null) })
  assert.equal(guards.isPlainTextField(field('input')), true)
  assert.equal(guards.isPlainTextField({ closest: (query) => (query.startsWith('.cm-editor') ? {} : {}) }), false, 'the note editor is not a plain field')

  // D-27: the media query is re-armed after every change.
  const listeners = []
  const win = { devicePixelRatio: 1, matchMedia: (query) => { const entry = { query, handlers: new Set() }; listeners.push(entry); return { addEventListener: (_t, h) => entry.handlers.add(h), removeEventListener: (_t, h) => entry.handlers.delete(h) } } }
  let fired = 0
  const stop = dpr.watchDevicePixelRatio(() => { fired += 1 }, win)
  for (const ratio of [1.5, 1.25, 2]) {
    win.devicePixelRatio = ratio
    for (const h of [...listeners.at(-1).handlers]) h()
  }
  assert.equal(fired, 3, 'every DPR change is reported, not only the first')
  assert.match(listeners.at(-1).query, /2dppx/)
  stop()
  assert.equal(listeners.at(-1).handlers.size, 0)

  // Source-level wiring.
  const app = read('src/App.tsx')
  assert.match(app, /behindDialog = isModalOpen\(\)/, 'D-23 guard')
  assert.match(app, /if \(isModalOpen\(\) \|\| isPlainTextField\(event\.target\)\) return/, 'D-45 paste guard')
  assert.match(app, /dropEffect = 'none'/, 'D-44 no-drop cursor')
  // D-46 tab roles were reverted: close buttons inside the tab bar make a tablist fail axe aria-required-children.
  assert.doesNotMatch(app, /role="tablist"\n\s+aria-label="Offene Notizen"/, 'tab bar stays a group')
  assert.doesNotMatch(app, /onOpenLink=\{isWeb \? undefined/, 'E-33 links open on the web')
  assert.match(app, /\.\.\.\(isWeb \? \[\] : \[\{ id: 'addon-store'/, 'E-31 store hidden on the web')
  assert.match(read('src/components/DrawingBoard.tsx'), /if \(typing\) return\n\s+if \(event\.key === '\['\)/, 'D-26 brackets typed in fields')
  assert.match(read('src/components/SettingsModal.tsx'), /fanotes\.fasrv\.ch\/privacy[\s\S]*fanotes\.fasrv\.ch\/delete-account/, 'E-34 links')
  assert.match(read('electron/main.cjs'), /\['http:', 'https:', 'mailto:'\]\.includes\(parsed\.protocol\)/, 'D-43')
  assert.match(read('src/components/MarkdownEditor.tsx'), /tabEscape/, 'D-46 Escape then Tab leaves the editor')

  // E-32: the service-worker fingerprint changes when a file changes without a rename.
  const build = (body) => {
    const dir = mkdtempSync(join(tmpdir(), 'pwa-'))
    try {
      mkdirSync(join(dir, 'assets'))
      writeFileSync(join(dir, 'index.html'), '<html></html>')
      writeFileSync(join(dir, 'boot-theme.js'), body)
      writeFileSync(join(dir, 'ort-wasm-simd-threaded.mjs'), 'x')
      writeFileSync(join(dir, 'assets', 'ort-wasm-simd-threaded.mjs'), 'x')
      execFileSync('node', [join(root, 'scripts/build-web-pwa.mjs')], { env: { ...process.env, FANOTES_PWA_DIST: dir } })
      return /fanotes-web-([0-9a-f]+)/.exec(readFileSync(join(dir, 'sw.js'), 'utf8'))[1]
    } finally { rmSync(dir, { recursive: true, force: true }) }
  }
  assert.notEqual(build('one'), build('two'), 'sw.js cache name follows file contents')
  assert.equal(build('one'), build('one'))
  console.log('check-qa-renderer: ok')
} finally {
  await server.close()
}
