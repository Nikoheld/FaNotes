// A share with a person keeps its format: a converted note is shared as its archive (docs/FANOTE_FORMAT.md 2.5). After "convert back" the
// note is plain files again here, while the share and the friend still have `X.fanote`. This file stands between them: the share sync
// goes on with the archive, and here it is read from and written to `X.md` and `X.famd` (or `X.pdf`). The friend notices nothing,
// whatever version they have, and nothing is deleted on their side.
//
// Everything in the archive that is not in those files (pictures, embedded files, what a newer app put in it) comes from the last
// version both sides had and stays in it. Pictures that come with an edit are stored where the old format has them.
import type { SyncHostApi, SyncScanEntry } from '../../types'
import { openFanote, writeFanote, type FanoteArchive, type FanoteKind } from '../fanote'
import { ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD, ENTRY_NOTE_MD, ENTRY_PREVIEW_PDF, ENTRY_SIDE_PAGES, DIR_ASSETS, DIR_PICTURES } from '../fanote/manifest'
import { stripFamdPayload } from '../famd'
import { sha256Hex } from './crypto'
import { hasOwnText } from './share'
import { ShareIncompleteError } from './shareSource'

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const withoutExtension = (path: string) => path.replace(/\.[^./]+$/u, '')
const kindOf = (note: string): FanoteKind => (/\.pdf$/iu.test(note) ? 'pdf' : /\.famd$/iu.test(note) ? 'famd' : 'markdown')

/** The files of a plain note, by the archive entry each one is; the first is the note itself. The same places as `legacyPathsForArchive`. */
export const looseParts = (note: string): { entry: string; path: string }[] => {
  const kind = kindOf(note)
  const ink = { entry: ENTRY_NOTE_FAMD, path: `${withoutExtension(note)}.famd` }
  if (kind === 'famd') return [{ entry: ENTRY_NOTE_FAMD, path: note }]
  if (kind === 'markdown') return [{ entry: ENTRY_NOTE_MD, path: note }, ink]
  return [{ entry: ENTRY_DOCUMENT_PDF, path: note }, ink, { entry: ENTRY_SIDE_PAGES, path: `.fanotes/pdf-side/${note}.famd` }]
}

const WORKSHEETS = '.fanotes/worksheets/'
/** The worksheets a note shows, by their id: `pictures/<id>.*` in the archive, `.fanotes/worksheets/<id>.*` beside plain notes. */
const worksheetsIn = (files: ReadonlyMap<string, Uint8Array>) => new Set([...files].flatMap(([entry, bytes]) => (
  entry === ENTRY_DOCUMENT_PDF ? [] : [...decode(bytes).matchAll(/<!--\s*fanotes-worksheet:([A-Za-z0-9_-]{1,96})\s*-->/gu)].map((match) => match[1])
)))
const isWorksheetOf = (ids: ReadonlySet<string>, name: string) => !name.includes('/') && ids.has(name.replace(/\.[^.]*$/u, ''))

/** What tells one state of the note from another, the same for its files and for an archive that holds exactly them. */
const printOf = async (files: ReadonlyMap<string, Uint8Array>) => (
  (await Promise.all([...files].sort(([a], [b]) => (a < b ? -1 : 1)).map(async ([entry, bytes]) => `${entry}:${await sha256Hex(bytes)}`))).join(' ')
)
/** The print as proof of which note it is; '' when a title or an empty form is all there is (`hasOwnText`). */
const tellingPrint = async (files: ReadonlyMap<string, Uint8Array>) => {
  const text = files.get(ENTRY_NOTE_MD)
  return files.size === 1 && text && !hasOwnText(stripFamdPayload(decode(text))) ? '' : printOf(files)
}

/** The archive, when it can stand for the plain note `note`: whole, of the same kind, not of a newer format. */
const openFor = (note: string, bytes: Uint8Array): FanoteArchive => {
  const archive = openFanote(bytes)
  if (archive.readOnly || archive.kind !== kindOf(note)) throw new ShareIncompleteError('unreadable')
  return archive
}
const partsOf = async (note: string, archive: FanoteArchive) => {
  const files = new Map<string, Uint8Array>()
  for (const { entry } of looseParts(note)) if (archive.has(entry)) files.set(entry, await archive.read(entry))
  const ids = worksheetsIn(files)
  for (const entry of archive.names) if (entry.startsWith(DIR_PICTURES) && isWorksheetOf(ids, entry.slice(DIR_PICTURES.length))) files.set(entry, await archive.read(entry))
  return files
}
/** See `tellingPrint`: of an archive, and of the files that are here. */
export const archiveProof = async (note: string, bytes: Uint8Array) => tellingPrint(await partsOf(note, openFor(note, bytes)))
export const filesProof = async (note: string, host: Pick<SyncHostApi, 'read' | 'scan'>) => tellingPrint(await readFiles(note, host))
/** The print of an archive as it is synced: remembered, so that its files are known again should it be converted back. */
export const archivePrint = async (note: string, bytes: Uint8Array) => printOf(await partsOf(note, openFor(note, bytes)))

