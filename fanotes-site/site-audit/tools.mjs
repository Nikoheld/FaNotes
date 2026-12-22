// The one table of commands of the server audit, for the command line and for MCP.

import { say } from './frame.mjs'
import { folderSync } from './folder.mjs'
import { logReport } from './log.mjs'
import { errorReport, performanceReport, usageReport } from './stats.mjs'
import { backups, disk, integrity, shareStores, STORES, storeTables, syncStore } from './stores.mjs'
import { drift, health, UNITS } from './system.mjs'
import { folder, root } from './read.mjs'

const seconds = { type: 'integer', min: 1, max: 3600, default: 120, about: 'Time the check may take; what it did not reach is marked.' }
const limit = { type: 'integer', min: 1, max: 500, default: 50, about: 'Rows in one answer.' }
const cursor = { type: 'integer', min: 0, max: 10_000_000, about: 'Where to go on: "next" of the answer before.' }
const days = { type: 'integer', min: 1, max: 400, default: 30, about: 'How far back; rounded up to 7, 30, 90 or 400.' }
const hours = { type: 'integer', min: 1, max: 2160, default: 24, about: 'How far back; rounded up to 24, 168, 720 or 2160.' }

// ---------------------------------------------------------------- findings

const SEVERITY = ['high', 'medium', 'low']
say(...SEVERITY, 'server', 'service', 'disk', 'store', 'accounts', 'backups', 'log', 'devices', 'folder-sync', 'program', 'not-readable', 'not-asked', 'out-of-time', 'failed')

const finding = (severity, id, times, next, extra = {}) => ({ severity: say(severity), id: say(id), count: times, next: say(next), ...extra })

