'use strict'

// Which file on disk stands for a shared note path, for uploads that happen by themselves (live links, shared folders,
// shares with a person, shared live notes). Only facts, no decision: src/lib/sync/shareSource.ts decides, and sends
// nothing unless the note is the exact file, the archive the share remembers, or one that is proven to be the note. The normal path
// lookup (fanote-mount.cjs resolve) takes `X.fanote` for `X.md` whatever note that is: right for opening a note the
// tree shows, wrong for an upload nobody looks at.

const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const layout = require('./fanote-layout.cjs')
const store = require('./fanote-store.cjs')
const { hashText } = require('./diagnostics.cjs')

const ALIASES_FILE = 'fanote-aliases.json'
const JOURNAL_FILE = 'fanote-migration.json'
/** Conversions whose archive is not (or no longer) the note of the old path. */
const NOT_CONVERTED = new Set(['reverted', 'superseded', 'excluded', 'failed', 'planned'])

/** The last version read of either file: they are asked for with every look at a share, and long in a big vault. */
const lastRead = new Map()
const readInternal = async (root, name) => {
  const file = path.join(root, '.fanotes', name)
  try {
    const { ino, mtimeMs, ctimeMs, size } = await fsp.stat(file)
    const version = `${file}\n${ino}\n${mtimeMs}\n${ctimeMs}\n${size}`
    if (lastRead.get(name)?.version !== version) {
      const data = JSON.parse(await fsp.readFile(file, 'utf8'))
      lastRead.set(name, { version, data: data && data.v === 1 ? data : null })
    }
    return lastRead.get(name).data
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    // Damaged or not readable: nothing is known from it. Without it only the text on the server can prove a note.
    return { unreadable: true }
  }
}

// ── What is in a shared folder ───────────────────────────────────────────────────────────────────────────────────────
// A share remembers which notes were in its folder, because a path is not a folder: the sync empties and refills the same one, and
// the file system gives its number to the next. One entry per note, `<place>` for a loose file and `<place>.<note>` for an archive:
// short hashes of the path in the folder and of `created`, which stays for life. No names. At most HELD_NOTES of them, always those
// with the smallest place, so a folder of thousands costs no more than a small one, and more than half of them is more than half
// of the folder.
const HELD_NOTES = 64
const NOTE_FILE = /\.(?:fanote|md|markdown|pdf|famd)$/iu
/** With the same hash the window takes the app's own renames and deletions along (`movedInFolder` in shareSource.ts). */
const placeOf = (relative) => hashText(relative.normalize('NFC'))

/** The notes below a folder: place -> path in it. `whole`: every folder in it could be listed. */
const listFolder = async (target, logical, locate) => {
  const places = new Map()
  let whole = true
  const walk = async (directory, prefix) => {
    const entries = (await fsp.readdir(directory, { withFileTypes: true })).filter((entry) => !entry.name.startsWith('.'))
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()))
    for (const entry of entries) {
      const relative = `${prefix}${entry.name}`
      if (entry.isDirectory() && !/\.story$/iu.test(entry.name)) {
        // Asked by its vault path: it can be linked to another place.
        try { await walk((await locate(`${logical}/${relative}`, 'directory')).target, `${relative}/`) } catch { whole = false }
      } else if (entry.isDirectory() || (entry.isFile() && NOTE_FILE.test(entry.name))) {
        // Handwriting beside its note is no note of its own.
        const stem = /^(.*)\.famd$/iu.exec(entry.name)?.[1].toLowerCase()
        if (stem === undefined || !['.fanote', '.md', '.markdown', '.pdf'].some((extension) => names.has(`${stem}${extension}`))) places.set(placeOf(relative), relative)
      }
    }
  }
  await walk(target, '')
  return { places, whole }
}

/**
 * `held`: what the folder holds now, to be remembered (absent when not all of it could be looked at). `kept`: how many of the
 * remembered `known` are still there: `archives` by their identity, wherever they are in the folder, or converted (back) by this
 * device, `files` by their place alone. The rest is searched for only when that is too little.
 */
