'use strict'

// The checks of a vault. Each one gets the same picture (createPicture) and returns findings; none changes a file. What
// the app does on purpose is no finding: old files in shared folders, "X (2)" and "X (PDF)" from the conversion or its
// undo, handwriting that waits for its PDF is named as what it is.
//
// A finding names notes by path; core.cjs turns that into pseudonyms. Nothing here puts text of a note into one.

const path = require('node:path')
const { isWindowsUnsafePath } = require('../entry-names.cjs')
const { famdMirrorsMarkdown, fold, pdfProblemOf } = require('../fanote-import.cjs')
const layout = require('../fanote-layout.cjs')
const store = require('../fanote-store.cjs')
const { passing, readBytes, readEnds, readText, wordOf } = require('./readonly.cjs')
const { familyOf } = require('./readers/vault.cjs')
const { imageCandidates, parseConflictCopyPath, parseHyperlink, pathIsSyncExcluded, resolveNoteLinkPath, syncPrefixesFromSetting } = require('./rules.bundle.cjs')

const { core } = store
const MB = 1024 * 1024
const HOUR = 3_600_000
/** What the server takes when it says nothing else (src/lib/sync/engine.ts). */
const SYNC_FILE_BYTES = 100 * MB
/**
 * What the system says about a file it does not give out. None of it is damage: `in-use` is another program that holds the
 * file now. Not named at all: a file that is replaced or gone while the list is read, and what the time did not reach.
 */
const HELD = { 'in-use': 'low', 'cannot-be-read': 'low', 'not-allowed': 'medium', 'is-a-link': 'medium', 'disk-error': 'high' }
const UNNAMED = new Set(['gone', 'changing', 'no-time'])
const held = (word) => (Object.hasOwn(HELD, word) ? { severity: HELD[word] } : {})
/** A record of the app that cannot be used: damaged, or only not to be had now. */
const recordProblem = (name, word) => (!word || UNNAMED.has(word) ? [] : [{ code: `${name}-${word}`, severity: 'high', ...held(word) }])
const LABEL = /^(.*) \((Markdown|Handschrift|PDF|Schreibprojekt)(?: \d{1,3})?\)$/u
const NUMBERED = /^(.*) \((\d{1,3})\)$/u
const TEXT_KINDS = new Set(['.md', '.markdown', '.pdf', '.famd', '.story'])

/** Null when it cannot be said: a newer or damaged archive, or one that is not read yet. */
const kindOf = (picture, note) => (note.form === 'archive' ? picture.contents.head(note.file).kind ?? null : { '.pdf': 'pdf', '.famd': 'famd', '.story': 'story' }[note.extension] ?? 'markdown')
/** The path links use for a note: `X.md` for `X.fanote`. */
const logicalOf = (picture, note) => (note.form === 'archive' ? layout.logicalPathFor(note.path, kindOf(picture, note), picture.contents.head(note.file).legacyExtension) ?? note.path : note.path)

/**
 * Whose the handwriting `X.famd` beside archives of that name is: the rule of the importer (docs/FANOTE_FORMAT.md 11.6,
 * noteOfCompanion). `belongs`: the next import puts it into that note. `unclear`: nobody can say, so the app leaves it.
 * UNSURE: it cannot be read now.
 */
const UNSURE = { code: null }
async function ownerOfInk(picture, note) {
  const { contents } = picture
  const ink = contents.ink(note.file)
  if (passing(ink.error)) return UNSURE
  if (ink.error || ink.damaged) return { code: 'damaged-ink' }
  const { dir, name } = layout.splitPath(note.path)
  const stem = layout.stemOf(name)
  const near = picture.archivesByFolder.get(fold(dir)) ?? []
  const named = (item) => {
    const own = layout.stemOf(layout.splitPath(item.path).name)
    return [LABEL.exec(own)?.[1], NUMBERED.exec(own)?.[1]].some((base) => base !== undefined && fold(base) === fold(stem))
  }
  const candidates = near.filter((item) => item.family === note.family || named(item))
  if (candidates.some((item) => passing(contents.head(item.file).error))) return UNSURE
  const typed = candidates.find((item) => item.family === note.family && kindOf(picture, item) === 'markdown')
  const pdfs = candidates.filter((item) => kindOf(picture, item) === 'pdf')
  if (!typed && !pdfs.length) return near.some((item) => item.family === note.family) ? { code: 'own-page' } : null
  if (typed) {
    try {
      const [text] = await contents.entriesOf(typed.file, [layout.ENTRY.noteMd])
      if (famdMirrorsMarkdown(readText(note.file.place, 64 * MB), text ?? '') || (ink.inkId && layout.inkIdsIn(text ?? '').includes(ink.inkId))) return { code: 'belongs', to: typed.path }
    } catch (error) { return passing(wordOf(error)) ? UNSURE : { code: 'note-unreadable', to: typed.path } }
  }
  const recorded = pdfs.find((item) => picture.conversions.backups.some((run) => run.imported.some((entry) => entry.to === item.path && fold(entry.from) === fold(`${dir}${stem}.pdf`)))
    || picture.conversions.items.some((entry) => entry.to === item.path && fold(entry.from) === fold(`${dir}${stem}.pdf`)))
  if (ink.onPdf) return recorded ? { code: 'belongs', to: recorded.path } : pdfs.length ? { code: 'unclear', to: pdfs[0].path } : { code: 'pdf-missing' }
  // The app shows it with the PDF.
  if (!typed) return { code: 'beside-pdf', to: pdfs[0].path }
  return pdfs.length ? { code: 'unclear', to: typed.path } : { code: 'belongs', to: typed.path }
}

