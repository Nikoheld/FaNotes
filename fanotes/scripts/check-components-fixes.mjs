// Pure checks for the beta8 "components" fix group: live ink revive, conversion transcript, calendar editor rebase,
// flashcard external edits, share directory rebase, work-request log scrub, account stats own-file guard, and the
// wiring of the component-only fixes (annotation dirty flag, homework reload order).
// Synthetic data only. Run: node scripts/check-components-fixes.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'
import * as Y from 'yjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const source = (relative) => readFileSync(join(root, relative), 'utf8')
const server = await createServer({ root, appType: 'custom', logLevel: 'error', optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } })
try {
  // 51: a remote stroke that fails the sanitizer is skipped, never kept raw.
  {
    const { LiveInk } = await server.ssrLoadModule('/src/lib/collab/liveInk.ts')
    const { reviveSanitizedStroke } = await server.ssrLoadModule('/src/lib/liveInkRevive.ts')
    const { readSavedInkStrokes } = await server.ssrLoadModule('/src/lib/inkDocument.ts')
    const revive = (value) => reviveSanitizedStroke(readSavedInkStrokes([value], '#000'))
    const writer = new Y.Doc()
    const reader = new Y.Doc()
    const added = []
    const live = new LiveInk(reader, (change) => added.push(...change.added), revive)
    const put = (id, json) => {
      const entry = new Y.Map()
      entry.set('j', json)
      entry.set('o', 1)
      writer.getMap('strokes').set(id, entry)
    }
    writer.on('update', (update) => Y.applyUpdate(reader, update))
    put('bad-none', '{"color":"#000"}')
    put('bad-empty', '{"color":"#000","points":[]}')
    put('good', JSON.stringify({ color: '#112233', width: 2, points: [{ x: 0.1, y: 0.1, t: 0, pressure: 0.5 }, { x: 0.2, y: 0.2, t: 5, pressure: 0.5 }] }))
    assert.equal(added.length, 1, '#51 only the valid remote stroke is added')
    assert.ok(Array.isArray(added[0].points) && added[0].points.length === 2)
    assert.ok(added.every((stroke) => Array.isArray(stroke.points)), '#51 no stroke without points reaches the board')
    live.destroy()
    assert.match(source('src/components/DrawingBoard.tsx'), /reviveSanitizedStroke\(safeInkStrokes\(/u, '#51 the board revives through the throwing helper')
  }

  // 52: a selection conversion keeps the other lines of the page transcript.
  {
    const { transcriptAfterConversion } = await server.ssrLoadModule('/src/lib/transcriptUpdate.ts')
    assert.equal(transcriptAfterConversion('0.1000\tA\n0.2000\tB', 'C', 'selection'), '0.1000\tA\n0.2000\tB\nC')
    assert.equal(transcriptAfterConversion('', 'C', 'selection'), 'C')
    assert.equal(transcriptAfterConversion('0.1000\tA', 'ABC', 'page'), 'ABC', '#52 a whole-page conversion replaces')
  }

  // 53: the editor writes only what the user changed over the newer synced event.
  {
    const model = await server.ssrLoadModule('/src/lib/calendarModel.ts')
    const { rebaseEditedEvent, createEvent, expandOccurrences, wallKey, dateKey, addDays, startOfDay, emptyCalendarDocument, saveOccurrenceEdit, upsertEvent } = model
    const start = new Date(2026, 11, 10, 9, 0)
    const document = emptyCalendarDocument()
    const calendarId = document.calendars[0].id
    const event = createEvent({ calendarId, title: 'Test', start, end: new Date(2026, 11, 10, 10, 0), location: 'Room 1', notes: 'old' })
    // The editor shape of a non-recurring event equals its stored shape (what the rebase relies on).
    const occurrence = expandOccurrences(upsertEvent(document, event), new Date(2026, 11, 1), new Date(2026, 11, 31))[0]
    assert.equal(wallKey(occurrence.start), event.start)
    assert.equal(wallKey(occurrence.end), event.end)
    const allDay = createEvent({ calendarId, title: 'Day', start: new Date(2026, 11, 12), end: new Date(2026, 11, 14), allDay: true })
    const dayOccurrence = expandOccurrences(upsertEvent(document, allDay), new Date(2026, 11, 1), new Date(2026, 11, 31))[0]
    assert.equal(dateKey(dayOccurrence.start), allDay.start)
    assert.equal(dateKey(addDays(startOfDay(dayOccurrence.end), -1)), allDay.end)

    const opened = { ...event }
    const synced = { ...event, location: 'Room 9', notes: 'newer', start: '2026-12-10T11:00', end: '2026-12-10T12:00' }
    const merged = rebaseEditedEvent(opened, { ...opened, title: 'Renamed' }, synced, false)
    assert.equal(merged.title, 'Renamed')
    assert.equal(merged.location, 'Room 9', '#53 a synced location survives')
    assert.equal(merged.notes, 'newer', '#53 synced notes survive')
    assert.equal(merged.start, '2026-12-10T11:00', '#53 a synced time survives')
    const own = rebaseEditedEvent(opened, { ...opened, location: 'Hall' }, synced, false)
    assert.equal(own.location, 'Hall', 'what the user changed wins')
    assert.equal(own.notes, 'newer')
    const moved = rebaseEditedEvent(opened, { ...opened, start: '2026-12-10T08:00', end: '2026-12-10T09:00' }, synced, false)
    assert.equal(moved.start, '2026-12-10T08:00', 'a time the user changed wins')
    const recurring = rebaseEditedEvent(opened, { ...opened, title: 'x' }, synced, true)
    assert.equal(recurring.start, opened.start, 'a repeating occurrence keeps its own times')
    assert.equal(rebaseEditedEvent(opened, opened, undefined, false), opened, 'an event deleted meanwhile is written as edited')
    const shared = JSON.parse(source('scripts/fixtures/event-editor-cases.json')).cases
    for (const item of shared) {
      assert.deepEqual(rebaseEditedEvent(item.opened, item.edited, item.current ?? undefined, item.recurring), item.expected, `#53 case ${item.id}: ${item.title}`)
    }
    const saved = saveOccurrenceEdit(upsertEvent(document, synced), event.id === synced.id ? event.id + '@2026-12-10' : null, merged, 'one')
    assert.equal(saved.events.find((item) => item.id === event.id).location, 'Room 9')
    const view = source('src/components/CalendarView.tsx')
    assert.match(view, /rebaseEditedEvent\(editor\.opened, editor\.event, latest, editor\.recurring\)/u)
  }

  // 54 / 55: wiring of the two component-only fixes.
  {
    const { createManagedNoteStore } = await server.ssrLoadModule('/src/lib/managedNoteStore.ts')
    const before = globalThis.window
    let file = 'a'
    const wait = () => new Promise((resolve) => setTimeout(resolve, 20))
    globalThis.window = { ...before, fanotes: { readFile: async () => file, writeFile: async (_path, text) => { await wait(); file = text } } }
    const list = createManagedNoteStore({ path: 'x.md', title: 'x', marker: '', empty: () => '', load: (text) => ({ ok: true, document: text }), serialize: (text) => text, merge: (_base, edited) => edited }, () => undefined)
    await list.open()
    const saving = list.edit('ab')
    await list.open()
    assert.deepEqual([list.committed(), file], ['ab', 'ab'], '#54 the reload waits for a save in flight before it reads the file')
    await saving
    globalThis.window = before
    assert.match(source('src/components/HomeworkBoard.tsx'), /void store\.open\(\)[\s\S]{0,300}\[reloadToken, store\]/u, '#54 the board reads through that store')
    const layer = source('src/components/StudyAnnotationLayer.tsx')
    assert.match(layer, /else \{\s*replace\(next\)[\s\S]{0,400}dirtyRef\.current = true\s*\}/u, '#55 a live label edit marks the layer dirty')
  }

  // 56: logs attached to a work request are scrubbed like a bug report's.
  {
    const { workRequestLogs } = await server.ssrLoadModule('/src/lib/bugReport.ts')
    const now = Date.now()
    const logs = workRequestLogs([{ at: now - 1000, kind: 'error', noteId: 'Secret/Diary.fanote', message: "Cannot open 'Secret/Diary.fanote' at /home/user/vault/Secret/Diary.fanote" }], now)
    const text = JSON.stringify(logs)
    assert.ok(!text.includes('Diary'), '#56 no note path or title leaves the device')
    assert.ok(!text.includes('/home/user'), '#56 no local path leaves the device')
    assert.match(logs[0].noteId, /^n-[0-9a-f]{12}$/u)
    assert.match(source('src/components/WorkRequestsPanel.tsx'), /workRequestLogs\(diagnosticLog\.snapshot\(\)\)/u)
  }

  // 57: the review dialog follows an external change to the note, but not its own saves.
  {
    const { shouldAdoptExternalMarkdown } = await server.ssrLoadModule('/src/lib/flashcards.ts')
    assert.equal(shouldAdoptExternalMarkdown('new text', 'old text', ['own 1', 'own 2']), true)
    assert.equal(shouldAdoptExternalMarkdown('own 1', 'own 2', ['own 1', 'own 2']), false, 'a slow echo of an earlier own save is not external')
    assert.equal(shouldAdoptExternalMarkdown('same', 'same', []), false)
  }

  // 58: a stop or publish answer only applies its own change to the current share list.
  {
    const { rebaseShareDirectory } = await server.ssrLoadModule('/src/lib/sync/share.ts')
    const share = (id, extra = {}) => ({ id, link: `https://x/${id}`, ...extra })
    const base = { shares: [share('old')] }
    const stoppedNext = { shares: [share('old', { stopped: true })] }
    const latest = { shares: [share('new'), share('old')] }
    const afterStop = rebaseShareDirectory(latest, base, stoppedNext)
    assert.deepEqual(afterStop.shares.map((item) => [item.id, Boolean(item.stopped)]), [['new', false], ['old', true]], '#58 a stop keeps the share published meanwhile')
    const publishedNext = { shares: [share('new'), share('old')] }
    const stoppedLatest = { shares: [share('old', { stopped: true })] }
    const afterPublish = rebaseShareDirectory(stoppedLatest, base, publishedNext)
    assert.deepEqual(afterPublish.shares.map((item) => [item.id, Boolean(item.stopped)]), [['old', true], ['new', false]], '#58 a publish keeps a stop made meanwhile')
    const removed = rebaseShareDirectory({ shares: [share('new'), share('old', { stopped: true })] }, { shares: [share('old', { stopped: true })] }, { shares: [] })
    assert.deepEqual(removed.shares.map((item) => item.id), ['new'], 'a removal applies, the newer share stays')
  }

  // 59: the own stats file is never replaced by an empty one when the read silently dropped it.
  {
    const { createAccountStatsStore } = await server.ssrLoadModule('/src/lib/accountStatsStore.ts')
    const files = new Map()
    let hide = false
    const host = {
      async readAccountStats() { return hide ? [] : [...files].map(([device, text]) => ({ device, text })) },
      async writeAccountStats(device, text) { files.set(device, text); return true },
    }
    let clock = Date.parse('2026-12-01T10:00:00')
    const store = createAccountStatsStore({ host: () => host, now: () => clock, device: 'laptop01', kind: 'desktop', flushDelayMs: 60_000 })
    store.setVault('/vault')
    store.setCanCreate(true)
    const activity = (ms) => store.record({ path: 'Mathe/A.md', dwellMs: ms })
    activity(60_000)
    await store.flush()
    assert.equal(files.size, 1)
    const first = files.get('laptop01')
    hide = true
    clock += 60_000
    activity(30_000)
    await store.flush()
    assert.equal(files.get('laptop01'), first, '#59 a read that dropped the own file does not overwrite it')
    hide = false
    await store.flush()
    assert.notEqual(files.get('laptop01'), first, 'the kept batch is written once the file reads again')
  }
  console.log('check-components-fixes ok')
} finally {
  await server.close()
}
