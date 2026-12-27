// State of the story tools around the manuscript: bible entries, writing
// progress and scene snapshots. Bible edits are written per entry (debounced),
// progress at most every 20 s and on close, snapshots immediately.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { biblePath, mergeBibleEntry, sanitizeBibleEntry, serializeBibleEntry, type BibleEntry, type BibleKind } from '../model/bible'
import { localDate, progressPath, rebaseProgress, recordProgress, wordsPerDay, type ProgressFile } from '../model/progress'
import { makeSnapshot, snapshotPath, type Snapshot, type SnapshotReason } from '../model/snapshots'
import type { Scene } from '../model/types'
import { loadBible, loadProgress, readSnapshot, snapshotStamps, writeBibleEntry, writeProgress, writeSnapshot, type StoryHost } from '../storage'

type Options = {
  host: StoryHost | null
  path: string
  /** Story files from loading (null until loaded). */
  files: string[] | null
  writer: string
  /** Manuscript words now (null until loaded). */
  totalWords: number | null
  /** Cumulative words that came in from other devices (sync), so they are not counted as written here. */
  foreignWords?: number
  onWritten?: (paths: string[]) => void
  onError?: (message: string) => void
}

const PROGRESS_INTERVAL_MS = 20_000

export function useStoryTools({ host, path, files, writer, totalWords, foreignWords = 0, onWritten, onError }: Options) {
  const [bible, setBible] = useState<Map<string, BibleEntry>>(new Map())
  const [bibleReady, setBibleReady] = useState(false)
  const [progressFiles, setProgressFiles] = useState<ProgressFile[]>([])
  const [ownProgress, setOwnProgress] = useState<ProgressFile | null>(null)
  const [extraSnapshots, setExtraSnapshots] = useState<string[]>([])
  const [sessionStart, setSessionStart] = useState<number | null>(null)
  const timers = useRef(new Map<string, number>())
  const pendingEntries = useRef(new Map<string, BibleEntry>())
  /** Each entry as its file held it when it was last read or written here. */
  const knownEntries = useRef(new Map<string, BibleEntry>())
  const entryWrites = useRef(new Map<string, Promise<boolean>>())
  const progressWrite = useRef<{ last: number; timer: number | null; latest: ProgressFile | null }>({ last: 0, timer: null, latest: null })
  const foreignSeen = useRef<number | null>(null)
  const callbacks = useRef({ onWritten, onError })
  callbacks.current = { onWritten, onError }

  // ── Load ──
  useEffect(() => {
    if (!host || !files) return
    let alive = true
    void (async () => {
      const [entries, progress] = await Promise.all([loadBible(host, path, files), loadProgress(host, path, files)])
      if (!alive) return
      knownEntries.current = new Map(entries)
      setBible(entries)
      setBibleReady(true)
      setProgressFiles(progress.filter((file) => file.writer !== writer))
      setOwnProgress(progress.find((file) => file.writer === writer) ?? null)
    })().catch((error) => callbacks.current.onError?.(error instanceof Error ? error.message : String(error)))
    return () => { alive = false }
  }, [host, path, files, writer])

  // ── Bible ──
  const writeEntry = useCallback(async (id: string) => {
    const entry = pendingEntries.current.get(id)
    if (!entry || !host) return true
    pendingEntries.current.delete(id)
    const timer = timers.current.get(id)
    if (timer) window.clearTimeout(timer)
    timers.current.delete(id)
    try {
      const written = await writeBibleEntry(host, path, entry, knownEntries.current.get(id) ?? null)
      const known = sanitizeBibleEntry(JSON.parse(serializeBibleEntry(written)))
      if (known) knownEntries.current.set(id, known)
      if (written !== entry) {
        // Another program's change came in: the sheet shows it, and what was typed meanwhile is put on top of it.
        const typed = pendingEntries.current.get(id)
        const shown = typed ? mergeBibleEntry(entry, typed, written) : written
        if (typed) pendingEntries.current.set(id, shown)
        setBible((current) => new Map(current).set(id, shown))
      }
      callbacks.current.onWritten?.([biblePath(path, entry.kind, entry.id)])
      return true
    } catch (error) {
      // Still unsaved, unless it was edited again meanwhile: the next edit or the close writes it.
      if (!pendingEntries.current.has(id)) pendingEntries.current.set(id, entry)
      callbacks.current.onError?.(error instanceof Error ? error.message : String(error))
      return false
    }
  }, [host, path])

  // One write of an entry after the other: the next one starts from what the last one left in the file.
  const flushEntry = useCallback((id: string) => {
    const next = (entryWrites.current.get(id) ?? Promise.resolve(true)).then(() => writeEntry(id))
    entryWrites.current.set(id, next)
    return next
  }, [writeEntry])

  const saveEntry = useCallback((entry: BibleEntry) => {
    const stamped = { ...entry, updatedAt: new Date().toISOString(), updatedBy: writer }
    setBible((current) => new Map(current).set(stamped.id, stamped))
    pendingEntries.current.set(stamped.id, stamped)
    const previous = timers.current.get(stamped.id)
    if (previous) window.clearTimeout(previous)
    timers.current.set(stamped.id, window.setTimeout(() => { void flushEntry(stamped.id) }, 600))
  }, [flushEntry, writer])

  const entriesOf = useCallback((kind: BibleKind) => [...bible.values()]
    .filter((entry) => entry.kind === kind && !entry.archived)
    .sort((left, right) => (kind === 'event' ? (left.order ?? 0) - (right.order ?? 0) : 0) || left.name.localeCompare(right.name, 'de')), [bible])

  // ── Progress ──
  const writeOwnProgress = useCallback(async (file: ProgressFile) => {
    if (!host) return
    progressWrite.current.last = Date.now()
    progressWrite.current.latest = null
    try {
      await writeProgress(host, path, file)
      callbacks.current.onWritten?.([progressPath(path, file.writer)])
    } catch {
      // Progress is a convenience; a failed write is retried with the next one.
      progressWrite.current.latest = file
    }
  }, [host, path])

  useEffect(() => {
    if (totalWords === null || !bibleReady) return
    setSessionStart((value) => value ?? totalWords)
    // The total already contains text a sync merge brought in: move today's baseline by that much first.
    const incoming = foreignSeen.current === null ? 0 : foreignWords - foreignSeen.current
    foreignSeen.current = foreignWords
    setOwnProgress((current) => {
      const next = recordProgress(rebaseProgress(current, incoming), writer, totalWords)
      if (next === current) return current
      progressWrite.current.latest = next
      const wait = PROGRESS_INTERVAL_MS - (Date.now() - progressWrite.current.last)
      if (!current || wait <= 0) void writeOwnProgress(next)
      else if (progressWrite.current.timer === null) {
        progressWrite.current.timer = window.setTimeout(() => {
          progressWrite.current.timer = null
          if (progressWrite.current.latest) void writeOwnProgress(progressWrite.current.latest)
        }, wait)
      }
      return next
    })
  }, [totalWords, foreignWords, bibleReady, writer, writeOwnProgress])

  const days = useMemo(() => wordsPerDay([...progressFiles, ...(ownProgress ? [ownProgress] : [])]), [progressFiles, ownProgress])

  // ── Snapshots ──
  const stampsFor = useCallback((sceneId: string) => snapshotStamps([...(files ?? []), ...extraSnapshots], sceneId), [files, extraSnapshots])

  const takeSnapshot = useCallback(async (scene: Scene, title: string, reason: SnapshotReason, note = ''): Promise<Snapshot | null> => {
    if (!host) return null
    const snapshot = makeSnapshot(scene, title, writer, reason, note)
    await writeSnapshot(host, path, snapshot)
    const relative = snapshotPath('', snapshot.sceneId, snapshot.stamp).slice(1)
    setExtraSnapshots((current) => [...current, relative])
    callbacks.current.onWritten?.([snapshotPath(path, snapshot.sceneId, snapshot.stamp)])
    return snapshot
  }, [host, path, writer])

  const openSnapshot = useCallback((sceneId: string, stamp: string) => (host ? readSnapshot(host, path, sceneId, stamp) : Promise.resolve(null)), [host, path])

  /**
   * Writes everything that is still pending (on close). `finalWords`: the live word count, since
   * `totalWords` follows the document with a delay while typing and may miss the last words.
   */
  const flush = useCallback(async (finalWords?: number, finalForeign?: number) => {
    const saved = await Promise.all([...pendingEntries.current.keys()].map((id) => flushEntry(id)))
    if (finalWords !== undefined && bibleReady) {
      const incoming = finalForeign !== undefined && foreignSeen.current !== null ? finalForeign - foreignSeen.current : 0
      if (finalForeign !== undefined) foreignSeen.current = finalForeign
      const base = rebaseProgress(progressWrite.current.latest ?? ownProgress, incoming)
      const next = recordProgress(base, writer, finalWords)
      if (next !== base) progressWrite.current.latest = next
    }
    if (progressWrite.current.timer !== null) { window.clearTimeout(progressWrite.current.timer); progressWrite.current.timer = null }
    if (progressWrite.current.latest) await writeOwnProgress(progressWrite.current.latest)
    return saved.every(Boolean)
  }, [flushEntry, writeOwnProgress, bibleReady, ownProgress, writer])

  useEffect(() => () => { void flush() }, [flush])

  /** Bible entries that are not on disk, as their files. */
  const unsavedFiles = useCallback(() => [...pendingEntries.current.values()].map((entry) => ({ path: biblePath(path, entry.kind, entry.id), content: serializeBibleEntry(entry) })), [path])

  return {
    unsavedFiles,
    bible,
    bibleReady,
    saveEntry,
    entriesOf,
    days,
    sessionWords: totalWords !== null && sessionStart !== null ? totalWords - sessionStart : 0,
    /** Today over all devices. */
    todayWords: days.get(localDate()) ?? 0,
    stampsFor,
    takeSnapshot,
    openSnapshot,
    flush,
  }
}

export type StoryTools = ReturnType<typeof useStoryTools>