/** Work of the last hour goes on, or can still be taken up again. A time in the future says nothing. */
const recent = (picture, at) => at !== null && Math.abs(picture.now - at) <= HOUR
/** A conversion, its undo or an import that is under way: old files and archives stand side by side then. */
const working = ({ conversions, ...picture }) => conversions.runs.some((run) => (run.undoStartedAt ? !run.undoneAt && !run.undoGivenUpAt : !run.finishedAt) && recent(picture, run.touchedAt))
  || conversions.backups.some((run) => run.kind === 'import' && !run.finishedAt && recent(picture, run.touchedAt))

const looseInk = (picture) => picture.memo('ink', async () => {
  const found = []
  const unsure = new Set()
  for (const note of picture.notes.values()) {
    if (note.form !== 'loose' || note.extension !== '.famd' || note.shared || picture.late()) continue
    const owner = await ownerOfInk(picture, note)
    if (owner === UNSURE) unsure.add(note.path)
    else if (owner) found.push({ note, ...owner })
  }
  return { found, unsure }
})

/** What the worksheets and pictures of `.fanotes` belong to: the ids any note mentions. */
const mentioned = (picture) => picture.memo('ids', async () => {
  const worksheets = new Set()
  const ink = new Set()
  // With one note unseen nobody can say that none uses them.
  let unread = picture.unseen ? 1 : 0
  for (const file of picture.files.values()) {
    if (!file.path.startsWith(layout.PDF_SIDE_PREFIX)) continue
    const side = picture.contents.ink(file)
    if (side.error || side.damaged) { unread += 1; continue }
    for (const id of side.worksheets) worksheets.add(id)
    for (const id of layout.inkIdsIn(side.body)) ink.add(id)
  }
  for (const note of picture.notes.values()) {
    const facts = await picture.contents.facts(note)
    if (facts.error || facts.unsure) unread += 1
    if (facts.error) continue
    for (const id of facts.worksheets) worksheets.add(id)
    for (const id of facts.inkIds) ink.add(id)
  }
  return { worksheets, ink, unread }
})

