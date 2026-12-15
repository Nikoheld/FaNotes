/**
 * Fill tool core: find the area around a tap that ink fully encloses and turn
 * it into one closed outline. Pure and canvas-free, so Node checks and the
 * Android port (`ch.fasrv.fanotes.ink.InkFill`) run the same steps.
 *
 * Input is a barrier mask in raster cells (1 = ink). Steps:
 * 1. Close small gaps: every cell within `gapRadius` of ink counts as wall,
 *    so a hand-drawn shape with a hairline opening still fills.
 * 2. Flood the free cells from the tap (4-connected). Touching the raster
 *    border means the area is open: nothing is filled.
 * 3. Claim the non-ink cells left in the gap band (all the way into a narrow
 *    tip), then tuck up to `tuckRadius` cells under the ink, never past its
 *    middle line, so no paper seam shows between the fill and its outline and
 *    nothing shows beyond the outline. Fills paint under the ink.
 * 4. Trace every boundary (outer edge and holes) along cell edges, drop
 *    collinear corners, simplify, and join all rings into one point list
 *    with zero-width bridges. Paint it with the even-odd rule.
 */

export type FillPoint = { x: number; y: number }

export type FillOptions = {
  /** Cells around ink that count as wall while flooding. */
  gapRadius?: number
  /** Extra cells the final area reaches under the ink. */
  tuckRadius?: number
  /** Douglas-Peucker tolerance in cells. */
  simplify?: number
  /** Upper bound for the output point count; the tolerance grows to meet it. */
  maxPoints?: number
}

export type FillResult =
  | { kind: 'filled'; points: FillPoint[]; rings: number; area: number; bounds: { x0: number; y0: number; x1: number; y1: number } }
  | { kind: 'open' }
  | { kind: 'on-ink' }
  | { kind: 'outside' }

const FAR = 0x3fffffff

/**
 * Chamfer (3-4) distance to the nearest set cell, in thirds of a cell.
 * Close to Euclidean (within ~8%), two linear passes.
 */
export const chamferDistance = (mask: Uint8Array, width: number, height: number) => {
  const dist = new Int32Array(width * height)
  for (let index = 0; index < dist.length; index += 1) dist[index] = mask[index] ? 0 : FAR
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x
      let d = dist[i]
      if (d === 0) continue
      if (x > 0) d = Math.min(d, dist[i - 1] + 3)
      if (y > 0) {
        d = Math.min(d, dist[i - width] + 3)
        if (x > 0) d = Math.min(d, dist[i - width - 1] + 4)
        if (x < width - 1) d = Math.min(d, dist[i - width + 1] + 4)
      }
      dist[i] = d
    }
  }
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = width - 1; x >= 0; x -= 1) {
      const i = y * width + x
      let d = dist[i]
      if (d === 0) continue
      if (x < width - 1) d = Math.min(d, dist[i + 1] + 3)
      if (y < height - 1) {
        d = Math.min(d, dist[i + width] + 3)
        if (x < width - 1) d = Math.min(d, dist[i + width + 1] + 4)
        if (x > 0) d = Math.min(d, dist[i + width - 1] + 4)
      }
      dist[i] = d
    }
  }
  return dist
}

/** Nearest free cell to the seed within `radius` cells, or -1. */
const nearestFree = (wall: Uint8Array, width: number, height: number, sx: number, sy: number, radius: number) => {
  let best = -1
  let bestD = Infinity
  for (let dy = -radius; dy <= radius; dy += 1) {
    const y = sy + dy
    if (y < 0 || y >= height) continue
    for (let dx = -radius; dx <= radius; dx += 1) {
      const x = sx + dx
      if (x < 0 || x >= width) continue
      const d = dx * dx + dy * dy
      if (d > radius * radius || d >= bestD) continue
      if (wall[y * width + x]) continue
      best = y * width + x
      bestD = d
    }
  }
  return best
}

/**
 * Directed cell-edge loops around `mask`. Vertices are cell corners
 * (x in 0..width, y in 0..height). The edge set is exact, so even-odd painting
 * of all loops reproduces the mask whatever way pinch corners are linked.
 */
