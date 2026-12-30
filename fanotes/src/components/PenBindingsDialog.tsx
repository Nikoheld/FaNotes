import * as Icons from 'lucide-react'
import { Radar, RotateCcw, Search, X, Keyboard, Mouse } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { AppSettings } from '../types'
import { useModalFocus } from '../lib/useModalFocus'
import {
  listPenPaletteEntries,
  PALETTE_ACTION_PREFIX,
  PEN_ACTION_GROUPS,
  PEN_ACTIONS,
  penActionById,
  penActionLabel,
  subscribePenCommandAvailability,
} from '../lib/penActions'
import {
  activeProfileId,
  profileOf,
  sanitizePenBindings,
  resolveControlAction,
  triggerLabel,
  type PenBindings,
  type PenProfile,
  type PenTrigger,
} from '../lib/penBindings'
import { detectConnectedTablet, getDetectedTablet, subscribeDetectedTablet } from '../lib/penBindingsRuntime'
import { beginPenLearn } from '../lib/penLearn'
import {
  GENERIC_TABLET_ID,
  PEN_MODELS,
  TABLET_MODELS,
  penModelById,
  strayControlLabel,
  tabletModelById,
  tabletModelControls,
  type PenModel,
  type TabletModel,
} from '../lib/tabletCatalog'
import { DEFAULT_TABLET_BUTTON_ACTIONS, sanitizeTabletButtonMap } from '../lib/tabletButtons'
import { TabletStage, type StageLabel } from './TabletStage'

type Props = {
  settings: AppSettings
  onChange: (next: AppSettings) => void
  onClose: () => void
}

type ControlRow = { id: string; label: string; group: 'pen' | 'tablet'; learnable: boolean; hint?: string }

const CORE_CONTROLS = new Set(Object.keys(DEFAULT_TABLET_BUTTON_ACTIONS))
const brandOf = (model: { brand: string }) => model.brand

const actionIcon = (name: string, size = 15) => {
  const Icon = (Icons as unknown as Record<string, React.ComponentType<{ size?: number; 'aria-hidden'?: boolean }>>)[name] ?? Icons.Circle
  return <Icon size={size} aria-hidden />
}

const emptyProfile = (): PenProfile => ({ actions: {}, triggers: {} })

