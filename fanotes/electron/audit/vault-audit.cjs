'use strict'

// The checks of a vault. Each one gets the same picture (createPicture) and returns findings; none changes a file. What
// the app does on purpose is no finding: old files in shared folders, "X (2)" and "X (PDF)" from the conversion or its
// undo, handwriting that waits for its PDF is named as what it is.
//
// A finding names notes by path; core.cjs turns that into pseudonyms. Nothing here puts text of a note into one.

const path = require('node:path')
const { isWindowsUnsafePath } = require('../entry-names.cjs')
const { famdMirrorsMarkdown, fold, pdfProblem } = require('../fanote-import.cjs')
const layout = require('../fanote-layout.cjs')
const store = require('../fanote-store.cjs')
const { readBytes, readEnds, readText } = require('./readonly.cjs')
const { codeOf, familyOf } = require('./readers/vault.cjs')
const { imageCandidates, parseConflictCopyPath, parseHyperlink, pathIsSyncExcluded, resolveNoteLinkPath, syncPrefixesFromSetting } = require('./rules.bundle.cjs')

const { core } = store
const MB = 1024 * 1024
const HOUR = 3_600_000
/** What the server takes when it says nothing else (src/lib/sync/engine.ts). */
const SYNC_FILE_BYTES = 100 * MB
const MAX_LOOSE_PDF = 512 * MB
const LABEL = /^(.*) \((Markdown|Handschrift|PDF|Schreibprojekt)(?: \d{1,3})?\)$/u
const NUMBERED = /^(.*) \((\d{1,3})\)$/u
const TEXT_KINDS = new Set(['.md', '.markdown', '.pdf', '.famd', '.story'])

const kindOf = (picture, note) => (note.form === 'archive' ? picture.contents.head(note.file).kind ?? null : { '.pdf': 'pdf', '.famd': 'famd', '.story': 'story' }[note.extension] ?? 'markdown')
/** The path links use for a note: `X.md` for `X.fanote`. */
const logicalOf = (picture, note) => (note.form === 'archive' ? layout.logicalPathFor(note.path, kindOf(picture, note), picture.contents.head(note.file).legacyExtension) ?? note.path : note.path)

/**
 * Whose the handwriting `X.famd` beside archives of that name is: the rule of the importer (docs/FANOTE_FORMAT.md 11.6,
 * noteOfCompanion). `belongs`: the next import puts it into that note. `unclear`: nobody can say, so the app leaves it.
 */
async function ownerOfInk(picture, note) {
  const { contents } = picture
  const ink = contents.ink(note.file)
  if (ink.error || ink.damaged) return { code: 'damaged-ink' }
  const { dir, name } = layout.splitPath(note.path)
  const stem = layout.stemOf(name)
  const near = picture.archivesByFolder.get(fold(dir)) ?? []
  const typed = near.find((item) => item.family === note.family && kindOf(picture, item) === 'markdown')
  const pdfs = near.filter((item) => kindOf(picture, item) === 'pdf' && (item.family === note.family || (() => {
    const own = layout.stemOf(layout.splitPath(item.path).name)
    return [LABEL.exec(own)?.[1], NUMBERED.exec(own)?.[1]].some((base) => base !== undefined && fold(base) === fold(stem))
  })()))
  if (!typed && !pdfs.length) return near.some((item) => item.family === note.family) ? { code: 'own-page' } : null
  if (typed) {
    try {
      const [text] = await contents.entriesOf(typed.file, [layout.ENTRY.noteMd])
      if (famdMirrorsMarkdown(readText(note.file.abs, 64 * MB), text ?? '') || (ink.inkId && layout.inkIdsIn(text ?? '').includes(ink.inkId))) return { code: 'belongs', to: typed.path }
    } catch { return { code: 'note-unreadable', to: typed.path } }
  }
  const recorded = pdfs.find((item) => picture.conversions.backups.some((run) => run.imported.some((entry) => entry.to === item.path && fold(entry.from) === fold(`${dir}${stem}.pdf`)))
    || picture.conversions.items.some((entry) => entry.to === item.path && fold(entry.from) === fold(`${dir}${stem}.pdf`)))
  if (ink.onPdf) return recorded ? { code: 'belongs', to: recorded.path } : pdfs.length ? { code: 'unclear', to: pdfs[0].path } : { code: 'pdf-missing' }
  // The app shows it with the PDF.
  if (!typed) return { code: 'beside-pdf', to: pdfs[0].path }
  return pdfs.length ? { code: 'unclear', to: typed.path } : { code: 'belongs', to: typed.path }
}

