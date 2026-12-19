// Markdown typing in inserted text boxes ("Textfeld einfügen") behaves like the note editor:
//   "- " / "* " / "1. " / "- [ ] " lists continue on Enter (numbers count up), Enter on an empty item ends the list,
//   Tab / Shift+Tab indent and outdent list items, and empty lines stay visible (typing, rendering, save and reload).
// Part 1: the key commands and the rendering as pure logic (no browser).
// Part 2: the real app (Electron under Xvfb) with a synthetic vault: real key presses, save to the .famd, restart, reload.
//         Needs a built renderer (`vite build`), xvfb-run and playwright-core; FANOTES_SKIP_BROWSER=1 skips it.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')

// ---- Part 1: logic -------------------------------------------------------
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
const keys = await server.ssrLoadModule('/src/lib/noteTextFieldKeys.ts')
const { NoteTextFieldMarkdown } = await server.ssrLoadModule('/src/components/NoteTextFieldMarkdown.tsx')
const { parseNoteTextFields } = await server.ssrLoadModule('/src/lib/noteTextField.ts')

// `|` marks the caret in the examples.
const caret = (marked) => { const at = marked.indexOf('|'); return [marked.replace('|', ''), at] }
const enter = (marked) => { const [text, at] = caret(marked); const edit = keys.enterInTextField(text, at, at); return edit && `${edit.text.slice(0, edit.start)}|${edit.text.slice(edit.end)}` }
const tab = (marked, outdent = false) => { const [text, at] = caret(marked); const edit = keys.indentInTextField(text, at, at, outdent); return edit && `${edit.text.slice(0, edit.start)}|${edit.text.slice(edit.end)}` }
const back = (marked) => { const [text, at] = caret(marked); const edit = keys.backspaceInTextField(text, at, at); return edit && `${edit.text.slice(0, edit.start)}|${edit.text.slice(edit.end)}` }

assert.equal(enter('- eins|'), '- eins\n- |', 'Enter continues a "-" list')
assert.equal(enter('* eins|'), '* eins\n* |', 'Enter continues a "*" list')
assert.equal(enter('+ eins|'), '+ eins\n+ |', 'Enter continues a "+" list')
assert.equal(enter('1. eins|'), '1. eins\n2. |', 'Enter continues a numbered list and counts up')
assert.equal(enter('1. eins\n2. zwei|'), '1. eins\n2. zwei\n3. |', 'the number counts on')
assert.equal(enter('1) eins|'), '1) eins\n2) |', 'Enter continues a "1)" list')
assert.equal(enter('- [ ] offen|'), '- [ ] offen\n- [ ] |', 'Enter continues a checklist with an open box')
assert.equal(enter('- [x] fertig|'), '- [x] fertig\n- [ ] |', 'a ticked task continues with an open box')
assert.equal(enter('Text\n- eins|'), 'Text\n- eins\n- |', 'a list after text')
assert.equal(enter('- ein|s'), '- ein\n- |s', 'Enter in the middle splits the item')
assert.equal(enter('  - tief|'), '  - tief\n  - |', 'a nested item stays at its level')
assert.equal(enter('> Zitat|'), '> Zitat\n> |', 'quotes continue too')
assert.equal(enter('- eins\n- |'), '- eins\n|', 'Enter on an empty second item ends the list')
assert.equal(enter('- eins\n- zwei\n- |'), '- eins\n- zwei\n|', 'Enter on an empty item ends the list')
assert.equal(enter('1. eins\n2. |'), '1. eins\n|', 'Enter on an empty numbered item ends the list')
assert.equal(enter('- [ ] eins\n- [ ] |'), '- [ ] eins\n|', 'Enter on an empty task ends the checklist')
assert.equal(enter('- |'), '|', 'Enter on a lone empty item removes it')
assert.equal(enter('Normaler Text|'), null, 'plain text: the browser inserts the line break')
assert.equal(enter('# Titel|'), null, 'headings: plain line break')
{
  const edit = keys.enterInTextField('- eins', 0, 6)
  assert.equal(edit, null, 'a selection is replaced by the browser, not continued')
}
assert.equal(back('- |'), '|', 'Backspace behind an empty marker removes it')
assert.equal(back('- eins|'), null, 'Backspace in the text is the browser\'s')
assert.equal(tab('- eins|'), '  - eins|', 'Tab indents a list item')
assert.equal(tab('  - eins|', true), '- eins|', 'Shift+Tab outdents it')
assert.equal(tab('- eins\n- zwei|'), '- eins\n  - zwei|', 'Tab nests the second item under the first')
assert.equal(tab('1. eins\n2. zwei|'), '1. eins\n   1. zwei|', 'a numbered item nests by the content column of the item above (three columns, new list starts at 1)')
assert.equal(tab('- [ ] offen|'), '  - [ ] offen|', 'tasks indent')
assert.equal(tab('Text|'), null, 'Tab outside a list is left alone (next box / focus)')
assert.equal(tab('- eins|', true), null, 'nothing to outdent')
{
  const text = '- a\n- b\n- c'
  const edit = keys.indentInTextField(text, 0, text.length, false)
  assert.equal(edit?.text, '  - a\n  - b\n  - c', 'a selection of items indents together')
}

