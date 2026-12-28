// Opening notes while FaNotes lags never moves handwriting, text boxes or note
// links: not on screen once the note has settled, and never in the files.
//
// Owner report: "When FaNotes lags and I open a note, often either handwriting
// or inserted text fields just jump to a random location." Lag here is real
// lag in the desktop app (Electron under Xvfb, driven over CDP): the renderer's
// CPU is throttled, long main-thread tasks are injected, and notes are opened
// while another heavy note is still loading (tree clicks and tab switches in
// quick succession). Notes: a plain handwriting note (.famd: typed text, ink,
// text boxes with and without a sheet basis, note links), a heavy packed page,
// and a PDF note with ink and text boxes on its pages and on its blank side
// pages ("Leere Seiten daneben"), side ink included.
//
// Asserts, for every note:
// - the stored files are byte-identical after all lagged opens (opening is not
//   an edit: no position may be written from a layout that had not settled);
// - once settled, every text box, note link and the handwriting sit on screen
//   within 1 px of where a calm open (no lag) puts them, and the text boxes at
//   their stored page fractions.
// Needs a built renderer (`vite build`), xvfb-run and playwright-core
// (PLAYWRIGHT_CORE); FANOTES_SKIP_BROWSER=1 skips it. OPEN_LAG_ROUNDS sets the
// number of lagged rounds (default 3); OPEN_LAG_FIRST_ROUND (1-based, default 1)
// starts at a later round, so CI can run each round (its own CPU throttle and
// main-process lag) as a parallel job. Synthetic vault and PDF only.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { connectApp } from './lib/connect-app.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const { archivesMode, fanoteSetting, noteFileExists, prepareFixtureVault, readNoteText, writeNoteText } = await import('./lib/fanote-fixture.mjs')
const { serializeFamd, emptyFamdPayload } = require('../electron/famd.cjs')

// ---- Format: the additive sheet basis of note links (no browser needed).
{
  const { createServer } = await import('vite')
  const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
  const noteLink = await server.ssrLoadModule('/src/lib/noteLink.ts')
  await server.close()
  const raw = { id: 'nl-a', sourcePath: 'A.famd', targetPath: 'B.md', page: 1, x: 0.8, y: 0.06, style: 'symbol', label: 'B' }
  assert.equal(noteLink.sanitizeNoteLink(raw).aspect, undefined, 'a link without a basis stays without one')
  assert.equal(noteLink.sanitizeNoteLink({ ...raw, aspect: 4.9913341 }).aspect, 4.991334, 'the basis is kept (6 decimals)')
  assert.equal(noteLink.sanitizeNoteLink({ ...raw, aspect: 'x' }).aspect, undefined, 'junk is no basis')
  assert.equal(noteLink.serializeNoteLinks([{ ...raw, aspect: 2 }])[0].aspect, 2, 'the renderer writes it')
  const { parseFamd: parseMain, serializeFamd: serializeMain, emptyFamdPayload: emptyMain } = require('../electron/famd.cjs')
  const text = serializeMain('# A\n', { ...emptyMain(), noteLinks: [{ ...raw, aspect: 2.5 }, { ...raw, id: 'nl-b' }] })
  const stored = parseMain(text).payload.noteLinks
  assert.equal(stored[0].aspect, 2.5, 'the main process keeps the basis')
  assert.equal('aspect' in stored[1], false, 'and adds none')
  // A grow keeps a link with a basis at its paper pixel: y·aspect·width before = y'·aspect'·width after.
  const [grown] = noteLink.noteLinksAfterOriginGrow([{ ...raw, aspect: 2 }], { width: 1000, height: 3000 }, { width: 1000, height: 4000, padY: 100 })
  assert.ok(Math.abs(grown.y * grown.aspect * 1000 - (0.06 * 2 * 1000 + 100)) < 1e-6, JSON.stringify(grown))
  assert.equal(noteLink.noteLinksWithBasis([raw], 3)[0].aspect, 3, 'a settled sheet gives a missing basis')
  console.log('open lag positions: note link basis format ok')
}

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
  console.log(`open lag positions: skipped (${missing})`)
  process.exit(77)
}
const chromium = playwright.chromium ?? playwright.default.chromium
const rounds = Math.max(1, Number(process.env.OPEN_LAG_ROUNDS) || 3)
const firstRound = Math.max(1, Math.floor(Number(process.env.OPEN_LAG_FIRST_ROUND) || 1)) - 1

const temporary = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'fanotes-open-lag-'))
const home = path.join(temporary, 'home')
const configHome = path.join(temporary, 'config')
const runtime = path.join(temporary, 'runtime')
const vault = path.join(home, 'Notizen')
const userData = path.join(configHome, 'FaNotes')
for (const directory of [home, configHome, runtime, vault, userData]) fs.mkdirSync(directory, { recursive: true, mode: 0o700 })

