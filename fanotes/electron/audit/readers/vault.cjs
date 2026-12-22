'use strict'

// The vault as the audit sees it: every file once with its size and times, linked folders at their place in the vault,
// and the notes they make up (an archive, or a loose file with its companion). What is inside a note is read when a
// check asks for it, and kept while the file stays the same.

const crypto = require('node:crypto')
const famd = require('../../famd.cjs')
const { SHARED_INBOX, createLocator, famdMirrorsMarkdown, fold } = require('../../fanote-import.cjs')
const layout = require('../../fanote-layout.cjs')
const store = require('../../fanote-store.cjs')
const { entriesIn, openHandle, passing, readBytes, readEnds, readText, rootOf, statOf, versionOf, wordOf } = require('../readonly.cjs')
const { MARKDOWN_LINK, WIKI_LINK_PATTERN, isLocalImageSource, maskMarkdownCode, wikiLinkHref } = require('../rules.bundle.cjs')

const { core } = store
const MB = 1024 * 1024
const MAX_FILES = 250_000
/** As deep as the app's own tree goes (main.cjs MAX_TREE_DEPTH). */
const MAX_DEPTH = 80
/** More text than this is no note somebody reads; the rest is not looked at. */
const MAX_NOTE_TEXT = 4 * MB
const MAX_FAMD = 64 * MB
/** The patterns for links take their time on one endless line. */
const MAX_LINE = 20_000
const MAX_LINKS = 5000
const HEAD_BYTES = 16 * 1024

/** Written by the app beside a file it replaces; gone a moment later. */
const STALE = /^\.fanotes-\d+\.[0-9a-f]{20}\.tmp$/u
const SYSTEM_NAMES = /^(?:thumbs\.db|desktop\.ini|icon\r)$/iu
const MAIN = /\.(?:md|markdown|pdf|story|famd)$/iu
const HASH = /^[0-9a-f]{64}$/u
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')
const extensionOf = (name) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot).toLowerCase() : '' }
const familyOf = (relative) => { const { dir, name } = layout.splitPath(relative); return fold(`${dir}${layout.stemOf(name)}`) }
const isShared = (relative) => relative === SHARED_INBOX || relative.startsWith(`${SHARED_INBOX}/`)

/**
 * `{ files, temporary, links, unreadable, folders, offline, tooDeep, truncated }`. `files`: path in the vault -> `{ path,
 * place, size, mtimeMs, ctimeMs, id }`, with the files of `.fanotes` that belong to notes. `truncated`: `files` when there
 * are too many, `time` when the time was over: `scan({ from: found, late })` goes on where that one ended. `tooDeep`:
 * folders below the depth to which the app shows any.
 */
const GO_ON = Symbol('go on')
async function scan({ root, map = {}, late = () => false, from = null }) {
  const found = from ?? await begin(root, map)
  while (found.truncated !== 'files') {
    if (late()) { found.truncated = 'time'; return found }
    if (found[GO_ON].next().done) { if (found.truncated === 'time') found.truncated = false; return found }
  }
  return found
}
async function begin(root, map) {
  const vault = rootOf(root)
  const locator = await createLocator(root, map)
  const found = { root, files: new Map(), temporary: [], links: 0, unreadable: [], folders: 0, linked: Object.keys(locator.linked), offline: [...locator.offline], placeless: [], twice: [], tooDeep: [], truncated: false }
  const add = (relative, place, into = found.files) => {
    const info = statOf(place)
    if (!info?.isFile()) return
    const file = { path: relative, place, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, id: versionOf(info) }
    if (into === found.files) into.set(relative, file)
    else into.push(file)
  }
  const reached = new Set()
  const walk = function* (relative, folders, depth, inside = false) {
    if (depth > MAX_DEPTH) { found.tooDeep.push(relative); return }
    if (relative) reached.add(relative)
    if (relative && locator.offlineUnder(relative)) return
    const below = new Map()
    for (const folder of (relative && locator.exact(relative)?.map(rootOf)) || folders) {
      yield
      let entries
      try { entries = entriesIn(folder) } catch (error) { const code = wordOf(error); if (code !== 'gone') found.unreadable.push({ path: relative, code }); continue }
      for (const entry of entries) {
        const { name } = entry
        const at = relative ? `${relative}/${name}` : name
        if (entry.isSymbolicLink()) { found.links += 1; continue }
        let place
        // A name this system cannot even spell.
        try { place = folder.at(name) } catch { continue }
        if (STALE.test(name) || /\.tmp$/iu.test(name)) { if (entry.isFile()) add(at, place, found.temporary); continue }
        if ((name.startsWith('.') && !inside) || name.startsWith('~$') || SYSTEM_NAMES.test(name)) continue
        if (entry.isDirectory()) { if (!below.has(at)) below.set(at, []); below.get(at).push(place) } else if (entry.isFile()) {
          // The first location of a linked folder wins, as in the tree.
          if (found.files.has(at)) { found.twice.push(at); continue }
          if (found.files.size >= MAX_FILES) { found.truncated = 'files'; return }
          add(at, place)
          yield
        }
      }
    }
    found.folders += below.size
    for (const [at, list] of below) yield* walk(at, list, depth + 1, inside)
  }
  const all = function* () {
    yield* walk('', [vault], 0)
    // As the tree does it: a linked folder shows where a folder of that name is, and nowhere without one.
    found.placeless = found.linked.filter((folder) => !reached.has(folder) && !locator.offlineUnder(folder))
    for (const inner of ['pdf-side', 'worksheets', 'assets']) yield* walk(`.fanotes/${inner}`, [vault.at(`.fanotes/${inner}`)], 1, true)
  }
  Object.defineProperty(found, GO_ON, { value: all() })
  return found
}

