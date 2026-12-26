'use strict'

// Turns what main.cjs sees (IPC calls, errors, settings, lost processes) and what the window reports into journal events.
// main.cjs only calls these functions; none of them throws, and none looks at the content of a note.

const fsp = require('node:fs/promises')
const { createJournal } = require('./journal.cjs')
const { ERROR_CLASSES } = require('../diagnostics.cjs')
const { NOTE_FILE, createRedactor } = require('./redact.cjs')
const { SETTINGS_SCHEMA } = require('../settings-sanitize.cjs')
const { RESUME_GRACE_MS } = require('../main-lag.cjs')
const { journalValue, secretsOf, settingClass } = require('./settings-classes.cjs')

/** [area, event, where the note is]: 'path' = first argument, 'field' = its noteRelativePath, 'none' = no note. */
const EVENTS = {
  'write-file': ['save', 'text', 'path'],
  'save-drawing': ['save', 'ink', 'field'],
  'write-pdf-side-pages': ['save', 'side-pages', 'path'],
  'write-note-text-fields': ['save', 'text-boxes', 'path'],
  'merge-note-text-fields': ['save', 'text-boxes', 'path'],
  'write-note-annotations': ['save', 'marks', 'path'],
  'save-worksheet': ['save', 'worksheet', 'none'],
  'story-write': ['save', 'story', 'path'],
  'read-famd-ink': ['open', 'ink', 'path'],
  'create-note': ['vault', 'note-created', 'result'],
  'create-folder': ['vault', 'folder-created', 'result'],
  'story-create': ['vault', 'note-created', 'result'],
  'rename-entry': ['vault', 'renamed', 'path'],
  'move-entry': ['vault', 'moved', 'path'],
  'duplicate-folder': ['vault', 'folder-copied', 'path'],
  'select-vault': ['vault', 'chosen', 'none'],
  'set-folder-locations': ['vault', 'locations', 'none'],
  'trash-entry': ['trash', 'put-in', 'path'],
  'restore-trashed': ['trash', 'taken-out', 'none'],
  'delete-worksheet': ['trash', 'worksheet', 'none'],
  'keep-note-history-point': ['history', 'point', 'path'],
  'read-note-history': ['history', 'read', 'path'],
  'copy-note-history': ['vault', 'note-created', 'result'],
  'free-storage': ['history', 'freed', 'none'],
  'restore-note-history-files': ['history', 'files', 'path'],
  'convert-famd-notes': ['convert', 'run', 'none'],
  'import-worksheet': ['import', 'worksheet', 'none'],
  'import-worksheet-from-data': ['import', 'worksheet', 'none'],
  'import-pdf-note': ['import', 'pdf', 'result'],
  'create-pdf-note-from-bytes': ['import', 'pdf', 'result'],
  'append-pdf-note-bytes': ['import', 'pdf-pages', 'path'],
  'import-files': ['import', 'files', 'none'],
  'import-dropped-file': ['import', 'file', 'result'],
  'import-office-document': ['import', 'office', 'path'],
  'import-subject-book': ['import', 'book', 'result'],
  'import-onenote': ['import', 'onenote-opened', 'none'],
  'import-onenote-pages': ['import', 'onenote-pages', 'none'],
  'open-fanote-paths': ['import', 'fanote-files', 'none'],
  'export-note-pdf': ['share', 'pdf-export', 'none'],
  'lm-studio-transform': ['ai', 'transform', 'none'],
  'ai-transform': ['ai', 'transform', 'none'],
  'ai-ask': ['ai', 'ask', 'none'],
  'ai-chat': ['ai', 'chat', 'none'],
  'ai-test': ['ai', 'test', 'none'],
  'enhanced-math-install': ['recognise', 'math-model-install', 'none'],
  'qwen-vision-install': ['recognise', 'vision-model-install', 'none'],
  'update-check': ['update', 'check', 'none'],
  'update-download': ['update', 'download', 'none'],
  'update-install': ['update', 'install', 'none'],
  'update-install-later': ['update', 'install-later', 'none'],
  'reset-app-data': ['app', 'reset', 'none'],
  'unsaved-restore': ['save', 'unsaved-restored', 'none'],
  'unsaved-discard': ['save', 'unsaved-discarded', 'none'],
  'sync-write': ['sync', 'file-written', 'path'],
  'sync-remove': ['sync', 'file-removed', 'path'],
}
/** The area of a slow or failed call that is no event of its own. */
const AREA_OF = [
  [/^sync-/u, 'sync'], [/^(?:ai|lm-studio)-|^grok-build$/u, 'ai'], [/^search$|^os-search-/u, 'search'], [/^update-/u, 'update'], [/^import-|onenote|subject-book/u, 'import'],
  [/^recognize-|^enhanced-math-|^qwen-vision-|^ink-|pdf-ocr|recognition/u, 'recognise'], [/^(?:share|note)-open/u, 'share'], [/history|backup/u, 'history'], [/settings$/u, 'settings'],
]
/** Calls that wait for a person, a server or a long job: slow is normal, so only their end counts. */
const PATIENT = /^(?:pick-|select-|import-|ai-|lm-studio-|grok-build|update-|enhanced-math-|qwen-vision-|before-close|request-close|confirm-close|export-|open-|sync-scan|school-|os-search-|render-|convert-|complete-onboarding|markdown-default|external-file|show-|bootstrap)/u
const SLOW_MS = 500
/** Codes that say something about the disk under the notes. */
const DISK = new Set(['ENOSPC', 'EDQUOT', 'EROFS', 'EIO', 'EMFILE', 'ENFILE', 'EACCES', 'EPERM', 'EBUSY'])
/** Asking for a file that is not there is how several readers look for one. */
const READER = /^(?:read|get|list|load|sync-(?:read|stat))/u

