'use strict'

// The records of the .fanote conversion and the importer in `.fanotes`: the conversion's journal, the folders with the
// old files, the list of old names (docs/FANOTE_FORMAT.md 11). A damaged record is reported, never put aside, and an
// unfinished one is only shown.

const { ALIASES_PATH, BACKUP_INFO, BACKUP_ROOT, JOURNAL_PATH } = require('../../fanote-import.cjs')
const { own } = require('../own-words.cjs')
const { unreadable } = require('../core.cjs')
const { isObject, listDir, readJson, readText, rootOf, sizeOf, statOf, unknownNow, wordOf } = require('../readonly.cjs')
const { time } = require('./profile.cjs')

const MB = 1024 * 1024
/** As the converter and the importer make them (randomBytes(16)). */
const RUN = /^[0-9a-f]{32}$/u
const STATES = ['planned', 'written', 'verified', 'removed', 'reverted', 'superseded', 'excluded', 'failed']
const OPEN = new Set(['planned', 'written', 'verified'])
const inVault = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0') && !/^(?:[/\\]|[A-Za-z]:)/u.test(value) && !value.split(/[/\\]/u).includes('..')

/** The latest of some times, or null: when anybody last worked on a record. */
const latest = (...times) => { const known = times.map((at) => (typeof at === 'number' ? at : Date.parse(at))).filter(Number.isFinite); return known.length ? Math.max(...known) : null }

const readAliases = (vault) => {
  const { value, missing, error } = readJson(rootOf(vault).at(ALIASES_PATH), 16 * MB)
  if (missing) return { entries: [], unsafe: 0 }
  if (error || value?.v !== 1 || !isObject(value.aliases)) return { entries: [], unsafe: 0, error: error ?? 'damaged' }
  const all = Object.entries(value.aliases)
  const entries = all.filter(([from, to]) => inVault(from) && inVault(to)).map(([from, to]) => ({ from, to }))
  return { entries, unsafe: all.length - entries.length }
}

/** The notes an import wrote down: the last line of each counts, unless a later one takes it back. */
const logged = (text) => {
  const items = new Map()
  for (const line of text.split('\n')) {
    let item = null
    try { item = JSON.parse(line) } catch { continue }
    if (item?.cancelled) items.delete(item.cancelled)
    else if (isObject(item) && inVault(item.mainPath)) items.set(item.mainPath, item)
  }
  return [...items.values()]
}
/** Checksum the note's own file had. */
const hashOf = (item) => (isObject(item.legacy) && /^[0-9a-f]{64}$/u.test(item.legacy[item.mainPath]) ? item.legacy[item.mainPath] : null)

function readConversions(vault, late = () => false) {
  const root = rootOf(vault)
  const { value, missing, error } = readJson(root.at(JOURNAL_PATH), 64 * MB)
  const written = statOf(root.at(JOURNAL_PATH))?.mtimeMs
  const usable = isObject(value) && Array.isArray(value.items)
  const runs = Object.entries(usable && isObject(value.migrations) ? value.migrations : {}).filter(([id, run]) => RUN.test(id) && isObject(run)).map(([id, run]) => ({
    run: id, mode: typeof run.mode !== 'string' ? null : ['initial', 'straggler'].includes(run.mode) ? run.mode : 'other', startedAt: time(run.startedAt), finishedAt: time(run.finishedAt), undoStartedAt: time(run.revertStartedAt), undoneAt: time(run.revertedAt), undoGivenUpAt: time(run.revertGivenUpAt), notes: Number.isFinite(run.notes) ? run.notes : null, touchedAt: latest(written, run.startedAt, run.revertStartedAt),
  }))
  const items = (usable ? value.items : []).filter((item) => isObject(item) && inVault(item.mainPath) && (item.target === null || item.target === undefined || inVault(item.target))).map((item) => ({
    run: RUN.test(item.migrationId) ? item.migrationId : null, kind: ['markdown', 'famd', 'pdf', 'story'].includes(item.kind) ? item.kind : 'other', from: item.mainPath, to: item.target ?? null, desired: inVault(item.desired) ? item.desired : null, byImport: item.naming === 'import',
    state: STATES.includes(item.state) ? item.state : 'other', open: OPEN.has(item.state), attempts: Number.isFinite(item.attempts) ? item.attempts : 0, error: typeof item.error === 'string' ? item.error : null, undoneAs: inVault(item.revertedAs?.mainPath) ? item.revertedAs.mainPath : null,
    sha256: hashOf(item), companion: Boolean(item.companion), files: isObject(item.legacy) ? Object.keys(item.legacy).filter(inVault) : [],
  }))
  const folders = listDir(root.at(BACKUP_ROOT)).filter((item) => item.isDirectory())
  const backups = folders.filter((item) => RUN.test(item.name)).map((item) => {
    const folder = root.at(BACKUP_ROOT).at(item.name)
    const { value: info, error: damaged } = readJson(folder.at(BACKUP_INFO), MB)
    const imported = []
    let text = ''
    let unread = null
    // A conversion has none.
    try { text = readText(folder.at('.import-log.jsonl'), 64 * MB) } catch (problem) { if (wordOf(problem) !== 'gone') unread = wordOf(problem) }
    for (const entry of logged(text)) if (inVault(entry.target)) imported.push({ from: entry.mainPath, to: entry.target, sha256: hashOf(entry), conflict: Boolean(entry.conflict), adopted: Boolean(entry.adopted), companion: Boolean(entry.companion) })
    const inner = (name) => sizeOf(folder.at(name), late).files
    const touched = (name) => statOf(name ? folder.at(name) : folder)?.mtimeMs
    return {
      run: item.name, kind: info?.kind === 'import' ? 'import' : 'conversion', ...(damaged ?? unread ? { error: damaged ?? unread } : {}), createdAt: time(info?.createdAt), finishedAt: time(info?.finishedAt), touchedAt: latest(info?.createdAt, touched(), touched('.leaving'), touched('.import-log.jsonl')),
      ...sizeOf(folder, late), leaving: inner('.leaving'), superseded: inner('superseded'), imported,
    }
  })
  const inside = listDir(root.at('.fanotes'))
  const linked = inside.filter((item) => item.isSymbolicLink()).length + (statOf(root)?.isDirectory() && listDir(root).some((item) => item.name === '.fanotes' && item.isSymbolicLink()) ? 1 : 0)
  const aside = inside.filter((item) => /\.damaged-/u.test(item.name)).length
  return { found: !missing, touchedAt: written ?? null, error: error ?? (missing || usable ? null : 'damaged'), damagedCopies: aside, runs, items, backups, otherBackups: folders.length - backups.length, linkedInside: linked, linkedLeftovers: listDir(root.at('.fanotes/linked-leftovers')).filter((item) => item.isDirectory()).length, aliases: readAliases(vault) }
}