const looseInk = (picture) => picture.memo('ink', async () => {
  const found = []
  for (const note of picture.notes.values()) {
    if (note.form !== 'loose' || note.extension !== '.famd' || note.shared || picture.late()) continue
    const owner = await ownerOfInk(picture, note)
    if (owner) found.push({ note, ...owner })
  }
  return found
})

/** What the worksheets and pictures of `.fanotes` belong to: the ids any note mentions. */
const mentioned = (picture) => picture.memo('ids', async () => {
  const worksheets = new Set()
  const ink = new Set()
  let unread = 0
  for (const note of picture.notes.values()) {
    const facts = await picture.contents.facts(note)
    if (facts.error || picture.late()) { unread += 1; continue }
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
  for (const note of picture.notes.values()) put(logicalOf(picture, note), note)
  const files = new Map()
  for (const file of picture.files.values()) { files.set(fold(file.path), file.path); if (!picture.notes.has(file.path) && !file.path.startsWith('.fanotes/')) put(file.path, null) }
  const aliases = new Map(picture.conversions.aliases.entries.map((item) => [fold(item.from), item.to]))
  const broken = []
  const ambiguous = []
  const incoming = new Map()
  let links = 0
  let unread = 0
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
        if (!candidates.some((item) => files.has(fold(item))) && !picture.offlineUnder(candidates)) broken.push({ note: note.path, code: 'picture-missing', target: candidates[0] ?? href })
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
      if (alias) broken.push({ note: note.path, code: picture.files.has(alias) ? 'old-name' : 'missing', target: alias, was: link.target })
      else if (!picture.offlineUnder([link.target, `${layout.splitPath(source).dir}${link.target}`])) broken.push({ note: note.path, code: 'missing', target: link.target })
    }
  }
  return { broken, ambiguous, incoming, links, unread }
})

