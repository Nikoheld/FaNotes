// A page that already had ink grew on one device (or on both), and both drew on it (FN-26, part 2). Stroke points are
// fractions of the page, so a page that grew has moved every one of them, and an ordinary merge sees a page full of
// other strokes. Here all three versions are put on one page and every old stroke gets one spelling, so that the
// ordinary three-way merge can tell added, kept and erased strokes apart. The rule is shared with the tablet, its cases
// are in scripts/fixtures/grown-page-cases.json. Null always means: not certain, keep both notes.
import { SAME_PX, samePlace, type MatchStroke, type PageFrame } from '../../../electron/inkStrokeMatch.mjs'
import type { FamdPayload } from '../famd'
import { commonPage, filled, holdsOtherPlaces, pageOf, PAGE_KEYS, samePage, strokesOnPage, type Ink, type Page } from './firstInk'
import { pointForms, seedOf, strokeFields } from './strokeForm'

const frameOf = (page: Page): PageFrame => ({ w: page.width, h: page.height, ox: page.originX, oy: page.originY })
const timesOf = (stroke: MatchStroke) => pointForms(stroke).map(([time]) => time as number)
/** The pen's own times; made strokes (figures, imports) have none, or start at 0. */
const timed = (stroke: MatchStroke) => timesOf(stroke)[0] >= 1
/** Whose stroke it is, wherever it lies and however it looks: its id, or the times and the seed the pen gave it. */
const handOf = (stroke: MatchStroke) => (typeof stroke.id === 'string' ? `id ${stroke.id}` : JSON.stringify([seedOf(stroke), ...timesOf(stroke)]))

/** `[index in from] = index in to`, or -1 where `to` has no such stroke. Null: one fits several, or was changed. */
const pair = (from: readonly MatchStroke[], fromPage: Page, to: readonly MatchStroke[], toPage: Page, stable: (value: unknown) => string): number[] | null => {
  /** What a stroke is without its place. */
  const signature = (stroke: MatchStroke) => `${stable(strokeFields(stroke))} ${JSON.stringify(pointForms(stroke))}`
  const byHand = new Map<string, number[]>()
  to.forEach((stroke, index) => { const key = handOf(stroke); byHand.set(key, [...(byHand.get(key) ?? []), index]) })
  const signatures = new Map<number, string>()
  const signatureOf = (index: number) => { const known = signatures.get(index) ?? signature(to[index]); signatures.set(index, known); return known }
  const taken = new Set<number>()
  const pairs: number[] = []
  for (const stroke of from) {
    const candidates = byHand.get(handOf(stroke)) ?? []
    const own = candidates.length ? signature(stroke) : ''
    const fits = candidates.filter((index) => signatureOf(index) === own && samePlace(stroke, frameOf(fromPage), to[index], frameOf(toPage), SAME_PX))
    // Two that cannot be told apart.
    if (fits.length > 1 || taken.has(fits[0])) return null
    if (fits.length) taken.add(fits[0])
    pairs.push(fits[0] ?? -1)
  }
  // The same stroke is still there, but moved, recoloured or reshaped.
  if (from.some((stroke, at) => pairs[at] < 0 && byHand.get(handOf(stroke))?.some((index) => !taken.has(index)))) return null
  return pairs
}

const isEmpty = (value: unknown) => value === undefined || value === null || (Array.isArray(value) && !value.length)

