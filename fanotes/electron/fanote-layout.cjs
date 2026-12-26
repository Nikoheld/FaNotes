'use strict'

// Path rules of the .fanote format (docs/FANOTE_FORMAT.md sections 2.7 and 3): which archive a logical vault path
// lives in, which entry it stands for, and the fixed mapping between legacy files and archive entries that
// conversion and "convert back" use. Pure functions on POSIX vault paths; no file system access.

const FANOTE_EXTENSION = '.fanote'
const INTERNAL = '.fanotes'
const PDF_SIDE_PREFIX = `${INTERNAL}/pdf-side/`
const WORKSHEETS_PREFIX = `${INTERNAL}/worksheets/`
const ASSETS_PREFIX = `${INTERNAL}/assets/`

const ENTRY = Object.freeze({
  noteMd: 'note.md',
  noteFamd: 'note.famd',
  documentPdf: 'document.pdf',
  sidePages: 'side-pages.famd',
  preview: 'preview.pdf',
  storyJson: 'story.json',
  pictures: 'pictures/',
  assets: 'assets/',
  files: 'files/',
})

const KIND_EXTENSION = Object.freeze({ markdown: '.md', famd: '.famd', pdf: '.pdf', story: '.story' })
const MARKDOWN_EXTENSIONS = new Set(['.md', '.markdown'])

const lowerExtension = (name) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

const splitPath = (logical) => {
  const slash = logical.lastIndexOf('/')
  return { dir: slash >= 0 ? logical.slice(0, slash + 1) : '', name: slash >= 0 ? logical.slice(slash + 1) : logical }
}

const stemOf = (name) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(0, dot) : name
}

/** The second note of one stem (`X.md` beside `X.pdf`): `X (PDF).fanote`, `X (PDF 2).fanote`, ... Part of the format. */
const KIND_LABEL = Object.freeze({ markdown: 'Markdown', famd: 'Handschrift', pdf: 'PDF', story: 'Schreibprojekt' })
const kindSuffix = (kind, number = 1) => ` (${KIND_LABEL[kind]}${number === 1 ? '' : ` ${number}`})`

const MANAGED_STEMS = new Set(['hausaufgaben', 'kalender'])
/**
 * `Hausaufgaben.fanote` and `Kalender.fanote` in the main folder belong to the task list and the calendar, so only a `.md`
 * note may be stored there (docs/MANAGED_NOTES_MERGE.md, "The two names"). True for any other note of that name: its archive
 * gets the label of its kind, `Kalender (PDF).fanote`.
 */
const isListNameOfOther = (dir, stem, kind, legacyExtension) => !dir && MANAGED_STEMS.has(stem.normalize('NFC').toLowerCase())
  && !(kind === 'markdown' && String(legacyExtension || '.md').toLowerCase() === '.md')
/** The task list or the calendar as an old file: `Hausaufgaben.md` or `Kalender.md` in the main folder. */
const isListFile = (relative) => relative === 'Hausaufgaben.md' || relative === 'Kalender.md'

const isFanotePath = (relativePath) => typeof relativePath === 'string' && relativePath.toLowerCase().endsWith(FANOTE_EXTENSION)
  && relativePath.length > FANOTE_EXTENSION.length && !relativePath.endsWith(`/${FANOTE_EXTENSION}`)

/** The archive's legacy extension for its kind (markdown keeps `.markdown` and case variants from the manifest). */
const kindExtension = (kind, legacyExtension) => {
  if (kind === 'markdown' && typeof legacyExtension === 'string' && MARKDOWN_EXTENSIONS.has(legacyExtension.toLowerCase())) return legacyExtension
  return KIND_EXTENSION[kind] || null
}

/** `A/X.fanote` of kind markdown -> `A/X.md`. Null for an unknown kind (read-only archives keep their real path). */
const logicalPathFor = (archivePath, kind, legacyExtension) => {
  if (!isFanotePath(archivePath)) return null
  const extension = kindExtension(kind, legacyExtension)
  if (!extension) return null
  return `${archivePath.slice(0, -FANOTE_EXTENSION.length)}${extension}`
}

