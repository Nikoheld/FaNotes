// QoL round "tree": sidebar tree and Office follow-ups.
//   - OS files dropped on the tree / a folder are imported (PDF note, Markdown, Word/PowerPoint), others are refused
//   - sort toggle (name / newest change first), type-ahead and the menu key in the tree
//   - tab menu "Im Dateibaum zeigen"
//   - "Als PDF-Notiz geöffnet" shows once per conversion; .docx context menu "Zugehöriges PDF zeigen" / "Neu umwandeln"
// Part 1 is static and always runs. Part 2 drives the real desktop app under Xvfb and needs `vite build`, xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); it runs only with FANOTES_QOL_TREE_DESKTOP=1. Everything is synthetic, in a temp dir.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'
import { compareTreeEntries, entryRecency, touchTreeEntry } from '../src/lib/treeRecency.mjs'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')

// ---- Part 1: static wiring -----------------------------------------------------------------------------------------
{
  const main = read('electron/main.cjs')
  const preload = read('electron/preload.cjs')
  const tree = read('src/components/FileTree.tsx')
  const app = read('src/App.tsx')
  assert.equal((main.match(/fanotes:import-dropped-file/gu) ?? []).length, 1, 'main channel')
  assert.equal((preload.match(/fanotes:import-dropped-file/gu) ?? []).length, 1, 'preload channel')
  assert.match(preload, /importDroppedFile: \(payload\) => invoke\(CHANNELS\.importDroppedFile, payload\)/u)
  assert.match(main, /lookupOnly/u, 'office lookup without converting')
  assert.match(main, /created: false \} : result/u, 'a joined conversion never reports "created" twice')
  assert.match(tree, /types\.includes\('Files'\)/u, 'tree accepts OS files')
  assert.match(tree, /Zugehöriges PDF zeigen/u)
  assert.match(tree, /Neu umwandeln/u)
  assert.match(app, /officeToastedRef/u)
  assert.match(app, /Im Dateibaum zeigen/u)
  assert.ok(!read('src/lib/browserApi.ts').includes('importDroppedFile'), 'web build has no OS drop import')
  const en = JSON.parse(read('resources/i18n/en.json'))
  for (const key of ['Zugehöriges PDF zeigen', 'Neu umwandeln', 'Im Dateibaum zeigen', 'PDF-Notiz']) assert.ok(en[key], `en.json: ${key}`)
  console.log('qol tree: static wiring checks passed')
}