/** Everything once, quickly, with what to ask next. */
const audit = async (ctx) => {
  const found = []
  const notChecked = []
  const checked = []
  /** One area after the other; one that fails does not take the others with it. */
  const area = async (name, tool, judge) => {
    say(name)
    if (Date.now() > ctx.deadline) { notChecked.push({ area: name, why: 'out-of-time' }); return }
    let result
    try { result = await tool({ ...ctx, args: {} }) } catch { notChecked.push({ area: name, why: 'failed' }); return }
    const why = judge(result.data, result)
    if (why) notChecked.push({ area: name, why: say(why) })
    else checked.push(name)
  }
  const add = (condition, ...args) => { if (condition) found.push(finding(...args)) }

  await area('service', health, (data) => {
    if (data.live === 'not-asked') return 'not-asked'
    const units = data.units.filter((unit) => unit.state === 'ok' && unit.load === 'loaded')
    for (const unit of units) {
      add(unit.active === 'failed' || unit.lastResult !== 'success' && unit.lastResult !== 'other', 'high', 'unit-failed', 1, 'health', { unit: unit.unit })
      add(unit.active !== 'active' && /^(?:fanotes-site\.service|fanotes-folder-sync\.service|nginx\.service|fanotes-sync-backup\.timer)$/u.test(unit.unit), 'high', 'unit-not-running', 1, 'health', { unit: unit.unit })
      add(unit.restarts > 0, 'medium', 'unit-restarted', unit.restarts, 'log --section errors', { unit: unit.unit })
      add(unit.needsDaemonReload, 'low', 'unit-file-changed', 1, 'health', { unit: unit.unit })
    }
    add(data.server.state !== 'ok', 'high', 'server-does-not-answer', 1, 'health')
    add(data.server.gradePoller?.overdue > 0, 'medium', 'grade-checks-overdue', data.server.gradePoller?.overdue, 'health')
    add(data.server.gradePoller?.needsReauth > 0, 'low', 'grade-logins-to-renew', data.server.gradePoller?.needsReauth, 'health')
    return data.units.every((unit) => unit.state !== 'ok') ? 'not-readable' : null
  })
  await area('disk', disk, (data) => {
    add(data.stores.some((item) => item.refusingUploads), 'high', 'disk-refuses-uploads', 1, 'disk')
    add(data.growth.daysUntilRefusal !== null && data.growth.daysUntilRefusal < 30, 'medium', 'disk-full-within-30-days', data.growth.daysUntilRefusal, 'disk')
    const hidden = data.stores.filter((item) => item.state === 'not-allowed').length
    add(hidden > 0, 'low', 'stores-not-readable', hidden, 'stores')
    return data.stores.every((item) => item.state !== 'ok') ? 'not-readable' : null
  })
  await area('store', integrity, (data, result) => {
    add(data.totals.missing > 0, 'high', 'blobs-missing', data.totals.missing, 'integrity --verify')
    add(data.totals.wrongSize > 0, 'high', 'blobs-wrong-size', data.totals.wrongSize, 'integrity --verify')
    add(data.totals.damagedTables > 0, 'high', 'file-tables-damaged', data.totals.damagedTables, 'integrity')
    add(data.totals.orphans > 0, 'low', 'blobs-without-row', data.totals.orphans, 'integrity')
    const damaged = data.stores.reduce((sum, item) => sum + item.damaged + item.damagedLines, 0) + data.totals.badLogLines
    add(damaged > 0, 'medium', 'damaged-records', damaged, 'integrity')
    if (data.state !== 'ok') return 'not-readable'
    return result.complete ? null : 'out-of-time'
  })
  await area('accounts', syncStore, (data) => {
    add(data.totals.quarantine > 0, 'low', 'uploads-in-quarantine', data.totals.quarantine, 'sync')
    add(data.totals.held > 0, 'low', 'held-bodies', data.totals.held, 'sync')
    add(data.totals.damagedAccounts > 0, 'high', 'accounts-unreadable', data.totals.damagedAccounts, 'sync')
    return data.state === 'ok' ? null : 'not-readable'
  })
  await area('backups', backups, (data) => {
    if (data.state !== 'ok') return 'not-readable'
    add(!data.count, 'high', 'no-backup', 1, 'backups')
    add(data.late === true, 'high', 'backup-late', 1, 'backups --verify')
    add(data.unfinished > 0, 'medium', 'backup-unfinished', data.unfinished, 'backups')
    return null
  })
  await area('log', logReport, (data) => {
    if (data.source.state !== 'ok') return data.source.state === 'not-asked' ? 'not-asked' : 'not-readable'
    const serverErrors = data.byStatus.find((row) => row.what === '5xx')?.count ?? 0
    add(serverErrors > 0, 'medium', 'server-errors', serverErrors, 'log --section errors')
    for (const fault of data.errors.serverFaults) add(true, 'medium', 'server-faults', fault.count, 'log --section errors', { route: fault.what })
    const refused = data.uploads.refused.filter((row) => row.why !== 'conflict').reduce((sum, row) => sum + row.count, 0)
    add(refused > 0, 'medium', 'uploads-refused', refused, 'log --section uploads')
    add(data.conflicts.repeatWarnings > 0, 'medium', 'repeated-conflicts', data.conflicts.filesRepeated, 'log --section conflicts')
    return null
  })
  await area('devices', errorReport, (data) => {
    if (data.diagnostics.state !== 'ok') return 'not-readable'
    const crashes = data.errors.groups.filter((group) => group.from === 'crash').reduce((sum, group) => sum + group.count, 0)
    add(crashes > 0, 'medium', 'app-crashes-reported', crashes, 'errors')
    add(data.bugReports.lastWeek > 0, 'low', 'bug-reports-this-week', data.bugReports.lastWeek, 'errors')
    return null
  })
  await area('folder-sync', folderSync, (data) => {
    if (!data.status) return 'not-readable'
    const { status } = data
    add(!['ok', 'syncing', 'starting'].includes(status.state), 'high', 'folder-sync-not-ok', 1, 'folder-sync', { state: status.state, reason: status.reason })
    add(status.heldDeletions > 0, 'high', 'folder-sync-holds-deletions', status.heldDeletions, 'folder-sync')
    const stuck = status.notSynced.reduce((sum, row) => sum + row.count, 0)
    add(stuck > 0, 'medium', 'folder-sync-files-not-synced', stuck, 'folder-sync')
    add(data.totals.failedRounds > 0, 'medium', 'folder-sync-failed-rounds', data.totals.failedRounds, 'folder-sync')
    return null
  })
  if (ctx.options.manifest) {
    await area('program', drift, (data) => {
      if (data.state !== 'ok') return 'not-readable'
      add(data.changedCount + data.missingCount > 0, 'medium', 'program-differs-from-main', data.changedCount + data.missingCount, 'drift')
      return null
    })
  } else notChecked.push({ area: say('program'), why: 'not-asked' })

  found.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity) || a.id.localeCompare(b.id))
  return { complete: notChecked.length === 0, data: { findings: found, checked: [...new Set(checked)], notChecked } }
}

