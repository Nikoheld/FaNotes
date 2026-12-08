import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ArrowRight, EyeOff, MoreHorizontal, PanelTop, Plus } from 'lucide-react'
import { translateUiText, uiText, uiFormat } from '../i18n'
import { toolbarItemAllowed, toolbarSurface, type ToolbarItemDef, type ToolbarPlace, type ToolbarSurfaceId } from '../lib/toolbar/registry'
import { moveLayoutItem, nudgeLayoutItem, stateOf, type LayoutState, type ResolvedSurface } from '../lib/toolbar/profiles'
import { toolbarItemIcon } from './toolbarItemIcons'

type Zone = ToolbarPlace | 'palette'
type Hit = { kind: 'drop'; zone: ToolbarPlace; before: string | null } | { kind: 'hide' } | { kind: 'denied'; zone: ToolbarPlace }
type Indicator = { zone: ToolbarPlace; left: number; top: number; width: number; height: number } | null
type Drag = { id: string; from: Zone; x: number; y: number; hit: Hit; indicator: Indicator }

const SECTION_LABEL: Record<string, string> = { text: 'Text', block: 'Block einfügen', formula: 'Formel', tools: 'Werkzeuge', view: 'Ansicht', write: 'Schreiben', file: 'Datei' }
const HOLD_MS = 260
const MOVE_PX = 4
const sameLayout = (a: LayoutState, b: LayoutState) => a.order.join('\n') === b.order.join('\n') && a.order.every((id) => a.placement[id] === b.placement[id])
const itemLabel = (item: ToolbarItemDef) => uiText(item.label, translateUiText(item.label))

type EditorProps = { surfaceId: ToolbarSurfaceId; resolved: ResolvedSurface; onState: (next: LayoutState) => void }

/**
 * The WYSIWYG half of "Werkzeugleiste anpassen": the bar and its open "Mehr" menu drawn like the app draws them, and a
 * palette of the unused items. Items move by pointer (mouse, pen, touch: a long press starts a drag) or by keyboard
 * (select with Enter, then arrow keys or the buttons). A drop outside the bar and the menu hides the item.
 */
