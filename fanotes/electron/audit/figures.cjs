'use strict'

// Turns the journal's hourly figures into series, percentiles and comparisons.

const { BOUNDS } = require('./metrics.cjs')
const { EVENTS } = require('./host.cjs')

const DAY = 86_400_000
const callsOf = (area) => Object.entries(EVENTS).filter(([, event]) => event[0] === area).map(([name]) => `ipc.${name}`)
/** What `performance` knows: kind -> which histograms. */
const KINDS = {
  start: (name) => name.startsWith('start.'),
  open: (() => { const names = new Set([...callsOf('open'), 'ipc.read-file', 'ipc.read-pdf', 'ipc.bootstrap']); return (name) => names.has(name) })(),
  save: (() => { const names = new Set(callsOf('save')); return (name) => names.has(name) })(),
  ipc: (name) => name.startsWith('ipc.'),
  input: (name) => name === 'pen.delay' || name === 'input.slow',
  freeze: (name) => name === 'main.freeze' || name === 'window.long-task',
}
/** Handy names for `stats`; any single series works too. */
const GROUPS = {
  starts: /^event\.app\.start$/u,
  saves: /^event\.save\.(?!failed|slow|unsaved)/u,
  opens: /^event\.open\.(?!failed|slow)/u,
  sync: /^event\.sync\.message$/u,
  conflicts: /^event\.conflict\.message$/u,
  errors: /^event\.(?:.*\.failed|.*\.write-failed|window\.(?:exception|error-shown)|app\.(?:exception|rejection))$/u,
  crashes: /^event\.(?:app\.(?:exception|helper-gone)|window\.gone)$/u,
  freezes: /^event\.(?:app|window)\.freeze$/u,
}

const empty = () => ({ n: 0, sum: 0, max: 0, buckets: new Array(BOUNDS.length + 1).fill(0) })
const add = (into, item) => { into.n += item.n; into.sum += item.sum; into.max = Math.max(into.max, item.max); item.buckets.forEach((value, index) => { into.buckets[index] += value }) }
/** The upper edge of the bucket the percentile falls into, never more than the longest one. */
const percentile = (item, share) => {
  let left = Math.ceil(item.n * share)
  for (let index = 0; index < item.buckets.length; index += 1) { left -= item.buckets[index]; if (left <= 0) return Math.min(BOUNDS[index] ?? Infinity, item.max) }
  return item.max
}
const summary = (item) => ({ count: item.n, meanMs: Math.round((item.sum / item.n) * 10) / 10, medianMs: percentile(item, 0.5), p95Ms: percentile(item, 0.95), maxMs: Math.round(item.max) })

const between = (figures, from, to) => figures.filter((line) => line.at + 3_600_000 > from && line.at <= to)
/** name -> histogram over all lines. */
function histograms(figures, wanted) {
  const out = new Map()
  for (const line of figures) for (const [name, item] of line.m) if (wanted(name)) { if (!out.has(name)) out.set(name, empty()); add(out.get(name), item) }
  return out
}

/** The start of the hour, day or week (Monday) on the clock of this computer. */
const bucketStart = (at, bucket) => {
  const date = new Date(at)
  if (bucket === 'hour') return Math.floor(at / 3_600_000) * 3_600_000
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() - (bucket === 'week' ? (date.getDay() + 6) % 7 : 0)).getTime()
}

function performanceOf(figures, kind, from, to) {
  const now = histograms(between(figures, from, to), KINDS[kind])
  const before = histograms(between(figures, from - (to - from), from - 1), KINDS[kind])
  return [...now].filter(([, item]) => item.n).map(([name, item]) => {
    const old = before.get(name)
    return { name, ...summary(item), ...(old?.n ? { before: { count: old.n, medianMs: percentile(old, 0.5), p95Ms: percentile(old, 0.95) } } : {}) }
  }).sort((left, right) => right.p95Ms * Math.log2(1 + right.count) - left.p95Ms * Math.log2(1 + left.count))
}

/** Names of all series with their totals. */
function seriesList(figures) {
  const out = new Map()
  const of = (name, type) => { if (!out.has(name)) out.set(name, { name, type, total: 0 }); return out.get(name) }
  for (const line of figures) {
    for (const [name, value] of line.c) of(name, 'count').total += value
    for (const [name, item] of line.m) of(name, 'time').total += item.n
    for (const [name, value] of line.g) of(name, 'level').total = value
  }
  return [...out.values()].sort((left, right) => (left.name < right.name ? -1 : 1))
}

function series(figures, metric, bucket) {
  const group = Object.hasOwn(GROUPS, metric) ? GROUPS[metric] : null
  const wanted = (name) => (group ? group.test(name) : name === metric)
  const out = new Map()
  for (const line of figures) {
    const at = bucketStart(line.at, bucket)
    const row = () => { if (!out.has(at)) out.set(at, { count: 0, times: empty(), level: null }); return out.get(at) }
    for (const [name, value] of line.c) if (wanted(name)) row().count += value
    for (const [name, item] of line.m) if (wanted(name)) add(row().times, item)
    for (const [name, value] of line.g) if (wanted(name)) { const level = row(); level.level = { last: value, max: Math.max(value, level.level?.max ?? value) } }
  }
  return [...out].sort((left, right) => left[0] - right[0]).map(([at, row]) => ({ from: new Date(at).toISOString(), ...(row.times.n ? summary(row.times) : row.level ? row.level : { count: row.count }) }))
}

module.exports = { DAY, GROUPS, KINDS, between, performanceOf, series, seriesList }
