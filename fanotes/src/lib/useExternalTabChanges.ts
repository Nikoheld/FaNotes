// Open notes whose files change outside FaNotes (Explorer, another editor, a
// sync tool): the tab follows a rename, reloads an outside edit, and never
// writes over either side. The decisions live in externalTabs.mjs; this file
// gathers the facts and carries them out.

import { useCallback, useEffect, useRef, useState, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { NoteTab, VaultEntry } from '../types'
import { companionNotePath, isPdfNotePath } from './famd'
import { isExternalNotePath } from './externalNote'
import { noteAfterMove } from './noteMoves'
import { nameKey } from '../../electron/famdOwner.mjs'
import { changedPath, originalPath } from '../../electron/windowsNames.mjs'
import { conflictCopyPath } from './sync/engine'
import { numberedVariant } from './sync/conflicts'
import { mergeArrivedText } from './arrivedText'
import { keepTypedVersion } from './tabSaveFlow'
import { fanoteMigration } from './fanote/migrationClient'
import { stepOver, stepRuns } from './noteInsert/stepGate'
import {
  companionToFollow,
  conflictCopyBase,
  conflictDeviceName,
  decideTabReconcile,
  implicatedTabPaths,
  isOwnWrite,
  noteFamily,
  noteTextFingerprint,
  normalizeVaultChange,
  rememberOwnWrite,
  renameCandidates,
  sameNoteText,
  tabVaultPaths,
  type FileSignature,
  type NormalizedVaultChange,
  type TabDiskState,
} from './externalTabs.mjs'

/**
 * Why a tab is paused. While it is, nothing is written to its file: `deleted`
 * (the file is gone) or `conflict` (the file was edited outside while the tab
 * holds unsaved text, `external` is what the file held then). `archive`: the web
 * build shows a `.fanote` note read-only (useArchiveReadOnly); no outside change settles it. `resolving`: a sync
 * conflict of this note is being resolved; the tab is read-only and its board closed until the result is loaded.
 */
export type TabHold = { kind: 'deleted' | 'conflict' | 'archive' | 'resolving'; external?: string; at: number }
export type TabHolds = Record<string, TabHold>

/** The paused tabs and the memory of what this app wrote itself. App needs both before it can save anything. */
export function useTabHolds() {
  const [holds, setHolds] = useState<TabHolds>({})
  const holdsRef = useRef<TabHolds>(holds)
  const ownWritesRef = useRef(new Map<string, string[]>())
  /** Goes up with every save of a note that came through and when its tab is renamed or closed; never back (tabStamp). */
  const savesRef = useRef(new Map<string, number>())
  const noteSaved = useCallback((path: string) => { savesRef.current.set(path, (savesRef.current.get(path) ?? 0) + 1) }, [])

  const setHold = useCallback((path: string, hold: TabHold | null) => {
    const current = holdsRef.current
    const existing = current[path]
    if (!hold ? !existing : (existing?.kind === hold.kind && existing.external === hold.external)) return
    const next = { ...current }
    if (hold) next[path] = hold
    else delete next[path]
    holdsRef.current = next
    setHolds(next)
  }, [])

  /** Book what is about to be written to a note, so the watcher's report of that write is not taken for an outside edit. */
  const noteOwnWrite = useCallback((path: string, body: string) => {
    ownWritesRef.current.set(path, rememberOwnWrite(ownWritesRef.current.get(path), body))
  }, [])

  /** The tab's pause and its memory of own writes belong to its path; they follow it or end. */
  const moveTabState = useCallback((from: string, to: string) => {
    const own = ownWritesRef.current.get(from)
    ownWritesRef.current.delete(from)
    if (own) ownWritesRef.current.set(to, own)
    noteSaved(from)
    noteSaved(to)
    setHold(from, null)
    setHold(to, null)
  }, [noteSaved, setHold])

  /** A closed tab, or a vault left behind, takes its state with it. */
  const pruneTabState = useCallback((open: ReadonlySet<string>) => {
    for (const path of Object.keys(holdsRef.current)) if (!open.has(path)) setHold(path, null)
    for (const path of [...ownWritesRef.current.keys()]) if (!open.has(path)) { ownWritesRef.current.delete(path); noteSaved(path) }
  }, [noteSaved, setHold])

  return { holds, holdsRef, ownWritesRef, savesRef, setHold, noteOwnWrite, noteSaved, moveTabState, pruneTabState }
}

export type ExternalTabChangeDeps = {
  holdsRef: MutableRefObject<TabHolds>
  setHold: (path: string, hold: TabHold | null) => void
  ownWritesRef: MutableRefObject<Map<string, string[]>>
  savesRef: MutableRefObject<Map<string, number>>
  tabsRef: MutableRefObject<NoteTab[]>
  setTabs: Dispatch<SetStateAction<NoteTab[]>>
  pendingWrites: MutableRefObject<Map<string, string>>
  saveTimers: MutableRefObject<Map<string, number>>
  treeRef: MutableRefObject<VaultEntry[]>
  mutatingEntryPathsRef: MutableRefObject<Set<string>>
  vaultSessionGenerationRef: MutableRefObject<number>
  activePathRef: MutableRefObject<string | null>
  /** Hand the keystrokes the editors still buffer to the app, so that "nothing unsaved" is true. */
  flushEditors: () => void
  flushDocumentLayers: () => Promise<boolean>
  /** Types what waits in a paused editor into its tab (lib/heldTyping.ts): before the tab's text is written elsewhere or its editor is made again. */
  settleTyping: (path: string) => void
  /** Take the text from disk for a tab without unsaved text; also reloads ink and statistics when `famdTouched`. */
  reloadCleanTab: (path: string, famdTouched: boolean, content?: string) => Promise<boolean>
  /** The tab shows the text its file has now, whoever wrote it. */
  noteShown: (path: string, content: string) => void
  /** Put `merged` (the typed text with the file's newer edits) into the tab; `disk` is what the file holds now. */
  takeArrivedText: (path: string, merged: string, disk: string, famdTouched: boolean) => void
  /** Move an open note's tab, split, history and statistics to a new path; returns the unsaved text that now belongs to it. */
  retargetOpenNote: (from: string, to: string) => Array<[string, string]>
  saveContent: (path: string, content: string, options?: { quiet?: boolean }) => Promise<boolean>
  refreshTree: () => Promise<unknown>
  toast: (message: string, kind?: 'success' | 'error' | 'info') => void
  /** The device name the user set for sync, or ''. */
  deviceName: () => string
}

type Job = {
  /** What the vault watcher reported; null checks every open note (the window got focus). */
  change: NormalizedVaultChange | null
  /** Signatures of the open notes the change removed, taken from the tree as it was before. */
  before: Map<string, FileSignature>
  /** Only what the files hold is asked; one that is not there may be on its way to a new name, which the watcher reports. */
  presentOnly?: boolean
  /** Only this note: its look waited for a step of an inserted note (stepGate.ts) and is made now, whatever runs. */
  only?: string
}
type TreeSnapshot = { present: Set<string>; signatures: Map<string, FileSignature>; /** Old name -> the note the conversion made of it under another one. */ former: Map<string, string>; /** Old names of notes whose archive cannot be opened yet: an old file has its name. */ waiting: Set<string> }

export const isMissingFileError = (error: unknown) => /ENOENT|no such file|nicht gefunden/iu.test(error instanceof Error ? error.message : String(error ?? ''))
const fileNameOf = (path: string) => path.split('/').pop() ?? path
const folderOf = (path: string) => path.split('/').slice(0, -1).join('/')

const readDisk = async (path: string): Promise<TabDiskState> => {
  const pdf = isPdfNotePath(path)
  try {
    // A PDF note keeps its text (the marks) in its `.famd`.
    return { exists: true, content: await window.fanotes.readFile(pdf ? companionNotePath(path, '.famd') : path) }
  } catch (error) {
    // A PDF nothing was written on yet has no `.famd`.
    if (pdf && isMissingFileError(error)) return await window.fanotes.entryMissing(path).then((missing) => (missing ? { exists: false as const } : { exists: true as const, content: '' }), () => null)
    // Anything but "not there" (locked, too large, unreadable): no opinion, leave the tab alone.
    return isMissingFileError(error) ? { exists: false } : null
  }
}

const snapshotTree = async (): Promise<TreeSnapshot | null> => {
  try {
    const present = new Set<string>()
    const signatures = new Map<string, FileSignature>()
    const former = new Map<string, string>()
    const waiting = new Set<string>()
    const walk = (entries: VaultEntry[]) => {
      for (const entry of entries) {
        present.add(entry.relativePath)
        for (const old of entry.formerPaths ?? []) former.set(old, entry.relativePath)
        for (const old of entry.waitingPaths ?? []) waiting.add(old)
        if (entry.kind === 'folder') walk(entry.children ?? [])
        else signatures.set(entry.relativePath, { modifiedAt: entry.modifiedAt, size: entry.size })
      }
    }
    walk(await window.fanotes.getTree())
    return { present, signatures, former, waiting }
  } catch {
    return null
  }
}

/** How long the watcher and the app's own rename, move or trash get before a vanished note is looked at. */
const TREE_SETTLE_MS = 2000
/** When a tab saved during every look at its file, the next look waits this long. */
const LOOK_AGAIN_MS = 400
/**
 * A converted note whose archive cannot be opened yet: the old file of that name is converted next, as a rule. So long the tab stays
 * open for typing (what is typed waits, and is in the recovery of unsaved work); then it goes on in a note of its own.
 */
const CONVERTED_WAIT_MS = 8000
const pathsIn = (entries: VaultEntry[]): string[] => entries.flatMap((entry) => (entry.kind === 'folder' ? pathsIn(entry.children ?? []) : [entry.relativePath]))

const signaturesIn = (entries: VaultEntry[], wanted: ReadonlySet<string>) => {
  const found = new Map<string, FileSignature>()
  const walk = (list: VaultEntry[]) => {
    for (const entry of list) {
      if (found.size === wanted.size) return
      if (entry.kind === 'folder') walk(entry.children ?? [])
      else if (wanted.has(entry.relativePath)) found.set(entry.relativePath, { modifiedAt: entry.modifiedAt, size: entry.size })
    }
  }
  walk(entries)
  return found
}

export function useExternalTabChanges(deps: ExternalTabChangeDeps) {
  const depsRef = useRef(deps)
  depsRef.current = deps
  const [busyPath, setBusyPath] = useState<string | null>(null)
  const busyRef = useRef<string | null>(null)
  const chainRef = useRef<Promise<void>>(Promise.resolve())
  const focusQueuedRef = useRef(false)
  const enqueueRef = useRef<(job: Job) => Promise<void>>(async () => undefined)
  /** The text of a held tab that was already saved as a conflict copy, so closing twice does not write two copies. */
  const parkedRef = useRef(new Map<string, string>())
  /** Since when a tab waits for the archive its note became. */
  const waitingSinceRef = useRef(new Map<string, number>())

  const dropUnsaved = (path: string) => {
    const { pendingWrites, saveTimers } = depsRef.current
    const timer = saveTimers.current.get(path)
    if (timer) window.clearTimeout(timer)
    saveTimers.current.delete(path)
    pendingWrites.current.delete(path)
  }

  /** Pause a tab: its pending autosave must not fire into a file that is gone or was changed. Its text stays. */
  const putOnHold = (path: string, hold: TabHold) => {
    const { saveTimers, setHold } = depsRef.current
    const timer = saveTimers.current.get(path)
    if (timer) window.clearTimeout(timer)
    saveTimers.current.delete(path)
    setHold(path, hold)
  }

  /**
   * Save `text` next to `notePath` the way the sync engine keeps the version
   * it sets aside: `Name (Konflikt <Gerät> <Datum>).md`, numbered when that
   * name is taken. Resolves to the path, or null when nothing could be written.
   */
  const writeConflictCopy = async (notePath: string, text: string): Promise<string | null> => {
    // A file outside the vault: the version that is set aside goes to FaNotes' own data folder, never beside the file or into the vault.
    if (isExternalNotePath(notePath)) return (await window.fanotes.externalFile?.keepCopy(notePath, text))?.path ?? null
    const sync = window.fanotes.sync
    if (!sync) return null
    const at = new Date()
    const copyName = (number: number) => changedPath(conflictCopyBase(notePath), (name) => {
      const first = conflictCopyPath(name, conflictDeviceName(depsRef.current.deviceName(), window.fanotes.platform), at)
      return number === 1 ? first : numberedVariant(first, number)
    })
    for (let number = 1; number < 1000; number += 1) {
      const candidate = copyName(number)
      const taken = await sync.read(candidate).then(() => true, () => false)
      if (taken) continue
      await sync.write(candidate, new TextEncoder().encode(text.endsWith('\n') ? text : `${text}\n`), at.getTime())
      return candidate
    }
    return null
  }

  const fileExists = async (path: string) => {
    const disk = await readDisk(path)
    return disk === null || disk.exists
  }

  /** The `.famd` companion an outside rename left behind goes after its note, so that the ink and text fields do not stay on a note of their own. */
  const followCompanion = async (from: string, to: string, snapshot: TreeSnapshot | null) => {
    const pair = companionToFollow({ from, to })
    if (!pair) return
    try {
      const stale = snapshot?.present.has(pair.from) || await fileExists(pair.from)
      if (!stale || await fileExists(pair.to)) return
      // Beside a PDF of that name it can be the PDF's: it stays there (docs/FANOTE_FORMAT.md 11.6).
      const key = nameKey(from)
      if (!snapshot || [...snapshot.present].some((path) => folderOf(path) === folderOf(from) && isPdfNotePath(path) && nameKey(path) === key)) return
      let current = pair.from
      if (folderOf(pair.from) !== folderOf(pair.to)) current = await window.fanotes.moveEntry(current, folderOf(pair.to))
      if (fileNameOf(current) !== fileNameOf(pair.to)) await window.fanotes.renameEntry(current, fileNameOf(pair.to))
    } catch {
      // The note moved on anyway; its handwriting file stays where it was and can be moved by hand.
    }
  }

  /** The one file a vanished note was renamed to, or null when there is none or more than one. */
  const findRenameTarget = async (tab: NoteTab, job: Job, snapshot: TreeSnapshot): Promise<string | null> => {
    const added = job.change?.added ?? []
    const taken = depsRef.current.tabsRef.current.map((open) => open.path)
    // The conversion gave the note another name because a PDF has its own (`X.md` is `X (2).fanote` now). The list of the vault says so,
    // also when nothing else does: a save that found no file looks here before the watcher names the new one.
    const converted = snapshot.former.get(originalPath(tab.path))
    // Its archive is there and cannot be opened yet: no other note is this one, also when it holds the same text.
    if (snapshot.waiting.has(originalPath(tab.path))) return null
    const candidates = converted && !taken.includes(converted) ? [converted] : !added.length ? [] : renameCandidates({
      from: tab.path,
      added,
      before: job.before.get(tab.path) ?? null,
      after: snapshot.signatures,
      taken,
    })
    if (!candidates.length) return null
    // A PDF note has no text of its own to compare; its signature has to be unique.
    if (isPdfNotePath(tab.path)) return candidates.length === 1 ? candidates[0] : null
    const ownWrites = depsRef.current.ownWritesRef.current.get(tab.path)
    const verified: string[] = []
    for (const candidate of candidates) {
      const disk = await readDisk(candidate)
      if (disk?.exists && (sameNoteText(disk.content, tab.savedContent) || isOwnWrite(ownWrites, disk.content))) verified.push(candidate)
    }
    return verified.length === 1 ? verified[0] : null
  }

  /** `snapshot` null: a note of its own, nothing of the old name goes along. */
  const followRename = async (from: string, to: string, snapshot: TreeSnapshot | null): Promise<boolean> => {
    const d = depsRef.current
    // Ink and text fields still belong to the old path: save them there first; the companion then follows.
    if (d.activePathRef.current === from && !await d.flushDocumentLayers()) return false
    if (snapshot) await followCompanion(from, to, snapshot)
    d.settleTyping(from)
    const moved = d.retargetOpenNote(from, to)
    // Paused because the file was gone: it is found. What was typed and saved nowhere goes along, also without a waiting save.
    waitingSinceRef.current.delete(from)
    if ((d.holdsRef.current[to] ?? d.holdsRef.current[from])?.kind === 'deleted') {
      d.setHold(from, null)
      d.setHold(to, null)
      const tab = d.tabsRef.current.find((candidate) => candidate.path === to)
      if (tab && !moved.length && tab.content !== tab.savedContent) moved.push([to, tab.content])
    }
    d.toast('Eine geöffnete Notiz wurde ausserhalb von FaNotes umbenannt. Der Tab folgt der Datei.', 'info')
    await d.refreshTree().catch(() => undefined)
    await Promise.all(moved.map(([path, content]) => d.saveContent(path, content)))
    return true
  }

  /** The same before and after a read: no save of the tab came through, and it is still the tab it was. */
  const tabStamp = (path: string) => `${depsRef.current.savesRef.current.get(path) ?? 0} ${depsRef.current.tabsRef.current.find((tab) => tab.path === path)?.savedContent}`

  /**
   * What the file holds, read while no save of the tab came through. A read that a save overtook gives an older text of
   * the tab itself, and that looks like someone else's edit of the words being typed: the note was paused in the middle
   * of a word and the keys went nowhere (2026-12-25). Null when a save came through every time.
   */
  const readBetweenSaves = async (path: string, first?: { disk: TabDiskState; stamp: string | undefined }): Promise<{ disk: TabDiskState } | null> => {
    if (first && tabStamp(path) === first.stamp) return { disk: first.disk }
    for (let turn = 0; turn < 4; turn += 1) {
      const stamp = tabStamp(path)
      const disk = await readDisk(path)
      if (tabStamp(path) === stamp) return { disk }
    }
    return null
  }
  /** Typing and saving went on all the time. Nothing is overwritten meanwhile: each of those saves checks the file itself. */
  const lookAgain = (path: string, job: Job) => {
    const session = depsRef.current.vaultSessionGenerationRef.current
    window.setTimeout(() => {
      if (session !== depsRef.current.vaultSessionGenerationRef.current) return
      void enqueueRef.current({ ...job, change: job.change && { ...job.change, changed: [...new Set([...job.change.changed, path])], unreliable: false } })
    }, LOOK_AGAIN_MS)
  }

  /** An inserted note is just being put in, taken out or brought back there: the look at this note follows; others go on. */
  const waitsForStep = (path: string, job: Job) => {
    if (job.only === path || !stepRuns(path)) return false
    const session = depsRef.current.vaultSessionGenerationRef.current
    void stepOver(path).then(() => { if (session === depsRef.current.vaultSessionGenerationRef.current) void enqueueRef.current({ ...job, only: path }) })
    return true
  }

  /** In the trash in a moment, or on its way to another name: the file is missing here because the app itself moves it. */
  const isBusy = (path: string) => Boolean(noteAfterMove(path)) || [...depsRef.current.mutatingEntryPathsRef.current].some((entry) => path === entry || path.startsWith(`${entry}/`))

  /** Decide for one open note and carry the decision out. `disk` is what its file held a moment ago. */
  const reconcileTab = async (path: string, disk: TabDiskState, job: Job, snapshot: TreeSnapshot | null, attempt = 0): Promise<void> => {
    const d = depsRef.current
    const tab = d.tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab || isBusy(path)) return
    const hold = d.holdsRef.current[path]
    // A tab locked for a conflict resolution is reloaded by it when it is over (and checked again then).
    if (hold?.kind === 'archive' || hold?.kind === 'resolving') return
    const content = d.pendingWrites.current.get(path) ?? tab.content
    if (disk?.exists) waitingSinceRef.current.delete(path)
    // Gone, and the vault's list says by now what the conversion made of it: looked at again, although the tab is paused already.
    const listed = Boolean(snapshot && (snapshot.former.has(originalPath(path)) || snapshot.waiting.has(originalPath(path))))
    const decision = hold?.kind === 'deleted' && disk && !disk.exists && listed ? { action: 'deleted' as const } : decideTabReconcile({
      content,
      savedContent: tab.savedContent,
      ownWrites: d.ownWritesRef.current.get(path),
      disk,
      hold: hold?.kind ?? null,
      heldExternal: hold?.external ?? null,
      // A file outside the vault is someone else's document: there the person decides (ExternalChangeBanner).
      merge: isExternalNotePath(path) ? undefined : mergeArrivedText,
    })
    const change = job.change
    const companion = tabVaultPaths(path)[1]
    const famdTouched = noteFamily(path) === 'famd' || isPdfNotePath(path) || Boolean(companion && change && [...change.added, ...change.changed, ...change.removed].includes(companion))
    switch (decision.action) {
      case 'none':
        return
      case 'release': {
        d.setHold(path, null)
        // Text that was waiting while the note was paused: its save was called off, and the next key may be long in coming.
        const waiting = d.pendingWrites.current.get(path)
        if (waiting !== undefined && !d.saveTimers.current.has(path)) void d.saveContent(path, waiting)
        return
      }
      case 'adopt': {
        // The typed text already is the file's text: nothing is unsaved any more.
        dropUnsaved(path)
        d.setTabs((current) => current.map((candidate) => (candidate.path === path ? { ...candidate, content, savedContent: content } : candidate)))
        d.setHold(path, null)
        d.noteShown(path, content)
        return
      }
      case 'reload': {
        if (tab.content !== tab.savedContent && !d.pendingWrites.current.has(path)) {
          // Only trailing whitespace differs from what was saved: nothing is unsaved, and the strict check below must see that.
          const settled = (candidate: NoteTab): NoteTab => (candidate.path === path ? { ...candidate, savedContent: candidate.content } : candidate)
          d.tabsRef.current = d.tabsRef.current.map(settled)
          d.setTabs((current) => current.map(settled))
        }
        if (await d.reloadCleanTab(path, famdTouched, decision.content)) {
          d.setHold(path, null)
          return
        }
        // Text was typed (or saved) while the file was read: decide again with what is there now.
        const seen = attempt < 2 ? await readBetweenSaves(path) : null
        if (seen) await reconcileTab(path, seen.disk, job, snapshot, attempt + 1)
        else lookAgain(path, job)
        return
      }
      case 'merge': {
        // Typed here, changed elsewhere in other words: the tab gets both, and its next save writes both.
        d.takeArrivedText(path, decision.content, decision.external, famdTouched)
        d.setHold(path, null)
        return
      }
      case 'conflict': {
        putOnHold(path, { kind: 'conflict', external: decision.external, at: Date.now() })
        if (hold?.kind !== 'conflict') d.toast('Eine geöffnete Notiz wurde ausserhalb von FaNotes geändert. Deine ungespeicherten Änderungen bleiben erhalten; entscheide im Hinweis über dem Text.', 'info')
        return
      }
      case 'deleted': {
        const target = snapshot ? await findRenameTarget(tab, job, snapshot) : null
        if (target && await followRename(path, target, snapshot)) return
        if (snapshot?.waiting.has(originalPath(path))) {
          const since = waitingSinceRef.current.get(path) ?? Date.now()
          waitingSinceRef.current.set(path, since)
          if (Date.now() - since < CONVERTED_WAIT_MS) { lookAgain(path, job); return }
        }
        // Converted under another name, and nobody can say that the note there is this one: what was typed becomes a note of its own
        // at once, and the tab goes on in it. Nothing is written into the other one, and no key is lost.
        const typed = depsRef.current.pendingWrites.current.get(path) ?? depsRef.current.tabsRef.current.find((candidate) => candidate.path === path)?.content
        if (listed && typed !== undefined && !sameNoteText(typed, tab.savedContent)) {
          const own = await writeConflictCopy(path, typed).catch(() => null)
          if (own) {
            // That file is the tab's own save. Else the next look takes it for somebody else's edit and pauses the tab in the middle of a word.
            const written = typed.endsWith('\n') ? typed : `${typed}\n`
            const { ownWritesRef, setTabs, tabsRef } = depsRef.current
            ownWritesRef.current.set(path, rememberOwnWrite(ownWritesRef.current.get(path), written))
            const saved = (candidate: NoteTab): NoteTab => (candidate.path === path ? { ...candidate, savedContent: written } : candidate)
            tabsRef.current = tabsRef.current.map(saved)
            setTabs((current) => current.map(saved))
            if (await followRename(path, own, null)) return
          }
        }
        putOnHold(path, { kind: 'deleted', at: Date.now() })
        if (hold?.kind !== 'deleted') d.toast('Eine geöffnete Notiz wurde ausserhalb von FaNotes gelöscht. Ihr Text bleibt im Tab erhalten.', 'info')
      }
    }
  }

  const runJob = async (job: Job) => {
    const d = depsRef.current
    const session = d.vaultSessionGenerationRef.current
    d.flushEditors()
    const open = d.tabsRef.current.map((tab) => tab.path).filter((path) => noteFamily(path) !== '')
    const targets = implicatedTabPaths(open, job.change).filter((path) => (!job.only || job.only === path) && !isBusy(path) && !waitsForStep(path, job))
    if (!targets.length) return
    let tree: TreeSnapshot | null | undefined
    const snapshotOnce = async () => {
      if (tree === undefined) tree = await snapshotTree()
      return tree
    }
    const reads = new Map<string, TabDiskState>()
    // A save, a merge or a rename while the files are read makes a read outdated (readBetweenSaves).
    const stamps = new Map(targets.map((path) => [path, tabStamp(path)]))
    for (const path of targets) {
      if (isPdfNotePath(path)) {
        // Only the tree can tell that a PDF is gone, and only a change list can say it may be. Its text is read when somebody asks
        // for this very note (a refused save, a version from the sync beside unsaved marks), not at every save of its ink.
        const change = job.change
        if (change?.changed.includes(path)) { reads.set(path, await readDisk(path)); continue }
        if (!change || !(change.unreliable || change.removed.includes(path))) continue
        const snapshot = await snapshotOnce()
        if (snapshot && !snapshot.present.has(path)) reads.set(path, { exists: false })
        continue
      }
      const disk = await readDisk(path)
      if (job.presentOnly && disk && !disk.exists) continue
      reads.set(path, disk)
    }
    if (session !== d.vaultSessionGenerationRef.current) return
    const vanished = [...reads.values()].some((disk) => disk && !disk.exists)
    const snapshot = vanished ? await snapshotOnce() : null
    if (session !== d.vaultSessionGenerationRef.current) return
    for (const [path, disk] of reads) {
      // A step that began while the files were read: what was read can be half of it.
      if (waitsForStep(path, job)) continue
      const seen = await readBetweenSaves(path, { disk, stamp: stamps.get(path) })
      if (session !== d.vaultSessionGenerationRef.current) return
      if (seen) await reconcileTab(path, seen.disk, job, snapshot)
      else lookAgain(path, job)
    }
  }
  /** A tab paused because its file is gone looks again when anything in the vault changed: its note can have been converted meanwhile. */
  const lookAtPaused = () => {
    const d = depsRef.current
    const paused = d.tabsRef.current.map((tab) => tab.path).filter((path) => d.holdsRef.current[path]?.kind === 'deleted' && !isExternalNotePath(path))
    if (paused.length) void enqueueRef.current({ change: normalizeVaultChange({ added: [], removed: [], changed: paused }), before: new Map() })
  }
  const lookAtPausedRef = useRef(lookAtPaused)
  lookAtPausedRef.current = lookAtPaused
  // The conversion reports each step and its end; the watcher comes up to a second later.
  useEffect(() => fanoteMigration.subscribe(() => lookAtPausedRef.current()), [])
  const runJobRef = useRef(runJob)
  runJobRef.current = runJob

  const enqueue = useCallback((job: Job): Promise<void> => {
    const run = chainRef.current.then(() => runJobRef.current(job)).catch(() => undefined)
    chainRef.current = run
    return run
  }, [])
  enqueueRef.current = enqueue

  // The vault watcher: look at the open notes it names.
  useEffect(() => {
    if (!window.fanotes?.onVaultChanged) return undefined
    return window.fanotes.onVaultChanged((raw) => {
      const change = normalizeVaultChange(raw)
      const d = depsRef.current
      lookAtPausedRef.current()
      const implicated = implicatedTabPaths(d.tabsRef.current.map((tab) => tab.path).filter((path) => noteFamily(path) !== ''), change)
      if (!implicated.length) return
      // The tree is swapped for the new one as soon as the app has fetched it: take the old signatures now.
      const gone = new Set(implicated.filter((path) => change.unreliable || change.removed.includes(path)))
      const before = gone.size ? signaturesIn(d.treeRef.current, gone) : new Map<string, FileSignature>()
      void enqueue({ change, before })
    })
  }, [enqueue])

  /**
   * The tree the app shows now. Its own refresh becomes the watcher's baseline, so a change made outside in the second
   * before it is never reported. A note that went away with it is looked at here, once the app's own moves and the
   * watcher are through (then there is usually nothing left to do): a tab that missed it writes the note's files anew.
   * An edit is looked at here for a note in a window of its own; a tab notices when the window gets the focus.
   */
  const shownTreeRef = useRef<VaultEntry[]>([])
  /** The file of each such note as it was when it was last looked at. */
  const lookedAtRef = useRef(new Map<string, string>())
  const lookPendingRef = useRef(false)
  const treeShown = useCallback((tree: VaultEntry[]) => {
    const earlier = shownTreeRef.current
    shownTreeRef.current = tree
    lookAtPausedRef.current()
    const inVault = () => depsRef.current.tabsRef.current.filter((tab) => noteFamily(tab.path) !== '' && !isExternalNotePath(tab.path))
    const openPaths = () => inVault().filter((tab) => tab.popout).map((tab) => tab.path)
    const tabs = inVault().map((tab) => tab.path)
    const open = openPaths()
    for (const path of lookedAtRef.current.keys()) if (!open.includes(path)) lookedAtRef.current.delete(path)
    if (!tabs.length || !earlier.length) return
    const session = depsRef.current.vaultSessionGenerationRef.current
    const signatures = signaturesIn(tree, new Set(tabs))
    let changed = false
    for (const path of open) {
      const found = signatures.get(path)
      if (!found) continue
      const signature = `${found.modifiedAt} ${found.size}`
      changed ||= lookedAtRef.current.get(path) !== signature
      lookedAtRef.current.set(path, signature)
    }
    // Saves of this app change the file too; the check knows them, and one look covers all until then.
    if (changed && !lookPendingRef.current) {
      lookPendingRef.current = true
      window.setTimeout(() => {
        lookPendingRef.current = false
        const paths = session === depsRef.current.vaultSessionGenerationRef.current ? openPaths() : []
        if (paths.length) void enqueue({ change: normalizeVaultChange({ added: [], removed: [], changed: paths }), before: new Map(), presentOnly: true })
      }, TREE_SETTLE_MS)
    }
    const missing = tabs.filter((path) => !signatures.has(path))
    if (!missing.length) return
    const known = new Set(pathsIn(earlier))
    const gone = new Set(missing.filter((path) => known.has(path)))
    if (!gone.size) return
    const before = signaturesIn(earlier, gone)
    const added = pathsIn(tree).filter((path) => !known.has(path))
    window.setTimeout(() => {
      if (session !== depsRef.current.vaultSessionGenerationRef.current) return
      // Only a note that still points to the path that went away: one that moved on (and maybe moved again since) is the watcher's.
      const paths = new Set(depsRef.current.tabsRef.current.map((tab) => tab.path))
      const removed = [...gone].filter((path) => paths.has(path))
      if (removed.length) void enqueue({ change: normalizeVaultChange({ added: added.filter((path) => !paths.has(path)), removed, changed: [] }), before })
    }, TREE_SETTLE_MS)
  }, [enqueue])

  // Back in the window: the watcher may still be a second behind, and the first keystroke must not save over an outside edit.
  useEffect(() => {
    if (!window.fanotes?.onVaultChanged) return undefined
    const check = () => {
      if (focusQueuedRef.current) return
      focusQueuedRef.current = true
      void enqueue({ change: null, before: new Map() }).finally(() => { focusQueuedRef.current = false })
    }
    const onVisible = () => { if (!document.hidden) check() }
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [enqueue])

  /**
   * Keep the unsaved text of a paused tab before the tab closes or the app quits:
   * as a conflict copy next to the note, so that neither side is lost. Resolves
   * false when it could not be written; the tab then stays open.
   */
  const parkHeldTab = useCallback(async (path: string): Promise<boolean> => {
    const d = depsRef.current
    const tab = d.tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab) return true
    const text = d.pendingWrites.current.get(path) ?? tab.content
    if (sameNoteText(text, tab.savedContent) || parkedRef.current.get(path) === noteTextFingerprint(text)) {
      dropUnsaved(path)
      return true
    }
    try {
      if (!await writeConflictCopy(path, text)) throw new Error('no copy')
      parkedRef.current.set(path, noteTextFingerprint(text))
      dropUnsaved(path)
      await d.refreshTree().catch(() => undefined)
      d.toast(isExternalNotePath(path) ? 'Ungespeicherte Änderungen wurden im FaNotes-Datenordner gesichert (Ordner „external-recovery“).' : 'Ungespeicherte Änderungen wurden als Konfliktkopie gesichert.', 'info')
      return true
    } catch {
      d.toast('Die ungespeicherten Änderungen konnten nicht als Konfliktkopie gesichert werden.', 'error')
      return false
    }
  }, [])

  const withBusy = async (path: string, task: () => Promise<void>) => {
    if (busyRef.current) return
    busyRef.current = path
    setBusyPath(path)
    try {
      await task()
    } finally {
      busyRef.current = null
      setBusyPath(null)
    }
  }

  /** The file vanished while a conflict was open: it is now a deleted note. */
  const turnedDeleted = (path: string) => {
    const d = depsRef.current
    putOnHold(path, { kind: 'deleted', at: Date.now() })
    d.toast('Die Datei wurde inzwischen gelöscht. Wähle „Wiederherstellen“ oder „Speichern unter“.', 'info')
  }

  /**
   * The tab counts `version` as the file's version it is based on: its guarded save (it expects the versions it was
   * made from) may then replace that version, e.g. after the person chose to keep the typed text.
   */
  const rebaseTab = (path: string, version: string) => {
    const d = depsRef.current
    const rebased = (candidate: NoteTab) => (candidate.path === path ? { ...candidate, savedContent: version } : candidate)
    d.tabsRef.current = d.tabsRef.current.map(rebased)
    d.setTabs((current) => current.map(rebased))
    d.ownWritesRef.current.set(path, rememberOwnWrite(d.ownWritesRef.current.get(path), version))
  }

  /** Conflict: the typed text stays; the file's version is kept next to it as a conflict copy. */
  const keepMine = (path: string) => withBusy(path, async () => {
    const d = depsRef.current
    // The waiting keys belong to the typed version, not to whichever text is shown afterwards.
    if (d.holdsRef.current[path]?.kind === 'conflict') d.settleTyping(path)
    const hold = d.holdsRef.current[path]
    const tab = d.tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab || hold?.kind !== 'conflict') return
    const mine = d.pendingWrites.current.get(path) ?? tab.content
    const result = await keepTypedVersion(mine, {
      readDisk: () => readDisk(path),
      heldExternal: hold.external ?? null,
      writeConflictCopy: async (text) => Boolean(await writeConflictCopy(path, text)),
      rebase: (version) => rebaseTab(path, version),
      release: () => d.setHold(path, null),
      save: (text) => d.saveContent(path, text),
    })
    if (result === 'deleted') { turnedDeleted(path); return }
    if (result === 'no-copy') {
      d.toast('Die andere Fassung konnte nicht als Konfliktkopie gesichert werden. Es wurde nichts überschrieben.', 'error')
      return
    }
    const saved = result === 'saved'
    await d.refreshTree().catch(() => undefined)
    if (saved) d.toast(isExternalNotePath(path) ? 'Deine Fassung steht jetzt in der Datei. Die andere Fassung liegt im FaNotes-Datenordner (Ordner „external-recovery“).' : 'Deine Fassung bleibt. Die andere Fassung liegt als Konfliktkopie daneben.', 'success')
  })

  /** Conflict: the file's version is loaded; the typed text is kept next to it as a conflict copy. */
  const loadExternal = (path: string) => withBusy(path, async () => {
    const d = depsRef.current
    // The waiting keys belong to the typed version, not to whichever text is shown afterwards.
    if (d.holdsRef.current[path]?.kind === 'conflict') d.settleTyping(path)
    const hold = d.holdsRef.current[path]
    const tab = d.tabsRef.current.find((candidate) => candidate.path === path)
    if (!tab || hold?.kind !== 'conflict') return
    const mine = d.pendingWrites.current.get(path) ?? tab.content
    const disk = await readDisk(path)
    if (!disk) {
      d.toast('Die Datei konnte nicht gelesen werden. Es wurde nichts verändert.', 'error')
      return
    }
    if (!disk.exists) { turnedDeleted(path); return }
    try {
      if (!sameNoteText(disk.content, mine) && !await writeConflictCopy(path, mine)) throw new Error('no copy')
    } catch {
      d.toast('Deine Fassung konnte nicht als Konfliktkopie gesichert werden. Es wurde nichts überschrieben.', 'error')
      return
    }
    dropUnsaved(path)
    const text = disk.content
    d.tabsRef.current = d.tabsRef.current.map((candidate) => (candidate.path === path ? { ...candidate, content: text, savedContent: text } : candidate))
    d.setTabs((current) => current.map((candidate) => (candidate.path === path ? { ...candidate, content: text, savedContent: text } : candidate)))
    d.setHold(path, null)
    await d.reloadCleanTab(path, noteFamily(path) === 'famd', text)
    await d.refreshTree().catch(() => undefined)
    d.toast(isExternalNotePath(path) ? 'Die Fassung aus der Datei ist geladen. Deine Fassung liegt im FaNotes-Datenordner (Ordner „external-recovery“).' : 'Deine Fassung liegt jetzt als Konfliktkopie neben der Notiz.', 'success')
  })

  /** Deleted: write the note again under its old name; its text is the tab's. */
  const restoreTab = (path: string) => withBusy(path, async () => {
    const d = depsRef.current
    d.settleTyping(path)
    const tab = d.tabsRef.current.find((candidate) => candidate.path === path)
    const holdKind = d.holdsRef.current[path]?.kind
    // `archive`: the web shows a .fanote note read-only; its text can still be kept as an ordinary new note (not ink pages or PDFs).
    if (!tab || (holdKind !== 'deleted' && holdKind !== 'archive') || isPdfNotePath(path) || (holdKind === 'archive' && /\.famd$/iu.test(path))) return
    const text = d.pendingWrites.current.get(path) ?? tab.content
    if (isExternalNotePath(path)) {
      // The file is written again where it was (its folder has to exist).
      try {
        await window.fanotes.externalFile?.write(path, text, { recreate: true })
        d.setHold(path, null)
        d.tabsRef.current = d.tabsRef.current.map((candidate) => (candidate.path === path ? { ...candidate, savedContent: text } : candidate))
        d.setTabs((current) => current.map((candidate) => (candidate.path === path ? { ...candidate, savedContent: text } : candidate)))
        d.toast('Datei wiederhergestellt.', 'success')
      } catch (error) {
        d.toast(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']*': (?:Error: )?/u, '') : 'Die Datei konnte nicht wiederhergestellt werden.', 'error')
      }
      return
    }
    try {
      const created = await window.fanotes.createNote(folderOf(path), fileNameOf(path))
      const target = created.relativePath
      if (target !== path) d.retargetOpenNote(path, target)
      d.setHold(path, null)
      d.setHold(target, null)
      // The new file holds the template of a new note: the typed text replaces it.
      const fresh = await readDisk(target)
      if (fresh?.exists) rebaseTab(target, fresh.content)
      await d.saveContent(target, text)
      await d.refreshTree().catch(() => undefined)
      d.toast('Notiz wiederhergestellt.', 'success')
    } catch (error) {
      d.toast(error instanceof Error ? error.message : 'Die Notiz konnte nicht wiederhergestellt werden.', 'error')
    }
  })

  /** Deleted: write the note under a new name in the same folder; the tab becomes that note. */
  const saveTabAs = (path: string, name: string) => withBusy(path, async () => {
    const d = depsRef.current
    d.settleTyping(path)
    const tab = d.tabsRef.current.find((candidate) => candidate.path === path)
    const holdKind = d.holdsRef.current[path]?.kind
    // `archive`: the web shows a .fanote note read-only; its text can still be kept as an ordinary new note (not ink pages or PDFs).
    if (!tab || (holdKind !== 'deleted' && holdKind !== 'archive') || isPdfNotePath(path) || (holdKind === 'archive' && /\.famd$/iu.test(path))) return
    const stem = name.replace(/[\\/:*?"<>|\0-\x1f]/gu, ' ').replace(/\.(md|markdown|famd)$/iu, '').replace(/\s+/gu, ' ').trim()
    if (!stem) {
      d.toast('Gib einen Namen für die Notiz ein.', 'error')
      return
    }
    const text = d.pendingWrites.current.get(path) ?? tab.content
    try {
      // For a file outside the vault this is "In FaNotes übernehmen": a new vault note (in the root), and the tab becomes that note.
      const created = await window.fanotes.createNote(isExternalNotePath(path) ? '' : folderOf(path), `${stem}.md`)
      d.retargetOpenNote(path, created.relativePath)
      d.setHold(path, null)
      // The new file holds the template of a new note: the typed text replaces it.
      const fresh = await readDisk(created.relativePath)
      if (fresh?.exists) rebaseTab(created.relativePath, fresh.content)
      await d.saveContent(created.relativePath, text)
      await d.refreshTree().catch(() => undefined)
      d.toast('Notiz unter neuem Namen gespeichert.', 'success')
    } catch (error) {
      d.toast(error instanceof Error ? error.message : 'Die Notiz konnte nicht gespeichert werden.', 'error')
    }
  })

  /**
   * Look at one open note right now (a save failed, or the first keystroke
   * after a save): the file may have been deleted or edited outside FaNotes.
   */
  const checkPath = useCallback((path: string): Promise<void> => (
    enqueue({ change: { added: [], removed: [], changed: [path], unreliable: false }, before: new Map() })
  ), [enqueue])

  /**
   * A save was refused because the file holds a version this tab has not seen: look at it now, outside the queue (the
   * save may run inside a queued job), so that the next save carries both texts.
   */
  const settlePath = useCallback((path: string): Promise<void> => (
    // Refused because of a half-written step: what was typed is put together with all of it. (The step of a PDF closes the note
    // itself, and that waits for this save.)
    (isPdfNotePath(path) ? Promise.resolve() : stepOver(path)).then(() => runJobRef.current({ change: { added: [], removed: [], changed: [path], unreliable: false }, before: new Map(), only: path })).catch(() => undefined)
  ), [])

  return { busyPath, writeConflictCopy, checkPath, settlePath, treeShown, parkHeldTab, keepMine, loadExternal, restoreTab, saveTabAs }
}