export function PenBindingsDialog({ settings, onChange, onClose }: Props) {
  const dialogRef = useRef<HTMLDivElement>(null)
  const [learning, setLearning] = useState<string | null>(null)
  const learningRef = useRef<string | null>(null)
  learningRef.current = learning
  useModalFocus(dialogRef, { onEscape: () => { if (!learningRef.current) onClose() } })

  const bindings = useMemo(() => sanitizePenBindings(settings.penBindings), [settings.penBindings])
  const detected = useSyncExternalStore(subscribeDetectedTablet, getDetectedTablet, getDetectedTablet)
  const [detecting, setDetecting] = useState(false)
  useEffect(() => {
    if (!window.fanotes?.tabletDetect) return
    setDetecting(true)
    void detectConnectedTablet().finally(() => setDetecting(false))
  }, [])
  useSyncExternalStore(subscribePenCommandAvailability, () => 0, () => 0)

  // The profile being edited: the chosen tablet, or the detected one, or the generic tablet.
  const editId = activeProfileId(bindings, detected.model) ?? GENERIC_TABLET_ID
  const model: TabletModel = tabletModelById(editId) ?? tabletModelById(GENERIC_TABLET_ID)!
  const profile = useMemo(() => profileOf(bindings, model.id) ?? emptyProfile(), [bindings, model.id])
  const pen: PenModel = penModelById(profile.pen) ?? penModelById(model.pen) ?? PEN_MODELS[0]
  const shared = useMemo(() => sanitizeTabletButtonMap(settings.tabletButtons) as Record<string, string>, [settings.tabletButtons])

  const [selected, setSelected] = useState<string | null>(null)
  const [hovered, setHovered] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [scopeAll, setScopeAll] = useState(false)
  const [renderer, setRenderer] = useState<'3d' | '2d'>('3d')
  const forceFlat = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('flat') === '1'

  const paletteEntries = useMemo(() => listPenPaletteEntries(), [])
  const paletteLabels = useMemo(() => new Map(paletteEntries.map((entry) => [entry.id, entry.label])), [paletteEntries])

  const controls = useMemo<ControlRow[]>(() => {
    const rows: ControlRow[] = pen.buttons.map((button) => ({ id: button.control, label: button.label, group: 'pen', learnable: false }))
    if (pen.eraserEnd) rows.push({ id: 'pen-eraser', label: 'Radierer-Ende des Stifts', group: 'pen', learnable: false })
    if (pen.buttons.some((button) => button.control === 'pen-barrel')) {
      rows.push({ id: 'pen-barrel-hold', label: 'Seitliche Taste gehalten', group: 'pen', learnable: false, hint: 'Taste länger gedrückt halten' })
      rows.push({ id: 'pen-barrel-double', label: 'Seitliche Taste doppelt', group: 'pen', learnable: false, hint: 'Zweimal schnell drücken; die Einzelaktion läuft beim ersten Druck mit' })
    }
    for (const control of tabletModelControls(model)) rows.push({ id: control.id, label: control.label, group: 'tablet', learnable: true })
    // A binding saved for a key this model or pen does not have keeps working, so it stays in the list and can be removed.
    const known = new Set(rows.map((row) => row.id))
    for (const id of new Set([...Object.keys(profile.actions), ...Object.keys(profile.triggers)])) {
      const label = known.has(id) || ((profile.actions[id] ?? 'none') === 'none' && !profile.triggers[id]) ? null : strayControlLabel(id)
      const onTablet = /^(express|ring)/.test(id)
      if (label) rows.push({ id, label, group: onTablet ? 'tablet' : 'pen', learnable: onTablet, hint: 'Am gezeigten Modell nicht vorhanden; die Belegung gilt weiter' })
    }
    return rows
  }, [model, pen, profile])

  const actionOf = useCallback((control: string) => resolveControlAction(shared, bindings, model.id, control), [bindings, model.id, shared])
  const triggerOf = (control: string): PenTrigger | undefined => profile.triggers[control]

  const labels = useMemo<StageLabel[]>(() => controls.filter((row) => !row.id.startsWith('pen-barrel-')).flatMap((row) => {
    const action = actionOf(row.id)
    const trigger = profile.triggers[row.id]
    const focus = row.id === selected || row.id === hovered
    if (action === 'none' && !trigger && !focus) return []
    return [{ control: row.id, title: row.label, action: action === 'none' ? '' : penActionLabel(action, paletteLabels) }]
  }), [actionOf, controls, hovered, paletteLabels, profile, selected])

  const save = (next: PenBindings, nextShared?: Record<string, string>) => {
    onChange({ ...settings, penBindings: next, ...(nextShared ? { tabletButtons: nextShared as AppSettings['tabletButtons'] } : {}) })
  }
  const withProfile = (mutate: (profile: PenProfile) => void) => {
    const next: PenBindings = { ...bindings, profiles: { ...bindings.profiles } }
    const copy: PenProfile = { ...profile }
    copy.actions = { ...copy.actions }
    copy.triggers = { ...copy.triggers }
    mutate(copy)
    next.profiles[model.id] = copy
    return next
  }

  const setAction = (control: string, action: string) => {
    if (CORE_CONTROLS.has(control) && scopeAll) {
      const next = withProfile((p) => { delete p.actions[control] })
      save(next, { ...shared, [control]: action })
    } else {
      save(withProfile((p) => { p.actions[control] = action }))
    }
  }

  const resetControl = (control: string) => {
    const next = withProfile((p) => { delete p.actions[control]; delete p.triggers[control] })
    save(next, CORE_CONTROLS.has(control) ? { ...shared, [control]: DEFAULT_TABLET_BUTTON_ACTIONS[control as keyof typeof DEFAULT_TABLET_BUTTON_ACTIONS] } : undefined)
  }

  const chooseDevice = (device: string) => { setSelected(null); setHovered(null); setLearning(null); save({ ...bindings, device }) }
  const choosePen = (penId: string) => save(withProfile((p) => { p.pen = penId }))

  // Learn mode.
  useEffect(() => {
    if (!learning) return undefined
    const control = learning
    return beginPenLearn((trigger) => {
      setLearning(null)
      const next = withProfile((p) => {
        p.triggers[control] = trigger
        if (!p.actions[control]) p.actions[control] = 'none'
      })
      save(next)
    }, () => setLearning(null))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [learning])

  const select = useCallback((control: string | null) => { setSelected(control); setQuery(''); setLearning(null) }, [])
  const selectedRow = controls.find((row) => row.id === selected) ?? null
  const currentAction = selectedRow ? actionOf(selectedRow.id) : 'none'
  const selectedTrigger = selectedRow ? triggerOf(selectedRow.id) : undefined
  const duplicates = useMemo(() => {
    if (!selectedTrigger) return false
    const key = JSON.stringify(selectedTrigger)
    return Object.entries(profile.triggers).some(([id, trigger]) => id !== selected && JSON.stringify(trigger) === key)
  }, [profile, selected, selectedTrigger])

  const filtered = useMemo(() => {
    const terms = query.trim().toLocaleLowerCase('de').split(/\s+/).filter(Boolean)
    const match = (text: string) => terms.every((term) => text.includes(term))
    const builtIn = PEN_ACTIONS.filter((action) => match(`${action.label} ${action.keywords ?? ''} ${action.group}`.toLocaleLowerCase('de')))
    const palette = paletteEntries.filter((entry) => match(`${entry.label} ${entry.group ?? ''}`.toLocaleLowerCase('de')))
    return { builtIn, palette }
  }, [paletteEntries, query])

  const detectedModel = tabletModelById(detected.model)
  const brands = useMemo(() => [...new Set(TABLET_MODELS.map(brandOf))], [])
  const penBrands = useMemo(() => [...new Set(PEN_MODELS.map(brandOf))], [])

  const renderAction = (id: string, label: string, iconName: string, note?: string) => (
    <button
      key={id}
      type="button"
      role="option"
      aria-selected={currentAction === id}
      className={`pen-action ${currentAction === id ? 'is-current' : ''}`}
      data-action={id}
      onClick={() => selectedRow && setAction(selectedRow.id, id)}
    >
      {actionIcon(iconName)}
      <span>{label}</span>
      {note && <small>{note}</small>}
    </button>
  )

  return (
    <div className="modal-backdrop pen-dialog-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget && !learning) onClose() }}>
      <div className="pen-dialog" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="pen-dialog-title" data-renderer={renderer}>
        <header className="pen-dialog-header">
          <div>
            <h2 id="pen-dialog-title">Stift- und Tablett-Tasten</h2>
            <p>Dreh das Modell, klick eine Taste an und wähle, was sie tun soll.</p>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Schließen" title="Schließen"><X size={18} aria-hidden="true" /></button>
        </header>
        <div className="pen-dialog-bar">
          <label>
            <span>Tablett</span>
            <select value={bindings.device} onChange={(event) => chooseDevice(event.target.value)} data-testid="pen-device">
              <option value="auto">{detectedModel ? `Automatisch erkannt: ${detectedModel.brand} ${detectedModel.name}` : detecting ? 'Automatisch (suche …)' : 'Automatisch (nichts erkannt)'}</option>
              {brands.map((brand) => (
                <optgroup key={brand} label={brand}>
                  {TABLET_MODELS.filter((item) => item.brand === brand).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <label>
            <span>Stift</span>
            <select value={pen.id} onChange={(event) => choosePen(event.target.value)} data-testid="pen-model">
              {penBrands.map((brand) => (
                <optgroup key={brand} label={brand}>
                  {PEN_MODELS.filter((item) => item.brand === brand).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          {window.fanotes?.tabletDetect && (
            <button type="button" className="secondary-button pen-detect" onClick={() => { setDetecting(true); void detectConnectedTablet().finally(() => setDetecting(false)) }} disabled={detecting}>
              <Radar size={14} aria-hidden="true" /> Tablett suchen
            </button>
          )}
          <span className="pen-dialog-model">{model.brand} {model.name}</span>
        </div>
        <div className="pen-dialog-body">
          <TabletStage
            model={model}
            pen={pen}
            labels={labels}
            selected={selected}
            hovered={hovered}
            onSelect={select}
            onHover={setHovered}
            forceFlat={forceFlat}
            onRendererState={setRenderer}
          />
          <aside className="pen-side" aria-label="Tasten und Aktionen">
            <div className="pen-side-list" role="list" key={model.id}>
              {(['pen', 'tablet'] as const).map((group) => {
                const rows = controls.filter((row) => row.group === group)
                if (!rows.length) return null
                return (
                  <section key={group} role="listitem">
                    <h3>{group === 'pen' ? 'Stift' : model.keys.length || model.rings.length ? 'Tablett' : 'Tablett (ohne eigene Tasten)'}</h3>
                    {rows.map((row) => {
                      const action = actionOf(row.id)
                      const trigger = triggerOf(row.id)
                      return (
                        <button
                          key={row.id}
                          type="button"
                          className={`pen-row ${selected === row.id ? 'is-selected' : ''} ${hovered === row.id ? 'is-hover' : ''}`}
                          data-control={row.id}
                          onClick={() => select(row.id)}
                          onPointerEnter={() => setHovered(row.id)}
                          onPointerLeave={() => setHovered(null)}
                        >
                          <span className="pen-row-name">{row.label}</span>
                          <span className="pen-row-action">{action === 'none' ? 'Keine Aktion' : penActionLabel(action, paletteLabels)}</span>
                          {row.learnable && <span className="pen-row-trigger">{trigger ? triggerLabel(trigger) : 'nicht angelernt'}</span>}
                        </button>
                      )
                    })}
                    {group === 'tablet' && !model.keys.length && !model.rings.length && <p className="pen-side-note">Dieses Gerät hat keine eigenen Tasten. Wähle ein anderes Tablett, wenn deine Tasten fehlen.</p>}
                  </section>
                )
              })}
            </div>
            <div className="pen-editor" data-testid="pen-editor">
              {!selectedRow && <p className="pen-side-note">Wähle links oder im Modell eine Taste.</p>}
              {selectedRow && (
                <>
                  <div className="pen-editor-head">
                    <strong>{selectedRow.label}</strong>
                    <button type="button" className="icon-button" onClick={() => resetControl(selectedRow.id)} title="Auf Standard zurücksetzen" aria-label="Auf Standard zurücksetzen"><RotateCcw size={15} aria-hidden="true" /></button>
                  </div>
                  {selectedRow.hint && <p className="pen-side-note">{selectedRow.hint}</p>}
                  {selectedRow.learnable && (
                    <div className="pen-learn">
                      <div className="pen-learn-state">
                        {selectedRow.id.startsWith('ring') || selectedRow.id.startsWith('dial') ? <Mouse size={15} aria-hidden="true" /> : <Keyboard size={15} aria-hidden="true" />}
                        <span>{learning === selectedRow.id ? 'Drücke jetzt die Taste am Tablett oder drehe den Ring …' : selectedTrigger ? triggerLabel(selectedTrigger) : 'Noch nicht angelernt'}</span>
                      </div>
                      <div className="pen-learn-actions">
                        <button type="button" className="secondary-button" data-testid="pen-learn" onClick={() => setLearning(learning === selectedRow.id ? null : selectedRow.id)}>
                          {learning === selectedRow.id ? 'Abbrechen' : selectedTrigger ? 'Neu anlernen' : 'Anlernen'}
                        </button>
                        {selectedTrigger && <button type="button" className="secondary-button" onClick={() => save(withProfile((p) => { delete p.triggers[selectedRow.id] }))}>Vergessen</button>}
                      </div>
                      <p className="pen-side-note">Der Treiber sendet die Taste als Tastenkürzel oder als Scrollen. Nur was du anlernst, wird abgefangen; Esc bricht ab.</p>
                      {duplicates && <p className="pen-warning">Dieselbe Eingabe ist schon einer anderen Taste zugeordnet; nur die erste greift.</p>}
                    </div>
                  )}
                  {CORE_CONTROLS.has(selectedRow.id) && (
                    <label className="pen-scope">
                      <input type="checkbox" checked={scopeAll} onChange={(event) => setScopeAll(event.target.checked)} />
                      <span>Für alle Tabletts und Stifte übernehmen</span>
                    </label>
                  )}
                  <label className="pen-search">
                    <Search size={14} aria-hidden="true" />
                    <input type="search" value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Aktion suchen …" aria-label="Aktion suchen" data-autofocus data-testid="pen-action-search" />
                  </label>
                  <div className="pen-actions" role="listbox" aria-label="Aktionen">
                    {PEN_ACTION_GROUPS.filter((group) => group.id !== 'palette').map((group) => {
                      const items = filtered.builtIn.filter((action) => action.group === group.id)
                      if (!items.length) return null
                      return (
                        <div key={group.id} role="group" aria-label={group.label}>
                          <h4>{group.label}</h4>
                          {items.map((action) => renderAction(action.id, action.label, action.icon, undefined))}
                        </div>
                      )
                    })}
                    {filtered.palette.length > 0 && (
                      <div role="group" aria-label="Befehlspalette">
                        <h4>Befehlspalette</h4>
                        {filtered.palette.slice(0, query ? 60 : 12).map((entry) => renderAction(`${PALETTE_ACTION_PREFIX}${entry.id}`, entry.label, 'Command', entry.group))}
                        {!query && filtered.palette.length > 12 && <p className="pen-side-note">Tippe oben, um alle Befehle zu durchsuchen.</p>}
                      </div>
                    )}
                    {!filtered.builtIn.length && !filtered.palette.length && <p className="pen-side-note">Keine passende Aktion.</p>}
                  </div>
                  {currentAction.startsWith(PALETTE_ACTION_PREFIX) && !paletteLabels.has(currentAction.slice(PALETTE_ACTION_PREFIX.length)) && <p className="pen-warning">Dieser Befehl ist gerade nicht verfügbar.</p>}
                  {penActionById(currentAction)?.board && <p className="pen-side-note">Wirkt, solange eine Handschrift-Seite offen ist.</p>}
                </>
              )}
            </div>
          </aside>
        </div>
        <footer className="pen-dialog-foot">
          <span>Ziehen dreht · Scrollen zoomt · Klick wählt eine Taste</span>
          <span>Die Tastenanordnung ist eine Näherung; Treiber-Tasten lernst du an.</span>
        </footer>
      </div>
    </div>
  )
}