/**
 * Every old file a conversion or an import put aside, with the checksum it wrote down: `{ run, note, file, at, sha256 }`,
 * `at` below the vault. As fanote-convert.cjs `backupPathOf` and fanote-import.cjs `backUp` name them. Only runs whose
 * folder is there: the user can delete one. Pictures a run left where they were (`keep`) are in none.
 */
function readRecorded(vault, backups) {
  const root = rootOf(vault)
  const found = new Map()
  const add = (run, item) => {
    if (!isObject(item?.legacy) || !inVault(item.mainPath)) return
    const inner = typeof item.backupSub === 'string' && /^[a-z0-9-]{1,64}$/u.test(item.backupSub) ? `${item.backupSub}/` : ''
    for (const [file, sha256] of Object.entries(item.legacy)) {
      const name = isObject(item.backupNames) && typeof item.backupNames[file] === 'string' ? item.backupNames[file] : file
      if (!inVault(file) || !inVault(name) || !/^[0-9a-f]{64}$/u.test(sha256) || (Array.isArray(item.keep) && item.keep.includes(file))) continue
      const at = `${BACKUP_ROOT}/${run}/${inner}${name}`
      found.set(at, { run, note: item.mainPath, file, at, sha256 })
    }
  }
  const { value, error } = readJson(root.at(JOURNAL_PATH), 64 * MB)
  // Without it nothing would be compared, and that would look like "all in order".
  if (unknownNow(error)) throw unreadable('The record of the conversions', error)
  const runs = new Map(backups.map((run) => [run.run, run]))
  for (const item of Array.isArray(value?.items) ? value.items : []) if (isObject(item) && item.state === 'removed' && item.naming !== 'import' && runs.has(item.migrationId)) add(item.migrationId, item)
  for (const { run, kind } of backups) {
    if (kind !== 'import') continue
    let text = ''
    try { text = readText(root.at(`${BACKUP_ROOT}/${run}/.import-log.jsonl`), 64 * MB) } catch (problem) { const word = wordOf(problem); if (unknownNow(word)) throw unreadable('The record of an import', word); continue }
    for (const item of logged(text)) add(run, item)
  }
  return [...found.values()].sort((left, right) => (left.at < right.at ? -1 : 1))
}

/** What the user converted back: path of the note -> the checksums its files had. The importer leaves such a note alone. */
function readReverted(vault) {
  const { value, error } = readJson(rootOf(vault).at(JOURNAL_PATH), 64 * MB)
  if (unknownNow(error)) throw unreadable('The record of the conversions', error)
  const out = new Map()
  for (const item of Array.isArray(value?.items) ? value.items : []) {
    if (item?.state !== 'reverted') continue
    for (const note of [item, item.revertedAs]) if (inVault(note?.mainPath) && isObject(note.legacy)) out.set(note.mainPath, [...(out.get(note.mainPath) ?? []), note.legacy])
  }
  return out
}

module.exports = { inVault, readAliases, readConversions, readRecorded, readReverted }