/** Target of every link in the vault. */
const linkMap = (picture) => picture.memo('links', async () => {
  const logical = new Map()
  const byStem = new Map()
  const put = (at, note) => {
    if (!logical.has(at)) logical.set(at, note)
    const name = layout.splitPath(at).name
    for (const key of new Set([fold(name), fold(layout.stemOf(name))])) { if (!byStem.has(key)) byStem.set(key, new Set()); byStem.get(key).add(at) }
  }
  /** Notes whose kind nobody can say now: whether a link means them cannot be said either. */
  const unknown = new Set()
  for (const note of picture.notes.values()) { const at = logicalOf(picture, note); put(at, note); if (kindOf(picture, note) === null) unknown.add(at) }
  const files = new Map()
  for (const file of picture.files.values()) { files.set(fold(file.path), file.path); if (!picture.notes.has(file.path) && !file.path.startsWith('.fanotes/')) put(file.path, null) }
  const aliases = new Map(picture.conversions.aliases.entries.map((item) => [fold(item.from), item.to]))
  const broken = []
  const ambiguous = []
  const incoming = new Map()
  let links = 0
  // An old name can lead on, but only the list of them says where.
  let unread = picture.conversions.aliases.error ? 1 : 0
  for (const note of picture.notes.values()) {
    if (picture.late()) { unread += 1; continue }
    const { links: own, error } = await picture.contents.facts(note)
    if (error) { unread += 1; continue }
    const source = logicalOf(picture, note)
    for (const { href, image } of own) {
      const link = image ? null : parseHyperlink(href)
      if (image) {
        // A picture on the web, or data in the text itself.
        if (/^[a-z][a-z0-9+.-]*:|^\/\//iu.test(href)) continue
        const candidates = imageCandidates((() => { try { return decodeURIComponent(href.split('#')[0]) } catch { return href } })(), source)
        links += 1
        if (!candidates.some((item) => files.has(fold(item))) && !picture.unseenUnder(candidates)) broken.push({ note: note.path, code: 'picture-missing', target: candidates[0] ?? href })
        continue
      }
      if (link?.kind !== 'note' || !link.target) continue
      links += 1
      const name = link.target.split('/').at(-1)
      const candidates = [...new Set([...(byStem.get(fold(name)) ?? []), ...(byStem.get(fold(layout.stemOf(name))) ?? [])])]
      // resolveNoteLinkPath looks through every file it gets, so it gets only those the name can mean.
      const found = candidates.length ? resolveNoteLinkPath(link.target, link.anchor, source, candidates.map((relativePath) => ({ relativePath, kind: 'file' }))) : null
      if (found) {
        const target = logical.get(found)
        if (target && target !== note) incoming.set(target.path, (incoming.get(target.path) ?? 0) + 1)
        if (!link.target.includes('/')) {
          const same = candidates.filter((item) => fold(layout.splitPath(item).name) === fold(layout.splitPath(found).name))
          if (same.length > 1) ambiguous.push({ note: note.path, code: 'several-notes', target: found, others: same.length - 1 })
        }
        continue
      }
      const spellings = [link.target, `${link.target}.md`, `${link.target}.famd`, `${link.target}.pdf`].map(fold)
      const alias = spellings.map((item) => aliases.get(item) ?? aliases.get(fold(`${layout.splitPath(source).dir}${item}`))).find(Boolean)
      if (!alias && (picture.conversions.aliases.error || candidates.some((item) => unknown.has(item)))) { unread += 1; continue }
      if (alias) broken.push({ note: note.path, code: picture.files.has(alias) ? 'old-name' : 'missing', target: alias, was: link.target })
      else if (!(picture.unseen && !link.target.includes('/')) && !picture.unseenUnder([link.target, `${layout.splitPath(source).dir}${link.target}`])) broken.push({ note: note.path, code: 'missing', target: link.target })
    }
  }
  return { broken, ambiguous, incoming, links, unread }
})

const sameBytes = (picture) => picture.memo('same', async () => {
  const groups = new Map()
  const sizes = new Map()
  let unread = 0
  const add = (key, note) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(note) }
  for (const note of picture.notes.values()) {
    if (note.form === 'archive') { const head = picture.contents.head(note.file); if (head.error || !head.contentHash) unread += 1; else if (!isEmpty(picture, note)) add(`a${head.contentHash}`, note) } else if (note.file?.size && !note.companion) { const key = `${note.extension}${note.file.size}`; sizes.set(key, [...(sizes.get(key) ?? []), note]) }
  }
  for (const list of sizes.values()) if (list.length > 1) for (const note of list) { const { hash } = picture.contents.hashOf(note.file); if (hash) add(`l${hash}`, note); else unread += 1 }
  return { same: [...groups.values()].filter((list) => list.length > 1), unread }
})

const isEmpty = (picture, note) => {
  if (note.form === 'archive') {
    const head = picture.contents.head(note.file)
    if (head.error || head.kind === 'story' || head.kind === 'pdf') return false
    return Object.entries(head.entries).every(([name, entry]) => name === layout.ENTRY.preview || entry.size === 0)
  }
  return note.extension !== '.story' && note.file.size === 0 && !note.companion?.size
}

/**
 * id -> { severity, needs, run(picture, unsure) -> findings }. `needs`: 'names' (the list of files), 'heads' (the first
 * bytes of the archives), 'texts' (every note is read). `severity` is that of the worst finding; one may say less of
 * itself. `unsure()`: here is something the check cannot judge now. It says so itself; for folders nobody can look into,
 * runCheck does.
 */
