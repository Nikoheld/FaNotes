// What the checks need to know about a text box that is being edited. A box is edited by the note editor (one CodeMirror editor for
// the box that has the keyboard); a PDF form field, and a box opened before that editor has loaded, by a plain <textarea>. The hidden
// <textarea data-note-text-field> of a box always mirrors the text the app holds for it.

/** The box that has the keyboard: { id, where: 'editor' | 'cell' | 'plain', from, to }, or null. `from`/`to` are offsets in its Markdown. */
export const boxWithKeyboard = (page) => page.evaluate(() => {
  const active = document.activeElement
  const box = active?.closest?.('.note-text-field')
  if (!box || active.closest('.note-text-field-render')) return null
  const id = box.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field') ?? null
  if (active.matches('textarea')) return { id, where: 'plain', from: active.selectionStart, to: active.selectionEnd }
  const content = active.closest('.cm-content')
  const selection = content?.cmTile?.view?.state.selection.main
  if (!selection) return null
  return { id, where: active === content ? 'editor' : 'cell', from: selection.from, to: selection.to }
})

/** The Markdown in the open editor of a box right now (the app gets it a moment later), or null when no editor is open. */
export const openBoxText = (page) => page.evaluate(() => document.querySelector('.note-text-field-editor .cm-content')?.cmTile?.view?.state.doc.toString() ?? null)

/** The Markdown of box `id`: from its open editor, else what the app holds. */
export const boxText = (page, id) => page.evaluate((id) => {
  const area = document.querySelector(`[data-note-text-field="${id}"]`)
  const open = area?.closest('.note-text-field')?.querySelector('.note-text-field-editor .cm-content')?.cmTile?.view
  return open ? open.state.doc.toString() : area?.value ?? null
}, id)

/** Selects `from`..`to` of the Markdown in the open editor, as a toolbar check needs it (the gesture itself is not what is tested). */
export const selectInOpenBox = (page, from, to) => page.evaluate(([from, to]) => {
  const view = document.querySelector('.note-text-field-editor .cm-content')?.cmTile?.view
  if (!view) throw new Error('no text box is being edited')
  view.focus()
  view.dispatch({ selection: { anchor: from, head: to } })
}, [from, to])

/** Gives box `id` the keyboard the way a user does: a click on its text (an empty box that is open keeps it). */
export const enterBox = async (page, id) => {
  if ((await boxWithKeyboard(page))?.id === id) return
  const box = page.locator(`.note-text-field:has([data-note-text-field="${id}"])`)
  const render = box.locator('.note-text-field-render')
  if (await render.isVisible().catch(() => false)) await render.click()
  else await box.locator('.cm-content, textarea').locator('visible=true').first().click()
  await page.waitForFunction((id) => {
    const active = document.activeElement
    return active?.closest('.note-text-field')?.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field') === id
  }, id, { timeout: 10_000 })
}
