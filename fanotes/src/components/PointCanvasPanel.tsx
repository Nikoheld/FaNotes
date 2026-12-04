import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from 'react'
import { Trash2, Undo2 } from 'lucide-react'
import {
  POINT_GRID_CELLS_MAX,
  POINT_GRID_CELLS_MIN,
  activeDot,
  dotPosition,
  drawnPaths,
  gridDots,
  pointDrawingIsEmpty,
  pointGridRows,
  sameDot,
  type GridDot,
  type PointDrawing,
  type PointGridKind,
  type PointPenState,
} from '../lib/pointCanvas'

type Props = {
  drawing: PointDrawing
  pen: PointPenState
  /** Ink colour of the next placed drawing, so the preview matches the page. */
  color: string
  onTap: (dot: GridDot) => void
  onUndo: () => void
  onClear: () => void
  onLift: () => void
  onGrid: (grid: PointGridKind, cells: number) => void
  onInsert: () => void
}

const PAD = 0.5

/**
 * Dot grid in the figure library. Tapping dots connects them; the drawing is
 * placed on the page by tapping the page or with "Einfügen".
 */
export function PointCanvasPanel({ drawing, pen, color, onTap, onUndo, onClear, onLift, onGrid, onInsert }: Props) {
  const svgRef = useRef<SVGSVGElement | null>(null)
  const [hover, setHover] = useState<GridDot | null>(null)
  const [cursor, setCursor] = useState<GridDot | null>(null)
  const dots = useMemo(() => gridDots(drawing.grid, drawing.cells), [drawing.grid, drawing.cells])
  const rows = pointGridRows(drawing.grid, drawing.cells)
  const height = drawing.grid === 'iso' ? rows * Math.sqrt(3) / 2 : rows
  const viewBox = `${-PAD} ${-PAD} ${drawing.cells + PAD * 2} ${height + PAD * 2}`
  const from = activeDot(drawing, pen)
  const paths = drawnPaths(drawing)
  const empty = pointDrawingIsEmpty(drawing)
  const startDot = !pen.lifted ? drawing.paths[drawing.paths.length - 1]?.[0] : undefined
  const pos = (dot: GridDot) => dotPosition(drawing.grid, dot)
  const used = useMemo(() => {
    const set = new Set<string>()
    for (const path of drawing.paths) for (const dot of path) set.add(`${dot.col}:${dot.row}`)
    return set
  }, [drawing.paths])

  const dotAt = (event: PointerEvent<SVGSVGElement>): GridDot | null => {
    const svg = svgRef.current
    const matrix = svg?.getScreenCTM()
    if (!svg || !matrix) return null
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse())
    let best: GridDot | null = null
    let bestDistance = Infinity
    for (const dot of dots) {
      const { x, y } = pos(dot)
      const distance = Math.hypot(point.x - x, point.y - y)
      if (distance < bestDistance) {
        bestDistance = distance
        best = dot
      }
    }
    // A finger is wider than a dot: half a gap still counts as that dot.
    return bestDistance <= 0.5 ? best : null
  }

  const moveCursor = (dx: number, dy: number) => {
    const start = cursor ?? from ?? { col: Math.floor(drawing.cells / 2), row: Math.floor(rows / 2) }
    const row = Math.min(rows, Math.max(0, start.row + dy))
    const lastCol = drawing.grid === 'iso' && row % 2 ? drawing.cells - 1 : drawing.cells
    const col = Math.min(lastCol, Math.max(0, start.col + dx))
    setCursor({ col, row })
  }

  const onKeyDown = (event: KeyboardEvent<SVGSVGElement>) => {
    const moves: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }
    const move = moves[event.key]
    if (move) {
      event.preventDefault()
      event.stopPropagation()
      moveCursor(move[0], move[1])
      return
    }
    if ((event.key === 'Enter' || event.key === ' ') && cursor) {
      event.preventDefault()
      event.stopPropagation()
      onTap(cursor)
      return
    }
    if (event.key === 'Backspace') {
      event.preventDefault()
      event.stopPropagation()
      onUndo()
    }
  }

  const preview = hover ?? cursor
  const previewFrom = from && preview && !sameDot(from, preview) ? pos(from) : null
  const previewTo = previewFrom && preview ? pos(preview) : null

  return (
    <div className="lw-point-canvas">
      <div className="lw-point-canvas-options">
        <div className="lw-figure-groups" role="group" aria-label="Raster">
          <button type="button" className={drawing.grid === 'square' ? 'is-active' : ''} aria-pressed={drawing.grid === 'square'} onClick={() => onGrid('square', drawing.cells)}>Quadrat</button>
          <button type="button" className={drawing.grid === 'iso' ? 'is-active' : ''} aria-pressed={drawing.grid === 'iso'} onClick={() => onGrid('iso', drawing.cells)}>Isometrisch</button>
        </div>
        <label className="lw-point-canvas-density">
          <span>Punkte</span>
          <input
            type="range"
            aria-label="Punkte pro Reihe"
            min={POINT_GRID_CELLS_MIN}
            max={POINT_GRID_CELLS_MAX}
            step={1}
            value={drawing.cells}
            onChange={(event) => onGrid(drawing.grid, Number(event.target.value))}
          />
          <output>{drawing.cells + 1}</output>
        </label>
      </div>
      <svg
        ref={svgRef}
        className="lw-point-canvas-board"
        viewBox={viewBox}
        role="application"
        aria-label="Punkteraster: Punkte antippen, um sie zu verbinden"
        tabIndex={0}
        style={{ '--point-ink': color } as CSSProperties}
        onPointerMove={(event) => setHover(dotAt(event))}
        onPointerLeave={() => setHover(null)}
        onPointerDown={(event) => {
          event.stopPropagation()
          const dot = dotAt(event)
          if (!dot) return
          setCursor(null)
          onTap(dot)
        }}
        onKeyDown={onKeyDown}
        onBlur={() => setCursor(null)}
      >
        {paths.map((path, index) => (
          <polyline
            key={index}
            className="lw-point-canvas-line"
            points={path.map((dot) => { const { x, y } = pos(dot); return `${x},${y}` }).join(' ')}
          />
        ))}
        {previewFrom && previewTo && (
          <line className="lw-point-canvas-preview" x1={previewFrom.x} y1={previewFrom.y} x2={previewTo.x} y2={previewTo.y} />
        )}
        {dots.map((dot) => {
          const { x, y } = pos(dot)
          const key = `${dot.col}:${dot.row}`
          const classes = ['lw-point-canvas-dot']
          if (used.has(key)) classes.push('is-used')
          if (sameDot(dot, preview ?? undefined)) classes.push('is-hover')
          if (sameDot(dot, startDot) && from && !sameDot(startDot, from)) classes.push('is-start')
          return <circle key={key} className={classes.join(' ')} cx={x} cy={y} r={0.09} />
        })}
        {from && (() => { const { x, y } = pos(from); return <circle className="lw-point-canvas-current" cx={x} cy={y} r={0.2} /> })()}
      </svg>
      <p className="lw-point-canvas-hint">
        {from
          ? 'Nächsten Punkt antippen. Denselben Punkt nochmals antippen beendet die Linie.'
          : empty ? 'Punkt antippen, um eine Linie zu beginnen.' : 'Punkt antippen beginnt eine neue Linie. Zum Einfügen auf die Seite tippen.'}
      </p>
      <div className="lw-point-canvas-actions">
        <button type="button" className="lw-draw-icon" aria-label="Letzten Punkt entfernen" title="Letzten Punkt entfernen" disabled={!drawing.paths.length} onClick={onUndo}><Undo2 size={16} /></button>
        <button type="button" className="lw-draw-icon lw-danger" aria-label="Alle Linien löschen" title="Alle Linien löschen" disabled={!drawing.paths.length} onClick={onClear}><Trash2 size={16} /></button>
        <button type="button" className="lw-point-canvas-lift" disabled={!from} onClick={onLift}>Neue Linie</button>
        <button type="button" className="lw-primary-action lw-point-canvas-insert" disabled={empty} onClick={onInsert}>Auf Seite einfügen</button>
      </div>
    </div>
  )
}
