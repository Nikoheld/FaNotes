'use strict'

/**
 * Writes `.fanotes/fanote-aliases.json` (docs/FANOTE_FORMAT.md 2.5): `{ v: 1, aliases: { "A/X.md": "A/X.fanote" } }`, for
 * every note the conversion or the import turned into an archive. Other devices know from it where a shared note went (the
 * tablet's live links send nothing without it). It is synced and merged per old name.
 *
 * - Written and flushed before the old file goes, so no kill leaves a note without its alias.
 * - An old name stays with the note that had it first.
 * - A list that cannot be read is never written over: every alias in it would be lost, here and through the sync on every
 *   device. It is looked at before the first archive is written (`assertReadable`), and a run that cannot write its alias
 *   stops there, unfinished: an old file that goes without one would leave its shares behind. The next run goes on with it.
 */

const { originalPath } = require('./windowsNames.mjs')
const crypto = require('node:crypto')
const fsp = require('node:fs/promises')
const path = require('node:path')
const { makeFolders } = require('./folder-guard.cjs')
const layout = require('./fanote-layout.cjs')
const { retryWhileBusy } = require('./fs-retry.cjs')

const ALIASES_PATH = '.fanotes/fanote-aliases.json'
const NO_SPACE = new Set(['ENOSPC', 'EDQUOT'])
/** Items whose archive is not (or no longer) the note of the old name. */
const NOT_CONVERTED = new Set(['reverted', 'superseded', 'excluded', 'failed', 'planned'])
const has = (object, key) => Object.prototype.hasOwnProperty.call(object, key)
const UNREADABLE = 'aliases-unreadable'
const unreadable = (cause) => Object.assign(new Error('Die Liste der umbenannten Notizen (.fanotes/fanote-aliases.json) ist beschädigt oder nicht lesbar. Die Umwandlung wartet, bis sie wieder da ist.'), { code: UNREADABLE, cause })

const readRaw = (file) => retryWhileBusy(() => fsp.readFile(file, 'utf8')).catch((error) => {
  if (error?.code === 'ENOENT') return null
  throw unreadable(error)
})

const parse = (raw) => {
  if (raw === null) return { v: 1, aliases: {} }
  let data
  try { data = JSON.parse(raw) } catch (error) { throw unreadable(error) }
  if (data?.v !== 1 || !data.aliases || typeof data.aliases !== 'object' || Array.isArray(data.aliases)) throw unreadable()
  return data
}

/** Throws when the list is there but cannot be read; to be asked before anything of a run is written. */
const assertReadable = async (root) => { parse(await readRaw(path.join(root, ...ALIASES_PATH.split('/')))) }

/** Replaces the list only while it still is `before`. False: the sync (or another program) wrote it meanwhile. */
const replace = async (file, before, data) => {
  await makeFolders(path.dirname(file))
  const temporary = `${file}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`
  try {
    const handle = await fsp.open(temporary, 'wx', 0o600)
    try {
      await handle.writeFile(JSON.stringify(data))
      await handle.sync()
    } finally {
      await handle.close()
    }
    // Windows: a virus scanner or the sync has it open for a moment. Looked at again before every try.
    const done = await retryWhileBusy(async () => {
      if (await readRaw(file) !== before) return false
      await fsp.rename(temporary, file)
      return true
    })
    if (!done) return false
  } finally {
    await fsp.rm(temporary, { force: true }).catch(() => {})
  }
  // The new name itself has to survive a power cut too. Not every system can flush a folder.
  const folder = await fsp.open(path.dirname(file), 'r').catch(() => null)
  if (folder) await folder.sync().catch(() => {}).finally(() => folder.close())
  return true
}

/**
 * Applies `changes`, each `{ from, to }` (the note of the old path `from` is the archive `to` now) or `{ from, to, drop: true }`
 * (it is not any more: only an alias that still says `to` goes). Returns for each whether `from` leads to `to` now.
 */
