import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const appRoot = fileURLToPath(new URL('..', import.meta.url))
const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')

const server = await createServer({
  root: appRoot,
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

const { MARKER_BRUSH, brushHasKeepColor, inkColorForBrush } = await server.ssrLoadModule('/src/lib/inkOptionSurface.ts')

try {
  assert.equal(MARKER_BRUSH, 'marker')
  assert.equal(brushHasKeepColor('marker'), true)
  assert.equal(brushHasKeepColor('highlighter'), true)
  assert.equal(brushHasKeepColor('fineliner'), false)
  assert.equal(inkColorForBrush('marker', '#000000', '#1a56f0'), '#000000')
  assert.equal(inkColorForBrush('highlighter', '#000000', '#ffd000'), '#ffd000')
  assert.equal(inkColorForBrush('fineliner', '#000000', '#1a56f0'), '#1a56f0')
  assert.match(board, /inkColorForBrush\(artBrush, penColor, artColor\)/)
  assert.match(board, /stripUsesPenColor \? penColor : artColor/)
  assert.match(board, /stripUsesPenColor \? colorChoices : artColorChoices/)

  // The Marker button replaces "Zeichnen": it starts on the marker brush and never opens the studio card.
  assert.match(board, /draw: \{ icon: Brush, label: 'Marker'.*onClick: \(\) => activateDrawing\(MARKER_BRUSH\) \}/)
  assert.equal(board.includes("label: 'Zeichnen'"), false)
  assert.equal(board.includes('lw-art-studio-trigger'), false)
  assert.match(board, /setArtPanelOpen\(false\)\n    setFigureLibraryOpen\(false\)\n    setGraphPanelOpen\(false\)\n    setMathSolverEnabled\(false\)/)
  assert.match(board, /inkMode === 'drawing' && tool === 'pen' && artPanelOpen && \(!inline/)

  // One strip for every drawing brush; brushes, special inks and pictograms live in the studio card.
  const stripAt = board.indexOf('data-ink-brush={artBrush}')
  const stripEnd = board.indexOf(") : tool === 'eraser' ?", stripAt)
  assert.ok(stripAt > 0 && stripEnd > stripAt)
  const strip = board.slice(stripAt, stripEnd)
  for (const token of ['Zeichenfarbe', 'Breite', 'Größe', 'Deckkraft', 'Farben nicht mischen', 'brushHasKeepColor(artBrush)', 'aria-label="Zeichenstudio"', 'lw-art-studio-button']) {
    assert.ok(strip.includes(token), token)
  }
  for (const token of ['aria-label="Pinsel"', 'aria-label="Spezialfarben"', 'aria-label="Piktogramme"', 'lw-pen-strip-brushes', 'lw-pen-strip-inks', 'lw-pen-strip-symbols']) {
    assert.equal(strip.includes(token), false, token)
  }
  assert.ok(strip.indexOf('Farben nicht mischen') < strip.indexOf('lw-art-studio-button'), 'studio button is last')
  assert.match(board, /aria-label="Stift"/)
  assert.match(board, /className="lw-pen-strip"/)

  const studioAt = board.indexOf('<aside className={`lw-art-studio')
  const studio = board.slice(studioAt, studioAt + 1800)
  assert.match(studio, /className=\{`lw-art-studio/)
  assert.match(studio, /role="tablist" aria-label="Bereiche des Zeichenstudios"/)
  assert.equal((board.match(/id="lw-art-tab-/g) || []).length, 3)

  // Fill and midpoint sit next to / behind the marker.
  assert.match(board, /fill: \{ icon: PaintBucket, label: 'Füllen'.*onClick: activateFill \}/)
  assert.match(board, /midpoint: \{ icon: Diameter, label: 'Mittelpunkt'.*onClick: toggleMidpoint \}/)

  console.log('marker-compact ok')
} finally {
  await server.close()
}
