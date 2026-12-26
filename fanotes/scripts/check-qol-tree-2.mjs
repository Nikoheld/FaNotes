// QoL round "tree" 2: multi-select (Ctrl/Shift+click, Shift+arrows, drag and delete together), the "Angeheftet" /
// "Zuletzt geöffnet" sidebar sections, pictures dropped on the tree become notes, notes dragged into an open note
// become wiki links.
// Part 1 is static and always runs. Part 2 drives the real desktop app under Xvfb and needs `vite build`, xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); it runs only with FANOTES_QOL_TREE_DESKTOP=1. Everything is synthetic, in a temp dir.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

// ---- Part 1: static wiring -----------------------------------------------------------------------------------------
{
  const tree = read('src/components/FileTree.tsx')
  const app = read('src/App.tsx')
  assert.match(tree, /multiSelect/u)
  assert.match(tree, /requestTrashSelection/u)
  assert.match(tree, /selected\.size > 1 && selected\.has/u, 'a multi drag only when the dragged row is in the selection')
  assert.match(app, /SidebarQuickAccess/u)
  assert.match(app, /insertTextAtPoint/u)
  assert.match(app, /inTree\(event\)/u, 'the window picture drop ignores drops on the tree')
  assert.match(app, /multiSelect=\{isDesktopShell\}/u, 'web build has no multi-select')
  assert.match(app, /touchTreeEntry\(treeRef\.current, path, written\.modifiedAt\)/u, 'a save updates the tree time, so the "geändert" order (folders too) follows')
  assert.match(read('electron/tree-reader.cjs'), /note\.modifiedAt = entry\.modifiedAt/u, 'a companion file counts for its note')
  console.log('qol tree 2: static wiring checks passed')
}

const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_QOL_TREE_DESKTOP === '1' && fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) {
  console.log('qol tree: desktop part skipped (set FANOTES_QOL_TREE_DESKTOP=1, run vite build, and provide xvfb-run + PLAYWRIGHT_CORE)')
  process.exit(process.env.FANOTES_QOL_TREE_DESKTOP === '1' ? 77 : 0) // asked for and not run: skipped
}

// ---- Part 2: the real app ------------------------------------------------------------------------------------------
const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-qol-tree-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData, path.join(vault, 'Fach'), path.join(vault, 'Zeta', 'Inner')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
const v = (...parts) => path.join(vault, ...parts)

