// The shown pen width: never below 1, the old "2" reads "3", typed values convert back exactly,
// and every desktop width control goes through penWidthScale.ts (no second conversion).
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { penWidthShown, penWidthStored, formatPenWidth } = await server.ssrLoadModule('/src/lib/penWidthScale.ts')
  const { stepPenWidth } = await server.ssrLoadModule('/src/lib/penShortcuts.ts')
  assert.equal(penWidthShown(0.1), 1, 'the hairline reads 1')
  assert.equal(penWidthShown(0.05), 1, 'nothing reads below 1')
  assert.equal(penWidthShown(1), 2)
  assert.equal(penWidthShown(2), 3, 'the old 2 reads 3')
  assert.equal(penWidthShown(3.5), 4.5)
  assert.equal(penWidthShown(18), 19)
  assert.equal(penWidthStored(1), 0.1)
  assert.equal(penWidthStored(3), 2)
  assert.equal(penWidthStored(0), 0.1, 'a typed 0 lands on the floor')
  // Every shown tenth converts back to itself; the presets keep their stored width.
  for (let tenth = 10; tenth <= 430; tenth += 1) {
    const shown = tenth / 10
    assert.equal(Math.round(penWidthShown(penWidthStored(shown)) * 10) / 10, shown, `round trip ${shown}`)
  }
  for (const stored of [0.3, 1, 2, 3.5, 5, 8]) assert.equal(penWidthStored(penWidthShown(stored)), stored)
  assert.deepEqual([0.3, 1, 2, 3.5, 5, 8].map(formatPenWidth), ['1.2', '2', '3', '4.5', '6', '9'])
  // Even slider: shown steps of 0.1 move the stored width by 0.09 .. 0.1 only.
  for (let tenth = 10; tenth < 430; tenth += 1) {
    const delta = penWidthStored((tenth + 1) / 10) - penWidthStored(tenth / 10)
    assert.ok(delta > 0.089 && delta < 0.101, `step ${tenth}: ${delta}`)
  }
  // Keyboard steps stay on shown numbers.
  assert.equal(formatPenWidth(stepPenWidth(3.5, 1)), '5')
  assert.equal(formatPenWidth(stepPenWidth(0.1, 1)), '1.1')
  assert.equal(formatPenWidth(stepPenWidth(0.1, -1)), '1')

  // Wiring: no control shows a raw stored width.
  const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
  const settings = readFileSync(new URL('../src/components/SettingsModal.tsx', import.meta.url), 'utf8')
  assert.ok(board.includes("from '../lib/penWidthScale'"), 'board uses the shared scale')
  assert.ok(!/penWidth\.toFixed|artWidth\.toFixed/.test(board), 'no raw width text left')
  assert.ok(settings.includes('penWidthShown(settings.penWidth)') && settings.includes('penWidthStored('), 'settings convert')
  assert.ok(!/min=\{?["']?0\.1["']?\}? max=/.test(settings.split('Stiftbreite')[1] ?? ''), 'settings slider starts at 1')
  console.log('pen width scale ok')
} finally {
  await server.close()
}
