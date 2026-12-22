// The services and processes (systemd), the server's own health answer, and the installed program files against a
// list made from main. Nothing here changes a unit; the one request goes to the loopback port the site already has.

import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpus, freemem, loadavg, totalmem, uptime } from 'node:os'
import { get } from 'node:http'

import { count, object, oneOf, say, versionWord } from './frame.mjs'
import { below, folder, parse, root, text } from './read.mjs'

export const UNITS = ['fanotes-site.service', 'fanotes-schulnetz-poller.service', 'fanotes-sync-backup.service', 'fanotes-sync-backup.timer', 'fanotes-folder-sync.service', 'nginx.service']
say(...UNITS, 'not-asked', 'not-available', 'ok', 'no-answer', 'bad-answer')
const load = oneOf(['loaded', 'not-found', 'masked', 'error', 'bad-setting', 'stub', 'merged'])
const active = oneOf(['active', 'inactive', 'failed', 'activating', 'deactivating', 'reloading', 'maintenance'])
const sub = oneOf(['running', 'dead', 'exited', 'failed', 'waiting', 'listening', 'elapsed', 'start', 'start-pre', 'stop', 'stop-sigterm', 'auto-restart', 'reload'])
const outcome = oneOf(['success', 'exit-code', 'signal', 'core-dump', 'timeout', 'watchdog', 'oom-kill', 'protocol', 'resources', 'start-limit-hit'])

const run = (program, args) => new Promise((resolve) => {
  execFile(program, args, { timeout: 5000, maxBuffer: 256 * 1024, env: { LC_ALL: 'C' } }, (error, stdout) => resolve(error ? null : String(stdout)))
})

const PROPERTIES = ['LoadState', 'ActiveState', 'SubState', 'Result', 'NRestarts', 'ExecMainStatus', 'MemoryCurrent', 'MemoryPeak', 'CPUUsageNSec', 'TasksCurrent', 'ActiveEnterTimestampMonotonic', 'NeedDaemonReload', 'Environment']
/** Numbers of the site's unit that are limits, not secrets. Nothing else of its environment is looked at. */
const LIMITS = [['FANOTES_SYNC_MAX_FILE_BYTES', 'maxFileBytes'], ['FANOTES_SYNC_QUOTA_BYTES', 'quotaBytes'], ['FANOTES_SYNC_MAX_FILES', 'maxFiles'], ['FANOTES_SYNC_MAX_REQUEST_BYTES', 'maxRequestBytes'], ['FANOTES_SYNC_CHUNK_BYTES', 'chunkBytes'], ['FANOTES_MIN_FREE_BYTES', 'minFreeBytes']]

const unitState = async (ctx, unit) => {
  const out = await run(ctx.systemctl, ['show', unit, `--property=${PROPERTIES.join(',')}`])
  if (out === null) return { unit, state: 'not-available' }
  const value = Object.fromEntries(out.split('\n').filter((line) => line.includes('=')).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]))
  const number = (name) => (/^\d{1,18}$/u.test(value[name] ?? '') ? Number(value[name]) : null)
  const since = number('ActiveEnterTimestampMonotonic')
  const limits = {}
  if (unit === 'fanotes-site.service') {
    for (const [variable, key] of LIMITS) {
      const found = new RegExp(`(?:^|\\s)${variable}=(\\d{1,15})(?:\\s|$)`, 'u').exec(value.Environment ?? '')
      if (found) limits[key] = Number(found[1])
    }
  }
  return {
    unit, state: 'ok', load: load(value.LoadState), active: active(value.ActiveState), sub: sub(value.SubState), lastResult: outcome(value.Result),
    restarts: number('NRestarts'), exitStatus: number('ExecMainStatus'), memoryBytes: number('MemoryCurrent'), memoryPeakBytes: number('MemoryPeak'),
    cpuSeconds: number('CPUUsageNSec') === null ? null : Math.round(number('CPUUsageNSec') / 1e9), tasks: number('TasksCurrent'),
    activeSeconds: since && value.ActiveState === 'active' ? Math.max(0, Math.round(uptime() - since / 1e6)) : null,
    needsDaemonReload: value.NeedDaemonReload === 'yes',
    ...(unit === 'fanotes-site.service' ? { configuredLimits: limits } : {}),
  }
}

const loopback = (port) => new Promise((resolve) => {
  const request = get({ host: '127.0.0.1', port, path: '/api/health', timeout: 4000 }, (response) => {
    let body = ''
    response.setEncoding('utf8')
    response.on('data', (chunk) => { body += chunk; if (body.length > 64 * 1024) request.destroy() })
    response.on('end', () => resolve({ status: response.statusCode, body }))
    response.on('error', () => resolve(null))
  })
  request.on('timeout', () => request.destroy())
  request.on('error', () => resolve(null))
  request.on('close', () => resolve(null))
})

const healthWord = oneOf(['ok', 'degraded', 'error', 'stale', 'down', 'idle', 'late', 'disabled', 'off', 'unknown'])

