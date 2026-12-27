// Night QoL "export & print", desktop part: drives the real app under Xvfb with a synthetic vault (temp dir) and checks the
// Ctrl+Shift+X export dialog (file name, Enter, landscape PDF) and the folder ZIP export. Needs `vite build`, xvfb-run and
// playwright-core (PLAYWRIGHT_CORE); runs only with FANOTES_QOL_EXPORT_DESKTOP=1. Set FANOTES_QA_SHOT_DIR for screenshots.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron')
const xvfb = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()
let playwright = null
if (process.env.FANOTES_QOL_EXPORT_DESKTOP === '1' && fs.existsSync(path.join(root, 'dist', 'index.html'))) {
  try { playwright = await import(process.env.PLAYWRIGHT_CORE || 'playwright-core') } catch { /* skipped below */ }
}
if (!playwright || !xvfb || !fs.existsSync(electron)) {
  console.log('qol export: desktop part skipped (set FANOTES_QOL_EXPORT_DESKTOP=1, run vite build, and provide xvfb-run + PLAYWRIGHT_CORE)')
  process.exit(process.env.FANOTES_QOL_EXPORT_DESKTOP === '1' ? 77 : 0) // asked for and not run: skipped
}

const chromium = playwright.chromium ?? playwright.default.chromium
const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-qol-export-'))
process.on('exit', () => { try { fs.rmSync(temporary, { recursive: true, force: true }) } catch { /* best effort */ } })
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })
const v = (name) => path.join(vault, name)
fs.mkdirSync(v('Mathe/Algebra'), { recursive: true })
fs.writeFileSync(v('Mathe/Algebra/Gleichungen.md'), '# Gleichungen\n\nx + 1 = 2\n')
fs.writeFileSync(v('Mathe/Regeln: Ableitung.md'), '# Regeln\n\nText\n')
fs.writeFileSync(v('Beta.md'), '# Beta\n\nBeta-Text\n')
// A 1x1 PNG shared by two notes, and a PDF note.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
fs.writeFileSync(v('Mathe/pic.png'), PNG)
fs.writeFileSync(v('Mathe/Mit Bild.md'), '# Bild\n\n![eins](pic.png)\n')
fs.writeFileSync(v('Mathe/Algebra/Auch Bild.md'), '# Bild 2\n\n![zwei](../pic.png)\n')
fs.writeFileSync(v('Mathe/Scan.pdf'), '%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
fs.writeFileSync(v('Alpha.md'), '# Alpha\n\nHallo Welt\n')
fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: false, autoCheckUpdates: false, autoDownloadUpdates: false, reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

const results = []
const ok = (name, pass, detail = '') => {
  results.push(Boolean(pass))
  console.log(`${pass ? 'PASS' : 'FAIL'} ${name}${detail !== '' ? ` -> ${String(detail).slice(0, 1300)}` : ''}`)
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
  if (await diagnostics.isVisible().catch(() => false)) await diagnostics.click({ timeout: 3000 }).catch(() => {})
  const skip = page.getByRole('button', { name: 'Überspringen', exact: true })
  if (await skip.waitFor({ state: 'visible', timeout: 8000 }).then(() => true, () => false)) await skip.click({ timeout: 3000 }).catch(() => {})
  await pause(500)

  // Capture downloads instead of opening the native save dialog.
  await page.evaluate(() => {
    window.__downloads = []
    const blobs = new Map()
    const create = URL.createObjectURL.bind(URL)
    URL.createObjectURL = (blob) => { const url = create(blob); blobs.set(url, blob); return url }
    HTMLAnchorElement.prototype.click = function click() {
      const name = this.download
      blobs.get(this.href)?.arrayBuffer().then((buffer) => window.__downloads.push({ name, bytes: Array.from(new Uint8Array(buffer)) }))
    }
  })
  const shotDir = process.env.FANOTES_QA_SHOT_DIR
  const shot = async (name) => { if (shotDir) { fs.mkdirSync(shotDir, { recursive: true }); await page.screenshot({ path: path.join(shotDir, name) }) } }
  const download = async (count) => {
    await page.waitForFunction((n) => window.__downloads.length >= n, count, { timeout: 30_000 })
    return page.evaluate((n) => window.__downloads[n - 1], count)
  }
  const row = (name) => page.locator('.file-tree__row', { has: page.locator('.file-tree__name', { hasText: new RegExp(`^${name}(\\.md)?$`, 'u') }) }).first()

  await row('Alpha').click()
  await page.waitForSelector('.cm-content')
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+Shift+X')
  await page.waitForSelector('.note-export-dialog', { timeout: 5000 })
  ok('Ctrl+Shift+X opens the export dialog', true)
  ok('the dialog shows the file name', (await page.locator('.note-export-dialog__file').innerText()) === 'Alpha.pdf')
  await page.locator('[data-format="docx"]').click()
  ok('the file name follows the format', (await page.locator('.note-export-dialog__file').innerText()) === 'Alpha.docx')
  await page.locator('[data-format="pdf"]').click()
  await page.getByLabel('Querformat (PDF und Word)').check()
  await shot('export-dialog.png')
  await page.keyboard.press('Control+Shift+X')
  ok('a second Ctrl+Shift+X does not stack dialogs', await page.locator('.note-export-dialog').count() === 1)
  await page.locator('.note-export-dialog__body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Enter')
  const pdf = await download(1)
  const text = Buffer.from(pdf.bytes).toString('latin1')
  ok('Enter exports the PDF as Alpha.pdf', pdf.name === 'Alpha.pdf' && text.startsWith('%PDF'), pdf.name)
  const box = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/u.exec(text)
  ok('landscape PDF is wider than tall (A4: 842 x 595)', box && Number(box[1]) > Number(box[2]), box?.slice(1, 3).join(' x '))
  await page.waitForSelector('.note-export-dialog', { state: 'detached', timeout: 10_000 })
  ok('the dialog closes after the export', true)

  // Folder export from the tree context menu.
  await row('Mathe').click({ button: 'right' })
  await shot('folder-menu.png')
  await page.getByRole('menuitem', { name: 'Ordner als ZIP exportieren' }).click()
  const zipFile = await download(2)
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(Buffer.from(zipFile.bytes))
  const names = Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()
  ok('the ZIP is named after the folder', zipFile.name === 'Mathe.zip', zipFile.name)
  ok('the ZIP holds the notes with safe names', ['Mathe/Algebra/Gleichungen.md', 'Mathe/Regeln Ableitung.md'].every((name) => names.includes(name)), names.join('|'))
  ok('the note text is intact', (await zip.file('Mathe/Algebra/Gleichungen.md').async('string')).includes('x + 1 = 2'))
  // EX2/EX4: shared picture bundled once with working relative links; the PDF note is in the ZIP.
  ok('the ZIP holds the PDF note', Boolean(zip.file('Mathe/Scan.pdf')), Object.keys(zip.files).join('|'))
  const pictures = Object.keys(zip.files).filter((n) => /^Mathe\/images\/.+\.png$/u.test(n))
  ok('the shared picture is stored once', pictures.length === 1, pictures.join('|'))
  ok('links are relative to each note', (await zip.file('Mathe/Mit Bild.md').async('string')).includes('](images/bild-1.png)') && (await zip.file('Mathe/Algebra/Auch Bild.md').async('string')).includes('](../images/bild-1.png)'))

  // EX3: an unsaved edit of an open note is in the ZIP.
  await row('Regeln: Ableitung').click()
  await page.waitForSelector('.cm-content')
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+End')
  await page.keyboard.type('PENDING-EDIT-XYZ')
  await row('Mathe').click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Ordner als ZIP exportieren' }).click()
  const zip3 = await JSZip.loadAsync(Buffer.from((await download(3)).bytes))
  ok('the folder ZIP has the pending edit', (await zip3.file('Mathe/Regeln Ableitung.md').async('string')).includes('PENDING-EDIT-XYZ'))

  // EX1: Ctrl+Tab / mouse back while the dialog is open neither switches the note nor changes what is exported.
  await row('Alpha').click()
  await page.waitForSelector('.cm-content')
  await row('Beta').click()
  await page.waitForSelector('.cm-content')
  await page.locator('.cm-content').click()
  await page.keyboard.press('Control+Shift+X')
  await page.waitForSelector('.note-export-dialog', { timeout: 5000 })
  await page.keyboard.press('Control+Tab')
  await page.evaluate(() => window.dispatchEvent(new MouseEvent('mouseup', { button: 3, bubbles: true })))
  await pause(500)
  ok('the dialog still shows Beta.pdf', (await page.locator('.note-export-dialog__file').innerText()) === 'Beta.pdf')
  await page.locator('[data-format="markdown"]').click()
  await page.locator('.note-export-dialog__body').click({ position: { x: 5, y: 5 } })
  await page.keyboard.press('Enter')
  const md = await download(4)
  ok('the export is the pinned note', md.name === 'Beta.md' && Buffer.from(md.bytes).toString('utf8').includes('Beta-Text'), md.name)
  await page.waitForSelector('.note-export-dialog', { state: 'detached', timeout: 10_000 })
  await pause(400)
  await shot('after-folder-export.png')
} catch (error) {
  ok('desktop app flow', false, String(error?.stack ?? error).replace(/\x1b\[\d+m/gu, '').slice(0, 1200))
} finally {
  await browser?.close().catch(() => {})
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
}
const failed = results.filter((pass) => !pass).length
console.log(`qol export: ${results.length - failed}/${results.length} desktop checks passed`)
process.exit(failed ? 1 : 0)
