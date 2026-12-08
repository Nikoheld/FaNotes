import { useState } from 'react'
import { uiText, uiFormat } from '../i18n'
import { ChevronDown, ChevronRight, Clock, File, FileText, Pin, PinOff } from 'lucide-react'

export type QuickAccessNote = { path: string; title: string }

type Props = {
  pinned: QuickAccessNote[]
  recent: QuickAccessNote[]
  activePath: string | null
  /** Remembers which sections are folded, per vault. */
  storageKey: string
  onOpen: (path: string) => void
  onUnpin: (path: string) => void
}

const readFolded = (key: string): Record<string, boolean> => {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(key) ?? '{}')
    return parsed && typeof parsed === 'object' ? parsed : {}
  } catch { return {} }
}

/** "Angeheftet" and "Zuletzt geöffnet" above the file tree. Each section folds; the choice is remembered. */
export function SidebarQuickAccess({ pinned, recent, activePath, storageKey, onOpen, onUnpin }: Props) {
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
            {notes.map((note) => (
              <li key={note.path} className={note.path === activePath ? 'is-active' : ''}>
                <button type="button" className="quick-access__note" title={note.path} onClick={() => onOpen(note.path)}>
                  {/\.pdf$/iu.test(note.path) ? <File size={13} aria-hidden="true" /> : <FileText size={13} aria-hidden="true" />}
                  <span>{note.title}</span>
                </button>
                {id === 'pinned' && (
                  <button type="button" className="quick-access__unpin" aria-label={uiFormat('{p1} lösen', 'Unpin {p1}', { p1: note.title })} title="Von der Leiste lösen" onClick={() => onUnpin(note.path)}>
                    <PinOff size={12} aria-hidden="true" />
                  </button>
                )}
              </li>
            ))}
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