/** `A/X.md` -> `A/X.fanote`; the stem stays as it is. */
const archivePathForStem = (dir, stem) => `${dir}${stem}${FANOTE_EXTENSION}`

/**
 * Where a logical path could live inside an archive. Each candidate names the archive, the entry the path stands
 * for (`''` = the root of a story), the kinds that make it valid and, for markdown, the extension it must have.
 * Returns [] for paths no archive can hold (attachments, folders, other internal files).
 */
const archiveCandidates = (logical) => {
  if (typeof logical !== 'string' || !logical || logical.startsWith('/')) return []
  if (logical.startsWith(PDF_SIDE_PREFIX)) {
    const notePath = logical.slice(PDF_SIDE_PREFIX.length)
    if (!notePath.toLowerCase().endsWith('.pdf.famd')) return []
    const pdfPath = notePath.slice(0, -'.famd'.length)
    const { dir, name } = splitPath(pdfPath)
    if (!dir && !name) return []
    return [{ archive: archivePathForStem(dir, stemOf(name)), entry: ENTRY.sidePages, kinds: ['pdf'], logicalNote: pdfPath }]
  }
  if (logical === INTERNAL || logical.startsWith(`${INTERNAL}/`)) return []
  // A story: the folder itself or anything below it.
  const segments = logical.split('/')
  const storyIndex = segments.findIndex((segment) => /\.story$/iu.test(segment) && segment.length > '.story'.length)
  if (storyIndex >= 0) {
    const folder = segments.slice(0, storyIndex + 1).join('/')
    const { dir, name } = splitPath(folder)
    return [{
      archive: archivePathForStem(dir, stemOf(name)),
      entry: segments.slice(storyIndex + 1).join('/'),
      kinds: ['story'],
      logicalNote: folder,
    }]
  }
  const { dir, name } = splitPath(logical)
  const extension = lowerExtension(name)
  const archive = archivePathForStem(dir, stemOf(name))
  if (MARKDOWN_EXTENSIONS.has(extension)) {
    return [{ archive, entry: ENTRY.noteMd, kinds: ['markdown'], extension: name.slice(name.lastIndexOf('.')), logicalNote: logical }]
  }
  if (extension === '.famd') {
    return [{ archive, entry: ENTRY.noteFamd, kinds: ['markdown', 'famd', 'pdf'], logicalNote: logical }]
  }
  if (extension === '.pdf') return [{ archive, entry: ENTRY.documentPdf, kinds: ['pdf'], logicalNote: logical }]
  return []
}

/**
 * True when the candidate fits an archive of this kind (and, for the text of a markdown note, this legacy extension).
 * The companion `X.famd` fits every markdown archive: it has the same name beside `X.md` and `X.markdown`.
 */
const candidateMatches = (candidate, kind, legacyExtension) => {
  if (!candidate.kinds.includes(kind)) return false
  if (kind === 'markdown' && candidate.entry === ENTRY.noteMd) return candidate.extension === (kindExtension('markdown', legacyExtension) || '.md')
  return true
}

const MAIN_ENTRY = Object.freeze({ markdown: ENTRY.noteMd, famd: ENTRY.noteFamd, pdf: ENTRY.documentPdf, story: '' })
/**
 * True when the path stands for the whole note, not for a part of it: only then may a rename, move or delete of the
 * path act on the archive (`X.famd` of a text or PDF note is its handwriting).
 */
const isWholeNote = (candidate, kind) => candidate.entry === MAIN_ENTRY[kind]

/** The note's logical main path for a candidate that matched (`A/X.famd` of a markdown note -> `A/X.md`). */
const logicalNotePath = (archivePath, kind, legacyExtension) => logicalPathFor(archivePath, kind, legacyExtension)

