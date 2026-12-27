// Writing links, text beside tables, code and formulas, the formatting bar in a table cell, and pasting lists, with real keys and
// clicks in the running app: once in a note and once in a text box on a sheet.
// Drives the real app (Electron under Xvfb) over CDP with a synthetic vault. Needs a built renderer (`vite build`), xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it. FANOTES_SHOT_DIR=<dir> saves screenshots of failures.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { enterBox } from './lib/text-box-keyboard.mjs'
import { sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const app = await startTextBoxApp({
  label: 'note editing edges',
  md: { 'Text.md': 'Ein kurzer Satz\n' },
  notes: { Blatt: { body: '# Blatt\n', boxes: [{ id: 'tf-a', page: 1, x: 0.1, y: 0.2, width: 0.6, fontSize: 16, text: 'Anfang', updatedAt: 1000 }] } },
})
if (!app) process.exit(77)
const { page } = app
const shots = process.env.FANOTES_SHOT_DIR
const keys = async (...names) => { for (const name of names) await page.keyboard.press(name) }
const type = (text) => page.keyboard.type(text)
/** Ctrl+V with this text (and HTML) on the clipboard. */
const paste = async (text, html) => {
  await app.copy(text, html)
  await keys('Control+v')
}
const ADDRESS = 'https://a.ch/x_y'
let failed = 0

const part = async (label, run) => {
  try { await run(); console.log(`ok ${label}`) } catch (error) {
    failed += 1
    console.error(`FAILED ${label}: ${String(error?.message ?? error).slice(0, 500)}`)
    await keys('Escape', 'Escape')
  }
}

/** The same steps in the note (`bar` is the bar above it) and in the box. */
const place = async (name, bar, content) => {
  const text = () => page.evaluate((selector) => document.querySelector(selector)?.cmTile?.view?.state.doc.toString() ?? null, content)
  const caretAt = (position) => page.evaluate(([selector, position]) => { const view = document.querySelector(selector).cmTile.view; view.focus(); view.dispatch({ selection: { anchor: position } }) }, [content, position])
  const is = async (expected, label) => {
    for (let tries = 0; tries < 20 && (await text()) !== expected; tries += 1) await sleep(50)
    assert.equal(await text(), expected, label)
  }
  const button = (label) => page.locator(`${bar} > button[aria-label="${label}"]`).click()
  const cell = page.locator(content).locator('.cm-table-shell [data-row="1"][data-column="0"]')
  /** Starts from `start`; `¦` is the caret. */
  const test = async (label, start, run) => {
    try {
      await page.evaluate(([selector, start]) => {
        const view = document.querySelector(selector).cmTile.view
        view.focus()
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: start.replace('¦', '') }, selection: { anchor: start.indexOf('¦') } })
      }, [content, start])
      await sleep(80)
      await run()
      console.log(`ok ${name}: ${label}`)
    } catch (error) {
      failed += 1
      console.error(`FAILED ${name}: ${label}: ${String(error?.message ?? error).slice(0, 500)}`)
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `edges-${name}-${failed}.png`.replace(/\s/gu, '-')) }) }
      if (name === 'text box') await enterBox(page, 'tf-a').catch(() => undefined)
    }
  }
  await test('Ctrl+K on a word: the address is typed, Enter ends it, writing goes on behind the link', 'Seite¦', async () => {
    await keys('Shift+Home', 'Control+k')
    await type(ADDRESS)
    await is(`[Seite](${ADDRESS})`)
    await keys('Enter')
    await type(' dann')
    await is(`[Seite](${ADDRESS}) dann`)
  })
  await test('Enter ends the address in a list item too', '- Seite¦', async () => {
    await keys('Shift+Control+ArrowLeft', 'Control+k')
    await type(ADDRESS)
    await keys('Enter', 'Enter')
    await type('zwei')
    await is(`- [Seite](${ADDRESS})\n- zwei`)
  })
  await test('Ctrl+K without a selection, then its text', '¦', async () => {
    await keys('Control+k')
    await type(ADDRESS)
    await keys('End')
    await type(' und')
    await is(`[Linktext](${ADDRESS}) und`)
  })
  await test('the address is corrected and pasted', 'Seite¦', async () => {
    await keys('Shift+Home', 'Control+k')
    await type('https://b.chh')
    await keys('Backspace')
    await is('[Seite](https://b.ch)')
    await keys('ArrowLeft', 'ArrowLeft', 'Delete')
    await type('d')
    await is('[Seite](https://b.dh)')
    await keys('Control+k')
    await paste(`${ADDRESS}\n`, `<a href="${ADDRESS}">${ADDRESS}</a>`)
    await is(`[Seite](${ADDRESS})`)
  })
  await test('Ctrl+K on a selected address: its text is typed next', `${ADDRESS}¦`, async () => {
    await keys('Shift+Home', 'Control+k')
    await type('Seite')
    await is(`[Seite](${ADDRESS})`)
  })
  await test('behind a link the text is not part of it, a corrected link text is', `Siehe [Seite](${ADDRESS})¦`, async () => {
    await keys('End')
    await type('x y')
    await is(`Siehe [Seite](${ADDRESS})x y`)
    await keys('Backspace', 'Backspace', 'Backspace', 'Backspace')
    await type('en')
    await is(`Siehe [Seiten](${ADDRESS})`)
  })
  await test('the same behind a bold link', `[**Seite**](${ADDRESS})¦`, async () => {
    await keys('End')
    await type(' y')
    await is(`**[Seite](${ADDRESS}) y**`, 'bold goes on, the link does not')
  })
  const TABLE = '| a | b |\n| --- | --- |\n| 1 | 2 |'
  await test('Backspace and Delete never glue text to a table', `Oben\n\n${TABLE}\n\n¦Text`, async () => {
    await keys('Backspace', 'Backspace')
    await is(`Oben\n\n${TABLE}\n\nText`)
    await caretAt(4)
    await keys('Delete', 'Delete', 'Delete')
    await is(`Oben\n${TABLE}\n\nText`)
  })
  await test('an empty line below a table can go, down to one', `${TABLE}\n\n\n¦`, async () => {
    await keys('Backspace', 'Backspace', 'Backspace', 'Backspace')
    await is(`${TABLE}\n`)
  })
  await test('Backspace behind a formula and a code block', '$$\nx^2\n$$\n\n```\ncode\n```\n¦Text', async () => {
    await keys('Backspace')
    await is('$$\nx^2\n$$\n\n```\ncode\n```\nText')
    await caretAt((await text()).indexOf('```') - 1)
    await type('Ende')
    await keys('Home', 'Backspace')
    await is('$$\nx^2\n$$\nEnde\n```\ncode\n```\nText', 'the free line above goes away, the formula stays')
    await keys('Backspace')
    await is('$$\nx^2\n$$\nEnde\n```\ncode\n```\nText')
    await keys('End', 'Delete')
    await is('$$\nx^2\n$$\nEnde\n```\ncode\n```\nText')
  })
  await test('the formatting bar and its shortcuts in a table cell', `${TABLE}\n\nletzte¦`, async () => {
    const row = (cell) => `| a | b |\n| --- | --- |\n| ${cell} | 2 |\n\nletzte`
    await cell.click()
    await keys('Control+a')
    await button('Fett')
    await is(row('**1**'))
    await button('Fett')
    await is(row('1'))
    await keys('Control+u')
    await is(row('<u>1</u>'))
    await keys('Control+i')
    await is(row('<u>*1*</u>'))
    await keys('Control+i', 'Control+u')
    await is(row('1'))
    await button('Aufzählung')
    await sleep(500)
    await is(row('1'), 'a list button leaves the note as it is')
    await keys('Control+k')
    await type(ADDRESS)
    await is(row(`[1](${ADDRESS})`))
  })
  await test('a list pasted into an empty list item, a heading into an empty heading', '- ¦', async () => {
    await paste('eins\nzwei', '<ul><li>eins</li><li>zwei</li></ul>')
    await is('- eins\n- zwei')
    await keys('Control+a', 'Control+a', 'Delete')
    await type('# ')
    await paste('Titel', '<h2>Titel</h2>')
    await is('## Titel')
  })
  await test('writing goes on below a new rule', 'oben¦', async () => {
    await page.locator(`${bar} .ftb-more button`).first().click()
    await page.locator('.ftb-popover:not(.motion-ghost) button[aria-label="Trennlinie"]').click()
    await type('unten')
    await is('oben\n\n---\n\nunten')
  })
  await test('a pasted checklist keeps its ticks', '¦', async () => {
    await paste('fertig\noffen', '<ul><li><input type="checkbox" checked> fertig</li><li><input type="checkbox"> offen</li></ul>')
    await is('- [x] fertig\n- [ ] offen')
  })
  await test('a ticked task stays ticked when the line below becomes one', '- [x] a\nb¦', async () => {
    await keys('Control+a', 'Control+a')
    await button('Aufgabenliste')
    await is('- [x] a\n- [ ] b')
  })
}