// ---- Part 1b: folder recency in "zuletzt geändert" order (pure) ---------------------------------------------------
{
  const at = (day) => `2025-01-${String(day).padStart(2, '0')}T10:00:00.000Z`
  const file = (relativePath, day) => ({ name: relativePath.split('/').pop(), relativePath, kind: 'file', extension: 'md', ...(day ? { modifiedAt: at(day) } : {}) })
  const folder = (relativePath, day, children) => ({ name: relativePath.split('/').pop(), relativePath, kind: 'folder', ...(day ? { modifiedAt: at(day) } : {}), children })
  const names = (a, b) => a.localeCompare(b)
  const order = (entries, mode) => [...entries].sort((l, r) => compareTreeEntries(l, r, mode, names)).map((e) => e.name)
  const deep = folder('Alpha', 1, [folder('Alpha/Mitte', 2, [folder('Alpha/Mitte/Tief', 3, [file('Alpha/Mitte/Tief/n.md', 20)])])])
  const fresh = folder('Beta', 30, [file('Beta/n.md', 10)])
  const empty = folder('Gamma', 15, [])
  const emptyOld = folder('Delta', 2, [])
  const loose = file('Zettel.md', 25)
  const tree = [fresh, empty, deep, emptyOld, loose, file('Alt.md', 5)]
  assert.equal(entryRecency(deep), Date.parse(at(20)), 'a folder is as recent as its newest descendant, however deep (not its own time)')
  assert.equal(entryRecency(empty), Date.parse(at(15)), 'an empty folder falls back to its own time')
  assert.equal(entryRecency(folder('Leer', 0, [])), 0, 'no time at all sorts last')
  assert.equal(entryRecency(fresh), Date.parse(at(10)), 'children win over the folder own (newer) time')
  assert.equal(order(tree, 'name').join(), 'Alpha,Beta,Delta,Gamma,Alt.md,Zettel.md', 'A-Z mode is unchanged')
  assert.equal(order(tree, 'modified').join(), 'Alpha,Gamma,Beta,Delta,Zettel.md,Alt.md', 'folders newest first, still above the files')
  assert.equal(order(deep.children.concat(file('Alpha/x.md', 1)), 'modified').join(), 'Mitte,x.md', 'nested level sorted too')
  const touched = touchTreeEntry(tree, 'Beta/n.md', at(28))
  assert.notEqual(touched, tree)
  assert.equal(order(touched, 'modified').slice(0, 2).join(), 'Beta,Alpha', 'saving a note inside a folder moves the folder up')
  assert.equal(tree[0].children[0].modifiedAt, at(10), 'touch does not mutate the old snapshot')
  assert.equal(touched[2], deep, 'untouched branches keep their identity (sort caches stay valid)')
  assert.equal(touchTreeEntry(tree, 'Beta/n.md', at(10)), tree, 'same time: same tree')
  assert.equal(touchTreeEntry(tree, 'Nope/x.md', at(1)), tree, 'unknown path: same tree')
  assert.match(read('src/components/FileTree.tsx'), /compareTreeEntries\(left, right, mode, collator\.compare\)/u)
  console.log('qol tree: folder recency checks passed')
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
for (const directory of [home, configHome, runtime, vault, userData, path.join(vault, 'Fach')]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
const v = (...parts) => path.join(vault, ...parts)

const makeDocx = async (text) => {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`)
  return zip.generateAsync({ type: 'nodebuffer' })
}
const pdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj\ntrailer\n<< /Root 1 0 R /Size 4 >>\n%%EOF\n')

// Alpha (first, so the app opens it and keeps it fresh), Mitte (old), Zeta (in between): A-Z and recency order differ.
const pin = (target, iso) => fs.utimesSync(target, new Date(iso), new Date(iso))
for (const [dir, note, iso] of [['Alpha', 'a.md', ''], ['Mitte', 'm.md', '2023-01-01T10:00:00Z'], ['Zeta', 'z.md', '2024-06-01T10:00:00Z']]) {
  fs.mkdirSync(v(dir), { recursive: true })
  fs.writeFileSync(v(dir, note), `# ${note}\n`)
  if (iso) { pin(v(dir, note), iso); pin(v(dir), iso) }
}
fs.writeFileSync(v('Alt.md'), '# Alt\n')
fs.writeFileSync(v('Neu.md'), '# Neu\n')
fs.writeFileSync(v('Zebra.md'), '# Zebra\n')
const old = new Date('2024-01-01T10:00:00Z')
fs.utimesSync(v('Neu.md'), old, old)
fs.writeFileSync(v('Bericht.docx'), await makeDocx('Quartalsbericht'))
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const results = []
const ok = (name, pass, detail = '') => {
  results.push(Boolean(pass))
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 240)}` : ''}`)
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const port = 19_700 + Math.floor(Math.random() * 200)
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electron, root, `--remote-debugging-port=${port}`, '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, FANOTES_OFFICE_ENGINE: 'builtin' },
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

  const names = () => page.locator('.file-tree__row .file-tree__name').allInnerTexts().then((list) => list.map((text) => text.trim()))
  const row = (name) => page.locator('.file-tree__row', { has: page.locator('.file-tree__name', { hasText: new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`, 'u') }) }).first()
  const toastTexts = () => page.locator('.toast').allInnerTexts()

  // Drop OS files on the "Fach" folder.
  const drop = (targetName, files) => page.evaluate(async ({ targetName, files }) => {
    const target = [...document.querySelectorAll('.file-tree__row')].find((element) => element.querySelector('.file-tree__name')?.textContent?.trim() === targetName)
    const transfer = new DataTransfer()
    for (const file of files) transfer.items.add(new File([Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0))], file.name))
    const fire = (type) => target.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: transfer }))
    fire('dragenter')
    const over = fire('dragover')
    const highlighted = Boolean(document.querySelector('.file-tree .is-drop-target, .file-tree .is-drop-root, .file-tree__item.is-drop'))
    fire('drop')
    return { acceptedDrag: !over, highlighted }
  }, { targetName, files: files.map((file) => ({ name: file.name, data: Buffer.from(file.data).toString('base64') })) })

  const result = await drop('Fach', [
    { name: 'Skript.pdf', data: pdfBytes },
    { name: 'Mitschrift.md', data: Buffer.from('# Mitschrift\n\nText\n') },
    { name: 'Folien.docx', data: await makeDocx('Folien') },
  ])
  ok('dragover over a folder accepts OS files (drop is allowed)', result.acceptedDrag)
  await pause(2500)
  ok('dropped PDF becomes a PDF note in the folder', fs.existsSync(v('Fach', 'Skript.pdf')) && fs.readFileSync(v('Fach', 'Skript.pdf')).toString('latin1', 0, 5) === '%PDF-')
  ok('dropped Markdown becomes a note in the folder', fs.existsSync(v('Fach', 'Mitschrift.md')) && fs.readFileSync(v('Fach', 'Mitschrift.md'), 'utf8').includes('Text'))
  ok('dropped Word file is copied into the folder', fs.existsSync(v('Fach', 'Folien.docx')))
  const toasts1 = (await toastTexts()).join(' | ')
  ok('a summary toast reports the import', /importiert/u.test(toasts1), toasts1)

  await drop('Fach', [{ name: 'Programm.exe', data: Buffer.from('MZ') }])
  await pause(1200)
  ok('an unsupported file is refused with a message and not copied', !fs.existsSync(v('Fach', 'Programm.exe')) && /nicht importiert|lässt sich nicht importieren/u.test((await toastTexts()).join(' ')), (await toastTexts()).join(' | '))
  await drop('Fach', [{ name: 'Mitschrift.md', data: Buffer.from('# zweite\n') }])
  for (let tries = 0; tries < 60 && fs.readdirSync(v('Fach')).filter((name) => /^Mitschrift.*\.md$/u.test(name)).length < 2; tries += 1) await pause(250)
  ok('a name clash gets a numbered name instead of overwriting', fs.readFileSync(v('Fach', 'Mitschrift.md'), 'utf8').includes('Text') && fs.readdirSync(v('Fach')).filter((name) => /^Mitschrift.*\.md$/u.test(name)).length === 2, fs.readdirSync(v('Fach')).join(','))

  // Sort toggle.
  const topNotes = async () => (await names()).filter((name) => /^(Alt|Neu|Zebra)/u.test(name))
  ok('default order is by name', (await topNotes()).join() === 'Alt,Neu,Zebra' || (await topNotes()).join() === 'Alt.md,Neu.md,Zebra.md', (await topNotes()).join())
  await page.locator('.file-tree__fold-button[aria-label^="Sortierung"]').click()
  await pause(300)
  const byDate = (await topNotes()).map((name) => name.replace(/\.md$/u, ''))
  ok('sort toggle puts the oldest note last (newest first)', byDate[byDate.length - 1] === 'Neu', byDate.join())
  const folderOrder = async () => (await names()).filter((name) => ['Alpha', 'Mitte', 'Zeta'].includes(name))
  ok('in "geändert" mode folders follow their newest content (not by name)', (await folderOrder()).join() === 'Alpha,Zeta,Mitte', (await folderOrder()).join())
  fs.writeFileSync(v('Mitte', 'm.md'), '# m\n\nneu\n')
  // Rows never move under the pointer: with the mouse in the sidebar the order waits, and it catches up when the mouse leaves.
  await page.locator('.file-tree__fold-button[aria-label^="Sortierung"]').hover()
  const newest = () => page.evaluate(async () => {
    const times = new Map()
    const walk = (entries) => entries.forEach((entry) => { times.set(entry.relativePath, Date.parse(entry.modifiedAt) || 0); if (entry.children) walk(entry.children) })
    walk(await window.fanotes.getTree())
    return Date.now() - times.get('Mitte/m.md')
  })
  ok('the app knows the new time of the changed file', await newest() < 60_000)
  await pause(3000)
  ok('with the mouse in the sidebar no folder moves', (await folderOrder()).join() === 'Alpha,Zeta,Mitte', (await folderOrder()).join())
  await page.mouse.move(900, 500)
  await page.waitForFunction(() => document.querySelector('.file-tree__row .file-tree__name')?.textContent?.trim() === 'Mitte', null, { timeout: 15_000 }).catch(() => undefined)
  ok('a change inside the old folder moves it to the top once the mouse has left', (await folderOrder()).join() === 'Mitte,Alpha,Zeta', (await folderOrder()).join())
  await page.locator('.file-tree__fold-button[aria-label^="Sortierung"]').click()
  await pause(300)
  ok('A-Z mode keeps folders by name', (await folderOrder()).join() === 'Alpha,Mitte,Zeta', (await folderOrder()).join())

  // Type-ahead.
  await row('Zebra.md').locator('.file-tree__entry-button').focus().catch(async () => { await row('Zebra').locator('.file-tree__entry-button').focus() })
  await page.keyboard.type('alt')
  const focused = await page.evaluate(() => document.activeElement?.textContent?.trim() ?? '')
  ok('type-ahead jumps to the next row starting with the typed letter', /^Alt/u.test(focused), focused)
  await page.keyboard.press('Shift+F10')
  await pause(250)
  ok('Shift+F10 opens the row context menu from the keyboard', (await page.locator('.file-tree__context-menu').count()) > 0)
  await page.keyboard.press('Escape')

  // Office: context menu before conversion.
  await row('Bericht.docx').click({ button: 'right' })
  await pause(300)
  const menuText = await page.locator('.file-tree__context-menu').first().innerText()
  ok('the .docx menu offers "Neu umwandeln" and "Zugehöriges PDF zeigen"', /Neu umwandeln/u.test(menuText) && /Zugehöriges PDF zeigen/u.test(menuText))
  await page.getByRole('menuitem', { name: /Zugehöriges PDF zeigen/u }).click()
  await pause(800)
  ok('"PDF zeigen" before any conversion explains instead of converting', /noch keine PDF-Notiz/u.test((await toastTexts()).join(' ')) && !fs.existsSync(v('Bericht.pdf')))

  // Open it twice: the toast shows once.
  await row('Bericht.docx').click()
  await page.locator('.confirm-dialog button', { hasText: 'PDF-Notiz anlegen' }).click()
  await page.waitForFunction(() => document.body.innerText.includes('Als PDF-Notiz geöffnet'), null, { timeout: 60_000 })
  await pause(1000)
  await row('Bericht.docx').click()
  await pause(2500)
  const seen = await page.evaluate(() => (document.body.innerText.match(/Als PDF-Notiz geöffnet/gu) ?? []).length)
  ok('the "als PDF-Notiz geöffnet" toast appears once, not again on reopen', seen === 1, `seen ${seen}`)
  ok('exactly one PDF exists after opening twice', fs.readdirSync(vault).filter((name) => /^Bericht.*\.pdf$/u.test(name)).length === 1)

  // Tab menu: reveal in the tree.
  await page.locator('.note-tab-main[aria-current="true"]').click({ button: 'right' })
  await pause(300)
  ok('the tab menu has "Im Dateibaum zeigen"', await page.getByRole('menuitem', { name: /Im Dateibaum zeigen/u }).count() > 0)
  await page.keyboard.press('Escape')

  // Reconvert from the menu creates a second PDF note.
  await row('Bericht.docx').click({ button: 'right' })
  await page.getByRole('menuitem', { name: /Neu umwandeln/u }).click()
  await pause(5000)
  ok('"Neu umwandeln" makes a new PDF note and keeps the old one', fs.readdirSync(vault).filter((name) => /^Bericht.*\.pdf$/u.test(name)).length === 2, fs.readdirSync(vault).join(','))
} catch (error) {
  ok('desktop app flow', false, error?.stack ?? error)
} finally {
  await browser?.close().catch(() => {})
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
}
const failed = results.filter((pass) => !pass).length
console.log(`qol tree: ${results.length - failed}/${results.length} desktop checks passed`)
process.exit(failed ? 1 : 0)
