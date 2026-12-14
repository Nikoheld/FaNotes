// Trivial hints ("nothing to undo") last about a second, are small, and do not stack; hints with an
// action or an error keep their time.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { BRIEF_HINT_MS, briefHintMs, isBriefHint } = await server.ssrLoadModule('/src/lib/briefHint.ts')
  const { inkNoticeAutoClearDelayMs } = await server.ssrLoadModule('/src/lib/inkNotice.ts')
  assert.equal(BRIEF_HINT_MS, 1000)
  assert.equal(inkNoticeAutoClearDelayMs({ kind: 'info', text: 'Nichts rückgängig zu machen.' }), 1000)
  assert.equal(inkNoticeAutoClearDelayMs({ kind: 'info', text: 'Nichts wiederherzustellen.' }), 1000)
  assert.equal(inkNoticeAutoClearDelayMs({ kind: 'error', text: 'Nichts rückgängig zu machen.' }), null, 'errors keep their time')
  assert.equal(inkNoticeAutoClearDelayMs({ kind: 'error', text: 'Die gespeicherte Zeichnung konnte nicht gelesen werden.' }), null)
  assert.equal(briefHintMs('Wechsle zur Tastatur, um das Datum in den Text zu setzen.'), 2000, 'a full sentence gets 2 s')
  assert.equal(briefHintMs('Nichts rückgängig zu machen.'), 1000)
  assert.equal(inkNoticeAutoClearDelayMs({ kind: 'info', text: 'Wechsle zur Tastatur, um das Datum in den Text zu setzen.' }), 2000)
  assert.equal(isBriefHint('Update-Download gestartet …'), false)

  const board = readFileSync(new URL('../src/components/DrawingBoard.tsx', import.meta.url), 'utf8')
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  // Every notice text of the brief class is really used somewhere, so the list cannot rot.
  const source = readFileSync(new URL('../src/lib/briefHint.ts', import.meta.url), 'utf8')
  const texts = [...source.matchAll(/^  '([^']+)',$/gm)].map((match) => match[1])
  assert.ok(texts.length > 20)
  for (const text of texts) assert.ok(board.includes(`'${text}'`) || app.includes(`'${text}'`), `unused brief hint: ${text}`)
  // A new brief toast replaces the old one (one hint, its time restarts).
  assert.ok(app.includes('brief && item.brief'))
  assert.ok(app.includes('briefHintMs(message)'))
  console.log('brief hints ok')
} finally {
  await server.close()
}