const readFiles = async (note: string, host: Pick<SyncHostApi, 'read' | 'scan'>, scan?: readonly SyncScanEntry[]) => {
  const there = new Set((scan ?? await host.scan()).map((file) => file.path))
  const files = new Map<string, Uint8Array>()
  for (const [index, { entry, path }] of looseParts(note).entries()) {
    if (index === 0 || there.has(path)) files.set(entry, await host.read(path))
  }
  const ids = worksheetsIn(files)
  if (ids.size) for (const path of there) if (path.startsWith(WORKSHEETS) && isWorksheetOf(ids, path.slice(WORKSHEETS.length))) files.set(`${DIR_PICTURES}${path.slice(WORKSHEETS.length)}`, await host.read(path))
  return files
}

/** The server has another version than the one these files are based on: it has to arrive first. */
export class ShareBehindError extends Error {}

/** At most this many versions of the archive are remembered by their print. */
const PRINTS = 6
/** Archive hash -> `archivePrint`, the newest last. */
export type LoosePrints = Record<string, string>
export const rememberPrint = (prints: LoosePrints | undefined, sha: string, print: string): LoosePrints => (
  Object.fromEntries([...Object.entries(prints ?? {}).filter(([known]) => known !== sha), [sha, print]].slice(-PRINTS))
)

/** The files of the note as the share sync's one archive. */
export class LooseNote {
  readonly parts: { entry: string; path: string }[]
  /** The hashes of the files as they were compared last: what changed since is never written over. */
  private seen = new Map<string, string>()

  constructor(
    private readonly host: SyncHostApi,
    readonly note: string,
    readonly archive: string,
    private readonly prints: { get: () => LoosePrints; add: (sha: string, print: string) => void },
    /** The archive the files are based on; null when none was shared yet. Rejects with ShareBehindError. */
    private readonly template: () => Promise<Uint8Array | null>,
  ) {
    this.parts = looseParts(note)
  }

  /** The scan with the archive in it, as if it lay there; without it when the note itself is not there. */
  async scan(files: SyncScanEntry[]): Promise<SyncScanEntry[]> {
    const others = files.filter((file) => file.path !== this.archive)
    const mine = this.parts.flatMap(({ path }) => files.find((file) => file.path === path) ?? [])
    if (mine[0]?.path !== this.note) return others
    const sheets = files.filter((file) => file.path.startsWith(WORKSHEETS))
    if (sheets.length) {
      const text = await readFiles(this.note, this.host, mine)
      const ids = worksheetsIn(text)
      mine.push(...sheets.filter((file) => isWorksheetOf(ids, file.path.slice(WORKSHEETS.length))))
    }
    return [...others, { path: this.archive, size: mine.reduce((sum, file) => sum + file.size, 0), mtimeMs: Math.max(...mine.map((file) => file.mtimeMs)) }]
  }

  private async files() {
    const files = await readFiles(this.note, this.host)
    this.seen = new Map(await Promise.all([...files].map(async ([entry, bytes]) => [this.pathOf(entry), await sha256Hex(bytes)] as const)))
    return files
  }

  private pathOf(entry: string) {
    return this.parts.find((part) => part.entry === entry)?.path ?? `${WORKSHEETS}${entry.slice(DIR_PICTURES.length)}`
  }

  /** Which of the archives `known` (by hash) the files are now, else a hash that no archive has. */
  async hash(...known: (string | undefined)[]) {
    const print = await printOf(await this.files())
    return known.find((sha) => sha !== undefined && this.prints.get()[sha] === print) ?? `files ${await sha256Hex(new TextEncoder().encode(print))}`
  }

  /** An archive that arrived: from now on its files are recognised. Rejects when they cannot stand for it. */
  async learn(sha: string, bytes: Uint8Array) {
    this.prints.add(sha, await archivePrint(this.note, bytes))
  }

  knows(sha: string) { return this.prints.get()[sha] !== undefined }

