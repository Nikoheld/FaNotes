'use strict'

// The records of the .fanote conversion and the importer in `.fanotes`: the conversion's journal, the folders with the
// old files, the list of old names (docs/FANOTE_FORMAT.md 11). A damaged record is reported, never put aside, and an
// unfinished one is only shown.

const path = require('node:path')
const { ALIASES_PATH, BACKUP_INFO, BACKUP_ROOT, JOURNAL_PATH, abs } = require('../../fanote-import.cjs')
const { isObject, listDir, readJson, readText, sizeOf } = require('../readonly.cjs')
const { time, word } = require('./profile.cjs')

const MB = 1024 * 1024
const RUN = /^[a-z0-9-]{8,64}$/u
const STATES = ['planned', 'written', 'verified', 'removed', 'reverted', 'superseded', 'excluded', 'failed']
const OPEN = new Set(['planned', 'written', 'verified'])
const inVault = (value) => typeof value === 'string' && value.length > 0 && value.length <= 1024 && !value.includes('\0') && !/^(?:[/\\]|[A-Za-z]:)/u.test(value) && !value.split(/[/\\]/u).includes('..')

const readAliases = (root) => {
  const { value, missing, error } = readJson(abs(root, ALIASES_PATH), 16 * MB)
  if (missing) return { entries: [], unsafe: 0 }
  if (error || value?.v !== 1 || !isObject(value.aliases)) return { entries: [], unsafe: 0, error: error ?? 'damaged' }
  const all = Object.entries(value.aliases)
  const entries = all.filter(([from, to]) => inVault(from) && inVault(to)).map(([from, to]) => ({ from, to }))
  return { entries, unsafe: all.length - entries.length }
}

function readConversions(root) {
  const { value, missing, error } = readJson(abs(root, JOURNAL_PATH), 64 * MB)
  const usable = isObject(value) && Array.isArray(value.items)
  const runs = Object.entries(usable && isObject(value.migrations) ? value.migrations : {}).filter(([id, run]) => RUN.test(id) && isObject(run)).map(([id, run]) => ({
    run: id, mode: word(run.mode), startedAt: time(run.startedAt), finishedAt: time(run.finishedAt), undoStartedAt: time(run.revertStartedAt), undoneAt: time(run.revertedAt), undoGivenUpAt: time(run.revertGivenUpAt), notes: Number.isFinite(run.notes) ? run.notes : null,
  }))
  const items = (usable ? value.items : []).filter((item) => isObject(item) && inVault(item.mainPath) && (item.target === null || item.target === undefined || inVault(item.target))).map((item) => ({
    run: RUN.test(item.migrationId) ? item.migrationId : null, kind: word(item.kind), from: item.mainPath, to: item.target ?? null, desired: inVault(item.desired) ? item.desired : null, byImport: item.naming === 'import',
    state: STATES.includes(item.state) ? item.state : 'other', open: OPEN.has(item.state), attempts: Number.isFinite(item.attempts) ? item.attempts : 0, error: typeof item.error === 'string' ? item.error.slice(0, 400) : null, undoneAs: inVault(item.revertedAs?.mainPath) ? item.revertedAs.mainPath : null,
    companion: Boolean(item.companion), files: isObject(item.legacy) ? Object.keys(item.legacy).filter(inVault) : [],
  }))
  const backups = listDir(abs(root, BACKUP_ROOT)).filter((item) => item.isDirectory() && RUN.test(item.name)).map((item) => {
    const folder = path.join(abs(root, BACKUP_ROOT), item.name)
    const { value: info, error: damaged } = readJson(path.join(folder, BACKUP_INFO), MB)
    const imported = []
    let text = ''
    try { text = readText(path.join(folder, '.import-log.jsonl'), 64 * MB) } catch { /* a conversion has none */ }
    for (const line of text.split('\n')) {
      let entry = null
      try { entry = JSON.parse(line) } catch { continue }
      if (inVault(entry?.mainPath) && inVault(entry.target)) imported.push({ from: entry.mainPath, to: entry.target, conflict: Boolean(entry.conflict), adopted: Boolean(entry.adopted), companion: Boolean(entry.companion), cancelled: Boolean(entry.cancelled) })
    }
    const inner = (name) => sizeOf(path.join(folder, name)).files
    return { run: item.name, kind: info?.kind === 'import' ? 'import' : 'conversion', ...(damaged ? { error: damaged } : {}), createdAt: time(info?.createdAt), finishedAt: time(info?.finishedAt), ...sizeOf(folder), leaving: inner('.leaving'), superseded: inner('superseded'), imported }
  })
  const aside = listDir(abs(root, '.fanotes')).filter((item) => /\.damaged-/u.test(item.name)).length
  return { found: !missing, error: error ?? (missing || usable ? null : 'damaged'), damagedCopies: aside, runs, items, backups, linkedLeftovers: listDir(abs(root, '.fanotes/linked-leftovers')).filter((item) => item.isDirectory()).length, aliases: readAliases(root) }
}

module.exports = { inVault, readConversions }