// Empty lines are shown: count the empty lines the rendering has.
const gaps = (text) => (renderToStaticMarkup(createElement(NoteTextFieldMarkdown, { text, onToggleTask: () => {}, onOpenLink: () => {} })).match(/note-text-md-gap/gu) ?? []).length
// Every blank line is one empty line, like in the editor of a note (blocks have no margin), so a box keeps its height when it opens.
assert.equal(gaps('a\n\nb'), 1, 'one blank line is one empty line')
assert.equal(gaps('a\n\n\nb'), 2, 'two blank lines show two empty lines')
assert.equal(gaps('a\n\n\n\n\nb'), 4, 'five blank lines')
assert.equal(gaps('a\n'), 1, 'a trailing empty line (the caret line after Enter) shows')
assert.equal(gaps('a\n\n\n'), 3, 'trailing empty lines show')
assert.equal(gaps('\n\na'), 2, 'leading empty lines show')
assert.equal(gaps('a\nb'), 0, 'no blank line, nothing added')
assert.equal(gaps('- a\n\n\n- b'), 0, 'inside a list nothing is added (one loose list)')
assert.equal(gaps('```\na\n\n\nb\n```'), 0, 'a code block keeps its own empty lines')
assert.equal(gaps('- eins\n- zwei\n\n\nText'), 2, 'after a list')
console.log('ok text field key commands and empty lines (logic)')

// Stored text is the Markdown itself: same string out of the .famd as went in, line breaks and empty lines intact.
{
  const text = '# Titel\n\n\n- eins\n  - tief\n- [ ] offen\n1. a\n2. b\n\n\n\nEnde\n\n'
  const box = { id: 'tf-x', page: 1, x: 0.1, y: 0.2, width: 0.3, fontSize: 16, text }
  const file = serializeFamd('', { ...emptyFamdPayload('2026-12-07T00:00:00.000Z'), textFields: [box] })
  assert.equal(parseFamd(file).payload.textFields[0].text, text, 'the .famd round trip keeps every character')
  assert.equal(parseNoteTextFields([box])[0].text, text, 'the box parser keeps empty lines')
}
console.log('ok stored text round trip')
await server.close()

// ---- Part 2: the real app ------------------------------------------------
const executable = path.join(root, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_SKIP_BROWSER !== '1') {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { playwright = null }
}
const missing = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(executable) ? 'no electron'
        : !playwright ? 'no playwright-core (set PLAYWRIGHT_CORE)' : ''
if (missing) {
  console.log(`text field markdown: app part skipped (${missing})`)
  process.exit(0)
}

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-tf-md-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })

const at = '2026-11-01T00:00:00.000Z'
const BOX = 'tf-md-1'
fs.writeFileSync(path.join(vault, 'Anfang.md'), '# Anfang\n\nDie Notiz, die beim Start offen ist.\n')
fs.writeFileSync(path.join(vault, 'Feld.famd'), serializeFamd('# Feld\n\nAbsatz eins.\n\nAbsatz zwei.\n', {
  ...emptyFamdPayload(at),
  textFields: [{ id: BOX, page: 1, x: 0.55, y: 0.12, width: 0.4, fontSize: 18, text: 'Start' }],
}))
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
let child = null
let browser = null
let page = null
let output = ''
const launch = async () => {
  const port = 19_300 + Math.floor(Math.random() * 600)
  output = ''
  child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x900x24', executable, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
    env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  })
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  browser = null
  for (let tries = 0; tries < 240 && !browser; tries += 1) {
    try { browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${port}`) } catch { await sleep(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-600)}`)
  }
  assert.ok(browser, 'Electron did not open a debugging port')
  page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  await sleep(1200)
  await page.locator('button', { hasText: /^OK$/ }).first().click({ timeout: 2000 }).catch(() => {})
}
const quit = async () => {
  try { await browser?.close() } catch {}
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  await sleep(1500)
}
const openFeld = async () => {
  await page.locator('.file-tree__entry-button[data-path="Anfang.md"]').first().click()
  await page.locator('.cm-content', { hasText: 'beim Start offen' }).waitFor({ timeout: 30_000 })
  await page.locator('.file-tree__entry-button[data-path="Feld.famd"]').first().click()
  await page.locator('.cm-content', { hasText: 'Absatz eins' }).waitFor({ timeout: 30_000 })
  await page.waitForFunction(() => document.querySelector('.note-text-field') && getComputedStyle(document.querySelector('.note-text-field')).opacity === '1', null, { timeout: 30_000 })
  await sleep(800)
}
const area = () => page.locator(`[data-note-text-field="${BOX}"]`)
const value = () => area().inputValue()
const storedText = () => parseFamd(fs.readFileSync(path.join(vault, 'Feld.famd'), 'utf8')).payload?.textFields?.find((item) => item.id === BOX)?.text
const shots = process.env.FANOTES_SHOT_DIR
const shot = async (name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await page.screenshot({ path: path.join(shots, name) }) } }
const startEditing = async () => {
  const render = page.locator(`.note-text-field:has([data-note-text-field="${BOX}"]) .note-text-field-render`)
  if (await render.count()) await render.click()
  else await area().click()
  await area().focus()
}
const typeLines = async (...lines) => {
  for (const [index, line] of lines.entries()) {
    if (index) await page.keyboard.press('Enter')
    if (line) await page.keyboard.type(line)
  }
}
// Empties the box like a user would (select all, delete). A fill() right behind a list-ending Enter sometimes did not
// stick (the box kept or got back the old text; once a 5 s timeout, once a stale value in CI), so wait until the value
// stops changing first and try again if the box is not empty afterwards.
const clear = async () => {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    let previous = null
    for (let tries = 0; tries < 40; tries += 1) {
      const current = await value()
      if (current === previous) break
      previous = current
      await sleep(100)
    }
    await area().focus()
    await page.keyboard.press('Control+a')
    await page.keyboard.press('Delete')
    try {
      await page.waitForFunction((id) => document.querySelector(`[data-note-text-field="${id}"]`)?.value === '', BOX, { timeout: 2000 })
      await sleep(250)
      if (await value() === '') return
    } catch { /* try again */ }
  }
  assert.equal(await value(), '', 'the box could be emptied')
}