export function ToolbarLayoutEditor({ surfaceId, resolved, onState }: EditorProps) {
  const surface = toolbarSurface(surfaceId)
  const items = useMemo(() => new Map(surface.items.filter((item) => !item.retired).map((item) => [item.id, item])), [surface])
  const barRef = useRef<HTMLDivElement>(null)
  const menuRef = useRef<HTMLUListElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const [announce, setAnnounce] = useState('')
  const pendingFocus = useRef<string | null>(null)
  const justDragged = useRef(false)
  const rects = useRef(new Map<string, DOMRect>())
  const resolvedRef = useRef(resolved)
  resolvedRef.current = resolved
  const onStateRef = useRef(onState)
  onStateRef.current = onState

  const zoneOf = (id: string): Zone => (resolved.placement[id] === 'hidden' ? 'palette' : (resolved.placement[id] as ToolbarPlace))
  const idsOf = (zone: Zone) => (zone === 'bar' ? resolved.bar : zone === 'more' ? resolved.more : resolved.hidden)
  const zoneTitle = (zone: Zone) => (zone === 'bar' ? 'In der Leiste' : zone === 'more' ? 'Im Menü „Mehr“' : 'Ausgeblendet')

  // Fly items to their new place: the previous rectangle of every chip is kept and animated from.
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) return
    const next = new Map<string, DOMRect>()
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
    root.querySelectorAll<HTMLElement>('[data-chip]').forEach((element) => {
      const id = element.dataset.item!
      const rect = element.getBoundingClientRect()
      next.set(id, rect)
      const before = rects.current.get(id)
      if (!before || reduce || typeof element.animate !== 'function') return
      const dx = before.left - rect.left
      const dy = before.top - rect.top
      if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return
      if (Math.abs(dx) > 700 || Math.abs(dy) > 700) return
      element.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 170, easing: 'cubic-bezier(.2,.8,.2,1)' })
    })
    rects.current = next
  })

  useEffect(() => {
    const target = pendingFocus.current
    if (!target) return
    pendingFocus.current = null
    const root = rootRef.current
    if (!root) return
    const [kind, id] = target.split('|')
    if (kind !== 'chip') {
      const button = root.querySelector<HTMLElement>(`[data-act="${kind}"]:not(:disabled)`)
      if (button) { button.focus(); return }
    }
    root.querySelector<HTMLElement>(`[data-chip][data-item="${id}"]`)?.focus()
  })

  const describe = (id: string, state: LayoutState) => {
    const item = items.get(id)
    const place = state.placement[id]
    const group = state.order.filter((candidate) => state.placement[candidate] === place)
    const label = item ? itemLabel(item) : id
    if (place === 'hidden') return uiFormat('{p1}: ausgeblendet', '{p1}: hidden', { p1: label })
    const where = place === 'bar' ? uiText('in der Leiste', 'on the bar') : uiText('im Menü „Mehr“', 'in the “More” menu')
    return uiFormat('{p1}: {p2}, Position {p3} von {p4}', '{p1}: {p2}, position {p3} of {p4}', { p1: label, p2: where, p3: group.indexOf(id) + 1, p4: group.length })
  }

  const apply = (next: LayoutState, id: string, focus: string) => {
    const current = stateOf(resolvedRef.current)
    if (sameLayout(current, next)) return false
    pendingFocus.current = focus
    setAnnounce(describe(id, next))
    onStateRef.current(next)
    return true
  }

  const place = (id: string, target: ToolbarPlace | 'hidden', before: string | null, focus = `chip|${id}`) => {
    const state = stateOf(resolvedRef.current)
    return apply(moveLayoutItem(surfaceId, state, id, target, before, target === 'hidden'), id, focus)
  }
  const nudge = (id: string, direction: -1 | 1, focus = `chip|${id}`) => {
    const state = stateOf(resolvedRef.current)
    return apply(nudgeLayoutItem(state, id, direction), id, focus)
  }

  // ---- pointer dragging ----
  const hitTest = (id: string, x: number, y: number): { hit: Hit; indicator: Indicator } => {
    const item = items.get(id)
    const allowed = item ? toolbarItemAllowed(item) : []
    const zones: Array<[ToolbarPlace, HTMLElement | null]> = [['bar', barRef.current], ['more', menuRef.current]]
    for (const [zone, element] of zones) {
      if (!element) continue
      const box = element.getBoundingClientRect()
      const pad = 8
      if (x < box.left - pad || x > box.right + pad || y < box.top - pad || y > box.bottom + pad) continue
      if (!allowed.includes(zone)) return { hit: { kind: 'denied', zone }, indicator: null }
      const chips = [...element.querySelectorAll<HTMLElement>('[data-chip]')].filter((chip) => chip.dataset.item !== id)
      let before: string | null = null
      let indicator: Indicator = null
      const vertical = zone === 'more'
      if (chips.length) {
        let best = chips[0]
        let bestDistance = Infinity
        for (const chip of chips) {
          const r = chip.getBoundingClientRect()
          const distance = Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2))
          if (distance < bestDistance) { best = chip; bestDistance = distance }
        }
        const r = best.getBoundingClientRect()
        const first = vertical ? y < r.top + r.height / 2 : x < r.left + r.width / 2
        const at = chips.indexOf(best)
        before = first ? best.dataset.item! : chips[at + 1]?.dataset.item ?? null
        const origin = element.getBoundingClientRect()
        indicator = vertical
          ? { zone, left: r.left - origin.left, width: r.width, top: (first ? r.top : r.bottom) - origin.top - 1, height: 2 }
          : { zone, left: (first ? r.left : r.right) - origin.left + (first ? -1 : 1), width: 2, top: r.top - origin.top, height: r.height }
      }
      return { hit: { kind: 'drop', zone, before }, indicator }
    }
    return { hit: { kind: 'hide' }, indicator: null }
  }

  const startPointer = (event: ReactPointerEvent<HTMLElement>, id: string, from: Zone) => {
    if (event.button !== 0 || !event.isPrimary) return
    const { pointerId, pointerType } = event
    const startX = event.clientX
    const startY = event.clientY
    const touchLike = pointerType !== 'mouse'
    const useHold = touchLike && from === 'palette'
    let active = false
    let timer = 0
    const begin = (x: number, y: number) => {
      active = true
      const { hit, indicator } = hitTest(id, x, y)
      setDrag({ id, from, x, y, hit, indicator })
      setSelected(id)
    }
    const onMove = (move: PointerEvent) => {
      if (move.pointerId !== pointerId) return
      if (!active) {
        const far = Math.hypot(move.clientX - startX, move.clientY - startY) > (useHold ? 10 : MOVE_PX)
        if (!far) return
        if (useHold) { cleanup(); return }
        begin(move.clientX, move.clientY)
        return
      }
      move.preventDefault()
      const { hit, indicator } = hitTest(id, move.clientX, move.clientY)
      setDrag({ id, from, x: move.clientX, y: move.clientY, hit, indicator })
    }
    const onTouchMove = (touch: TouchEvent) => { if (active && touch.cancelable) touch.preventDefault() }
    const onKey = (key: globalThis.KeyboardEvent) => { if (key.key === 'Escape' && active) { key.stopPropagation(); key.preventDefault(); finish(null) } }
    const cleanup = () => {
      window.clearTimeout(timer)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp, true)
      window.removeEventListener('pointercancel', onCancel, true)
      window.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('keydown', onKey, true)
    }
    const finish = (point: { x: number; y: number } | null) => {
      cleanup()
      if (!active) return
      justDragged.current = true
      window.setTimeout(() => { justDragged.current = false }, 60)
      setDrag(null)
      if (!point) return
      const { hit } = hitTest(id, point.x, point.y)
      if (hit.kind === 'drop') place(id, hit.zone, hit.before)
      else if (hit.kind === 'hide') place(id, 'hidden', null)
    }
    const onUp = (up: PointerEvent) => { if (up.pointerId === pointerId) finish({ x: up.clientX, y: up.clientY }) }
    const onCancel = (cancel: PointerEvent) => { if (cancel.pointerId === pointerId) finish(null) }
    window.addEventListener('pointermove', onMove, { passive: false })
    window.addEventListener('pointerup', onUp, true)
    window.addEventListener('pointercancel', onCancel, true)
    window.addEventListener('touchmove', onTouchMove, { passive: false })
    window.addEventListener('keydown', onKey, true)
    if (useHold) timer = window.setTimeout(() => begin(startX, startY), HOLD_MS)
  }

  // ---- keyboard ----
  const focusChip = (id: string | undefined) => { if (id) rootRef.current?.querySelector<HTMLElement>(`[data-chip][data-item="${id}"]`)?.focus() }
  const onChipKey = (event: KeyboardEvent, id: string, zone: Zone) => {
    const list = idsOf(zone)
    const index = list.indexOf(id)
    const arrow = event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 0
    if (arrow) {
      event.preventDefault()
      if (zone !== 'palette' && (event.altKey || selected === id)) nudge(id, arrow as -1 | 1)
      else focusChip(list[index + arrow])
      return
    }
    if (event.key === 'Home') { event.preventDefault(); focusChip(list[0]) }
    else if (event.key === 'End') { event.preventDefault(); focusChip(list[list.length - 1]) }
    else if ((event.key === 'Delete' || event.key === 'Backspace') && zone !== 'palette') { event.preventDefault(); place(id, 'hidden', null) }
  }

  const selectedItem = selected ? items.get(selected) : undefined
  const selectedZone = selected && selectedItem ? zoneOf(selected) : null
  const selectedList = selectedZone ? idsOf(selectedZone) : []
  const selectedIndex = selected ? selectedList.indexOf(selected) : -1
  const selectedAllowed = selectedItem ? toolbarItemAllowed(selectedItem) : []

  const chip = (id: string, zone: Zone, row = false) => {
    const item = items.get(id)
    if (!item) return null
    const Icon = toolbarItemIcon(surfaceId, id)
    const label = itemLabel(item)
    const list = idsOf(zone)
    const stop = selected && list.includes(selected) ? selected === id : list[0] === id
    return (
      <button
        key={id}
        type="button"
        data-chip=""
        data-item={id}
        data-zone={zone}
        className={`tbd-chip${row ? ' is-row' : ''}${selected === id ? ' is-selected' : ''}${drag?.id === id ? ' is-dragging' : ''}`}
        aria-pressed={selected === id}
        aria-label={describe(id, stateOf(resolved))}
        title={label}
        tabIndex={stop ? 0 : -1}
        onPointerDown={(event) => startPointer(event, id, zone)}
        onClick={() => { if (!justDragged.current) setSelected((current) => (current === id ? null : id)) }}
        onKeyDown={(event) => onChipKey(event, id, zone)}
      >
        <Icon size={row ? 15 : 16} strokeWidth={2} aria-hidden="true" />
        {row ? <span className="tbd-chip-label" aria-hidden="true">{label}</span> : null}
      </button>
    )
  }

  const dropClass = (zone: ToolbarPlace | 'palette') => {
    if (!drag) return ''
    if (zone === 'palette') return drag.hit.kind === 'hide' ? ' is-hide' : ''
    if (drag.hit.kind === 'drop' && drag.hit.zone === zone) return ' is-over'
    if (drag.hit.kind === 'denied' && drag.hit.zone === zone) return ' is-denied'
    return ''
  }
  const line = (zone: ToolbarPlace) => (drag?.indicator?.zone === zone ? (
    <i className={`tbd-line${zone === 'more' ? ' is-h' : ''}`} aria-hidden="true" style={{ left: drag.indicator.left, top: drag.indicator.top, width: drag.indicator.width, height: drag.indicator.height }} />
  ) : null)

  // The "Mehr" menu groups neighbours of one section, like the app.
  const menuRows: Array<{ id: string; gap: boolean }> = resolved.more.map((id, index) => ({ id, gap: index > 0 && items.get(id)?.section !== items.get(resolved.more[index - 1])?.section }))
  const paletteGroups = useMemo(() => {
    const groups: Array<{ section: string; ids: string[] }> = []
    for (const id of resolved.hidden) {
      const section = items.get(id)?.section ?? ''
      const found = groups.find((group) => group.section === section)
      if (found) found.ids.push(id)
      else groups.push({ section, ids: [id] })
    }
    return groups
  }, [resolved.hidden, items])
  const ghostItem = drag ? items.get(drag.id) : undefined
  const GhostIcon = drag ? toolbarItemIcon(surfaceId, drag.id) : null

  const act = (name: string, label: string, icon: ReactNode, disabled: boolean, onClick: () => void) => (
    <button type="button" className="tbd-act" data-act={name} disabled={disabled} onClick={onClick}>{icon}<span>{label}</span></button>
  )

  return (
    <div className="tbd-editor" ref={rootRef}>
      <p className="tbd-hint"><span data-i18n-ignore="">{translateUiText(surface.hint)}.</span> <span>Zieh Einträge in die Leiste oder ins Menü, sortiere sie dort neu oder zieh sie heraus, um sie auszublenden. Mit der Tastatur: Eintrag mit Eingabe auswählen, dann Pfeiltasten oder Schaltflächen.</span></p>
      <div className="tbd-preview" aria-label="Vorschau der Leiste">
        <div className="tbd-preview-title"><PanelTop size={13} aria-hidden="true" /> Leiste</div>
        <div className={`tbd-bar-shell${dropClass('bar')}`}>
          <div className="tbd-bar" ref={barRef} role="group" aria-label="In der Leiste" data-zone-box="bar">
            {resolved.bar.map((id) => chip(id, 'bar'))}
            {resolved.bar.length === 0 ? <span className="tbd-empty">Leer. Zieh Einträge hierher.</span> : null}
            {line('bar')}
          </div>
          <span className="tbd-more-btn" aria-hidden="true" title="Mehr"><MoreHorizontal size={16} /></span>
        </div>
      </div>
      <div className="tbd-selected" role="group" aria-label="Ausgewählter Eintrag">
        <span className="tbd-selected-name" role="status">
          {selectedItem && selectedZone ? <><b>{itemLabel(selectedItem)}</b> <small>{zoneTitle(selectedZone)}</small></> : <small>Wähle einen Eintrag aus, um ihn mit der Tastatur zu verschieben.</small>}
        </span>
        {act('earlier', 'Früher', <ArrowLeft size={13} aria-hidden="true" />, !selectedItem || selectedZone === 'palette' || selectedIndex <= 0, () => selected && nudge(selected, -1, 'earlier|' + selected))}
        {act('later', 'Später', <ArrowRight size={13} aria-hidden="true" />, !selectedItem || selectedZone === 'palette' || selectedIndex < 0 || selectedIndex >= selectedList.length - 1, () => selected && nudge(selected, 1, 'later|' + selected))}
        {act('bar', selectedZone === 'palette' ? 'Zur Leiste hinzufügen' : 'In die Leiste', <PanelTop size={13} aria-hidden="true" />, !selectedItem || selectedZone === 'bar' || !selectedAllowed.includes('bar'), () => selected && place(selected, 'bar', null, 'bar|' + selected))}
        {act('more', selectedZone === 'palette' ? 'Zum Menü hinzufügen' : 'In das Menü', <Plus size={13} aria-hidden="true" />, !selectedItem || selectedZone === 'more' || !selectedAllowed.includes('more'), () => selected && place(selected, 'more', null, 'more|' + selected))}
        {act('hide', 'Ausblenden', <EyeOff size={13} aria-hidden="true" />, !selectedItem || selectedZone === 'palette', () => selected && place(selected, 'hidden', null, 'chip|' + selected))}
      </div>
      <div className="tbd-lower">
      <section className={`tbd-palette${dropClass('palette')}`} aria-label="Verfügbare Einträge" data-zone-box="palette">
        <h3>Verfügbare Einträge <small>{resolved.hidden.length}</small></h3>
        {resolved.hidden.length === 0 ? <p className="tbd-empty">Alle Einträge sind in Verwendung. Zieh einen aus der Leiste hierher, um ihn auszublenden.</p> : (
          paletteGroups.map((group) => (
            <div key={group.section} className="tbd-palette-group" role="group" aria-label={group.section ? SECTION_LABEL[group.section] ?? group.section : 'Verfügbare Einträge'}>
              {paletteGroups.length > 1 ? <h4>{SECTION_LABEL[group.section] ?? 'Allgemein'}</h4> : null}
              <div className="tbd-palette-items">
                {group.ids.map((id) => {
                  const item = items.get(id)!
                  const Icon = toolbarItemIcon(surfaceId, id)
                  return (
                    <button
                      key={id}
                      type="button"
                      data-chip=""
                      data-item={id}
                      data-zone="palette"
                      className={`tbd-tile${selected === id ? ' is-selected' : ''}${drag?.id === id ? ' is-dragging' : ''}`}
                      aria-pressed={selected === id}
                      aria-label={describe(id, stateOf(resolved))}
                      tabIndex={(selected && resolved.hidden.includes(selected) ? selected === id : resolved.hidden[0] === id) ? 0 : -1}
                      onPointerDown={(event) => startPointer(event, id, 'palette')}
                      onClick={() => { if (!justDragged.current) setSelected((current) => (current === id ? null : id)) }}
                      onKeyDown={(event) => onChipKey(event, id, 'palette')}
                    >
                      <Icon size={15} strokeWidth={2} aria-hidden="true" />
                      <span aria-hidden="true">{itemLabel(item)}</span>
                    </button>
                  )
                })}
              </div>
            </div>
          ))
        )}
      </section>
        <div className="tbd-menu-col">
          <div className="tbd-preview-title is-menu"><MoreHorizontal size={13} aria-hidden="true" /> Menü „Mehr“</div>
          <div className={`tbd-menu-shell${dropClass('more')}`}>
            <ul className="tbd-menu" ref={menuRef} aria-label="Im Menü „Mehr“" data-zone-box="more">
              {menuRows.map((row) => <li key={row.id} className={row.gap ? 'has-gap' : ''}>{chip(row.id, 'more', true)}</li>)}
              {resolved.more.length === 0 ? <li className="tbd-empty">Leer. Zieh Einträge hierher.</li> : null}
              {line('more')}
            </ul>
          </div>
        </div>
      </div>
      <div className="sr-only" role="status" aria-live="polite">{announce}</div>
      {drag && ghostItem && GhostIcon ? createPortal(
        <div className={`tbd-ghost${drag.hit.kind === 'hide' ? ' is-hide' : drag.hit.kind === 'denied' ? ' is-denied' : ''}`} aria-hidden="true" style={{ left: drag.x, top: drag.y }}>
          <GhostIcon size={16} strokeWidth={2} />
          <span>{itemLabel(ghostItem)}</span>
          {drag.hit.kind === 'hide' ? <EyeOff size={13} /> : null}
        </div>,
        document.body,
      ) : null}
    </div>
  )
}