const lookIntoFolder = async ({ target, logical, known, locate, journal }) => {
  const { places, whole } = await listFolder(target, logical, locate)
  let complete = whole
  const identities = new Map()
  const identityAt = async (relative) => {
    if (!identities.has(relative)) {
      const summary = await locate(`${logical}/${relative}`, 'file').then((found) => store.peekFanote(found.target)).catch((error) => ({ error: error?.code ?? 'unreadable' }))
      if (summary.error) complete = false
      identities.set(relative, summary.created ? hashText(summary.created) : '')
    }
    return identities.get(relative)
  }
  const chosen = [...places.keys()].sort().slice(0, HELD_NOTES)
  const held = []
  for (const place of chosen) {
    const relative = places.get(place)
    const note = layout.isFanotePath(relative) ? await identityAt(relative) : ''
    held.push(note ? `${place}.${note}` : place)
  }
  const kept = { archives: 0, files: 0 }
  if (known.length) {
    let missing = []
    for (const entry of known) {
      const [place, note] = entry.split('.')
      const relative = places.get(place)
      if (!note && relative !== undefined) kept.files += 1
      else if (note && relative !== undefined && layout.isFanotePath(relative) && await identityAt(relative) === note) kept.archives += 1
      else missing.push([place, note])
    }
    const few = () => (kept.archives + kept.files) * 2 <= known.length
    if (missing.length && few()) {
      const archives = [...places.values()].filter((relative) => layout.isFanotePath(relative))
      for (let index = 0; index < archives.length; index += 16) await Promise.all(archives.slice(index, index + 16).map(identityAt))
      const present = new Set(identities.values())
      // This device's own conversions, there and back: the journal says which file became which archive.
      const items = (await journal())?.items
      const became = new Map()
      const back = new Map()
      for (const item of Array.isArray(items) ? items : []) {
        if (typeof item?.mainPath !== 'string' || !item.mainPath.startsWith(`${logical}/`) || !item.created || item.companion) continue
        const place = placeOf(item.mainPath.slice(logical.length + 1))
        if (item.state === 'removed') became.set(place, hashText(item.created))
        else if (item.state === 'reverted' && places.has(place)) back.set(hashText(item.created), true)
      }
      missing = missing.filter(([place, note]) => !(note ? present.has(note) || back.has(note) : present.has(became.get(place) ?? '-')))
      kept.archives = known.length - kept.files - missing.length
    }
  }
  return { ...(complete ? { held: held.join(' ') } : {}), kept }
}

// ── A loose file while the list of old names changes ─────────────────────────────────────────────────────────────────
// `past` says that a file of this name became an archive somewhere, so the file here may be a new note. It is not when it was here
// before the list said so: this process remembers the file it saw, through the app's own saves.
const seenFiles = new Map()
const SEEN_FILES = 500
const fileMark = async (target) => {
  const { dev, ino, birthtimeNs, mtimeNs, size } = await fsp.lstat(target, { bigint: true })
  return ino && birthtimeNs ? `${dev}:${ino}:${birthtimeNs}` : `${dev}:${ino}:${size}:${mtimeNs}`
}
/** The `past` values this very file was seen with. */
const seenWith = async (root, logical, target, past) => {
  const key = `${root}\n${logical}`
  const mark = await fileMark(target)
  const seen = seenFiles.get(key)
  const pasts = seen?.mark === mark ? [...new Set([...seen.pasts, past])].slice(-8) : [past]
  seenFiles.delete(key)
  seenFiles.set(key, { target, mark, pasts })
  if (seenFiles.size > SEEN_FILES) seenFiles.delete(seenFiles.keys().next().value)
  return pasts
}
/** The app saves the note at `logical` with `write`, which may replace the file: it stays the one that was seen. */
const savingSeenFile = async (root, logical, write) => {
  const key = `${root}\n${logical}`
  const seen = seenFiles.get(key)
  const same = seen && await fileMark(seen.target).catch(() => null) === seen.mark
  const result = await write()
  if (same && seenFiles.get(key) === seen) await fileMark(seen.target).then((mark) => { seen.mark = mark }, () => undefined)
  return result
}

