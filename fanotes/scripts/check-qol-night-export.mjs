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
  assert.deepEqual(collectFolderNotePaths(tree, 'Mathe'), ['Mathe/Algebra/a.md', 'Mathe/b.md'])
  assert.deepEqual(collectFolderNotePaths(tree, 'Mathe/Algebra'), ['Mathe/Algebra/a.md'])
  assert.deepEqual(collectFolderNotePaths(tree, ''), ['Mathe/Algebra/a.md', 'Mathe/b.md', 'x.md'])
  assert.deepEqual(collectFolderNotePaths(tree, 'Nope'), [])
  assert.equal(folderZipEntryName('Mathe/Algebra/a.md', 'Mathe'), 'Algebra/a.md')
  assert.equal(folderZipEntryName('Mathe/Re:gel.md', 'Mathe'), 'Re gel.md')
  const bytes = await buildFolderZip([{ path: 'Mathe/a:b.md', content: 'eins' }, { path: 'Mathe/a?b.md', content: 'zwei' }, { path: 'Mathe/Sub/c.md', content: 'drei' }], 'Mathe')
  const { default: JSZip } = await import('jszip')
  const zip = await JSZip.loadAsync(bytes)
  assert.deepEqual(Object.keys(zip.files).filter((k) => !zip.files[k].dir).sort(), ['Mathe/Sub/c.md', 'Mathe/a b (2).md', 'Mathe/a b.md'], 'colliding cleaned names stay distinct')
  assert.equal(await zip.file('Mathe/a b.md').async('string'), 'eins')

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
  assert.match(app, /key\.toLowerCase\(\) === 'x'\) \{ event\.preventDefault\(\); if \(!exportOpenRef\.current && !isModalOpen\(\)\) openExportDialog\(\)/, 'Ctrl+Shift+X opens the export dialog')
  assert.match(app, /onExportFolder=\{isWeb \? undefined : exportFolderZip\}/)
  assert.match(read('src/components/FileTree.tsx'), /Ordner als ZIP exportieren/)
  assert.match(read('electron/main.cjs'), /landscape: payload\.landscape === true/)
  const dialog = read('src/components/NoteExportDialog.tsx')
  assert.match(dialog, /event\.key === 'Enter'/)
  assert.match(dialog, /Querformat/)
  console.log('check-qol-night-export: ok')
} finally {
  await server.close()
}