const worksheetIdOfEntry = (entry) => {
  if (!entry.startsWith(ENTRY.pictures)) return null
  const name = entry.slice(ENTRY.pictures.length)
  if (!name || name.includes('/')) return null
  return stemOf(name)
}

/**
 * Convert back (section 3): where every entry of an archive goes in the legacy layout. Entries outside the mapping
 * (unknown entries, `files/`) are listed with `legacyPath: null`; "convert back" keeps them in the backup.
 * `preview.pdf` is never written back.
 */
const legacyPathsForArchive = (archivePath, kind, names, legacyExtension) => {
  const { dir, name } = splitPath(archivePath)
  const stem = name.slice(0, -FANOTE_EXTENSION.length)
  const result = []
  for (const entry of names) {
    let legacyPath = null
    if (entry === ENTRY.preview) continue
    if (kind === 'story') legacyPath = `${dir}${stem}.story/${entry}`
    else if (entry === ENTRY.noteMd && kind === 'markdown') legacyPath = `${dir}${stem}${kindExtension('markdown', legacyExtension)}`
    else if (entry === ENTRY.noteFamd) legacyPath = `${dir}${stem}.famd`
    else if (entry === ENTRY.documentPdf && kind === 'pdf') legacyPath = `${dir}${stem}.pdf`
    else if (entry === ENTRY.sidePages && kind === 'pdf') legacyPath = `${PDF_SIDE_PREFIX}${dir}${stem}.pdf.famd`
    else if (entry.startsWith(ENTRY.pictures) && worksheetIdOfEntry(entry)) legacyPath = `${WORKSHEETS_PREFIX}${entry.slice(ENTRY.pictures.length)}`
    else if (entry.startsWith(ENTRY.assets) && !entry.slice(ENTRY.assets.length).includes('/')) legacyPath = `${ASSETS_PREFIX}${entry.slice(ENTRY.assets.length)}`
    result.push({ entry, legacyPath, sharedAsset: entry.startsWith(ENTRY.assets) })
  }
  return result
}

const WORKSHEET_MARKER = /<!--\s*fanotes-worksheet:([A-Za-z0-9_-]{1,96})\s*-->/gu
const INK_MARKER = /<!--\s*fanotes-ink:([A-Za-z0-9_-]{1,96})\s*-->/gu

/** Worksheet ids a note's text (markdown or famd body) points at. */
const worksheetIdsIn = (text) => {
  const ids = new Set()
  for (const match of String(text || '').matchAll(WORKSHEET_MARKER)) ids.add(match[1])
  return [...ids]
}

const inkIdsIn = (text) => {
  const ids = new Set()
  for (const match of String(text || '').matchAll(INK_MARKER)) ids.add(match[1])
  return [...ids]
}

/** Whether a new note in `folder` may be an archive (fanote-convert.cjs, `newNotePolicies`): never in a shared folder. */
const newNotesAreArchives = (policy, folder, sharedInbox) => {
  if (!policy?.archives) return false
  const parent = String(folder || '').replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '')
  const under = (rootPath) => parent === rootPath || parent.startsWith(`${rootPath}/`)
  return !under(sharedInbox) && !policy.excluded.some((rootPath) => rootPath && under(rootPath))
}

module.exports = {
  ASSETS_PREFIX,
  ENTRY,
  FANOTE_EXTENSION,
  KIND_EXTENSION,
  KIND_LABEL,
  PDF_SIDE_PREFIX,
  WORKSHEETS_PREFIX,
  archiveCandidates,
  archivePathForStem,
  candidateMatches,
  inkIdsIn,
  isFanotePath,
  isListFile,
  isListNameOfOther,
  isWholeNote,
  kindExtension,
  kindSuffix,
  legacyPathsForArchive,
  logicalNotePath,
  logicalPathFor,
  newNotesAreArchives,
  splitPath,
  stemOf,
  worksheetIdOfEntry,
  worksheetIdsIn,
}
