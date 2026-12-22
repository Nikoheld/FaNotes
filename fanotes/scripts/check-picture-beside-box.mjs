// A picture pasted while a text box is edited lands next to the box, never on it and never outside the sheet.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const server = await createServer({ root, configFile: false, server: { middlewareMode: true }, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true } })
try {
  const { pictureBesideBox } = await server.ssrLoadModule('/src/lib/pictureBesideBox.ts')
  const sheet = { left: 0, top: 0, right: 100, bottom: 100 }
  const size = { width: 30, height: 20 }
  const rectOf = ({ x, y }) => ({ left: x - 15, right: x + 15, top: y - 10, bottom: y + 10 })
  const clear = (a, b) => a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom
  const left = { left: 5, top: 10, right: 40, bottom: 30 }
  assert.deepEqual(pictureBesideBox(left, size, sheet, [], 2), { x: 57, y: 20 }, 'right of the box when there is room')
  const right = { left: 60, top: 10, right: 95, bottom: 30 }
  assert.deepEqual(pictureBesideBox(right, size, sheet, [], 2), { x: 43, y: 20 }, 'else left of it')
  const wide = { left: 5, top: 10, right: 95, bottom: 30 }
  assert.deepEqual(pictureBesideBox(wide, size, sheet, [], 2), { x: 20, y: 42 }, 'else below it')
  const taken = { left: 0, top: 30, right: 100, bottom: 60 }
  const below = rectOf(pictureBesideBox(wide, size, sheet, [taken], 2))
  assert.ok(clear(below, taken) && clear(below, wide), 'below what is in the way there')
  const low = { left: 5, top: 80, right: 95, bottom: 98 }
  assert.ok(rectOf(pictureBesideBox(low, size, sheet, [], 2)).top >= 98, 'a sheet grows: below its last line')
  const onPage = rectOf(pictureBesideBox(low, size, sheet, [], 2, true))
  assert.ok(clear(onPage, low) && onPage.bottom <= 100, 'a PDF page does not: above the box')
  const full = rectOf(pictureBesideBox({ left: 0, top: 0, right: 100, bottom: 100 }, size, sheet, [], 2, true))
  assert.ok(full.top >= 0 && full.bottom <= 100, 'a page with no room still shows the whole picture')
  // Text left, right and below: the nearest room, not the end of the note.
  const lines = Array.from({ length: 40 }, (_, i) => ({ left: 0, top: i * 25, right: 60, bottom: i * 25 + 12 }))
  const tall = { left: 0, top: 0, right: 200, bottom: 1000 }
  const among = rectOf(pictureBesideBox({ left: 0, top: 300, right: 110, bottom: 320 }, size, { ...tall, right: 130 }, lines, 2))
  assert.ok(lines.every((line) => clear(among, line)) && Math.abs(among.top - 320) < 60, 'close to the box, off the text')
  // A box taller than the window: beside the part on screen.
  const view = { left: 0, top: 400, right: 200, bottom: 600 }
  const seen = rectOf(pictureBesideBox({ left: 0, top: 100, right: 110, bottom: 900 }, size, tall, [], 2, false, view))
  assert.ok(seen.top >= 400 && seen.bottom <= 600 && seen.left >= 110, 'on screen, beside the box')
  // A box that hangs out of the writing column on the left, as in a wide window: the free room below it starts at the edge of the column.
  const column = { left: 50, top: 0, right: 130, bottom: 1000 }
  const outside = rectOf(pictureBesideBox({ left: 20, top: 100, right: 110, bottom: 120 }, size, column, [{ left: 85, top: 122, right: 130, bottom: 400 }], 2))
  assert.deepEqual(outside, { left: 50, top: 122, right: 80, bottom: 142 }, 'right below the box, at the edge of the column')
  console.log('picture beside box: ok')
} finally {
  await server.close()
}