const CHECKS = {
  damaged: {
    severity: 'high', needs: 'heads', about: 'Notes that do not open. Only the first bytes are read; check_integrity reads everything. "in-use", "not-allowed", "disk-error": the system does not give the file out now, which says nothing about what is in it.',
    run: (picture, unsure) => {
      const seen = (word) => { unsure(word === 'changing'); return word && !UNNAMED.has(word) }
      const found = picture.unreadable.filter((item) => !UNNAMED.has(item.code)).map((item) => ({ folder: item.path, code: item.code, ...held(item.code) }))
      for (const note of picture.notes.values()) {
        if (note.form === 'archive') {
          const head = picture.contents.head(note.file)
          if (head.error) { if (seen(head.error)) found.push({ note: note.path, code: head.error, ...held(head.error) }) } else if (head.kind === null || head.newer) found.push({ note: note.path, code: 'needs-newer-app', severity: 'info' })
        } else for (const file of [note.extension === '.famd' ? note.file : null, note.companion]) {
          if (!file || !file.size) continue
          const ink = picture.contents.ink(file)
          if (ink.damaged || seen(ink.error)) found.push({ note: note.path, code: ink.error ?? 'ink-damaged', ...held(ink.error) })
        }
      }
      return found
    },
  },
  duplicate: {
    severity: 'low', needs: 'heads', about: 'Notes with the same content.',
    run: async (picture, unsure) => { const { same, unread } = await sameBytes(picture); unsure(unread > 0); return same.map((list) => ({ notes: list.map((note) => note.path), code: list.some((note) => parseConflictCopyPath(note.path)) ? 'copy-equals-original' : 'same-content' })) },
  },
  'same-stem': {
    severity: 'medium', needs: 'names', about: 'An old file beside the archive of the same name (X.md beside X.fanote).',
    run: async (picture, unsure) => {
      const loose = await looseInk(picture)
      unsure(loose.unsure.size > 0)
      const ink = new Set([...loose.unsure, ...loose.found.filter((item) => item.code !== 'own-page').map((item) => item.note.path)])
      const found = []
      for (const list of picture.families.values()) {
        const archive = list.find((note) => note.form === 'archive')
        if (!archive || archive.shared) continue
        for (const note of list) if (note.form === 'loose' && !ink.has(note.path)) found.push({ note: note.path, beside: archive.path, ...(working(picture) ? { code: 'import-running', severity: 'info' } : { code: 'not-imported' }) })
      }
      return found
    },
  },
  ink: {
    severity: 'medium', needs: 'heads', about: 'Handwriting X.famd that lies beside an archive, and whose it is. "unclear": the app cannot tell and leaves it alone.',
    run: async (picture, unsure) => {
      const loose = await looseInk(picture)
      unsure(loose.unsure.size > 0)
      return loose.found.filter((item) => item.code !== 'own-page').map((item) => ({ note: item.note.path, code: item.code, ...(item.to ? { beside: item.to } : {}), severity: ['unclear', 'damaged-ink', 'pdf-missing'].includes(item.code) ? 'medium' : 'low' }))
    },
  },
  renamed: {
    severity: 'info', needs: 'names', about: 'Notes the conversion, its undo or an import gave another name: "X (2)", "X (PDF)".',
    run: (picture, unsure) => {
      // Without a record of who renamed it, nobody can say that there is none.
      const unread = Boolean(picture.conversions.error) || picture.conversions.backups.some((run) => run.error)
      unsure(unread)
      const by = new Map()
      for (const item of picture.conversions.items) {
        if (item.undoneAs && item.undoneAs !== item.from) by.set(item.undoneAs, { was: item.from, code: 'by-undo' })
        if (item.to && item.desired && item.to !== item.desired && item.state !== 'reverted') by.set(item.to, { was: item.from, code: item.byImport ? 'by-import' : 'by-conversion' })
      }
      for (const run of picture.conversions.backups) for (const item of run.imported) if (!item.companion && familyOf(item.to) !== familyOf(item.from) && !by.has(item.to)) by.set(item.to, { was: item.from, code: item.conflict ? 'old-version-kept' : 'by-import' })
      const found = []
      for (const note of picture.notes.values()) {
        const known = by.get(note.path)
        if (known) { found.push({ note: note.path, ...known }); continue }
        const { dir, name } = layout.splitPath(note.path)
        const [, base] = NUMBERED.exec(layout.stemOf(name)) ?? LABEL.exec(layout.stemOf(name)) ?? []
        // Only beside the name it was made from; "Kapitel (2)" is an ordinary title.
        const sibling = base && !unread && picture.families.get(fold(`${dir}${base}`))?.[0]
        if (sibling) found.push({ note: note.path, was: sibling.path, code: 'no-record' })
      }
      return found
    },
  },
  'conflict-copies': {
    severity: 'medium', needs: 'names', about: 'Versions the sync or an import kept beside a note.',
    run: (picture) => {
      const recorded = new Map((picture.sync?.conflicts ?? []).map((item) => [item.copyPath, item.at]))
      return [...picture.notes.values()].flatMap((note) => {
        const copy = parseConflictCopyPath(note.path)
        if (!copy) return []
        const original = picture.families.get(familyOf(copy.originalPath))
        const at = recorded.get(note.path) ?? copy.at
        return [{ note: note.path, code: !original && !picture.unseenUnder([copy.originalPath]) ? 'original-missing' : /^alte Datei [0-9a-f]{8}$/u.test(copy.device) ? 'old-file' : 'open', ...(original ? { of: original[0].path } : {}), at, days: at ? Math.floor((picture.now - Date.parse(at)) / (24 * HOUR)) : null }]
      })
    },
  },
  'loose-files': {
    severity: 'low', needs: 'texts', about: 'Side pages, worksheets and drawings in .fanotes that no note uses now, and notes still in the old format. An older version of a note or a deleted note can still show such a picture. Nothing is said of them while a part of the vault cannot be seen.',
    run: async (picture, unsure) => {
      const found = []
      const ids = await mentioned(picture)
      unsure(ids.unread > 0)
      for (const file of picture.files.values()) {
        if (file.path.startsWith(layout.PDF_SIDE_PREFIX)) {
          const [candidate] = layout.archiveCandidates(file.path)
          if (!candidate) { found.push({ file: file.path, code: 'unknown-file' }); continue }
          if (picture.files.has(candidate.logicalNote)) continue
          const archive = picture.notes.get(candidate.archive)
          if (!archive && picture.unseenUnder([candidate.logicalNote])) continue
          if (archive && kindOf(picture, archive) === null) { unsure(); continue }
          found.push({ file: file.path, code: archive && kindOf(picture, archive) === 'pdf' ? 'side-pages-beside-archive' : 'side-pages-without-pdf', ...(archive ? { beside: archive.path } : {}) })
        } else if (file.path.startsWith(layout.WORKSHEETS_PREFIX) || (file.path.startsWith(layout.ASSETS_PREFIX) && !file.path.slice(layout.ASSETS_PREFIX.length).includes('/'))) {
          if (ids.unread) continue
          const id = layout.splitPath(file.path).name.split('.')[0]
          const known = file.path.startsWith(layout.WORKSHEETS_PREFIX) ? ids.worksheets : ids.ink
          if (!known.has(id)) found.push({ file: file.path, code: file.path.startsWith(layout.WORKSHEETS_PREFIX) ? 'worksheet-unused' : 'drawing-unused', bytes: file.size })
        }
      }
      const old = [...picture.notes.values()].filter((note) => note.form === 'loose' && !note.shared)
      if (old.length && picture.archives && old.length < 200) for (const note of old) found.push({ note: note.path, code: 'old-format', severity: 'info' })
      else if (old.length && picture.archives) found.push({ code: 'old-format', count: old.length, severity: 'info' })
      return found
    },
  },
  aliases: {
    severity: 'medium', needs: 'names', about: 'The list of old names (.fanotes/fanote-aliases.json). "target-missing" is normal for a note renamed or deleted since: the list keeps the name it had.',
    run: (picture, unsure) => {
      const { entries, unsafe, error } = picture.conversions.aliases
      unsure(UNNAMED.has(error))
      if (error) return recordProblem('list', error)
      const found = unsafe ? [{ code: 'path-outside-vault', count: unsafe }] : []
      const names = new Map(entries.map((item) => [fold(item.from), item]))
      const targets = new Map()
      const recorded = new Map(picture.conversions.items.filter((item) => item.to && item.state !== 'reverted').map((item) => [fold(item.from), item.to]))
      for (const item of entries) {
        const next = names.get(fold(item.to))
        if (next) found.push({ alias: item.from, target: item.to, code: fold(next.to) === fold(item.from) || next === item ? 'loop' : 'chain' })
        else if (!picture.files.has(item.to) && !picture.notes.has(item.to) && !picture.unseenUnder([item.to])) found.push({ alias: item.from, target: item.to, code: 'target-missing', severity: 'info' })
        else if (recorded.has(fold(item.from)) && recorded.get(fold(item.from)) !== item.to) found.push({ alias: item.from, target: item.to, code: 'another-note' })
        // The old name is a note again: whoever asks for it gets that one.
        const same = picture.files.get(item.from) ?? picture.notes.get(item.from)
        if (same) found.push({ alias: item.from, target: item.to, code: 'old-name-in-use', severity: 'low' })
        targets.set(fold(item.to), [...(targets.get(fold(item.to)) ?? []), item.from])
      }
      for (const [, list] of targets) if (list.length > 1) found.push({ aliases: list, target: names.get(fold(list[0])).to, code: 'several-old-names', severity: new Set(list.map((item) => familyOf(item))).size > 1 ? 'medium' : 'info' })
      return found
    },
  },
  links: {
    severity: 'low', needs: 'texts', about: 'Links and pictures that lead nowhere, only through an old name, or to several notes.',
    run: async (picture, unsure) => { const { broken, ambiguous, unread } = await linkMap(picture); unsure(unread > 0); return [...broken, ...ambiguous.map((item) => ({ ...item, severity: 'info' }))] },
  },
  orphans: {
    severity: 'info', needs: 'texts', about: 'Notes no other note links to.',
    run: async (picture, unsure) => { const { incoming, unread } = await linkMap(picture); unsure(unread > 0); return unread || picture.unseen ? [] : [...picture.notes.values()].filter((note) => !incoming.has(note.path)).map((note) => ({ note: note.path, code: 'no-links' })) },
  },
  names: {
    severity: 'medium', needs: 'names', about: 'Names another system cannot hold or tell apart, and folders deeper than the app shows them (too-deep).',
    run: (picture) => {
      const found = picture.tooDeep.slice(0, 500).map((folder) => ({ folder, code: 'too-deep' }))
      const folded = new Map()
      for (const file of picture.files.values()) {
        if (file.path.startsWith('.fanotes/')) continue
        if (isWindowsUnsafePath(file.path)) found.push({ file: file.path, code: 'not-on-windows' })
        if (Buffer.byteLength(layout.splitPath(file.path).name) > 230 || file.path.length > 220) found.push({ file: file.path, code: 'very-long', severity: 'low' })
        const key = fold(file.path)
        folded.set(key, [...(folded.get(key) ?? []), file.path])
      }
      for (const list of folded.values()) if (list.length > 1) found.push({ files: list, code: new Set(list.map((item) => item.normalize('NFC'))).size === 1 ? 'only-letter-form-differs' : 'only-case-differs' })
      return found
    },
  },
  sizes: {
    severity: 'low', needs: 'names', about: 'Files the sync does not take (over 100 MB unless the server says otherwise), and the largest notes.',
    run: (picture) => {
      const large = [...picture.files.values()].filter((file) => file.size > SYNC_FILE_BYTES).map((file) => ({ file: file.path, code: 'over-sync-limit', bytes: file.size }))
      const most = [...picture.notes.values()].filter((note) => note.size > 25 * MB && note.size <= SYNC_FILE_BYTES).sort((left, right) => right.size - left.size).slice(0, 20).map((note) => ({ note: note.path, code: 'large', bytes: note.size, severity: 'info' }))
      return [...large, ...most]
    },
  },
  'placeholder-preview': {
    severity: 'info', needs: 'heads', about: 'Archives whose preview.pdf is still the stand-in, or missing.',
    run: (picture, unsure) => [...picture.notes.values()].flatMap((note) => {
      if (note.form !== 'archive') return []
      const head = picture.contents.head(note.file)
      if (head.error) { unsure(); return [] }
      return !head.entries[layout.ENTRY.preview] ? [{ note: note.path, code: 'missing' }] : head.previewSource === store.PLACEHOLDER_PREVIEW_SOURCE ? [{ note: note.path, code: 'stand-in' }] : []
    }),
  },
  empty: {
    severity: 'low', needs: 'heads', about: 'Notes without any content.',
    run: (picture, unsure) => [...picture.notes.values()].filter((note) => { unsure(note.form === 'archive' && Boolean(picture.contents.head(note.file).error)); return isEmpty(picture, note) }).map((note) => ({ note: note.path, code: 'empty', ...(note.form === 'loose' && note.extension === '.pdf' ? { severity: 'medium' } : {}) })),
  },
  leftovers: {
    severity: 'medium', needs: 'names', about: 'Conversions, imports and saves that did not end and were not worked on for an hour, and temporary files older than a day. link-in-app-folder: a link inside .fanotes, which the audit does not follow.',
    run: (picture, unsure) => {
      const { conversions, left } = picture
      unsure(Boolean(conversions.error) || conversions.backups.some((run) => run.error))
      const old = picture.temporary.filter((file) => picture.now - file.mtimeMs > 24 * HOUR)
      const rests = (at) => !recent(picture, at)
      const byId = new Map(conversions.runs.map((run) => [run.run, run]))
      const open = conversions.items.filter((item) => item.open && rests(byId.get(item.run)?.touchedAt ?? conversions.touchedAt))
      return [
        ...recordProblem('conversion-record', conversions.error),
        ...(conversions.linkedInside ? [{ code: 'link-in-app-folder', count: conversions.linkedInside }] : []),
        ...(conversions.damagedCopies ? [{ code: 'conversion-record-copies', count: conversions.damagedCopies, severity: 'low' }] : []),
        ...conversions.runs.filter((run) => !run.finishedAt && !run.undoneAt && rests(run.touchedAt)).map((run) => ({ code: 'conversion-unfinished', run: run.run, at: run.startedAt })),
        ...conversions.runs.filter((run) => run.undoStartedAt && !run.undoneAt && !run.undoGivenUpAt && rests(run.touchedAt)).map((run) => ({ code: 'undo-unfinished', run: run.run, at: run.undoStartedAt })),
        ...(open.length ? [{ code: 'notes-in-conversion', count: open.length }] : []),
        ...conversions.items.filter((item) => item.state === 'failed').map((item) => ({ note: item.from, code: 'conversion-failed', attempts: item.attempts })),
        ...conversions.backups.filter((run) => run.leaving && rests(run.touchedAt)).map((run) => ({ code: 'import-unfinished', run: run.run, count: run.leaving, severity: 'high' })),
        ...conversions.backups.filter((run) => run.kind === 'import' && !run.finishedAt && !run.leaving && rests(run.touchedAt)).map((run) => ({ code: 'import-not-closed', run: run.run, severity: 'low' })),
        ...(conversions.linkedLeftovers ? [{ code: 'linked-leftovers', count: conversions.linkedLeftovers, severity: 'low' }] : []),
        ...(old.length ? [{ code: 'temporary-files', count: old.length, bytes: old.reduce((sum, file) => sum + file.size, 0), severity: 'low' }] : []),
        ...left.unsaved.map((batch) => ({ code: 'unsaved-work', at: batch.at, count: batch.items ?? 0, severity: 'high' })),
        ...left.aside.map((item) => ({ code: 'damaged-setting-file', record: item.file, at: item.at, severity: 'low' })),
      ]
    },
  },
  'sync-gap': {
    severity: 'medium', needs: 'names', about: 'Notes the sync does not know although it ran since, and files it still knows that are gone.',
    run: (picture) => {
      const { sync, settings } = picture
      if (!sync?.files || !sync.lastSyncAt || settings.syncVaultEnabled === false) return []
      const last = Date.parse(sync.lastSyncAt)
      const insensitive = process.platform === 'win32' || process.platform === 'darwin'
      const kept = syncPrefixesFromSetting(settings.syncExcludedFolders)
      const takesPart = (at) => !at.split('/').some((part) => part.startsWith('.')) && !pathIsSyncExcluded(at, kept, insensitive) && !(insensitive && isWindowsUnsafePath(at))
      const known = new Set([...sync.files.keys()].map((item) => item.normalize('NFC')))
      const found = []
      for (const note of picture.notes.values()) {
        if (note.shared) continue
        for (const file of note.parts ?? [note.file, ...(note.companion ? [note.companion] : [])]) {
          if (!known.has(file.path.normalize('NFC')) && takesPart(file.path) && last - file.mtimeMs > HOUR / 2 && last - file.ctimeMs > HOUR / 2 && file.size <= SYNC_FILE_BYTES) found.push({ file: file.path, code: 'unknown-to-sync' })
        }
      }
      if (!picture.unseen) {
        const here = new Set([...picture.files.keys()].map((item) => item.normalize('NFC')))
        const waiting = new Set([...sync.pendingDeletes, ...sync.pendingRenames.map((item) => item.from)])
        for (const name of sync.files.keys()) if (!here.has(name.normalize('NFC')) && !waiting.has(name) && !name.startsWith('.') && takesPart(name) && (TEXT_KINDS.has(path.posix.extname(name).toLowerCase()) || layout.isFanotePath(name))) found.push({ file: name, code: 'gone-here' })
      }
      return found
    },
  },
  'linked-folders': {
    severity: 'medium', needs: 'names', about: 'Folders linked to another place that cannot be reached, or whose folder in the vault is gone, so that the app does not show them.', aboutTheUnseen: true,
    run: (picture, unsure) => { unsure(UNNAMED.has(picture.linkError) || Boolean(picture.truncated)); return [...recordProblem('list', picture.linkError).map((item) => (item.severity === 'high' ? { ...item, severity: 'medium' } : item)), ...picture.offline.map((folder) => ({ folder, code: 'offline' })), ...picture.placeless.map((folder) => ({ folder, code: 'no-folder-in-vault' })), ...picture.twice.slice(0, 500).map((file) => ({ file, code: 'in-two-places', severity: 'low' }))] },
  },
}