/**
 * `locate(relativePath, 'file' | 'directory')` finds a vault path on disk (`{ target }`) and throws ENOENT when it is not
 * there. `archive`: the archive the share remembers; then only that one is looked at. `openIdentity(target)`: `created` of the note
 * the app has open for that archive (FanoteVault.openIdentity), as it reads the note from there. `held`: what the share remembers
 * of its folder.
 *
 * Returns `{ vaultId, source, ... }`:
 *   'file' | 'folder'  exactly this path;
 *                      (`proven`: the remembered archive was converted back to it);
 *   'archive'          `archive`, `created` (the manifest's: it stays with a note for life and tells two notes of one name
 *                      apart), `readPath` (the path the app reads this note under), `proven` (this device's conversion
 *                      says that a file of the old path became this very archive; an alias never does);
 *   'none'             `reason`: 'missing' or 'unreadable'.
 * `stale`: the archive was just replaced and the app still has the previous note open: a read now would give that one's text.
 * `held`, `kept`: what is in the folder, and how much of what was (lookIntoFolder).
 * `past`: this path belonged to a file that a conversion turned into an archive (which conversion: a short code). A file that is
 * there now, unlike one that never was converted, need not be the one it was yesterday. `pasts`: the values of `past` ('' for none)
 * this very file was seen with.
 * `rival`: the `created` of another archive that goes by this very name. `hidden`: loose files of the same name lie over the
 * archive, a loose file has the share's path beside the remembered archive, or an archive's handwriting would be read for a
 * loose note: a read would mix two notes, or take the wrong one.
 */
