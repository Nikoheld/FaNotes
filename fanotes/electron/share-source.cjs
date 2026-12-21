'use strict'

// Which file on disk stands for a shared note path, for uploads that happen by themselves (live links, shared folders,
// shares with a person, shared live notes). Only facts, no decision: src/lib/sync/shareSource.ts decides, and sends
// nothing unless the note is the exact file, a valid alias of it, or the archive the share remembers. The normal path
// lookup (fanote-mount.cjs resolve) takes `X.fanote` for `X.md` whatever note that is: right for opening a note the
// tree shows, wrong for an upload nobody looks at.

const fsp = require('node:fs/promises')
const path = require('node:path')
const layout = require('./fanote-layout.cjs')
const store = require('./fanote-store.cjs')

const ALIASES_FILE = 'fanote-aliases.json'
const JOURNAL_FILE = 'fanote-migration.json'
/** Conversions whose archive is not (or no longer) the note of the old path. */
const NOT_CONVERTED = new Set(['reverted', 'superseded', 'excluded', 'failed', 'planned'])

const readInternal = async (root, name) => {
  try {
    const data = JSON.parse(await fsp.readFile(path.join(root, '.fanotes', name), 'utf8'))
    return data && data.v === 1 ? data : null
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    // Damaged or not readable: nothing is known from it. Without it only the text on the server can prove a note.
    return { unreadable: true }
  }
}

/**
 * `locate(relativePath, 'file' | 'directory')` finds a vault path on disk (`{ target }`) and throws ENOENT when it is not
 * there. `archive`: the archive the share remembers; then only that one is looked at.
 *
 * Returns `{ vaultId, source, ... }`:
 *   'file' | 'folder'  exactly this path;
 *                      (`proven`: the remembered archive was converted back to it);
 *   'archive'          `archive`, `created` (the manifest's: it stays with a note for life and tells two notes of one name
 *                      apart), `readPath` (the path the app reads this note under), `proven` (an alias or this device's
 *                      conversion says that the old path became this archive);
 *   'none'             `reason`: 'missing' or 'unreadable'.
 * `rival`: the `created` of another archive that goes by this very name. `hidden`: loose files of the same name lie over the
 * archive, or an archive's handwriting would be read for a loose note: a read would mix two notes.
 */
const lookUpShareSource = async ({ logical, archive: remembered, root, vaultId, locate }) => {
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
    if (summary.error || summary.readOnly || !summary.kind) return { unreadable: true }
    return { archive: relativePath, kind: summary.kind, legacyExtension: summary.legacyExtension, created: summary.created || '' }
  }
  const archived = async (found, extra) => {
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
        return reverted && await present(logical) ? answer({ source: 'file', readPath: logical, proven: true }) : answer({ source: 'none', reason: 'missing' })
      }
      return found.unreadable ? answer({ source: 'none', reason: 'unreadable' }) : await archived(found, { proven: true })
    }
    const candidate = layout.archiveCandidates(logical)[0]
    const fitting = candidate ? await openArchive(candidate.archive) : null
    const sameKind = Boolean(fitting && !fitting.unreadable && layout.candidateMatches(candidate, fitting.kind, fitting.legacyExtension))
    let exact = true
    try {
      await locate(logical, 'file')
    } catch (error) {
      if (error?.code !== 'ENOENT') {
        const folder = await locate(logical, 'directory').then(() => true, () => false)
        if (folder) return answer({ source: 'folder', readPath: logical })
        throw error
      }
      exact = false
    }
    if (exact) {
      const foreignInk = fitting && !fitting.unreadable && !sameKind && fitting.kind !== 'story'
        && !/\.famd$/iu.test(logical) && !await present(`${candidate.archive.slice(0, -layout.FANOTE_EXTENSION.length)}.famd`)
      return answer({ source: 'file', readPath: logical, ...(sameKind ? { rival: fitting.created } : {}), ...(foreignInk ? { hidden: true } : {}) })
    }
    if (!candidate) return answer({ source: 'none', reason: 'missing' })
    const matching = (found) => Boolean(found && !found.unreadable && layout.candidateMatches(candidate, found.kind, found.legacyExtension))
    const rivalOf = (found) => (sameKind && fitting.archive !== found.archive ? { rival: fitting.created } : {})

    const aliases = await readInternal(root, ALIASES_FILE)
    const alias = aliases?.aliases && Object.prototype.hasOwnProperty.call(aliases.aliases, logical) ? aliases.aliases[logical] : undefined
    // `X.md` -> `X.fanote` (every conversion writes it) says no more than the name does: X.fanote may be a later note, after
    // the converted one was renamed or deleted. The journal or the text on the server has to prove it, as without an alias.
    if (alias !== undefined && alias !== candidate.archive) {
      // An alias names an archive beside the old file. One that is gone or something else is no licence to take X.fanote.
      const beside = typeof alias === 'string' && layout.isFanotePath(alias) && layout.splitPath(alias).dir === layout.splitPath(candidate.archive).dir
      const found = beside ? await openArchive(alias) : null
      if (!found) return answer({ source: 'none', reason: 'missing' })
      if (found.unreadable) return answer({ source: 'none', reason: 'unreadable' })
      return matching(found) ? await archived(found, { proven: true, ...rivalOf(found) }) : answer({ source: 'none', reason: 'missing' })
    }
    // This device's own conversions. Two notes may have had the old name: then the journal proves nothing.
    const journal = await readInternal(root, JOURNAL_FILE)
    const items = Array.isArray(journal?.items) ? journal.items.filter((item) => item && item.mainPath === logical && !NOT_CONVERTED.has(item.state) && !item.companion) : []
    const targets = [...new Set(items.map((item) => item.target))]
    const claims = new Set(items.filter((item) => !item.adopted).map((item) => `${item.target}\n${item.created}`))
    if (targets.length === 1 && claims.size <= 1) {
      const found = await openArchive(targets[0])
      if (matching(found) && items.some((item) => item.adopted || item.created === found.created)) return await archived(found, { proven: true, ...rivalOf(found) })
    }
    if (fitting?.unreadable) return answer({ source: 'none', reason: 'unreadable' })
    return sameKind ? await archived(fitting, { proven: false }) : answer({ source: 'none', reason: 'missing' })
  } catch (error) {
    // A linked folder that is not reachable, a permission, a link: not "gone", only not readable now.
    return answer({ source: 'none', reason: error?.code === 'ENOENT' ? 'missing' : 'unreadable' })
  }
}

module.exports = { lookUpShareSource }
