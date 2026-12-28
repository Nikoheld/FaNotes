import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Folder, FolderInput, Home } from 'lucide-react'
import { DialogFrame } from './DialogFrame'
import { filterMoveTargets, type MoveTarget } from '../lib/organise'
import { uiText } from '../i18n'
import './organise.css'

export type MoveToDialogProps = {
  /** Names of the entries to move (shown in the header). */
  label: string
  targets: MoveTarget[]
  /** The folder chosen the last time: it is the one Enter takes, unless the entry is there already. */
  last?: string | null
  onPick: (folder: string) => void
  onClose: () => void
}

/** "Verschieben nach …": a searchable folder list, so a note can be filed without dragging across a long tree. */
export function MoveToDialog({ label, targets, last = null, onPick, onClose }: MoveToDialogProps) {
  const titleId = useId()
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState<number | null>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const shown = useMemo(() => filterMoveTargets(targets, query), [targets, query])
  // Until the user moves or searches, the folder chosen last is the default (Enter files the note there), else the first
  // one that is not the current one.
  const lastChosen = query ? -1 : shown.findIndex((target) => target.path === last && !target.current)
  const firstFree = lastChosen >= 0 ? lastChosen : Math.max(0, shown.findIndex((target) => !target.current))
  // The dialog sets its focus after this; the row is in sight from the first picture on.
  useLayoutEffect(() => { listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }) }, [])
  const index = Math.min(cursor ?? firstFree, Math.max(0, shown.length - 1))
  const pick = (target: MoveTarget | undefined) => { if (target && !target.current) onPick(target.path) }
  const move = (delta: number) => {
    const next = Math.max(0, Math.min(shown.length - 1, index + delta))
    setCursor(next)
    window.requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }))
  }
  return (
    <DialogFrame
      icon={<FolderInput size={18} />}
      eyebrow={uiText('Verschieben', 'Move')}
      title={label}
      dynamicTitle
      titleId={titleId}
      onClose={onClose}
      size="sm"
      className="move-to-dialog"
    >
      <input
        className="move-to-dialog__search"
        type="search"
        autoFocus
        data-autofocus=""
        value={query}
        placeholder={uiText('Ordner suchen …', 'Search folders …')}
        aria-label={uiText('Zielordner suchen', 'Search target folder')}
        onChange={(event) => { setQuery(event.target.value); setCursor(null) }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') { event.preventDefault(); move(1) }
          else if (event.key === 'ArrowUp') { event.preventDefault(); move(-1) }
          // A held Enter that opened the dialog must not also file the note.
          else if (event.key === 'Enter') { event.preventDefault(); if (!event.repeat) pick(shown[index]) }
        }}
      />
      <ul className="move-to-dialog__list" role="listbox" aria-label={uiText('Zielordner', 'Target folders')} ref={listRef}>
        {shown.map((target, position) => (
          <li
            key={target.path || '/'}
            role="option"
            aria-selected={position === index}
            aria-disabled={target.current || undefined}
            className={`${position === index ? 'is-active' : ''}${target.current ? ' is-current' : ''}`}
            style={{ paddingLeft: query ? 8 : 8 + Math.max(0, target.depth) * 14 }}
            onPointerMove={() => setCursor(position)}
            onClick={() => pick(target)}
          >
            {target.path ? <Folder size={14} aria-hidden="true" /> : <Home size={14} aria-hidden="true" />}
            <span className="move-to-dialog__name" data-i18n-ignore="">{target.path ? (query ? target.path : target.name) : uiText('Oberste Ebene', 'Top level')}</span>
            {target.current && <small>{uiText('liegt hier', 'already here')}</small>}
          </li>
        ))}
        {!shown.length && <li className="move-to-dialog__empty">{uiText('Kein Ordner gefunden.', 'No folder found.')}</li>}
      </ul>
    </DialogFrame>
  )
}
