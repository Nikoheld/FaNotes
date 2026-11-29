// Final pre-release hunt, Electron main process: FS3 (undo of a trashed linked folder keeps its mapping), FF2 (Office
// import bound to the vault), FU3 (Windows launcher quoting), FI1 (one placed-content helper), FI3 (pdfium retry code).
// Synthetic data in a temp dir only. (FX1 lives in check-office-to-pdf.mjs, FU2 in check-share-protocol.mjs.)
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const main = read('electron/main.cjs')
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'final-main-'))
let passed = 0
const test = async (name, body) => { await body(); passed += 1; console.log(`PASS ${name}`) }

try {
  await test('FS3 undo of a trashed linked folder brings the link (folder-location mapping) back', async () => {
    const folderLocations = require('../electron/folder-locations.cjs')
    const trashUndo = require('../electron/trash-undo.cjs')
    const vault = path.join(tmp, 'vault'); const external = path.join(tmp, 'external', 'Physik')
    fs.mkdirSync(vault, { recursive: true }); fs.mkdirSync(external, { recursive: true })
    fs.writeFileSync(path.join(external, 'a.md'), 'linked note')
    fs.mkdirSync(path.join(vault, 'Physik')) // the placeholder folder a linked folder has in the vault (this is what gets trashed)
    let map = { Physik: [external] }
    // What trashEntry stores before it forgets the mapping.
    const saved = folderLocations.entriesWithin(map, 'Physik')
    assert.deepEqual(saved, [['Physik', [external]]])
    const token = await trashUndo.snapshot(path.join(tmp, 'undo'), [{ relativePath: 'Physik', absolutePath: path.join(vault, 'Physik') }], { folderLocations: saved })
    fs.rmSync(path.join(vault, 'Physik'), { recursive: true }) // the OS trash took the placeholder
    map = folderLocations.forgetMap(map, 'Physik')
    assert.deepEqual(map, {})
    const locate = async (relative) => (await folderLocations.resolveLocated({ vault, logical: relative, map, allowMissing: true }))?.target ?? path.join(vault, relative)
    let rolledBack = false
    const restored = await trashUndo.restore(path.join(tmp, 'undo'), token, locate, null, Date.now(), async (meta) => {
      const next = folderLocations.restoreEntries(map, 'Physik', meta.folderLocations)
      assert.notEqual(next, map)
      const before = map
      map = next
      return () => { map = before; rolledBack = true }
    })
    assert.deepEqual(restored, ['Physik'])
    assert.equal(rolledBack, false)
    assert.equal(fs.readFileSync(path.join(external, 'a.md'), 'utf8'), 'linked note', 'the external content was never touched')
    assert.equal(fs.statSync(path.join(vault, 'Physik')).isDirectory(), true, 'placeholder folder is back')
    assert.deepEqual(map, { Physik: [external] })
    // A failed restore (the target exists again) rolls the mapping back.
    const second = await trashUndo.snapshot(path.join(tmp, 'undo'), [{ relativePath: 'Physik', absolutePath: path.join(vault, 'Physik') }], { folderLocations: saved })
    map = {}
    await assert.rejects(trashUndo.restore(path.join(tmp, 'undo'), second, locate, null, Date.now(), async (meta) => {
      const before = map
      map = folderLocations.restoreEntries(map, 'Physik', meta.folderLocations)
      return () => { map = before; rolledBack = true }
    }), /existiert bereits/u)
    assert.equal(rolledBack, true)
    assert.deepEqual(map, {})
    // restoreEntries never replaces a mapping made meanwhile and ignores junk and foreign keys.
    const meanwhile = { Physik: ['/other'] }
    assert.equal(folderLocations.restoreEntries(meanwhile, 'Physik', saved), meanwhile)
    assert.deepEqual(folderLocations.restoreEntries({}, 'Physik', [['Chemie', [external]], ['Physik/Optik', ['relative']], 'x', ['Physik/Optik', ['/abs/optik']]]), { 'Physik/Optik': ['/abs/optik'] })
    assert.match(main, /undoMeta\.folderLocations = folderLocations\.entriesWithin\(folderLocationMap\(root\), trashedRelativePath\)/u)
    assert.match(main, /folderLocations\.restoreEntries\(next, key,/u)
  })

  await test('FF2 the Office import and the PDF it writes are bound to the vault it started in', async () => {
    const block = main.slice(main.indexOf('async function writeOfficePdf('), main.indexOf('handle(IPC.importOfficeDocument'))
    assert.match(block, /const writeContext = \{ vaultPath: currentVaultPath, vaultGeneration: currentVaultGeneration \}/u)
    assert.match(block, /writeOfficePdf\(relativePath, format, converted\.pdf, writeContext\)/u)
    // Checked before resolving the folder, before the write, and again before the companion / source link.
    assert.ok((block.match(/assertVaultWriteContext\(/gu) ?? []).length >= 5)
    assert.match(block, /queueFileWrite\(absolutePath, async \(\) => \{\s*assertVaultWriteContext\(context\.vaultPath, context\.vaultGeneration\)/u)
  })

  await test('FU3 the Windows launcher quotes arguments by the CommandLineToArgvW rules (same as the helpers)', async () => {
    const { WINDOWS_LAUNCHER } = require('../electron/updater.cjs')
    const updaterSource = read('electron/updater.cjs')
    // Run the quoting expressions as written in the PowerShell source (.NET and JS agree on these patterns).
    const expression = (text) => {
      const match = /\(\(\S+? -replace '([^']+)', '([^']+)'\) -replace '([^']+)', '([^']+)'\)/u.exec(text)
      assert.ok(match, 'quoting expression found')
      return (value) => '"' + value.replace(new RegExp(match[1], 'gu'), match[2]).replace(new RegExp(match[3], 'u'), match[4].replace(/\$1\$1/u, '$1$1')) + '"'
    }
    const launcherQuote = expression(WINDOWS_LAUNCHER.split('\n').find((line) => line.startsWith('$quoted = ')))
    const helperQuote = expression(updaterSource.split('\n').find((line) => line.includes("ForEach-Object { '\"' + ((")))
    // CommandLineToArgvW (the rules the child's CRT applies).
    const parse = (line) => {
      const args = []; let current = ''; let started = false; let quoted = false
      for (let index = 0; index < line.length; index += 1) {
        let slashes = 0
        while (line[index] === '\\') { slashes += 1; index += 1 }
        if (line[index] === '"') {
          current += '\\'.repeat(Math.floor(slashes / 2)); started = true
          if (slashes % 2) current += '"'
          else quoted = !quoted
        } else {
          current += '\\'.repeat(slashes)
          if (slashes) started = true
          if (index >= line.length) break
          if (/\s/u.test(line[index]) && !quoted) { if (started) { args.push(current); current = ''; started = false } } else { current += line[index]; started = true }
        }
      }
      if (started) args.push(current)
      return args
    }
    const samples = ['--use-gl=angle', 'a b', 'C:\\Program Files\\FaNotes\\', 'say "hi"', 'ends with slashes\\\\', 'quote\\"after slash', '--user-data-dir=C:\\Users\\me\\My Data\\', '']
    for (const [name, quote] of [['launcher', launcherQuote], ['helper', helperQuote]]) {
      assert.deepEqual(parse(samples.map(quote).join(' ')), samples, `${name} round trip`)
    }
  })

  await test('FI1 main and the renderer decide "placed content" with one helper', async () => {
    const { payloadHoldsPlacedText, annotationsHaveContent } = await import('../electron/noteAnnotation.mjs')
    assert.equal(payloadHoldsPlacedText({ annotations: [{ kind: 'terms', list: [] }] }), false, 'an empty word bank is not content')
    assert.equal(payloadHoldsPlacedText({ annotations: [{ kind: 'terms', list: ['x'] }] }), true)
    assert.equal(payloadHoldsPlacedText({ textFields: [{ text: '  ' }] }), false)
    assert.equal(payloadHoldsPlacedText({ textFields: [{ text: 'hi' }] }), true)
    assert.equal(annotationsHaveContent([{ kind: 'terms', list: [] }]), false)
    assert.match(main, /payloadHoldsPlacedText\(payload\)/u)
    assert.doesNotMatch(main, /payload\.annotations\.length > 0/u)
    assert.match(read('src/lib/famd.ts'), /textFieldsHaveText = \(payload: FamdPayload \| null\) => payloadHoldsPlacedText\(payload\)/u)
  })

  await test('FI3 the pdfium retry keys on the sidecar error code, not on text', async () => {
    const { isPdfiumNotOpen } = require('../electron/pdfium.cjs')
    assert.equal(isPdfiumNotOpen(Object.assign(new Error('whatever'), { pdfiumCode: 'not_open' })), true)
    assert.equal(isPdfiumNotOpen(Object.assign(new Error('Das PDF ist nicht geöffnet.'), { pdfiumCode: 'open' })), false)
    assert.equal(isPdfiumNotOpen(new Error('Die PDF-Datei konnte nicht geöffnet werden: kaputt')), false, 'a real open failure is not retried')
    assert.equal(isPdfiumNotOpen(new Error('Das PDF ist nicht geöffnet.')), true, 'sidecar without codes')
    const rust = fs.readFileSync(path.join(root, '..', 'crates/fanotes-pdf/src/bin/fanotes-pdfium.rs'), 'utf8')
    assert.match(rust, /return Err\(Error::NotOpen\)/u)
    assert.match(rust, /"code": error\.code\(\)/u)
    assert.match(fs.readFileSync(path.join(root, '..', 'crates/fanotes-pdf/src/lib.rs'), 'utf8'), /Error::NotOpen => "not_open"/u)
  })
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
console.log(`final main: ${passed} checks passed`)
