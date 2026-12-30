import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import { uiText } from '../i18n'
import type { AppSettings, NoteTab, PaperStyle } from '../types'
import { isPdfNotePath } from './famd'
import { applyTextChanges, canPopOut, popoutSettings, touchesNoteLayers, type NotePopoutIncoming, type NotePopoutState } from './notePopout'
import { pdfMarkHistory } from './pdfMarkHistory'
import type { TabHolds } from './useExternalTabChanges'

/** Typing in the main window reaches the pop-out at most this often; long notes less often. */
const PUBLISH_INTERVAL_MS = 120
const LONG_NOTE_CHARS = 200_000
const LONG_NOTE_INTERVAL_MS = 500
/** Saving handwriting or a sync writes several files in a row: they are read again once. */
const LAYERS_SETTLE_MS = 350
/** How many sent states per window are remembered for the positions of a mark. */
const SHOWN_KEPT = 16

type Host = {
  tabs: NoteTab[]
  tabsRef: MutableRefObject<NoteTab[]>
  setTabs: Dispatch<SetStateAction<NoteTab[]>>
  activePath: string | null
  splitPath: string | null
  holds: TabHolds
  holdsRef: MutableRefObject<TabHolds>
  settings: AppSettings
  paperByPath: Record<string, PaperStyle>
  vaultSession: () => number
  readTab: (path: string) => Promise<NoteTab>
  openNote: (path: string) => Promise<boolean> | Promise<unknown>
  closeTab: (path: string) => Promise<void>
  /** The note's text with everything typed so far, from whichever editor shows it. */
  currentText: (path: string) => string
  write: (path: string, content: string) => void
  save: (path: string, content: string) => Promise<boolean>
  /** Where a link of a note leads, without opening it; null for a web address or a target that is not there. */
  /** The path of a note in this vault for one that a note names. */
  localPath: (path: string) => string
  resolveLink: (href: string, source: string) => { path: string; anchor: string } | null
  openLink: (href: string, source: string) => Promise<void>
  toast: (message: string, kind?: 'success' | 'error' | 'info') => void
}

