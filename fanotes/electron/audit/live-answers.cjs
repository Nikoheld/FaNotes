'use strict'

// What the running app answers to the tools (live-tools.cjs) while the access is on: how it stands, news of the journal,
// more detail for a while, the comparison with the server, a CPU profile. None of it changes a note, a setting or the
// sync. Everything passes the redactor with the secrets the app holds in memory; names turn into pseudonyms in the tool.
//
// Nothing here runs or is loaded before the access begins, and `close` ends what still runs.

const { randomBytes } = require('node:crypto')
const path = require('node:path')
const { fileURLToPath } = require('node:url')
const { AuditError } = require('./core.cjs')
const { recordProfile } = require('../cpu-profile.cjs')
const { showsMark, windowPicture } = require('../window-capture.cjs')
const { hasSecret } = require('./redact.cjs')

const WINDOW_BYTES = 8 * 1024 * 1024
/** A window that hangs is worth knowing: how it stands is told without it. */
const STATE_MS = 3000
const COMPARE_MS = 80_000
/** The server is asked for its list at most this often; until then the last answer is given again. */
const COMPARE_AGAIN_MS = 60_000
const HOTTEST = 25
const LOOK_MS = 5000
/** A window that changes all the time gets no picture. */
const TURNS = 4
/** How long a window may take to draw what it says it shows, and the pause between two looks. */
const MARK_MS = 5000
const MARK_PAUSE_MS = 100
/** Eight greys from 0 to 255, compared to within 6: what stands there by chance fits at most once in (256 / 13) ** 8, 23 thousand million. */
const newMark = () => [...randomBytes(8)]
/** Why there is no picture now. */
const NO_PICTURE = {
  other: 'Something is open that a picture does not show: settings, a dialog, a menu, or a page that is not a note.',
  frame: 'A part of the window shows a page of its own, and nobody can look into it before the picture.',
  secret: 'A password field is open.', people: 'The window shows who a note is shared with.', words: 'Something in the window looks like a password, a key or a share link.',
  hidden: 'The window is hidden, minimized or covered.', changed: 'The window changes all the time.', drawing: 'The window is still drawing.',
}

