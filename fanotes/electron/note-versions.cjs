'use strict'

// The kept versions of the notes as the window shows them: text versions (note-history.cjs) and versions of `.fanote`
// archives (fanote-history.cjs) of one note in one list, those that belong to no note that is there, a version as a new
// note with everything it held, and the pictures a version needs when it is restored in place.
// Versions of an archive are named `fanote.<folder>.<id>`, text versions of a note that is gone `text.<folder>.<id>`.

const fsp = require('node:fs/promises')
const path = require('node:path')
const layout = require('./fanote-layout.cjs')
const store = require('./fanote-store.cjs')
const fanoteHistory = require('./fanote-history.cjs')
const noteHistory = require('./note-history.cjs')

const VERSION_ID = /^(fanote|text)\.([0-9a-f]{40})\.([A-Za-z0-9._-]+)$/u
const { ENTRY } = layout
const decode = (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8')
const extensionOf = (relative) => path.posix.extname(relative).toLowerCase()
const stemOf = (relative) => { const extension = path.posix.extname(relative); return extension ? relative.slice(0, -extension.length) : relative }
/** Handwriting and pictures of a note that are files of their own in the archive. */
const isAttachment = (name) => name.startsWith(ENTRY.pictures) || name.startsWith(ENTRY.assets) || name.startsWith(ENTRY.files)

/**
 * @param {object} host
 * @param {() => Promise<string>} host.root
 * @param {(root: string) => Promise<string[]>} host.archives  every archive path of the vault; throws when a folder does not answer
 * @param {(root: string, relative: string) => Promise<string>} host.absolute
 * @param {(relative: string) => Promise<boolean>} host.isLoose  a file (no archive) is at this path
 * @param {(root: string, relative: string) => Promise<{ there: boolean, noteCreated?: string }>} host.textNoteAt  the note whose text versions a path shows, the same answer as for listNoteHistory
 * @param {(relative: string) => Promise<object|null>} host.mount  the archive of a note's path, opened: { archivePath, archiveRelativePath, kind }
 */
const createNoteVersions = (host) => {
  /** `{ relative, absolute, created, kind }` of every archive, or null when one of them could not be asked. */
  const readNotes = async (root) => {
    let paths
    try {
      paths = await host.archives(root)
    } catch {
      return null
    }
    const notes = []
    let refused = false
    const queue = [...paths]
    const worker = async () => {
      while (queue.length) {
        const relative = queue.shift()
        const absolute = await host.absolute(root, relative)
        const summary = await store.peekFanote(absolute)
        // A drive that refuses says nothing about the note. A damaged note is none that a version could be shown with.
        if (summary.error) refused ||= summary.error !== 'ENOENT' && /^E[A-Z0-9]+$/u.test(summary.error)
        else if (summary.kind) notes.push({ relative, absolute, created: summary.created, kind: summary.kind, legacyExtension: summary.legacyExtension, documentSha256: summary.documentSha256 })
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker))
    return refused ? null : notes
  }

  const archiveEntry = (item) => ({ id: `fanote.${item.folder}.${item.id}`, createdAt: item.at, bytes: item.bytes, ...(item.formerPath ? { former: stemOf(item.formerPath) } : {}) })

  /** The archive whose versions a note's path shows, or null for a loose file. `X.famd` stands for the handwriting of `X.pdf`. */
  const archiveOf = async (relative) => {
    if (extensionOf(relative) !== '.famd' && await host.isLoose(relative)) return null
    return host.mount(relative)
  }

  /** The versions of a note's archive, newest first (the text versions are listNoteHistory's). */
  const list = async (relative) => {
    const root = await host.root()
    const mounted = await archiveOf(relative)
    if (!mounted) return []
    const folders = await fanoteHistory.catalog(root)
    const { byNote } = fanoteHistory.attribute(folders, await readNotes(root))
    // Without a reading of the whole vault only the versions kept under this very path are certain.
    const own = byNote.get(mounted.archiveRelativePath)
      ?? folders.filter((item) => item.folder === noteHistory.historyFolderName(mounted.archiveRelativePath)).flatMap((item) => item.entries.map((entry) => ({ folder: item.folder, ...entry })))
    return own.sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).map(archiveEntry)
  }

  /**
   * Versions from before `before` that may be deleted to free space: `[{ folder, entries: [{ id, bytes }], isStill }]`, only of
   * notes that are certainly there, and never the newest one of a note. A version is certainly the note's when it lies under
   * the path of the note and has its `created`: another note may have had the name before, and its versions may be all that is
   * left of it. Two notes with one date tell nothing apart. Text versions (note-history.cjs) have no date and are never named.
   * `isStill` asks again, right before they go, whether the same note is at the path.
   */
  const oldOnes = async (before) => {
    const root = await host.root()
    const notes = await readNotes(root)
    if (!notes) throw new Error('Der Verlauf konnte nicht vollständig gelesen werden. Bitte versuche es noch einmal.')
    const folders = new Map((await fanoteHistory.catalog(root)).map((item) => [item.folder, item]))
    const result = []
    for (const { relative, absolute, created } of notes) {
      const folder = noteHistory.historyFolderName(relative)
      if (!folders.has(folder) || !Number.isFinite(Date.parse(created ?? '')) || notes.filter((note) => note.created === created).length > 1) continue
      const own = folders.get(folder).entries.filter((entry) => entry.created === created && Number.isFinite(Date.parse(entry.at)))
      const newest = Math.max(...own.map((entry) => Date.parse(entry.at)))
      const entries = own.filter((entry) => Date.parse(entry.at) < Math.min(before, newest)).map(({ id, bytes }) => ({ id, bytes }))
      if (entries.length) result.push({ folder, entries, isStill: async () => (await store.peekFanote(absolute)).created === created })
    }
    return result
  }

  /** Versions no note in the list of the window leads to: of deleted notes, of notes that cannot be told for certain, of damaged ones, of writing projects. */
  const others = async () => {
    const root = await host.root()
    const notes = await readNotes(root)
    if (!notes) throw new Error('Der Verlauf konnte nicht vollständig gelesen werden. Bitte versuche es noch einmal.')
    const { byNote, others: rest } = fanoteHistory.attribute(await fanoteHistory.catalog(root), notes)
    const rows = new Map()
    const add = (folder, notePath, versions) => {
      const stem = notePath ? stemOf(notePath) : ''
      const key = stem || folder
      if (!rows.has(key)) rows.set(key, { key, path: notePath, versions: [] })
      rows.get(key).versions.push(...versions)
    }
    for (const item of rest) add(item.folder, item.path, item.entries.map((entry) => archiveEntry({ folder: item.folder, ...entry })))
    for (const note of notes) {
      const kept = note.kind === 'story' ? byNote.get(note.relative) ?? [] : []
      if (kept.length) add(kept[0].folder, note.relative, kept.map(archiveEntry))
    }
    const byStem = new Map(notes.map((note) => [stemOf(note.relative), note.kind]))
    const isThere = async (notePath) => {
      const kind = byStem.get(stemOf(notePath))
      const extension = extensionOf(notePath)
      if (extension === '.famd' ? kind === 'pdf' || kind === 'famd' : kind === 'markdown') return true
      // A PDF note keeps its versions under its `.famd`, which it has only once something is written on it.
      if (await host.isLoose(notePath)) return true
      return extension === '.famd' && await host.isLoose(`${stemOf(notePath)}.pdf`)
    }
    for (const item of await noteHistory.listAllNoteHistories(root)) {
      // An unanswered question about the note leaves its versions out: it may well be there.
      // In a folder no path leads to: of a note that is gone, though another one has its name.
      const apart = item.path && noteHistory.historyFolderName(item.path) !== item.folder
      let { snapshots } = item
      if (item.path && !apart && await isThere(item.path).catch(() => true)) {
        // The note is there: only what its own history leaves out.
        const note = await host.textNoteAt(root, item.path).catch(() => ({ there: false }))
        snapshots = note.there ? noteHistory.versionsOfAnother(snapshots, note.noteCreated) : []
        if (!snapshots.length) continue
      }
      add(item.folder, item.path, snapshots.map((entry) => ({ id: `text.${item.folder}.${entry.id}`, createdAt: entry.createdAt, bytes: entry.bytes })))
    }
    for (const row of rows.values()) row.versions.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    return [...rows.values()].sort((a, b) => Date.parse(b.versions[0].createdAt) - Date.parse(a.versions[0].createdAt))
  }

  const manifestOf = async (archivePath) => {
    const { entries } = await store.readFanoteEntries(archivePath, ['manifest.json'])
    return store.core.parseManifest(entries.get('manifest.json'))
  }

  /**
   * One version as text and handwriting. `copyOnly`: it cannot be put into the note, only opened as a new one. `parts`:
   * the PDF, its extra pages or a picture differ from the note's, and those only come with the new note.
   */
  const read = async (relative, id) => {
    const match = VERSION_ID.exec(id)
    if (!match) return null
    const root = await host.root()
    const [, type, folder, versionId] = match
    if (type === 'text') return { ...await noteHistory.readNoteHistoryIn(root, folder, versionId), id, copyOnly: true }
    const { manifest, entries } = await fanoteHistory.readVersion(root, folder, versionId, { only: (name) => /\.(?:md|famd)$/iu.test(name) && !isAttachment(name) })
    const text = (name) => (entries.has(name) ? decode(entries.get(name)) : null)
    const result = { id, createdAt: '' }
    if (manifest.kind === 'markdown') {
      result.content = text(ENTRY.noteMd) ?? ''
      if (entries.has(ENTRY.noteFamd)) result.companion = text(ENTRY.noteFamd)
    } else if (manifest.kind === 'story') {
      result.content = [...entries.keys()].filter((name) => name.toLowerCase().endsWith('.md')).sort().map(text).join('\n\n')
    } else result.content = text(ENTRY.noteFamd) ?? ''
    const mounted = manifest.kind === 'story' ? null : await archiveOf(relative).catch(() => null)
    // A PDF without a word or stroke on it has nothing to put into the note; written there it would empty the note.
    if (!mounted || mounted.kind !== manifest.kind || !entries.has(manifest.kind === 'markdown' ? ENTRY.noteMd : ENTRY.noteFamd)) return { ...result, copyOnly: true }
    const now = await manifestOf(mounted.archivePath).catch(() => null)
    const differs = Object.entries(manifest.entries).some(([name, { sha256 }]) => (name === ENTRY.documentPdf || name === ENTRY.sidePages
      ? now?.entries[name]?.sha256 !== sha256
      : isAttachment(name) && now?.entries[name] !== undefined && now.entries[name].sha256 !== sha256))
    return differs ? { ...result, parts: true } : result
  }

  /** What a new note needs to be this version: `{ kind, legacyExtension, entries, stem }`. */
  const contentsOf = async (relative, id) => {
    const root = await host.root()
    const match = VERSION_ID.exec(id)
    if (match?.[1] === 'fanote') {
      const [, , folder, versionId] = match
      const documentIn = async (sha) => ((await readNotes(root)) ?? []).filter((note) => note.documentSha256 === sha).map((note) => note.absolute)
      const { manifest, entries } = await fanoteHistory.readVersion(root, folder, versionId, { documentIn })
      return { kind: manifest.kind, legacyExtension: manifest.legacyExtension, entries, stem: stemOf(relative) }
    }
    const kept = match ? await noteHistory.readNoteHistoryIn(root, match[2], match[3]) : await noteHistory.readNoteHistory(root, relative, id)
    const encode = (text) => new TextEncoder().encode(text)
    const mounted = match ? null : await archiveOf(relative).catch(() => null)
    const entries = new Map()
    let kind = 'markdown'
    if (kept.ext === '.famd') {
      kind = 'famd'
      entries.set(ENTRY.noteFamd, encode(kept.content))
      if (mounted?.kind === 'pdf') {
        const pdf = await store.readFanoteEntries(mounted.archivePath, [ENTRY.documentPdf]).then((archive) => archive.entries.get(ENTRY.documentPdf), () => null)
        if (pdf) { kind = 'pdf'; entries.set(ENTRY.documentPdf, pdf) }
      }
    } else {
      entries.set(ENTRY.noteMd, encode(kept.content))
      if (kept.companion) entries.set(ENTRY.noteFamd, encode(kept.companion))
    }
    if (mounted) {
      // The pictures a text version names are in the note.
      const named = `${kept.content}\n${kept.companion ?? ''}`
      const wanted = Object.keys((await manifestOf(mounted.archivePath)).entries).filter((name) => isAttachment(name) && named.includes(path.posix.basename(name).split('.')[0]))
      for (const [name, data] of (await store.readFanoteEntries(mounted.archivePath, wanted)).entries) entries.set(name, data)
    }
    const extension = path.posix.extname(relative)
    return { kind, legacyExtension: kind === 'markdown' && extension.toLowerCase() === '.markdown' ? extension : undefined, entries, stem: stemOf(relative) }
  }

  /** The pictures and attachments of a version that the note no longer has, as `[name, data]`; the record of a picture after its files. */
  const missingAttachments = async (relative, id) => {
    const match = VERSION_ID.exec(id)
    const mounted = match?.[1] === 'fanote' ? await archiveOf(relative) : null
    if (!mounted) return []
    const present = async (name) => fsp.lstat(path.join(mounted.entriesDir, ...name.split('/'))).then(() => true, (error) => { if (error?.code === 'ENOENT') return false; throw error })
    const { entries } = await fanoteHistory.readVersion(await host.root(), match[2], match[3], { only: isAttachment })
    const missing = []
    for (const [name, data] of entries) if (!await present(name)) missing.push([name, data])
    return missing.sort(([a], [b]) => Number(a.endsWith('.json')) - Number(b.endsWith('.json')))
  }

  return { list, others, oldOnes, read, contentsOf, missingAttachments }
}

module.exports = { createNoteVersions }