const repeats = (inkFile, textFile) => { try { return famdMirrorsMarkdown(readText(inkFile.place, MAX_FAMD), readText(textFile.place, MAX_NOTE_TEXT)) } catch { return false } }

/** The notes of a scan: `{ path, form: 'archive'|'loose', extension, file, companion, stem, shared, parts }`. */
function notesOf(files) {
  const notes = new Map()
  const families = new Map()
  const companions = []
  for (const file of files.values()) {
    if (file.path.startsWith('.fanotes/')) continue
    const segments = file.path.split('/')
    const story = segments.findIndex((segment) => /.\.story$/iu.test(segment))
    if (story >= 0) {
      const at = segments.slice(0, story + 1).join('/')
      const known = notes.get(at)
      if (known) { known.parts.push(file); known.size += file.size; known.mtimeMs = Math.max(known.mtimeMs, file.mtimeMs) } else notes.set(at, { path: at, form: 'loose', extension: '.story', file: null, size: file.size, mtimeMs: file.mtimeMs, parts: [file], shared: isShared(at) })
      continue
    }
    const extension = extensionOf(segments.at(-1))
    if (extension === '.fanote' || (MAIN.test(file.path) && extension !== '.famd')) notes.set(file.path, { path: file.path, form: extension === '.fanote' ? 'archive' : 'loose', extension, file, size: file.size, mtimeMs: file.mtimeMs, companion: null, shared: isShared(file.path) })
    else if (extension === '.famd') companions.push(file)
  }
  for (const note of notes.values()) { note.family = familyOf(note.path); if (!families.has(note.family)) families.set(note.family, []); families.get(note.family).push(note) }
  for (const file of companions) {
    const family = familyOf(file.path)
    // As in the tree: handwriting beside a text or a PDF is part of it. Beside an archive alone it is a file of its own.
    const mains = (families.get(family) ?? []).filter((note) => note.form === 'loose' && ['.md', '.markdown', '.pdf'].includes(note.extension) && !note.companion)
    const pdf = mains.find((note) => note.extension === '.pdf')
    // Beside both it belongs to the text it repeats, else to the PDF (docs/FANOTE_FORMAT.md 11.3).
    const owner = pdf && mains.length > 1 ? mains.find((note) => note !== pdf && repeats(file, note.file)) ?? pdf : mains[0]
    if (owner) { owner.companion = file; owner.size += file.size; owner.mtimeMs = Math.max(owner.mtimeMs, file.mtimeMs); continue }
    const note = { path: file.path, form: 'loose', extension: '.famd', file, size: file.size, mtimeMs: file.mtimeMs, companion: null, shared: isShared(file.path), family }
    notes.set(file.path, note)
    if (!families.has(family)) families.set(family, [])
    families.get(family).push(note)
  }
  return { notes, families }
}

/** Links and pictures of a note's text, as the app would follow them. */
const linksIn = (text) => {
  const links = new Map()
  const add = (href, image) => { if (links.size < MAX_LINKS) links.set(`${image ? '!' : ''}${href}`, { href, image }) }
  for (const line of maskMarkdownCode(text).split('\n')) {
    if (line.length > MAX_LINE || !line.includes('[')) continue
    // The pattern tries every way to share out a run of spaces; no name has twenty of them.
    const rest = line.replace(WIKI_LINK_PATTERN, (_whole, body, _label, at) => { add(wikiLinkHref(body), line[at - 1] === '!'); return ' ' }).replace(/\s{20,}/gu, ' ')
    if (rest.includes('](')) for (const match of rest.matchAll(MARKDOWN_LINK)) { const href = match[3].replace(/^<|>$/gu, ''); if (!match[1] || isLocalImageSource(href)) add(href, Boolean(match[1])) }
  }
  return [...links.values()]
}

