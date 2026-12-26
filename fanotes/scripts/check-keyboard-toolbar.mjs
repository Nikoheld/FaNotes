import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const runOnce = () => {
  const app = readFileSync(join(root, 'src/App.tsx'), 'utf8')
  const css = readFileSync(join(root, 'src/styles.css'), 'utf8')
  const formatting = readFileSync(join(root, 'src/components/FormattingToolbar.tsx'), 'utf8')

  assert.match(app, /className=\{`editor-toolbar \$\{drawingOpen \? 'is-ink' : 'is-type'\} \$\{sideToolbar \? 'is-vertical' : ''\}`\}/)
  assert.match(app, /aria-label="Eingabemodus"/)
  assert.match(app, /<span>Tastatur<\/span>/)
  assert.match(app, /<span>Stift<\/span>/)
  assert.match(app, /aria-label="Tastatur"/)
  assert.match(app, /aria-label="Stift"/)
  assert.match(app, /const editorToolbarVisible =/)
  // FN-83: the top bar holds the same buttons on every screen; the pen is in the bar of the note.
  const ribbon = app.slice(app.indexOf('<nav className="ribbon"'), app.indexOf('</nav>', app.indexOf('<nav className="ribbon"')))
  assert.doesNotMatch(ribbon, /ribbon-label">Stift</)
  assert.doesNotMatch(ribbon, /editorToolbarVisible/)
  assert.match(ribbon, /`save-status[^\n]*aria-label=\{saveText\}/)
  assert.equal(app.match(/title=(?:"Seitenleiste einklappen"|\{sidebarVisible \? 'Seitenleiste einklappen')/gu)?.length, 1)
  assert.match(css, /\.mode-switch button span \{ display: none; \}/)
  assert.match(app, /className=\{!drawingOpen \? 'is-active' : ''\}/)
  assert.match(app, /penModeToolbarSlot\(drawingOpen, isPdfActive\)/)
  assert.match(app, /INK_TOOLBAR_SLOT_ID/)
  assert.match(app, /<FormattingToolbar/)
  assert.match(formatting, /className="formatting-toolbar"/)
  assert.match(formatting, /aria-label="Markdown formatieren"/)

  const typeStart = css.indexOf('.editor-toolbar.is-type {')
  assert.ok(typeStart >= 0, 'keyboard mode must have its own .editor-toolbar.is-type styles')
  const inkDock = css.indexOf('.lw-draw-toolbar.is-docked-chrome {')
  assert.ok(inkDock > typeStart, 'type-mode chrome must sit next to the docked-ink rules')
  const typeBlock = css.slice(typeStart, inkDock)

  assert.match(typeBlock, /display:\s*flex/)
  assert.match(typeBlock, /align-items:\s*center/)
  // Unified toolbar design: 36 px docked bar, 28 px buttons, accent-tint active state (see the "Unified editing toolbars" block).
  assert.match(typeBlock, /min-height:\s*36px/)
  assert.match(typeBlock, /height:\s*36px/)
  assert.match(typeBlock, /background:\s*var\(--bg\)/)
  assert.match(typeBlock, /color:\s*var\(--text\)/)
  assert.doesNotMatch(typeBlock, /color:\s*#/)
  assert.doesNotMatch(typeBlock, /background:\s*#/)

  const unified = css.slice(css.indexOf('/* ---- Unified editing toolbars'))
  assert.ok(unified.length > 0, 'the unified toolbar block exists')
  const activeStart = unified.indexOf('.mode-switch button.is-active,')
  assert.ok(activeStart >= 0)
  const activeBlock = unified.slice(activeStart, unified.indexOf('}', activeStart) + 1)
  assert.match(activeBlock, /color:\s*var\(--accent-readable/)
  assert.match(activeBlock, /background:\s*var\(--panel-strong/)
  assert.doesNotMatch(activeBlock, /inset 0 0 0 1px/)

  assert.match(typeBlock, /\.editor-toolbar\.is-type \.formatting-toolbar \{/)
  const formatStart = typeBlock.indexOf('.editor-toolbar.is-type .formatting-toolbar {')
  const formatBlock = typeBlock.slice(formatStart, typeBlock.indexOf('}', formatStart) + 1)
  assert.match(formatBlock, /height:\s*28px/)
  assert.match(formatBlock, /mask-image:\s*none/)
  assert.match(unified, /\.formatting-toolbar button,[\s\S]*?\{[^}]*width:\s*28px;[^}]*height:\s*28px;[^}]*border-radius:\s*var\(--radius-md\)/)

  assert.match(unified, /\.lw-draw-toolbar\.is-docked-chrome \.lw-segmented button\.is-active,[\s\S]*?background:\s*var\(--toolbar-active-bg\)/)
  assert.match(css, /\.lw-draw-toolbar\.is-docked-chrome \{/)
  assert.doesNotMatch(typeBlock, /lw-draw-toolbar/)

  const row = css.slice(css.indexOf('.editor-toolbar {'), css.indexOf('.editor-toolbar.is-ink {') + 80)
  assert.match(row, /display:\s*flex/)
  assert.match(row, /align-items:\s*center/)

  return {
    typeMode: true,
    tastaturActive: true,
    formattingUnmasked: true,
    inkDockKept: true,
  }
}

const first = runOnce()
const second = runOnce()
assert.deepEqual(first, second)
console.log(JSON.stringify(first))
console.log('keyboard-toolbar ok')