/** Everything the checks look at. `late()` is true once the time for this call is over. */
function createPicture({ scanned, notes, families, contents, conversions, sync, settings, left, linkError, late = () => false, now = Date.now() }) {
  const memory = new Map()
  const archivesByFolder = new Map()
  let archives = 0
  for (const note of notes.values()) {
    if (note.form !== 'archive') continue
    archives += 1
    const dir = fold(layout.splitPath(note.path).dir)
    if (!archivesByFolder.has(dir)) archivesByFolder.set(dir, [])
    archivesByFolder.get(dir).push(note)
  }
  // Parts of the vault nobody can look into now. What a check does not find there is no finding.
  const hidden = [...scanned.offline, ...scanned.placeless, ...scanned.tooDeep, ...scanned.unreadable.map((item) => item.path)].map(fold)
  const blind = Boolean(scanned.truncated || linkError)
  return {
    ...scanned, notes, families, contents, conversions, sync, settings, left, linkError, late, now, archives, archivesByFolder,
    memo: (key, work) => { if (!memory.has(key)) memory.set(key, work()); return memory.get(key) },
    unseen: blind || hidden.length > 0,
    unseenUnder: (paths) => blind || hidden.some((folder) => paths.some((item) => typeof item === 'string' && (folder === '' || fold(item).startsWith(`${folder}/`)))),
  }
}

