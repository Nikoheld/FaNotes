// A deliberately unfiltered host: the share must enforce the table even if a reader returns the whole companion.
import { FAMD_OUTCOMES } from '../../electron/famdOwner.mjs'

export async function checkPdfOwner({ share, shareFiles, vite, origin, stroke, ok }) {
  const { readSharedNotePage } = await vite.ssrLoadModule('/src/lib/collab/sharedNotePage.ts')
  const path = 'Mathe/Blatt.pdf'
  const note = 'Mathe/Blatt.md'
  const previous = window.fanotes
  const box = { id: 'tf-1', page: 1, x: 0.4, y: 0.3, width: 0.3, fontSize: 16, text: 'Private box', updatedAt: 1 }
  const ink = { drawingJson: JSON.stringify({ schemaVersion: 1, sourceWidth: 900, sourceHeight: 1200, strokes: [stroke(0.1, 0.2)] }) }
  let outcome = null
  let reads = 0
  const write = async () => { throw new Error('unexpected vault write') }
  window.fanotes = {
    ...previous, shareSource: async (readPath) => ({ source: 'file', readPath }),
    famdOwner: async (file) => outcome && ({ outcome, withFamd: FAMD_OUTCOMES[outcome][file === path ? 'pdf' : 'note'].share === 'with-famd' }),
    readFile: async () => { reads++; return 'Private text' },
    readNoteCompanion: async () => { reads++; return { ink, textFields: [box] } },
    readFamdInk: async () => { reads++; return ink },
    readPdfSidePages: async () => null, saveDrawing: write, writeNoteTextFields: write,
  }
  const bare = (entry) => entry?.type === 'pdf' && entry.file?.hash && !entry.content && !entry.ink && !entry.textFields?.length
  const full = (entry) => entry?.content === 'Private text' && entry.ink?.strokes.length === 1 && entry.textFields?.[0]?.text === box.text
  try {
    const original = await shareFiles.describeShareFile(path)
    ok('lone PDF without a record keeps text, ink and boxes', full(original))
    outcome = 'pdf'
    ok('PDF with its own record keeps text, ink and boxes', full(await shareFiles.describeShareFile(path)))
    const port = share.createFetchSharePort()
    const { directory, record } = await share.publishShare({ entries: [original], rootPath: path, mode: 'live', port, origin, vaultId: null })
    const page = async () => (await (await fetch(`${origin}/api/v1/share/${record.id}`)).json()).notes[0]
    ok('previous upload has the whole companion', full(await page()))
    for (outcome of ['unclear', 'pending-claimed']) {
      reads = 0
      ok(`${outcome}: bare PDF link`, bare(await shareFiles.describeShareFile(path)))
      ok(`${outcome}: no live page to merge`, await readSharedNotePage(path) === null)
      ok(`${outcome}: no companion reads`, reads === 0)
      const tree = [{ relativePath: 'Mathe', kind: 'folder', children: [path, note].map((relativePath) => ({ relativePath, kind: 'file' })) }]
      const entries = await share.liveShareLoader(() => tree, () => undefined)()
      ok(`${outcome}: folder gives the companion only to the note`, bare(entries.find((e) => e.path === path)) && full(entries.find((e) => e.path === note)))
    }
    outcome = 'unclear'
    const changes = []
    await share.refreshLiveShares({ directory, port, origin, vaultId: null, loadEntries: share.liveShareLoader(() => [], () => undefined), onSources: (items) => changes.push(...items) })
    ok('same link refreshes to the same PDF alone without pausing', bare(await page()) && (await page()).file.hash === original.file.hash && !changes.some((item) => item.paused))
  } finally { window.fanotes = previous }
}
