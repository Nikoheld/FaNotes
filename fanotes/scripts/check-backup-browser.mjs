import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer } from 'vite'

// Backup browser: pure helpers, deleteNoteBackup and the wiring (settings card, IPC channel, toolbar entry).
const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

const server = await createServer({
  root: fileURLToPath(new URL('..', import.meta.url)),
  appType: 'custom',
  logLevel: 'error',
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true },
})

try {
  const lib = await server.ssrLoadModule('/src/lib/backupBrowser.ts')
  const backups = await server.ssrLoadModule('/src/lib/noteBackup.ts')

  // mergeTimeline: both kinds, newest first, unique keys.
  const timeline = lib.mergeTimeline(
    [
      { id: 'nb-1', createdAt: '2026-12-01T10:00:00.000Z', chars: 1250 },
      { id: 'nb-2', createdAt: '2026-12-03T08:00:00.000Z', label: 'Vor Wiederherstellung', chars: 40 },
    ],
    [{ id: 'v-1', createdAt: '2026-12-02T09:00:00.000Z', bytes: 4096 }],
  )
  assert.deepEqual(timeline.map((entry) => entry.key), ['backup:nb-2', 'version:v-1', 'backup:nb-1'])
  assert.equal(timeline[0].label, 'Vor Wiederherstellung')
  assert.equal(timeline[1].bytes, 4096)
  assert.deepEqual(lib.mergeTimeline(null, undefined), [])
  const tie = lib.mergeTimeline([{ id: 'a', createdAt: '2026-01-01T00:00:00.000Z', chars: 1 }], [{ id: 'b', createdAt: '2026-01-01T00:00:00.000Z', bytes: 1 }])
  assert.equal(tie[0].kind, 'backup', 'a backup sits above a version of the same moment')

  // filterTimeline
  assert.equal(lib.filterTimeline(timeline, 'all').length, 3)
  assert.deepEqual(lib.filterTimeline(timeline, 'backup').map((entry) => entry.id), ['nb-2', 'nb-1'])
  assert.deepEqual(lib.filterTimeline(timeline, 'version').map((entry) => entry.id), ['v-1'])

  // groupByDay: local calendar days, today and yesterday named.
  const now = new Date(2026, 11, 3, 15, 0)
  const local = (day, hour) => new Date(2026, 11, day, hour, 0).toISOString()
  const entries = lib.mergeTimeline([
    { id: 'a', createdAt: local(3, 14), chars: 1 },
    { id: 'b', createdAt: local(3, 9), chars: 1 },
    { id: 'c', createdAt: local(2, 23), chars: 1 },
    { id: 'd', createdAt: new Date(2026, 10, 13, 8).toISOString(), chars: 1 },
  ], [])
  const groups = lib.groupByDay(entries, now)
  assert.deepEqual(groups.map((group) => group.relative), ['today', 'yesterday', 'date'])
  assert.deepEqual(groups.map((group) => group.entries.length), [2, 1, 1])
  assert.equal(groups[0].day, '2026-12-03')

  // summarizeNotes: sorted by latest backup, open note pinned (even without backups), empty summaries skipped.
  const rows = lib.summarizeNotes([
    { notePath: 'Mathe/Algebra.md', entries: [{ id: '1', createdAt: '2026-11-01T10:00:00.000Z', chars: 5 }, { id: '2', createdAt: '2026-11-05T10:00:00.000Z', chars: 5 }] },
    { notePath: 'Bio.md', entries: [{ id: '3', createdAt: '2026-12-01T10:00:00.000Z', chars: 5 }] },
    { notePath: 'Leer.md', entries: [] },
    null,
  ], 'Deutsch/Aufsatz.md')
  assert.deepEqual(rows.map((row) => row.path), ['Deutsch/Aufsatz.md', 'Bio.md', 'Mathe/Algebra.md'])
  assert.equal(rows[0].active, true)
  assert.equal(rows[0].count, 0)
  assert.equal(rows[0].title, 'Aufsatz')
  assert.equal(rows[2].count, 2)
  assert.equal(rows[2].latest, '2026-11-05T10:00:00.000Z')
  assert.equal(rows[2].folder, 'Mathe')
  const pinnedWithBackups = lib.summarizeNotes([{ notePath: 'Bio.md', entries: [{ id: '3', createdAt: '2026-12-01T10:00:00.000Z', chars: 5 }] }, { notePath: 'Neu.md', entries: [{ id: '4', createdAt: '2026-12-02T10:00:00.000Z', chars: 5 }] }], 'Bio.md')
  assert.equal(pinnedWithBackups[0].path, 'Bio.md', 'the open note stays on top even when another note is newer')

  // filterNotes
  assert.deepEqual(lib.filterNotes(rows, 'algeb').map((row) => row.path), ['Mathe/Algebra.md'])
  assert.deepEqual(lib.filterNotes(rows, 'mathe').map((row) => row.path), ['Mathe/Algebra.md'], 'folder names match too')
  assert.equal(lib.filterNotes(rows, '  ').length, 3)
  assert.equal(lib.filterNotes(rows, 'nichts').length, 0)

  // sizes
  assert.equal(lib.formatEntrySize({ chars: 12 }, 'de-CH'), '12 Zeichen')
  assert.match(lib.formatEntrySize({ chars: 1250 }, 'en-US'), /^1\.[2-3]k Zeichen$/u)
  assert.equal(lib.formatEntrySize({ chars: 1250 }, 'de-DE'), '1,3k Zeichen')
  assert.equal(lib.formatEntrySize({ bytes: 100 }, 'de-CH'), '1 KB')
  assert.equal(lib.formatEntrySize({ bytes: 20480 }, 'de-CH'), '20 KB')

  // copy name: local time, no forbidden file-name characters
  assert.equal(lib.backupCopyName('Algebra', new Date(2026, 11, 3, 14, 5)), 'Algebra (Backup 2026-12-03 14-05)')
  assert.equal(lib.backupCopyName('A/B: C?', new Date(2026, 0, 9, 7, 3)), 'A B C (Backup 2026-01-09 07-03)')
  assert.equal(lib.backupCopyName('', new Date(2026, 0, 9, 7, 3)), 'Notiz (Backup 2026-01-09 07-03)')

  // diff summary and equality
  assert.deepEqual(lib.summarizeDiff([{ kind: 'added', text: 'a' }, { kind: 'added', text: 'b' }, { kind: 'removed', text: 'c' }]), { added: 2, removed: 1 })
  assert.equal(lib.sameNoteText('a\r\nb', 'a\nb'), true)
  assert.equal(lib.sameNoteText('a', 'b'), false)

  // deleteNoteBackup: removes exactly one entry of that note, nothing else.
  const first = backups.createNoteBackup([], { notePath: 'A.md', content: 'eins', id: 'nb-a' }).list
  const second = backups.createNoteBackup(first, { notePath: 'A.md', content: 'zwei', id: 'nb-b' }).list
  assert.deepEqual(backups.deleteNoteBackup(second, 'nb-a', 'A.md').map((item) => item.id), ['nb-b'])
  assert.deepEqual(backups.deleteNoteBackup(second, 'nb-a', 'Other.md').map((item) => item.id), ['nb-a', 'nb-b'], 'another note path leaves it alone')
  assert.deepEqual(backups.deleteNoteBackup(second, 'nb-zz', 'A.md').map((item) => item.id), ['nb-a', 'nb-b'])
  assert.deepEqual(backups.deleteNoteBackup(second, '../x', 'A.md').map((item) => item.id), ['nb-a', 'nb-b'])
  assert.deepEqual(backups.deleteNoteBackup([], 'nb-a', 'A.md'), [])

  // Wiring.
  const settings = read('src/components/SettingsModal.tsx')
  assert.match(settings, /id="settings-backups"/u)
  assert.match(settings, /target: 'settings-backups'/u)
  assert.match(settings, /'Backups & Versionen'/u)
  assert.match(settings, /onOpenBackups/u)
  assert.ok(settings.indexOf('id="settings-backups"') < settings.indexOf('id="settings-backup"'), 'the card sits above the server backup card')
  const channel = 'fanotes:read-note-backup-summary'
  assert.ok(read('electron/main.cjs').includes(channel), 'main process channel')
  assert.ok(read('electron/preload.cjs').includes(channel), 'preload channel')
  assert.match(read('electron/preload.cjs'), /readNoteBackupSummary: \(relativePath\) => invoke\(CHANNELS\.readNoteBackupSummary, relativePath\)/u)
  assert.match(read('src/types.ts'), /readNoteBackupSummary\?:/u)
  assert.match(read('src/lib/browserApi.ts'), /readNoteBackupSummary: async/u)
  const main = read('electron/main.cjs')
  const handler = main.slice(main.indexOf('handle(IPC.readNoteBackupSummary'), main.indexOf('handle(IPC.readNoteCompanion'))
  assert.match(handler, /includes\('noteBackups'\)/u, 'cheap precheck before parsing')
  assert.match(handler, /signature/u)
  assert.match(handler, /20000/u)
  const app = read('src/App.tsx')
  assert.match(app, /Backups ansehen…/u)
  assert.match(app, /<BackupBrowser/u)
  assert.match(app, /lazy\(\(\) => import\('\.\/components\/BackupBrowser'\)/u)
  assert.doesNotMatch(app, /history-dialog/u, 'the old history dialog is gone')
  const restore = app.slice(app.indexOf('const restoreBackupEntry'), app.indexOf('const deleteBackupEntry'))
  assert.match(restore, /readDiskNoteText\(path\)/u, 'the restore reads the note from disk, not only the tab')
  assert.match(restore, /openNote\(path\)/u)
  assert.match(restore, /isBackupNotePath\(path\)/u, 'a non-text note is refused')
  assert.match(restore, /requestConfirm/u, 'a differing disk or unsaved tab is confirmed first')
  assert.match(restore, /keepNoteHistoryPoint/u, 'a version restore keeps the current ink in the history first')
  assert.match(restore, /nb-\$\{Date\.now\(\)\.toString\(36\)\}-tab/u, 'unsaved tab text gets its own backup')
  assert.match(restore, /sameText\(tabText, disk\)/u, 'trailing newlines alone do not raise the prompt (PDF note flow)')
  assert.match(restore, /fresh/u, 'backups added meanwhile are merged by id')
  assert.ok(read('electron/preload.cjs').includes('fanotes:keep-note-history-point') && read('electron/main.cjs').includes('fanotes:keep-note-history-point'))
  const component = read('src/components/BackupBrowser.tsx')
  // Without a note the heading is a text of the app and gets translated; a note's own title never is, not even "Verlauf".
  assert.match(component, /<strong key=\{title \? 'note' : 'none'\} data-i18n-ignore=\{title \? '' : undefined\}>\{title \|\| 'Verlauf'\}/u)
  assert.match(component, /notePaths\.filter\(isBackupNotePath\)/u)
  for (const text of ['Wiederherstellen…', 'Ja, wiederherstellen', 'Als neue Notiz', 'Backup löschen', 'Jetzt sichern', 'Identisch mit dem aktuellen Stand.', 'Geöffnete Notiz']) {
    assert.ok(component.includes(text), `component has "${text}"`)
  }

  // Only text notes are listed and restored: a .fanote ZIP must never be read or written as text.
  for (const path of ['a.md', 'dir/b.markdown', 'c.famd', 'd.pdf', 'E.MD']) assert.equal(lib.isBackupNotePath(path), true, path)
  for (const path of ['a.fanote', 'dir/b.FANOTE', 'c.png', 'd.docx', 'e.fanote.md.bak', '', null]) assert.equal(lib.isBackupNotePath(path), false, String(path))

  // Restore-created copies have their own cap and never push manual backups out.
  const mk = (n, label) => ({ id: `nb-${n}`, notePath: 'a.md', createdAt: new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString(), content: 'x', ...(label ? { label } : {}) })
  const manual = Array.from({ length: 40 }, (_, n) => mk(n))
  const restores = Array.from({ length: 30 }, (_, n) => mk(100 + n, 'Vor Wiederherstellung'))
  const capped = backups.capNoteBackups([...manual.slice(0, 10), ...restores, ...manual.slice(10)])
  assert.equal(capped.filter((item) => !item.label).length, 40, 'all manual backups stay')
  assert.equal(capped.filter((item) => item.label).length, 20, 'restore copies are capped at 20')
  assert.equal(capped.filter((item) => item.label)[0].id, 'nb-110', 'the oldest restore copies go first')
  const created = backups.createNoteBackup([...manual, ...restores.slice(0, 20)], { notePath: 'a.md', content: 'now', label: 'Vor Wiederherstellung' })
  assert.equal(created.list.filter((item) => !item.label).length, 40)
  assert.equal(created.list.filter((item) => item.label).length, 20)
  const famd = createRequire(import.meta.url)('../electron/famd.cjs')
  const parsed = famd.parseNoteBackups([...manual, ...restores])
  assert.equal(parsed.filter((item) => !item.label).length, 40, 'main process keeps the same split')
  assert.equal(parsed.filter((item) => item.label).length, 20)

  // A forced history entry keeps the current text and ink even inside the 12-hour window.
  const history = createRequire(import.meta.url)('../electron/note-history.cjs')
  const vault = mkdtempSync(join(process.env.TMPDIR || tmpdir(), 'fanotes-bb-'))
  try {
    const t0 = Date.UTC(2026, 11, 3, 8)
    await history.recordNoteHistorySnapshot(vault, 'n.md', 'v1', { companion: '{"ink":1}', now: t0 })
    await history.recordNoteHistorySnapshot(vault, 'n.md', 'v2', { companion: '{"ink":2}', now: t0 + 60_000 })
    assert.equal((await history.listNoteHistory(vault, 'n.md')).length, 1, 'paced: the second state is not kept')
    await history.recordNoteHistorySnapshot(vault, 'n.md', 'v2', { companion: '{"ink":2}', now: t0 + 120_000, force: true })
    const list = await history.listNoteHistory(vault, 'n.md')
    assert.equal(list.length, 2, 'forced: the current state is kept')
    const kept = await history.readNoteHistory(vault, 'n.md', list[0].id)
    assert.equal(kept.content, 'v2')
    assert.equal(kept.companion, '{"ink":2}', 'the ink companion is kept')
  } finally {
    rmSync(vault, { recursive: true, force: true })
  }
  // A failed read of a note's backups is shown as an error, not as "no backups", and the note's count stays.
  const browser = read('src/components/BackupBrowser.tsx')
  assert.match(browser, /catch \{ nextSnapshots = \[\]; failed = true \}/u, 'a failed backup read sets the failed flag')
  assert.match(browser, /if \(!failed\) updateSummary\(/u, 'a failed read does not remove the note from the summary')
  assert.match(browser, /timelineFailed && \(/u, 'the timeline shows an error message')
  // Clicking a version that cannot be read gives feedback instead of an unhandled rejection.
  assert.match(read('src/components/RightInspector.tsx'), /readNoteHistory\(path, snapshot\.id\)\.then\([\s\S]*?\}\)\.catch\(/u, 'the inspector catches an unreadable version')
  assert.match(read('package.json'), /"check:backup-browser": "node scripts\/check-backup-browser\.mjs"/u)
  console.log('backup-browser ok')
} finally {
  await server.close()
}
