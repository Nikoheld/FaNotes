// Small comforts of the PDF view, tables and text boxes, with real keys and mouse in the real app. Every file in
// qol-pdf-text/ is one part, all in one start of the app. Argument: one part's name runs only that part.
// FANOTES_E2E_ARCHIVES=1 with the part `marks`: the same on .fanote notes.
// Needs `vite build` (dist/), xvfb-run, playwright-core.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { PDFDocument, StandardFonts } from 'pdf-lib'

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const skip = (why) => { console.log(`qol-pdf-text: skipped (${why})`); process.exit(77) }
if (!spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' }).stdout.trim()) skip('no xvfb-run')
if (!fs.existsSync(path.join(appRoot, 'dist', 'index.html'))) skip('no dist/ (run vite build)')
let flow
try { flow = await import('./lib/desktop-flow.mjs') } catch { skip('no playwright-core; set PLAYWRIGHT_CORE') }
const { createProfile, launch, connect, quit, stop, sleep, until, dismissNotices, openFile, waitPdfRendered } = flow
const { fanoteSetting, prepareFixtureVault } = await import('./lib/fanote-fixture.mjs')
const { serializeFamd, emptyFamdPayload, parseFamd } = createRequire(import.meta.url)('../electron/famd.cjs')
const folder = path.join(appRoot, 'scripts', 'qol-pdf-text')
const parts = (fs.existsSync(folder) ? fs.readdirSync(folder) : []).filter((file) => file.endsWith('.mjs') && (!process.argv[2] || file === `${process.argv[2]}.mjs`)).sort()
if (!parts.length && process.argv[2]) { console.log('qol-pdf-text: no such part'); process.exit(1) }
const shots = process.env.FANOTES_QOL_SHOTS || ''
if (shots) fs.mkdirSync(shots, { recursive: true })

const doc = await PDFDocument.create()
const font = await doc.embedFont(StandardFonts.Helvetica)
for (let number = 1; number <= 20; number += 1) {
  const sheet = doc.addPage([595, 842])
  ;[`Kapitel ${number}: Energie und Arbeit`, 'Arbeit ist Kraft mal Weg.', ...(number === 4 || number === 17 ? ['Impuls bleibt erhalten.'] : [])]
    .forEach((text, line) => sheet.drawText(text, { x: 56, y: 780 - line * 34, size: 18, font }))
}
const pdf = Buffer.from(await doc.save())
const box = (id, text, y) => ({ id, page: 1, x: 0.3, y, width: 0.3, text, fontSize: 16, updatedAt: 1 })
const famd = (body, textFields) => serializeFamd(body, { ...emptyFamdPayload('2026-11-01T00:00:00.000Z'), paperStyle: 'lines', textFields })

const profile = createProfile('qol-pdf-text-', { diagnosticsEnabled: false, experimentalFanoteFormat: fanoteSetting })
fs.writeFileSync(path.join(profile.vault, 'Skript.pdf'), pdf)
fs.writeFileSync(path.join(profile.vault, 'Buch.pdf'), pdf)
fs.writeFileSync(path.join(profile.vault, 'Formeln.pdf'), pdf)
fs.writeFileSync(path.join(profile.vault, 'Tabelle.md'), '# Tabelle\n\nVorher ein Satz.\n\n| Wort | Zeichen |\n| --- | --- |\n| Kraft | F |\n| Arbeit | W |\n\nNachher Kraft im Text.\n')
fs.writeFileSync(path.join(profile.vault, 'Heft.famd'), famd('# Heft\n\nText im Heft.\n', [box('box-a', 'Erste Antwort', 0.4), box('box-b', 'Zweite Antwort', 0.6)]))
// lib/slow-ink-writes.cjs and electron-test-stub.cjs: `answers({ boxes: true })` holds the reads of the text boxes, `null` ends that.
process.env.FANOTES_TEST_INK_WRITES = '1'
const answers = (order) => { const file = path.join(profile.configHome, 'ink-writes.json'); if (order) fs.writeFileSync(file, JSON.stringify(order)); else fs.rmSync(file, { force: true }) }
const at = (name) => path.join(profile.vault, name)
const runs = []
for (const file of parts) {
  const module = await import(`./qol-pdf-text/${file}`)
  await module.seed?.({ at, pdf, famd, box })
  runs.push([path.basename(file, '.mjs'), module.default])
}
await prepareFixtureVault(profile.vault, 'qol-pdf-text')
let app = launch(profile)
let browser
let page
let failed = 0
try {
  const enter = async () => {
    ({ browser, page } = await connect(app))
    page.setDefaultTimeout(10_000)
    await dismissNotices(page)
    await page.evaluate(() => { window.__beautifyTest = true })
  }
  await enter()
  const shot = (name) => (shots ? page.screenshot({ path: path.join(shots, `${name}.png`) }) : undefined)
  const part = async (name, run) => {
    try { await run(tools); console.log(`PASS ${name}`) } catch (error) { failed += 1; await shot(`fail-${name}`); console.log(`FAIL ${name}: ${String(error?.message ?? error).split('\n').slice(0, 6).join(' ')}`) }
  }
  const pageNumber = () => page.locator('input[aria-label="Seitennummer"]').inputValue()
  const atPage = (want, what) => until(async () => await pageNumber() === String(want), `${what}: page ${want}`, 6000).catch(async (error) => { throw new Error(`${error.message}, shown is ${await pageNumber()}`) })
  const goTo = async (number) => {
    await page.locator('.pdf-note-view').focus()
    await page.keyboard.press('Control+g')
    await page.keyboard.type(String(number))
    await page.keyboard.press('Enter')
    await atPage(number, 'page field')
    await waitPdfRendered(page, number)
    // Until the page stands still: a smooth scroll is on its way.
    await sleep(500)
  }
  const count = () => page.locator('.fanotes-find__count').first().textContent()
  const hits = (want, what) => until(async () => await count() === want, what, 8000).catch(async (error) => { throw new Error(`${error.message}, shown is "${await count()}"`) })
  const focused = () => page.evaluate(() => document.activeElement?.getAttribute('name') ?? document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.tagName)

  /** A file as another device left it, put in place at once and told to the window as the sync does (not `told`: another program wrote it). */
  const arrive = async (name, content, told = true) => {
    const temporary = path.join(profile.temporary, 'arriving')
    fs.writeFileSync(temporary, content)
    fs.renameSync(temporary, at(name))
    if (told) await page.evaluate((written) => window.__injectRemoteChange({ written: [written], removed: [] }), name)
    await sleep(1500)
  }
  const read = (name) => parseFamd(fs.readFileSync(at(name), 'utf8'))
  const restart = async () => {
    await quit(app, page)
    await stop(app, browser)
    app = launch(profile)
    await enter()
    tools.page = page
    return page
  }
  /** Entry `label` of the menu of a note in the sidebar. */
  const menu = async (name, label) => {
    await page.locator(`.file-tree__entry-button[data-path=${JSON.stringify(name)}]`).first().click({ button: 'right' })
    await page.locator('.file-tree__context-menu button', { hasText: label }).first().click()
  }
  const rename = async (name, to) => {
    await menu(name, 'Umbenennen')
    await page.locator('.file-tree__rename-input').fill(to)
    await page.locator('.file-tree__rename-input').press('Enter')
    await until(() => !fs.existsSync(at(name)), `${name} is renamed`)
    await sleep(600)
  }
  const tools = { answers, menu, rename, at, arrive, read, restart, serializeFamd, page, profile, shot, until, sleep, openFile, waitPdfRendered, atPage, pageNumber, goTo, hits, focused, parseFamd }
  for (const [name, run] of runs) await part(name, run)
} finally {
  await stop(app, browser)
  profile.dispose()
}
if (failed) process.exitCode = 1
else console.log('qol-pdf-text: ok')
