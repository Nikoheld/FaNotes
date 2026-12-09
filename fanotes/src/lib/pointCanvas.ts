/**
 * Point canvas ("Punkte") in the figure library.
 *
 * The user taps dots on a small grid. Each tap connects a line from the last
 * dot. The drawing is placed on the page as ordinary ink lines, so it can be
 * selected, moved, recoloured and erased like anything else that was drawn.
 */

export type PointGridKind = 'square' | 'iso'

/** A dot on the grid. `col` and `row` are indices, not coordinates. */
export type GridDot = { col: number; row: number }

/** Dots connected one after the other. A closed path ends on its first dot again. */
export type PointPath = GridDot[]

export type PointDrawing = {
  grid: PointGridKind
  /** Gaps between dots along one side. The grid has `cells + 1` dots per row. */
  cells: number
  paths: PointPath[]
}

export const POINT_GRID_CELLS_MIN = 4
export const POINT_GRID_CELLS_MAX = 12
export const POINT_GRID_CELLS_DEFAULT = 8

export const clampPointGridCells = (value: unknown) => {
  const number = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(number)) return POINT_GRID_CELLS_DEFAULT
  return Math.round(Math.min(POINT_GRID_CELLS_MAX, Math.max(POINT_GRID_CELLS_MIN, number)))
}

export const emptyPointDrawing = (grid: PointGridKind = 'square', cells = POINT_GRID_CELLS_DEFAULT): PointDrawing => ({
  grid,
  cells: clampPointGridCells(cells),
  paths: [],
})

const ROW_STEP_ISO = Math.sqrt(3) / 2

/** Rows in the grid. An isometric grid needs more rows to fill a square. */
export const pointGridRows = (grid: PointGridKind, cells: number) => (
  grid === 'iso' ? Math.floor(cells / ROW_STEP_ISO) : cells
)

/**
 * Dot position in grid units (one unit = gap between neighbouring dots).
 * Isometric rows are shifted by half a gap on every other row, so three
 * neighbouring dots form an equilateral triangle.
 */
export const dotPosition = (grid: PointGridKind, dot: GridDot) => (
  grid === 'iso'
    ? { x: dot.col + (dot.row % 2 ? 0.5 : 0), y: dot.row * ROW_STEP_ISO }
    : { x: dot.col, y: dot.row }
)

/** All dots, row by row. An isometric shifted row has one dot fewer so it stays inside the square. */
export const gridDots = (grid: PointGridKind, cells: number): GridDot[] => {
  const dots: GridDot[] = []
  const rows = pointGridRows(grid, cells)
  for (let row = 0; row <= rows; row += 1) {
    const last = grid === 'iso' && row % 2 ? cells - 1 : cells
    for (let col = 0; col <= last; col += 1) dots.push({ col, row })
  }
  return dots
}

export const sameDot = (a: GridDot | undefined, b: GridDot | undefined) => (
  Boolean(a && b && a.col === b.col && a.row === b.row)
)

const isOnGrid = (grid: PointGridKind, cells: number, dot: GridDot) => {
  if (!Number.isInteger(dot.col) || !Number.isInteger(dot.row) || dot.col < 0 || dot.row < 0) return false
  if (dot.row > pointGridRows(grid, cells)) return false
  return dot.col <= (grid === 'iso' && dot.row % 2 ? cells - 1 : cells)
}

/** Whether the next tap continues the last path. A closed path or a lifted pen starts a new one. */
export type PointPenState = { lifted: boolean }

const pathIsClosed = (path: PointPath) => path.length >= 3 && sameDot(path[0], path[path.length - 1])

/**
 * One tap on a dot.
 * - Tapping the last dot again lifts the pen, so the next tap starts a new line.
 * - Tapping the first dot of the current line closes it (a polygon) and lifts the pen.
 * - Otherwise the dot is connected from the last one.
 */
export const tapDot = (drawing: PointDrawing, pen: PointPenState, dot: GridDot): { drawing: PointDrawing; pen: PointPenState } => {
  if (!isOnGrid(drawing.grid, drawing.cells, dot)) return { drawing, pen }
  const paths = drawing.paths.map((path) => path.slice())
  const current = paths[paths.length - 1]
  if (!current || pen.lifted || pathIsClosed(current)) {
    paths.push([{ ...dot }])
    return { drawing: { ...drawing, paths }, pen: { lifted: false } }
  }
  const last = current[current.length - 1]
  if (sameDot(last, dot)) {
    // A single dot on its own is not a line: drop it instead of keeping a stray point.
    if (current.length === 1) paths.pop()
    return { drawing: { ...drawing, paths }, pen: { lifted: true } }
  }
  current.push({ ...dot })
  const closed = current.length >= 3 && sameDot(current[0], dot)
  return { drawing: { ...drawing, paths }, pen: { lifted: closed } }
}