/**
 * Runs one check. `complete` is false when the time ran out in it. `silent`: of some part it could not judge; nothing
 * found is then not the same as nothing wrong.
 */
async function runCheck(id, picture) {
  const { severity, run, aboutTheUnseen = false } = CHECKS[id]
  let silent = picture.unseen && !aboutTheUnseen
  const found = (await run(picture, (yes = true) => { if (yes) silent = true })).map((item) => ({ severity, ...item }))
  return { found, silent, complete: !picture.late() && !picture.truncated }
}

// ---------------------------------------------------------------- every byte

/** How far from its end a PDF is searched for its end mark. */
const PDF_SEARCH = 64 * MB
/**
 * The importer's own rule for the end of a PDF. With an end mark and more than 2 KB behind it the PDF opens in the app and
 * the importer leaves it as it is: `pdf-more-after-end`, no damage. `last(n)`: the last n bytes.
 */
const pdfEnd = (size, head, last) => {
  const code = pdfProblemOf({ size, head, tail: last(Math.min(size, 2048)) })
  if (!code) return []
  // A web-optimised PDF has an end mark near its start too, which ends nothing. It says itself how long it is.
  const length = head.includes('/Linearized') ? Number(/\/L\s+(\d+)/u.exec(head.toString('latin1'))?.[1] ?? NaN) : null
  const behind = length === null ? PDF_SEARCH : size - length + 2048
  if (code === 'incomplete' && head.includes('%PDF-') && behind >= 2048 && behind <= PDF_SEARCH) {
    const end = last(Math.min(size, behind))
    // Objects behind the last end mark are an addition (a note, a signature) that was cut off.
    const added = /\d\s+obj\b|startxref/u.test(end.toString('latin1', end.lastIndexOf('%%EOF') + 5))
    if (!added && (length === null ? end : end.subarray(0, 2048)).includes('%%EOF')) return [{ code: 'pdf-more-after-end', severity: 'low' }]
  }
  return [{ code: `pdf-${code}` }]
}

