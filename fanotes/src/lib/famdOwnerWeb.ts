// Whose `X.famd` is when a PDF and a text note have one name, for the browser vault (docs/FANOTE_FORMAT.md 11.3 and 11.6). The
// rule and what follows from it are the desktop's (electron/famdOwner.mjs, electron/famdOwners.mjs); here is only the reader
// over the stores. The web app keeps the strokes of a note beside its file, named by its `fanotes-ink:` line, so of `X.famd` it
// shows and writes the boxes, highlights, links and versions of a note, and everything of a PDF.
import { createFamdOwners, type AskedOwner } from '../../electron/famdOwners.mjs'
import { extensionOfName, nameKey } from '../../electron/famdOwner.mjs'
import type { FamdOwnerInfo } from '../types'
import { parseFamd, stripFamdPayload } from './famd'

type StoredText = { path: string; content: string; modifiedAt: string }

export type WebOwnerStores = {
  files: ReadonlyMap<string, StoredText>
  assets: ReadonlyMap<string, Blob>
  /** `note.md` of a typed archive, null for an archive of another kind; throws when it cannot be read. */
  archiveText: (archivePath: string) => Promise<string | null>
  /** Whether it is the archive of a PDF; throws when it cannot be read. */
  pdfArchive: (archivePath: string) => Promise<boolean>
}

const encoder = new TextEncoder()
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

const saysOf = ({ row, file, entry, answer }: AskedOwner): FamdOwnerInfo['says'] => {
  if (row.write === 'famd' || row.write === 'copy-then-famd') return null
  if (file === entry.pdf) return answer.pdfSays
  if (answer.outcome === 'damaged') return 'damaged'
  if (answer.outcome === 'unreadable') return 'unreadable'
  if (answer.outcome === 'pdf-not-here') return 'pdf-not-here'
  return answer.owner === 'pdf' ? 'pdf-has-name' : 'note-has-name'
}

export function createWebFamdOwners({ files, assets, archiveText, pdfArchive }: WebOwnerStores) {
  const versions = new WeakMap<object, number>()
  let serial = 0
  const versionOf = (value: object) => {
    const known = versions.get(value)
    if (known !== undefined) return known
    versions.set(value, serial += 1)
    return serial
  }
  const below = (dir: string, paths: Iterable<string>) => {
    const names: string[] = []
    for (const path of paths) if (parentOf(path) === dir) names.push(baseOf(path))
    return names
  }
  const textOf = (path: string) => {
    const record = files.get(path)
    if (!record) throw Object.assign(new Error(`ENOENT: ${baseOf(path)}`), { code: 'ENOENT' })
    return record.content
  }
  const owners = createFamdOwners({
    namesIn: (dir) => [...below(dir, files.keys()), ...below(dir, assets.keys())],
    statOf: async (path) => {
      const value = files.get(path) ?? assets.get(path)
      return value ? { mtimeMs: 0, size: 0, ino: versionOf(value) } : null
    },
    readText: async (path) => textOf(path),
    readBytes: async (path) => encoder.encode(textOf(path)),
    archiveText,
    pdfArchive,
    writeNew: async () => { throw new Error('Nothing is written here.') },
    parseFamd,
    stripFamdPayload,
    sha256: async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
  })

  /** Most notes have no second kind of file of their name: no folder is listed for them. */
  const alone = (path: string) => {
    const key = nameKey(path)
    const dir = parentOf(path)
    const ours = extensionOfName(path)
    const other = (candidate: string) => {
      const extension = extensionOfName(candidate)
      if (extension === ours || !['.md', '.markdown', '.pdf', '.famd', '.fanote'].includes(extension)) return false
      return parentOf(candidate) === dir && nameKey(candidate) === key
    }
    for (const candidate of files.keys()) if (other(candidate)) return false
    for (const candidate of assets.keys()) if (other(candidate)) return false
    return true
  }
  const ask = async (path: string) => (alone(path) ? null : await owners.ask(path))

  return {
    info: async (path: string): Promise<FamdOwnerInfo | null> => {
      const asked = await ask(path)
      if (!asked || asked.archive) return null
      return { outcome: asked.answer.outcome as FamdOwnerInfo['outcome'], says: saysOf(asked), withFamd: asked.row.share.endsWith('with-famd'), pdfPath: asked.pdfPath }
    },
  }
}