/** Takes back the last dot. A line that loses its last segment is removed. */
export const undoDot = (drawing: PointDrawing): { drawing: PointDrawing; pen: PointPenState } => {
  const paths = drawing.paths.map((path) => path.slice())
  const current = paths[paths.length - 1]
  if (!current) return { drawing, pen: { lifted: true } }
  current.pop()
  if (current.length <= 1) paths.pop()
  return { drawing: { ...drawing, paths }, pen: { lifted: paths.length === 0 || current.length <= 1 } }
}

/** The dot a new segment would start from, or null when the next tap starts a new line. */
export const activeDot = (drawing: PointDrawing, pen: PointPenState): GridDot | null => {
  const current = drawing.paths[drawing.paths.length - 1]
  if (!current || pen.lifted || pathIsClosed(current)) return null
  return current[current.length - 1] ?? null
}

/** Only paths with at least one segment draw anything. */
export const drawnPaths = (drawing: PointDrawing) => drawing.paths.filter((path) => path.length >= 2)

export const pointDrawingIsEmpty = (drawing: PointDrawing) => drawnPaths(drawing).length === 0

/**
 * Changing the density keeps lines whose dots still fit. Called with another grid kind it returns an empty
 * drawing of that kind, because dot positions mean different places on a square and an iso grid; use
 * `switchPointGrid` to change the kind without losing the drawing.
 */
export const reshapePointDrawing = (drawing: PointDrawing, grid: PointGridKind, cells: number): PointDrawing => {
  const nextCells = clampPointGridCells(cells)
  if (grid !== drawing.grid) return emptyPointDrawing(grid, nextCells)
  const paths = drawing.paths.filter((path) => path.every((dot) => isOnGrid(grid, nextCells, dot)))
  return { grid, cells: nextCells, paths }
}

/**
 * Page polylines for the drawing, centred on `center`.
 * `size` is the width of the whole grid in page units, so a dot gap is the
 * same on the page as in the panel whatever part of the grid was used.
 * Every segment is sampled densely and every corner is kept exactly, so the
 * ink smoother does not round the corners off.
 */
export const pointDrawingPolylines = (
  drawing: PointDrawing,
  center: { x: number; y: number },
  size: number,
  sampleStep = 4,
): Array<Array<{ x: number; y: number }>> => {
  const paths = drawnPaths(drawing)
  if (!paths.length || !(size > 0)) return []
  const unit = size / Math.max(1, drawing.cells)
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const path of paths) {
    for (const dot of path) {
      const { x, y } = dotPosition(drawing.grid, dot)
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }
  const midX = (minX + maxX) / 2
  const midY = (minY + maxY) / 2
  const toPage = (dot: GridDot) => {
    const { x, y } = dotPosition(drawing.grid, dot)
    return { x: center.x + (x - midX) * unit, y: center.y + (y - midY) * unit }
  }
  const step = Math.max(0.5, sampleStep)
  return paths.map((path) => {
    const corners = path.map(toPage)
    const out = [corners[0]]
    for (let index = 1; index < corners.length; index += 1) {
      const a = corners[index - 1]
      const b = corners[index]
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / step))
      for (let s = 1; s <= steps; s += 1) {
        const t = s / steps
        out.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t })
      }
    }
    return out
  })
}

/** Number of segments, shown next to the actions. */
export const pointDrawingSegmentCount = (drawing: PointDrawing) => (
  drawnPaths(drawing).reduce((sum, path) => sum + path.length - 1, 0)
)

/** Unplaced drawings of the grid kinds that are not showing right now. */
export type PointDrawingStash = Partial<Record<PointGridKind, PointDrawing>>

/**
 * Applies a grid choice from the panel. Within one kind it behaves like `reshapePointDrawing`. Switching
 * the kind stashes the current drawing and shows the one stashed earlier for the new kind (exactly as it
 * was, including its density), or an empty drawing with `cells` when there is none. Nothing is discarded.
 */
export const switchPointGrid = (
  drawing: PointDrawing,
  stash: PointDrawingStash,
  grid: PointGridKind,
  cells: number,
): { drawing: PointDrawing; stash: PointDrawingStash } => {
  if (grid === drawing.grid) return { drawing: reshapePointDrawing(drawing, grid, cells), stash }
  const { [grid]: stored, ...rest } = stash
  return {
    drawing: stored ?? emptyPointDrawing(grid, clampPointGridCells(cells)),
    stash: { ...rest, [drawing.grid]: drawing },
  }
}
