#!/usr/bin/env node
// Aggregates the opt-in diagnostics stored by diagnostics-api.mjs.
//   node scripts/diagnostics-report.mjs [--dir /var/lib/fanotes-diagnostics] [--days 30] [--json] [--all] [--app ../fanotes]
// Installs seen on one day only are mostly automated runs of versions that still sent (a fresh profile each time), or
// people who have just begun. They are counted but left out of the numbers; --all takes them in.
// --app names the app's source folder: shown errors then read as the app's sentence instead of a hash.
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))] : null)

/** Installs with reports on at least two days. */
export const recurringInstalls = (records) => {
  const days = new Map()
  for (const record of records) {
    if (!record) continue
    const known = days.get(record.installId) ?? new Set()
    known.add(new Date(record.receivedAt).toISOString().slice(0, 10))
    days.set(record.installId, known)
  }
  return new Set([...days].filter(([, seen]) => seen.size > 1).map(([id]) => id))
}

/** hash -> sentence for the shown errors, from the app's own catalog and templates. Empty when the source is not here. */
export const errorSentences = async (appDirectory) => {
  try {
    const { hashText } = await import(pathToFileURL(join(appDirectory, 'src/lib/diagnostics.mjs')).href)
    const catalog = Object.keys(JSON.parse(await fs.readFile(join(appDirectory, 'resources/i18n/en.json'), 'utf8')))
    const rules = [...(await fs.readFile(join(appDirectory, 'src/lib/uiTemplates.ts'), 'utf8')).matchAll(/^ {2}\['((?:[^'\\]|\\.)*)', '/gmu)].map((match) => match[1].replace(/\\(.)/gu, '$1'))
    return new Map([...catalog, ...rules].map((text) => [hashText(text), text]))
  } catch { return new Map() }
}

const median = (values) => percentile([...values].sort((a, b) => a - b), 0.5)

