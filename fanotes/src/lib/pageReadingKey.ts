import { SEARCH_READER_VERSION } from './pageReading'

type KeyStroke = { purpose?: string; points: ReadonlyArray<{ x: number; y: number }> }

const grid = (value: number) => Math.round(Math.min(1, Math.max(0, Number(value) || 0)) * 65535)

/**
 * Name of a page's ink in this device's store of readings (twin of `inkReadingKey` in `electron/ink-readings.cjs` and
 * `PageReading.kt`): SHA-256 over the reader version and every point on the 1/65535 grid the note file keeps.
 */
export const inkReadingKey = async (strokes: readonly KeyStroke[], version = SEARCH_READER_VERSION): Promise<string> => {
  const own = strokes.filter((stroke) => stroke.purpose !== 'art')
  const bytes = new DataView(new ArrayBuffer(8 + own.reduce((sum, stroke) => sum + 8 + stroke.points.length * 4, 0)))
  let at = 0
  const int = (value: number) => { bytes.setInt32(at, value, true); at += 4 }
  int(version)
  int(own.length)
  for (const { points } of own) {
    int(points.length)
    int(0)
    for (const point of points) {
      bytes.setUint16(at, grid(point.x), true)
      bytes.setUint16(at + 2, grid(point.y), true)
      at += 4
    }
  }
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes.buffer as ArrayBuffer))
  return Array.from(digest, (value) => value.toString(16).padStart(2, '0')).join('')
}