/** `{ error }` for what a read threw: a word of readonly.cjs, or the code of a damaged archive. */
const failed = (error) => ({ error: wordOf(error) })

/**
 * Reads what is inside notes, each version of a file once. An answer about the moment ("in use") is never kept. Once
 * `late()` is true only what is known already is given out, the rest is `no-time`: so every check ends in time, wherever it
 * is, and the next call goes on from what was read.
 */
function createContents() {
  const kept = new Map()
  const known = (id, version) => { const found = kept.get(id); return found?.version === version ? found.value : undefined }
  const keep = (id, version, value) => {
    if (value?.error && passing(value.error)) return value
    if (kept.size > 200_000) kept.clear()
    kept.set(id, { version, value })
    return value
  }
  const NO_TIME = { error: 'no-time' }

  const readHead = (file) => {
    try {
      let { info, head: prefix } = readEnds(file.place, HEAD_BYTES, 0)
      let found = store.manifestFromPrefix(prefix)
      if (found?.needMore && found.needMore <= Math.min(info.size, core.DEFAULT_FANOTE_LIMITS.maxManifestBytes + 4096)) ({ info, head: prefix } = readEnds(file.place, found.needMore, 0), found = store.manifestFromPrefix(prefix))
      const manifest = found?.manifest ?? core.openFanote(new Uint8Array(readBytes(file.place, store.MAX_ARCHIVE_BYTES).bytes)).manifest
      return {
        kind: core.isFanoteKind(manifest.kind) ? manifest.kind : null, newer: manifest.minReaderVersion > core.FANOTE_READER_VERSION, title: manifest.title,
        legacyExtension: typeof manifest.legacyExtension === 'string' ? manifest.legacyExtension : undefined, contentHash: HASH.test(manifest.contentHash) ? manifest.contentHash : null, previewSource: manifest.preview?.source ?? null,
        created: manifest.created, modified: manifest.modified, generator: manifest.generator, entries: Object.fromEntries(Object.entries(manifest.entries).map(([name, entry]) => [name, { size: Number.isFinite(entry?.size) ? entry.size : null, sha256: HASH.test(entry?.sha256) ? entry.sha256 : null }])),
      }
    } catch (error) { return failed(error) }
  }

  /** Some entries of an archive as text; `null` for one it does not have. */
  const entriesOf = async (file, names) => {
    const { entries } = await store.readFanoteEntries(file.place.abs, names, { open: () => openHandle(file.place) })
    return names.map((name) => { const bytes = entries.get(name); return bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8') : null })
  }

  /** The stored preview of an archive. A PDF that is protected by a password, itself or its original, is not given: `{ error: 'encrypted' }`. */
  const preview = async (file, kind) => {
    try {
      const wanted = [layout.ENTRY.preview, ...(kind === 'pdf' ? [layout.ENTRY.documentPdf] : [])]
      const { entries } = await store.readFanoteEntries(file.place.abs, wanted, { open: () => openHandle(file.place) })
      const [bytes, original] = wanted.map((name) => (entries.get(name) ? Buffer.from(entries.get(name)) : null))
      if (!bytes?.subarray(0, 1024).includes('%PDF-')) return { error: 'damaged' }
      return bytes.includes('/Encrypt') || original?.includes('/Encrypt') ? { error: 'encrypted' } : { bytes }
    } catch (error) { return failed(error) }
  }

  /** What the text of `.famd` says about whose it is. */
  const inkOf = (text) => {
    let payload = null
    let damaged = false
    try { payload = famd.parseFamd(text, { unpack: false }).payload; damaged = !payload && famd.famdLooksStored(text) } catch { damaged = true }
    const body = famd.stripFamdPayload(text)
    return {
      body, damaged, empty: !damaged && !body.trim() && !payload?.textFields?.length && !famd.inkHasMarks(payload?.ink),
      inkId: typeof payload?.ink?.id === 'string' ? payload.ink.id : null, onPdf: Boolean(payload?.ink?.pdfFrame ?? payload?.pdfFrame), framed: Boolean(payload?.pdfFrame),
      worksheets: [...new Set([...layout.worksheetIdsIn(body), ...(Array.isArray(payload?.worksheets) ? payload.worksheets.filter((id) => typeof id === 'string') : [])])],
      boxes: (payload?.textFields ?? []).flatMap((field) => (typeof field?.text === 'string' && field.text.trim() ? [field.text.trim()] : [])),
    }
  }

  /** What `createPicture` hands to the checks: everything below obeys the time of one call. */
  const during = (late) => {
    const once = (kind, file, read) => {
      const id = `${kind}\0${file.place.abs}`
      return known(id, file.id) ?? (late() ? NO_TIME : keep(id, file.id, read()))
    }
    /** Name card of an archive from its first bytes: `{ kind, contentHash, previewSource, entries, … }` or `{ error }`. */
    const head = (file) => once('head', file, () => readHead(file))
    const ink = (file) => once('ink', file, () => { try { return inkOf(readText(file.place, MAX_FAMD)) } catch (error) { return failed(error) } })

    /**
     * `{ text, boxes, side, worksheets, unsure }` of a note, or `{ error }`. `side`: the boxes of its side pages. `unsure`: handwriting that belongs to it could not be
     * read. Not kept: a vault's whole text would not fit in memory.
     */
    const words = async (note) => {
      if (late()) return NO_TIME
      try {
        const plain = (text, own = null) => ({ text, boxes: own?.boxes ?? [], worksheets: [...new Set([...layout.worksheetIdsIn(text), ...(own?.worksheets ?? [])])], unsure: Boolean(own?.error || own?.damaged) })
        if (note.extension === '.story') return plain(note.parts.filter((file) => /\.md$/iu.test(file.path)).slice(0, 2000).map((file) => readText(file.place, MAX_NOTE_TEXT)).join('\n\n'))
        if (note.form === 'archive') {
          const { kind, entries = {}, error } = head(note.file)
          if (error) return { error }
          if (kind === 'story') { const names = Object.keys(entries).filter((name) => /\.md$/iu.test(name)).slice(0, 2000); return { ...plain((await entriesOf(note.file, names)).join('\n\n')), unsure: Object.keys(entries).filter((name) => /\.md$/iu.test(name)).length > names.length } }
          const { noteMd, noteFamd, sidePages } = layout.ENTRY
          const [text, inkText, side] = await entriesOf(note.file, [noteMd, noteFamd, sidePages])
          const own = inkText === null ? null : inkOf(inkText)
          const pages = side === null ? null : inkOf(side)
          return { ...plain(text ?? own?.body ?? '', { boxes: own?.boxes, worksheets: [...(own?.worksheets ?? []), ...(pages?.worksheets ?? [])], damaged: own?.damaged || pages?.damaged }), side: pages?.boxes ?? [] }
        }
        const own = note.extension === '.famd' ? ink(note.file) : note.companion ? ink(note.companion) : null
        if (note.extension === '.md' || note.extension === '.markdown') return plain(readText(note.file.place, MAX_NOTE_TEXT), own)
        return own?.error ? { error: own.error } : plain(own?.body ?? '', own)
      } catch (error) { return failed(error) }
    }

    /** What the checks need of a note's text: `{ links, inkIds, worksheets, unsure, hash, length }` or `{ error }`. */
    const facts = async (note) => {
      const id = `facts\0${note.path}`
      const version = `${note.file?.id ?? note.parts.map((part) => part.id).join()}|${note.companion?.id ?? ''}`
      const found = known(id, version)
      if (found) return found
      const { text, worksheets, unsure, error } = await words(note)
      if (error) return keep(id, version, { error })
      const pdf = note.extension === '.pdf' || (note.form === 'archive' && head(note.file).kind === 'pdf')
      const value = { links: pdf ? [] : linksIn(text), inkIds: layout.inkIdsIn(text), worksheets, unsure, hash: pdf ? null : sha256(text.replace(/\r\n/gu, '\n').trim()), length: pdf ? 0 : text.trim().length }
      // What is unsure may be known a moment later.
      return unsure ? value : keep(id, version, value)
    }

    /** `{ hash }` of a loose file's bytes, or `{ error }`. */
    const hashOf = (file) => once('hash', file, () => { try { return { hash: sha256(readBytes(file.place, 256 * MB).bytes) } } catch (error) { return failed(error) } })
    return { entriesOf, facts, hashOf, head, ink, preview, words }
  }
  return { during }
}

/** Every path the app may call this note by: a journal line can carry any of them. */
const spellingsOf = (note) => {
  const stem = note.path.slice(0, note.path.length - note.extension.length)
  if (note.form === 'archive') return ['.md', '.markdown', '.famd', '.pdf', '.story'].map((extension) => `${stem}${extension}`)
  return note.companion ? [note.companion.path] : note.extension === '.pdf' ? [`${note.path}.famd`] : []
}

module.exports = { STALE, createContents, familyOf, isShared, linksIn, notesOf, scan, sha256, spellingsOf }