try {
  await page.locator('.file-tree__entry-button[data-path="Text.md"]').first().click()
  await page.locator('.cm-content .cm-line', { hasText: 'Ein kurzer Satz' }).click()
  await part('Ctrl+H with nothing to search for: what is typed first is the search', async () => {
    await page.locator('.cm-content').first().click()
    await keys('End', 'Control+h')
    await type('Satz')
    assert.equal(await page.locator('.fanotes-find input[name="search"]').inputValue(), 'Satz')
    await keys('Escape')
  })
  await part('the quick capture keeps its text when it is closed, until it is added', async () => {
    const field = page.locator('.quick-capture__text')
    await keys('Control+Shift+n')
    await field.waitFor()
    await type('Milch')
    await keys('Escape')
    await field.waitFor({ state: 'detached' })
    await keys('Control+Shift+n')
    await field.waitFor()
    assert.equal(await field.inputValue(), 'Milch')
    await keys('Control+Enter')
    await field.waitFor({ state: 'detached' })
    await keys('Control+Shift+n')
    await field.waitFor()
    assert.equal(await field.inputValue(), '')
    await keys('Escape')
    await field.waitFor({ state: 'detached' })
  })
  await page.locator('.cm-content').first().click()
  await place('note', '.formatting-toolbar:not(.note-text-field-toolbar *)', '.cm-content')
  await app.openNote('Blatt', 1)
  await enterBox(page, 'tf-a')
  await page.locator('.note-text-field-editor .cm-content').waitFor()
  await place('text box', '.note-text-field-toolbar .formatting-toolbar', '.note-text-field-editor .cm-content')
  assert.deepEqual(app.pageErrors, [])
} catch (error) {
  failed += 1
  console.error(error)
} finally {
  await app.quit()
  app.cleanup()
}
console.log(failed ? `note editing edges: ${failed} failed` : 'note editing edges: passed')
process.exit(failed ? 1 : 0)