const at = '2026-11-01T00:00:00.000Z'
// Every stroke is this red, which nothing else on a page has: the screenshot finds the ink by it.
const INK_RED = '#e0115f'
const paragraph = (n) => `Absatz ${n}: Der schnelle braune Fuchs springt über den faulen Hund und läuft weiter über die ganze Seite.`
// Short zigzag strokes at known spots; `heavy` adds enough points to open packed.
const ink = (spots, extra = {}, filler = 0) => ({
  schemaVersion: 1, title: 'Seite', paperStyle: 'lines', sourceWidth: 900, sourceHeight: 1273, createdAt: at, updatedAt: at, ...extra,
  strokes: [
    ...spots.map(([x, y]) => ({
      color: INK_RED, baseWidth: 4, pressureEnabled: false, brush: 'fineliner',
      points: Array.from({ length: 24 }, (_, k) => ({ x: x + (k / 23) * 0.08, y: y + ((k % 2) * 0.012), t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
    })),
    ...Array.from({ length: filler }, (_, i) => ({
      color: INK_RED, baseWidth: 2, pressureEnabled: true, brush: 'fineliner',
      points: Array.from({ length: 80 }, (_, k) => ({ x: 0.58 + (k / 80) * 0.3, y: 0.1 + (i / filler) * 0.5 + Math.sin(k / 3) * 0.004, t: k * 8, pressure: 0.5, tiltX: 0, tiltY: 0, pointerType: 'pen' })),
    })),
  ],
})
const famdNotes = {
  // Typed text, a page grown at the top and left (origin pad), boxes with and without a basis, two note links.
  Plan: {
    style: 'lines',
    body: `# Plan\n\n${[1, 2, 3, 4].map(paragraph).join('\n\n')}\n`,
    ink: ink([[0.1, 0.42], [0.62, 0.2], [0.3, 0.7]], { sourceOriginX: 96, sourceOriginY: 120, sourceWidth: 1188, sourceHeight: 1520 }),
    textFields: [
      { id: 'tf-plan-1', page: 1, x: 0.12, y: 0.55, width: 0.4, fontSize: 18, text: 'Textfeld ohne Basis, der umbricht und umbricht.' },
      { id: 'tf-plan-2', page: 1, x: 0.56, y: 0.3, width: 0.3, fontSize: 16, text: 'Kurz mit Basis', aspect: 1.35 },
    ],
    noteLinks: [
      { id: 'nl-plan-1', sourcePath: 'Plan.famd', targetPath: 'Anfang.md', page: 1, x: 0.7, y: 0.62, style: 'symbol-text', label: 'Anfang' },
    ],
  },
  // A heavy packed page (hydrates over several frames): the note that is still loading when the next one opens.
  Schwer: {
    style: 'grid',
    body: `# Schwer\n\n${Array.from({ length: 40 }, (_, i) => paragraph(i)).join('\n\n')}\n`,
    ink: ink([[0.08, 0.2], [0.2, 0.5]], { sourceHeight: 4000 }, 260),
    textFields: [
      { id: 'tf-schwer-1', page: 1, x: 0.1, y: 0.08, width: 0.35, fontSize: 16, text: 'Oben im schweren Blatt' },
    ],
    noteLinks: [],
  },
  // An A4 page as Android saves it (900 wide, no origin pad) under long typed text: the sheet's height
  // comes from the text and changes as the editor measures lines it had only estimated. A box with a sheet
  // basis, one without (older builds, moved on Android) and a link without one must all hold still.
  Lang: {
    style: 'lines',
    body: `# Lang\n\n${Array.from({ length: 70 }, (_, i) => paragraph(i)).join('\n\n')}\n`,
    ink: ink([[0.1, 0.05], [0.6, 0.12], [0.3, 0.2]]),
    textFields: [
      { id: 'tf-lang-1', page: 1, x: 0.5, y: 0.04, width: 0.3, fontSize: 16, text: 'Oben mit Basis', aspect: 4.9 },
      { id: 'tf-lang-2', page: 1, x: 0.2, y: 0.09, width: 0.3, fontSize: 16, text: 'Weiter unten ohne Basis' },
    ],
    noteLinks: [
      { id: 'nl-lang-1', sourcePath: 'Lang.famd', targetPath: 'Anfang.md', page: 1, x: 0.8, y: 0.06, style: 'symbol', label: 'Zum Anfang' },
    ],
  },
}
fs.writeFileSync(path.join(vault, 'Anfang.md'), '# Anfang\n\nDie Notiz, die beim Start offen ist.\n')
for (const [name, note] of Object.entries(famdNotes)) {
  fs.writeFileSync(path.join(vault, `${name}.famd`), serializeFamd(note.body, {
    ...emptyFamdPayload(at), ink: note.ink, paperStyle: note.style, textFields: note.textFields, noteLinks: note.noteLinks,
  }))
}

// 40 pages of mixed sizes. Pages not measured yet take page 1's ratio, so the sheet changes height while they load.
const makePdf = (landscapeFirst = false) => {
  const boxes = Array.from({ length: 40 }, (_, index) => (landscapeFirst
    ? (index === 0 || index % 7 === 3 ? '[0 0 842 595]' : '[0 0 595 842]')
    : (index % 3 === 1 ? '[0 0 842 595]' : index % 5 === 4 ? '[0 0 420 595]' : '[0 0 595 842]')))
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Kids [${boxes.map((_, index) => `${3 + index * 2} 0 R`).join(' ')}] /Count ${boxes.length} >>`]
  boxes.forEach((box, index) => {
    const text = `BT /F1 24 Tf 40 60 Td (Seite ${index + 1}) Tj ET`
    objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox ${box} /Contents ${4 + index * 2} 0 R /Resources << /Font << /F1 ${3 + boxes.length * 2} 0 R >> >> >>`)
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`)
  })
  objects.push('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>')
  let out = '%PDF-1.4\n'
  const offsets = []
  objects.forEach((body, index) => { offsets.push(out.length); out += `${index + 1} 0 obj\n${body}\nendobj\n` })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}
fs.writeFileSync(path.join(vault, 'Blatt.pdf'), makePdf())
// A PDF without side pages: its ink board opens on the plain PDF frame.
fs.writeFileSync(path.join(vault, 'Heft.pdf'), makePdf(true))
const heftFields = [
  { id: 'tf-heft-1', page: 1, x: 0.2, y: 0.2, width: 0.4, fontSize: 16, text: 'Heft Seite 1' },
  { id: 'tf-heft-2', page: 2, x: 0.3, y: 0.6, width: 0.4, fontSize: 16, text: 'Heft Seite 2' },
]
const pdfFields = [
  { id: 'tf-pdf-1', page: 1, x: 0.15, y: 0.3, width: 0.4, fontSize: 16, text: 'Auf der PDF-Seite 1' },
  { id: 'tf-pdf-2', page: 2, x: 0.5, y: 0.5, width: 0.35, fontSize: 16, text: 'Auf der PDF-Seite 2' },
  { id: 'tf-pdf-3', page: 1, x: 0.2, y: 0.4, width: 0.5, fontSize: 16, text: 'Auf der leeren Seite 1', side: true },
  { id: 'tf-pdf-4', page: 3, x: 0.1, y: 0.1, width: 0.5, fontSize: 16, text: 'Auf der leeren Seite 3', side: true },
]

fs.writeFileSync(path.join(userData, 'config.json'), `${JSON.stringify({
  version: 3,
  vaultPath: vault,
  settings: { uiLanguage: 'de', experimentalFanoteFormat: fanoteSetting, autoCheckUpdates: false, autoDownloadUpdates: false, whatsNewSeenVersion: '9999.0.0', diagnosticsEnabled: false, reduceMotion: true },
  onboarding: { version: 1, completed: true },
}, null, 2)}\n`, { mode: 0o600 })

// Every stored note file (not caches or indexes under .fanotes/ other than the side pages).
// Dwell-time statistics (pageStats) are meant to be written while a note is open; everything else must not change.
const withoutStats = (text) => {
  if (!text.includes('fanotes-famd:v')) return text
  const { parseFamd } = require('../electron/famd.cjs')
  const parsed = parseFamd(text)
  if (!parsed.payload) return text
  const { pageStats: _stats, ...rest } = parsed.payload
  return `${parsed.markdown}\u0000${JSON.stringify(rest)}`
}
const legacyNoteFiles = () => {
  const out = {}
  const walk = (directory) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const full = path.join(directory, entry.name)
      const relative = path.relative(vault, full).replace(/\\/gu, '/')
      if (entry.isDirectory()) {
        if (relative === '.fanotes' || relative.startsWith('.fanotes/pdf-side') || !relative.startsWith('.fanotes')) walk(full)
        continue
      }
      if (!/\.(famd|md|json)$/u.test(entry.name) || relative.endsWith('.json') && !relative.startsWith('.fanotes/pdf-side')) continue
      out[relative] = crypto.createHash('sha256').update(withoutStats(fs.readFileSync(full, 'utf8'))).digest('hex')
    }
  }
  walk(vault)
  return out
}

// The note files the fixture wrote (legacy names). On the archive vault (FANOTES_E2E_ARCHIVES=1) the same names are
// read from inside the archives (note.famd, note.md, side-pages.famd), so both variants compare the same contents.
const fixtureFiles = Object.keys(legacyNoteFiles())
await prepareFixtureVault(vault, 'open lag positions')
const noteText = async (file) => archivesMode ? readNoteText(vault, file) : (fs.existsSync(path.join(vault, file)) ? fs.readFileSync(path.join(vault, file), 'utf8') : null)
const noteFiles = async () => {
  if (!archivesMode) return legacyNoteFiles()
  const out = {}
  for (const file of fixtureFiles) {
    const text = await noteText(file)
    if (text !== null) out[file] = crypto.createHash('sha256').update(withoutStats(text)).digest('hex')
  }
  return out
}
// An open archive is edited in its working copy and packed after an idle pause (fanote-sessions: 10 s): wait for it
// before the files are compared, or a position written on open would not be in the archive yet.
const settlePacks = () => (archivesMode ? sleep(13_000) : Promise.resolve())
/**
 * Ink that was drawn is in the note's file. The archive is written 10 s after the last save, at the next tick (2 s) and
 * with a preview: measured 12.7 to 14.4 s, so nothing may count on a fixed pause. When it does not come, the message says
 * what the working copies hold: late there, or lost. The time is printed in every run, so a slow drift shows.
 */
const drawnInkIsSaved = async (relative, what, since) => {
  const began = Date.now()
  const { parseFamd } = require('../electron/famd.cjs')
  // Strokes, not only the file: another save can write the companion without the ink.
  const strokes = (source) => {
    const ink = parseFamd(source).payload?.ink ?? ''
    return (typeof ink === 'string' ? ink : JSON.stringify(ink)).split('"points"').length - 1
  }
  const saved = async () => {
    if (!await noteFileExists(vault, relative)) return 0
    // An archive can be replaced while it is read.
    try { return strokes(await readNoteText(vault, relative)) } catch { return 0 }
  }
  let count = 0
  while (!(count = await saved())) {
    if (Date.now() - began > 60_000) {
      const copies = []
      const strokesIn = (file) => { try { return `, strokes ${strokes(fs.readFileSync(file, 'utf8'))}` } catch { return ', unreadable' } }
      const walk = (directory) => {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
          const file = path.join(directory, entry.name)
          if (entry.isDirectory()) walk(file)
          else copies.push(`${path.relative(userData, file)} (${fs.statSync(file).size} bytes${entry.name.endsWith('.famd') ? strokesIn(file) : ''})`)
        }
      }
      try { walk(path.join(userData, 'fanote-work')) } catch (error) { copies.push(String(error)) }
      const lines = output.split('\n').filter((line) => /test-diag|FaNotes:|rror/u.test(line) && !/dbus/u.test(line)).slice(-25)
      assert.fail(`${what}: no stroke in ${relative} after a minute (the file is ${await noteFileExists(vault, relative) ? 'there' : 'missing'}). Working copies: ${copies.join(', ') || 'none'}\n${lines.join('\n')}`)
    }
    await sleep(250)
  }
  console.log(`open lag positions: ${relative} with ${count} strokes ${((Date.now() - since) / 1000).toFixed(1)} s after the last stroke`)
}

// Both ports are picked by Electron (0) and read from what it prints: a port guessed from a fixed range could still be
// held by the app of the step before (CI 2026-12-11, the archives-mode step: "Electron did not open a debugging port").
const child = spawn(xvfb, ['-a', '-s', '-screen 0 1440x1000x24', executable, '--inspect=0', root, '--remote-debugging-port=0', '--no-sandbox'], {
  env: { ...process.env, HOME: home, XDG_CONFIG_HOME: configHome, XDG_RUNTIME_DIR: runtime, FANOTES_TEST_DIAG: '1' },
  stdio: ['ignore', 'pipe', 'pipe'],
  detached: true,
})
let output = ''
child.stdout.on('data', (chunk) => { output += chunk })
child.stderr.on('data', (chunk) => { output += chunk })
const printedPort = (pattern) => Number(pattern.exec(output)?.[1]) || null
let port = null
let inspectPort = null
// A short description of what an unwanted write changed.
const whatChanged = (beforeText, afterText) => {
  const { parseFamd } = require('../electron/famd.cjs')
  const a = parseFamd(beforeText)
  const b = parseFamd(afterText)
  const out = []
  if (a.markdown !== b.markdown) out.push('markdown')
  const pa = a.payload ?? {}
  const pb = b.payload ?? {}
  for (const key of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    if (JSON.stringify(pa[key]) === JSON.stringify(pb[key])) continue
    if (key === 'ink' && pa.ink && pb.ink) {
      const inkA = typeof pa.ink === 'string' ? JSON.parse(pa.ink) : pa.ink
      const inkB = typeof pb.ink === 'string' ? JSON.parse(pb.ink) : pb.ink
      const keys = [...new Set([...Object.keys(inkA), ...Object.keys(inkB)])].filter((name) => JSON.stringify(inkA[name]) !== JSON.stringify(inkB[name]))
      const first = (ink) => ink.strokes?.[0]?.points?.[0]
      out.push(`ink{${keys.map((name) => (name === 'strokes'
        ? `strokes ${JSON.stringify(first(inkA))} -> ${JSON.stringify(first(inkB))}`
        : typeof inkA[name] === 'object' || typeof inkB[name] === 'object' ? name : `${name} ${inkA[name]} -> ${inkB[name]}`)).join(', ')}}`)
    } else if (key === 'textFields' || key === 'noteLinks') {
      out.push(`${key} ${JSON.stringify(pa[key]?.map((item) => [item.x, item.y, item.width, item.aspect]))} -> ${JSON.stringify(pb[key]?.map((item) => [item.x, item.y, item.width, item.aspect]))}`)
    } else out.push(key)
  }
  return out.join('; ').slice(0, 900) || 'bytes only'
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// Runs in the page: where everything that has a stored position is on screen, in client px.
const readPlaces = () => {
  const view = document.querySelector('.paper-view')
  const sheet = view?.querySelector('.unified-paper')
  if (!view || !sheet) return null
  const round = (value) => Math.round(value * 10) / 10
  const rect = (element) => { const box = element.getBoundingClientRect(); return { x: round(box.left), y: round(box.top), w: round(box.width), h: round(box.height) } }
  const fields = {}
  for (const field of view.querySelectorAll('.note-text-field')) {
    const id = field.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field') ?? field.getAttribute('data-note-text-field')
    if (id) fields[id] = { ...rect(field), shown: getComputedStyle(field).opacity !== '0' && getComputedStyle(field).visibility !== 'hidden' }
  }
  const links = {}
  view.querySelectorAll('.note-link-wrap').forEach((link, index) => {
    links[`${index}:${link.querySelector('.note-link-marker')?.getAttribute('aria-label') ?? ''}`] = { ...rect(link), shown: getComputedStyle(link).opacity !== '0' }
  })
  const pages = {}
  for (const page of sheet.querySelectorAll('[data-pdf-page]')) pages[`pdf${page.getAttribute('data-pdf-page')}`] = rect(page)
  for (const page of sheet.querySelectorAll('[data-pdf-side-page]')) pages[`side${page.getAttribute('data-pdf-side-page')}`] = rect(page)
  return {
    heading: view.querySelector('.cm-line')?.textContent.replace(/^#\s*/u, '').trim() ?? null,
    sheet: rect(sheet),
    scroll: [Math.round(view.scrollLeft), Math.round(view.scrollTop)],
    zoom: Number(getComputedStyle(view.querySelector('.paper-sheet-plane') ?? sheet).zoom) || 1,
    fields,
    links,
    pages,
  }
}

// Runs in the page: every frame (right before paint) each shown text box and note link, relative to what it
// sits on (its PDF page or blank side page, else the sheet).
const installSampler = () => {
  if (window.__openLagLog) return
  const log = []
  window.__openLagLog = log
  const probe = document.createElement('div')
  probe.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;opacity:0;pointer-events:none'
  document.documentElement.appendChild(probe)
  const round = (value) => Math.round(value * 10) / 10
  const sample = () => {
    const view = document.querySelector('.paper-view')
    const sheet = view?.querySelector('.unified-paper')
    if (!view || !sheet) return
    const heading = view.querySelector('.cm-line')?.textContent.replace(/^#\s*/u, '').trim() ?? null
    const pdf = sheet.classList.contains('is-pdf-note')
    const sheetBox = sheet.getBoundingClientRect()
    const items = {}
    const place = (key, element, anchor) => {
      const style = getComputedStyle(element)
      if (style.opacity === '0' || style.visibility === 'hidden') return
      const box = element.getBoundingClientRect()
      const host = anchor ? sheet.querySelector(anchor) : null
      if (host) {
        // On a PDF: where on its page, as fractions of the page box (in px of the settled page), so a page
        // that only grows to its own size is not counted as the box moving on it.
        const page = host.getBoundingClientRect()
        items[key] = { page: [page.width, page.height], at: [(box.left - page.left) / page.width, (box.top - page.top) / page.height, box.width / page.width] }
        return
      }
      items[key] = [round(box.left - sheetBox.left), round(box.top - sheetBox.top), round(box.width)]
    }
    for (const field of view.querySelectorAll('.note-text-field')) {
      const id = field.querySelector('[data-note-text-field]')?.getAttribute('data-note-text-field')
      const meta = id && window.__openLagAnchors?.[id]
      if (id) place(id, field, pdf && meta ? meta : null)
    }
    log.push({ t: performance.now(), heading, pdf, path: document.querySelector('.note-tab.is-active, .note-tab[aria-selected="true"]')?.textContent ?? '', items })
  }
  const tick = () => {
    const observer = new ResizeObserver(() => { observer.disconnect(); sample() })
    observer.observe(probe)
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

// Runs in the page: the red ink in a screenshot of the view (PNG data URL), in client px. Besides the whole picture, the
// ink of each page box on its own (`regions`: a PDF page, a blank side page next to it, else the sheet): Blatt.pdf
// has one stroke on its page and one on its side page, and the extremes of its bounding box come from different
// strokes. One centroid over both moved 2 px (CI 2026-12-11, 885 vs 883, same box) when one stroke's antialiased
// edge had ~1 % more pixels, a weight shift between two strokes that stayed put. Per region each stroke's own place
// is compared, at the same 1.5 px, and a stroke that is missing from its page is caught even when the box stays.
const inkFromShot = async ({ shot, scale }) => {
  const view = document.querySelector('.paper-view')
  if (!view) return null
  const image = new Image()
  image.src = shot
  await image.decode()
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  context.drawImage(image, 0, 0)
  const { data } = context.getImageData(0, 0, canvas.width, canvas.height)
  const box = view.getBoundingClientRect()
  const boxes = [...view.querySelectorAll('[data-pdf-page], [data-pdf-side-page]')].map((node) => ({
    key: node.hasAttribute('data-pdf-side-page') ? `side ${node.getAttribute('data-pdf-side-page')}` : `page ${node.getAttribute('data-pdf-page')}`,
    rect: node.getBoundingClientRect(),
  }))
  const tally = () => ({ minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity, count: 0, sumX: 0, sumY: 0 })
  const add = (entry, cx, cy) => {
    entry.count += 1
    entry.sumX += cx
    entry.sumY += cy
    if (cx < entry.minX) entry.minX = cx
    if (cx > entry.maxX) entry.maxX = cx
    if (cy < entry.minY) entry.minY = cy
    if (cy > entry.maxY) entry.maxY = cy
  }
  const all = tally()
  const regions = new Map()
  for (let y = 0; y < canvas.height; y += 1) {
    for (let x = 0; x < canvas.width; x += 1) {
      const at = (y * canvas.width + x) * 4
      const r = data[at]
      const g = data[at + 1]
      const b = data[at + 2]
      if (!(r > 150 && g < 90 && b > 40 && b < 150 && r - g > 100)) continue
      const cx = x / scale
      const cy = y / scale
      if (cx < box.left || cx > box.right || cy < box.top || cy > box.bottom) continue
      add(all, cx, cy)
      const key = boxes.find(({ rect }) => cx >= rect.left && cx <= rect.right && cy >= rect.top && cy <= rect.bottom)?.key ?? 'sheet'
      if (!regions.has(key)) regions.set(key, tally())
      add(regions.get(key), cx, cy)
    }
  }
  const summary = (entry) => ({ minX: Math.round(entry.minX), maxX: Math.round(entry.maxX), minY: Math.round(entry.minY), maxY: Math.round(entry.maxY), count: entry.count, cx: Math.round(entry.sumX / entry.count), cy: Math.round(entry.sumY / entry.count) })
  if (all.count < 20) return null
  // A few stray pixels (an antialiased fringe of a neighbour's box) are no stroke of their own.
  return { ...summary(all), regions: Object.fromEntries([...regions].filter(([, entry]) => entry.count >= 20).map(([key, entry]) => [key, summary(entry)])) }
}

// A busy main process (sync, indexing, a big PDF): every read the renderer asks for answers late, in any order.
// Evaluated in the Electron main process through its inspector; `ms` 0 turns it off.
const mainProcessLag = async (ms) => {
  const targets = await (await fetch(`http://127.0.0.1:${inspectPort}/json/list`)).json()
  const socket = new WebSocket(targets[0].webSocketDebuggerUrl)
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
  const expression = `(() => {
    const { ipcMain } = process.mainModule.require('electron')
    const handlers = ipcMain._invokeHandlers
    if (!handlers) return 'no handlers'
    if (!globalThis.__openLagWrapped) {
      globalThis.__openLagWrapped = true
      for (const [channel, handler] of handlers) {
        if (!/^fanotes:(read-|load-|get-)/u.test(channel)) continue
        handlers.set(channel, async (event, ...args) => {
          const lag = globalThis.__openLagMs || 0
          if (lag > 0) await new Promise((resolve) => setTimeout(resolve, Math.random() * lag))
          return handler(event, ...args)
        })
      }
    }
    globalThis.__openLagMs = ${Number(ms) || 0}
    return 'ok'
  })()`
  const reply = await new Promise((resolve) => {
    socket.onmessage = (message) => resolve(JSON.parse(String(message.data)))
    socket.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }))
  })
  socket.close()
  const value = reply?.result?.result?.value
  if (value !== 'ok') throw new Error(`main process lag: ${JSON.stringify(reply).slice(0, 300)}`)
}

