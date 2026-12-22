'use strict'

// Figures of the running hour: histograms of durations, counters and last values. They stay when the journal's lines
// are long gone. A line holds only what came after the line before it, so lines of the same hour are added up and
// nothing already written is ever changed.

/** Upper edges in ms; the last bucket takes everything above. src/lib/audit/client.ts uses the same list. */
const BOUNDS = Object.freeze([1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 30000])
const MAX_NAMES = 250
const NAME = /^[a-z][a-z0-9.-]{0,59}$/u

const bucketOf = (ms) => {
  let index = 0
  while (index < BOUNDS.length && ms > BOUNDS[index]) index += 1
  return index
}
const hourOf = (time) => new Date(time).toISOString().slice(0, 13)
const round = (value) => Math.round(value * 10) / 10

function createMetrics() {
  let times = new Map()
  let counts = new Map()
  let values = new Map()
  let hour = ''

  const slot = (name) => {
    let entry = times.get(name)
    if (!entry) {
      if (times.size >= MAX_NAMES || !NAME.test(name)) return null
      entry = { n: 0, sum: 0, max: 0, buckets: new Array(BOUNDS.length + 1).fill(0) }
      times.set(name, entry)
    }
    return entry
  }
  const count = (name, by = 1) => {
    if (!Number.isFinite(by) || (!counts.has(name) && (counts.size >= MAX_NAMES || !NAME.test(name)))) return
    counts.set(name, (counts.get(name) ?? 0) + by)
  }
  return {
    time(name, ms) {
      const entry = slot(name)
      if (!entry || !(ms >= 0)) return
      entry.n += 1
      entry.sum += ms
      if (ms > entry.max) entry.max = ms
      entry.buckets[bucketOf(ms)] += 1
    },
    /** A histogram somebody else collected over the same edges. */
    merge(name, { buckets, sum, max }) {
      if (!Array.isArray(buckets) || buckets.length !== BOUNDS.length + 1 || !buckets.every((value) => Number.isInteger(value) && value >= 0 && value < 1e9) || !(sum >= 0) || !(max >= 0)) return
      const entry = slot(name)
      if (!entry) return
      buckets.forEach((value, index) => { entry.buckets[index] += value; entry.n += value })
      entry.sum += sum
      entry.max = Math.max(entry.max, max)
    },
    count,
    value(name, value) { if (Number.isFinite(value) && NAME.test(name) && (values.has(name) || values.size < MAX_NAMES)) values.set(name, value) },
    empty: () => !times.size && !counts.size && !values.size,
    /** True once per hour: when what is collected belongs to an hour that is over. */
    hourPassed(time) {
      const current = hourOf(time)
      if (!hour) hour = current
      return current !== hour
    },
    /** What came together since the last call, as one line's content; null when nothing did. */
    take(time) {
      const from = hour || hourOf(time)
      hour = hourOf(time)
      if (this.empty()) return null
      const line = {
        h: from,
        ...(times.size ? { m: Object.fromEntries([...times].map(([name, entry]) => [name, [entry.n, round(entry.sum), round(entry.max), Object.fromEntries(entry.buckets.flatMap((value, index) => (value ? [[index, value]] : [])))]])) } : {}),
        ...(counts.size ? { c: Object.fromEntries(counts) } : {}),
        ...(values.size ? { g: Object.fromEntries(values) } : {}),
      }
      this.clear()
      return line
    },
    clear() { times = new Map(); counts = new Map(); values = new Map() },
  }
}

module.exports = { BOUNDS, bucketOf, createMetrics }