/**
 * Reads a note completely: structure, CRC of every entry, the hashes the archive lists, its content hash, the end of its
 * PDF. Of a loose PDF, which lists no checksums, only the beginning and the end. `[]` for a sound note. An archive that is written or replaced meanwhile is read again, never called damaged.
 */
async function integrityOf(note) {
  const problems = []
  try {
    if (note.form === 'archive') {
      const { bytes } = readBytes(note.file.place, store.MAX_ARCHIVE_BYTES)
      const archive = core.openFanote(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      const damaged = new Set()
      for (const name of archive.names) {
        try {
          const entry = await archive.read(name)
          if (name !== layout.ENTRY.documentPdf) continue
          const data = Buffer.from(entry.buffer, entry.byteOffset, entry.byteLength)
          problems.push(...pdfEnd(data.length, data.subarray(0, 1024), (length) => data.subarray(data.length - length)))
        } catch (error) { damaged.add(name); problems.push({ code: wordOf(error), entry: name }) }
      }
      if (!damaged.size && await archive.actualContentHash() !== archive.manifest.contentHash) problems.push({ code: 'content-hash-mismatch' })
      const known = new Set(problems.map((item) => `${item.code}${item.entry ?? ''}`))
      for (const item of archive.warnings) if (!known.has(`${item.code}${item.name ?? ''}`)) { known.add(`${item.code}${item.name ?? ''}`); problems.push({ code: item.code, ...(item.name ? { entry: item.name } : {}), ...(/^(?:mimetype|unlisted)/u.test(item.code) ? { severity: 'info' } : {}) }) }
    } else if (note.extension === '.pdf') {
      const { info, head } = readEnds(note.file.place, 1024, 0)
      problems.push(...pdfEnd(info.size, head, (length) => readEnds(note.file.place, 0, length).tail))
    } else for (const file of note.parts ?? [note.file]) {
      const { bytes } = readBytes(file.place, 512 * MB)
      if (/\.(?:md|markdown|famd|json)$/iu.test(file.path)) {
        if (bytes.length && bytes.every((value) => value === 0)) problems.push({ code: 'only-zeros' })
        else { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { problems.push({ code: 'not-utf8', severity: 'low' }) } }
      }
    }
  } catch (error) {
    const code = wordOf(error)
    if (code === 'gone' || code === 'is-a-link') return { gone: true, problems: [] }
    if (code === 'not-allowed' || code === 'disk-error') return { problems: [{ code, ...held(code) }] }
    if (passing(code)) return { busy: true, problems: [] }
    problems.push({ code })
  }
  return { problems }
}

module.exports = { CHECKS, SYNC_FILE_BYTES, createPicture, integrityOf, isEmpty, kindOf, linkMap, logicalOf, ownerOfInk, runCheck }