export const traceMaskLoops = (mask: Uint8Array, width: number, height: number): FillPoint[][] => {
  const stride = width + 1
  const inside = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] === 1
  // next[v] holds up to two outgoing edges from corner v (pinch corners have two).
  const nextA = new Int32Array(stride * (height + 1)).fill(-1)
  const nextB = new Int32Array(stride * (height + 1)).fill(-1)
  let edges = 0
  const add = (from: number, to: number) => {
    if (nextA[from] === -1) nextA[from] = to
    else nextB[from] = to
    edges += 1
  }
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (!inside(x, y)) continue
      // Clockwise on screen (y down): region on the right of each edge.
      if (!inside(x, y - 1)) add(y * stride + x, y * stride + x + 1)
      if (!inside(x + 1, y)) add(y * stride + x + 1, (y + 1) * stride + x + 1)
      if (!inside(x, y + 1)) add((y + 1) * stride + x + 1, (y + 1) * stride + x)
      if (!inside(x - 1, y)) add((y + 1) * stride + x, y * stride + x)
    }
  }
  const loops: FillPoint[][] = []
  if (!edges) return loops
  for (let start = 0; start < nextA.length; start += 1) {
    while (nextA[start] !== -1) {
      const loop: FillPoint[] = []
      let v = start
      let guard = edges + 4
      do {
        loop.push({ x: v % stride, y: Math.floor(v / stride) })
        let to = nextA[v]
        if (nextB[v] !== -1) {
          to = nextB[v]
          nextB[v] = -1
        } else nextA[v] = -1
        v = to
        guard -= 1
      } while (v !== start && v !== -1 && guard > 0)
      // A pinch corner can close a loop early; the start keeps its other edge for the next pass.
      if (loop.length >= 4) loops.push(loop)
    }
  }
  return loops
}

/** Drops corners that sit on a straight run. */
const dropCollinear = (loop: readonly FillPoint[]) => {
  const out: FillPoint[] = []
  const n = loop.length
  for (let index = 0; index < n; index += 1) {
    const a = loop[(index - 1 + n) % n]
    const b = loop[index]
    const c = loop[(index + 1) % n]
    if ((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x) !== 0) out.push(b)
  }
  return out
}

const segmentDistance = (p: FillPoint, a: FillPoint, b: FillPoint) => {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const length = dx * dx + dy * dy
  if (!length) return Math.hypot(p.x - a.x, p.y - a.y)
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / length))
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy)
}

const simplifyOpen = (points: readonly FillPoint[], tolerance: number): FillPoint[] => {
  if (points.length < 3) return points.slice()
  const keep = new Uint8Array(points.length)
  keep[0] = 1
  keep[points.length - 1] = 1
  const stack: Array<[number, number]> = [[0, points.length - 1]]
  while (stack.length) {
    const [from, to] = stack.pop()!
    let worst = -1
    let worstD = tolerance
    for (let index = from + 1; index < to; index += 1) {
      const d = segmentDistance(points[index], points[from], points[to])
      if (d > worstD) { worst = index; worstD = d }
    }
    if (worst >= 0) {
      keep[worst] = 1
      stack.push([from, worst], [worst, to])
    }
  }
  return points.filter((_, index) => keep[index] === 1)
}

/** Closed-ring Douglas-Peucker: split at the corner farthest from the first. */
export const simplifyRing = (ring: readonly FillPoint[], tolerance: number): FillPoint[] => {
  if (ring.length <= 4 || tolerance <= 0) return ring.slice()
  let far = 0
  let farD = -1
  for (let index = 1; index < ring.length; index += 1) {
    const d = Math.hypot(ring[index].x - ring[0].x, ring[index].y - ring[0].y)
    if (d > farD) { far = index; farD = d }
  }
  const first = simplifyOpen(ring.slice(0, far + 1), tolerance)
  const second = simplifyOpen([...ring.slice(far), ring[0]], tolerance)
  const out = [...first, ...second.slice(1, -1)]
  return out.length >= 3 ? out : ring.slice()
}

export const ringArea = (ring: readonly FillPoint[]) => {
  let sum = 0
  for (let index = 0; index < ring.length; index += 1) {
    const a = ring[index]
    const b = ring[(index + 1) % ring.length]
    sum += a.x * b.y - b.x * a.y
  }
  return sum / 2
}

/**
 * All rings as one point list: ring 0, back to its start, then each other ring
 * from and back to ring 0's start. Each bridge runs twice in opposite
 * directions, so even-odd painting ignores it.
 */
