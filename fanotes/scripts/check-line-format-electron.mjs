// The block buttons of the formatting bar (headings, lists, quote) with real clicks and keys, in the note and in a text box on a
// sheet: what is typed next is added and replaces nothing, a second press takes the format off, several lines and nested lists keep
// their shape, and one Ctrl+Z takes back one press and not the typing before it.
// Drives the real app (Electron under Xvfb) over CDP with a synthetic vault. Needs a built renderer (`vite build`), xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it. FANOTES_SHOT_DIR=<dir> saves screenshots.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { enterBox } from './lib/text-box-keyboard.mjs'
import { sleep, startTextBoxApp } from './lib/text-box-app.mjs'

const app = await startTextBoxApp({
  label: 'line format',
  md: { 'Text.md': 'Ein kurzer Satz\n' },
  notes: { Blatt: { body: '# Blatt\n', boxes: [{ id: 'tf-a', page: 1, x: 0.1, y: 0.2, width: 0.6, fontSize: 16, text: 'Anfang', updatedAt: 1000 }] } },
})
if (!app) process.exit(77)
const { page } = app
const keys = async (...names) => { for (const name of names) await page.keyboard.press(name) }
const type = (text) => page.keyboard.type(text)
const repeat = (key, count) => Array.from({ length: count }, () => key)
let failed = 0
const shots = process.env.FANOTES_SHOT_DIR

/** The same steps in the note (`bar` is the bar above it) and in the box. */
const place = async (name, bar, content) => {
  const text = () => page.evaluate((selector) => document.querySelector(selector)?.cmTile?.view?.state.doc.toString() ?? null, content)
  const press = async (label) => {
    const menu = page.locator('.ftb-popover:not(.motion-ghost)')
    const direct = page.locator(`${bar} > button[aria-label="${label}"]`)
    if (!(await direct.count())) {
      await page.locator(label.startsWith('Überschrift') ? `${bar} button[aria-label="Überschrift"]` : `${bar} .ftb-more button`).first().click()
      await menu.locator(`button[aria-label="${label}"]`).click()
      await menu.waitFor({ state: 'detached' }).catch(() => undefined)
    } else await direct.click()
    await page.waitForFunction((selector) => document.activeElement === document.querySelector(selector), content, { timeout: 3000 })
  }
  const is = async (expected, label) => {
    // The editor has the key at once; a short wait only for a slow machine.
    for (let tries = 0; tries < 10 && (await text()) !== expected; tries += 1) await sleep(50)
    assert.equal(await text(), expected, label)
  }
  const test = async (label, run) => {
    try {
      await keys(...repeat('Control+a', 3), 'Delete')
      await is('', 'the empty start')
      await run()
      console.log(`ok ${name}: ${label}`)
    } catch (error) {
      failed += 1
      console.error(`FAILED ${name}: ${label}: ${error?.message ?? error}`)
      if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, `line-format-${name}-${failed}.png`.replace(/\s/gu, '-')) }) }
      await keys('Escape').catch(() => undefined)
      if (name === 'text box') await enterBox(page, 'tf-a').catch(() => undefined)
    }
  }
  for (const [label, prefix] of [['Überschrift 2', '## '], ['Aufzählung', '- '], ['Nummerierte Liste', '1. '], ['Aufgabenliste', '- [ ] '], ['Zitat', '> ']]) {
    await test(`${label}: typing on, the caret in a word, a second press`, async () => {
      await type('Titel')
      await press(label)
      await type(' weiter')
      await is(`${prefix}Titel weiter`, 'typing on after the press')
      await keys(...repeat('ArrowLeft', 3))
      await press(label)
      await type('X')
      await is('Titel weiXter', 'off, with the caret in the word')
      await press(label)
      await type('Y')
      await is(`${prefix}Titel weiXYter`, 'on, with the caret in the word')
    })
    await test(`${label}: on an empty line`, async () => {
      await press(label)
      await type('neu')
      await is(`${prefix}neu`)
    })
    await test(`${label}: one Ctrl+Z takes back the press only`, async () => {
      await type('Titel')
      await press(label)
      await type('Z')
      await is(`${prefix}TitelZ`)
      await keys('Control+z')
      await is(`${prefix}Titel`, 'the typing after the press')
      await keys('Control+z')
      await is('Titel', 'the press')
      await keys('Control+y')
      await is(`${prefix}Titel`, 'redo')
    })
  }
  await test('several lines selected: on, still selected, off, one Ctrl+Z each', async () => {
    await type('eins\nzwei\n\ndrei')
    await keys(...repeat('Shift+ArrowUp', 3), 'Shift+Home')
    await press('Nummerierte Liste')
    await is('1. eins\n2. zwei\n\n3. drei', 'on')
    await press('Aufzählung')
    await is('- eins\n- zwei\n\n- drei', 'another list')
    await press('Aufzählung')
    await is('eins\nzwei\n\ndrei', 'off')
    await keys('Control+z')
    await is('- eins\n- zwei\n\n- drei', 'first undo')
    await keys('Control+z')
    await is('1. eins\n2. zwei\n\n3. drei', 'second undo')
    await keys('Control+z')
    await is('eins\nzwei\n\ndrei', 'third undo')
  })
  await test('a nested list keeps its levels', async () => {
    await type('- eins\n')
    await keys('Tab')
    await type('innen')
    await is('- eins\n  - innen', 'typed')
    await keys('Shift+ArrowUp', 'Shift+Home')
    await press('Nummerierte Liste')
    await is('1. eins\n   1. innen', 'numbered')
    await press('Aufzählung')
    await is('- eins\n  - innen', 'bullets again')
  })
}

try {
  await page.locator('.file-tree__entry-button[data-path="Text.md"]').first().click()
  await page.locator('.cm-content .cm-line', { hasText: 'Ein kurzer Satz' }).click()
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
console.log(failed ? `line format: ${failed} failed` : 'line format: passed')
process.exit(failed ? 1 : 0)
