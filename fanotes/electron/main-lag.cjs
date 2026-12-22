'use strict'

// How long the main process was blocked, without counting sleep. A native event-loop histogram measures the delay; a
// look at it turns a delay of 0.5 s or more into one event and decides whether it was a freeze:
// not when the computer slept or the clock jumped, when the whole app was stopped (a session freeze around sleep), or
// when no window was visible. Kept: the length and one fixed word for what had just started. No names, no times.
// There is no timer: it looks when the main process is asked for something (an IPC call of the window), so an idle app
// stays idle. A freeze seen late, with a sleep in between, is left out rather than guessed.

/** What the main process had just begun. Fixed words, the only context a lag event carries. */
const LAG_OPS = ['start', 'window', 'tree', 'read', 'write', 'sync', 'keyring', 'search', 'recognition', 'dialog', 'update', 'share', 'ai', 'settings', 'other', 'none']

const OP_RULES = [
  [/secrets|secure-settings/u, 'keyring'],
  [/^fanotes:sync-/u, 'sync'],
  [/bootstrap|onboarding|renderer-ready/u, 'start'],
  [/tree|folder-locations/u, 'tree'],
  [/update/u, 'update'],
  [/select-|pick-|open-|export|print/u, 'dialog'],
  [/share|live-/u, 'share'],
  [/search/u, 'search'],
  [/recogni|ocr|handwriting|pdfium|page-text/u, 'recognition'],
  [/lm-|ai-|grok|ollama/u, 'ai'],
  [/settings|config|toolbar/u, 'settings'],
  [/:(?:write|save|create|rename|move|trash|restore|duplicate|merge|import|convert|set|delete)-/u, 'write'],
  [/:(?:read|get|list|resolve|story-read|story-list)/u, 'read'],
  [/^fanotes:story-/u, 'write'],
]
const lagOpOf = (channel) => OP_RULES.find(([pattern]) => pattern.test(channel))?.[1] ?? 'other'

/** Between two looks, unless something blocked the process meanwhile. */
const LOOK_EVERY_MS = 250
const LAG_MIN_MS = 500
/** Wall clock and monotonic clock moving apart by this much between two looks: the computer slept or the clock was set. */
const CLOCK_JUMP_MS = 2_000
/** A resume message can arrive after the first look that follows it: events this recent are taken back. */
const RESUME_GRACE_MS = 15_000
/** How long before the freeze an operation may have begun and still be named with it. */
const OP_SLACK_MS = 3_000
const MAX_OPS = 32
/** Nobody keeps an app open that has been frozen this long; Windows standby does not always announce itself. */
const PAUSED_MIN_MS = 300_000

/**
 * options: { histogram() -> { max (ns), percentile(p) -> ns, reset(), disable() }, mono() ms, wall() ms,
 *            visible() -> bool, onLag({ ms, op }), onPaused(), onRetract(events), gapMs? }
 * gapMs: the histogram does not measure the first step after it was started or reset. With this (at least one step) a
 * single timer does, so a freeze right after another one is seen too. An idle app is not woken by it again.
 */
const createLagMonitor = (options) => {
  const mono = options.mono ?? (() => Number(process.hrtime.bigint() / 1_000_000n))
  const wall = options.wall ?? (() => Date.now())
  const visible = options.visible ?? (() => true)
  let histogram = null
  let lastMono = 0
  let lastWall = 0
  let wasVisible = true
  let asleep = false
  let sleepEndedAt = -Infinity
  let recent = []
  let ops = []
  let p95Ms = 0
  let gapTimer = null
  let gapWorst = 0

  const watchGap = () => {
    clearTimeout(gapTimer)
    gapWorst = 0
    if (!options.gapMs) return
    const from = mono()
    gapTimer = setTimeout(() => { gapWorst = mono() - from }, options.gapMs)
    gapTimer.unref?.()
  }

  /** The operation that began last before the quiet gap the freeze left between two marks; later ones only queued behind it. */
  const opBefore = (ms, now) => {
    const marks = [...ops, { name: 'none', at: now }]
    for (let index = marks.length - 2; index >= 0; index -= 1) {
      const gap = marks[index + 1].at - marks[index].at
      if (gap >= ms - 200) return gap <= ms + OP_SLACK_MS ? marks[index].name : 'none'
    }
    return 'none'
  }
  const drop = () => { try { histogram?.reset() } catch { /* measuring must never break the app */ } watchGap() }
  const look = () => {
    if (!histogram) return
    const now = mono()
    const wallNow = wall()
    const seen = visible()
    const worst = Math.max(Math.round((Number(histogram.max) || 0) / 1e6), Math.round(gapWorst))
    // Keep the percentile of the ordinary delay before an event resets the histogram.
    if (histogram.count) p95Ms = Math.max(p95Ms, Math.round(Number(histogram.percentile(95)) / 1e6))
    const jumped = Math.abs((wallNow - lastWall) - (now - lastMono)) > CLOCK_JUMP_MS
    if (worst >= LAG_MIN_MS) {
      const slept = asleep || jumped || sleepEndedAt >= lastMono - CLOCK_JUMP_MS || worst >= PAUSED_MIN_MS
      if (slept) options.onPaused?.()
      else if (seen && wasVisible) {
        const event = { ms: worst, op: opBefore(worst, now) }
        recent = [...recent.filter((item) => now - item.at < RESUME_GRACE_MS), { at: now, event }]
        options.onLag?.(event)
      }
      drop()
    }
    lastMono = now
    lastWall = wallNow
    wasVisible = seen
  }

  return {
    start() {
      if (histogram) return
      try { histogram = options.histogram() } catch { histogram = null; return }
      lastMono = mono()
      lastWall = wall()
      watchGap()
    },
    stop() {
      clearTimeout(gapTimer)
      gapWorst = 0
      try { histogram?.disable() } catch { /* already off */ }
      histogram = null
      recent = []
      p95Ms = 0
    },
    look,
    /** The ordinary delay (95th percentile) since the last call. */
    takeP95() { look(); const value = p95Ms; p95Ms = 0; return value },
    /** The main process is about to do this (an IPC call, the first window, a keyring call). */
    enter(name) {
      if (mono() - lastMono >= LOOK_EVERY_MS) look()
      ops = [...ops.slice(1 - MAX_OPS), { name: LAG_OPS.includes(name) ? name : 'other', at: mono() }]
    },
    suspend() { look(); asleep = true },
    resume() {
      const now = mono()
      const wrong = recent.filter((item) => now - item.at < RESUME_GRACE_MS).map((item) => item.event)
      recent = []
      if (wrong.length) { options.onRetract?.(wrong); options.onPaused?.() }
      asleep = false
      sleepEndedAt = now
      lastMono = now
      lastWall = wall()
      drop()
    },
    /** Whether a task of `ms` that has just ended ran into a sleep (renderer stalls are checked with this, too). */
    slept(ms) { return asleep || mono() - ms - CLOCK_JUMP_MS <= sleepEndedAt },
  }
}

module.exports = { LAG_OPS, LAG_MIN_MS, RESUME_GRACE_MS, createLagMonitor, lagOpOf }