const updateAliases = async (root, requested) => {
  const changes = requested.map(({ from, to, drop }) => ({ from: originalPath(from), to: originalPath(to), drop }))
  if (!changes.length) return []
  const file = path.join(root, ...ALIASES_PATH.split('/'))
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const raw = await readRaw(file)
    const data = parse(raw)
    const aliases = { ...data.aliases }
    let changed = false
    const result = changes.map(({ from, to, drop }) => {
      const mine = has(aliases, from) && aliases[from] === to
      if (drop) {
        if (mine) { delete aliases[from]; changed = true }
        return false
      }
      if (has(aliases, from)) return mine
      aliases[from] = to
      changed = true
      return true
    })
    if (!changed) return result
    const sorted = Object.fromEntries(Object.entries(aliases).sort(([a], [b]) => (a < b ? -1 : 1)))
    if (await replace(file, raw, { ...data, v: 1, aliases: sorted })) return result
  }
  throw unreadable()
}

/** Two notes of this device had the name `item.mainPath` one after the other: then it leads to neither. */
const nameHadAnother = (items, item) => items.some((other) => other !== item && other.mainPath === item.mainPath
  && !NOT_CONVERTED.has(other.state) && !other.companion && other.contentHash !== item.contentHash)

/**
 * An imported note that became `X (Konflikt …).fanote`: `X.fanote` was another text already and keeps the name. The name
 * tells, not a flag of the item: after a kill the next run finds the finished archive and knows nothing more about it.
 */
const isConflictCopy = ({ mainPath, target }) => target.includes(' (Konflikt ')
  && target.slice(0, -layout.FANOTE_EXTENSION.length) !== mainPath.slice(0, mainPath.lastIndexOf('.'))

const quietly = async (log, item, work) => {
  try { return await work() } catch (error) {
    if (NO_SPACE.has(error?.code)) throw error
    log('fanote aliases: the list stays as it is', { path: item?.mainPath, error: String(error?.message || error) })
    return undefined
  }
}

/**
 * Right before the old files of `item` go (its archive is written and checked). `items`: the journal. Sets `item.alias`: true,
 * the old name leads to this note; false, it is another one's. Throws (`UNREADABLE`, or no space) when the list cannot be
 * written: the old files stay then. `instead`: an archive of an older version of the same file that has the name until now.
 */
const claimAlias = async (root, items, item, instead = null) => {
  if (item.alias !== undefined) return
  const drop = nameHadAnother(items, item)
  try {
    const answer = await updateAliases(root, [...(instead ? [{ from: item.mainPath, to: instead, drop: true }] : []), { from: item.mainPath, to: item.target, drop }])
    item.alias = answer.at(-1)
  } catch (error) {
    throw NO_SPACE.has(error?.code) || error?.code === UNREADABLE ? error : unreadable(error)
  }
}

/** The archives of `items` went back to old files, or out of the vault again. */
const dropAliases = async (root, items, log = () => {}) => {
  const own = items.filter((item) => item.alias === true)
  if (!own.length) return
  const answer = await quietly(log, own[0], () => updateAliases(root, own.map((item) => ({ from: item.mainPath, to: item.target, drop: true }))))
  if (answer) for (const item of own) delete item.alias
}

/**
 * Aliases for notes that were converted without one (by an earlier version), in one write. Only for an archive that is still the converted note: `created` never changes and tells two notes of a name apart.
 * `mayHave(item)`: whether the old name is this note's at all. Returns whether an item was changed.
 */
const catchUp = async (root, items, { peek, mayHave, log = () => {} }) => {
  const open = items.filter((item) => item.state === 'removed' && item.alias === undefined && !item.companion && layout.isFanotePath(item.target))
  const found = []
  for (const item of open) {
    const summary = await peek(item).catch(() => null)
    // Not readable, or not there (its share can be away): asked again with the next run. Another note by now: never again.
    if (!summary || summary.error) continue
    const same = Boolean(summary.kind) && !nameHadAnother(items, item) && (item.adopted || summary.created === item.created) && await mayHave(item).catch(() => null)
    if (same === null) continue
    if (same) found.push(item)
    else item.alias = false
  }
  const answers = found.length ? await quietly(log, found[0], () => updateAliases(root, found.map((item) => ({ from: item.mainPath, to: item.target })))) : []
  if (answers) found.forEach((item, index) => { item.alias = answers[index] })
  return open.some((item) => item.alias !== undefined)
}

module.exports = { ALIASES_PATH, UNREADABLE, assertReadable, catchUp, claimAlias, dropAliases, isConflictCopy, updateAliases }
