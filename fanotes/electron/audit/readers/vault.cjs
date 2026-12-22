'use strict'

// The vault as the audit sees it: every file once with its size and times, linked folders at their place in the vault,
// and the notes they make up (an archive, or a loose file with its companion). What is inside a note is read when a
// check asks for it, and kept while the file stays the same.

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const famd = require('../../famd.cjs')
const { SHARED_INBOX, createLocator, famdMirrorsMarkdown, fold } = require('../../fanote-import.cjs')
const layout = require('../../fanote-layout.cjs')
const store = require('../../fanote-store.cjs')
const { identityOf, openHandle, readBytes, readEnds, readText, statOf } = require('../readonly.cjs')
const { MARKDOWN_LINK, WIKI_LINK_PATTERN, isLocalImageSource, maskMarkdownCode, wikiLinkHref } = require('../rules.bundle.cjs')

const { core } = store
const MB = 1024 * 1024
const MAX_FILES = 250_000
const MAX_DEPTH = 60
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
const sha256 = (value) => crypto.createHash('sha256').update(value).digest('hex')
const extensionOf = (name) => { const dot = name.lastIndexOf('.'); return dot > 0 ? name.slice(dot).toLowerCase() : '' }
const familyOf = (relative) => { const { dir, name } = layout.splitPath(relative); return fold(`${dir}${layout.stemOf(name)}`) }
const isShared = (relative) => relative === SHARED_INBOX || relative.startsWith(`${SHARED_INBOX}/`)

/**
 * `{ files, temporary, links, unreadable, folders, offline, truncated }`. `files`: path in the vault -> `{ path, abs,
 * size, mtimeMs, ctimeMs, id }`, with the files of `.fanotes` that belong to notes.
 */
async function scan({ root, map = {}, late = () => false }) {
  const locator = await createLocator(root, map)
  const found = { root, files: new Map(), temporary: [], links: 0, unreadable: [], folders: 0, linked: Object.keys(locator.linked), offline: [...locator.offline], placeless: [], twice: [], truncated: false }
  const add = (relative, abs, into = found.files) => {
    const info = statOf(abs)
    if (!info?.isFile()) return
    const file = { path: relative, abs, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs, id: identityOf(info) }
    if (into === found.files) into.set(relative, file)
    else into.push(file)
  }
  const reached = new Set()
  const walk = (relative, folders, depth, inside = false) => {
    if (depth > MAX_DEPTH || found.files.size > MAX_FILES || late()) { found.truncated = true; return }
    if (relative) reached.add(relative)
    if (relative && locator.offlineUnder(relative)) return
    const below = new Map()
    for (const folder of (relative && locator.exact(relative)) || folders) {
      let entries
      try { entries = fs.readdirSync(folder, { withFileTypes: true }) } catch (error) { if (error.code !== 'ENOENT') found.unreadable.push({ path: relative, code: error.code ?? 'unreadable' }); continue }
      for (const entry of entries) {
        const { name } = entry
        const abs = path.join(folder, name)
        const at = relative ? `${relative}/${name}` : name
        if (entry.isSymbolicLink()) { found.links += 1; continue }
        if (STALE.test(name) || /\.tmp$/iu.test(name)) { if (entry.isFile()) add(at, abs, found.temporary); continue }
        if ((name.startsWith('.') && !inside) || name.startsWith('~$') || SYSTEM_NAMES.test(name)) continue
        if (entry.isDirectory()) { if (!below.has(at)) below.set(at, []); below.get(at).push(abs) } else if (entry.isFile()) {
          // The first location of a linked folder wins, as in the tree.
          if (found.files.has(at)) found.twice.push(at)
          else add(at, abs)
        }
      }
    }
    found.folders += below.size
    for (const [at, list] of below) walk(at, list, depth + 1, inside)
  }
  walk('', [root], 0)
  // As the tree does it: a linked folder shows where a folder of that name is, and nowhere without one.
  if (!found.truncated) found.placeless = found.linked.filter((folder) => !reached.has(folder) && !locator.offlineUnder(folder))
  for (const inner of ['pdf-side', 'worksheets', 'assets']) walk(`.fanotes/${inner}`, [path.join(root, '.fanotes', inner)], 1, true)
  return found
}

const repeats = (inkFile, textFile) => { try { return famdMirrorsMarkdown(readText(inkFile.abs, MAX_FAMD), readText(textFile.abs, MAX_NOTE_TEXT)) } catch { return false } }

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

const codeOf = (error) => (typeof error?.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,39}$/u.test(error.code) ? error.code : 'unreadable')