// Long tasks on the renderer's main thread, on top of the CPU throttle.
const startJank = () => {
  if (window.__openLagJank) return
  window.__openLagJank = window.setInterval(() => {
    const end = performance.now() + 120 + Math.random() * 180
    while (performance.now() < end) { /* busy */ }
  }, 90)
}
const stopJank = () => {
  window.clearInterval(window.__openLagJank)
  window.__openLagJank = 0
}

let browser
let failure = null
const problems = []
const report = (label, pass, detail = '') => {
  if (!pass) problems.push(`${label}${detail ? `: ${detail}` : ''}`)
  console.log(`${pass ? 'ok  ' : 'FAIL'} ${label}${detail && !pass ? `\n     ${detail}` : ''}`)
}
try {
  for (let tries = 0; tries < 240 && !browser; tries += 1) {
    port ??= printedPort(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//u)
    inspectPort ??= printedPort(/Debugger listening on ws:\/\/127\.0\.0\.1:(\d+)\//u)
    if (port && inspectPort) { try { browser = await connectApp(chromium, port) } catch { await sleep(250) } } else await sleep(250)
    if (child.exitCode !== null) throw new Error(`Electron exited (${child.exitCode}): ${output.slice(-600)}`)
  }
  assert.ok(browser, `Electron did not open a debugging port: ${output.slice(-600)}`)
  let page = null
  for (let tries = 0; tries < 120 && !page; tries += 1) {
    page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => !/^devtools|ocr-host|recognition\.html|fanotes-note-export/u.test(candidate.url())) ?? null
    if (!page) await sleep(250)
  }
  assert.ok(page, 'no renderer page')
  const pageErrors = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  // The diagnostics notice covers the lower left of the sheet.
  await page.locator('button', { hasText: /^OK$/u }).first().click({ timeout: 4000 }).catch(() => {})
  const cdp = await page.context().newCDPSession(page)
  const throttle = (rate) => cdp.send('Emulation.setCPUThrottlingRate', { rate })

  const treeOpen = (file) => page.locator(`.file-tree__entry-button[data-path="${file}"]`).first().dblclick({ timeout: 120_000 })
  const tabOpen = (name) => page.locator('.note-tab', { hasText: name }).first().click({ timeout: 120_000 })
  const headingOf = { 'Plan.famd': 'Plan', 'Schwer.famd': 'Schwer', 'Lang.famd': 'Lang' }
  const waitOpen = (file) => waitOpenUntil(file).catch(async (error) => {
    const seen = await page.evaluate(() => ({
      pdfNote: Boolean(document.querySelector('.unified-paper.is-pdf-note')),
      sidePages: document.querySelectorAll('[data-pdf-side-page]').length,
      renderedPages: [...document.querySelectorAll('[data-pdf-page] canvas')].filter((canvas) => canvas.width > 0).length,
      textFields: document.querySelectorAll('.note-text-field').length,
      firstLine: document.querySelector('.paper-view .cm-line')?.textContent ?? null,
    })).catch(() => null)
    throw new Error(`${file} did not open as expected: ${JSON.stringify(seen)} (${String(error?.message ?? error).split('\n')[0]})`)
  })
  const waitOpenUntil = async (file) => {
    if (file === 'Heft.pdf') {
      await page.waitForFunction(() => document.querySelector('.unified-paper.is-pdf-note')
        && !document.querySelector('[data-pdf-side-page]')
        && [...document.querySelectorAll('[data-pdf-page] canvas')].some((canvas) => canvas.width > 0)
        && document.querySelectorAll('.note-text-field').length >= 2, null, { timeout: 90_000 })
    } else if (file.endsWith('.pdf')) {
      await page.waitForFunction(() => document.querySelectorAll('[data-pdf-side-page]').length >= 3
        && [...document.querySelectorAll('[data-pdf-page] canvas')].some((canvas) => canvas.width > 0)
        && document.querySelectorAll('.note-text-field').length >= 4, null, { timeout: 90_000 })
    } else {
      await page.waitForFunction((heading) => document.querySelector('.paper-view .cm-line')?.textContent.replace(/^#\s*/u, '').trim() === heading
        && !document.querySelector('.inline-ink-loading'), headingOf[file], { timeout: 90_000 })
    }
  }
  // Settled: the same places in several frames in a row.
  const settledPlaces = async (file, label) => {
    await waitOpen(file)
    let previous = null
    let stable = 0
    let lastPainted = null
    // The loop is capped only so a broken app cannot hang the run; what ends the wait is the app's own signal.
    for (let tries = 0; tries < 120; tries += 1) {
      // The ink board stamps `data-ink-painted-at` whenever it paints. A heavy page (Schwer.famd, ~75k px of ink) rasterises
      // in steps; on a loaded runner the same partial picture can stay on screen for three frames, and the screenshot
      // then misses the lower half of the ink ("saving the basis moves nothing" failed in CI that way). So nothing is
      // measured until the board has not painted for a second. A note that stays wrong still fails: only the wait changes.
      const paint = await page.evaluate(() => ({ at: document.querySelector('.lw-drawing-board.is-inline')?.getAttribute('data-ink-painted-at') ?? null, now: performance.now() }))
      if (paint.at !== null && (paint.at !== lastPainted || paint.now - Number(paint.at) < 1000)) {
        lastPainted = paint.at
        stable = 0
        previous = null
        await sleep(250)
        continue
      }
      // The same camera for every comparison: the top of the sheet, where the ink is (the app may still restore its own).
      // With the wheel, like a user: a scroll set from script is undone while the app still restores its camera.
      const offset = await page.evaluate(() => {
        const view = document.querySelector('.paper-view')
        const sheet = view?.querySelector('.unified-paper')
        if (!view || !sheet) return { dy: 0 }
        const box = view.getBoundingClientRect()
        return { dy: sheet.getBoundingClientRect().top - box.top - 24, x: box.left + box.width / 2, y: box.top + box.height / 2 }
      })
      if (Math.abs(offset.dy) > 0.5) {
        await page.mouse.move(offset.x, offset.y)
        await page.mouse.wheel(0, offset.dy)
      }
      await sleep(250)
      const places = await page.evaluate(readPlaces)
      if (places) {
        // The ink alone: boxes and links on top of it would hide some of it.
        await page.evaluate(() => document.querySelectorAll('.note-text-field, .note-link-wrap').forEach((node) => { node.style.visibility = 'hidden' }))
        const png = await page.screenshot({ type: 'png' })
        await page.evaluate(() => document.querySelectorAll('.note-text-field, .note-link-wrap').forEach((node) => { node.style.visibility = '' }))
        if (process.env.OPEN_LAG_SHOTS) fs.writeFileSync(path.join(process.env.OPEN_LAG_SHOTS, `${label.replace(/[^a-z0-9]+/giu, '-')}.png`), png)
        const shot = `data:image/png;base64,${png.toString('base64')}`
        const scale = await page.evaluate(() => window.devicePixelRatio || 1)
        places.ink = await page.evaluate(inkFromShot, { shot, scale })
      }
      const key = JSON.stringify(places)
      stable = key === previous ? stable + 1 : 0
      previous = key
      if (stable >= 3) return places
    }
    console.log(`     (${label}: never fully settled; using the last frame)`)
    return JSON.parse(previous)
  }

  // ---- Setup (calm): PDF side pages on, ink on a PDF page and a side page drawn like a user would.
  await page.evaluate(() => window.localStorage.setItem('fanotes.pdfSidePages.v1', JSON.stringify({ 'Blatt.pdf': true })))
  await page.reload()
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  await treeOpen('Blatt.pdf')
  await page.waitForFunction(() => document.querySelectorAll('[data-pdf-side-page]').length >= 3, null, { timeout: 90_000 })
  await sleep(1500)
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  await sleep(800)
  const drawOn = async (selector, u0, v0, u1, v1) => {
    await page.evaluate((target) => document.querySelector(target)?.scrollIntoView({ block: 'center' }), selector)
    await sleep(500)
    const box = await page.locator(selector).boundingBox()
    const from = { x: box.x + box.width * u0, y: box.y + box.height * v0 }
    const to = { x: box.x + box.width * u1, y: box.y + box.height * v1 }
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    for (let step = 1; step <= 14; step += 1) await page.mouse.move(from.x + (to.x - from.x) * step / 14, from.y + (to.y - from.y) * step / 14 + (step % 2) * 6)
    await page.mouse.up()
    await sleep(700)
  }
  await drawOn('[data-pdf-page="1"]', 0.3, 0.55, 0.6, 0.6)
  await drawOn('[data-pdf-side-page="1"]', 0.3, 0.6, 0.7, 0.62)
  const drawnOnBlatt = Date.now()
  await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
  await sleep(2500)
  // The plain PDF: ink on page 1 and page 2, drawn once every page is measured.
  await treeOpen('Heft.pdf')
  await page.waitForFunction(() => [...document.querySelectorAll('[data-pdf-page] canvas')].some((canvas) => canvas.width > 0), null, { timeout: 90_000 })
  await sleep(2500)
  await page.locator('button[aria-label="Stift"]').first().click()
  await page.waitForSelector('.lw-drawing-board.is-input-active', { timeout: 20_000 })
  await sleep(800)
  await drawOn('[data-pdf-page="1"]', 0.25, 0.5, 0.6, 0.55)
  await drawOn('[data-pdf-page="2"]', 0.3, 0.3, 0.7, 0.32)
  const drawnOnHeft = Date.now()
  await page.evaluate(() => { const view = document.querySelector('.paper-view'); if (view) view.scrollTop = 0 })
  await page.locator('button[aria-label="Tastatur"], button[aria-label="Zur Tastatur wechseln"]').first().click().catch(() => {})
  await sleep(2500)
  // On the archive vault the ink reaches the archive when its working copy is packed.
  await treeOpen('Anfang.md')
  const heftCompanion = 'Heft.famd'
  await drawnInkIsSaved(heftCompanion, 'the plain PDF ink was saved to its companion', drawnOnHeft)
  // Boxes on the PDF and its side pages go in the companion next to the ink just saved.
  const companion = 'Blatt.famd'
  await drawnInkIsSaved(companion, 'the PDF ink was saved to its companion', drawnOnBlatt)
  await drawnInkIsSaved('.fanotes/pdf-side/Blatt.pdf.famd', 'the side ink was saved', drawnOnBlatt)
  // Every archive is written: none may be replaced by a pack after the change below.
  await settlePacks()
  await treeOpen('Anfang.md')
  await page.locator('.cm-content', { hasText: 'beim Start offen' }).waitFor({ timeout: 30_000 })
  await sleep(1500)
  {
    const { parseFamd } = require('../electron/famd.cjs')
    const parsed = parseFamd(await readNoteText(vault, companion))
    const red = (ink) => {
      const doc = typeof ink === 'string' ? JSON.parse(ink) : ink
      for (const stroke of doc?.strokes ?? []) stroke.color = INK_RED
      return typeof ink === 'string' ? JSON.stringify(doc) : doc
    }
    await writeNoteText(vault, companion, serializeFamd(parsed.markdown, { ...parsed.payload, ink: red(parsed.payload.ink), textFields: pdfFields }))
    const heft = parseFamd(await readNoteText(vault, heftCompanion))
    await writeNoteText(vault, heftCompanion, serializeFamd(heft.markdown, { ...heft.payload, ink: red(heft.payload.ink), textFields: heftFields }))
    const sideFile = '.fanotes/pdf-side/Blatt.pdf.famd'
    const side = parseFamd(await readNoteText(vault, sideFile))
    const store = typeof side.payload.ink === 'string' ? JSON.parse(side.payload.ink) : side.payload.ink
    for (const entry of store?.ink ?? []) red(entry.ink)
    await writeNoteText(vault, sideFile, serializeFamd(side.markdown, { ...side.payload, ink: typeof side.payload.ink === 'string' ? JSON.stringify(store) : store }))
  }
  // Reload so no window holds an older copy of the companion.
  await page.reload()
  await page.waitForFunction(() => Boolean(window.fanotes && document.querySelector('.file-tree__row')), null, { timeout: 90_000 })
  await sleep(1500)

  const files = (process.env.OPEN_LAG_FILES || 'Plan.famd,Lang.famd,Schwer.famd,Blatt.pdf,Heft.pdf').split(',')
  const idsOf = {
    ...Object.fromEntries(Object.entries(famdNotes).map(([name, note]) => [`${name}.famd`, note.textFields.map((field) => field.id)])),
    'Blatt.pdf': pdfFields.map((field) => field.id),
    'Heft.pdf': heftFields.map((field) => field.id),
  }
  await page.evaluate((anchors) => { window.__openLagAnchors = anchors }, Object.fromEntries([...pdfFields, ...heftFields].map((field) => [field.id, field.side ? `[data-pdf-side-page="${field.page}"]` : `[data-pdf-page="${field.page}"]`])))
  await page.evaluate(installSampler)
  // ---- Calm baseline: each note opened without lag, settled. A first open writes nothing either.
  await settlePacks()
  const initial = await noteFiles()
  const baseline = {}
  let savedBases = false
  for (const file of files) {
    await treeOpen(file)
    baseline[file] = await settledPlaces(file, `calm ${file}`)
    report(`calm ${file}: ink and every placed item shown`, Boolean(baseline[file]?.ink) && Object.keys(baseline[file].fields).length > 0,
      JSON.stringify(baseline[file]).slice(0, 300))
    // The per-page ink comparison needs the page boxes to be found: a PDF's ink sits on its pages, a note's on its sheet.
    const regions = Object.keys(baseline[file]?.ink?.regions ?? {})
    report(`calm ${file}: ink measured per page box (${regions.join(', ')})`, file.endsWith('.pdf') ? regions.some((key) => key.startsWith('page ')) : regions.length > 0)
  }
  // The heavy note is opened by the lagged sequences even when it is not checked itself: open it calmly once too.
  for (const name of Object.keys(famdNotes)) {
    if (files.includes(`${name}.famd`)) continue
    await treeOpen(`${name}.famd`)
    await waitOpen(`${name}.famd`)
    await sleep(1500)
  }
  await treeOpen('Anfang.md')
  await sleep(2500)
  // Taken after one calm open of each note: that open may add derived statistics (pageStats) once.
  await settlePacks()
  const before = await noteFiles()
  for (const [file, hash] of Object.entries(initial)) {
    report(`${file}: the first calm open wrote nothing but statistics`, before[file] === hash, before[file] ? 'changed' : 'missing')
  }
  const beforeText = Object.fromEntries(await Promise.all(Object.keys(before).map(async (file) => [file, await noteText(file)])))
  console.log(`stored files: ${Object.keys(before).join(', ')}`)


  const near = (a, b, tolerance = 1) => Math.abs(a - b) <= tolerance
  // Marks without a stored basis on the long note are laid out from the basis of the sheet as it settled in
  // that open (opening never writes): within an open they hold still, between two opens they may differ by
  // the editor's estimate of the text until the owner's first edit saves the basis (checked at the end).
  const unsavedBasis = new Set(['tf-lang-2', '0:Zum Anfang'])
  const compare = (label, file, places, sameOpen = null) => {
    const base = sameOpen ?? baseline[file]
    const skip = (id) => !sameOpen && file === 'Lang.famd' && unsavedBasis.has(id) && !savedBases
    if (!places || !base) { report(label, false, 'no note on screen'); return }
    // Everything relative to the sheet's top left corner and in sheet units: a laggy open may restore another
    // scroll, and a PDF another zoom (the camera, reported below), but nothing may move on the sheet.
    const scale = base.zoom / places.zoom
    const x = (value) => Math.round(((value - places.sheet.x) * scale + base.sheet.x) * 10) / 10
    const y = (value) => Math.round(((value - places.sheet.y) * scale + base.sheet.y) * 10) / 10
    const size = (value) => Math.round(value * scale * 10) / 10
    const wrong = []
    // The camera opens at the same zoom as on a calm open: a fit is fitted to the pages as they finally are.
    if (Math.abs(scale - 1) > 0.002) wrong.push(`camera zoom ${places.zoom} vs ${base.zoom} on the calm open (compared in sheet units below)`)
    // A typed note's sheet is as tall as the editor's estimate of its text, which changes as lines get measured
    // (with or without lag); what sits on it is anchored to its top. A PDF's sheet must match exactly.
    if (!near(size(places.sheet.w), base.sheet.w) || (file.endsWith('.pdf') && !near(size(places.sheet.h), base.sheet.h))) wrong.push(`sheet ${JSON.stringify(places.sheet)} zoom ${places.zoom} vs ${JSON.stringify(base.sheet)} zoom ${base.zoom}`)
    for (const [id, box] of Object.entries(base.fields)) {
      if (skip(id)) continue
      const now = places.fields[id]
      if (!now) { wrong.push(`text box ${id} missing`); continue }
      if (!now.shown) wrong.push(`text box ${id} hidden`)
      if (!near(x(now.x), box.x) || !near(y(now.y), box.y) || !near(size(now.w), box.w)) wrong.push(`text box ${id} at ${x(now.x)},${y(now.y)} w${size(now.w)} vs ${box.x},${box.y} w${box.w}`)
    }
    for (const [id, box] of Object.entries(base.links)) {
      if (skip(id)) continue
      const now = places.links[id]
      if (!now) { wrong.push(`note link ${id} missing`); continue }
      if (!near(x(now.x), box.x) || !near(y(now.y), box.y)) wrong.push(`note link ${id} at ${x(now.x)},${y(now.y)} vs ${box.x},${box.y}`)
    }
    for (const [id, box] of Object.entries(base.pages)) {
      const now = places.pages[id]
      if (!now || !near(x(now.x), box.x) || !near(y(now.y), box.y) || !near(size(now.w), box.w)) wrong.push(`page ${id} ${now ? `${x(now.x)},${y(now.y)} w${size(now.w)}` : 'missing'} vs ${JSON.stringify(box)}`)
    }
    if (Math.abs(scale - 1) > 0.002) {
      // The ink is read from a screenshot of the view, so it is compared at the same camera zoom only.
    } else if (!places.ink) wrong.push('no ink on screen')
    else if (base.ink) {
      const ink = places.ink
      const b = base.ink
      const moved = (part) => ({ minX: x(part.minX), maxX: x(part.maxX), minY: y(part.minY), maxY: y(part.maxY), count: part.count, cx: x(part.cx), cy: y(part.cy) })
      const off = (now, was) => !near(now.minX, was.minX, 1.5) || !near(now.maxX, was.maxX, 1.5) || !near(now.minY, was.minY, 1.5) || !near(now.maxY, was.maxY, 1.5)
        || !near(now.cx, was.cx, 1.5) || !near(now.cy, was.cy, 1.5)
      // The whole picture's box, then every page box's ink on its own: its box and its centroid (see inkFromShot).
      const whole = moved(ink)
      if (off({ ...whole, cx: b.cx, cy: b.cy }, b)) wrong.push(`ink ${JSON.stringify(whole)} vs ${JSON.stringify({ ...b, regions: undefined })}`)
      for (const [key, was] of Object.entries(b.regions ?? {})) {
        const part = ink.regions?.[key]
        if (!part) { wrong.push(`ink on ${key} missing (${JSON.stringify(was)})`); continue }
        if (off(moved(part), was)) wrong.push(`ink on ${key} ${JSON.stringify(moved(part))} vs ${JSON.stringify(was)}`)
      }
      for (const key of Object.keys(ink.regions ?? {})) if (!b.regions?.[key]) wrong.push(`ink on ${key} that the calm open did not show (${JSON.stringify(ink.regions[key])})`)
    }
    report(label, wrong.length === 0, wrong.join('; '))
  }

  // ---- A long typed note while the editor measures lines it had only estimated (scrolling through it): the
  // sheet's height changes, nothing placed on it moves.
  if (files.includes('Lang.famd')) {
    await treeOpen('Lang.famd')
    const beforeScroll = await settledPlaces('Lang.famd', 'Lang before scrolling')
    for (let step = 0; step < 3; step += 1) {
      await page.evaluate(() => { const view = document.querySelector('.paper-view'); if (view) view.scrollTop += 2500 })
      await sleep(700)
    }
    compare('Lang.famd: scrolling through the text moves no box, link or ink', 'Lang.famd', await settledPlaces('Lang.famd', 'Lang after scrolling'), beforeScroll)
    await treeOpen('Anfang.md')
    await sleep(1000)
  }

  // ---- Lagged opens.
  const sequences = [
    // Straight opens from the tree.
    async (next) => { await treeOpen(next) },
    // The heavy note is still loading when the next one opens.
    async (next) => { await treeOpen('Schwer.famd'); await sleep(60); await treeOpen(next) },
    async (next) => { await treeOpen('Blatt.pdf'); await sleep(150); await treeOpen(next) },
    async (next) => { await treeOpen('Lang.famd'); await sleep(0); await treeOpen('Schwer.famd'); await sleep(30); await treeOpen(next) },
    // Tabs, quickly.
    async (next) => { await tabOpen(next.endsWith('.pdf') ? next.replace(/\.pdf$/u, '') : headingOf[next]) },
  ]
  for (let round = firstRound; round < firstRound + rounds; round += 1) {
    const rate = [6, 10, 4][round % 3]
    for (const [index, sequence] of sequences.entries()) {
      for (const file of files) {
        await throttle(rate)
        await mainProcessLag(round % 2 === 0 ? 900 : 400)
        await page.evaluate(startJank)
        const label = `round ${round + 1} (cpu ×${rate}) ${['tree', 'after heavy', 'after PDF', 'after two', 'tab'][index]} → ${file}`
        const startedAt = await page.evaluate(() => { window.__openLagLog.length = 0; return performance.now() })
        await sequence(file)
        await waitOpen(file)
        await sleep(400)
        await page.evaluate(stopJank)
        await throttle(1)
        await mainProcessLag(0)
        await sleep(600)
        // Every frame from the clicks on: a box of this note that is shown sits where it settles.
        const frames = (await page.evaluate(() => window.__openLagLog)).filter((entry) => entry.t >= startedAt)
        const ids = idsOf[file]
        const settled = frames.at(-1)?.items ?? {}
        const jumps = []
        for (const frame of frames) {
          for (const id of ids) {
            let now = frame.items[id]
            let end = settled[id]
            if (!now || !end) continue
            if (!Array.isArray(end)) {
              // Fractions of the page, compared in px of the settled page box.
              const [width, height] = end.page
              const px = (item) => (Array.isArray(item) ? item : [item.at[0] * width, item.at[1] * height, item.at[2] * width].map((value) => Math.round(value * 10) / 10))
              now = px(now)
              end = px(end)
            }
            if (Math.abs(now[0] - end[0]) > 1 || Math.abs(now[1] - end[1]) > 1 || Math.abs(now[2] - end[2]) > 1) {
              jumps.push(`${Math.round(frame.t - startedAt)} ms ${id} ${JSON.stringify(now)} (settles at ${JSON.stringify(end)})`)
            }
          }
        }
        report(`${label}: no box shown off its place while opening (${frames.length} frames)`, jumps.length === 0, jumps.slice(0, 4).join('; '))
        compare(label, file, await settledPlaces(file, label))
      }
    }
  }
  await page.evaluate(stopJank)
  await throttle(1)
  await treeOpen('Anfang.md')
  await sleep(3000)
  await settlePacks()
  const after = await noteFiles()
  const afterText = Object.fromEntries(await Promise.all(Object.keys(after).map(async (file) => [file, await noteText(file)])))
  for (const [file, hash] of Object.entries(before)) {
    report(`${file} is byte-identical after the lagged opens`, after[file] === hash, after[file] ? `changed: ${whatChanged(beforeText[file], afterText[file])}` : 'missing')
  }
  for (const file of Object.keys(after)) if (!(file in before)) report(`no new note file ${file}`, false, 'written by opening')

  // ---- One real edit saves the basis the marks are shown with; from then on every open shows them alike.
  const { parseFamd: readFamd } = require('../electron/famd.cjs')
  const lacking = async (name) => {
    const payload = readFamd(await noteText(`${name}.famd`) ?? '').payload ?? {}
    return [...(payload.textFields ?? []), ...(payload.noteLinks ?? [])].filter((item) => item.aspect === undefined).map((item) => item.id)
  }
  for (const name of Object.keys(famdNotes)) {
    if (!(await lacking(name)).length) continue
    await treeOpen(`${name}.famd`)
    const shown = await settledPlaces(`${name}.famd`, `${name} before the edit`)
    await page.locator('.paper-view .cm-content').first().click({ position: { x: 20, y: 10 } })
    await page.keyboard.press('End')
    await page.keyboard.type('!')
    await page.keyboard.press('Backspace')
    await sleep(3000)
    // On the archive vault the edit reaches the file when the working copy is packed (after an idle pause).
    let missing = await lacking(name)
    for (let waited = 0; archivesMode && missing.length && waited < 25_000; waited += 1000) { await sleep(1000); missing = await lacking(name) }
    report(`${name}.famd: the first edit after opening saves the sheet basis of every box and link`, missing.length === 0, missing.join(', '))
    compare(`${name}.famd: saving the basis moves nothing`, `${name}.famd`, await settledPlaces(`${name}.famd`, `${name} after the edit`), shown)
    if (name === 'Lang') {
      savedBases = true
      baseline['Lang.famd'] = await settledPlaces('Lang.famd', 'Lang saved')
    }
    await treeOpen('Anfang.md')
    await sleep(1200)
  }
  if (savedBases && files.includes('Lang.famd')) {
    for (const turn of [1, 2]) {
      await throttle(6)
      await page.evaluate(startJank)
      await treeOpen('Schwer.famd')
      await sleep(60)
      await treeOpen('Lang.famd')
      await waitOpen('Lang.famd')
      await page.evaluate(stopJank)
      await throttle(1)
      compare(`Lang.famd reopened under lag (${turn}) after its basis was saved: every mark where it was`, 'Lang.famd', await settledPlaces('Lang.famd', `Lang reopen ${turn}`))
      await treeOpen('Anfang.md')
      await sleep(1000)
    }
  }
  report('no page errors', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 400))
} catch (error) {
  failure = error
}
try { await browser?.close() } catch {}
try { process.kill(-child.pid, 'SIGTERM') } catch {}
await sleep(500)
if (process.env.OPEN_LAG_KEEP) console.log(`kept ${temporary}`)
else fs.rmSync(temporary, { recursive: true, force: true })
if (failure) {
  console.error(failure instanceof Error ? failure.stack : failure)
  process.exit(1)
}
if (problems.length) {
  console.error(`open lag positions: ${problems.length} problem(s)`)
  process.exit(1)
}
console.log('open lag positions: ok')
process.exit(0)
