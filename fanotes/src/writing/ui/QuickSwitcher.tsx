// Quick scene switcher (Ctrl+G): a slim palette at the top of the window. Type
// a few letters of a scene, chapter or synopsis, Enter jumps there.
import { useEffect, useMemo, useRef, useState } from 'react'
import { L } from './i18n'
import { rankEntries, type SwitchEntry } from './quickTools'

export function QuickSwitcher({ entries, currentId, onPick, onClose }: {
  entries: SwitchEntry[]
  currentId: string | null
  onPick: (entry: SwitchEntry) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [index, setIndex] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const results = useMemo(() => rankEntries(entries, query), [entries, query])
  const active = Math.min(index, Math.max(0, results.length - 1))
  useEffect(() => { list.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [active, results])
  const kindLabel = (entry: SwitchEntry) => (entry.kind === 'scene' ? '' : entry.kind === 'part' ? L('Teil', 'Part') : L('Kapitel', 'Chapter'))
  return (
    <div className="wm-quick-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <div className="wm-quick" role="dialog" aria-label={L('Zu Szene springen', 'Go to scene')}>
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls="wm-quick-list"
          aria-activedescendant={results[active] ? `wm-quick-${results[active].id}` : undefined}
          placeholder={L('Szene oder Kapitel suchen …', 'Find a scene or chapter …')}
          value={query}
          data-i18n-ignore
          onChange={(event) => { setQuery(event.target.value); setIndex(0) }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') { event.preventDefault(); onClose() }
            else if (event.key === 'ArrowDown') { event.preventDefault(); setIndex(Math.min(results.length - 1, active + 1)) }
            else if (event.key === 'ArrowUp') { event.preventDefault(); setIndex(Math.max(0, active - 1)) }
            else if (event.key === 'Enter') { event.preventDefault(); if (results[active]) onPick(results[active]) }
          }}
        />
        <ul id="wm-quick-list" role="listbox" ref={list}>
          {results.map((entry, position) => (
            <li
              key={entry.id}
              id={`wm-quick-${entry.id}`}
              role="option"
              aria-selected={position === active}
              className={`${entry.id === currentId ? 'is-current' : ''}${entry.excluded ? ' is-excluded' : ''}`}
              onMouseMove={() => { if (position !== active) setIndex(position) }}
              onMouseDown={(event) => { event.preventDefault(); onPick(entry) }}
            >
              <span data-i18n-ignore>{entry.title || L('(ohne Titel)', '(untitled)')}</span>
              <small data-i18n-ignore>{kindLabel(entry)}{kindLabel(entry) && entry.chapter ? ' · ' : ''}{entry.chapter}</small>
            </li>
          ))}
          {!results.length && <li className="wm-quick-empty" role="presentation">{L('Nichts gefunden', 'Nothing found')}</li>}
        </ul>
      </div>
    </div>
  )
}
