// Bug hunt 1 regression checks (desktop): wiki links for titles with "#", intraword "_" in exported text, the trash
// undo (all or nothing, expiry, side pages and colours, no truncated files), PDF/prose name groups sharing one .famd,
// stored zip entries, and the wiring of the renderer fixes (picture drop, pins, ink keys, undo of a selection).
// Part 1 runs without a window. Part 2 starts the real app under Xvfb and checks that the default menu no longer
// zooms the page behind the persisted UI zoom; it runs only with FANOTES_BUGHUNT_DESKTOP=1 after `vite build`
// (needs xvfb-run and playwright-core, PLAYWRIGHT_CORE). Everything is synthetic, in a temp dir.
import './lib/test-run.cjs'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const results = []
const test = async (name, body) => {
  try { await body(); results.push(['PASS', name]) } catch (error) { results.push(['FAIL', name, error]) }
}

const vite = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, hmr: false } })
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'bughunt-1-'))
try {
  await test('E1 wiki link: "#" in a title never points at another note', async () => {
    const { wikiLinkForNote } = await vite.ssrLoadModule('/src/lib/noteQoL.ts')
    assert.equal(wikiLinkForNote('Fach/C# Grundlagen.md'), '[[C Grundlagen]]')
    assert.equal(wikiLinkForNote('Mechanik.md'), '[[Mechanik]]')
    assert.equal(wikiLinkForNote('#.md'), '[[Notiz]]')
  })

  await test('X1 export text: "_" inside a word is not emphasis', async () => {
    const { inlineRuns } = await vite.ssrLoadModule('/src/lib/noteExport/textLayout.ts')
    const plain = inlineRuns('my_var_name and snake_case_word')
    assert.equal(plain.map((run) => run.text).join(''), 'my_var_name and snake_case_word')
    assert.ok(plain.every((run) => !run.italic), 'no italic run')
    const real = inlineRuns('a _word_ here, __bold__ and my_var_name')
    assert.deepEqual(real.filter((run) => run.italic).map((run) => run.text), ['word'])
    assert.deepEqual(real.filter((run) => run.bold).map((run) => run.text), ['bold'])
    assert.ok(inlineRuns('x *in*side').some((run) => run.italic && run.text === 'in'), '"*" keeps working intraword')
  })

  const undo = require(path.join(root, 'electron', 'trash-undo.cjs'))
  const makeVault = (name) => {
    const vault = path.join(tmp, name)
    fs.mkdirSync(vault, { recursive: true })
    return { vault, base: path.join(tmp, `${name}-undo`), locate: async (rel) => path.join(vault, rel) }
  }

  await test('F1/F2 undo is all or nothing and keeps the snapshot for a retry', async () => {
    const { vault, base, locate } = makeVault('f1')
    fs.writeFileSync(path.join(vault, 'Notiz.md'), 'old')
    fs.writeFileSync(path.join(vault, 'Notiz.famd'), 'old ink')
    const token = await undo.snapshot(base, [
      { relativePath: 'Notiz.md', absolutePath: path.join(vault, 'Notiz.md') },
      { relativePath: 'Notiz.famd', absolutePath: path.join(vault, 'Notiz.famd') },
    ])
    fs.rmSync(path.join(vault, 'Notiz.md'))
    fs.rmSync(path.join(vault, 'Notiz.famd'))
    fs.writeFileSync(path.join(vault, 'Notiz.md'), 'new note')
    await assert.rejects(undo.restore(base, token, locate), /existiert bereits/u)
    assert.ok(!fs.existsSync(path.join(vault, 'Notiz.famd')), 'the old ink must not attach to the new note')
    assert.equal(fs.readFileSync(path.join(vault, 'Notiz.md'), 'utf8'), 'new note')
    assert.ok(fs.existsSync(path.join(base, token, 'manifest.json')), 'snapshot kept after a refusal')
    fs.renameSync(path.join(vault, 'Notiz.md'), path.join(vault, 'Notiz neu.md'))
    assert.deepEqual(await undo.restore(base, token, locate), ['Notiz.md', 'Notiz.famd'])
    assert.equal(fs.readFileSync(path.join(vault, 'Notiz.famd'), 'utf8'), 'old ink')
    assert.deepEqual(fs.readdirSync(vault).filter((name) => name.includes('restoring')), [], 'no temporary files')
  })

  await test('S1/F6 undo expires after an hour and purgeOld runs at startup', async () => {
    const { vault, base, locate } = makeVault('s1')
    fs.writeFileSync(path.join(vault, 'a.md'), 'a')
    const token = await undo.snapshot(base, [{ relativePath: 'a.md', absolutePath: path.join(vault, 'a.md') }])
    fs.rmSync(path.join(vault, 'a.md'))
    await assert.rejects(undo.restore(base, token, locate, null, Date.now() + 2 * undo.KEEP_MS), /nicht mehr möglich/u)
    assert.ok(!fs.existsSync(path.join(base, token)), 'expired snapshot removed')
    assert.ok(!fs.existsSync(path.join(vault, 'a.md')))
    assert.match(read('electron/main.cjs'), /void trashUndo\.purgeOld\(trashUndoDir\(\)\)/u)
  })

  await test('F4/F5 a failed copy leaves no truncated file and rolls back', async () => {
    const { vault, base, locate } = makeVault('f4')
    fs.writeFileSync(path.join(vault, 'a.md'), 'a')
    fs.writeFileSync(path.join(vault, 'b.md'), 'b')
    const token = await undo.snapshot(base, [
      { relativePath: 'a.md', absolutePath: path.join(vault, 'a.md') },
      { relativePath: 'b.md', absolutePath: path.join(vault, 'b.md') },
    ])
    fs.rmSync(path.join(vault, 'a.md'))
    fs.rmSync(path.join(vault, 'b.md'))
    fs.rmSync(path.join(base, token, 'files', '1')) // the second copy cannot be read
    await assert.rejects(undo.restore(base, token, locate))
    assert.deepEqual(fs.readdirSync(vault), [], 'nothing half restored')
    assert.ok(fs.existsSync(path.join(base, token, 'manifest.json')))
  })

  await test('S2 undo brings back side pages and colours (meta), never over existing side pages', async () => {
    const { vault, base, locate } = makeVault('s2')
    fs.mkdirSync(path.join(vault, '.fanotes', 'pdf-side'), { recursive: true })
    fs.writeFileSync(path.join(vault, 'Buch.pdf'), '%PDF')
    fs.writeFileSync(path.join(vault, '.fanotes', 'pdf-side', 'Buch.pdf.famd'), 'side')
    const meta = { fileColors: [['Buch.pdf', '#ff0000']], folderColors: [] }
    const items = () => [
      { relativePath: 'Buch.pdf', absolutePath: path.join(vault, 'Buch.pdf') },
      { relativePath: '.fanotes/pdf-side/Buch.pdf.famd', absolutePath: path.join(vault, '.fanotes', 'pdf-side', 'Buch.pdf.famd'), internal: true },
    ]
    const token = await undo.snapshot(base, items(), meta)
    fs.rmSync(path.join(vault, 'Buch.pdf'))
    fs.rmSync(path.join(vault, '.fanotes', 'pdf-side', 'Buch.pdf.famd'))
    let received = null
    const restored = await undo.restore(base, token, locate, async (got, paths) => { received = { got, paths } })
    assert.deepEqual(restored, ['Buch.pdf'], 'internal entries are not reported')
    assert.equal(fs.readFileSync(path.join(vault, '.fanotes', 'pdf-side', 'Buch.pdf.famd'), 'utf8'), 'side')
    assert.deepEqual(received, { got: meta, paths: ['Buch.pdf'] })
    // An occupied side page is skipped, the note itself is still restored.
    const second = await undo.snapshot(base, items(), meta)
    fs.rmSync(path.join(vault, 'Buch.pdf'))
    fs.writeFileSync(path.join(vault, '.fanotes', 'pdf-side', 'Buch.pdf.famd'), 'newer')
    assert.deepEqual(await undo.restore(base, second, locate), ['Buch.pdf'])
    assert.equal(fs.readFileSync(path.join(vault, '.fanotes', 'pdf-side', 'Buch.pdf.famd'), 'utf8'), 'newer')
    const main = read('electron/main.cjs')
    assert.match(main, /pdfSideTarget\(root, trashedRelativePath, !trashedInfo\.isDirectory\(\)\)[\s\S]{0,300}internal: true/u)
    assert.match(main, /undoMeta/u)
    assert.match(main, /await bring\(mutateFileColors, meta\?\.fileColors\)/u)
  })

  await test('F3 a PDF never takes a name whose .famd a prose note or PDF already uses', async () => {
    const { stemGroupTaken } = require(path.join(root, 'electron', 'note-companions.cjs'))
    const occupied = (...names) => new Set(names.map((name) => name.toLocaleLowerCase('de-DE')))
    assert.equal(stemGroupTaken('Name.pdf', occupied('Name.md')), true)
    assert.equal(stemGroupTaken('Name.pdf', occupied('Name.markdown')), true)
    assert.equal(stemGroupTaken('Name.md', occupied('Name.pdf')), true)
    assert.equal(stemGroupTaken('Name.md', occupied('Name.famd')), true)
    assert.equal(stemGroupTaken('Name.pdf', occupied('Other.md', 'Name 2.md')), false)
    assert.equal(stemGroupTaken('Name.txt', occupied('Name.md')), false)
    const main = read('electron/main.cjs')
    // The office conversion checks its names through office-pdf-names.cjs (legacyOfficePdfNameTaken), which also calls stemGroupTaken.
    assert.equal((main.match(/stemGroupTaken\(candidate, occupied\)/gu) ?? []).length, 3, 'PDF note, book, availableName')
    assert.match(main, /legacyOfficePdfNameTaken\(candidate, occupied, stemGroupTaken/u, 'office')
    const officeNames = read('electron/office-pdf-names.cjs')
    assert.match(officeNames, /stemGroupTaken\(candidate, occupied\)/u, 'office helper')
    assert.match(main, /availableName\(parentTarget, desiredName, null, \{ sharedStem: true \}\)/u, 'dropped text/office files')
  })

  await test('F7 stored zip entries must declare matching sizes', async () => {
    const JSZip = require('jszip')
    const { readZip } = require(path.join(root, 'electron', 'office-zip.cjs'))
    const zip = new JSZip()
    zip.file('word/document.xml', 'x'.repeat(200), { compression: 'STORE' })
    const good = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' })
    assert.equal(readZip(good).read('word/document.xml').length, 200)
    const bad = Buffer.from(good)
    for (let at = 0; at < bad.length - 4; at += 1) if (bad.readUInt32LE(at) === 0x02014b50) bad.writeUInt32LE(5, at + 24)
    assert.throws(() => readZip(bad), /beschädigt/u)
  })

  await test('renderer wiring: picture drop, pins, ink keys, selection after undo', async () => {
    const app = read('src/App.tsx')
    assert.match(app, /allImages\.slice\(10\)\.map/u, 'E2: pictures over the limit are reported')
    assert.match(app, /renderedActivePathRef\.current !== created\.relativePath \|\| activePathRef\.current !== created\.relativePath\) throw/u, 'E3/T4')
    assert.match(app, /if \(singlePictureNote\) toast/u, 'T1: no early return that skips the failure toast')
    assert.doesNotMatch(app, /imageNotes\.length === 1\) \{\s*toast\([^\n]*\n\s*return\s*\n/u)
    assert.match(app, /updatePinnedNotes\(\(current\) => current\.filter\(\(entry\) => entry !== path && !entry\.startsWith/u, 'T2')
    const board = read('src/components/DrawingBoard.tsx')
    assert.match(board, /\(range\|color\|checkbox\|radio\|button\|submit\|reset\|file\|image\)/u, 'I1')
    assert.match(board, /=== 'y'\) && typing\) \{\s*\/\/ A text field/u, 'I2')
    assert.match(board, /onChange=\{\(event\) => choosePenColor\(event\.target\.value, false\)\}/u, 'I3')
    assert.match(board, /rememberRecentColorRef\.current\(element\.value\)/u, 'I3')
    const restored = board.slice(board.indexOf('replaceLiveInk: (ink, seen) =>'), board.indexOf('historyDepth: () => (ink'))
    assert.match(restored, /pushInkUndoStep\(undoRef\.current, snapshotStrokes\(now\)\)\s+endInkRedo\(\)/u, 'a restored version is new work: an inserted note taken back before stays out')
    assert.equal((board.match(/selectedStrokeIndexesRef\.current = \[\]\n\s+selectionOriginRef\.current = null\n\s+selectionMovedRef\.current = false\n\s+setSelectionRect\(null\)\n\s+setTokens\(\[\]\)/gu) ?? []).length, 1, 'I4: a restored version drops the selection')
    assert.equal((board.match(/const kept = selectionThroughStep\((?:previous|next)\)[\s\S]{0,1600}?selectedStrokeIndexesRef\.current = kept \?\? \[\]\n/gu) ?? []).length, 2, 'I4: undo and redo keep it only for the same strokes, else they drop it')
    assert.match(read('electron/shell-accelerators.cjs'), /resetzoom\|zoomin\|zoomout/u, 'S3')
  })
} finally {
  await vite.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}

for (const [status, name, error] of results) console.log(`${status} ${name}${error ? ` -> ${String(error.stack ?? error).split('\n').slice(0, 4).join(' | ')}` : ''}`)
const failed = results.filter(([status]) => status === 'FAIL').length
if (failed) { console.log(`bughunt 1: ${failed} failed`); process.exit(1) }
console.log('bughunt 1: unit and wiring checks passed')

// ---- Part 2: the real app -----------------------------------------------------------------------------------------
const { createProfile, electronBinary, sleep, until } = await import('./lib/desktop-flow.mjs')
const { spawn } = await import('node:child_process')
if (process.env.FANOTES_BUGHUNT_DESKTOP !== '1' || !fs.existsSync(path.join(root, 'dist', 'index.html')) || !fs.existsSync(electronBinary)) {
  console.log('bughunt 1: desktop part skipped (set FANOTES_BUGHUNT_DESKTOP=1, run vite build, and provide xvfb-run)')
  process.exit(process.env.FANOTES_BUGHUNT_DESKTOP === '1' ? 77 : 0) // asked for and not run: skipped
}
// A test hook loaded into the main process (-r): once the app window has loaded, it opens a plain page in a second
// window (the app's own page already claims Ctrl+Plus/Minus/0 in the renderer, which would hide the menu) and sends
// real keyboard input events (Ctrl+-, Ctrl+Shift+=, Ctrl+0) through the browser side, where the default menu
// accelerators live, then records that window's zoom.
const profile = createProfile('bughunt-1-app-')
const resultFile = path.join(profile.temporary, 'zoom.json')
const hook = path.join(profile.temporary, 'zoom-hook.cjs')
fs.writeFileSync(hook, `
const { app, BrowserWindow } = require('electron')
const fs = require('node:fs')
app.on('web-contents-created', (_event, contents) => {
  contents.on('did-finish-load', async () => {
    if (!/index\\.html/u.test(contents.getURL()) || globalThis.__zoomDone) return
    globalThis.__zoomDone = true
    await new Promise((resolve) => setTimeout(resolve, 2000))
    const probe = new BrowserWindow({ width: 500, height: 300, show: true })
    await probe.loadURL('data:text/html,<body>probe</body>')
    probe.focus()
    const target = probe.webContents
    const steps = []
    const press = async (keyCode, modifiers) => {
      for (const type of ['keyDown', 'char', 'keyUp']) target.sendInputEvent({ type, keyCode, modifiers })
      await new Promise((resolve) => setTimeout(resolve, 400))
      steps.push([keyCode, target.getZoomFactor()])
    }
    const before = target.getZoomFactor()
    await press('-', ['control'])
    await press('=', ['control', 'shift'])
    await press('0', ['control'])
    await press('-', ['control'])
    fs.writeFileSync(${JSON.stringify(resultFile)}, JSON.stringify({ before, after: target.getZoomFactor(), steps }))
  })
})
`)
fs.writeFileSync(path.join(profile.vault, 'Alpha.md'), '# Alpha\n\nText\n')
const child = spawn('xvfb-run', ['-a', '-s', '-screen 0 1440x1000x24', electronBinary, '-r', path.join(root, 'scripts', 'electron-test-stub.cjs'), '-r', hook, root, '--no-sandbox'], {
  env: { ...process.env, HOME: profile.home, XDG_CONFIG_HOME: profile.configHome, XDG_RUNTIME_DIR: profile.runtime, FANOTES_TEST_DIALOGS: profile.dialogs },
  stdio: 'ignore',
  detached: true,
})
let code = 0
try {
  const result = JSON.parse(await until(() => (fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf8') : null), 'zoom result from the app', 90_000))
  assert.equal(result.before, 1)
  assert.equal(result.after, 1, `the default menu zoom accelerators must not change the page zoom (got ${result.after})`)
  console.log('PASS S3 default menu zoom accelerators (Ctrl+-, Ctrl+Shift+=, Ctrl+0) leave the page zoom alone', JSON.stringify(result.steps))
} catch (error) {
  console.log('FAIL desktop part ->', String(error?.stack ?? error).split('\n').slice(0, 4).join(' | '))
  code = 1
} finally {
  try { process.kill(-child.pid, 'SIGTERM') } catch { /* gone */ }
  await sleep(800)
  profile.dispose()
}
process.exit(code)
