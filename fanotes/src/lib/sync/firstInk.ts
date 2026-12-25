// The first ink of a note, drawn on two devices before either synced (FN-26). Each device gives the ink its own id and
// its own page, so an ordinary merge sees two different pages. Here both are put on one page; the ordinary three-way
// merge then unites the strokes. The rule is shared with the tablet (FirstInkMerge.kt), its cases are in
// scripts/fixtures/first-ink-cases.json. Null always means: not certain, keep both notes.
import type { FamdPayload } from '../famd'
import { keepMarkOnPageAxis } from '../inkGrowRemap'

export type Ink = Record<string, unknown>
type Point = Record<string, unknown> & { x: number; y: number }
export type Page = { width: number; height: number; originX: number; originY: number }

const MARKER = /<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->/gu
/** What the merging device's value is taken for when both differ. Any other difference is not decided here. */
const OWN_VALUE_WINS = new Set(['title', 'paperStyle', 'createdAt'])
export const PAGE_KEYS = new Set(['sourceWidth', 'sourceHeight', 'sourceOriginX', 'sourceOriginY'])

export const markerIds = (text: string) => [...text.matchAll(MARKER)].map((match) => match[1])

/**
 * The three texts with the ink link of `remote` in each, so that the link is no edit of either side. `id`: the link they
 * share now, null when no side has one (a PDF). Null when the common version has another link, or only one side has one.
 */
export const linkFirstInk = (base: string, local: string, remote: string): { base: string; local: string; id: string | null } | null => {
  const [own, theirs] = [markerIds(local), markerIds(remote)]
  const before = markerIds(base)
  if (before.length === 1 && [own, theirs].every((ids) => ids.length === 1 && ids[0] === before[0])) return { base, local, id: before[0] }
  if (before.length || own.length !== theirs.length || own.length > 1) return null
  if (!own.length) return { base, local, id: null }
  const marker = `<!-- fanotes-ink:${theirs[0]} -->`
  // As the apps add it: a line of its own at the end.
  const linked = `${base}${base && !base.endsWith('\n') ? '\n' : ''}${marker}`
  return { base: `${linked}${/-->$/u.test(remote) ? '' : '\n'}`, local: local.replace(MARKER, marker), id: theirs[0] }
}

export const pageOf = (ink: Ink): Page | null => {
  const [width, height, originX, originY] = [ink.sourceWidth, ink.sourceHeight, ink.sourceOriginX ?? 0, ink.sourceOriginY ?? 0]
  const sizes = [width, height, originX, originY]
  if (!sizes.every((size): size is number => typeof size === 'number' && Number.isFinite(size) && size >= 0)) return null
  return sizes[0] > 0 && sizes[1] > 0 ? { width: sizes[0], height: sizes[1], originX: sizes[2], originY: sizes[3] } : null
}

export const samePage = (left: Page, right: Page) => (
  left.width === right.width && left.height === right.height && left.originX === right.originX && left.originY === right.originY
)

/** One page that holds both, each at its own place on the paper. */
export const commonPage = (left: Page, right: Page): Page => {
  const [originX, originY] = [Math.max(left.originX, right.originX), Math.max(left.originY, right.originY)]
  return {
    originX,
    originY,
    width: originX + Math.max(left.width - left.originX, right.width - right.originX),
    height: originY + Math.max(left.height - left.originY, right.height - right.originY),
  }
}

const isPoint = (point: unknown): point is Point => {
  const { x, y } = (point ?? {}) as Partial<Point>
  return Number.isFinite(x) && Number.isFinite(y)
}