/** The three inks on one page, with the same bytes for every stroke they share. */
export const shareGrownPage = (
  sides: readonly [FamdPayload, FamdPayload, FamdPayload],
  isDerived: (key: string) => boolean,
  stable: (value: unknown) => string,
): [Ink, Ink, Ink] | null => {
  const inks = sides.map((side) => side.ink as Ink)
  const [b, l, r] = inks
  const pages = inks.map(pageOf)
  if (pages.some((page) => !page) || inks.some((ink) => !Array.isArray(ink.strokes))) return null
  const [pb, pl, pr] = pages as Page[]
  if (!samePage(pl, pr)) {
    if (sides.some(holdsOtherPlaces)) return null
    // Pictures keep their place in a record of their own, counted from the edge that grew.
    if ((pl.originX !== pr.originX || pl.originY !== pr.originY) && sides.some((side) => filled(side.worksheets))) return null
  }
  const page = commonPage(pl, pr)
  const placed = [strokesOnPage(b.strokes as Ink[], pb, page), strokesOnPage(l.strokes as Ink[], pl, page), strokesOnPage(r.strokes as Ink[], pr, page)]
  if (placed.some((list) => !list || list.some((stroke) => !Array.isArray(stroke?.points) || !stroke.points.length))) return null
  const [base, mine, theirs] = placed as Ink[][]
  const [sb, sl, sr] = inks.map((ink) => ink.strokes as MatchStroke[])

  const [inMine, inTheirs] = [pair(sb, pb, sl, pl, stable), pair(sb, pb, sr, pr, stable)]
  if (!inMine || !inTheirs) return null
  const [oldMine, oldTheirs] = [new Set(inMine), new Set(inTheirs)]
  const [newMine, newTheirs] = [sl.map((_, index) => index).filter((index) => !oldMine.has(index)), sr.map((_, index) => index).filter((index) => !oldTheirs.has(index))]
  // Erased on both sides, and both have pieces of it: which of them are left is not known.
  const lost = sb.filter((_, index) => inMine[index] < 0 && inTheirs[index] < 0)
  if (lost.length && newMine.length && newTheirs.length) {
    const momentsOf = (list: readonly number[], strokes: readonly MatchStroke[]) => new Set(list.flatMap((index) => timesOf(strokes[index])))
    const [here, there] = [momentsOf(newMine, sl), momentsOf(newTheirs, sr)]
    if (lost.some((stroke) => !timed(stroke) || (timesOf(stroke).some((time) => here.has(time)) && timesOf(stroke).some((time) => there.has(time))))) return null
  }
  // A stroke that came to both on another way (written live together) counts once.
  const inBoth = pair(newMine.map((index) => sl[index]), pl, newTheirs.map((index) => sr[index]), pr, stable)
  if (!inBoth) return null

  // One spelling for each: R's, else L's.
  inTheirs.forEach((at, index) => { if (at >= 0) base[index] = theirs[at]; else if (inMine[index] >= 0) base[index] = mine[inMine[index]] })
  inMine.forEach((at, index) => { if (at >= 0) mine[at] = base[index] })
  inBoth.forEach((at, index) => { if (at >= 0) mine[newMine[index]] = theirs[newTheirs[at]] })

  const box: Ink = { sourceWidth: page.width, sourceHeight: page.height }
  if (inks.some((ink) => ink.sourceOriginX !== undefined)) box.sourceOriginX = page.originX
  if (inks.some((ink) => ink.sourceOriginY !== undefined)) box.sourceOriginY = page.originY
  const out = [{ ...box, strokes: base }, { ...box, strokes: mine }, { ...box, strokes: theirs }] as [Ink, Ink, Ink]
  for (const key of new Set(inks.flatMap((ink) => Object.keys(ink)))) {
    if (key === 'strokes' || PAGE_KEYS.has(key)) continue
    // One app writes out an empty list where another leaves it unsaid.
    const plain = !isDerived(key) && isEmpty(l[key]) && isEmpty(r[key])
    inks.forEach((ink, index) => {
      // The undo steps hold strokes as they were on their own page.
      if (plain || ink[key] === undefined || (key === 'inkHistory' && !samePage(pages[index]!, page))) return
      out[index][key] = ink[key]
    })
  }
  return out.every((ink, index) => (ink.strokes as Ink[]).length === (inks[index].strokes as Ink[]).length) && l.id === r.id ? out : null
}

/** Whether the versions stand on more than one page. */
export const pagesDiffer = (sides: ReadonlyArray<FamdPayload>) => {
  const pages = sides.map((side) => pageOf(side.ink as Ink))
  return pages.every(Boolean) && pages.some((page) => !samePage(page!, pages[0]!))
}
