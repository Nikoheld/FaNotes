// Whose `X.famd` is when a PDF and a text note have one name, for the browser vault (docs/FANOTE_FORMAT.md 11.3 and 11.6). The
// rule and what follows from it are the desktop's (electron/famdOwner.mjs, electron/famdOwners.mjs); here is only the reader
// over the stores. The web app keeps the strokes of a note beside its file, named by its `fanotes-ink:` line, so of `X.famd` it
// shows and writes the boxes, highlights, links and versions of a note, and everything of a PDF.
import { createFamdOwners, famdRefusal, type AskedOwner } from '../../electron/famdOwners.mjs'
import { extensionOfName, folderKey, nameKey } from '../../electron/famdOwner.mjs'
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
  /** Creates the file; throws an error with the code EEXIST when it is there. */
  createFile: (path: string, content: string) => Promise<void>
}

const encoder = new TextEncoder()
const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')))
const baseOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

const blocked = (asked: AskedOwner) => {
  const says = saysOf(asked)
  return famdRefusal(
    says === 'maybe-hidden' ? 'Es gibt auch eine Notiz mit diesem Namen. Darum lässt sich auf diesem PDF nicht schreiben. Das PDF hat vielleicht Handschrift, die hier nicht angezeigt wird; sie liegt bei der Notiz.'
      : says === 'name-taken' ? 'Es gibt auch eine Notiz mit diesem Namen. Darum lässt sich auf diesem PDF nicht schreiben.'
        : says === 'pdf-has-name' ? 'Es gibt auch ein PDF mit diesem Namen, und die Handschrift unter diesem Namen gehört zu ihm. Darum lässt sich in dieser Notiz nicht von Hand schreiben.'
          : says === 'note-has-name' ? 'Es gibt noch eine andere Notiz mit diesem Namen. Darum lässt sich in dieser Notiz nicht von Hand schreiben. Unter einem anderen Namen geht es.'
            : says === 'newer' ? 'Die Handschrift unter diesem Namen braucht eine neuere FaNotes-Version. Sie bleibt, wie sie ist. Darum lässt sich hier nicht von Hand schreiben.'
            : says === 'damaged' ? 'Die Handschrift unter diesem Namen ist beschädigt. Sie bleibt, wie sie ist. Darum lässt sich hier nicht von Hand schreiben.'
            : says === 'unreadable' ? 'Eine Datei mit diesem Namen ist gerade nicht lesbar. Darum lässt sich hier noch nicht von Hand schreiben.'
              : 'Neben dieser Notiz liegt eine Handschrift mit demselben Namen, die wahrscheinlich zu einem PDF gehört. Benenne die Notiz um, dann kann hier geschrieben werden.',
    asked.answer.outcome,
  )
}

const saysOf = ({ row, file, entry, answer }: AskedOwner): FamdOwnerInfo['says'] => {
  if (row.write === 'famd' || row.write === 'copy-then-famd') return null
  if (file === entry.pdf) return answer.pdfSays
  if (answer.outcome === 'damaged') return entry.famd?.newer ? 'newer' : 'damaged'
  if (answer.outcome === 'unreadable') return 'unreadable'
  if (answer.outcome === 'pdf-not-here') return 'pdf-not-here'
  return answer.owner === 'pdf' ? 'pdf-has-name' : 'note-has-name'
}

export function createWebFamdOwners({ files, assets, archiveText, pdfArchive, createFile }: WebOwnerStores) {
  /** Files the sync is still bringing whose name a PDF and a text note share (sync/arriving.ts). */
  let arriving: readonly string[] = []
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
    writeNew: async (path, bytes) => createFile(path, new TextDecoder('utf-8', { ignoreBOM: true }).decode(bytes)),
    pendingIn: (dir) => arriving.filter((path) => folderKey(parentOf(path)) === folderKey(dir)).map(baseOf),
    parseFamd,
    stripFamdPayload,
    sha256: async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource))].map((byte) => byte.toString(16).padStart(2, '0')).join(''),
  })

  /** Most notes have no second kind of file of their name: no folder is listed for them on every save. */
  const alone = (path: string) => {
    const key = nameKey(path)
    const dir = parentOf(path)
    const ours = extensionOfName(path)
    const other = (candidate: string, folder = (value: string) => value) => {
      const extension = extensionOfName(candidate)
      if (extension === ours || !['.md', '.markdown', '.pdf', '.famd', '.fanote'].includes(extension)) return false
      return folder(parentOf(candidate)) === folder(dir) && nameKey(candidate) === key
    }
    for (const candidate of files.keys()) if (other(candidate)) return false
    for (const candidate of assets.keys()) if (other(candidate)) return false
    return !arriving.some((candidate) => other(candidate, folderKey))
  }
  const famdOf = (path: string) => `${path.slice(0, path.length - extensionOfName(path).length)}.famd`
  const ask = async (path: string) => (alone(path) ? null : await owners.ask(path))

  return {
    ask,
    setArriving: (paths: readonly string[]) => { arriving = [...paths] },
    /** Whether the loose `X.famd` may be shown with this note or PDF. */
    shows: async (path: string) => {
      const asked = await ask(path)
      if (!asked) return true
      return asked.archive ? asked.answer.note === asked.file : asked.row.show === 'famd'
    },
    /** Before the user's box, mark, link or version goes into `X.famd`, and before a stroke of this note or PDF is saved. */
    beforeChange: async (path: string, touchesFamd = true) => {
      const asked = await ask(path)
      if (!asked || asked.archive) return () => owners.saved(famdOf(path))
      if (asked.row.write === 'blocked' || asked.row.write === 'refused') throw blocked(asked)
      if (!touchesFamd || asked.row.write !== 'copy-then-famd') return () => Promise.resolve()
      await owners.keepCopy(asked, { writing: true })
      const { famdPath } = asked
      return async () => { if (famdPath) await owners.wrote(famdPath) }
    },
    /** True: `X.famd` goes along. The conflict copy is kept first where the rule wants one. */
    goesAlong: async (operation: 'rename' | 'move' | 'trash' | 'share' | 'duplicate', path: string) => {
      if (alone(path)) return { follow: true, asked: false }
      const answer = await owners.before(operation, path)
      return { follow: answer?.follow ?? true, asked: answer !== null }
    },
    /** Manual backups of this note stay out of `X.famd`: it is not certainly the note's own. */
    keepsBackupsApart: async (path: string) => {
      const asked = await ask(path)
      return Boolean(asked && !asked.archive && (asked.row.write !== 'famd' || asked.row.writeText === 'md'))
    },
    info: async (path: string): Promise<FamdOwnerInfo | null> => {
      const asked = await ask(path)
      if (!asked || asked.archive) return null
      return { outcome: asked.answer.outcome as FamdOwnerInfo['outcome'], says: saysOf(asked), withFamd: asked.row.share.endsWith('with-famd'), pdfPath: asked.pdfPath, ...(asked.entry.pending ? { waits: true as const } : {}) }
    },
    pdfNameFor: owners.pdfNameFor,
  }
}