let failure = null
try {
  await launch()
  await openFeld()
  await startEditing()

  await clear()
  await typeLines('- eins', 'zwei', 'drei')
  assert.equal(await value(), '- eins\n- zwei\n- drei', 'Enter continued the "-" list')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  assert.equal(await value(), '- eins\n- zwei\n- drei\n', 'Enter on the empty item ended the list')
  await page.keyboard.type('Danach')
  assert.equal(await value(), '- eins\n- zwei\n- drei\nDanach', 'typing goes on as plain text')

  await clear()
  await typeLines('* a', 'b', '', 'c')
  assert.equal(await value(), '* a\n* b\nc', '"*" lists continue and end the same way')

  await clear()
  await typeLines('1. eins', 'zwei', 'drei')
  assert.equal(await value(), '1. eins\n2. zwei\n3. drei', 'numbered lists count up')
  await page.keyboard.press('Enter')
  await page.keyboard.press('Enter')
  assert.equal(await value(), '1. eins\n2. zwei\n3. drei\n', 'Enter on an empty number ends the list')

  await clear()
  await typeLines('- [ ] a', 'b')
  assert.equal(await value(), '- [ ] a\n- [ ] b', 'checklists continue with an open box')

  await clear()
  await typeLines('- a', 'b')
  await page.keyboard.press('Tab')
  assert.equal(await value(), '- a\n  - b', 'Tab nests the item')
  await page.keyboard.press('Enter')
  assert.equal(await value(), '- a\n  - b\n  - ', 'the nested level continues')
  await page.keyboard.press('Shift+Tab')
  assert.equal(await value(), '- a\n  - b\n- ', 'Shift+Tab outdents the empty item')
  await page.keyboard.press('Control+z')
  assert.notEqual(await value(), '- a\n  - b\n- ', 'Strg+Z steps back through the edit')
  await clear()
  await page.keyboard.type('Text')
  await page.keyboard.press('Home')
  assert.equal(await value(), 'Text')
  await page.keyboard.press('End')

  // Empty lines: typed, shown while the box is not edited, stored, and back after a restart.
  await clear()
  await typeLines('Titel', '', '', 'Mitte', '- eins', 'zwei', '', '', '', '', 'Ende', '', '')
  const entered = await value()
  assert.equal(entered, 'Titel\n\n\nMitte\n- eins\n- zwei\n\n\n\nEnde\n\n', 'empty lines typed in a box are kept')
  await shot('textfield-editing.png')
  // Leave the box: the rendering shows the empty lines.
  await page.locator('.cm-content').first().click({ position: { x: 5, y: 5 } }).catch(() => {})
  await page.keyboard.press('Escape')
  await page.waitForFunction((id) => document.querySelector(`.note-text-field:has([data-note-text-field="${id}"])`)?.classList.contains('is-rendered'), BOX, { timeout: 10_000 })
  const rendered = await page.evaluate((id) => {
    const view = document.querySelector(`.note-text-field:has([data-note-text-field="${id}"]) .note-text-field-render`)
    return { gaps: view.querySelectorAll('.note-text-md-gap').length, gapHeights: [...view.querySelectorAll('.note-text-md-gap')].map((node) => node.getBoundingClientRect().height) }
  }, BOX)
  // Between "Titel" and "Mitte": 2 blank lines (1 extra); after the list: 3 blank lines (2 extra); after "Ende": 2 trailing.
  assert.equal(rendered.gaps, 5, 'the rendering shows the empty lines')
  assert.ok(rendered.gapHeights.every((height) => height > 8), 'an empty line has a visible height')
  await shot('textfield-rendered.png')
  // Saved to the .famd exactly as typed.
  for (let tries = 0; tries < 60 && storedText() !== entered; tries += 1) await sleep(250)
  assert.equal(storedText(), entered, 'the .famd holds the same Markdown, empty lines included')

  // Restart the app: the text, the empty lines and the rendering are back.
  await quit()
  await launch()
  await openFeld()
  const afterReload = await page.evaluate((id) => {
    const field = document.querySelector(`.note-text-field:has([data-note-text-field="${id}"])`)
    return { value: field.querySelector('textarea').value, gaps: field.querySelectorAll('.note-text-md-gap').length }
  }, BOX)
  assert.equal(afterReload.value, entered, 'reload keeps the text with its empty lines')
  assert.equal(afterReload.gaps, 5, 'reload shows the empty lines')
  console.log('text field markdown: ok')
} catch (error) {
  failure = error
  console.error(failure, output.slice(-400))
} finally {
  await quit()
  fs.rmSync(temporary, { recursive: true, force: true })
}
if (failure) process.exit(1)
