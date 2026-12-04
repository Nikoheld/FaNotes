// Regression check: text that arrives like the Windows emoji / symbol panel (Win+. or Win+;) inserts it: through the
// text services framework Chromium delivers it as `insertText` (CDP Input.insertText) or as an IME composition
// (Input.imeSetComposition, then the commit), with no matching keydown. Every text surface of the desktop app must
// take "😀", "→" and "°" that way and save them: the Markdown note, a text box on a handwriting note, the vault
// search, the rename field and the command palette.
//
// Drives the real app (Electron under Xvfb) over CDP with a synthetic vault.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { connect, createProfile, createReporter, dismissNotices, electronBinary, launch, root, sleep, stop, until } from './lib/desktop-flow.mjs'

const require = createRequire(import.meta.url)
const { serializeFamd, emptyFamdPayload, parseFamd } = require('../electron/famd.cjs')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
const skipReason = process.env.FANOTES_SKIP_BROWSER === '1' ? 'FANOTES_SKIP_BROWSER=1'
  : !xvfb ? 'no xvfb-run'
    : !fs.existsSync(path.join(root, 'dist', 'index.html')) ? 'no dist/ (run vite build)'
      : !fs.existsSync(electronBinary) ? 'no electron' : ''
if (skipReason) {
  console.log(`symbol panel input: skipped (${skipReason})`)
  process.exit(0)
}
try { await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch {
  console.log('symbol panel input: skipped (no playwright-core; set PLAYWRIGHT_CORE)')
  process.exit(0)
}

const { ok, failed } = createReporter()
const profile = createProfile('symbol-panel-')
const SYMBOLS = ['😀', '→', '°']
const at = '2026-12-01T00:00:00.000Z'
fs.writeFileSync(path.join(profile.vault, 'Text.md'), '# Text\n\n| A | B |\n| --- | --- |\n| eins | zwei |\n\nAnfang \n')
fs.writeFileSync(path.join(profile.vault, 'Skizze.famd'), serializeFamd('# Skizze\n\nText.\n', { ...emptyFamdPayload(at), paperStyle: 'lines' }))
fs.writeFileSync(path.join(profile.vault, 'Umbenennen.md'), '# U\n')
fs.mkdirSync(path.join(profile.vault, 'Deutsch'))
fs.writeFileSync(path.join(profile.vault, 'Deutsch', 'Aufsatz.md'), '# Aufsatz\n')

const app = launch(profile)
let browser = null
try {
  const connected = await connect(app)
  browser = connected.browser
  const { page } = connected
  await dismissNotices(page)
  const cdp = await page.context().newCDPSession(page)
  // The panel's two ways in: a plain commit, or a composition that is then committed.
  const viaInsertText = async (symbol) => { await cdp.send('Input.insertText', { text: symbol }); await sleep(120) }
  const viaComposition = async (symbol) => {
    await cdp.send('Input.imeSetComposition', { text: symbol, selectionStart: symbol.length, selectionEnd: symbol.length })
    await sleep(120)
    await cdp.send('Input.insertText', { text: symbol })
    await sleep(160)
  }
  // Opening the panel takes the window's activation: Chromium blurs the focused element (no relatedTarget) and the
  // window, then focuses both again when the panel closes. A field that closes or commits on blur loses its caret.
  const panelOpens = () => page.evaluate(() => {
    // The window is no longer the active one while the panel is open (what `document.hasFocus()` reports).
    document.hasFocus = () => false
    const active = document.activeElement
    if (active instanceof HTMLElement) {
      active.dispatchEvent(new FocusEvent('blur', { relatedTarget: null }))
      active.dispatchEvent(new FocusEvent('focusout', { relatedTarget: null, bubbles: true }))
    }
    window.dispatchEvent(new Event('blur'))
  })
  const panelCloses = () => page.evaluate(() => {
    const active = document.activeElement
    delete document.hasFocus
    window.dispatchEvent(new Event('focus'))
    if (active instanceof HTMLElement) {
      active.dispatchEvent(new FocusEvent('focus', { relatedTarget: null }))
      active.dispatchEvent(new FocusEvent('focusin', { relatedTarget: null, bubbles: true }))
    }
  })
  const modes = [['insertText', viaInsertText], ['IME composition', viaComposition]]
  const open = async (name) => {
    await page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: name }).first().click({ timeout: 10_000 })
    await sleep(900)
  }
  const typeAll = async (read, label, prepare) => {
    for (const [mode, insert] of modes) {
      await prepare()
      for (const symbol of SYMBOLS) {
        await panelOpens()
        await sleep(150)
        await insert(symbol)
        await panelCloses()
      }
      const value = await read()
      ok(`${label}: ${mode} keeps ${SYMBOLS.join(' ')} (got ${JSON.stringify(value).slice(-40)})`, SYMBOLS.every((symbol) => value.includes(symbol)) && value.split('😀').length - 1 >= 1)
    }
  }

  // 1. Markdown note: the text is also what gets saved.
  await open('Text')
  await page.waitForSelector('.cm-content')
  await typeAll(() => page.evaluate(() => document.querySelector('.cm-content').innerText), 'markdown editor', async () => {
    await page.locator('.cm-content').click()
    await page.keyboard.press('Control+End')
  })
  await until(() => fs.readFileSync(path.join(profile.vault, 'Text.md'), 'utf8').includes('😀→°'), 'markdown note saved with the symbols', 15_000).then(
    () => ok('markdown note: saved file holds the symbols', true),
    () => ok(`markdown note: saved file holds the symbols (file: ${JSON.stringify(fs.readFileSync(path.join(profile.vault, 'Text.md'), 'utf8'))})`, false),
  )
  // The same text twice (insertText, then composition) must have landed twice.
  ok('markdown note: both modes saved', (fs.readFileSync(path.join(profile.vault, 'Text.md'), 'utf8').match(/😀→°/gu) ?? []).length >= 2)

  // 1b. A cell of a rendered table (its own contenteditable inside the editor).
  const cell = page.locator('.cm-table td, .cm-table th').filter({ hasText: 'eins' }).first()
  await cell.waitFor({ timeout: 10_000 })
  await typeAll(() => cell.evaluate((node) => node.textContent ?? ''), 'table cell', async () => { await cell.click(); await page.keyboard.press('End') })
  await page.keyboard.press('Escape')
  await sleep(1500)
  ok('table cell: the saved note holds the symbols in the table', SYMBOLS.every((symbol) => (fs.readFileSync(path.join(profile.vault, 'Text.md'), 'utf8').split('\n').find((line) => line.includes('eins')) ?? '').includes(symbol)), fs.readFileSync(path.join(profile.vault, 'Text.md'), 'utf8').slice(-120))

  // 2. Text box on a handwriting note.
  await open('Skizze')
  await page.locator('button[aria-label="Textfeld einfügen"]').first().click()
  const sheet = await page.locator('.unified-paper').first().boundingBox()
  await page.mouse.click(sheet.x + sheet.width * 0.15, sheet.y + 140)
  const area = page.locator('textarea[data-note-text-field]').first()
  await area.waitFor()
  await typeAll(() => area.inputValue(), 'text box', async () => { await area.focus(); await page.keyboard.press('Control+End') })
  await page.keyboard.press('Escape')
  await sleep(500)
  await until(() => {
    try { return (parseFamd(fs.readFileSync(path.join(profile.vault, 'Skizze.famd'), 'utf8')).payload.textFields ?? []).some((field) => field.text.includes('😀→°')) } catch { return false }
  }, 'text box saved', 20_000).then(
    () => ok('text box: the .famd holds the symbols', true),
    () => ok('text box: the .famd holds the symbols', false),
  )

  // 3. Vault search field.
  const search = page.locator('input[aria-label="Im ganzen Vault suchen"]')
  await typeAll(() => search.inputValue(), 'vault search', async () => { await search.fill(''); await search.focus() })
  await search.fill('')
  await page.keyboard.press('Escape')

  // 4. Rename field of the file tree (F2).
  const row = page.locator('.file-tree__row:not([data-kind="folder"])', { hasText: 'Umbenennen' }).first()
  await row.locator('button').first().focus().catch(() => row.focus())
  await page.keyboard.press('F2')
  const rename = page.locator('input.file-tree__rename-input')
  await rename.waitFor()
  await typeAll(() => rename.inputValue(), 'rename field', async () => { await rename.focus(); await rename.press('End') })
  await page.keyboard.press('Escape')
  await sleep(300)

  // 5. Writing mode (a story): its own text engine behind a hidden textarea.
  const folder = page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Deutsch' }).first()
  await folder.hover()
  await folder.locator('button[aria-haspopup="menu"]').click({ force: true })
  await page.locator('.file-tree__context-menu button', { hasText: 'Neue Geschichte' }).click()
  await page.locator('.wm-page').first().waitFor({ timeout: 60_000 })
  await sleep(800)
  await page.locator('.wm-page').first().click({ position: { x: 200, y: 320 } })
  await page.keyboard.type('Start ')
  await typeAll(
    () => page.evaluate(() => [...document.querySelectorAll('.wm-line span')].map((span) => span.textContent).join('')),
    'writing mode', async () => { await page.keyboard.press('Control+End') },
  )
  await sleep(1800)
  const storyDir = path.join(profile.vault, 'Deutsch', 'Neue Geschichte.story', 'scenes')
  const scenes = fs.existsSync(storyDir) ? fs.readdirSync(storyDir).map((file) => fs.readFileSync(path.join(storyDir, file), 'utf8')).join('\n') : ''
  ok('writing mode: the scene file holds the symbols', scenes.includes('😀→°'), scenes.slice(0, 200))
  await page.locator('.wm-toolbar button').first().click()
  await page.locator('.wm-root').waitFor({ state: 'detached' })
} catch (error) {
  ok(`unexpected error: ${String(error?.stack ?? error).slice(0, 600)}`, false)
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed()) { console.log(`symbol panel input: ${failed()} failed`); process.exit(1) }
console.log('symbol panel input: all ok')
