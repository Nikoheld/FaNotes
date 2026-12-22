'use strict'

// A stand-in for the running app in the tests of the audit tools: the real connection (electron/audit/live.cjs) with an
// access that is on, and a window that answers with planted secrets and hostile text. No Electron.

const path = require('node:path')
const { ORDER, SECRETS } = require('./audit-fixture.cjs')
const { createLive } = require('../../electron/audit/live.cjs')
const { ownVersion } = require('../../electron/audit/permission.cjs')
const { newSession, openSession } = require('../../electron/audit/session.cjs')

const frame = (functionName, url, lineNumber = 0) => ({ functionName, url, lineNumber, columnNumber: 0, scriptId: '1' })
/** A profile with a function of the app, one with a name and a file that are somebody's text, and one that waits. */
const profileOf = (root) => ({
  nodes: [frame('(root)', ''), frame('(idle)', ''), frame('saveNote', path.join(root, 'main.bundle.cjs'), 41), frame(`${ORDER} ${SECRETS.openAiApiKey}`, `file:///home/person/Mathe/${SECRETS.noteKey}.js`), frame('readFileSync', 'node:fs', 9)].map((callFrame, index) => ({ id: index + 1, callFrame })),
  samples: [2, 3, 3, 4, 5, 2], timeDeltas: [0, 4000, 3000, 2000, 1000, 500], startTime: 0, endTime: 10_500,
})

/** What `capturePage` gives, one pixel for each field of the mark the app has asked the window to draw. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
const imageOf = (greys) => ({ getSize: () => ({ width: greys.length, height: 1 }), crop: ({ width }) => imageOf(greys.slice(0, width)), toBitmap: () => Buffer.from(greys.flatMap((grey) => [grey, grey, grey, 255])), toPNG: () => PNG })
/** Where the window says it has drawn them. */
const PLACES = Array.from({ length: 8 }, (_, index) => [(index + 0.5) / 8, 0.5])

/** What the main window says, as src/lib/audit/answers.ts gives it. */
const WINDOW = {
  state: {
    hidden: false, focused: true, bar: true,
    sync: {
      status: 'error', signedIn: true, vaultSync: true, lastSyncAt: '2026-12-01T10:00:00.000Z', error: `${ORDER}: Bearer ${SECRETS.noteBearer}`, progress: { phase: 'push', done: 1, total: 3 }, pausedUntil: null,
      pendingLocal: 2, trackedFiles: 7, heldRemote: 0, openConflicts: 1, formatHeld: 0, failedCount: 2, openWork: 'unsaved', otherAccountsVault: false, account: SECRETS.profileOwnerId,
      failed: [{ path: `Mathe/${ORDER}.md`, reason: `${ORDER} ${SECRETS.grokApiKey}` }, { path: `Mathe/${SECRETS.fileName}.md`, reason: 'x' }],
    },
  },
  window: {
    width: 1200, height: 800, left: 0,
    rows: [
      { depth: 0, role: 'main', box: [0, 0, 1200, 800] }, { depth: 1, role: 'button', box: [0, 0, 30, 30], words: 'Neue Notiz', pressed: false, [ORDER]: ORDER }, { depth: 1, role: 'treeitem', box: [0, 40, 200, 20], words: `${ORDER} ${SECRETS.noteKey}`, selected: true },
      { depth: 1, role: ORDER, box: [ORDER, 1, 2, 3], withheld: true, characters: 12 }, { depth: 1, role: 'note-text', box: [200, 0, 900, 700], characters: 900 }, { depth: 1, role: 'textbox', box: [0, 0, 1, 1], secret: true, filled: ORDER }, null,
    ],
  },
  'before-picture': { words: 'Neue Notiz\n# Algebra', at: PLACES }, 'after-picture': { same: true },
  compare: {
    ok: true, complete: true, during: 'idle', cursor: 12, newest: 14, ownDevice: 'dev-planted', entries: 9, deleted: 1, tracked: 7, same: 4, moved: 2, movedPaths: [`Mathe/${ORDER}.md`, `Mathe/${SECRETS.titleToken}.md`], left: 0,
    rows: [
      { path: 'Mathe/Algebra.fanote', state: 'newer-there', here: 1, there: 3, deviceId: 'other-planted' }, { path: `Mathe/${ORDER}.md`, state: 'missing-there', here: 2 }, { path: 'Mathe/Analysis.fanote', name: `Kaputt/${SECRETS.titleToken}.fanote`, state: 'other-name', here: 1, there: 1, deviceId: 'dev-planted' },
      { path: `Mathe/${SECRETS.folderName}/x.md`, state: 'missing-here', id: 'abc', there: 1, bytes: 77, deviceId: null }, { path: null, state: 'name-unreadable', id: 'def', there: 1, bytes: 5, deviceId: 'other-planted' }, { path: 'x', state: ORDER },
    ],
  },
}