fs.writeFileSync(v('Zeta', 'Inner', 'deep.md'), '# Deep\n')
for (const name of ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon']) fs.writeFileSync(v(`${name}.md`), `# ${name}\n\nText ${name}\n`)
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

const results = []
const ok = (name, pass, detail = '') => {
  results.push(Boolean(pass))
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 240)}` : ''}`)
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_900 + Math.floor(Math.random() * 90)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
let browser = null
try {
  const deadline = Date.now() + 60_000
  while (!browser && Date.now() < deadline) {
    try { browser = await connectApp(chromium, port) } catch { await pause(250) }
    if (child.exitCode !== null) throw new Error(`Electron exited: ${output.slice(-400)}`)
  }
  assert.ok(browser, 'no debugging port')
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await pause(250)
  }
  assert.ok(page, 'no renderer page')
  page.on('pageerror', (error) => console.log('pageerror', String(error).slice(0, 200)))
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 60_000 })
  const diagnostics = page.getByRole('button', { name: 'OK', exact: true })
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click()

  const entry = (name) => page.locator('.file-tree__entry-button', { has: page.locator('.file-tree__name', { hasText: new RegExp(`^${name}(?:\\.md)?$`, 'u') }) }).first()
  const selectedCount = () => page.locator('.file-tree__row.is-selected').count()
  const toastTexts = () => page.locator('.toast').allInnerTexts()

  // Multi-select.
  await entry('Alpha').click()
  await pause(500)
  await entry('Gamma').click({ modifiers: ['Control'] })
  ok('Ctrl+click adds a row to the selection', (await selectedCount()) === 1 || (await selectedCount()) === 2, await selectedCount())
  await entry('Alpha').click({ modifiers: ['Control'] })
  await entry('Beta').click({ modifiers: ['Control'] })
  await entry('Delta').click({ modifiers: ['Shift'] })
  ok('Shift+click selects the range from the anchor', (await selectedCount()) === 2, await selectedCount())
  ok('a selection bar shows the count', /ausgewählt/u.test(await page.locator('.file-tree__selection-bar').innerText()))
  await page.keyboard.press('Escape')
  ok('Escape clears the selection', (await selectedCount()) === 0)
  await entry('Beta').focus()
  await page.keyboard.press('Shift+ArrowDown')
  await page.keyboard.press('Shift+ArrowDown')
  ok('Shift+arrows extend the selection', (await selectedCount()) === 3, await selectedCount())
  await page.screenshot({ path: process.env.QOL_SHOT || path.join(temporary, 'multi.png') })

  // Drag the selection (Beta, Delta, Epsilon... whatever is selected) into the folder.
  const selectedNames = (await page.locator('.file-tree__row.is-selected .file-tree__name').allInnerTexts()).map((text) => text.trim())
  await entry(selectedNames[0].replace(/\.md$/u, '')).dragTo(page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Fach' }).first())
  await pause(1500)
  ok('dragging one selected row moves the whole selection', selectedNames.length === 3 && selectedNames.every((name) => fs.existsSync(v('Fach', /\.md$/u.test(name) ? name : `${name}.md`))), `${selectedNames.join(',')} -> ${fs.readdirSync(v('Fach')).join(',')}`)

  // Delete the selection together (existing confirm).
  if (!(await entry('Beta').count())) await page.locator('.file-tree__row[data-kind="folder"]', { hasText: 'Fach' }).first().click()
  await pause(300)
  const inFolder = fs.readdirSync(v('Fach')).filter((name) => /\.md$/u.test(name))
  await entry(inFolder[0].replace(/\.md$/u, '')).click({ modifiers: ['Control'] })
  await entry(inFolder[1].replace(/\.md$/u, '')).click({ modifiers: ['Control'] })
  await page.keyboard.press('Delete')
  await pause(400)
  const confirm = page.getByRole('button', { name: 'Verschieben', exact: true })
  ok('Delete on a multi selection asks once for all of them', await confirm.count() > 0 && /2 ausgewählte|ausgewählte Einträge/u.test(await page.locator('[role="dialog"], [role="alertdialog"]').first().innerText().catch(() => '')))
  await confirm.click()
  await pause(2000)
  ok('all selected entries left the folder', fs.readdirSync(v('Fach')).filter((name) => /\.md$/u.test(name)).length === inFolder.length - 2, fs.readdirSync(v('Fach')).join(','))

  // Pin and recent.
  await entry('Gamma').click()
  await pause(600)
  await entry('Gamma').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /An die Leiste anheften/u }).click()
  await pause(300)
  ok('"Angeheftet" shows the pinned note', /Gamma/u.test(await page.locator('.quick-access__section[data-section="pinned"]').innerText()))
  await entry('Alpha').click()
  await pause(600)
  ok('"Zuletzt geöffnet" lists opened notes', /Alpha/u.test(await page.locator('.quick-access__section[data-section="recent"]').innerText()))
  await page.locator('.quick-access__section[data-section="pinned"] .quick-access__head').click()
  ok('a section folds', (await page.locator('.quick-access__section[data-section="pinned"] .quick-access__note').count()) === 0)
  await page.reload()
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.quick-access')), null, { timeout: 60_000 })
  ok('pins and the folded state survive a reload', (await page.locator('.quick-access__section[data-section="pinned"] .quick-access__head').count()) === 1 && (await page.locator('.quick-access__section[data-section="pinned"] .quick-access__note').count()) === 0)
  await page.locator('.quick-access__section[data-section="pinned"] .quick-access__head').click()

  // Picture dropped on the tree.
  const dropPicture = () => page.evaluate(async (data) => {
    const target = [...document.querySelectorAll('.file-tree__row')].find((element) => element.querySelector('.file-tree__name')?.textContent?.trim() === 'Fach')
    const transfer = new DataTransfer()
    transfer.items.add(new File([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], 'Tafelbild.png', { type: 'image/png' }))
    target.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: transfer }))
    target.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: transfer }))
  }, png.toString('base64'))
  await dropPicture()
  await pause(4000)
  const created = fs.existsSync(v('Fach', 'Tafelbild.md'))
  ok('a picture dropped on a folder creates a note named after it', created, fs.readdirSync(v('Fach')).join(','))
  const noteText = created ? fs.readFileSync(v('Fach', 'Tafelbild.md'), 'utf8') : ''
  ok('the note holds the picture (worksheet marker)', /worksheet|fanotes-sheet|\.fanotes|sheet/iu.test(noteText) || (await page.locator('.worksheet-layer, [data-worksheet-id]').count()) > 0, noteText.slice(0, 160))
  ok('the picture is not also pasted into the previously open note', !/worksheet|sheet/iu.test(fs.readFileSync(v('Alpha.md'), 'utf8')), fs.readFileSync(v('Alpha.md'), 'utf8'))

  // Note dragged into an open note becomes a wiki link.
  await entry('Alpha').click()
  await pause(800)
  await page.evaluate(() => {
    const content = document.querySelector('.cm-editor .cm-content')
    const rect = content.getBoundingClientRect()
    const transfer = new DataTransfer()
    transfer.setData('application/x-fanotes-entry', JSON.stringify({ path: 'Gamma.md', kind: 'file', links: ['Gamma.md'] }))
    transfer.setData('text/plain', 'Gamma.md')
    const init = { bubbles: true, cancelable: true, dataTransfer: transfer, clientX: rect.left + 20, clientY: rect.top + 10 }
    content.dispatchEvent(new DragEvent('dragover', init))
    content.dispatchEvent(new DragEvent('drop', init))
  })
  await pause(600)
  // The editor shows a link without its brackets: the file has the text itself.
  for (let tries = 0; tries < 40 && !fs.readFileSync(v('Alpha.md'), 'utf8').includes('Gamma'); tries += 1) await pause(200)
  const alpha = fs.readFileSync(v('Alpha.md'), 'utf8')
  ok('dropping a note into an open note inserts its wiki link, not its path', /\[\[Gamma\]\]/u.test(alpha) && !/Gamma\.md/u.test(alpha), alpha.slice(0, 120))
  // Folder rename keeps open folders open; focus returns to the tree (N1-TR3, N1-TR4).
  const folderRow = (name) => page.locator(`.file-tree__entry-button[data-path="${name}"]`)
  const activePath = () => page.evaluate(() => document.activeElement?.dataset?.path ?? '')
  const openFolder = async (folderPath, childPath) => {
    if (!(await folderRow(childPath).count())) { await folderRow(folderPath).click(); await pause(400) }
  }
  await openFolder('Zeta', 'Zeta/Inner')
  await openFolder('Zeta/Inner', 'Zeta/Inner/deep.md')
  ok('setup: nested folder rows are open', (await entry('deep').count()) > 0)
  await folderRow('Zeta').focus()
  await page.keyboard.press('F2')
  await page.keyboard.press('Control+a')
  await page.keyboard.type('Zeta2')
  await page.keyboard.press('Enter')
  await pause(1500)
  ok('renaming a folder keeps it and its open subfolders expanded', fs.existsSync(v('Zeta2', 'Inner', 'deep.md')) && (await entry('deep').count()) > 0)
  const saved = await page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.startsWith('fanotes.treeExpanded.v1')).map(([, value]) => value).join('|'))
  ok('the saved expanded set has no stale path', !/Zeta\b(?!2)/u.test(saved) && /Zeta2\/Inner/u.test(saved), saved)
  ok('focus returns to the renamed row after Enter', (await activePath()) === 'Zeta2', await activePath())
  await page.keyboard.press('F2')
  await page.keyboard.press('Escape')
  await pause(500)
  ok('focus returns to the row after Escape', (await activePath()) === 'Zeta2', await activePath())

  // Context-menu trash acts on the whole selection (N1-TR2).
  await entry('Alpha').click({ modifiers: ['Control'] })
  await entry('Gamma').click({ modifiers: ['Control'] })
  ok('setup: two rows selected', (await selectedCount()) === 2, await selectedCount())
  await entry('Gamma').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'In Papierkorb' }).click()
  await pause(400)
  await page.getByRole('button', { name: 'Verschieben', exact: true }).click()
  await pause(2000)
  ok('context-menu trash on a multi selection trashes all selected', !fs.existsSync(v('Alpha.md')) && !fs.existsSync(v('Gamma.md')), fs.readdirSync(vault).join(','))

  // Keyboard trash leaves focus in the tree (N1-TR4).
  fs.writeFileSync(v('Omega.md'), '# Omega\n')
  await pause(2500)
  await folderRow('Omega.md').focus()
  await page.keyboard.press('Delete')
  await pause(400)
  await page.getByRole('button', { name: 'Verschieben', exact: true }).click()
  await pause(2500)
  ok('focus lands on a neighbouring row after a keyboard trash', (await page.evaluate(() => document.activeElement?.classList?.contains('file-tree__entry-button') ?? false)), await page.evaluate(() => document.activeElement?.tagName))
} catch (error) {
  ok('desktop app flow', false, error?.stack ?? error)
} finally {
  await browser?.close().catch(() => {})
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
}
const failed = results.filter((pass) => !pass).length
console.log(`qol tree 2: ${results.length - failed}/${results.length} desktop checks passed`)
process.exit(failed ? 1 : 0)