const serverAnswer = async (ctx) => {
  const found = await loopback(ctx.port)
  if (!found) return { state: 'no-answer' }
  const value = parse(found.body)
  if (found.status !== 200 || !value || typeof value !== 'object') return { state: 'bad-answer', status: count(found.status) }
  const backup = object(value.backup)
  const grades = object(value.schulnetz)
  const push = object(grades.push)
  const whole = (item) => (Number.isFinite(item) ? count(item) : null)
  return {
    state: 'ok', status: count(found.status), word: healthWord(value.status),
    offeredVersion: value.version ? versionWord(value.version) : null, offeredWindowsVersion: value.windowsVersion ? versionWord(value.windowsVersion) : null,
    ...(value.backup ? { backup: { stamp: typeof backup.stamp === 'string' && /^\d{8}T\d{6}Z$/u.test(backup.stamp) ? backup.stamp : null, ageSeconds: whole(backup.ageSeconds), late: backup.late === true } } : {}),
    ...(value.schulnetz ? { gradePoller: { word: healthWord(grades.status), needsReauth: whole(grades.needsReauth), maxAgeSeconds: whole(grades.gradeCheckMaxAgeSeconds), overdue: whole(grades.overdue), pollErrors: whole(grades.pollErrors), pushP95Ms: whole(push.p95LatencyMs), pushOverdue: whole(push.overdue) } } : {}),
  }
}

export const health = async (ctx) => {
  if (!ctx.live) return { complete: false, data: { live: 'not-asked', note: say('This looks at a copy: the services and the running server are not asked.') } }
  const units = []
  for (const unit of UNITS) units.push(await unitState(ctx, unit))
  return {
    complete: units.every((item) => item.state === 'ok'),
    data: {
      units, server: await serverAnswer(ctx),
      host: { uptimeSeconds: Math.round(uptime()), load1: Math.round(loadavg()[0] * 100) / 100, load15: Math.round(loadavg()[2] * 100) / 100, processors: cpus().length, memoryTotalBytes: totalmem(), memoryFreeBytes: freemem(), node: `v${process.versions.node}` },
    },
  }
}

// ---------------------------------------------------------------- program files against main

const PROGRAM = /^(?:[A-Za-z0-9_-]{1,60}\/){0,6}[A-Za-z0-9_-]{1,60}(?:\.[A-Za-z0-9_-]{1,20}){0,2}\.(?:mjs|cjs|js|html|css)$/u
const CODE_FOLDERS = ['', 'scripts', 'vendor', 'site-audit', 'audit-lib', 'audit-lib/audit']
const MAX_FILE = 16 * 1024 * 1024

const hashOf = (place) => {
  const found = text(place, MAX_FILE)
  return found.state === 'ok' ? { state: 'ok', hash: createHash('sha256').update(found.value).digest('hex') } : { state: found.state }
}

/** `manifest`: { commit, files: [[path, sha256]] } as written by the command "manifest" in a checkout of main. */
export const drift = async (ctx) => {
  const file = ctx.options.manifest
  if (!file) return { complete: false, data: { state: 'not-asked', note: say('Make a list in a checkout of main with "manifest" and pass it with --manifest.') } }
  let manifest
  try { manifest = JSON.parse((await import('node:fs')).readFileSync(file, 'utf8')) } catch { return { complete: false, data: { state: 'unreadable' } } }
  const wanted = (Array.isArray(object(manifest).files) ? manifest.files : []).slice(0, 5000).filter((item) => Array.isArray(item) && typeof item[0] === 'string' && PROGRAM.test(item[0]) && !item[0].split('/').includes('..'))
  const installed = root(ctx.options.installed)
  const changed = []
  const missing = []
  let same = 0
  let unreadable = 0
  for (const [name, hash] of wanted) {
    const found = hashOf(below(installed, name))
    if (found.state === 'missing') missing.push(name)
    else if (found.state !== 'ok') unreadable += 1
    else if (found.hash === hash) same += 1
    else changed.push(name)
  }
  const known = new Set(wanted.map(([name]) => name))
  let extra = 0
  for (const directory of CODE_FOLDERS) {
    for (const entry of folder(directory ? below(installed, directory) : installed).entries) {
      if (entry.isFile() && /\.(?:mjs|cjs)$/u.test(entry.name) && !known.has(directory ? `${directory}/${entry.name}` : entry.name)) extra += 1
    }
  }
  return {
    complete: unreadable === 0 && wanted.length > 0,
    words: new Set([...changed, ...missing]),
    data: {
      state: wanted.length ? 'ok' : 'damaged', commit: typeof manifest.commit === 'string' && /^[0-9a-f]{40}$/u.test(manifest.commit) ? manifest.commit : null,
      listed: wanted.length, same, unreadable, extraProgramFiles: extra, changed: changed.slice(0, 200), missing: missing.slice(0, 200), changedCount: changed.length, missingCount: missing.length,
    },
  }
}