  /** The archive to send: the last shared one with the files as they are now. */
  async read(): Promise<Uint8Array> {
    const scan = await this.host.scan()
    const files = await readFiles(this.note, this.host, scan)
    const base = await this.template()
    const old = base ? openFor(this.note, base) : null
    const all = old ? await old.readAll() : new Map<string, Uint8Array>()
    // Handwriting that is not there can be a file the sync has not brought yet: nothing says that it was deleted.
    if (this.parts.some(({ entry }) => all.has(entry) && !files.has(entry))) throw new ShareIncompleteError('unreadable')
    for (const [entry, bytes] of files) all.set(entry, bytes)
    if (!old?.manifest.preview) all.delete(ENTRY_PREVIEW_PDF)
    const saved = Math.max(...scan.filter((file) => this.parts.some(({ path }) => path === file.path)).map((file) => file.mtimeMs), 0)
    const { bytes } = await writeFanote({
      kind: kindOf(this.note), title: old?.manifest.title ?? withoutExtension(this.note.slice(this.note.lastIndexOf('/') + 1)),
      created: old?.manifest.created ?? new Date(saved).toISOString(), modified: new Date(saved).toISOString(),
      generator: old?.manifest.generator ?? { app: 'FaNotes', version: '0.0.0', platform: 'desktop' }, entries: all,
      ...(all.has(ENTRY_PREVIEW_PDF) ? { preview: { source: old!.manifest.preview!.source } } : {}),
      ...(old?.manifest.legacyExtension ? { legacyExtension: old.manifest.legacyExtension } : /\.markdown$/iu.test(this.note) ? { legacyExtension: '.markdown' } : {}),
      ...(old ? { unknownKeys: old.unknownKeys } : {}),
    })
    this.prints.add(await sha256Hex(bytes), await printOf(files))
    return bytes
  }

  /** The files of an archive that arrived. The caller compared them before (`hash`) and kept a copy of what is not in the share. */
  async write(bytes: Uint8Array, mtimeMs: number): Promise<SyncScanEntry> {
    const archive = openFor(this.note, bytes)
    const files = await partsOf(this.note, archive)
    const scan = new Map((await this.host.scan()).map((file) => [file.path, file]))
    // Pictures first: the text that shows them comes after them.
    for (const name of archive.names) {
      const asset = name.startsWith(DIR_ASSETS) ? name.slice(DIR_ASSETS.length) : ''
      if (asset && !asset.includes('/') && !scan.has(`.fanotes/assets/${asset}`)) await this.host.write(`.fanotes/assets/${asset}`, await archive.read(name), mtimeMs)
    }
    for (const [entry, content] of files) {
      if (!entry.startsWith(DIR_PICTURES)) continue
      const path = this.pathOf(entry)
      const before = this.seen.get(path)
      // One that is here for another note only is left as it is.
      if (before === undefined ? !scan.has(path) : before !== await sha256Hex(content)) await this.host.write(path, content, mtimeMs, undefined, { sha256: before ?? null })
    }
    const written: SyncScanEntry[] = []
    for (const { entry, path } of [...this.parts].reverse()) {
      const content = files.get(entry)
      const before = this.seen.get(path) ?? null
      const there = scan.get(path)
      if (!content) {
        // The friend took the handwriting out of the note.
        if (there && before) await this.host.remove(path, undefined, { sha256: before })
        continue
      }
      const sha = await sha256Hex(content)
      written.push(before === sha && there ? there : await this.host.write(path, content, mtimeMs, undefined, { sha256: before }))
      this.seen.set(path, sha)
    }
    return { path: this.archive, size: written.reduce((sum, file) => sum + file.size, 0), mtimeMs: Math.max(...written.map((file) => file.mtimeMs)) }
  }

  /** The files beside the note, under the name of the copy `target` (an archive's name). Returns their paths. */
  async copy(target: string, mtimeMs: number): Promise<string[]> {
    const files = await readFiles(this.note, this.host)
    const paths: string[] = []
    for (const { entry, path } of looseParts(`${withoutExtension(target)}${this.note.slice(withoutExtension(this.note).length)}`)) {
      const content = files.get(entry)
      if (!content) continue
      await this.host.write(path, content, mtimeMs, undefined, { sha256: null })
      paths.push(path)
    }
    return paths
  }

  /** The friend took the note out of the share: its files go where every deleted file goes. */
  async remove() {
    const scan = new Set((await this.host.scan()).map((file) => file.path))
    for (const { path } of this.parts) if (scan.has(path)) await this.host.remove(path, undefined, this.seen.has(path) ? { sha256: this.seen.get(path)! } : undefined)
  }

  /** Whether a file of the note has the name of the copy `target` already. */
  isTaken(target: string, taken: (path: string) => boolean) {
    return looseParts(`${withoutExtension(target)}${this.note.slice(withoutExtension(this.note).length)}`).some(({ path }) => taken(path))
  }
}