/**
 * Switches the access on for `area` (audit-fixture.cjs `space`) and listens. `window(what, wish)`: what the window says,
 * undefined for a window that hangs. `log(call)`: instead of the access log. Returns `{ live, session, raw, calls, asked, close, … }`.
 */
async function standIn(area, { window = (what) => WINDOW[what], log, holds = () => true, minutes = 60, journal = {}, record, mainWindow, ...more } = {}) {
  const session = newSession({ now: Date.now(), minutes, version: ownVersion(), vaultPath: area.vault })
  const raw = openSession(area.profile, session)
  const calls = []
  const asked = []
  const detail = []
  const contents = { isDestroyed: () => false, capturePage: async () => imageOf(asked.findLast((question) => question.what === 'before-picture').wish.mark) }
  const live = createLive({
    userData: () => area.profile, version: ownVersion(), startedAt: Date.now() - 5000, roots: [area.profile], openNote: () => 'Mathe/Algebra.fanote',
    // Nothing is cleaned here: what the tool itself lets through must be clean.
    journal: { active: () => true, start: () => 'deadbeef', detailed: () => (detail.at(-1) ?? 0) > 0, detail: (ms) => detail.push(ms), news: async () => false, clean: (value) => value, ...journal },
    window: mainWindow ?? (() => ({ isDestroyed: () => false, webContents: contents })),
    ask: (_contents, question) => { asked.push(question); const value = question.what === 'cancel' ? undefined : window(question.what, question.wish); if (value !== undefined) setImmediate(() => live.fromWindow(question.id, JSON.stringify({ ok: true, value }))) },
    windows: () => [{ kind: 'main', visible: true, focused: true, title: ORDER }, { kind: ORDER, visible: false }], processes: () => [{ kind: 'main', megabytes: 120, cpuPercent: 0.5 }, { kind: SECRETS.noteShare, megabytes: 'viel' }],
    record: record ?? (async ({ seconds }) => ({ seconds, main: profileOf(area.profile), renderer: profileOf(area.profile), loop: { p50: 1.234, p99: 5, max: 20 } })), ...more,
  })
  const wish = { session, holds, log: log ?? ((call) => calls.push(call)) }
  const listens = await live.open(wish)
  return { live, session, raw, calls, asked, detail, wish, listens, close: () => live.close() }
}

/** Cases for tools.test.cjs. The first comparison is a full one: another is only made after a minute. */
const LIVE_CASES = {
  live_state: [{}, { names: true }],
  log_follow: [{ wait: 0 }, { wait: 0, after: '1.deadbeef.1', names: true, limit: 200 }, { wait: 0, after: '1.deadbeef.1', level: 'warn', areas: ['save', 'window'], limit: 3 }, { wait: 0, after: '1.deadbeef.1', note: 'Mathe/Algebra.fanote' }],
  log_level: [{}, { level: 'info', minutes: 1 }],
  check_sync: [{ full: true, names: true }, {}, { state: ['missing-there', 'other-name'], names: true, limit: 1 }, { limit: 1, cursor: 'o1' }],
  window_snapshot: [{}, { text: true, limit: 2, cursor: 'o1' }, { mode: 'picture', text: true }],
  performance_trace: [{ seconds: 5 }],
}

module.exports = { LIVE_CASES, PLACES, PNG, WINDOW, imageOf, profileOf, standIn }