const LOSS = /^[a-z][a-z-]{0,39}$/u
const WORD = /^[A-Za-z][A-Za-z ]{0,29}$/u
const ERROR_CODE = /^[A-Z][A-Z0-9_]{1,39}$/u
const HASH = /^[0-9a-f]{12}$/u
const FRAME_FILE = /^[A-Za-z0-9_]{1,40}-[A-Za-z0-9_-]{6,12}\.m?js$/u
const STALL_PHASES = new Set(['sync', 'save', 'index', 'open', 'other'])
/** Histograms the window collects: pen and typing delay, long tasks. */
const WINDOW_FIGURES = new Set(['pen.delay', 'input.slow', 'window.long-task'])
const PLACEHOLDERS = 8

const sizeOf = (value) => (typeof value === 'string' ? value.length : value && typeof value === 'object' && Number.isInteger(value.byteLength) ? value.byteLength : undefined)
const pathIn = (value) => (typeof value === 'string' ? value : typeof value?.relativePath === 'string' ? value.relativePath : undefined)

/** Megabytes in use, for the hourly figures. */
const memoryFigures = (processes) => {
  const total = { main: 0, window: 0, gpu: 0, helpers: 0 }
  for (const item of processes) total[item.type === 'Browser' ? 'main' : item.type === 'Tab' ? 'window' : item.type === 'GPU' ? 'gpu' : 'helpers'] += (item.memory?.workingSetSize ?? 0) / 1024
  return Object.fromEntries(Object.entries(total).map(([kind, mb]) => [`memory.${kind}`, Math.round(mb)]))
}

