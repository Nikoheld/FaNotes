// Night QoL round "export & print": safe file names, folder ZIP export, landscape pages, export shortcut and dialog wiring.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => readFileSync(join(root, file), 'utf8')
const server = await createServer({ appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  const { noteExportBaseName } = await server.ssrLoadModule('/src/lib/simpleLatex.ts')
  assert.equal(noteExportBaseName('Mathe: Ableitung / Regeln?'), 'Mathe Ableitung Regeln')
  assert.equal(noteExportBaseName('Ende...'), 'Ende', 'trailing dots are dropped (Windows strips them)')
  assert.equal(noteExportBaseName('NUL'), 'NUL (Notiz)', 'device names are not valid file names')
  assert.equal(noteExportBaseName('com1'), 'com1 (Notiz)')
  assert.equal(noteExportBaseName('Console'), 'Console')
  assert.equal(noteExportBaseName('  '), 'FaNotes')
  const long = noteExportBaseName('😀'.repeat(100))
  assert.equal([...long].length, 80)
  assert.ok(!/[\ud800-\udbff]$/u.test(long), 'no half surrogate pair at the cut')

  const { collectFolderNotePaths, folderZipEntryName, buildFolderZip } = await server.ssrLoadModule('/src/lib/noteExport/folderExport.ts')
  const f = (relativePath, children = []) => ({ name: relativePath.split('/').pop(), kind: 'folder', relativePath, children })
  const n = (relativePath) => ({ name: relativePath.split('/').pop(), kind: 'file', relativePath })
  const tree = [f('Mathe', [f('Mathe/Algebra', [n('Mathe/Algebra/a.md')]), n('Mathe/b.md'), n('Mathe/scan.pdf')]), n('x.md')]
  assert.deepEqual(collectFolderNotePaths(tree, 'Mathe'), ['Mathe/Algebra/a.md', 'Mathe/b.md', 'Mathe/scan.pdf'], 'PDF notes are part of the folder export')
  assert.deepEqual(collectFolderNotePaths([f('P', [n('P/s.pdf'), n('P/s.famd'), n('P/h.famd')])], 'P'), ['P/s.pdf', 'P/h.famd'], 'the .famd next to a PDF is its companion, not a note')
  assert.deepEqual(collectFolderNotePaths(tree, 'Mathe/Algebra'), ['Mathe/Algebra/a.md'])
  assert.deepEqual(collectFolderNotePaths(tree, ''), ['Mathe/Algebra/a.md', 'Mathe/b.md', 'Mathe/scan.pdf', 'x.md'])
  assert.deepEqual(collectFolderNotePaths(tree, 'Nope'), [])
  assert.equal(folderZipEntryName('Mathe/Algebra/a.md', 'Mathe'), 'Algebra/a.md')
  assert.equal(folderZipEntryName('Mathe/Re:gel.md', 'Mathe'), 'Re gel.md')
  assert.equal(folderZipEntryName('Mathe/Scan: 1.pdf', 'Mathe'), 'Scan 1.pdf')
  assert.equal(folderZipEntryName('Mathe/h.famd', 'Mathe'), 'h.md')
  const bytes = await buildFolderZip([{ path: 'Mathe/a:b.md', content: 'eins' }, { path: 'Mathe/a?b.md', content: 'zwei' }, { path: 'Mathe/Sub/c.md', content: 'drei' }], 'Mathe')
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(bytes)
  assert.deepEqual(Object.keys(zip.files).filter((k) => !zip.files[k].dir).sort(), ['Mathe/Sub/c.md', 'Mathe/a b (2).md', 'Mathe/a b.md'], 'colliding cleaned names stay distinct')
  assert.equal(await zip.file('Mathe/a b.md').async('string'), 'eins')

  // EX2/EX4: pictures bundled once (shared between notes), links relative to the note inside the ZIP, PDF notes as PDF.
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])
  const png2 = Uint8Array.from([...png.slice(0, 20), 0, 0, 0, 2, ...png.slice(24)])
  const vault = new Map([['pic.png', png], ['Mathe/a.png', png], ['Mathe/Sub/other.png', png2]])
  const { createVaultImageResolver } = await server.ssrLoadModule('/src/lib/noteExport/prepare.ts')
  const withPics = await buildFolderZip([
    { path: 'Mathe/top.md', content: 'Bild ![x](a.png) und ![d](data:image/png;base64,AAAA) ![m](missing.png)' },
    { path: 'Mathe/Sub/deep.md', content: '![s](pic.png)\n\n![t](<other.png>)' },
    { path: 'Mathe/scan.pdf', bytes: Uint8Array.from([0x25, 0x50, 0x44, 0x46]) },
  ], 'Mathe', (notePath) => createVaultImageResolver(notePath, async (rel) => { const hit = vault.get(rel); if (!hit) throw new Error('missing'); return hit }))
  const zip2 = await JSZip.loadAsync(withPics)
  const names2 = Object.keys(zip2.files).filter((k) => !zip2.files[k].dir).sort()
  assert.deepEqual(names2, ['Mathe/Sub/deep.md', 'Mathe/images/bild-1.png', 'Mathe/images/bild-2.png', 'Mathe/scan.pdf', 'Mathe/top.md'].sort(), 'two distinct pictures, the shared one stored once')
  assert.equal(await zip2.file('Mathe/top.md').async('string'), 'Bild ![x](images/bild-1.png) und ![d](data:image/png;base64,AAAA) ![m](missing.png)')
  assert.equal(await zip2.file('Mathe/Sub/deep.md').async('string'), '![s](../images/bild-1.png)\n\n![t](../images/bild-2.png)')
  assert.equal(Buffer.from(await zip2.file('Mathe/scan.pdf').async('uint8array')).toString('latin1'), '%PDF', 'PDF notes keep their bytes')

  const { normalizeNoteExportOptions, DEFAULT_NOTE_EXPORT_OPTIONS } = await server.ssrLoadModule('/src/lib/noteExport/types.ts')
  assert.equal(normalizeNoteExportOptions(null).landscape, false)
  assert.equal(normalizeNoteExportOptions({ landscape: true }).landscape, true)
  assert.equal(normalizeNoteExportOptions({ landscape: 'yes' }).landscape, false)
  const { printSettings } = await server.ssrLoadModule('/src/lib/noteExport/html.ts')
  const portrait = printSettings(DEFAULT_NOTE_EXPORT_OPTIONS)
  const land = printSettings({ ...DEFAULT_NOTE_EXPORT_OPTIONS, landscape: true })
  assert.deepEqual([portrait.widthMm, portrait.heightMm, portrait.landscape], [210, 297, false])
  assert.deepEqual([land.widthMm, land.heightMm, land.landscape], [297, 210, true])

  const { noteToDocx } = await server.ssrLoadModule('/src/lib/noteExport/docx.ts')
  const docx = await JSZip.loadAsync(await noteToDocx({ markdown: '# Titel\n\nText', title: 'T' }, { ...DEFAULT_NOTE_EXPORT_OPTIONS, format: 'docx', landscape: true }))
  const xml = await docx.file('word/document.xml').async('string')
  assert.match(xml, /<w:pgSz w:w="16838" w:h="11906" w:orient="landscape"\/>/, 'A4 landscape page in Word')
  const portraitXml = await (await JSZip.loadAsync(await noteToDocx({ markdown: 'Text', title: 'T' }, { ...DEFAULT_NOTE_EXPORT_OPTIONS, format: 'docx' }))).file('word/document.xml').async('string')
  assert.match(portraitXml, /<w:pgSz w:w="11906" w:h="16838"\/>/)

  // wiring
  const app = read('src/App.tsx')
  assert.match(app, /(?:key\.toLowerCase\(\)|letterKey) === 'x'\) \{ event\.preventDefault\(\); if \(!exportOpenRef\.current && !isModalOpen\(\)\) openExportDialog\(\)/, 'Ctrl+Shift+X opens the export dialog')
  assert.match(app, /onExportFolder=\{isWeb \? undefined : exportFolderZip\}/)
  assert.match(read('src/components/FileTree.tsx'), /Ordner als ZIP exportieren/)
  assert.match(read('electron/main.cjs'), /landscape: payload\.landscape === true/)
  // EX1: the dialog is pinned to its note and blocks tab/history switching; EX3: open notes come from pending edits.
  assert.match(app, /useState<\{ kind: NoteExportKind; title: string; path: string \} \| null>/)
  assert.match(app, /const notePath = exportDialog\?\.path \?\? activePathRef\.current/)
  assert.match(app, /if \(!exportOpenRef\.current\) cycleTabs\(/)
  assert.match(app, /if \(!exportOpenRef\.current\) void navigateHistory\(event\.button === 3/)
  assert.match(app, /tabsRef\.current\.some\(\(tab\) => tab\.path === path\) \? noteContentFlushed\(path\) : null/)
  const dialog = read('src/components/NoteExportDialog.tsx')
  assert.match(dialog, /event\.key === 'Enter'/)
  assert.match(dialog, /Querformat/)
  console.log('check-qol-night-export: ok')
} finally {
  await server.close()
}
