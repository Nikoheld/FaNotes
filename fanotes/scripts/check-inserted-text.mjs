// The text of a handwriting conversion as one undo step (src/lib/insertedText.ts): it goes and comes back as a whole, what
// was typed since stays, and the user's own lines are never taken for it.
import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const vite = await createServer({ root, appType: 'custom', logLevel: 'silent', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
let failed = 0
const test = (name, run) => {
  try { run(); console.log(`ok   ${name}`) } catch (error) { failed += 1; console.log(`FAIL ${name}\n     ${String(error.message).slice(0, 400)}`) }
}
try {
  const { insertNoteText } = await vite.ssrLoadModule('/src/lib/insertedText.ts')
  const note = (start, value) => {
    const state = { text: start }
    state.step = insertNoteText({ read: () => state.text, write: (text) => { state.text = text }, save: async () => true }, value)
    return state
  }
  const MARK = '<!-- fanotes-ink:93e82c96-493a -->\n'

  test('undo and redo give exactly the text of before and after', () => {
    for (const start of ['', 'Alt', '# Titel\n\nAlt\n', 'Alt\n\n\n']) {
      const state = note(start, 'Neu\nzweite Zeile')
      const after = state.text
      assert.ok(after.startsWith(start) && after.endsWith('Neu\nzweite Zeile\n'))
      for (let round = 0; round < 3; round += 1) {
        assert.ok(state.step.isNext('undo') && !state.step.isNext('redo'))
        assert.equal(state.step.undo(), true); assert.equal(state.text, start)
        assert.ok(state.step.isNext('redo') && !state.step.isNext('undo'))
        state.step.redo(); assert.equal(state.text, after)
      }
    }
  })
  test('text typed since stays, above and below', () => {
    const state = note('Alt', 'Neu')
    state.text = `Oben\n${state.text}Unten`
    const typed = state.text
    assert.equal(state.step.isNext('undo'), false)
    assert.equal(state.step.undo(), true); assert.equal(state.text, 'Oben\nAlt\n\nUnten')
    state.step.redo(); assert.equal(state.text, typed)
  })
  test('text typed between undo and redo stays', () => {
    const state = note('Alt\n', 'Neu')
    state.step.undo(); state.text += 'Dazu\n'
    assert.equal(state.step.isNext('redo'), false)
    state.step.redo(); assert.equal(state.text, 'Alt\nDazu\nNeu\n')
    state.step.undo(); assert.equal(state.text, 'Alt\nDazu\n')
  })
  test('an inserted text that was edited is not touched, and redo then adds nothing', () => {
    for (const edited of ['Alt\n\nNeu und mehr\n', 'Alt\n\nNe\n', 'Alt\n', '']) {
      const state = note('Alt', 'Neu')
      state.text = edited
      assert.equal(state.step.undo(), false); assert.equal(state.text, edited)
      state.step.redo(); assert.equal(state.text, edited)
    }
  })
  test("the user's own equal lines stay", () => {
    const state = note('Neu\nAlt\n', 'Neu')
    state.step.undo(); assert.equal(state.text, 'Neu\nAlt\n')
    state.step.redo(); state.text = 'Neu\nAlt\nNeu geändert\n'
    assert.equal(state.step.undo(), false); assert.equal(state.text, 'Neu\nAlt\nNeu geändert\n')
  })
  test('the hidden ink anchor a save adds is no typing and stays', () => {
    const state = note('Alt\n', 'Neu')
    state.text += MARK
    assert.ok(state.step.isNext('undo'))
    state.step.undo(); assert.equal(state.text, `Alt\n${MARK}`)
    assert.ok(state.step.isNext('redo'))
    state.step.redo(); assert.equal(state.text, `Alt\nNeu\n${MARK}`)
    assert.ok(state.step.isNext('undo'))
  })
} finally {
  await vite.close()
}
console.log(failed ? `${failed} failed` : 'inserted text: all passed')
process.exit(failed ? 1 : 0)