/** options: see createJournal, plus getSettings() -> the settings in use, onSwitch(on) when the journal begins or ends. */
function createAuditHost(options) {
  let journal = null
  /** Without a journal, what goes to a tool is cleaned all the same. */
  let spare = null
  const secrets = () => secretsOf(options.getSettings?.())
  try {
    journal = createJournal({ ...options, secrets })
  } catch (error) {
    console.warn('FaNotes: Protokoll konnte nicht gestartet werden:', error?.message ?? error)
  }
  /** Every entry point ends here: a fault in the journal is the journal's own. */
  const safely = (work) => (...args) => {
    if (!journal) return undefined
    try { return work(...args) } catch { return undefined }
  }

  const ipcDone = safely((channel, args, startedAt, result, error, failed) => {
    if (!journal.active()) return
    const name = channel.slice('fanotes:'.length)
    if (name.startsWith('audit-')) return
    const ms = performance.now() - startedAt
    journal.time(`ipc.${name}`, ms)
    const event = EVENTS[name]
    if (journal.detailed()) journal.record('debug', 'ipc', 'call', { note: typeof args[0] === 'string' && NOTE_FILE.test(args[0]) ? args[0] : undefined, ms, bytes: sizeOf(result), d: { call: name, ...(failed ? { ok: false } : {}) } })
    // Nearly every call ends here.
    if (!event && !failed && !(ms >= SLOW_MS)) return
    const [area, what, where] = event ?? [AREA_OF.find(([pattern]) => pattern.test(name))?.[1] ?? 'ipc', '', 'path']
    const note = () => {
      const found = where === 'path' ? args[0] : where === 'field' ? args[0]?.noteRelativePath : where === 'result' ? pathIn(result) : undefined
      return typeof found === 'string' && (event || NOTE_FILE.test(found)) ? found : undefined
    }
    if (failed) {
      const code = typeof error?.code === 'string' ? error.code : ''
      if (code === 'ENOENT' && READER.test(name)) return
      journal.record('warn', area, 'failed', { note: note(), ms, error, d: { call: name } })
      if (DISK.has(code) && !READER.test(name)) journal.record('error', 'disk', 'write-failed', { code, d: { call: name } })
      return
    }
    if (!event) {
      if (!PATIENT.test(name)) journal.record('info', area, 'slow', { note: note(), ms, d: { call: name } })
      return
    }
    // Nothing chosen in a dialog, or an empty merge that only reads.
    if (where === 'result' && !note()) return
    if (name === 'merge-note-text-fields' && !args[1]?.upserts?.length && !args[1]?.deletes?.length) return
    const details = {}
    if (area === 'ai') {
      const provider = args[0]?.provider ?? args[0]?.connection?.provider ?? (name.startsWith('lm-studio') ? 'lmstudio' : undefined)
      if (SETTINGS_SCHEMA.aiProvider.values.includes(provider)) details.provider = provider
    }
    if (name === 'rename-entry' || name === 'move-entry') { const target = pathIn(result); if (target) details.to = journal.pseudonyms.note(target) }
    if (name === 'convert-famd-notes') for (const key of ['converted', 'skipped', 'failed']) if (Number.isFinite(result?.[key])) details[key] = result[key]
    if (name === 'restore-trashed' && Array.isArray(result)) details.count = result.length
    journal.record('info', area, what, {
      note: note(), ms, ...(area === 'save' || name === 'sync-write' ? { bytes: sizeOf(args[1]) } : area === 'open' || area === 'ai' ? { bytes: sizeOf(result) } : {}), d: details,
    })
  })

  const settingsChanged = safely((before, after) => {
    if (!journal.active()) return
    for (const key of new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})])) {
      const old = before?.[key]
      const next = after?.[key]
      if (old === next || (typeof next === 'object' && JSON.stringify(old) === JSON.stringify(next))) continue
      // The app remembers the note it shows: this is where one is opened.
      if (key === 'lastOpenNotePath') { if (next) journal.record('info', 'open', 'note', { note: next }); continue }
      const value = journalValue(key, next)
      journal.record('info', 'settings', 'changed', { d: { ...(settingClass(key) ? { key } : { unclassified: true }), ...(value !== undefined ? { value } : {}) } })
    }
  })

  /** The journal cuts a text after it is cleaned: a cut before that can go through a secret. Nothing of the app is this long. */
  const whole = (value) => (value.length > 20_000 ? '…' : value)

  const cleanFrames = (frames) => (Array.isArray(frames) ? frames : []).slice(0, 8).flatMap((frame) => (
    typeof frame?.file === 'string' && FRAME_FILE.test(frame.file) && Number.isInteger(frame.line) && frame.line >= 0 ? [`${frame.file}:${frame.line}:${Number.isInteger(frame.col) ? frame.col : 0}`] : []
  ))

  /**
   * What the window sends (src/lib/audit/client.ts). A message is one of the app's own sentences with placeholders, and so
   * is a `c` value; the window looks both up and sends nothing it does not know. Every field is checked again: words by
   * pattern, names become pseudonyms here.
   */
  const fromWindow = safely((event) => {
    if (!event || typeof event !== 'object' || !journal.active()) return
    if (event.k === 'error') {
      if (!ERROR_CLASSES.includes(event.class) || !HASH.test(event.hash ?? '')) return
      journal.record(event.shown ? 'warn' : 'error', 'window', event.shown ? 'error-shown' : 'exception', {
        ...(ERROR_CODE.test(event.code ?? '') ? { code: event.code } : {}),
        ...(event.shown ? {} : { engine: event.msg }),
        d: { type: event.class, hash: event.hash, ...(event.shown && typeof event.msg === 'string' ? { msg: whole(event.msg) } : {}), at: cleanFrames(event.frames) },
      })
    } else if (event.k === 'figures') {
      if (WINDOW_FIGURES.has(event.name)) journal.merge(event.name, { buckets: event.buckets, sum: event.sum, max: event.max })
    } else if (event.k === 'freeze') {
      if (Number.isFinite(event.ms) && event.ms >= 0 && STALL_PHASES.has(event.phase)) journal.record('warn', 'window', 'freeze', { ms: event.ms, d: { during: event.phase } })
    } else if (event.k === 'sync') {
      const level = ['info', 'warn', 'error'].includes(event.level) ? event.level : 'info'
      const details = typeof event.msg === 'string' ? { msg: whole(event.msg) } : {}
      let note
      let left = PLACEHOLDERS
      for (const [key, value] of Object.entries(event.values ?? {})) {
        if (left-- <= 0) break
        if (/^n\d$/u.test(key) && Number.isFinite(value)) details[key] = value
        else if (/^p\d$/u.test(key) && typeof value === 'string' && value) {
          details[key] = NOTE_FILE.test(value) || value.includes('/') ? journal.pseudonyms.note(value) : journal.pseudonyms.text(value)
          if (!note && NOTE_FILE.test(value)) note = value
        } else if (/^c\d$/u.test(key) && typeof value === 'string') details[key] = whole(value)
      }
      if (ERROR_CODE.test(event.code ?? '')) details.code = event.code
      journal.record(level, /Konflikt/u.test(details.msg ?? '') ? 'conflict' : 'sync', 'message', { note, d: details })
    }
  })

  // Only the resume message that may follow tells whether the computer slept instead: a freeze waits that long.
  const freezes = new Set()
  const settle = (freeze) => {
    if (!freezes.delete(freeze)) return
    clearTimeout(freeze.timer)
    journal.time('main.freeze', freeze.ms)
    journal.record('warn', 'app', 'freeze', { at: freeze.at, ms: freeze.ms, d: { during: freeze.during } })
  }
  const settleAll = () => { for (const freeze of [...freezes]) settle(freeze) }
  const dropFreezes = () => { for (const freeze of freezes) clearTimeout(freeze.timer); freezes.clear() }
  const switched = () => { try { options.onSwitch?.(journal.active()) } catch { /* the freezes are missing then */ } }

  /** The settings page, which has the words for what fails. `openFolder(path)` resolves to a text when it could not. */
  const control = async (action, openFolder) => {
    if (!journal) throw new Error('The journal is not available.')
    if (action === 'on' || action === 'off') {
      if (action === 'off') settleAll()
      try { journal.setOn(action === 'on') } finally { switched() }
    } else if (action === 'clear') {
      dropFreezes()
      if (!await journal.clear()) throw new Error('Some files of the journal could not be deleted.')
    } else if (action === 'folder') {
      await fsp.mkdir(journal.folder(), { recursive: true, mode: 0o700 })
      const failure = await openFolder(journal.folder())
      if (failure) throw new Error('The folder could not be opened.')
    } else if (action !== 'status') throw new TypeError('Unknown action.')
    return journal.status()
  }

  const quit = safely(() => { settleAll(); journal.record('info', 'app', 'quit'); journal.close() })
  // Some ends skip before-quit (an update that installs itself, app.exit).
  options.onExit?.(quit)

  return {
    ipcDone,
    settingsChanged,
    fromWindow,
    control,
    /** The profile folder is final and the settings are known. */
    open: safely(() => { journal.open(); switched() }),
    started: safely((d) => journal.record('info', 'app', 'start', { d })),
    startPhase: safely((phase, ms) => { journal.time(`start.${phase}`, ms); journal.record('info', 'app', 'start-phase', { ms, d: { phase } }) }),
    /** kind: 'exception' or 'rejection'. Written before it returns: there may be no later. */
    crashed: safely((kind, reason) => { settleAll(); journal.record('error', 'app', kind, { error: reason, now: true }) }),
    /** A window or helper process that ended. `quitting`: helpers are ended on purpose then. */
    processGone: safely((what, details, quitting = false) => {
      if (!details || details.reason === 'clean-exit') return
      journal.record(quitting ? 'info' : 'error', what === 'window' ? 'window' : 'app', what === 'window' ? 'gone' : 'helper-gone', {
        now: !quitting,
        d: { reason: LOSS.test(details.reason ?? '') ? details.reason : 'other', exitCode: details.exitCode, ...(WORD.test(details.type ?? '') ? { process: details.type } : {}) },
      })
      if (!quitting) journal.figures()
    }),
    window: safely((event, level = 'info') => journal.record(level, 'window', event)),
    /** The main process stood still for `ms`; `during` is a fixed word (main-lag.cjs). */
    frozen: safely((ms, during) => {
      if (!journal.active()) return
      const freeze = { ms, during, at: Date.now() }
      freeze.timer = setTimeout(() => safely(settle)(freeze), options.freezeWaitMs ?? RESUME_GRACE_MS + 1000)
      freeze.timer.unref?.()
      freezes.add(freeze)
    }),
    /** They were sleep after all (main-lag.cjs, onRetract). */
    notFrozen: safely((events) => {
      for (const { ms, op } of events) {
        const freeze = [...freezes].find((item) => item.ms === ms && item.during === op)
        if (freeze) { clearTimeout(freeze.timer); freezes.delete(freeze) }
      }
    }),
    /** The access for an agent began or ended (access-host.cjs). */
    access: safely((event, d) => journal.record('info', 'audit', event, { d })),
    /** For the tools while the access is on (live-answers.cjs). `news` is false without a journal. */
    live: {
      active: () => journal?.active() === true,
      start: () => journal?.start ?? '',
      detailed: () => journal?.detailed() === true,
      detail: safely((ms) => journal.detail(ms)),
      news: async (wish) => (journal ? journal.news(wish) : false),
      clean: (value) => (journal?.redactor ?? (spare ??= createRedactor({ secrets, appRoots: options.appRoots }))).value(value),
    },
    power: safely((event) => journal.record('info', 'app', event)),
    update: safely((outcome, reason) => journal.record(/fail/u.test(outcome) ? 'warn' : 'info', 'update', outcome, { d: { reason } })),
    /** The end of the app. After it nothing is written. */
    quit,
  }
}

module.exports = { EVENTS, createAuditHost, memoryFigures }
