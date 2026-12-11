/**
 * What the detector looks at, whatever the page was read from (operator list, text, bitmap): thin horizontal and
 * vertical strokes in view points, and a coarse map of where the page is printed on.
 */
/** `text`: a run of underscores or dots in the page's text (`dots`), set in type of `size` points. */
export type HSegment = { x0: number; x1: number; y: number; t: number; text?: boolean; dots?: boolean; size?: number }
export type VSegment = { y0: number; y1: number; x: number; t: number }

export type Matrix = [number, number, number, number, number, number]

export const multiply = (m: Matrix, n: Matrix): Matrix => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
]

export const applyMatrix = (m: Matrix, x: number, y: number): [number, number] => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]]

/** Side of one cell of the occupancy map in points. */
export const OCCUPANCY_CELL = 2

/**
 * A coarse bitmap of the printed page: `text` cells hold printed text, `any` cells hold text or other artwork
 * (pictures, filled shapes, curves, slanted lines). The thin axis-parallel strokes the detector reads as rules
 * and box borders are not in it. Queries are answered from summed-area tables.
 */
export class Occupancy {
  readonly cols: number
  readonly rows: number
  private readonly text: Uint8Array
  private readonly art: Uint8Array
  private textSum: Uint32Array | null = null
  private anySum: Uint32Array | null = null

  constructor(readonly width: number, readonly height: number) {
    this.cols = Math.max(1, Math.ceil(width / OCCUPANCY_CELL))
    this.rows = Math.max(1, Math.ceil(height / OCCUPANCY_CELL))
    this.text = new Uint8Array(this.cols * this.rows)
    this.art = new Uint8Array(this.cols * this.rows)
  }

  private fill(target: Uint8Array, x0: number, y0: number, x1: number, y1: number) {
    const c0 = Math.max(0, Math.floor(Math.min(x0, x1) / OCCUPANCY_CELL))
    const c1 = Math.min(this.cols - 1, Math.floor(Math.max(x0, x1) / OCCUPANCY_CELL))
    const r0 = Math.max(0, Math.floor(Math.min(y0, y1) / OCCUPANCY_CELL))
    const r1 = Math.min(this.rows - 1, Math.floor(Math.max(y0, y1) / OCCUPANCY_CELL))
    for (let row = r0; row <= r1; row += 1) target.fill(1, row * this.cols + c0, row * this.cols + c1 + 1)
    this.textSum = null
    this.anySum = null
  }

  markText(x0: number, y0: number, x1: number, y1: number) { this.fill(this.text, x0, y0, x1, y1) }
  markArt(x0: number, y0: number, x1: number, y1: number) { this.fill(this.art, x0, y0, x1, y1) }

  /** A slanted stroke or the hull of a curve: the cells along the segment. */
  markArtLine(x0: number, y0: number, x1: number, y1: number) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) / OCCUPANCY_CELL))
    for (let step = 0; step <= steps; step += 1) {
      const x = x0 + ((x1 - x0) * step) / steps
      const y = y0 + ((y1 - y0) * step) / steps
      const col = Math.floor(x / OCCUPANCY_CELL)
      const row = Math.floor(y / OCCUPANCY_CELL)
      if (col >= 0 && col < this.cols && row >= 0 && row < this.rows) this.art[row * this.cols + col] = 1
    }
    this.textSum = null
    this.anySum = null
  }

  /** One printed cell by index (the bitmap reader fills the map cell by cell; print on a scan counts as text). */
  markCell(col: number, row: number) {
    if (col < 0 || col >= this.cols || row < 0 || row >= this.rows) return
    this.text[row * this.cols + col] = 1
    this.textSum = null
    this.anySum = null
  }

  private sums(): { text: Uint32Array; any: Uint32Array } {
    if (!this.textSum || !this.anySum) {
      const stride = this.cols + 1
      const text = new Uint32Array(stride * (this.rows + 1))
      const any = new Uint32Array(stride * (this.rows + 1))
      for (let row = 0; row < this.rows; row += 1) {
        let textRun = 0
        let anyRun = 0
        for (let col = 0; col < this.cols; col += 1) {
          const at = row * this.cols + col
          textRun += this.text[at]
          anyRun += this.text[at] | this.art[at]
          text[(row + 1) * stride + col + 1] = text[row * stride + col + 1] + textRun
          any[(row + 1) * stride + col + 1] = any[row * stride + col + 1] + anyRun
        }
      }
      this.textSum = text
      this.anySum = any
    }
    return { text: this.textSum, any: this.anySum }
  }

  private count(sum: Uint32Array, x0: number, y0: number, x1: number, y1: number): number {
    if (!(x1 > x0) || !(y1 > y0)) return 0
    // Only cells whose middle lies in the box count, so a neighbour that merely touches the edge does not.
    const c0 = Math.max(0, Math.round(x0 / OCCUPANCY_CELL))
    const c1 = Math.min(this.cols, Math.round(x1 / OCCUPANCY_CELL))
    const r0 = Math.max(0, Math.round(y0 / OCCUPANCY_CELL))
    const r1 = Math.min(this.rows, Math.round(y1 / OCCUPANCY_CELL))
    if (c1 <= c0 || r1 <= r0) return 0
    const stride = this.cols + 1
    return sum[r1 * stride + c1] - sum[r0 * stride + c1] - sum[r1 * stride + c0] + sum[r0 * stride + c0]
  }

  /** Printed cells (text or artwork) in the box. */
  any(x0: number, y0: number, x1: number, y1: number): number { return this.count(this.sums().any, x0, y0, x1, y1) }
  /** Text cells in the box. */
  textIn(x0: number, y0: number, x1: number, y1: number): number { return this.count(this.sums().text, x0, y0, x1, y1) }
  /** Artwork cells that are not text. */
  artIn(x0: number, y0: number, x1: number, y1: number): number { return Math.max(0, this.any(x0, y0, x1, y1) - this.textIn(x0, y0, x1, y1)) }

  /** Free height above `y` over [x0, x1], looking up at most `limit` points. */
  roomAbove(x0: number, x1: number, y: number, limit: number): number {
    let room = 0
    const step = OCCUPANCY_CELL
    while (room < limit) {
      if (this.any(x0, y - room - step, x1, y - room) > 0) break
      room += step
    }
    return Math.min(room, limit)
  }
}

export type PageGeometry = {
  width: number
  height: number
  h: HSegment[]
  v: VSegment[]
  ink: Occupancy
  /** Typical height of the printed text in points. */
  textHeight: number
  /** How far apart two strokes may be and still meet (points): tight for vector pages, looser for scans. */
  tolerance: number
  /** A picture covers most of the page (a scan). */
  scanLike: boolean
  /** Check boxes printed as characters (☐, □, ❏ and the like), in view points. */
  boxes?: Array<{ x0: number; y0: number; x1: number; y1: number }>
}