const lookUpShareSource = async ({ logical, archive: remembered, held = '', root, vaultId, locate, openIdentity }) => {
  const answer = (value) => ({ vaultId, ...value })
  const present = async (relativePath) => {
    try {
      await locate(relativePath, 'file')
      return true
    } catch (error) {
      if (error?.code === 'ENOENT') return false
      throw error
    }
  }
  /** null: no such file. */
  const openArchive = async (relativePath) => {
    let found
    try {
      found = await locate(relativePath, 'file')
    } catch (error) {
      if (error?.code === 'ENOENT') return null
      throw error
    }
    const summary = await store.peekFanote(found.target)
    if (summary.error === 'ENOENT') return null
    // `created` is the note's identity: an archive without one is no note a share can be sure of.
    if (summary.error || summary.readOnly || !summary.kind || !summary.created) return { unreadable: true }
    return { archive: relativePath, target: found.target, kind: summary.kind, legacyExtension: summary.legacyExtension, created: summary.created }
  }
  const pastOf = async () => {
    const aliases = (await readInternal(root, ALIASES_FILE))?.aliases
    const alias = aliases && Object.prototype.hasOwnProperty.call(aliases, logical) ? aliases[logical] : null
    const items = (await readInternal(root, JOURNAL_FILE))?.items
    const converted = Array.isArray(items) ? items.filter((item) => item?.mainPath === logical && item.state === 'removed').map((item) => [item.target, item.created]) : []
    return alias || converted.length ? { past: crypto.createHash('sha256').update(JSON.stringify([alias, converted])).digest('hex').slice(0, 16) } : {}
  }
  const archived = async (found, extra) => {
    const open = openIdentity?.(found.target)
    const readPath = layout.logicalPathFor(found.archive, found.kind, found.legacyExtension)
    const stem = found.archive.slice(0, -layout.FANOTE_EXTENSION.length)
    const hidden = await present(readPath) || (found.kind !== 'story' && await present(`${stem}.famd`))
    return answer({ source: 'archive', archive: found.archive, created: found.created, readPath, ...(hidden ? { hidden } : {}), ...(open && open !== found.created ? { stale: true } : {}), ...extra })
  }

  try {
    if (remembered) {
      if (!layout.isFanotePath(remembered)) return answer({ source: 'none', reason: 'missing' })
      const found = await openArchive(remembered)
      if (!found) {
        // "Convert back" made it the old file again: the journal says so, the name alone would not.
        const { items = [] } = await readInternal(root, JOURNAL_FILE) ?? {}
        const reverted = Array.isArray(items) && items.some((item) => item?.mainPath === logical && item.target === remembered && item.state === 'reverted')
        return reverted && await present(logical) ? answer({ source: 'file', readPath: logical, proven: true, ...await pastOf() }) : answer({ source: 'none', reason: 'missing' })
      }
      if (found.unreadable) return answer({ source: 'none', reason: 'unreadable' })
      // An old file has the share's path again beside the remembered archive: which of the two is meant is not certain.
      const old = remembered !== logical && await present(logical)
      return await archived(found, { proven: true, ...(old ? { hidden: true } : {}) })
    }
    const candidate = layout.archiveCandidates(logical)[0]
    const fitting = candidate ? await openArchive(candidate.archive) : null
    const sameKind = Boolean(fitting && !fitting.unreadable && layout.candidateMatches(candidate, fitting.kind, fitting.legacyExtension))
    let exact = null
    try {
      exact = await locate(logical, 'file')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        const folder = await locate(logical, 'directory').catch(() => null)
        if (folder) {
          const known = held.split(' ').filter(Boolean).slice(0, HELD_NOTES)
          return answer({ source: 'folder', readPath: logical, ...await lookIntoFolder({ target: folder.target, logical, known, locate, journal: () => readInternal(root, JOURNAL_FILE) }) })
        }
        throw error
      }
    }
    if (exact) {
      const foreignInk = fitting && !fitting.unreadable && !sameKind && fitting.kind !== 'story'
        && !/\.famd$/iu.test(logical) && !await present(`${candidate.archive.slice(0, -layout.FANOTE_EXTENSION.length)}.famd`)
      const past = await pastOf()
      return answer({ source: 'file', readPath: logical, ...past, pasts: await seenWith(root, logical, exact.target, past.past ?? ''), ...(sameKind ? { rival: fitting.created } : {}), ...(foreignInk ? { hidden: true } : {}) })
    }
    if (!candidate) return answer({ source: 'none', reason: 'missing' })
    const matching = (found) => Boolean(found && !found.unreadable && layout.candidateMatches(candidate, found.kind, found.legacyExtension))
    const rivalOf = (found) => (sameKind && fitting.archive !== found.archive ? { rival: fitting.created } : {})

    // This device's own conversions: `created` in the journal is the archive's identity. Two notes may have had the old name: then
    // it proves nothing. Neither does an entry for an archive that was there before (`adopted`) when its `created` differs.
    const journal = await readInternal(root, JOURNAL_FILE)
    const items = Array.isArray(journal?.items) ? journal.items.filter((item) => item && item.mainPath === logical && !NOT_CONVERTED.has(item.state) && !item.companion) : []
    const targets = [...new Set(items.map((item) => item.target))]
    const claims = new Set(items.filter((item) => !item.adopted).map((item) => `${item.target}\n${item.created}`))
    if (targets.length === 1 && claims.size <= 1) {
      const found = await openArchive(targets[0])
      // Not one that was stopped before the old file went: that file may have been edited since and hold the newer text.
      if (matching(found) && items.some((item) => (item.state ?? 'removed') === 'removed' && item.created === found.created)) return await archived(found, { proven: true, ...await pastOf(), ...rivalOf(found) })
    }
    // An alias (this device's, or one that arrived from another) only says which archive to look at. After "convert, rename, new
    // note with the old name" that is another note, whatever its number, so it is never proof: the text on the server is.
    const aliases = await readInternal(root, ALIASES_FILE)
    const alias = aliases?.aliases && Object.prototype.hasOwnProperty.call(aliases.aliases, logical) ? aliases.aliases[logical] : undefined
    if (alias !== undefined && alias !== candidate.archive) {
      // It names an archive beside the old file. One that is gone or something else is no licence to take X.fanote.
      const beside = typeof alias === 'string' && layout.isFanotePath(alias) && layout.splitPath(alias).dir === layout.splitPath(candidate.archive).dir
      const found = beside ? await openArchive(alias) : null
      if (!found) return answer({ source: 'none', reason: 'missing' })
      if (found.unreadable) return answer({ source: 'none', reason: 'unreadable' })
      return matching(found) ? await archived(found, { proven: false, ...await pastOf(), ...rivalOf(found) }) : answer({ source: 'none', reason: 'missing' })
    }
    if (fitting?.unreadable) return answer({ source: 'none', reason: 'unreadable' })
    return sameKind ? await archived(fitting, { proven: false, ...await pastOf() }) : answer({ source: 'none', reason: 'missing' })
  } catch (error) {
    // A linked folder that is not reachable, a permission, a link: not "gone", only not readable now.
    return answer({ source: 'none', reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable' })
  }
}

module.exports = { HELD_NOTES, lookUpShareSource, placeOf, savingSeenFile }