/** Reads what is inside notes, each version of a file once. */
function createContents() {
  const kept = new Map()
  const remember = (kind, file, read) => {
    const id = `${kind}\0${file.abs}`
    const known = kept.get(id)
    if (known?.version === file.id) return known.value
    const value = read()
    if (kept.size > 200_000) kept.clear()
    kept.set(id, { version: file.id, value })
    return value
  }

  /** Name card of an archive from its first bytes: `{ kind, contentHash, previewSource, entries, … }` or `{ error }`. */
  const head = (file) => remember('head', file, () => {
    try {
      let { info, head: prefix } = readEnds(file.abs, HEAD_BYTES, 0)
      let found = store.manifestFromPrefix(prefix)
      if (found?.needMore && found.needMore <= Math.min(info.size, core.DEFAULT_FANOTE_LIMITS.maxManifestBytes + 4096)) ({ info, head: prefix } = readEnds(file.abs, found.needMore, 0), found = store.manifestFromPrefix(prefix))
      const manifest = found?.manifest ?? core.openFanote(new Uint8Array(readBytes(file.abs, store.MAX_ARCHIVE_BYTES).bytes)).manifest
      return {
        kind: core.isFanoteKind(manifest.kind) ? manifest.kind : null, newer: manifest.minReaderVersion > core.FANOTE_READER_VERSION, title: manifest.title,
        legacyExtension: typeof manifest.legacyExtension === 'string' ? manifest.legacyExtension : undefined, contentHash: manifest.contentHash, previewSource: manifest.preview?.source ?? null,
        created: manifest.created, modified: manifest.modified, generator: manifest.generator, entries: Object.fromEntries(Object.entries(manifest.entries).map(([name, entry]) => [name, { size: entry.size, sha256: entry.sha256 }])),
      }
    } catch (error) { return { error: codeOf(error) } }
  })

  /** Some entries of an archive as text; `null` for one it does not have. */
  const entriesOf = async (file, names) => {
    const { entries } = await store.readFanoteEntries(file.abs, names, { open: openHandle })
    return names.map((name) => { const bytes = entries.get(name); return bytes ? Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('utf8') : null })
  }

  /** What the text of `.famd` says about whose it is. */
  const inkOf = (text) => {
    let payload = null
    let damaged = false
    try { payload = famd.parseFamd(text, { unpack: false }).payload; damaged = !payload && famd.famdLooksStored(text) } catch { damaged = true }
    const body = famd.stripFamdPayload(text)
    return {
      body, damaged, empty: !damaged && !body.trim() && !payload?.textFields?.length && !famd.inkHasMarks(payload?.ink),
      inkId: typeof payload?.ink?.id === 'string' ? payload.ink.id : null, onPdf: Boolean(payload?.ink?.pdfFrame ?? payload?.pdfFrame),
      worksheets: [...new Set([...layout.worksheetIdsIn(body), ...(Array.isArray(payload?.worksheets) ? payload.worksheets.filter((id) => typeof id === 'string') : [])])],
      boxes: (payload?.textFields ?? []).flatMap((field) => (typeof field?.text === 'string' && field.text.trim() ? [field.text.trim()] : [])),
    }
  }
  const ink = (file) => remember('ink', file, () => { try { return inkOf(readText(file.abs, MAX_FAMD)) } catch (error) { return { error: codeOf(error) } } })

  /** `{ text, boxes }` of a note, or `{ error }`. Not kept: a vault's whole text would not fit in memory. */
  const words = async (note) => {
    try {
      if (note.extension === '.story') return { text: note.parts.filter((file) => /\.md$/iu.test(file.path)).slice(0, 2000).map((file) => readText(file.abs, MAX_NOTE_TEXT)).join('\n\n'), boxes: [] }
      if (note.form === 'archive') {
        const { kind, entries = {}, error } = head(note.file)
        if (error) return { error }
        if (kind === 'story') { const names = Object.keys(entries).filter((name) => /\.md$/iu.test(name)).slice(0, 2000); return { text: (await entriesOf(note.file, names)).join('\n\n'), boxes: [] } }
        const [text, inkText] = await entriesOf(note.file, [layout.ENTRY.noteMd, layout.ENTRY.noteFamd])
        const found = inkText === null ? null : inkOf(inkText)
        return { text: text ?? found?.body ?? '', boxes: found?.boxes ?? [] }
      }
      if (note.extension === '.md' || note.extension === '.markdown') return { text: readText(note.file.abs, MAX_NOTE_TEXT), boxes: note.companion ? ink(note.companion).boxes ?? [] : [] }
      const found = note.extension === '.famd' ? ink(note.file) : note.companion ? ink(note.companion) : { body: '', boxes: [] }
      return found.error ? { error: found.error } : { text: found.body, boxes: found.boxes }
    } catch (error) { return { error: codeOf(error) } }
  }

  /** What the checks need of a note's text: `{ links, inkIds, worksheets, hash, length }` or `{ error }`. */
  const facts = async (note) => {
    const file = note.file ?? { abs: note.path, id: note.parts.map((part) => part.id).join() }
    const id = `facts\0${file.abs}`
    const version = `${file.id}|${note.companion?.id ?? ''}`
    const known = kept.get(id)
    if (known?.version === version) return known.value
    let value
    if (note.extension === '.pdf' || (note.form === 'archive' && head(note.file).kind === 'pdf')) value = { links: [], inkIds: [], worksheets: note.companion ? ink(note.companion).worksheets ?? [] : [], hash: null, length: 0 }
    else {
      const { text, error } = await words(note)
      value = error ? { error } : { links: linksIn(text.slice(0, MAX_NOTE_TEXT)), inkIds: layout.inkIdsIn(text), worksheets: [...new Set([...layout.worksheetIdsIn(text), ...(note.companion ? ink(note.companion).worksheets ?? [] : note.extension === '.famd' ? ink(note.file).worksheets ?? [] : [])])], hash: sha256(text.replace(/\r\n/gu, '\n').trim()), length: text.trim().length }
    }
    kept.set(id, { version, value })
    return value
  }

  /** The hash of a loose file's bytes. */
  const hashOf = (file) => remember('hash', file, () => { try { return sha256(readBytes(file.abs, 256 * MB).bytes) } catch { return null } })
  return { entriesOf, facts, hashOf, head, ink, words }
}

/** Every path the app may call this note by: a journal line can carry any of them. */
const spellingsOf = (note) => {
  const stem = note.path.slice(0, note.path.length - note.extension.length)
  if (note.form === 'archive') return ['.md', '.markdown', '.famd', '.pdf', '.story'].map((extension) => `${stem}${extension}`)
  return note.companion ? [note.companion.path] : note.extension === '.pdf' ? [`${note.path}.famd`] : []
}

module.exports = { STALE, codeOf, createContents, familyOf, isShared, linksIn, notesOf, scan, sha256, spellingsOf }
