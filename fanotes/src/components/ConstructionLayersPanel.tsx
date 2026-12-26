import { Eye, EyeOff, GripVertical, Lock, LockOpen, PencilRuler, Plus, Trash2, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { translateUiText } from '../i18n'
import { DEFAULT_CONSTRUCTION_LAYER_ID, MAX_CONSTRUCTION_LAYERS, type ConstructionLayer } from '../lib/constructionLayers'

type Props = {
  layers: readonly ConstructionLayer[]
  activeId: string
  /** Strokes per layer id. */
  counts: Readonly<Record<string, number>>
  /** The construction colour of the drafting settings: what a layer without its own colour shows. */
  defaultColor: string
  constructionMode: boolean
  onActive: (id: string) => void
  onVisible: (id: string, visible: boolean) => void
  onLocked: (id: string, locked: boolean) => void
  onColor: (id: string, color: string | null) => void
  onRename: (id: string, name: string) => void
  onAdd: () => void
  /** `moveTo` null deletes the strokes of the layer with it. */
  onDelete: (id: string, moveTo: string | null) => void
  onReorder: (id: string, toIndex: number) => void
  onShowAll: () => void
  onHideAll: () => void
  onToggleMode: () => void
  onClose: () => void
}

const SWATCHES = ['#9aa3b0', '#5b8def', '#d9822b', '#2f9e6f', '#c2417a']

/** The name a layer shows: its own, or the default for an unnamed one. */
export const layerLabel = (layer: ConstructionLayer, index: number) => (
  layer.name || `${translateUiText('Konstruktion')} ${layer.id === DEFAULT_CONSTRUCTION_LAYER_ID ? 1 : index + 1}`
)

/**
 * Layer list of the construction lines, like the layers of an image editor: eye, lock, colour, name; the radio
 * picks the layer new construction strokes go to. Compact on purpose: one row per layer.
 */
export function ConstructionLayersPanel(props: Props) {
  const { layers, activeId, counts, defaultColor } = props
  const [renaming, setRenaming] = useState<string | null>(null)
  const [colorFor, setColorFor] = useState<string | null>(null)
  const [deleting, setDeleting] = useState<{ id: string; moveTo: string } | null>(null)
  const [drag, setDrag] = useState<{ id: string; over: number } | null>(null)
  const listRef = useRef<HTMLUListElement | null>(null)
  const rootRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (renaming) setRenaming(null)
      else if (deleting) setDeleting(null)
      else props.onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })

  // Opened from the keyboard: the focus moves into the panel (it sits at the end of the page, far from the tool that
  // opened it) and returns to that tool when the panel closes. A pointer or pen opening leaves the focus alone: a
  // focused control would keep the pen from writing.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null
    const root = rootRef.current
    let byKeyboard = false
    try { byKeyboard = Boolean(opener?.matches(':focus-visible')) } catch { /* old engine */ }
    if (byKeyboard) root?.querySelector<HTMLElement>('input.lw-layer-radio:checked, input.lw-layer-radio')?.focus()
    return () => {
      const active = document.activeElement
      if (byKeyboard && opener?.isConnected && (!active || active === document.body || root?.contains(active))) opener.focus()
    }
  }, [])

  const indexAt = (clientY: number) => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[data-layer-row]') ?? [])
    let index = rows.length - 1
    for (let i = 0; i < rows.length; i += 1) {
      const box = rows[i].getBoundingClientRect()
      if (clientY < box.top + box.height / 2) { index = i; break }
    }
    return Math.max(0, index)
  }

  const startDrag = (event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.stopPropagation()
    const target = event.currentTarget
    target.setPointerCapture?.(event.pointerId)
    setDrag({ id, over: layers.findIndex((layer) => layer.id === id) })
  }
  const moveDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (drag) setDrag({ ...drag, over: indexAt(event.clientY) })
  }
  const endDrag = (event: ReactPointerEvent<HTMLElement>) => {
    if (!drag) return
    event.currentTarget.releasePointerCapture?.(event.pointerId)
    const from = layers.findIndex((layer) => layer.id === drag.id)
    if (from >= 0 && drag.over !== from) props.onReorder(drag.id, drag.over)
    setDrag(null)
  }
  const gripKey = (event: KeyboardEvent<HTMLElement>, id: string, index: number) => {
    if (event.key === 'ArrowUp' && index > 0) { event.preventDefault(); props.onReorder(id, index - 1) }
    if (event.key === 'ArrowDown' && index < layers.length - 1) { event.preventDefault(); props.onReorder(id, index + 1) }
  }

  const askDelete = (layer: ConstructionLayer) => {
    if (layers.length < 2) return
    if (!(counts[layer.id] > 0)) { props.onDelete(layer.id, null); return }
    const other = layers.find((candidate) => candidate.id !== layer.id)
    setDeleting({ id: layer.id, moveTo: other?.id ?? '' })
  }
  const deletingLayer = deleting ? layers.find((layer) => layer.id === deleting.id) : null
  const deletingIndex = deletingLayer ? layers.indexOf(deletingLayer) : -1

  return (
    <aside
      ref={rootRef}
      className="lw-layers-panel"
      aria-label="Konstruktionsebenen"
      data-construction-layers="panel"
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
    >
      <style>{LAYERS_PANEL_CSS}</style>
      <header className="lw-layers-head">
        <PencilRuler size={15} aria-hidden="true" />
        <strong>Konstruktionsebenen</strong>
        <button type="button" className="lw-layers-icon" aria-label="Alle anzeigen" title="Alle Ebenen anzeigen" onClick={props.onShowAll}><Eye size={14} /></button>
        <button type="button" className="lw-layers-icon" aria-label="Alle ausblenden" title="Alle Ebenen ausblenden" onClick={props.onHideAll}><EyeOff size={14} /></button>
        <button type="button" className="lw-layers-icon" aria-label="Schließen" onClick={props.onClose}><X size={14} /></button>
      </header>
      <ul ref={listRef} className="lw-layers-list" role="radiogroup" aria-label="Aktive Ebene">
        {layers.map((layer, index) => {
          const color = layer.color ?? defaultColor
          const label = layerLabel(layer, index)
          const count = counts[layer.id] ?? 0
          return (
            <li
              key={layer.id}
              data-layer-row={layer.id}
              className={`lw-layer-row${layer.id === activeId ? ' is-active' : ''}${layer.visible ? '' : ' is-hidden'}${drag?.id === layer.id ? ' is-dragging' : ''}${drag && drag.over === index && drag.id !== layer.id ? ' is-drop' : ''}`}
            >
              <span
                className="lw-layer-grip"
                role="button"
                tabIndex={0}
                aria-label="Ebene verschieben (Pfeil hoch oder runter)"
                title="Ziehen zum Sortieren"
                onPointerDown={(event) => startDrag(event, layer.id)}
                onPointerMove={moveDrag}
                onPointerUp={endDrag}
                onPointerCancel={() => setDrag(null)}
                onKeyDown={(event) => gripKey(event, layer.id, index)}
              ><GripVertical size={13} /></span>
              <button
                type="button"
                className="lw-layers-icon"
                aria-pressed={layer.visible}
                aria-label={layer.visible ? 'Ebene ausblenden' : 'Ebene anzeigen'}
                title={layer.visible ? 'Ausblenden' : 'Anzeigen'}
                data-layer-eye={layer.id}
                onClick={() => props.onVisible(layer.id, !layer.visible)}
              >{layer.visible ? <Eye size={14} /> : <EyeOff size={14} />}</button>
              <button
                type="button"
                className={`lw-layers-icon${layer.locked ? ' is-on' : ''}`}
                aria-pressed={layer.locked}
                aria-label={layer.locked ? 'Ebene entsperren' : 'Ebene sperren'}
                title={layer.locked ? 'Gesperrt: nicht radierbar, nicht auswählbar' : 'Sperren: nicht radierbar, nicht auswählbar'}
                data-layer-lock={layer.id}
                onClick={() => props.onLocked(layer.id, !layer.locked)}
              >{layer.locked ? <Lock size={14} /> : <LockOpen size={14} />}</button>
              <button
                type="button"
                className="lw-layer-swatch"
                style={{ background: color }}
                aria-label="Farbe der Ebene"
                title="Farbe der Ebene"
                aria-expanded={colorFor === layer.id}
                onClick={() => setColorFor(colorFor === layer.id ? null : layer.id)}
              />
              {renaming === layer.id
                ? <input
                  className="lw-layer-name-input"
                  autoFocus
                  defaultValue={layer.name || label}
                  maxLength={60}
                  aria-label="Name der Ebene"
                  onFocus={(event) => event.currentTarget.select()}
                  onBlur={(event) => { props.onRename(layer.id, event.currentTarget.value); setRenaming(null) }}
                  onKeyDown={(event) => {
                    event.stopPropagation()
                    if (event.key === 'Enter') event.currentTarget.blur()
                    if (event.key === 'Escape') { event.currentTarget.value = layer.name || label; setRenaming(null) }
                  }}
                />
                : <span
                  className="lw-layer-name"
                  title="Doppelklick zum Umbenennen"
                  onDoubleClick={() => setRenaming(layer.id)}
                  onClick={() => props.onActive(layer.id)}
                >
                  <span data-i18n-ignore>{label}</span>{count > 0 && <small>{count}</small>}
                </span>}
              <input
                type="radio"
                name="lw-active-layer"
                className="lw-layer-radio"
                checked={layer.id === activeId}
                aria-label="Ebene aktiv"
                title="Aktive Ebene: neue Konstruktionslinien landen hier"
                onChange={(event) => {
                  props.onActive(layer.id)
                  // A focused input would keep the pen from writing: the layer choice must not hold the focus.
                  event.currentTarget.blur()
                }}
              />
              <button type="button" className="lw-layers-icon lw-layers-rename" aria-label="Ebene umbenennen" title="Umbenennen" onClick={() => setRenaming(layer.id)}>Aa</button>
              <button type="button" className="lw-layers-icon" aria-label="Ebene löschen" title="Ebene löschen" disabled={layers.length < 2} onClick={() => askDelete(layer)}><Trash2 size={14} /></button>
              {colorFor === layer.id && (
                <div className="lw-layer-colors" role="group" aria-label="Farbe der Ebene">
                  {SWATCHES.map((swatch) => (
                    <button key={swatch} type="button" className={`lw-construction-swatch${(layer.color ?? defaultColor) === swatch ? ' is-active' : ''}`} style={{ background: swatch }} aria-label="Farbe wählen" onClick={() => props.onColor(layer.id, swatch)} />
                  ))}
                  <input type="color" aria-label="Eigene Farbe" value={layer.color ?? defaultColor} onChange={(event) => props.onColor(layer.id, event.target.value)} />
                  <button type="button" className="lw-layers-text" disabled={!layer.color} onClick={() => props.onColor(layer.id, null)}>Standard</button>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {deletingLayer && deleting && (
        <div className="lw-layers-confirm" role="alertdialog" aria-label="Ebene löschen">
          <p data-i18n-ignore><strong>{layerLabel(deletingLayer, deletingIndex)}</strong></p>
          <p><span>Striche auf dieser Ebene:</span> <b>{counts[deletingLayer.id]}</b></p>
          <label>
            <span>Verschieben nach</span>
            <select value={deleting.moveTo} onChange={(event) => setDeleting({ ...deleting, moveTo: event.target.value })}>
              {layers.filter((layer) => layer.id !== deletingLayer.id).map((layer) => <option key={layer.id} value={layer.id} data-i18n-ignore>{layerLabel(layer, layers.indexOf(layer))}</option>)}
            </select>
          </label>
          <div className="lw-layers-confirm-actions">
            <button type="button" data-layer-delete="move" onClick={() => { props.onDelete(deletingLayer.id, deleting.moveTo); setDeleting(null) }}>Verschieben und löschen</button>
            <button type="button" className="lw-danger" data-layer-delete="strokes" onClick={() => { props.onDelete(deletingLayer.id, null); setDeleting(null) }}>Mit Strichen löschen</button>
            <button type="button" onClick={() => setDeleting(null)}>Abbrechen</button>
          </div>
        </div>
      )}
      <footer className="lw-layers-foot">
        <button type="button" className="lw-layers-text" data-layer-add disabled={layers.length >= MAX_CONSTRUCTION_LAYERS} onClick={props.onAdd}><Plus size={13} /> Ebene</button>
        <button type="button" className={`lw-layers-text${props.constructionMode ? ' is-on' : ''}`} aria-pressed={props.constructionMode} onClick={props.onToggleMode} title="Konstruktionsmodus: Alles, was du mit dem Stift zeichnest, landet auf der aktiven Ebene"><PencilRuler size={13} /> Konstruktionsmodus</button>
      </footer>
    </aside>
  )
}

export const LAYERS_PANEL_CSS = `
.lw-layers-panel{position:fixed;top:108px;right:12px;z-index:var(--layer-local-panel);width:292px;max-width:calc(100vw - 24px);max-height:min(70vh,520px);overflow:auto;background:var(--panel-strong,var(--panel));color:var(--text);border:1px solid var(--border-strong);border-radius:var(--radius-card);box-shadow:var(--shadow);padding:6px;font-size:12.5px}
.lw-layers-head,.lw-layers-foot{display:flex;align-items:center;gap:4px;padding:2px 2px 4px}
.lw-layers-head strong{flex:1;font-weight:600}
.lw-layers-foot{padding:6px 2px 2px;justify-content:space-between}
.lw-layers-icon,.lw-layers-text{display:inline-flex;align-items:center;justify-content:center;gap:4px;min-width:26px;height:26px;border:0;border-radius:var(--radius-sm);background:transparent;color:var(--text-muted);cursor:pointer;padding:0 4px;font:inherit;font-size:12px}
.lw-layers-text{padding:0 8px;color:var(--text)}
.lw-layers-icon:hover,.lw-layers-text:hover:not(:disabled){background:var(--border)}
.lw-layers-icon.is-on,.lw-layers-text.is-on{color:var(--accent);background:color-mix(in srgb,var(--accent) 14%,transparent)}
.lw-layers-icon:disabled,.lw-layers-text:disabled{opacity:.4;cursor:default}
.lw-layers-rename{font-size:10.5px;font-weight:600}
.lw-layers-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:2px}
.lw-layer-row{display:flex;flex-wrap:wrap;align-items:center;gap:2px;padding:1px 2px;border-radius:var(--radius-md);border:1px solid transparent}
.lw-layer-row.is-active{background:color-mix(in srgb,var(--accent) 10%,transparent);border-color:color-mix(in srgb,var(--accent) 40%,transparent)}
.lw-layer-row.is-hidden .lw-layer-name{opacity:.5}
.lw-layer-row.is-dragging{opacity:.6}
.lw-layer-row.is-drop{box-shadow:0 -2px 0 var(--accent)}
.lw-layer-grip{display:inline-flex;align-items:center;cursor:grab;color:var(--text-muted);touch-action:none;padding:4px 1px}
.lw-layer-swatch{width:16px;height:16px;border-radius:50%;border:1.5px solid var(--border-strong);padding:0;cursor:pointer;flex:none}
.lw-layer-name{flex:1;min-width:0;display:flex;align-items:center;gap:5px;padding:3px 4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}
.lw-layer-name small{color:var(--text-muted);font-size:10.5px}
.lw-layer-name-input{flex:1;min-width:0;height:24px;border:1px solid var(--accent);border-radius:var(--radius-sm);background:var(--panel);color:var(--text);font:inherit;padding:0 4px}
.lw-layer-radio{margin:0 3px;accent-color:var(--accent)}
.lw-layer-colors{flex-basis:100%;display:flex;align-items:center;gap:5px;padding:3px 4px 4px 24px}
.lw-layer-colors input[type=color]{width:26px;height:22px;padding:0;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:none;cursor:pointer}
.lw-layers-confirm{margin-top:6px;padding:6px;border:1px solid var(--border-strong);border-radius:var(--radius-md);display:flex;flex-direction:column;gap:5px}
.lw-layers-confirm p{margin:0}
.lw-layers-confirm label{display:flex;align-items:center;gap:6px}
.lw-layers-confirm select{flex:1;min-width:0;background:var(--panel);color:var(--text);border:1px solid var(--border-strong);border-radius:var(--radius-sm);height:24px}
.lw-layers-confirm-actions{display:flex;flex-wrap:wrap;gap:4px}
.lw-layers-confirm-actions button{border:1px solid var(--border-strong);background:var(--panel);color:var(--text);border-radius:var(--radius-sm);height:26px;padding:0 8px;cursor:pointer;font:inherit;font-size:12px}
.lw-layers-confirm-actions .lw-danger{color:#c0392b}
`
