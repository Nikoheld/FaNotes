// Turns the samples of scripts/soak-long-session.mjs into a growth table and the regression limits.
// "Growth" is the slope of the second half of the rounds (per sample), so warm-up (caches filling once) does not count.

const metrics = {
  'renderer heap MB': (sample) => sample.heaps.find((entry) => entry.page === 'main-window')?.heapMb,
  'other renderer heap MB': (sample) => sample.heaps.filter((entry) => entry.page !== 'main-window').reduce((sum, entry) => sum + entry.heapMb, 0),
  'main heap MB': (sample) => sample.main.heapUsedMb,
  'main external MB': (sample) => sample.main.externalMb + sample.main.arrayBuffersMb,
  'main RSS MB': (sample) => sample.main.rssMb,
  'renderer RSS MB': (sample) => sample.processes.renderer?.rssMb,
  'GPU RSS MB': (sample) => sample.processes.gpu?.rssMb,
  'utility RSS MB': (sample) => sample.processes.utility?.rssMb,
  'total RSS MB': (sample) => Object.values(sample.processes).reduce((sum, value) => sum + value.rssMb, 0),
  'processes': (sample) => Object.values(sample.processes).reduce((sum, value) => sum + value.count, 0),
  'DOM nodes': (sample) => sample.dom.nodes,
  'event listeners': (sample) => sample.dom.listeners,
  'documents': (sample) => sample.dom.documents,
  'canvases attached': (sample) => sample.renderer.canvases.attached,
  'canvas Mpx attached': (sample) => sample.renderer.canvases.attachedMpx,
  'canvases detached (alive)': (sample) => sample.renderer.canvases.detached,
  'canvas Mpx detached': (sample) => sample.renderer.canvases.detachedMpx,
  'offscreen canvases': (sample) => sample.renderer.offscreen.count,
  'ImageBitmaps live': (sample) => sample.renderer.bitmapsLive,
  'workers live': (sample) => sample.renderer.workersLive,
  'timeouts pending': (sample) => sample.renderer.timeouts,
  'intervals live': (sample) => sample.renderer.intervals,
  'rAF pending': (sample) => sample.renderer.frames,
  'main handles (timers etc.)': (sample) => Object.values(sample.main.resources).reduce((sum, value) => sum + value, 0),
  'main detached contexts': (sample) => sample.main.detachedContexts,
  'rest: timers/s': (sample) => sample.rest?.timersPerSec,
  'rest: frames/s': (sample) => sample.rest?.framesPerSec,
  'rest: IPC/min': (sample) => sample.rest?.ipcPerMin,
  'rest: CPU % (all)': (sample) => (sample.rest ? Object.values(sample.rest.cpuPercent).reduce((sum, value) => sum + value, 0) : undefined),
  'logs KB': (sample) => sample.disk.logsKb,
  'config KB': (sample) => sample.disk.configKb,
  'state files KB': (sample) => sample.disk.stateKb,
  'data dir KB': (sample) => sample.disk.dataKb,
  'IndexedDB KB': (sample) => sample.disk.idbKb,
  'localStorage KB': (sample) => sample.renderer.localStorageKb,
}

/** Least-squares slope of values over their index. */
const slope = (values) => {
  const n = values.length
  if (n < 2) return 0
  const meanX = (n - 1) / 2
  const meanY = values.reduce((sum, value) => sum + value, 0) / n
  let top = 0
  let bottom = 0
  values.forEach((value, index) => { top += (index - meanX) * (value - meanY); bottom += (index - meanX) ** 2 })
  return top / bottom
}

export const table = (result) => {
  const samples = result.samples.filter((sample) => /^r\d+$|^warm$/u.test(sample.label))
  const rows = []
  for (const [name, read] of Object.entries(metrics)) {
    const values = samples.map((sample) => { try { return read(sample) } catch { return undefined } })
    if (values.every((value) => value === undefined || value === null)) continue
    const numbers = values.map((value) => Number(value ?? 0))
    const half = numbers.slice(Math.floor(numbers.length / 2))
    rows.push({ name, first: numbers[0], last: numbers.at(-1), slopeAll: slope(numbers), slopeSecondHalf: slope(half), values: numbers })
  }
  return rows
}

