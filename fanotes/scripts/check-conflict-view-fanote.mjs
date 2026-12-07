// The sync conflict page for `.fanote` archives: previewOfVersion opens the archive and shows the same text, ink and
// PDF as for legacy files; a broken archive is 'damaged'; the title of an archive pair has no extension.
// Synthetic data only.
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

const root = fileURLToPath(new URL('..', import.meta.url))
const vite = await createServer({ root, logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom', optimizeDeps: { noDiscovery: true } })
try {
  const core = await vite.ssrLoadModule('/src/lib/fanote/index.ts')
  const famd = await vite.ssrLoadModule('/src/lib/famd.ts')
  const { previewOfVersion, changedLines } = await vite.ssrLoadModule('/src/lib/sync/conflictPreview.ts')
  const { groupConflicts, parseConflictCopyPath } = await vite.ssrLoadModule('/src/lib/sync/conflicts.ts')
  const encoder = new TextEncoder()
  const generator = { app: 'FaNotes', version: '2026.12.1', platform: 'linux' }
  const stamp = '2026-12-01T08:00:00.000Z'
  const stroke = (id, x) => ({ id, color: '#1f2937', baseWidth: 2.4, points: Array.from({ length: 6 }, (_, index) => ({ x: x + index * 0.01, y: 0.2 + index * 0.01, t: index, pressure: 0.5, pointerType: 'pen' })) })
  const ink = (strokes) => ({ schemaVersion: 1, title: 'Handschrift', paperStyle: 'dots', sourceWidth: 900, sourceHeight: 1273, sourceOriginX: 0, sourceOriginY: 0, strokes })
  const famdNote = async (text, strokes) => (await core.writeFanote({
    kind: 'famd', title: 'Physik', created: stamp, modified: stamp, generator,
    entries: { 'note.famd': encoder.encode(famd.serializeFamd(text, { ...famd.emptyFamdPayload(stamp), ink: ink(strokes) })) },
  })).bytes
  const markdownNote = async (text) => (await core.writeFanote({ kind: 'markdown', title: 'Text', created: stamp, modified: stamp, generator, entries: { 'note.md': encoder.encode(text) } })).bytes

  const original = await famdNote('# Physik\n\nErste Zeile\nGleich\n', [stroke('a', 0.1), stroke('b', 0.3)])
  const copy = await famdNote('# Physik\n\nZweite Zeile\nGleich\n', [stroke('c', 0.5)])
  const path = 'Schule/Physik.fanote'
  const left = previewOfVersion([{ path, bytes: original }])
  const right = previewOfVersion([{ path, bytes: copy }])
  assert.equal(left.kind, 'note')
  assert.equal(right.kind, 'note')
  assert.ok(left.lines.includes('Erste Zeile') && right.lines.includes('Zweite Zeile'), 'text of both versions')
  assert.equal(left.strokes, 2)
  assert.equal(right.strokes, 1)
  assert.ok(left.inkJson && right.inkJson && left.inkJson !== right.inkJson, 'both have ink, and it differs')
  assert.equal(left.size, original.byteLength, 'size is the archive size')
  const changed = changedLines(left.lines, right.lines)
  assert.ok(changed.left.has(left.lines.indexOf('Erste Zeile')) && changed.right.has(right.lines.indexOf('Zweite Zeile')), 'line diff marks the changed line')
  assert.ok(!changed.left.has(left.lines.indexOf('Gleich')), 'unchanged line is not marked')
  console.log('ok   famd archives: text, ink and line diff')

  const md = previewOfVersion([{ path: 'A.fanote', bytes: await markdownNote('# A\n\nhallo welt\n') }])
  assert.equal(md.kind, 'note')
  assert.deepEqual(md.lines, ['# A', '', 'hallo welt'])
  assert.equal(md.inkJson, null)
  console.log('ok   markdown archive')

  const pdf = encoder.encode('%PDF-1.4\n% x\n%%EOF\n')
  const pdfNote = (await core.writeFanote({ kind: 'pdf', title: 'P', created: stamp, modified: stamp, generator, entries: { 'document.pdf': pdf } })).bytes
  const pdfPreview = previewOfVersion([{ path: 'P.fanote', bytes: pdfNote }])
  assert.equal(pdfPreview.kind, 'pdf')
  assert.deepEqual([...pdfPreview.bytes], [...pdf])
  const onlyPreview = (await core.writeFanote({ kind: 'markdown', title: 'Q', created: stamp, modified: stamp, generator, entries: { 'preview.pdf': pdf } , preview: 'current' }).catch(() => null))
  if (onlyPreview) assert.ok(['pdf', 'note'].includes(previewOfVersion([{ path: 'Q.fanote', bytes: onlyPreview.bytes }]).kind))
  console.log('ok   PDF archive')

  const story = (await core.writeFanote({ kind: 'story', title: 'S', created: stamp, modified: stamp, generator, entries: { 'story.json': encoder.encode(JSON.stringify({ format: 'fanotes-story', title: 'Meine Geschichte', binder: [] })) } })).bytes
  assert.equal(previewOfVersion([{ path: 'S.fanote', bytes: story }]).kind, 'story')

  assert.equal(previewOfVersion([{ path, bytes: new Uint8Array([1, 2, 3, 4]) }]).kind, 'damaged', 'not an archive')
  const cut = original.slice(0, Math.floor(original.length / 2))
  assert.equal(previewOfVersion([{ path, bytes: cut }]).kind, 'damaged', 'truncated archive')
  const corrupt = original.slice()
  const at = new TextDecoder('latin1').decode(corrupt).indexOf('fanotes-famd')
  if (at > 0) { corrupt[at + 5] ^= 0xff; assert.equal(previewOfVersion([{ path, bytes: corrupt }]).kind, 'damaged', 'bad checksum') }
  assert.equal(previewOfVersion([{ path, bytes: null }]).kind, 'missing')
  console.log('ok   damaged and missing')

  const copyPath = 'Schule/Physik (Konflikt Laptop 2026-12-02 09-15).fanote'
  assert.equal(parseConflictCopyPath(copyPath)?.originalPath, path)
  const [group] = groupConflicts(new Set([path, copyPath]))
  assert.equal(group.title, 'Physik')
  assert.equal(group.path, path)
  assert.equal(group.originalMissing, false)
  console.log('ok   archive pair is grouped, titled without extension')
  console.log('check-conflict-view-fanote: ok')
} finally {
  await vite.close()
}
