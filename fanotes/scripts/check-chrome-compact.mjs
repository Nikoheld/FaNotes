import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
const css = readFileSync(new URL('../src/styles.css', import.meta.url), 'utf8')
const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
const paperPicker = readFileSync(new URL('../src/components/PaperStylePicker.tsx', import.meta.url), 'utf8')

assert.doesNotMatch(app, /className="note-meta-bar"/)
assert.doesNotMatch(app, /className="statusbar"/)
assert.doesNotMatch(app, /<footer[^>]*statusbar/)
assert.doesNotMatch(app, /detected-text-language|Automatisch erkannte Sprache|activeWordCount/)
assert.doesNotMatch(css, /\.note-meta-bar\b|\.statusbar\b|44px minmax\(0, 1fr\) 28px/)
assert.match(css, /grid-template:\s*32px minmax\(0, 1fr\) \/ minmax\(0, 1fr\)/)

const chromeStart = app.indexOf('<nav className="ribbon"')
const chromeEnd = app.indexOf('editor-stage', chromeStart)
assert.ok(chromeStart >= 0 && chromeEnd > chromeStart)
const chrome = app.slice(chromeStart, chromeEnd)
for (const token of [
  'Tag hinzufügen',
  'Tag entfernen',
  '<PaperStylePicker',
  'Vorherige Tagesnotiz',
  'Nächste Tagesnotiz',
  'Seitenleiste einblenden',
  'Update bereit',
  'Jetzt speichern',
  'sync-status-item',
  'addon-status-item',
]) {
  assert.ok(chrome.includes(token), token)
}
assert.equal(chrome.includes('Pfad der Notiz'), false)
assert.equal(app.includes('note-breadcrumbs'), false)
assert.equal(css.includes('.note-breadcrumbs'), false)
assert.match(css, /\.note-tab \{[^}]*flex:\s*1 1 160px/)
assert.match(css, /\.note-tab \{[^}]*max-width:\s*320px/)
assert.match(chrome, /!isPdfActive && !drawingOpen && \([\s\S]*<PaperStylePicker/)
assert.equal((board.match(/onClick(?:=\{|: )beginInkEdit\b/g) || []).length, 2)
assert.equal(chrome.includes('Kästchengrösse'), false)
assert.equal(chrome.includes('<footer'), false)

assert.doesNotMatch(board, /aria-label="Kästchengrösse"/)
assert.match(paperPicker, /Notizhintergrund/)
assert.match(paperPicker, /Nur für diese Notiz/)

console.log('chrome-compact ok')