export const joinRings = (rings: readonly (readonly FillPoint[])[]): FillPoint[] => {
  if (!rings.length) return []
  const anchor = rings[0][0]
  const out: FillPoint[] = [...rings[0], anchor]
  for (let index = 1; index < rings.length; index += 1) {
    const ring = rings[index]
    out.push(...ring, ring[0], anchor)
  }
  return out
}

/**
 * The enclosed area around (seedX, seedY) in a barrier raster.
 * Coordinates of the result are in cells; cell (x, y) spans x..x+1, y..y+1.
 */
export const findEnclosedFill = (
  barrier: Uint8Array,
  width: number,
  height: number,
  seedX: number,
  seedY: number,
  options: FillOptions = {},
): FillResult => {
  const gapRadius = Math.max(0, options.gapRadius ?? 3)
  const tuckRadius = Math.max(0, options.tuckRadius ?? 2)
  const sx = Math.floor(seedX)
  const sy = Math.floor(seedY)
  if (sx < 0 || sy < 0 || sx >= width || sy >= height) return { kind: 'outside' }
  const size = width * height
  const toInk = chamferDistance(barrier, width, height)
  const gapLimit = Math.round(gapRadius * 3)
  const wall = new Uint8Array(size)
  for (let index = 0; index < size; index += 1) wall[index] = toInk[index] <= gapLimit ? 1 : 0

  let seed = sy * width + sx
  if (barrier[seed]) return { kind: 'on-ink' }
  // A tap in a channel narrower than the gap band has no free cell around it: the flood then
  // runs through every non-ink cell (no gap closing) and must stay inside.
  let narrow = false
  if (wall[seed]) {
    const near = nearestFree(wall, width, height, sx, sy, Math.ceil(gapRadius) + 2)
    if (near < 0) narrow = true
    else seed = near
  }

  // 2. Flood.
  const region = new Uint8Array(size)
  const queue = new Int32Array(size)
  let head = 0
  let tail = 0
  region[seed] = 1
  queue[tail++] = seed
  const stop = narrow ? barrier : wall
  while (head < tail) {
    const i = queue[head++]
    const x = i % width
    const y = (i - x) / width
    if (x === 0 || y === 0 || x === width - 1 || y === height - 1) return { kind: 'open' }
    if (!region[i - 1] && !stop[i - 1]) { region[i - 1] = 1; queue[tail++] = i - 1 }
    if (!region[i + 1] && !stop[i + 1]) { region[i + 1] = 1; queue[tail++] = i + 1 }
    if (!region[i - width] && !stop[i - width]) { region[i - width] = 1; queue[tail++] = i - width }
    if (!region[i + width] && !stop[i + width]) { region[i + width] = 1; queue[tail++] = i + width }
  }

  // 3a. Claim the non-ink cells the flood could not enter: the band next to the ink, down to the
  // tip of a narrow wedge. Cells inside the area and cells of every other free region spread in
  // lock step, each through non-ink cells only. A cell goes to whoever reaches it first (ties to
  // the others), so a small gap lets the fill slip only about half way through it.
  const grown = region
  const owner = new Uint8Array(size) // 1 = this fill, 2 = anything else free
  head = 0
  tail = 0
  // Other free regions block the spread, except tiny ones: those are pockets at a sharp corner
  // beyond a narrow neck and belong to this fill (the spread below reaches them).
  const minOther = Math.PI * (gapRadius * 1.5) ** 2
  const part = new Int32Array(size)
  const stack = new Int32Array(size)
  for (let i0 = 0; i0 < size; i0 += 1) {
    if (wall[i0] || region[i0] || part[i0]) continue
    let count = 0
    let edge = false
    let top = 0
    part[i0] = 1
    stack[top++] = i0
    const first = tail
    while (top) {
      const j = stack[--top]
      queue[tail++] = j
      count += 1
      const x = j % width
      const y = (j - x) / width
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) edge = true
      if (x > 0 && !part[j - 1] && !wall[j - 1] && !region[j - 1]) { part[j - 1] = 1; stack[top++] = j - 1 }
      if (x < width - 1 && !part[j + 1] && !wall[j + 1] && !region[j + 1]) { part[j + 1] = 1; stack[top++] = j + 1 }
      if (y > 0 && !part[j - width] && !wall[j - width] && !region[j - width]) { part[j - width] = 1; stack[top++] = j - width }
      if (y < height - 1 && !part[j + width] && !wall[j + width] && !region[j + width]) { part[j + width] = 1; stack[top++] = j + width }
    }
    if (count < minOther && !edge) tail = first
    else for (let k = first; k < tail; k += 1) owner[queue[k]] = 2
  }
  for (let i = 0; i < size; i += 1) if (region[i]) { owner[i] = 1; queue[tail++] = i }
  while (head < tail) {
    const i = queue[head++]
    const x = i % width
    const label = owner[i]
    if (x > 0 && !owner[i - 1] && !barrier[i - 1]) { owner[i - 1] = label; if (label === 1) grown[i - 1] = 1; queue[tail++] = i - 1 }
    if (x < width - 1 && !owner[i + 1] && !barrier[i + 1]) { owner[i + 1] = label; if (label === 1) grown[i + 1] = 1; queue[tail++] = i + 1 }
    if (i >= width && !owner[i - width] && !barrier[i - width]) { owner[i - width] = label; if (label === 1) grown[i - width] = 1; queue[tail++] = i - width }
    if (i + width < size && !owner[i + width] && !barrier[i + width]) { owner[i + width] = label; if (label === 1) grown[i + width] = 1; queue[tail++] = i + width }
  }
  // 3b. Tuck under the ink, but only up to its middle line: the cell must be nearer to this
  // fill than to any non-ink cell outside it, so a thin border never shows fill beyond its edge.
  let final = grown
  if (tuckRadius > 0) {
    const toArea = chamferDistance(grown, width, height)
    const elsewhere = new Uint8Array(size)
    for (let i = 0; i < size; i += 1) elsewhere[i] = !barrier[i] && !grown[i] ? 1 : 0
    const toElsewhere = chamferDistance(elsewhere, width, height)
    const tuckLimit = Math.round(tuckRadius * 3)
    final = new Uint8Array(size)
    for (let i = 0; i < size; i += 1) final[i] = grown[i] || (toArea[i] <= tuckLimit && toArea[i] < toElsewhere[i]) ? 1 : 0
  }

  let area = 0
  let x0 = width
  let y0 = height
  let x1 = 0
  let y1 = 0
  for (let i = 0; i < size; i += 1) {
    if (!final[i]) continue
    area += 1
    const x = i % width
    const y = (i - x) / width
    if (x < x0) x0 = x
    if (y < y0) y0 = y
    if (x + 1 > x1) x1 = x + 1
    if (y + 1 > y1) y1 = y + 1
  }

  // 4. Trace, simplify, join.
  const loops = traceMaskLoops(final, width, height)
    .map(dropCollinear)
    .filter((loop) => loop.length >= 3 && Math.abs(ringArea(loop)) >= 2)
    .sort((a, b) => Math.abs(ringArea(b)) - Math.abs(ringArea(a)))
  const maxPoints = Math.max(32, options.maxPoints ?? 6000)
  let tolerance = Math.max(0, options.simplify ?? 0.6)
  let rings = loops.map((loop) => simplifyRing(loop, tolerance))
  let total = rings.reduce((sum, ring) => sum + ring.length + 2, 0)
  while (total > maxPoints && tolerance < 64) {
    tolerance *= 1.6
    rings = loops.map((loop) => simplifyRing(loop, tolerance))
    total = rings.reduce((sum, ring) => sum + ring.length + 2, 0)
  }
  rings = rings.filter((ring) => ring.length >= 3)
  if (!rings.length) return { kind: 'on-ink' }
  return { kind: 'filled', points: joinRings(rings), rings: rings.length, area, bounds: { x0, y0, x1, y1 } }
}

/**
 * Even-odd point test against a joined fill outline. Hit tests (eraser,
 * lasso) use it: a fill is hit anywhere inside, not only on its edge.
 */
export const pointInFill = (points: readonly FillPoint[], x: number, y: number) => {
  let inside = false
  for (let index = 0, prev = points.length - 1; index < points.length; prev = index, index += 1) {
    const a = points[index]
    const b = points[prev]
    if ((a.y > y) !== (b.y > y) && x < (b.x - a.x) * (y - a.y) / (b.y - a.y) + a.x) inside = !inside
  }
  return inside
}
