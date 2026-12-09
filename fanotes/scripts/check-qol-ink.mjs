// QoL round (ink): tool keys, selection keys and recent colors in the drawing board.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const board = readFileSync(join(root, 'src/components/DrawingBoard.tsx'), 'utf8')
const en = JSON.parse(readFileSync(join(root, 'resources/i18n/en.json'), 'utf8'))

const start = board.indexOf('const handleKeyboard = (event: React.KeyboardEvent) => {')
assert.ok(start > 0, 'handleKeyboard exists')
const handler = board.slice(start, board.indexOf('const requestTraining', start))

// Tool keys: plain letters only, never while typing in a field, never with a modifier.
assert.match(handler, /const typing = keyTarget instanceof HTMLElement && \(keyTarget\.isContentEditable \|\| \/\^\(TEXTAREA\|SELECT\)\$\/\.test\(keyTarget\.tagName\)/)
assert.match(handler, /keyTarget instanceof HTMLInputElement && !\/\^\(range\|color\|checkbox\|radio\|button/, 'sliders and colour pickers are not text fields')
assert.match(handler, /!typing && !event\.ctrlKey && !event\.metaKey && !event\.altKey && !event\.shiftKey && !event\.repeat/)
assert.match(handler, /toolKey === 'p'[^\n]*activateWriting\(\)/)
assert.match(handler, /toolKey === 'e'[\s\S]{0,400}activateEraser\(\)/)
assert.match(handler, /toolKey === 'v'[^\n]*beginInkEdit\(\)/)
assert.match(handler, /if \(tool === 'eraser'\) \{[^\n]*activateWriting\(\) \}\s*else activateEraser\(\)/, 'E again returns to the pen')
assert.match(board, /PEN_WIDTH_PRESETS: Record<string, number> = \{ 1: 2, 2: 4, 3: 8 \}/)
assert.match(handler, /PEN_WIDTH_PRESETS\[toolKey\]/)
// The drafting keys (Q/E/F/arrows of a placed ruler) still win over the tool keys.
assert.ok(handler.indexOf('handleDraftingKey(event)') < handler.indexOf("toolKey === 'e'"), 'a placed ruler keeps E')

// Selection keys: arrows nudge (Shift = bigger), Delete removes, Ctrl+D duplicates.
assert.match(handler, /const hasInkSelection = selectionPurpose === 'edit' && Boolean\(selectionRect\) && !selectionMode/)
assert.match(handler, /event\.shiftKey \? 0\.02 : 0\.004/)
assert.match(handler, /nudgeSelectedInk\(arrow\[0\], arrow\[1\]\)/)
assert.match(handler, /event\.key === 'Delete' \|\| event\.key === 'Backspace'[\s\S]{0,80}deleteSelectedInk\(\)/)
assert.match(handler, /toLowerCase\(\) === 'd'[\s\S]{0,80}copySelectedInk\(\)/)
assert.doesNotMatch(handler, /ctrlKey \|\| event\.metaKey\) && event\.key\.toLowerCase\(\) === 'd'/, 'Ctrl+D is the app-wide Stift toggle')
const nudge = board.slice(board.indexOf('const nudgeSelectedInk = useCallback('), board.indexOf('const beginSelectionRecognition'))
assert.match(nudge, /pushInkUndo(?:Step)?\(/, 'a nudge is undoable')
assert.match(nudge, /nudgeBurstRef/, 'a burst of key presses is one undo step')
assert.match(nudge, /moveInkSelection\(strokesRef\.current, indexes, dx, dy\)/)

// Recent colors: custom colors only, newest first, at most five, persisted.
assert.match(board, /const RECENT_COLORS_KEY = 'fanotes\.ink\.recentColors'/)
assert.match(board, /\.slice\(0, 5\)\s*setRecentColors|const next = \[lower, \.\.\.recentColors\.filter\(\(entry\) => entry !== lower\)\]\.slice\(0, 5\)/)
assert.match(board, /!colorChoices\.includes\(lower\)/, 'palette colors are not duplicated into the recent row')
assert.match(board, /recentColors\.map\(\(color\) =>/)

// Every new UI string has an English entry.
for (const key of [
  'Zuletzt benutzte Farbe',
  'Handschrift schreiben oder vorhandene Wörter mehrfach durchkritzeln (P)',
  'Radierer: löscht den Buchstaben, den er wirklich berührt (E)',
  'Lasso (L): Handschrift einkreisen, dann ziehen zum Verschieben · an den Griffen größer, kleiner oder gespiegelt ziehen · Pfeiltasten schieben, D dupliziert, R färbt, Entf löscht',
  'Auswahl duplizieren (D)',
  'Auswahl löschen (Entf)',
  'Stiftbreite (Tasten 1, 2, 3 für dünn, mittel, dick; , und . feiner und breiter; C und X wechseln die Farbe)',
]) assert.ok(en[key], `en.json has ${key}`)

assert.match(handler, /toLowerCase\(\) === 'a' && tool === 'select'[\s\S]{0,80}selectAllInk\(\)/, 'Ctrl+A selects all ink in edit mode')
assert.match(handler, /toolKey === 'h'[\s\S]{0,200}activateDrawing\(MARKER_BRUSH\)/, 'H picks the highlighter')
assert.match(handler, /if \(event\.key === 'Delete' \|\| event\.key === 'Backspace'\) \{\s*event\.preventDefault\(\)\s*deleteSelectedInk\(\)/, 'Delete removes the lasso selection')
assert.match(board, /text: 'Nichts rückgängig zu machen\.'/)
assert.match(board, /text: 'Nichts wiederherzustellen\.'/)
assert.match(board, /className="lw-selection-actions" role="toolbar"/, 'quick actions sit on the selection')
assert.match(board, /const recolorSelectedInk = useCallback\(/)
for (const key of ['Nichts rückgängig zu machen.', 'Nichts wiederherzustellen.', 'Auswahl in der aktuellen Stiftfarbe färben (R)', 'Auswahl bearbeiten']) assert.ok(en[key], key)
assert.match(board, /keep keyboard shortcuts alive\.\n\s*queueMicrotask\(\(\) => boardRef\.current\?\.focus/, 'focus returns to the board after deleting a selection')
console.log(JSON.stringify({ toolKeys: true, selectionKeys: true, recentColors: true }))