/** The strokes at the same place of the paper on the page `to`; null when one of them has no place this version can read. */
export const strokesOnPage = (strokes: readonly Ink[], from: Page, to: Page): Ink[] | null => {
  if (samePage(from, to)) return [...strokes]
  const x = keepMarkOnPageAxis(from.width, to.width, to.originX - from.originX)
  const y = keepMarkOnPageAxis(from.height, to.height, to.originY - from.originY)
  const moved: Ink[] = []
  for (const stroke of strokes) {
    if (!Array.isArray(stroke?.points) || !stroke.points.length || !stroke.points.every(isPoint)) return null
    moved.push({
      ...stroke,
      points: stroke.points.map((point: Point) => ({
        ...point,
        x: x ? (point.x * x.prev + x.pad) / x.next : point.x,
        y: y ? (point.y * y.prev + y.pad) / y.next : point.y,
      })),
    })
  }
  return moved
}

export const filled = (value: unknown) => Array.isArray(value) && value.length > 0
/** Things with a place on the page that only the app's own page growth knows how to move. */
export const holdsOtherPlaces = (payload: FamdPayload) => (
  filled(payload.textFields) || filled(payload.noteLinks) || filled(payload.annotations)
  || filled(payload.ink?.sections) || payload.ink?.pdfLayout !== undefined
)

/**
 * Both inks on one page, and an empty page as their common version. `isDerived` names the keys that are no drawing (they
 * are settled by the merge itself), `same` compares two values, `strokeKey` is a stroke's text for comparing it.
 */
export const shareFirstInkPage = (
  local: FamdPayload,
  remote: FamdPayload,
  isDerived: (key: string) => boolean,
  same: (left: unknown, right: unknown) => boolean,
  strokeKey: (stroke: unknown) => string,
): { base: Ink; local: Ink; remote: Ink } | null => {
  const [l, r] = [local.ink, remote.ink]
  if (!l || !r || !Array.isArray(l.strokes) || !Array.isArray(r.strokes)) return null
  const [here, there] = [pageOf(l), pageOf(r)]
  if (!here || !there) return null
  if (!samePage(here, there) && (holdsOtherPlaces(local) || holdsOtherPlaces(remote))) return null
  // A placed picture is moved with the page's origin; the list names pictures and worksheets alike, so all of them count.
  if ((here.originX !== there.originX || here.originY !== there.originY) && (filled(local.worksheets) || filled(remote.worksheets))) return null
  const page = commonPage(here, there)
  const [mine, theirs] = [strokesOnPage(l.strokes as Ink[], here, page), strokesOnPage(r.strokes as Ink[], there, page)]
  if (!mine || !theirs) return null
  // One id for two different strokes: which of them it means is not known.
  const known = new Map(mine.filter((stroke) => typeof stroke?.id === 'string').map((stroke) => [stroke.id, stroke]))
  if (theirs.some((stroke) => known.has(stroke?.id) && strokeKey(known.get(stroke.id)) !== strokeKey(stroke))) return null

  const shared: Ink = { sourceWidth: page.width, sourceHeight: page.height }
  if (l.sourceOriginX !== undefined || r.sourceOriginX !== undefined) shared.sourceOriginX = page.originX
  if (l.sourceOriginY !== undefined || r.sourceOriginY !== undefined) shared.sourceOriginY = page.originY
  const ownKeys: Array<[Ink, Ink]> = [[l, {}], [r, {}]]
  for (const key of new Set([...Object.keys(r), ...Object.keys(l)])) {
    if (key === 'strokes' || PAGE_KEYS.has(key)) continue
    if (key === 'updatedAt' || key === 'inkHistory' || isDerived(key)) {
      for (const [ink, own] of ownKeys) if (ink[key] !== undefined) own[key] = ink[key]
      continue
    }
    const [own, other] = [filled(l[key]) || !Array.isArray(l[key]) ? l[key] : undefined, filled(r[key]) || !Array.isArray(r[key]) ? r[key] : undefined]
    if (key === 'id') shared[key] = other ?? own
    else if (own === undefined || other === undefined || same(own, other) || OWN_VALUE_WINS.has(key)) {
      if ((own ?? other) !== undefined) shared[key] = own ?? other
    } else return null
  }
  return {
    base: { ...shared, strokes: [] },
    local: { ...shared, ...ownKeys[0][1], strokes: mine },
    remote: { ...shared, ...ownKeys[1][1], strokes: theirs },
  }
}
