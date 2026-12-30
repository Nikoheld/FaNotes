import { originalPath } from '../../electron/windowsNames.mjs'
import { useEffect, useRef, useState } from 'react'
import { uiText, uiFormat } from '../i18n'
import { reconcileHeldList } from '../lib/quickAccessList'
import { sidebarDragIsOn, whenPointerLeavesSidebar } from '../lib/sidebarDrag'
import { ChevronDown, ChevronRight, Clock, File, FileText, Pin, PinOff } from 'lucide-react'

export type QuickAccessNote = { path: string; title: string }

type Props = {
  pinned: QuickAccessNote[]
  recent: QuickAccessNote[]
  activePath: string | null
  /** Remembers which sections are folded, per vault. */
  storageKey: string
  /** Whether a note still exists (the tree knows; the held-back list may not). */
  exists: (path: string) => boolean
  /** Whether the person moved it to the trash: a row still held back then looks deleted. */
  trashed: (path: string) => boolean
  onOpen: (path: string) => void
  onUnpin: (path: string) => void
}

const readFolded = (key: string): Record<string, boolean> => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch { return {} }
}

const keyOf = (notes: QuickAccessNote[]) => notes.map((note) => `${note.path}\n${note.title}`).join('\u0001')

/**
 * The lists shown above the tree. Opening or saving a note reorders "Zuletzt geöffnet" and can add or remove a row,
 * which would push the whole tree down or up while the person is working in the sidebar. So a changed "recent"
 * list waits until the person has used the sidebar and left it; pinning and unpinning (their own action) show at once.
 * A note they trash meanwhile keeps its place, marked as deleted, until then.
 * "Angeheftet" and "Zuletzt geöffnet" each fold; the choice is remembered.
 */
export function SidebarQuickAccess({ pinned: pinnedNow, recent: recentNow, activePath, storageKey, exists, trashed, onOpen, onUnpin }: Props) {
  const [shown, setShown] = useState({ pinned: pinnedNow, recent: recentNow })
  const latest = useRef({ pinned: pinnedNow, recent: recentNow })
  latest.current = { pinned: pinnedNow, recent: recentNow }
  const pinnedKey = keyOf(pinnedNow)
  const recentKey = keyOf(recentNow)
  useEffect(() => {
    const wanted = latest.current
    if (keyOf(shown.pinned) === pinnedKey && keyOf(shown.recent) === recentKey) return undefined
    // Pinning is the person's own act in the sidebar: it shows at once. A changed "recent" list waits for the
    // person to use the sidebar and leave it (also by keyboard), so it never reorders under their eyes or
    // while they work in the note.
    if (keyOf(shown.pinned) !== pinnedKey) { setShown(wanted); return undefined }
    const sidebar = document.querySelector('.sidebar')
    if (!sidebar) { setShown(wanted); return undefined }
    const apply = () => setShown(latest.current)
    const applyOnFocusLeave = (event: Event) => {
      // Focus moving to the note while the pointer still rests on the sidebar must not reorder the list under it.
      if (!sidebarDragIsOn() && !sidebar.contains((event as FocusEvent).relatedTarget as Node | null) && !sidebar.matches(':hover')) apply()
    }
    const stop = whenPointerLeavesSidebar(sidebar, apply)
    sidebar.addEventListener('focusout', applyOnFocusLeave)
    return () => {
      stop()
      sidebar.removeEventListener('focusout', applyOnFocusLeave)
    }
  }, [pinnedKey, recentKey, shown])
  const pinned = shown.pinned
  const recent = reconcileHeldList(shown.recent, recentNow, exists, trashed)
  // A held-back row may point at a note that is gone: apply the current list instead of opening a missing path.
  const open = (path: string) => {
    if (exists(path)) { onOpen(path); return }
    setShown(latest.current)
  }
  const [folded, setFolded] = useState(() => readFolded(storageKey))
  const toggle = (id: 'pinned' | 'recent') => {
    const next = { ...folded, [id]: !folded[id] }
    setFolded(next)
    try { window.localStorage.setItem(storageKey, JSON.stringify(next)) } catch { /* the sections still fold for this session */ }
  }
  if (!pinned.length && !recent.length) return null
  const section = (id: 'pinned' | 'recent', label: string, icon: React.ReactNode, notes: QuickAccessNote[]) => {
    if (!notes.length) return null
    const closed = Boolean(folded[id])
    return (
      <section className="quick-access__section" data-section={id}>
        <button type="button" className="quick-access__head" aria-expanded={!closed} onClick={() => toggle(id)}>
          {closed ? <ChevronRight size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
          {icon}
          <span>{label}</span>
          {closed && <small>{notes.length}</small>}
        </button>
        {!closed && (
          <ul className="quick-access__list">
            {notes.map((note) => {
              const deleted = !exists(note.path) && trashed(note.path)
              return (
              <li key={note.path} className={deleted ? 'is-deleted' : note.path === activePath ? 'is-active' : ''}>
                <button type="button" className="quick-access__note" data-i18n-ignore-attrs="title" title={originalPath(note.path)} aria-disabled={deleted || undefined} onClick={() => open(note.path)}>
                  {/\.pdf$/iu.test(note.path) ? <File size={13} aria-hidden="true" /> : <FileText size={13} aria-hidden="true" />}
                  <span data-i18n-ignore="">{note.title}</span>
                  {deleted && <span className="sr-only">{`, ${uiText('Diese Notiz wurde gelöscht', 'This note was deleted')}`}</span>}
                </button>
                {id === 'pinned' && !deleted && (
                  <button type="button" className="quick-access__unpin" data-i18n-ignore-attrs="aria-label" aria-label={uiFormat('{p1} lösen', 'Unpin {p1}', { p1: note.title })} title="Von der Leiste lösen" onClick={() => onUnpin(note.path)}>
                    <PinOff size={12} aria-hidden="true" />
                  </button>
                )}
              </li>
              )
            })}
          </ul>
        )}
      </section>
    )
  }
  return (
    <nav className="quick-access" aria-label="Schnellzugriff">
      {section('pinned', 'Angeheftet', <Pin size={12} aria-hidden="true" />, pinned)}
      {section('recent', 'Zuletzt geöffnet', <Clock size={12} aria-hidden="true" />, recent)}
    </nav>
  )
}
