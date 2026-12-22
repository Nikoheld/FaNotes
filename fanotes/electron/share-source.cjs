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

/**
 * `locate(relativePath, 'file' | 'directory')` finds a vault path on disk (`{ target }`) and throws ENOENT when it is not
 * there. `archive`: the archive the share remembers; then only that one is looked at. `openIdentity(target)`: `created` of the note
 * the app has open for that archive (FanoteVault.openIdentity), as it reads the note from there.
 *
 * Returns `{ vaultId, source, ... }`:
 *   'file' | 'folder'  exactly this path;
 *                      (`proven`: the remembered archive was converted back to it);
 *   'archive'          `archive`, `created` (the manifest's: it stays with a note for life and tells two notes of one name
 *                      apart), `readPath` (the path the app reads this note under), `proven` (this device's conversion
 *                      says that a file of the old path became this very archive; an alias never does);
 *   'none'             `reason`: 'missing' or 'unreadable'.
 * `folder`: device and file number of the folder: another folder of the name has another one.
 * `past`: this path belonged to a file that a conversion turned into an archive (which conversion: a short code). A file that is
 * there now, unlike one that never was converted, need not be the one it was yesterday.
 * `rival`: the `created` of another archive that goes by this very name. `hidden`: loose files of the same name lie over the
 * archive, a loose file has the share's path beside the remembered archive, or an archive's handwriting would be read for a
 * loose note: a read would mix two notes, or take the wrong one.
 */
const lookUpShareSource = async ({ logical, archive: remembered, root, vaultId, locate, openIdentity }) => {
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
    // The archive was just replaced and the app still has the previous note open: a read now would give that one's text.
    const open = openIdentity?.(found.target)
    if (open && open !== found.created) return answer({ source: 'none', reason: 'unreadable' })
    const readPath = layout.logicalPathFor(found.archive, found.kind, found.legacyExtension)
    const stem = found.archive.slice(0, -layout.FANOTE_EXTENSION.length)
    const hidden = await present(readPath) || (found.kind !== 'story' && await present(`${stem}.famd`))
    return answer({ source: 'archive', archive: found.archive, created: found.created, readPath, ...(hidden ? { hidden } : {}), ...extra })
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
    let exact = true
    try {
      await locate(logical, 'file')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        const folder = await locate(logical, 'directory').catch(() => null)
        if (folder) {
          const { dev, ino } = await fsp.stat(folder.target, { bigint: true })
          return answer({ source: 'folder', readPath: logical, ...(ino ? { folder: `${dev}:${ino}` } : {}) })
        }
        throw error
      }
      exact = false
    }
    if (exact) {
      const foreignInk = fitting && !fitting.unreadable && !sameKind && fitting.kind !== 'story'
        && !/\.famd$/iu.test(logical) && !await present(`${candidate.archive.slice(0, -layout.FANOTE_EXTENSION.length)}.famd`)
      return answer({ source: 'file', readPath: logical, ...await pastOf(), ...(sameKind ? { rival: fitting.created } : {}), ...(foreignInk ? { hidden: true } : {}) })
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

module.exports = { lookUpShareSource }