/** options: installs (a Set: only these count), sentences (from errorSentences). */
export const aggregate = (records, sinceMs = 0, { installs: only = null, sentences = new Map() } = {}) => {
  const installs = new Set()
  const versions = new Map()
  const platforms = new Map()
  const errors = new Map()
  const features = new Map()
  const logErrors = new Map()
  const crashes = new Map()
  const penP50 = []
  const stallBatches = []
  const stallPhases = new Map()
  const gpuSetups = new Map()
  const gpuByInstall = new Map()
  const startups = []
  const notes = []
  let reports = 0
  let comments = 0
  let leftOut = 0
  const leftOutInstalls = new Set()
  const phases = new Map()
  const slowest = []
  const lagLengths = new Map()
  const lagOps = new Map()
  let pauses = 0
  const sync = { cycles: 0, conflicts: 0, merged: 0, copies: 0, resolved: 0, omitted: 0 }
  const syncErrors = new Map()
  const syncDays = new Set()
  const conflicts = { version: new Map(), kind: new Map(), reason: new Map(), outcome: new Map(), type: new Map(), platforms: new Map(), context: new Map(), cases: new Map(), resolveTime: new Map(), repeated: 0, entries: 0 }
  const updates = { downloaded: 0, installed: 0 }
  const updateFailures = new Map()
  const bump = (map, key, by = 1) => map.set(key, (map.get(key) || 0) + by)
  for (const record of records) {
    if (!record || record.receivedAt < sinceMs) continue
    if (only && !only.has(record.installId)) { leftOut += 1; leftOutInstalls.add(record.installId); continue }
    reports += 1
    installs.add(record.installId)
    bump(versions, record.app?.version || '?')
    bump(platforms, record.app?.platform || '?')
    if (record.comment) comments += 1
    for (const [key, count] of Object.entries(record.usage?.errors ?? {})) bump(errors, key, count)
    for (const [key, count] of Object.entries(record.usage?.counters ?? {})) bump(features, key, count)
    for (const entry of record.logs ?? []) {
      const frame = entry.frames?.[0]
      bump(logErrors, `${entry.class}${entry.code ? ` ${entry.code}` : ''} #${entry.hash}${frame ? ` @ ${frame.file}:${frame.line}${frame.col ? `:${frame.col}` : ''}` : ''}${sentences.has(entry.template) ? `  ${sentences.get(entry.template).slice(0, 110)}` : ''}`)
    }
    for (const entry of record.crashes ?? []) {
      const frame = entry.frames?.[0]
      bump(crashes, `${entry.type} ${entry.process}${entry.reason ? ` ${entry.reason}` : ''} ${entry.class} #${entry.hash}${frame ? ` @ ${frame.file}:${frame.line}` : ''}`, entry.count || 1)
    }
    const gpu = record.perf?.memory?.gpu
    if (gpu) gpuByInstall.set(`${record.installId}`, `${record.app?.platform || '?'} ${gpu.ozone} canvas ${gpu.canvas2d}, compositing ${gpu.compositing}, raster ${gpu.rasterization}, webgl ${gpu.webgl}`)
    if (record.perf?.penLatency?.p50) penP50.push(record.perf.penLatency.p50)
    if (record.perf?.stalls) {
      stallBatches.push(record.perf.stalls)
      for (const [phase, count] of Object.entries(record.perf.stalls.byPhase ?? {})) if (count) bump(stallPhases, phase, count)
      const lag = record.perf.stalls.mainLag
      for (const [length, count] of Object.entries(lag?.lengths ?? {})) bump(lagLengths, length, count)
      for (const [op, count] of Object.entries(lag?.ops ?? {})) bump(lagOps, op, count)
      pauses += lag?.paused ?? 0
    }
    for (const [phase, ms] of Object.entries(record.perf?.startup?.phases ?? {})) phases.set(phase, [...(phases.get(phase) ?? []), ms])
    if (record.perf?.startup?.slowest) slowest.push({ version: record.app?.version || '?', platform: record.app?.platform || '?', ...record.perf.startup.slowest })
    for (const { day, errors: failed, ...counts } of record.sync?.days ?? []) {
      for (const key of Object.keys(sync)) sync[key] += counts[key] ?? 0
      for (const [word, count] of Object.entries(failed ?? {})) bump(syncErrors, word, count)
      if (counts.cycles || counts.conflicts) syncDays.add(`${record.installId}|${day}`)
    }
    for (const entry of record.sync?.conflicts ?? []) {
      const version = entry.appVersion || record.app?.version || '?'
      if (entry.outcome.startsWith('resolved-')) { bump(conflicts.resolveTime, `${entry.outcome} after ${entry.resolveTime}`); continue }
      conflicts.entries += 1
      if (entry.repeat) conflicts.repeated += 1
      bump(conflicts.version, version)
      bump(conflicts.kind, entry.kind)
      bump(conflicts.type, entry.type)
      bump(conflicts.outcome, entry.outcome)
      bump(conflicts.platforms, `${entry.localPlatform} / ${entry.remotePlatform}`)
      bump(conflicts.context, `note ${entry.note}, base ${entry.base} ${entry.baseAge}${entry.first === 'no' ? '' : `, first sync after ${entry.first}`}`)
      // Only what the sync could not settle itself asks for a reason.
      if (entry.outcome === 'copy') {
        bump(conflicts.reason, entry.reason)
        bump(conflicts.cases, `${version}  ${entry.kind}  ${entry.type}  ${entry.reason}`)
      }
    }
    for (const { failed, ...counts } of record.updates?.days ?? []) {
      for (const key of Object.keys(updates)) updates[key] += counts[key] ?? 0
      for (const [word, count] of Object.entries(failed ?? {})) bump(updateFailures, word, count)
    }
    if (record.perf?.startup?.medianMs) startups.push(record.perf.startup.medianMs)
    else if (record.usage?.perf?.startupMs) startups.push(record.usage.perf.startupMs)
    if (record.usage?.vault) notes.push(record.usage.vault.notes)
  }
  startups.sort((a, b) => a - b)
  penP50.sort((a, b) => a - b)
  notes.sort((a, b) => a - b)
  for (const setup of gpuByInstall.values()) bump(gpuSetups, setup)
  const top = (map, n = 15) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n)
  return {
    reports, installs: installs.size, comments,
    leftOut: { reports: leftOut, installs: leftOutInstalls.size },
    startPhasesMs: Object.fromEntries([...phases].map(([phase, values]) => [phase, median(values)])),
    slowestStarts: slowest.sort((a, b) => (b.shell ?? 0) - (a.shell ?? 0)).slice(0, 8),
    mainLag: { lengths: top(lagLengths), ops: top(lagOps), pausesLeftOut: pauses },
    sync: { ...sync, activeDays: syncDays.size, conflictsPerActiveDay: syncDays.size ? Math.round((sync.conflicts / syncDays.size) * 100) / 100 : null, copiesPerActiveDay: syncDays.size ? Math.round((sync.copies / syncDays.size) * 100) / 100 : null, errors: top(syncErrors) },
    conflicts: { ...Object.fromEntries(Object.entries(conflicts).map(([key, value]) => [key, value instanceof Map ? top(value) : value])) },
    updates: { ...updates, failed: top(updateFailures) },
    versions: top(versions), platforms: top(platforms),
    topErrors: top(errors), topLogMessages: top(logErrors), topCrashes: top(crashes), penLatencyP50Ms: { p50: percentile(penP50, 0.5), p90: percentile(penP50, 0.9), samples: penP50.length }, features: top(features, 30),
    stalls: { batches: stallBatches.length, count: stallBatches.reduce((sum, item) => sum + item.count, 0), worstMs: Math.max(0, ...stallBatches.map((item) => item.maxMs)), mainLagWorstMs: Math.max(0, ...stallBatches.map((item) => item.mainLag?.maxMs ?? 0)), byPhase: top(stallPhases) },
    gpu: top(gpuSetups),
    startupMs: { p50: percentile(startups, 0.5), p90: percentile(startups, 0.9), p99: percentile(startups, 0.99), samples: startups.length },
    vaultNotes: { p50: percentile(notes, 0.5), p90: percentile(notes, 0.9), samples: notes.length },
  }
}