/** The functions that took the most time by themselves. A file of the app is said by its name, anything else not at all. */
function hottest(profile, roots) {
  const nodes = new Map(profile.nodes.map((node) => [node.id, node]))
  const spent = new Map()
  let total = 0
  const { samples = [], timeDeltas = [] } = profile
  // The time after a sample belongs to it.
  for (let index = 0; index < samples.length; index += 1) {
    const time = Math.max(0, timeDeltas[index + 1] ?? 0)
    total += time
    spent.set(samples[index], (spent.get(samples[index]) ?? 0) + time)
  }
  const fileOf = (url) => {
    if (!url) return 'engine'
    if (url.startsWith('node:')) return /^node:[a-z0-9_/]{1,60}$/u.test(url) ? url : 'node'
    let file = url
    if (url.startsWith('file:')) { try { file = fileURLToPath(url) } catch { return 'outside' } }
    return path.isAbsolute(file) && roots.some((root) => file.startsWith(`${root}${path.sep}`)) ? path.basename(file) : 'outside'
  }
  const rows = new Map()
  let idle = 0
  for (const [id, time] of spent) {
    const { functionName, url, lineNumber, columnNumber } = nodes.get(id)?.callFrame ?? {}
    if (functionName === '(idle)') { idle += time; continue }
    const file = fileOf(url)
    const name = file === 'outside' ? '' : /^[\w$.() #]{0,80}$/u.test(functionName ?? '') ? functionName : ''
    const key = `${name}|${file}|${lineNumber}|${columnNumber}`
    const row = rows.get(key) ?? { function: name || 'anonymous', file, ...(lineNumber >= 0 && !['engine', 'outside'].includes(file) ? { line: lineNumber + 1, column: columnNumber + 1 } : {}), time: 0 }
    row.time += time
    rows.set(key, row)
  }
  const ms = (time) => Math.round(time / 100) / 10
  return {
    ms: ms(total), busyMs: ms(total - idle), busyPercent: total ? Math.round(((total - idle) / total) * 1000) / 10 : 0,
    hottest: [...rows.values()].sort((left, right) => right.time - left.time).slice(0, HOTTEST).map(({ time, ...row }) => ({ ...row, ms: ms(time), percent: Math.round((time / Math.max(1, total)) * 1000) / 10 })),
  }
}

/**
 * `options`: journal (host.cjs `live`), window() -> the main BrowserWindow, ask(contents, question), windows() -> list for
 * `live_state`, processes(), version, startedAt, openNote(), roots (folders of the app). For tests: record, now.
 */
function createLiveAnswers(options) {
  const now = options.now ?? Date.now
  const clean = (value) => options.journal.clean(value)
  const pending = new Map()
  let number = 0
  let until = 0
  let compared = null
  /** What there can be only one of at a time. */
  const running = new Set()
  const alone = async (name, work) => {
    if (running.has(name)) throw new AuditError('busy')
    running.add(name)
    try { return await work() } finally { running.delete(name) }
  }

  /** Asks the main window. Resolves to null when it does not answer in time, or cannot. */
  const askWindow = (what, wish, ms, signal) => new Promise((resolve) => {
    const window = options.window()
    if (!window || window.isDestroyed() || window.webContents.isDestroyed() || signal?.aborted) { resolve(null); return }
    const id = (number += 1)
    const done = (value) => { clearTimeout(timer); pending.delete(id); signal?.removeEventListener('abort', stop); resolve(value) }
    const stop = () => { try { options.ask(window.webContents, { id, what: 'cancel' }) } catch { /* gone */ } done(null) }
    const timer = setTimeout(stop, ms)
    pending.set(id, done)
    signal?.addEventListener('abort', stop, { once: true })
    try { options.ask(window.webContents, { id, what, wish }) } catch { done(null) }
  })

  const refused = (why) => new AuditError('refused', NO_PICTURE[why] ?? NO_PICTURE.other, why === 'drawing' ? 'Try again in a moment.' : 'mode tree says what is open. Only the owner can close it.')
  const silent = () => new AuditError('timeout', 'The window did not answer.', 'live_state says whether it hangs.')
  /** The first picture that shows the mark. What `capturePage` gives can be older than what the window has just said. */
  const markedPicture = async (greys, places, signal) => {
    for (const until = performance.now() + (options.markMs ?? MARK_MS); ;) {
      const began = performance.now()
      const window = options.window()
      // Closed in the pause.
      if (!window || window.isDestroyed() || window.webContents.isDestroyed()) throw silent()
      let limit
      const image = await Promise.race([window.webContents.capturePage(), new Promise((resolve) => { limit = setTimeout(resolve, LOOK_MS, null) })]).catch(() => null)
      clearTimeout(limit)
      if (signal.aborted) throw new AuditError('stopped')
      if (!image) throw silent()
      if (!image.getSize().width) throw new AuditError('failed', 'The picture could not be taken.')
      if (showsMark(image, greys, places)) return image
      if (performance.now() >= until) throw refused('drawing')
      // As long as it took, so that the app is free in between.
      await new Promise((resolve) => { setTimeout(resolve, Math.min(1000, Math.max(MARK_PAUSE_MS, performance.now() - began))) })
      if (signal.aborted) throw new AuditError('stopped')
    }
  }
  /**
   * A picture of the main window, only of the page itself: nothing else of the screen can be in it. The window says
   * before it whether it may be, and after it whether anything has changed since; then the picture is thrown away. The mark
   * in it says that it is not from before.
   */
  const pictureOf = async (signal) => {
    for (let turn = 0; turn < TURNS; turn += 1) {
      const greys = newMark()
      const before = await askWindow('before-picture', { mark: greys }, LOOK_MS, signal)
      if (before && typeof before.words !== 'string') throw refused(before.why)
      let image
      let after
      try {
        if (!before) throw signal.aborted ? new AuditError('stopped') : silent()
        image = await markedPicture(greys, before.at, signal)
      } finally {
        // Without `signal`: the mark goes also when the access has ended, and then nobody waits for it.
        const gone = askWindow('after-picture', {}, LOOK_MS)
        if (image) after = await gone
      }
      if (signal.aborted) throw new AuditError('stopped')
      if (!after) throw silent()
      if (after.same !== true) continue
      if (hasSecret(clean, before.words)) throw refused('words')
      const made = windowPicture(image)
      if (!made) throw new AuditError('failed', 'The picture could not be taken.')
      return { png: made.png.toString('base64'), width: made.width, height: made.height }
    }
    throw refused('changed')
  }

  const answers = {
    async live_state(_args, signal) {
      const open = options.openNote() || null
      const seen = await askWindow('state', { open }, STATE_MS, signal)
      return clean({
        app: { version: options.version, startedAt: new Date(options.startedAt).toISOString(), runningSeconds: Math.round((now() - options.startedAt) / 1000) },
        window: seen ? { answers: true, hidden: seen.hidden === true, focused: seen.focused === true, bar: seen.bar === true } : { answers: false },
        windows: options.windows(), processes: options.processes(),
        journal: { on: options.journal.active(), detail: options.journal.detailed(), ...(options.journal.detailed() ? { detailUntil: new Date(until).toISOString() } : {}) },
        openNote: open, sync: seen?.sync ?? null,
      })
    },
    async log_follow({ level, areas, wait }, signal, _session, more) {
      if (!options.journal.active()) return { on: false, news: false }
      const news = await options.journal.news({ after: more?.start === options.journal.start() && Number.isSafeInteger(more.line) && more.line > 0 ? more.line : 0, level, areas, ms: wait * 1000, signal })
      return { on: options.journal.active(), news: news === true }
    },
    async log_level({ level, minutes }, _signal, session, _more, whenLogged) {
      if (!options.journal.active()) throw new AuditError('refused', 'The journal is switched off.', 'Only the owner can switch it on: FaNotes, Settings, Send data, Log on this device.')
      const left = Math.max(0, session.until - now())
      const ms = level === 'debug' ? Math.min(minutes * 60_000, left) : 0
      const end = Math.min(now() + ms, session.until)
      // The only tool that changes something: not before the call is in the access log.
      whenLogged(() => { until = end; options.journal.detail(ms) })
      return { level: ms ? 'debug' : 'info', until: ms ? new Date(end).toISOString() : null }
    },
    check_sync: ({ full = false }, signal) => alone('check_sync', async () => {
      if (!compared || now() - compared.at >= COMPARE_AGAIN_MS || now() < compared.at || (full && !compared.full)) {
        if (compared && now() - compared.at < COMPARE_AGAIN_MS && now() >= compared.at) throw new AuditError('busy', 'The server is asked at most once a minute.', `Ask again in ${Math.ceil((compared.at + COMPARE_AGAIN_MS - now()) / 1000)} seconds.`)
        const at = now()
        const found = await askWindow('compare', { full }, COMPARE_MS, signal)
        if (signal.aborted) throw new AuditError('stopped')
        if (!found) throw new AuditError('timeout', 'The window did not answer.', 'live_state says whether it hangs.')
        compared = { at, full, found }
      }
      const { rows = [], ...rest } = compared.found
      // Row by row: the redactor stops in a value that is too large.
      return { ...clean(rest), comparedAt: new Date(compared.at).toISOString(), full: compared.full, rows: rows.map(clean) }
    }),
    window_snapshot: ({ mode, text = false }, signal) => alone('window_snapshot', async () => {
      if (mode === 'picture') {
        if (!text) throw new AuditError('refused')
        return pictureOf(signal)
      }
      const found = await askWindow('window', { text }, LOOK_MS, signal)
      if (!found) throw signal.aborted ? new AuditError('stopped') : silent()
      const { rows = [], ...rest } = found
      return { ...clean(rest), rows: rows.map(clean) }
    }),
    performance_trace: ({ seconds }, signal) => alone('performance_trace', async () => {
      const contents = () => { const window = options.window(); return window && !window.isDestroyed() ? window.webContents : null }
      let found
      try { found = await (options.record ?? recordProfile)({ seconds, rendererContents: contents, signal, interval: 1000 }) } catch { throw new AuditError('failed', 'The profile could not be taken.') }
      if (!found && !signal.aborted) throw new AuditError('busy', 'The owner records a profile of their own.', 'Try again in some minutes.')
      if (!found) throw new AuditError('stopped')
      return { seconds: found.seconds, main: { ...hottest(found.main, options.roots), loopDelayMs: Object.fromEntries(Object.entries(found.loop).map(([name, value]) => [name, Math.round(value * 10) / 10])) }, window: found.renderer ? hottest(found.renderer, options.roots) : null }
    }),
  }

  return {
    answer: (name, args, { signal, session, more, whenLogged }) => answers[name](args, signal, session, more, whenLogged),
    /** What the main window sent (main.cjs has checked that it was that one). */
    fromWindow(id, text) {
      const done = pending.get(id)
      if (!done) return
      let result = null
      if (typeof text === 'string' && text.length <= WINDOW_BYTES) { try { result = JSON.parse(text) } catch { /* no answer */ } }
      done(result?.ok === true && result.value && typeof result.value === 'object' ? result.value : null)
    },
    /** The access is over: no more detail, nothing kept. Calls that run end by their signal. */
    close() { options.journal.detail(0); compared = null },
  }
}

module.exports = { COMPARE_AGAIN_MS, createLiveAnswers, hottest }