/** The main window's side of the notes in windows of their own (see lib/notePopout.ts). */
export const useNotePopouts = (host: Host) => {
  const hostRef = useRef(host)
  hostRef.current = host
  const api = typeof window === 'undefined' ? undefined : window.fanotes?.notePopout
  /** Ids whose window is being opened: their tab may not have been rendered yet. */
  const openingRef = useRef(new Set<string>())
  const busyRef = useRef(new Map<string, Promise<boolean>>())
  /** Until the windows of the last session are back, no list is sent (it would close the ones that are there). */
  const readyRef = useRef(false)
  const sentRef = useRef(new Map<string, NotePopoutState>())
  /** The text of the last states sent to each window, by number: an edit names the state it was made from, which may not be the newest. */
  const shownRef = useRef(new Map<string, Array<{ seq: number; content: string }>>())
  const revsRef = useRef(new Map<string, number>())
  const seqRef = useRef(0)
  const sentIdsRef = useRef('')

  const setFlags = useCallback((path: string, flags: Pick<NoteTab, 'popout' | 'hidden'>) => {
    const apply = (tabs: NoteTab[]) => tabs.map((tab) => (tab.path === path ? { ...tab, ...flags } : tab))
    const { tabsRef, setTabs } = hostRef.current
    tabsRef.current = apply(tabsRef.current)
    setTabs(apply)
  }, [])

  const stateOf = useCallback((tab: NoteTab): NotePopoutState => ({
    id: tab.popout!,
    path: tab.path,
    title: tab.title,
    pdf: tab.kind === 'pdf' || isPdfNotePath(tab.path),
    content: tab.content,
    hold: hostRef.current.holdsRef.current[tab.path]?.kind ?? null,
    paper: hostRef.current.paperByPath[tab.path] ?? null,
    rev: revsRef.current.get(tab.popout!) ?? 0,
    seq: 0,
  }), [])

  /** Sends what changed. `force`: also what did not (the window just opened). */
  const publish = useCallback((force?: string) => {
    if (!api) return
    const open = hostRef.current.tabsRef.current.filter((tab) => tab.popout)
    const states: NotePopoutState[] = []
    for (const tab of open) {
      const next = stateOf(tab)
      const sent = sentRef.current.get(next.id)
      const same = sent && sent.path === next.path && sent.title === next.title && sent.content === next.content &&
        sent.hold === next.hold && sent.paper === next.paper && sent.rev === next.rev
      if (same && force !== next.id) continue
      next.seq = ++seqRef.current
      sentRef.current.set(next.id, next)
      shownRef.current.set(next.id, [...(shownRef.current.get(next.id) ?? []), { seq: next.seq, content: next.content }].slice(-SHOWN_KEPT))
      states.push(next)
    }
    const ids = [...new Set([...open.map((tab) => tab.popout!), ...openingRef.current])]
    for (const id of sentRef.current.keys()) if (!ids.includes(id)) { sentRef.current.delete(id); shownRef.current.delete(id); revsRef.current.delete(id) }
    const key = ids.slice().sort().join()
    const idsChanged = readyRef.current && key !== sentIdsRef.current
    if (idsChanged) sentIdsRef.current = key
    if (states.length || idsChanged) void api.publish({ states, ...(readyRef.current ? { ids } : {}) }).catch(() => undefined)
  }, [api, stateOf])

  // At once when nothing was sent for a while, else after the interval.
  const lastPublishRef = useRef(0)
  const timerRef = useRef(0)
  useEffect(() => {
    if (!api) return
    for (const tab of host.tabs) if (tab.popout) openingRef.current.delete(tab.popout)
    if (!host.tabs.some((tab) => tab.popout) && !sentIdsRef.current) return
    const long = host.tabs.some((tab) => tab.popout && tab.content.length > LONG_NOTE_CHARS)
    const wait = Math.max(0, lastPublishRef.current + (long ? LONG_NOTE_INTERVAL_MS : PUBLISH_INTERVAL_MS) - Date.now())
    if (timerRef.current) return
    const run = () => { timerRef.current = 0; lastPublishRef.current = Date.now(); publish() }
    if (wait) timerRef.current = window.setTimeout(run, wait)
    else run()
  }, [api, host.tabs, host.holds, host.paperByPath, publish])
  useEffect(() => () => { window.clearTimeout(timerRef.current); timerRef.current = 0 }, [])

  const settingsJson = useMemo(() => (api ? JSON.stringify(popoutSettings(host.settings)) : ''), [api, host.settings])
  const settingsJsonRef = useRef(settingsJson)
  settingsJsonRef.current = settingsJson
  const anyOpen = host.tabs.some((tab) => tab.popout)
  useEffect(() => {
    if (api && anyOpen) void api.publish({ settings: JSON.parse(settingsJson) as Partial<AppSettings> }).catch(() => undefined)
  }, [anyOpen, api, settingsJson])

  // A note shown in the main window is in the tab bar, whatever opened it there.
  useLayoutEffect(() => {
    for (const tab of host.tabs) if (tab.hidden && (tab.path === host.activePath || tab.path === host.splitPath)) setFlags(tab.path, { popout: tab.popout, hidden: false })
  }, [host.activePath, host.splitPath, host.tabs, setFlags])

  // Handwriting, text boxes and links are read from disk by the pop-out: it is told when they changed there.
  useEffect(() => {
    if (!api) return undefined
    const due = new Set<string>()
    let timer = 0
    const bump = (matches: (path: string) => boolean) => {
      for (const tab of hostRef.current.tabsRef.current) if (tab.popout && matches(tab.path)) due.add(tab.popout)
      if (!due.size || timer) return
      timer = window.setTimeout(() => {
        timer = 0
        for (const id of due) revsRef.current.set(id, (revsRef.current.get(id) ?? 0) + 1)
        due.clear()
        publish()
      }, LAYERS_SETTLE_MS)
    }
    // Without a path a worksheet was saved, which any note can show.
    const offSaved = window.fanotes.onNoteLayerSaved?.((path) => bump((open) => !path || touchesNoteLayers(open, path)))
    const offChanged = window.fanotes.onVaultChanged?.((change) => bump((open) => Boolean(change.truncated) || [...change.added, ...change.changed].some((path) => touchesNoteLayers(open, path))))
    return () => { window.clearTimeout(timer); offSaved?.(); offChanged?.() }
  }, [api, publish])

  /**
   * Shows a note in a window of its own, or brings that window to the front. `at`: where its tab was dropped.
   * `keep`: the note also stays in the tab bar (it was in both when the app was closed).
   */
  const popOut = useCallback((path: string, options: { at?: { x: number; y: number } | null; keep?: boolean; quiet?: boolean } = {}): Promise<boolean> => {
    const { toast, vaultSession } = hostRef.current
    if (!api) return Promise.resolve(false)
    if (!canPopOut(path)) {
      if (!options.quiet) toast('Nur Notizen und PDFs lassen sich in einem eigenen Fenster öffnen.', 'info')
      return Promise.resolve(false)
    }
    const running = busyRef.current.get(path)
    if (running) return running
    const work = (async () => {
      const there = hostRef.current.tabsRef.current.find((tab) => tab.path === path)
      if (there?.popout) return api.focus(there.popout)
      const id = crypto.randomUUID()
      const session = vaultSession()
      openingRef.current.add(id)
      let opened = there
      try {
        if (!opened) {
          const loaded = await hostRef.current.readTab(path)
          if (session !== vaultSession()) { openingRef.current.delete(id); return false }
          opened = hostRef.current.tabsRef.current.find((tab) => tab.path === path)
          if (!opened) {
            const tab: NoteTab = { ...loaded, popout: id, hidden: true }
            hostRef.current.tabsRef.current = [...hostRef.current.tabsRef.current, tab]
            hostRef.current.setTabs((current) => (current.some((entry) => entry.path === path) ? current : [...current, tab]))
          }
        }
        if (opened) setFlags(path, { popout: id, hidden: opened.hidden })
        await api.open({ id, path, title: (opened ?? hostRef.current.tabsRef.current.find((tab) => tab.path === path))?.title ?? 'FaNotes', at: options.at ?? null, quiet: options.quiet })
        // The window exists now: what was sent before had no address.
        await api.publish({ settings: JSON.parse(settingsJsonRef.current) as Partial<AppSettings> })
        publish(id)
        // Last, so that the note is never in neither window. The tab's text and handwriting are saved first; when that
        // fails the note stays in the tab bar, and both windows show it.
        if (opened && !options.keep) await hostRef.current.closeTab(path)
        return true
      } catch (error) {
        openingRef.current.delete(id)
        const tab = hostRef.current.tabsRef.current.find((entry) => entry.popout === id)
        if (tab?.hidden) {
          hostRef.current.tabsRef.current = hostRef.current.tabsRef.current.filter((entry) => entry !== tab)
          hostRef.current.setTabs((current) => current.filter((entry) => entry.popout !== id))
        } else if (tab) setFlags(tab.path, { popout: undefined, hidden: false })
        if (!options.quiet) toast(error instanceof Error && error.message ? error.message : 'Das Fenster konnte nicht geöffnet werden.', 'error')
        return false
      }
    })().finally(() => { busyRef.current.delete(path) })
    busyRef.current.set(path, work)
    return work
  }, [api, publish, setFlags])

  /** After the tabs of the last session are back. `inTabs`: the notes that were in the tab bar too; `done`: this one is back (or cannot be opened). */
  const restore = useCallback(async (paths: readonly string[], inTabs: readonly string[], done: (path: string) => void) => {
    for (const path of paths) { await popOut(path, { quiet: true, keep: inTabs.includes(path) }); done(path) }
    readyRef.current = true
    publish()
  }, [popOut, publish])

  /**
   * A tab was let go: outside the window the note gets a window of its own there. Where it was let go decides, not the
   * drag's dropEffect: that still says "move" outside when the pointer crossed another tab on its way.
   */
  const dropTab = useCallback((path: string) => {
    if (!api || !canPopOut(path)) return
    void api.dropPoint().then((at) => { if (at) void popOut(path, { at }) }).catch(() => undefined)
  }, [api, popOut])

  const handle = useCallback(async (request: NotePopoutIncoming) => {
    const { tabsRef, holdsRef, openNote, closeTab, currentText, write, save } = hostRef.current
    const tab = tabsRef.current.find((entry) => entry.popout === request.id)
    if (!api || !tab) return
    const { path } = tab
    if (request.type === 'closed' || request.type === 'return') {
      // Deleted or changed outside and not decided yet: the question is asked in the main window, the note stays open.
      const decide = Boolean(holdsRef.current[path])
      openingRef.current.delete(request.id)
      setFlags(path, { popout: undefined, hidden: request.type === 'closed' && !decide && tab.hidden })
      if (request.type === 'return') { await openNote(path); return }
      if (!tab.hidden || decide) return
      await closeTab(path)
      // Not saved: the note goes back to the tab bar, where that shows.
      if (tabsRef.current.some((entry) => entry.path === path)) setFlags(path, { popout: undefined, hidden: false })
      return
    }
    if (request.type === 'edit') { await openNote(path); return }
    if (request.type === 'open' || request.type === 'link') {
      const target = request.type === 'open' ? { path: hostRef.current.localPath(request.path), anchor: '' } : hostRef.current.resolveLink(request.href, path)
      const shown = target && tabsRef.current.find((entry) => entry.path === target.path && entry.popout && entry.hidden)
      if (shown?.popout && target) {
        // The target is this window or another one of its kind: it goes there instead of opening a second time.
        await api.focus(shown.popout)
        if (target.anchor) await api.tell(shown.popout, { type: 'reveal', anchor: target.anchor })
        return
      }
      await api.focus()
      if (request.type === 'open') await openNote(hostRef.current.localPath(request.path))
      else await hostRef.current.openLink(request.href, path)
      return
    }
    if (request.type === 'mark-pdf') {
      await pdfMarkHistory.checked(path, request.edit.kind)
      // Renamed, moved or closed meanwhile: that key is lost, it never goes to another note.
      if (tabsRef.current.find((entry) => entry.popout === request.id)?.path !== path) return
    }
    if (holdsRef.current[path]) return
    const content = currentText(path)
    let next: string | null = null
    if (request.type === 'mark-pdf') next = pdfMarkHistory.apply(path, content, request.edit)
    else if (request.type === 'mark-text') {
      // The positions belong to the text the pop-out showed. A newer state with the same text (a moved file, a layer
      // read again) leaves them valid: the mark is taken. Another text: say so instead of marking the wrong words.
      const shown = shownRef.current.get(request.id)?.find((entry) => entry.seq === request.seq)
      if (!shown || shown.content !== content) { publish(); await api.tell(request.id, { type: 'stale' }); return }
      next = applyTextChanges(content, request.changes)
    }
    if (next === null || next === content) return
    write(path, next)
    await save(path, next)
  }, [api, publish, setFlags])
  const handleRef = useRef(handle)
  handleRef.current = handle
  useEffect(() => api?.onRequest((request) => { void handleRef.current(request).catch((error: unknown) => console.error(uiText('Anfrage eines Notizfensters fehlgeschlagen.', 'A note window request failed.'), error)) }), [api])

  return useMemo(() => ({ available: Boolean(api), popOut, restore, dropTab }), [api, dropTab, popOut, restore])
}