export const readRecords = async (directory) => {
  const records = []
  let names = []
  try { names = (await fs.readdir(directory)).filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name)).sort() } catch { return records }
  for (const name of names) {
    for (const line of (await fs.readFile(join(directory, name), 'utf8')).split('\n')) {
      if (!line) continue
      try { records.push(JSON.parse(line)) } catch { /* skip a torn line */ }
    }
  }
  return records
}

export const formatReport = (report, days) => {
  const rows = (list) => (list.length ? list.map(([key, count]) => `  ${String(count).padStart(7)}  ${key}`).join('\n') : '  (none)')
  return [
    `FaNotes diagnostics, last ${days} days`,
    `reports: ${report.reports}   installs: ${report.installs}   with comment: ${report.comments}`,
    ...(report.leftOut.reports ? [`left out: ${report.leftOut.reports} reports of ${report.leftOut.installs} installs seen on one day only (test runs, or new users); --all takes them in`] : []),
    `startup ms  p50 ${report.startupMs.p50 ?? '-'}  p90 ${report.startupMs.p90 ?? '-'}  p99 ${report.startupMs.p99 ?? '-'}  (n=${report.startupMs.samples})`,
    ...(Object.keys(report.startPhasesMs).length ? [`start phases, median ms since the program began: ${Object.entries(report.startPhasesMs).map(([phase, ms]) => `${phase} ${ms}`).join('  ')}`, 'slowest starts', ...report.slowestStarts.map(({ version, platform, kind, ...at }) => `  ${version} ${platform} ${kind}: ${Object.entries(at).map(([phase, ms]) => `${phase} ${ms}`).join('  ')}`)] : []),
    `vault notes p50 ${report.vaultNotes.p50 ?? '-'}  p90 ${report.vaultNotes.p90 ?? '-'}`,
    '', 'versions', rows(report.versions), '', 'platforms', rows(report.platforms),
    `pen latency (per-install p50, ms)  p50 ${report.penLatencyP50Ms.p50 ?? '-'}  p90 ${report.penLatencyP50Ms.p90 ?? '-'}  (n=${report.penLatencyP50Ms.samples})`,
    `stalls >= 0.5 s: ${report.stalls.count} in ${report.stalls.batches} batches, worst ${report.stalls.worstMs} ms, main-process lag worst ${report.stalls.mainLagWorstMs} ms`,
    rows(report.stalls.byPhase),
    ...(report.gpu.length ? ['graphics per install (latest report): window system, canvas / compositing / rasterization / webgl', rows(report.gpu)] : []),
    ...(report.mainLag.lengths.length ? ['main-process freezes by length', rows(report.mainLag.lengths), 'what had just begun', rows(report.mainLag.ops)] : []),
    ...(report.mainLag.pausesLeftOut ? [`sleep and pauses left out: ${report.mainLag.pausesLeftOut}`] : []),
    '', `sync: ${report.sync.cycles} cycles on ${report.sync.activeDays} active days (install x day)`,
    `  conflicts ${report.sync.conflicts}  merged ${report.sync.merged}  copies ${report.sync.copies}  resolved ${report.sync.resolved}   per active day: ${report.sync.conflictsPerActiveDay ?? '-'} conflicts, ${report.sync.copiesPerActiveDay ?? '-'} copies`,
    'failed cycles', rows(report.sync.errors),
    ...(report.conflicts.entries || report.conflicts.resolveTime.length ? [
      '', `conflicts in detail: ${report.conflicts.entries}, of them repeated ${report.conflicts.repeated}${report.sync.omitted ? `, only counted ${report.sync.omitted}` : ''}`,
      'copies written: version, kind, type, why no merge', rows(report.conflicts.cases),
      'why no merge', rows(report.conflicts.reason), 'by version', rows(report.conflicts.version), 'by kind', rows(report.conflicts.kind), 'by type', rows(report.conflicts.type), 'outcome', rows(report.conflicts.outcome),
      'this device / the other one', rows(report.conflicts.platforms), 'context', rows(report.conflicts.context), 'resolved by the user', rows(report.conflicts.resolveTime),
    ] : []),
    '', `updates: downloaded ${report.updates.downloaded}  installed ${report.updates.installed}`, 'failed updates', rows(report.updates.failed),
    '', 'top crashes', rows(report.topCrashes),
    '', 'top errors (class|code|hash)', rows(report.topErrors),
    '', 'top logged errors (class code #hash @ bundle:line)', rows(report.topLogMessages),
    '', 'feature usage', rows(report.features),
  ].join('\n')
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const args = process.argv.slice(2)
  const value = (flag, fallback) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : fallback }
  const directory = value('--dir', process.env.FANOTES_DIAGNOSTICS_DIR || '/var/lib/fanotes-diagnostics')
  const days = Number(value('--days', '30')) || 30
  const records = await readRecords(directory)
  const report = aggregate(records, Date.now() - days * 86_400_000, {
    installs: args.includes('--all') ? null : recurringInstalls(records),
    sentences: await errorSentences(value('--app', fileURLToPath(new URL('../../fanotes', import.meta.url)))),
  })
  console.log(args.includes('--json') ? JSON.stringify(report, null, 2) : formatReport(report, days))
}