const sameBytes = (picture) => picture.memo('same', async () => {
  const groups = new Map()
  const sizes = new Map()
  const add = (key, note) => { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(note) }
  for (const note of picture.notes.values()) {
    if (note.form === 'archive') { const head = picture.contents.head(note.file); if (!head.error && Object.values(head.entries).some((entry) => entry.size > 0)) add(`a${head.contentHash}`, note) } else if (note.file?.size && !note.companion) { const key = `${note.extension}${note.file.size}`; sizes.set(key, [...(sizes.get(key) ?? []), note]) }
  }
  for (const list of sizes.values()) if (list.length > 1) for (const note of list) { if (picture.late()) break; const hash = picture.contents.hashOf(note.file); if (hash) add(`l${hash}`, note) }
  return [...groups.values()].filter((list) => list.length > 1)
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
 * id -> { severity, needs, run(picture) -> findings }. `needs`: 'names' (the list of files), 'heads' (the first bytes of
 * the archives), 'texts' (every note is read). `severity` is that of the worst finding; one may say less of itself.
 */
const CHECKS = {
  damaged: {
    severity: 'high', needs: 'heads', about: 'Notes that do not open. Only the first bytes are read; check_integrity reads everything.',
    run: (picture) => {
      const found = picture.unreadable.map((item) => ({ folder: item.path, code: item.code }))
      for (const note of picture.notes.values()) {
        if (note.form === 'archive') {
          const head = picture.contents.head(note.file)
          // Gone or replaced while the list was read: the app is working.
          if (head.error && !['ENOENT', 'changing'].includes(head.error)) found.push({ note: note.path, code: head.error })
          else if (!head.error && (head.kind === null || head.newer)) found.push({ note: note.path, code: 'needs-newer-app', severity: 'info' })
        } else for (const file of [note.extension === '.famd' ? note.file : null, note.companion]) {
          if (!file || !file.size) continue
          const ink = picture.contents.ink(file)
          if (ink.damaged || (ink.error && !['ENOENT', 'changing'].includes(ink.error))) found.push({ note: note.path, code: ink.error ?? 'ink-damaged' })
        }
      }
      return found
    },
  },
  duplicate: {
    severity: 'low', needs: 'heads', about: 'Notes with the same content.',
    run: async (picture) => (await sameBytes(picture)).map((list) => ({ notes: list.map((note) => note.path), code: list.some((note) => parseConflictCopyPath(note.path)) ? 'copy-equals-original' : 'same-content' })),
  },
  'same-stem': {
    severity: 'medium', needs: 'names', about: 'An old file beside the archive of the same name (X.md beside X.fanote).',
    run: async (picture) => {
      const ink = new Set((await looseInk(picture)).filter((item) => item.code !== 'own-page').map((item) => item.note.path))
      const found = []
      for (const list of picture.families.values()) {
        const archive = list.find((note) => note.form === 'archive')
        if (!archive || archive.shared) continue
        for (const note of list) if (note.form === 'loose' && !ink.has(note.path)) found.push({ note: note.path, beside: archive.path, code: 'not-imported' })
      }
      return found
    },
  },
  ink: {
    severity: 'medium', needs: 'heads', about: 'Handwriting X.famd that lies beside an archive, and whose it is. "unclear": the app cannot tell and leaves it alone.',
    run: async (picture) => (await looseInk(picture)).filter((item) => item.code !== 'own-page').map((item) => ({ note: item.note.path, code: item.code, ...(item.to ? { beside: item.to } : {}), severity: ['unclear', 'damaged-ink', 'pdf-missing'].includes(item.code) ? 'medium' : 'low' })),
  },
  renamed: {
    severity: 'info', needs: 'names', about: 'Notes the conversion, its undo or an import gave another name: "X (2)", "X (PDF)".',
    run: (picture) => {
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
        const sibling = base && picture.families.get(fold(`${dir}${base}`))?.[0]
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
        return [{ note: note.path, code: !original ? 'original-missing' : /^alte Datei [0-9a-f]{8}$/u.test(copy.device) ? 'old-file' : 'open', ...(original ? { of: original[0].path } : {}), at, days: at ? Math.floor((picture.now - Date.parse(at)) / (24 * HOUR)) : null }]
      })
    },
  },
  'loose-files': {
    severity: 'low', needs: 'texts', about: 'Side pages, worksheets and drawings in .fanotes that no note uses, and notes still in the old format.',
    run: async (picture) => {
      const found = []
      const ids = await mentioned(picture)
      for (const file of picture.files.values()) {
        if (file.path.startsWith(layout.PDF_SIDE_PREFIX)) {
          const [candidate] = layout.archiveCandidates(file.path)
          if (!candidate) { found.push({ file: file.path, code: 'unknown-file' }); continue }
          if (picture.files.has(candidate.logicalNote)) continue
          const archive = picture.notes.get(candidate.archive)
          found.push({ file: file.path, code: archive && kindOf(picture, archive) === 'pdf' ? 'side-pages-beside-archive' : 'side-pages-without-pdf', ...(archive ? { beside: archive.path } : {}) })
        } else if (file.path.startsWith(layout.WORKSHEETS_PREFIX) || (file.path.startsWith(layout.ASSETS_PREFIX) && !file.path.slice(layout.ASSETS_PREFIX.length).includes('/'))) {
          // With one note unread nobody can say that none uses it.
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
    severity: 'medium', needs: 'names', about: 'The list of old names (.fanotes/fanote-aliases.json).',
    run: (picture) => {
      const { entries, unsafe, error } = picture.conversions.aliases
      if (error) return [{ code: 'list-damaged', severity: 'high' }]
      const found = unsafe ? [{ code: 'path-outside-vault', count: unsafe }] : []
      const names = new Map(entries.map((item) => [fold(item.from), item]))
      const targets = new Map()
      const recorded = new Map(picture.conversions.items.filter((item) => item.to && item.state !== 'reverted').map((item) => [fold(item.from), item.to]))
      for (const item of entries) {
        const next = names.get(fold(item.to))
        if (next) found.push({ alias: item.from, target: item.to, code: fold(next.to) === fold(item.from) || next === item ? 'loop' : 'chain' })
        else if (!picture.files.has(item.to) && !picture.notes.has(item.to) && !picture.offlineUnder([item.to])) found.push({ alias: item.from, target: item.to, code: 'target-missing' })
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
    run: async (picture) => { const { broken, ambiguous } = await linkMap(picture); return [...broken, ...ambiguous.map((item) => ({ ...item, severity: 'info' }))] },
  },
  orphans: {
    severity: 'info', needs: 'texts', about: 'Notes no other note links to.',
    run: async (picture) => { const { incoming, unread } = await linkMap(picture); return unread ? [] : [...picture.notes.values()].filter((note) => !incoming.has(note.path)).map((note) => ({ note: note.path, code: 'no-links' })) },
  },
  names: {
    severity: 'medium', needs: 'names', about: 'Names another system cannot hold or tell apart.',
    run: (picture) => {
      const found = []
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
    run: (picture) => [...picture.notes.values()].flatMap((note) => {
      if (note.form !== 'archive') return []
      const head = picture.contents.head(note.file)
      if (head.error) return []
      return !head.entries[layout.ENTRY.preview] ? [{ note: note.path, code: 'missing' }] : head.previewSource === store.PLACEHOLDER_PREVIEW_SOURCE ? [{ note: note.path, code: 'stand-in' }] : []
    }),
  },
  empty: {
    severity: 'low', needs: 'heads', about: 'Notes without any content.',
    run: (picture) => [...picture.notes.values()].filter((note) => isEmpty(picture, note)).map((note) => ({ note: note.path, code: 'empty', ...(note.form === 'loose' && note.extension === '.pdf' ? { severity: 'medium' } : {}) })),
  },
  leftovers: {
    severity: 'medium', needs: 'names', about: 'Unfinished conversions, imports and saves, and temporary files older than a day.',
    run: (picture) => {
      const { conversions, left } = picture
      const old = picture.temporary.filter((file) => picture.now - file.mtimeMs > 24 * HOUR)
      const open = conversions.items.filter((item) => item.open)
      return [
        ...(conversions.error ? [{ code: 'conversion-record-damaged', severity: 'high' }] : []),
        ...(conversions.damagedCopies ? [{ code: 'conversion-record-copies', count: conversions.damagedCopies, severity: 'low' }] : []),
        ...conversions.runs.filter((run) => !run.finishedAt && !run.undoneAt).map((run) => ({ code: 'conversion-unfinished', run: run.run, at: run.startedAt })),
        ...conversions.runs.filter((run) => run.undoStartedAt && !run.undoneAt && !run.undoGivenUpAt).map((run) => ({ code: 'undo-unfinished', run: run.run, at: run.undoStartedAt })),
        ...(open.length ? [{ code: 'notes-in-conversion', count: open.length }] : []),
        ...conversions.items.filter((item) => item.state === 'failed').map((item) => ({ note: item.from, code: 'conversion-failed', attempts: item.attempts })),
        ...conversions.backups.filter((run) => run.leaving).map((run) => ({ code: 'import-unfinished', run: run.run, count: run.leaving, severity: 'high' })),
        ...conversions.backups.filter((run) => run.kind === 'import' && !run.finishedAt && !run.leaving && run.createdAt && picture.now - Date.parse(run.createdAt) > HOUR).map((run) => ({ code: 'import-not-closed', run: run.run, severity: 'low' })),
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
      if (!picture.offline.length && !picture.truncated) {
        const here = new Set([...picture.files.keys()].map((item) => item.normalize('NFC')))
        const waiting = new Set([...sync.pendingDeletes, ...sync.pendingRenames.map((item) => item.from)])
        for (const name of sync.files.keys()) if (!here.has(name.normalize('NFC')) && !waiting.has(name) && !name.startsWith('.') && takesPart(name) && (TEXT_KINDS.has(path.posix.extname(name).toLowerCase()) || layout.isFanotePath(name))) found.push({ file: name, code: 'gone-here' })
      }
      return found
    },
  },
  'linked-folders': {
    severity: 'medium', needs: 'names', about: 'Folders linked to another place that cannot be reached, or whose folder in the vault is gone, so that the app does not show them.',
    run: (picture) => [...(picture.linkError ? [{ code: 'list-damaged' }] : []), ...picture.offline.map((folder) => ({ folder, code: 'offline' })), ...picture.placeless.map((folder) => ({ folder, code: 'no-folder-in-vault' })), ...picture.twice.slice(0, 500).map((file) => ({ file, code: 'in-two-places', severity: 'low' }))],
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
  return {
    ...scanned, notes, families, contents, conversions, sync, settings, left, linkError, late, now, archives, archivesByFolder,
    memo: (key, work) => { if (!memory.has(key)) memory.set(key, work()); return memory.get(key) },
    offlineUnder: (paths) => scanned.offline.some((folder) => paths.some((item) => typeof item === 'string' && fold(item).startsWith(`${fold(folder)}/`))),
  }
}

/** Runs one check. `complete` is false when the time ran out in it. */
async function runCheck(id, picture) {
  const { severity, run } = CHECKS[id]
  const found = (await run(picture)).map((item) => ({ severity, ...item }))
  return { found, complete: !picture.late() && !picture.truncated }
}

// ---------------------------------------------------------------- every byte

/**
 * Reads a note completely: structure, CRC of every entry, the hashes the archive lists, its content hash, the end of its
 * PDF. `[]` for a sound note. An archive that is written or replaced meanwhile is read again, never called damaged.
 */
async function integrityOf(note) {
  const problems = []
  const pdf = (bytes) => { const code = pdfProblem(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)); if (code) problems.push({ code: `pdf-${code}` }) }
  try {
    if (note.form === 'archive') {
      const { bytes } = readBytes(note.file.abs, store.MAX_ARCHIVE_BYTES)
      const archive = core.openFanote(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength))
      const damaged = new Set()
      for (const name of archive.names) { try { const entry = await archive.read(name); if (name === layout.ENTRY.documentPdf) pdf(entry) } catch (error) { damaged.add(name); problems.push({ code: codeOf(error), entry: name }) } }
      if (!damaged.size && await archive.actualContentHash() !== archive.manifest.contentHash) problems.push({ code: 'content-hash-mismatch' })
      const known = new Set(problems.map((item) => `${item.code}${item.entry ?? ''}`))
      for (const item of archive.warnings) if (!known.has(`${item.code}${item.name ?? ''}`)) { known.add(`${item.code}${item.name ?? ''}`); problems.push({ code: item.code, ...(item.name ? { entry: item.name } : {}), ...(/^(?:mimetype|unlisted)/u.test(item.code) ? { severity: 'info' } : {}) }) }
    } else if (note.extension === '.pdf') {
      if (note.file.size > MAX_LOOSE_PDF) { const { tail } = readEnds(note.file.abs, 0, 2048); if (!tail.includes('%%EOF')) problems.push({ code: 'pdf-incomplete' }) } else pdf(readBytes(note.file.abs, MAX_LOOSE_PDF).bytes)
    } else for (const file of note.parts ?? [note.file]) {
      const { bytes } = readBytes(file.abs, 512 * MB)
      if (/\.(?:md|markdown|famd|json)$/iu.test(file.path)) {
        if (bytes.length && bytes.every((value) => value === 0)) problems.push({ code: 'only-zeros' })
        else { try { new TextDecoder('utf-8', { fatal: true }).decode(bytes) } catch { problems.push({ code: 'not-utf8', severity: 'low' }) } }
      }
    }
  } catch (error) {
    const code = codeOf(error)
    if (code === 'ENOENT') return { gone: true, problems: [] }
    if (code === 'changing') return { busy: true, problems: [] }
    problems.push({ code })
  }
  return { problems }
}

module.exports = { CHECKS, SYNC_FILE_BYTES, createPicture, integrityOf, isEmpty, kindOf, linkMap, logicalOf, runCheck }