// ---------------------------------------------------------------- the table

const overview = async (ctx) => {
  const stores = STORES.map(([name]) => ({ store: say(name), state: folder(root(ctx.folders[name])).state }))
  stores.push({ store: say('folder-sync'), state: folder(root(ctx.options.stateDir)).state })
  return {
    data: {
      looksAt: say(ctx.live ? 'the running server' : 'a copy'),
      stores,
      units: ctx.live ? UNITS.map((unit) => say(unit)) : [],
      commands: TOOLS.map((tool) => say(tool.name.replace(/_/gu, '-'))),
      start: say('audit'),
      tips: [
        say('A store that is "not-allowed" needs the user that owns it (www-data; fanotes-sync for the folder sync).'),
        say('The service log needs a user that may read the journal, or: journalctl -u fanotes-site -o cat | ... log --log -'),
      ],
    },
  }
}

export const TOOLS = [
  { name: 'overview', about: 'What can be asked, which stores this user can read, first steps.', params: {}, run: overview },
  { name: 'audit', about: 'Start here: everything once, findings by severity, each with what to ask next.', params: { seconds }, run: audit },
  { name: 'health', about: 'Services and processes (systemd), memory, restarts, the health answer of the site, configured limits.', params: {}, run: health },
  { name: 'disk', about: 'Sizes per store, free space, the reserve below which uploads are refused, growth.', params: { seconds }, run: disk },
  { name: 'stores', about: 'Every store: files, bytes, ages, leftovers, links.', params: { seconds }, run: storeTables },
  { name: 'integrity', about: 'Do the files parse, does every row have its blob? --verify also hashes every blob (slow, gentle).', params: { verify: { type: 'boolean', about: 'Also compare the SHA-256 of every blob.' }, seconds, limit, cursor }, run: integrity },
  { name: 'sync', about: 'Sync store: totals, client versions, and rows (pseudonyms) for accounts that need a look.', params: { seconds, limit, cursor }, run: syncStore },
  { name: 'shares', about: 'Share links and shares between accounts, as counts.', params: { seconds }, run: shareStores },
  { name: 'log', about: 'The service log: errors, refused uploads and why, conflicts; requests and durations from hours with three or more accounts.', params: { hours, section: { type: 'enum', values: ['all', 'requests', 'conflicts', 'uploads', 'errors'], default: 'all', about: 'One part only.' }, limit, cursor }, run: logReport },
  { name: 'errors', about: 'Errors, crashes and failed updates the apps reported; numbers of bug reports.', params: { days, seconds }, run: errorReport },
  { name: 'performance', about: 'Start time, pen delay, freezes and memory from the diagnostics data.', params: { days, seconds }, run: performanceReport },
  { name: 'usage', about: 'Visits, opens and downloads as the site counts them.', params: { days }, run: usageReport },
  { name: 'backups', about: 'Sync backups: age, size, count. --verify reads the newest one against its own file tables.', params: { verify: { type: 'boolean', about: 'Are the records and blobs of the newest backup there and complete?' }, hash: { type: 'boolean', about: 'The same and compare the SHA-256 of every blob.' }, seconds }, run: backups },
  { name: 'folder_sync', about: 'The folder sync service: state, signed in, rounds, changes, conversions, errors.', params: { hours, limit, cursor }, run: folderSync },
  { name: 'drift', about: 'Installed program files against a list made from main (--manifest).', params: {}, run: drift },
]
say(...TOOLS.map((tool) => tool.name.replace(/_/gu, '-')))
export const toolOf = (name) => TOOLS.find((tool) => tool.name === String(name).replace(/-/gu, '_'))
