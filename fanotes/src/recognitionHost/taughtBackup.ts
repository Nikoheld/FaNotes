/**
 * The tablet's own copy of what the writer taught: the WebView keeps it in its database, which Android may clear when storage
 * is short. The app holds this text in a private file and the database is filled from it when it is empty.
 */
import type { InkLineSample, InkPersonalProfile } from '../lib/inkPersonalStore'

const FORMAT = 'fanotes-taught-v1'
/** Characters. A line is about 15,000, so the newest eighty or so fit beside the words. */
export const TAUGHT_BACKUP_LIMIT = 1_500_000
const PLACE = 100_000

/** `[width, pressure on, x, y, t, pressure, x, y, …]`, places in 1/100000 of the sheet and times from the line's first point. */
type PackedStroke = number[]
type PackedLine = Pick<InkLineSample, 'id' | 'text' | 'language' | 'sourceWidth' | 'sourceHeight' | 'createdAt'> & { strokes: PackedStroke[] }

const pack = (line: InkLineSample): PackedLine => {
  const start = line.strokes[0]?.points[0]?.t ?? 0
  return {
    id: line.id, text: line.text, language: line.language, sourceWidth: line.sourceWidth, sourceHeight: line.sourceHeight, createdAt: line.createdAt,
    strokes: line.strokes.map((stroke) => [
      Math.round(stroke.baseWidth * 100) / 100,
      stroke.pressureEnabled ? 1 : 0,
      ...stroke.points.flatMap((point) => [Math.round(point.x * PLACE), Math.round(point.y * PLACE), Math.round(point.t - start), Math.round(point.pressure * 100)]),
    ]),
  }
}

const unpack = (line: PackedLine) => ({
  ...line,
  origin: 'prompt',
  strokes: line.strokes.map(([baseWidth, pressure, ...values]) => ({
    baseWidth,
    pressureEnabled: pressure === 1,
    points: Array.from({ length: Math.floor(values.length / 4) }, (_, index) => ({
      x: values[index * 4] / PLACE, y: values[index * 4 + 1] / PLACE, t: values[index * 4 + 2], pressure: values[index * 4 + 3] / 100, tiltX: 0, tiltY: 0, pointerType: 'pen',
    })),
  })),
})

/** The words, and as many of the newest lines as fit into `limit` characters. `lines` is oldest first. */
export const packTaught = (lines: InkLineSample[], profile: Pick<InkPersonalProfile, 'vocabulary' | 'enabled'> | null, limit = TAUGHT_BACKUP_LIMIT) => {
  const head = JSON.stringify({ format: FORMAT, enabled: profile?.enabled ?? true, vocabulary: profile?.vocabulary ?? { de: [], en: [] } }).slice(0, -1)
  const kept: string[] = []
  let size = head.length + 12
  for (const line of [...lines].reverse()) {
    const text = JSON.stringify(pack(line))
    if (size + text.length + 1 > limit) break
    size += text.length + 1
    kept.push(text)
  }
  return `${head},"lines":[${kept.reverse().join(',')}]}`
}

/** What `importInkPersonalBundle` takes (it checks every line again), and whether the taught words were switched on. */
export const unpackTaught = (text: string) => {
  const value = JSON.parse(text) as { format?: string; enabled?: boolean; vocabulary?: InkPersonalProfile['vocabulary']; lines?: PackedLine[] }
  if (value.format !== FORMAT || !Array.isArray(value.lines)) throw new Error('Unknown copy of the taught lines.')
  return {
    enabled: value.enabled !== false,
    bundle: { format: 'fanotes-ink-personal-v1', exportedAt: '', lines: value.lines.map(unpack), profile: { vocabulary: value.vocabulary } },
  }
}