const fmt = (value) => (Math.abs(value) >= 100 ? Math.round(value) : Math.round(value * 100) / 100)

export const report = (result) => {
  const lines = []
  const rows = table(result)
  lines.push('growth (first sample -> last sample; slope per sample over the second half):')
  for (const row of rows) lines.push(`  ${row.name.padEnd(28)} ${String(fmt(row.first)).padStart(8)} -> ${String(fmt(row.last)).padStart(8)}   slope2 ${String(fmt(row.slopeSecondHalf)).padStart(8)}   [${row.values.map(fmt).join(' ')}]`)
  if (result.latency.length) {
    lines.push('latency (median ms):')
    for (const entry of result.latency) lines.push(`  ${entry.label.padEnd(6)} switch ${entry.switchMs}  key ${entry.keyMs}  stroke ${entry.strokeMs}  menu ${entry.menuMs}`)
  }
  for (const [phase, series] of Object.entries(result.phases)) {
    lines.push(`${phase} phase:`)
    for (const entry of series) lines.push(`  ${JSON.stringify(entry)}`)
  }
  return lines.join('\n')
}

const CLOSED_NOTE_MAX_MB = 8
const HISTORY_MAX_GROWTH_KB = 2500

/** Limits for the regression check: generous, they only trip on growth that continues in the second half. */
export const check = (result) => {
  const failures = []
  const limits = {
    'renderer heap MB': 1.5, 'main heap MB': 1.5, 'DOM nodes': 400, 'event listeners': 400, 'canvases detached (alive)': 1,
    'ImageBitmaps live': 3, 'workers live': 0.5, 'intervals live': 0.5, 'timeouts pending': 8, 'logs KB': 50, 'config KB': 10, 'state files KB': 100,
  }
  for (const row of table(result)) {
    const limit = limits[row.name]
    if (limit !== undefined && row.slopeSecondHalf > limit) failures.push(`${row.name} keeps growing: ${row.values.map(fmt).join(' -> ')} (second-half slope ${fmt(row.slopeSecondHalf)} per sample, limit ${limit})`)
  }
  const latency = result.latency
  if (latency.length >= 2) {
    const first = latency[0]
    const last = latency.at(-1)
    for (const key of ['switchMs', 'keyMs', 'strokeMs', 'menuMs']) {
      if (first[key] && last[key] && last[key] > Math.max(first[key] * 3, first[key] + (/switch|menu/u.test(key) ? 1500 : 100))) failures.push(`${key} got slower: ${first[key]} -> ${last[key]} ms`)
    }
  }
  const history = result.phases.history?.[0]
  if (history && history.growthKb > HISTORY_MAX_GROWTH_KB) failures.push(`85 strokes on a page of 4000 grew the file by ${history.growthKb} KB (limit ${HISTORY_MAX_GROWTH_KB} KB): the saved undo history is too big`)
  const closed = result.phases.closed
  if (closed?.length > 1) {
    const worst = Math.max(...closed.slice(1).map((entry) => entry.afterCloseMb))
    if (worst > closed[0].baselineMb + CLOSED_NOTE_MAX_MB) failures.push(`a closed heavy ink note stays in memory: heap ${closed[0].baselineMb} MB without it, ${worst} MB after closing it (limit +${CLOSED_NOTE_MAX_MB} MB)`)
  }
  for (const [phase, series] of Object.entries(result.phases)) {
    if (series.length < 4 || phase === 'closed' || phase === 'history') continue
    const key = phase === 'stroke' ? 'strokeToPaintMs' : 'keyToPaintMs'
    const early = series.slice(0, 2).reduce((sum, entry) => sum + (entry[key] ?? 0), 0) / 2
    const late = series.slice(-2).reduce((sum, entry) => sum + (entry[key] ?? 0), 0) / 2
    if (late > Math.max(early * 2, early + 40)) failures.push(`${phase}: ${key} grew with the open note: ${early} -> ${late} ms`)
  }
  return failures
}
