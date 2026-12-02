// QA round 2026-12-02 (qa-desktop-shell): window, accelerators, updater and packaging regressions.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const require = createRequire(import.meta.url)
const appRoot = fileURLToPath(new URL('..', import.meta.url))
const read = (relative) => readFileSync(join(appRoot, relative), 'utf8')

// D-2: the hidden default menu must not keep reload / force-reload / dev-tools accelerators in a packaged app.
{
  const { disableUnsafeAccelerators } = require('../electron/shell-accelerators.cjs')
  const make = () => [
    { role: 'fileMenu', submenu: { items: [{ role: 'quit', enabled: true }] } },
    { role: 'viewMenu', submenu: { items: [
      { role: 'reload', enabled: true }, { role: 'forceReload', enabled: true }, { role: 'toggleDevTools', enabled: true },
      { role: 'resetZoom', enabled: true }, { role: 'zoomIn', enabled: true }, { role: 'zoomOut', enabled: true }, { role: 'togglefullscreen', enabled: true },
    ] } },
  ]
  const packaged = make()
  assert.equal(disableUnsafeAccelerators(packaged, { packaged: true }), 6)
  const view = packaged[1].submenu.items
  for (const item of view) assert.equal(item.enabled, item.role === 'togglefullscreen', item.role)
  assert.equal(packaged[0].submenu.items[0].enabled, true, 'quit stays')
  const dev = make()
  assert.equal(disableUnsafeAccelerators(dev, { packaged: false }), 3, 'dev keeps reload and dev tools')
  assert.match(read('electron/main.cjs'), /disableUnsafeAccelerators\(defaultMenu\.items/)
}

// D-3: AltGr (Ctrl+Alt on Windows) is never a shortcut modifier, so `\` and `|` can be typed.
{
  const { isPrimaryModifier } = await import('../src/lib/shortcutModifiers.ts')
  const altGr = { ctrlKey: true, metaKey: false, altKey: true, getModifierState: (key) => key === 'AltGraph' }
  assert.equal(isPrimaryModifier(altGr), false)
  assert.equal(isPrimaryModifier({ ctrlKey: true, metaKey: false, altKey: false, getModifierState: () => false }), true)
  assert.equal(isPrimaryModifier({ ctrlKey: false, metaKey: true, altKey: false }), true)
  assert.equal(isPrimaryModifier({ ctrlKey: false, metaKey: false, altKey: true }), false)
  const app = read('src/App.tsx')
  assert.match(app, /const mod = isPrimaryModifier\(event\)/)
  assert.match(app, /mod && !event\.altKey && \(event\.key === '\\\\' \|\| event\.code === 'Backslash'/, 'split shortcut ignores Alt combos')
}

console.log('desktop shell: accelerators passed')
