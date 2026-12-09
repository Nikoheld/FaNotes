/**
 * Scanned pages: a grey bitmap of the page becomes the detector's geometry. Long thin runs of dark pixels are
 * rules and box borders (run-length analysis per row and per column, runs of neighbouring rows joined so a
 * slightly skewed line stays one line); every other dark pixel is print on the occupancy map. No image library.
 */
import { OCCUPANCY_CELL, Occupancy, type HSegment, type PageGeometry, type VSegment } from './geometry'

export type RasterInput = {
  /** Grey (1 byte per pixel) or RGBA (4 bytes per pixel) rows, top to bottom. */
  data: Uint8Array | Uint8ClampedArray
  width: number
  height: number
  channels: 1 | 4
  /** Size of the page in view points. */
  pageWidth: number
  pageHeight: number
}

type Run = { line: number; from: number; to: number; group: number }

/** Paper tone and the level under which a pixel counts as print. */
const inkThreshold = (grey: Uint8Array): number => {
  const histogram = new Uint32Array(256)
  for (let index = 0; index < grey.length; index += 1) histogram[grey[index]] += 1
  let paper = 255
  let most = 0
  for (let value = 96; value < 256; value += 1) if (histogram[value] > most) { most = histogram[value]; paper = value }
  // The darkest half percent is the ink.
  let seen = 0
  let dark = 0
  const share = grey.length * 0.005
  for (let value = 0; value < 256; value += 1) { seen += histogram[value]; if (seen >= share) { dark = value; break } }
  if (paper - dark < 40) return -1
  return Math.round(paper - Math.max(34, (paper - dark) * 0.32))
}

/**
 * Thin dark runs along one axis. `along` and `across` are the pixel counts in and across the run direction;
 * `at(line, position)` reads the mask.
 */
const thinRuns = (
  mask: Uint8Array,
  width: number,
  height: number,
  horizontal: boolean,
  minRun: number,
  maxThickness: number,
): Array<{ from: number; to: number; middle: number; thickness: number; runs: Run[] }> => {
  const lines = horizontal ? height : width
  const length = horizontal ? width : height
  const at = horizontal ? (line: number, position: number) => mask[line * width + position] : (line: number, position: number) => mask[position * width + line]
  const runs: Run[] = []
  const firstOfLine: number[] = new Array(lines + 1).fill(0)
  for (let line = 0; line < lines; line += 1) {
    firstOfLine[line] = runs.length
    let start = -1
    let gap = 0
    for (let position = 0; position <= length; position += 1) {
      const dark = position < length && at(line, position) === 1
      if (dark) {
        if (start < 0) start = position
        gap = 0
      } else if (start >= 0) {
        gap += 1
        // Two missing pixels are a scanner dropout, not the end of the stroke.
        if (gap > 2 || position >= length) {
          const end = position - gap
          if (end - start + 1 >= minRun) runs.push({ line, from: start, to: end, group: runs.length })
          start = -1
          gap = 0
        }
      }
    }
  }
  firstOfLine[lines] = runs.length
  const find = (index: number): number => {
    let root = index
    while (runs[root].group !== root) root = runs[root].group
    while (runs[index].group !== root) { const next = runs[index].group; runs[index].group = root; index = next }
    return root
  }
  for (let line = 1; line < lines; line += 1) {
    for (let a = firstOfLine[line]; a < firstOfLine[line + 1]; a += 1) {
      for (let b = firstOfLine[line - 1]; b < firstOfLine[line]; b += 1) {
        if (runs[b].from <= runs[a].to + 2 && runs[b].to >= runs[a].from - 2) runs[find(a)].group = find(b)
      }
    }
  }
  const groups = new Map<number, Run[]>()
  runs.forEach((run, index) => {
    const root = find(index)
    const list = groups.get(root)
    if (list) list.push(run)
    else groups.set(root, [run])
  })
  const found: Array<{ from: number; to: number; middle: number; thickness: number; runs: Run[] }> = []
  for (const list of groups.values()) {
    let from = Infinity; let to = -Infinity; let first = Infinity; let last = -Infinity; let pixels = 0; let weighted = 0
    for (const run of list) {
      const size = run.to - run.from + 1
      if (run.from < from) from = run.from
      if (run.to > to) to = run.to
      if (run.line < first) first = run.line
      if (run.line > last) last = run.line
      pixels += size
      weighted += size * run.line
    }
    const span = to - from + 1
    const thickness = pixels / span
    // A stroke: about as many pixels as its length times a small thickness, in a band barely taller than that
    // (plus what a skew of about one degree adds).
    if (thickness > maxThickness || thickness < 0.6) continue
    if (last - first + 1 > thickness + 2.5 + span * 0.02) continue
    found.push({ from, to, middle: weighted / pixels + 0.5, thickness, runs: list })
  }
  return found
}

/**
 * A scanned sheet is mostly one paper tone and has little colour. A cover, a photo or artwork is neither, and the
 * straight edges in it are not rules.
 */
const looksLikePaper = (input: RasterInput, grey: Uint8Array): boolean => {
  const histogram = new Uint32Array(256)
  const step = Math.max(1, Math.floor(grey.length / 200_000))
  let samples = 0
  let colourful = 0
  for (let pixel = 0; pixel < grey.length; pixel += step) {
    histogram[grey[pixel]] += 1
    samples += 1
    if (input.channels === 4) {
      const at = pixel * 4
      const r = input.data[at]; const g = input.data[at + 1]; const b = input.data[at + 2]
      if (Math.max(r, g, b) - Math.min(r, g, b) > 64) colourful += 1
    }
  }
  let paper = 255
  let most = 0
  for (let value = 96; value < 256; value += 1) if (histogram[value] > most) { most = histogram[value]; paper = value }
  let near = 0
  for (let value = Math.max(0, paper - 22); value <= Math.min(255, paper + 22); value += 1) near += histogram[value]
  return near >= samples * 0.6 && colourful <= samples * 0.05
}

export const readRasterGeometry = (input: RasterInput): PageGeometry => {
  const { width, height } = input
  const pageWidth = Math.max(1, input.pageWidth)
  const pageHeight = Math.max(1, input.pageHeight)
  const ink = new Occupancy(pageWidth, pageHeight)
  const empty: PageGeometry = { width: pageWidth, height: pageHeight, h: [], v: [], ink, textHeight: 11, tolerance: 3.4, scanLike: true }
  if (!(width > 8) || !(height > 8) || input.data.length < width * height * input.channels) return empty
  const grey = new Uint8Array(width * height)
  if (input.channels === 1) grey.set(input.data.subarray(0, width * height))
  else for (let pixel = 0, at = 0; pixel < grey.length; pixel += 1, at += 4) grey[pixel] = (input.data[at] * 77 + input.data[at + 1] * 150 + input.data[at + 2] * 29) >> 8
  const threshold = inkThreshold(grey)
  if (threshold < 0) return empty
  if (!looksLikePaper(input, grey)) return empty
  const mask = new Uint8Array(width * height)
  for (let pixel = 0; pixel < grey.length; pixel += 1) mask[pixel] = grey[pixel] < threshold ? 1 : 0

  const scaleX = width / pageWidth
  const scaleY = height / pageHeight
  const scale = (scaleX + scaleY) / 2
  const minRun = Math.max(8, Math.round(8.5 * scale))
  // Thicker than a rule: the stems of bold headings must not become box borders.
  const maxThickness = Math.max(3, 2 * scale)
  const horizontal = thinRuns(mask, width, height, true, minRun, maxThickness)
  const vertical = thinRuns(mask, width, height, false, minRun, maxThickness)

  // Strokes leave the mask (with their soft edge), so what remains is print.
  const fringe = Math.max(1, Math.round(scale * 0.6))
  for (const stroke of horizontal) {
    for (const run of stroke.runs) {
      for (let row = Math.max(0, run.line - fringe); row <= Math.min(height - 1, run.line + fringe); row += 1) mask.fill(0, row * width + run.from, row * width + run.to + 1)
    }
  }
  for (const stroke of vertical) {
    for (const run of stroke.runs) {
      for (let column = Math.max(0, run.line - fringe); column <= Math.min(width - 1, run.line + fringe); column += 1) {
        for (let row = run.from; row <= run.to; row += 1) mask[row * width + column] = 0
      }
    }
  }
  const counts = new Uint16Array(ink.cols * ink.rows)
  for (let row = 0; row < height; row += 1) {
    const cellRow = Math.min(ink.rows - 1, Math.floor(row / scaleY / OCCUPANCY_CELL))
    for (let column = 0; column < width; column += 1) {
      if (mask[row * width + column]) counts[cellRow * ink.cols + Math.min(ink.cols - 1, Math.floor(column / scaleX / OCCUPANCY_CELL))] += 1
    }
  }
  // A cell is printed when a good part of it is dark; single specks (dust, JPEG noise) are not print.
  const cellPixels = OCCUPANCY_CELL * scaleX * OCCUPANCY_CELL * scaleY
  const printed = (column: number, row: number) => column >= 0 && row >= 0 && column < ink.cols && row < ink.rows && counts[row * ink.cols + column] >= Math.max(2, cellPixels * 0.12)
  for (let row = 0; row < ink.rows; row += 1) {
    for (let column = 0; column < ink.cols; column += 1) {
      if (!printed(column, row)) continue
      let neighbours = 0
      for (let dy = -1; dy <= 1; dy += 1) for (let dx = -1; dx <= 1; dx += 1) if ((dx || dy) && printed(column + dx, row + dy)) neighbours += 1
      if (neighbours > 0) ink.markCell(column, row)
    }
  }

  const h: HSegment[] = horizontal.map((stroke) => ({ x0: stroke.from / scaleX, x1: (stroke.to + 1) / scaleX, y: stroke.middle / scaleY, t: stroke.thickness / scaleY }))
  const v: VSegment[] = vertical.map((stroke) => ({ y0: stroke.from / scaleY, y1: (stroke.to + 1) / scaleY, x: stroke.middle / scaleX, t: stroke.thickness / scaleX }))
  return { ...empty, h, v }
}
