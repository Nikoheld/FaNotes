// Pen strokes as a CRDT. The strokes of a live note are a Y.Map keyed by stroke
// id; every entry is its own small Y.Map holding the stroke as JSON (`j`) and its
// z-order (`o`).
//   add    a new entry
//   erase  the entry is deleted and its id goes into the `dead` map
//   move   the entry's `j` is rewritten (last writer wins)
// Because a move writes into the entry's own map, an erase that races with it wins
// cleanly: Yjs drops writes into a deleted map, so no half-erased stroke comes back.
// The `dead` ids also stop a stale copy of the file from bringing an erased
// stroke back when a device joins late. A stroke that is still being drawn is not
// part of the document until the pen lifts, so erasing around it cannot touch it.
//
// Strokes in famd files carry no id. Ids are derived from the stroke's content
// when a note is loaded (so two devices that load the same file agree) and are
// random for strokes drawn afterwards; the id never reaches the file.
//
// A point is a fraction of the page it was written on. A page that grows moves every fraction, on each device at another
// moment, and no stroke in the document is written again for it. So every stroke says which page it is a fraction of
// (`liveSheet` in its JSON), and is put on the page of whoever reads it. The strokes of a file and those of the document are
// told apart by the rule an ink save uses (electron/inkStrokeMatch.mjs), on the page box, not by their fractions.
import * as Y from 'yjs'
import { LIVE_SHEET, SAME_PX, framesFit, pageCopies, pairDrawings, pairStrokes, placeStroke, readSheetTag, samePlace, sheetTag, signature, type PageFrame } from '../../../electron/inkStrokeMatch.mjs'

export type InkPoint = { x: number; y: number }
export type InkLike = { points: InkPoint[] } & Record<string, unknown>

export type InkRemoteChange<S> = {
  added: S[]
  /** Strokes that disappeared (erased by the other person). */
  removed: S[]
  /** Strokes whose geometry changed (moved or scaled by the other person). */
  replaced: Array<{ from: S; to: S }>
}

export const INK_LOCAL = 'live-ink-local'

/** The page the strokes of this device are fractions of. */
export type LivePage<S> = {
  /** As the page is now; null when that is not known (its strokes are then compared as they are). */
  frame: () => PageFrame | null
  /** Moves a stroke of a page whose PDF pages have another size; false when that cannot be done. */
  move?: (stroke: S, from: PageFrame) => boolean
  /** Other sizes the page of a stroke that does not name its page may have had. */
  hints?: () => Array<{ w: number; h: number }>
  /** This person may only read the note: nothing is written, not even which page a stroke belongs to. */
  readOnly?: boolean
}

/** Positions of pages without a box, in thousandths of the page. */
const UNIT: PageFrame = { w: 1000, h: 1000, ox: 0, oy: 0 }

const fnv = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

const round = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : 0)

/** A stable id for a stroke that came from a file. */
export const contentIdOf = (stroke: InkLike) => {
  const points = Array.isArray(stroke.points) ? stroke.points : []
  const first = points[0]
  const last = points[points.length - 1]
  const mid = points[points.length >> 1]
  let sum = 0
  for (const point of points) sum += round(point.x) * 3.1 + round(point.y)
  return `f${fnv([points.length, round(first?.x), round(first?.y), round(mid?.x), round(mid?.y), round(last?.x), round(last?.y), round(sum), stroke.color ?? '', stroke.baseWidth ?? stroke.width ?? ''].join('|'))}`
}

/** Two copies of one stroke: a file may store points a little rounded (v2 packs them to 1/65535). */
const TOLERANCE = 3e-4
const shapeOf = (stroke: InkLike) => `${String(stroke.color ?? '')}|${Array.isArray(stroke.points) ? stroke.points.length : 0}`

export const sameStroke = (left: InkLike, right: InkLike) => {
  if (shapeOf(left) !== shapeOf(right)) return false
  const a = left.points
  const b = right.points
  if (!a.length) return true
  for (const index of [0, a.length >> 1, a.length - 1]) {
    if (Math.abs(a[index].x - b[index].x) > TOLERANCE || Math.abs(a[index].y - b[index].y) > TOLERANCE) return false
  }
  return true
}

const cell = (stroke: InkLike, x: number, y: number) => `l${fnv(`${shapeOf(stroke)}|${Math.floor(x * 1000)}|${Math.floor(y * 1000)}`)}`

/** The rounding-proof id of a stroke (colour, point count, first point on a 1/1000 grid). */
export const looseIdOf = (stroke: InkLike) => {
  const first = stroke.points?.[0]
  return cell(stroke, Number(first?.x) || 0, Number(first?.y) || 0)
}

/** Every loose id a slightly rounded copy of this stroke can have (an erase marks them all). */
export const looseIdsAround = (stroke: InkLike) => {
  const first = stroke.points?.[0]
  const x = Number(first?.x) || 0
  const y = Number(first?.y) || 0
  const ids = new Set<string>()
  for (const dx of [-1e-4, 1e-4]) for (const dy of [-1e-4, 1e-4]) ids.add(cell(stroke, x + dx, y + dy))
  return [...ids]
}

const PLACE_CELL = 8
const placeId = (stroke: InkLike, column: number, row: number) => `p${fnv(`${shapeOf(stroke)}|${column}|${row}`)}`
const paperSpot = (stroke: InkLike, frame: PageFrame) => {
  const first = stroke.points?.[0]
  return { x: (Number(first?.x) || 0) * frame.w - frame.ox, y: (Number(first?.y) || 0) * frame.h - frame.oy }
}
/** Like the loose ids, by the place on the paper: a copy in a file whose page has grown since is still found. */
const placeIdOf = (stroke: InkLike, frame: PageFrame) => {
  const { x, y } = paperSpot(stroke, frame)
  return placeId(stroke, Math.floor(x / PLACE_CELL), Math.floor(y / PLACE_CELL))
}
const placeIdsAround = (stroke: InkLike, frame: PageFrame) => {
  const { x, y } = paperSpot(stroke, frame)
  const ids = new Set<string>()
  for (const dx of [-1, 1]) for (const dy of [-1, 1]) ids.add(placeId(stroke, Math.floor((x + dx) / PLACE_CELL), Math.floor((y + dy) / PLACE_CELL)))
  return ids
}

const randomId = () => {
  const bytes = new Uint8Array(9)
  globalThis.crypto.getRandomValues(bytes)
  return `n${Array.from(bytes, (byte) => byte.toString(36).padStart(2, '0')).join('')}`
}

const shapeKey = (stroke: InkLike) => `${stroke.points.length}|${stroke.color ?? ''}|${stroke.baseWidth ?? stroke.width ?? ''}|${stroke.brush ?? ''}|${stroke.opacity ?? ''}`

/** Constant offset between two strokes with the same shape: a pure move. */
const translationOf = (from: InkLike, to: InkLike) => {
  if (from.points.length !== to.points.length || !from.points.length) return null
  const dx = to.points[0].x - from.points[0].x
  const dy = to.points[0].y - from.points[0].y
  for (let index = 1; index < from.points.length; index += 1) {
    if (Math.abs(to.points[index].x - from.points[index].x - dx) > 0.01 || Math.abs(to.points[index].y - from.points[index].y - dy) > 0.01) return null
  }
  return { dx, dy }
}

type Entry<S> = { id: string; stroke: S }
/** `framed`: the stroke says which page it was written on, so it lies where it belongs here. */
type StoredEntry<S> = Entry<S> & { framed: boolean }

export class LiveInk<S extends InkLike> {
  private readonly strokes: Y.Map<Y.Map<unknown>>
  private readonly dead: Y.Map<boolean>
  private readonly ids = new WeakMap<object, string>()
  private known = new Map<string, S>()
  private lastSnapshot: S[] | null = null
  private order = 0
  private readonly listener: (events: Array<Y.YEvent<any>>, transaction: Y.Transaction) => void

  constructor(
    private readonly doc: Y.Doc,
    private readonly onRemote: (change: InkRemoteChange<S>) => void,
    /** Turns stored JSON into a stroke the board can use. `framed`: it is put on the page here afterwards, so it may reach past its own. */
    private readonly revive: (value: Record<string, unknown>, framed: boolean) => S = (value) => value as S,
    private readonly page: LivePage<S> | null = null,
  ) {
    this.strokes = doc.getMap('strokes') as Y.Map<Y.Map<unknown>>
    this.dead = doc.getMap('dead') as Y.Map<boolean>
    this.listener = (events, transaction) => this.observe(events, transaction)
    this.strokes.observeDeep(this.listener)
  }

  destroy() {
    this.strokes.unobserveDeep(this.listener)
  }

  idOf(stroke: S) {
    return this.ids.get(stroke)
  }

  /**
   * The strokes of `list` that are (or are copies of) any of `targets`. The board may have replaced a committed
   * stroke by an equal copy since it was handed over, so identity is tried first, then the id, then the content.
   */
  locate(list: readonly S[], targets: readonly S[]): Set<S> {
    const found = new Set<S>()
    if (!targets.length) return found
    const wanted = new Set<S>(targets)
    const wantedIds = new Set(targets.map((target) => this.ids.get(target)).filter((id): id is string => Boolean(id)))
    const rest: S[] = []
    for (const stroke of list) {
      if (wanted.has(stroke) || wantedIds.has(this.ids.get(stroke) as string)) found.add(stroke)
      else rest.push(stroke)
    }
    const matched = [...found].length
    if (matched >= targets.length) return found
    const signatures = new Map<string, number>()
    for (const target of targets) signatures.set(contentIdOf(target), (signatures.get(contentIdOf(target)) ?? 0) + 1)
    for (const stroke of rest) {
      const signature = contentIdOf(stroke)
      const left = signatures.get(signature)
      if (left) { found.add(stroke); signatures.set(signature, left - 1) }
    }
    return found
  }

  get size() {
    return this.strokes.size
  }

  /** The strokes in the document, in z-order. */
  current(): S[] {
    const list: Array<{ id: string; o: number; stroke: S }> = []
    this.strokes.forEach((entry, id) => {
      const stroke = this.read(id, entry)
      if (stroke) list.push({ id, o: Number(entry.get('o')) || 0, stroke })
    })
    list.sort((a, b) => a.o - b.o || (a.id < b.id ? -1 : 1))
    for (const item of list) this.known.set(item.id, item.stroke)
    return list.map((item) => item.stroke)
  }

  private read(id: string, entry: Y.Map<unknown>): S | null {
    const cached = this.known.get(id)
    const json = entry.get('j')
    if (typeof json !== 'string') return null
    if (cached && (cached as { __j?: string }).__j === json) return cached
    try {
      const value = JSON.parse(json) as Record<string, unknown>
      const from = readSheetTag(value)
      delete value[LIVE_SHEET]
      const revived = this.revive(value, Boolean(from))
      const brought = from ? this.brought(revived, from) : null
      const stroke = brought ?? revived
      this.remember(stroke, id, json)
      if (!brought) this.unframed.add(stroke)
      return stroke
    } catch {
      return null
    }
  }

  /** Strokes of the document whose page is not known: they lie where their fractions fall on the page here. */
  private readonly unframed = new WeakSet<object>()

  private frame() { return this.page?.frame() ?? null }

  /** The stroke of page `from` on the page here, or null when it cannot be put there. */
  private brought(stroke: S, from: PageFrame): S | null {
    const here = this.frame()
    if (!here) return stroke
    if (framesFit(here, from)) return placeStroke(stroke, from, here)
    return this.page?.move?.(stroke, from) ? stroke : null
  }

  private remember(stroke: S, id: string, json: string) {
    this.ids.set(stroke, id)
    Object.defineProperty(stroke, '__j', { value: json, enumerable: false, configurable: true })
  }

  private encode(stroke: S) {
    const sheet = sheetTag(stroke, this.frame())
    return JSON.stringify(sheet ? { ...stroke, [LIVE_SHEET]: sheet } : { ...stroke, [LIVE_SHEET]: undefined })
  }

  private entries(): Array<StoredEntry<S>> {
    const list: Array<StoredEntry<S>> = []
    this.strokes.forEach((entry, id) => {
      const stroke = this.read(id, entry)
      if (stroke) list.push({ id, stroke, framed: !this.unframed.has(stroke) })
    })
    return list
  }

  /**
   * Which stroke of the document each stroke of the file is: one partner each, so a stroke drawn twice stays twice. By its
   * place on the paper where the document names the page; the others by what was drawn, on the page that explains most of them.
   * `mine`: the pairs that lie at different places where only the file knows its page, so the file is right.
   */
  private pair(local: ReadonlyArray<Entry<S>>, stored: ReadonlyArray<StoredEntry<S>>) {
    const frame = this.frame() ?? UNIT
    const partner = new Map<Entry<S>, StoredEntry<S>>()
    const placed = new Set<Entry<S>>()
    const mine = new Set<Entry<S>>()
    const used = new Set<StoredEntry<S>>()
    const take = (entry: Entry<S>, twin: StoredEntry<S>, inPlace: boolean, byId = false) => {
      partner.set(entry, twin)
      used.add(twin)
      if (inPlace) placed.add(entry)
      else if (!twin.framed && !byId) mine.add(entry)
    }
    const left = () => local.filter((entry) => !partner.has(entry))
    const right = () => stored.filter((entry) => !used.has(entry))
    const step = (match: (strokes: S[], others: S[]) => number[], theirs = right()) => {
      const own = left()
      if (!own.length || !theirs.length) return
      match(own.map((entry) => entry.stroke), theirs.map((entry) => entry.stroke)).forEach((at, index) => {
        if (at >= 0) take(own[index], theirs[at], samePlace(own[index].stroke, frame, theirs[at].stroke, frame, SAME_PX))
      })
    }
    step((own, theirs) => pairStrokes(own, frame, own.map((stroke) => signature(stroke, true)), theirs, frame, theirs.map((stroke) => signature(stroke, true))).pairs, right().filter((entry) => entry.framed))
    // The id made from what a file held when it was shared: also a stroke that somebody has moved since.
    const byId = new Map(right().map((entry) => [entry.id, entry]))
    for (const entry of left()) {
      const twin = byId.get(entry.id)
      if (twin && shapeOf(twin.stroke) === shapeOf(entry.stroke)) take(entry, twin, sameStroke(entry.stroke, twin.stroke), true)
    }
    step((own, theirs) => {
      const byName = new Map<string, number>(theirs.flatMap((stroke, index) => (typeof stroke.id === 'string' ? [[`${stroke.id}|${shapeOf(stroke)}`, index] as const] : [])))
      return own.map((stroke) => {
        const key = `${String(stroke.id)}|${shapeOf(stroke)}`
        const at = typeof stroke.id === 'string' ? byName.get(key) : undefined
        byName.delete(key)
        return at ?? -1
      })
    })
    step((own, theirs) => pairDrawings(own, theirs, frame, this.page?.hints?.() ?? []))
    return { partner, placed, mine, rest: right() }
  }

  /**
   * Strokes an app from before `liveSheet` put into the document a second time: it knows its own strokes again only while no
   * page has grown. They carry the id of a file and no page, and lie where a page of another size has a stroke that is
   * there already. Not taken in here, and taken out of the document (that app then shows each stroke once as well).
   */
  private pageTwice(arrived: ReadonlyArray<StoredEntry<S>>, there: Iterable<string>) {
    const suspects = arrived.filter((entry) => !entry.framed && /^f[\da-z]+(?:-\d+)?$/u.test(entry.id))
    if (!suspects.length) return new Set<string>()
    const raw = (id: string) => {
      try {
        const value = JSON.parse(String(this.strokes.get(id)?.get('j'))) as S
        return Array.isArray(value.points) && value.points.length ? [value] : []
      } catch { return [] }
    }
    const { w, h } = this.frame() ?? UNIT
    const copies = pageCopies(suspects.map((entry) => entry.stroke), [...there].flatMap(raw), { w, h, ox: 0, oy: 0 })
    return new Set(suspects.filter((_entry, index) => copies.has(index)).map((entry) => entry.id))
  }

  private dropCopies(ids: ReadonlySet<string>) {
    if (!ids.size || this.page?.readOnly) return
    this.doc.transact(() => {
      for (const id of ids) {
        this.strokes.delete(id)
        this.dead.set(id, true)
        this.known.delete(id)
      }
    }, INK_LOCAL)
  }

  private isCopy(before: S, stroke: S) {
    if (before === stroke) return true
    if (before.points.length !== stroke.points.length || JSON.stringify({ ...before, points: 0 }) !== JSON.stringify({ ...stroke, points: 0 })) return false
    return before.points.every((point, index) => JSON.stringify(point) === JSON.stringify(stroke.points[index]))
  }

  /** What a copy of an erased stroke in somebody's file is known by (a device that saved it, then went offline). */
  private bury(id: string, stroke: S) {
    this.strokes.delete(id)
    this.dead.set(id, true)
    const frame = this.frame()
    for (const loose of [...looseIdsAround(stroke), ...(frame ? placeIdsAround(stroke, frame) : [])]) if (!this.dead.has(loose)) this.dead.set(loose, true)
  }

  private assign(strokes: readonly S[], fromFile: boolean) {
    const taken = new Map<string, number>()
    const list: Array<Entry<S>> = []
    for (const stroke of strokes) {
      let id = this.ids.get(stroke)
      if (!id) {
        if (fromFile) {
          const base = contentIdOf(stroke)
          const count = (taken.get(base) ?? 0) + 1
          taken.set(base, count)
          id = count === 1 ? base : `${base}-${count}`
        } else {
          id = randomId()
        }
        this.ids.set(stroke, id)
      }
      list.push({ id, stroke })
    }
    return list
  }

  /**
   * First attach: the strokes this device has (from its file) are added unless the document
   * already knows them or they were erased. Returns the page as it is then: with the strokes that
   * exist only in the document, and the strokes of `local` themselves wherever nothing changed.
   */
  attach(local: readonly S[]): S[] {
    const entries = this.assign(local, true)
    const stored = this.entries()
    // The second copies an older app put in come last: only a file that has them too keeps them.
    const copies = this.pageTwice(stored, stored.filter((entry) => entry.framed || !entry.id.startsWith('f')).map((entry) => entry.id))
    const { partner, placed, mine, rest } = this.pair(entries, stored.filter((entry) => !copies.has(entry.id)))
    if (copies.size) {
      const second = this.pair(entries.filter((entry) => !partner.has(entry)), stored.filter((entry) => copies.has(entry.id)))
      second.partner.forEach((twin, entry) => partner.set(entry, twin))
      second.placed.forEach((entry) => placed.add(entry))
      second.mine.forEach((entry) => mine.add(entry))
      rest.push(...second.rest)
    }
    const left = new Set(rest.map((entry) => entry.id))
    const twice = this.pageTwice(rest, stored.filter((entry) => !left.has(entry.id)).map((entry) => entry.id))
    const frame = this.frame()
    this.known = new Map(stored.map((entry) => [entry.id, entry.stroke]))
    this.doc.transact(() => {
      for (const entry of entries) {
        const { stroke } = entry
        const twin = partner.get(entry)
        if (twin) {
          this.ids.set(stroke, twin.id)
          const held = this.strokes.get(twin.id)
          // Moved by somebody since this file was saved: the document has the newer place.
          if (!held || (!placed.has(entry) && !mine.has(entry))) continue
          let json = held.get('j') as string
          if (mine.has(entry) && !this.page?.readOnly) {
            json = this.encode(stroke)
            held.set('j', json)
          }
          this.remember(stroke, twin.id, json)
          this.known.set(twin.id, stroke)
          continue
        }
        // Erased elsewhere (an erase marks the loose ids and the place of the stroke too).
        if (this.dead.has(entry.id) || this.dead.has(looseIdOf(stroke)) || (frame && this.dead.has(placeIdOf(stroke, frame)))) continue
        // The document has one of two equal strokes, the file both.
        const base = entry.id.replace(/-\d+$/u, '')
        for (let count = 2; this.strokes.has(entry.id); count += 1) entry.id = `${base}-${count}`
        if (this.dead.has(entry.id)) continue
        this.ids.set(stroke, entry.id)
        this.put(entry.id, stroke, this.order += 1)
        this.known.set(entry.id, stroke)
      }
    }, INK_LOCAL)
    this.dropCopies(twice)
    const result = this.current().filter((stroke) => !twice.has(this.ids.get(stroke) as string))
    this.known = new Map(result.map((stroke) => [this.ids.get(stroke) as string, stroke]))
    this.lastSnapshot = null
    return result
  }

  private put(id: string, stroke: S, order: number) {
    const entry = new Y.Map<unknown>()
    const json = this.encode(stroke)
    entry.set('j', json)
    entry.set('o', order)
    this.strokes.set(id, entry)
    this.remember(stroke, id, json)
  }

  /**
   * The board's committed strokes changed. The difference to what the document holds becomes
   * adds, erases and moves. Cheap when nothing changed: the same array is skipped, and committed
   * strokes are compared by identity.
   */
  push(strokes: readonly S[]) {
    // The board mutates its array in place (push, splice), so identity of the array says nothing: compare the items.
    const last = this.lastSnapshot
    if (last && last.length === strokes.length && strokes.every((stroke, index) => stroke === last[index])) return
    this.lastSnapshot = strokes.slice()
    const entries = this.assign(strokes, false)
    const now = new Map<string, S>()
    const added: Array<Entry<S>> = []
    for (const entry of entries) {
      now.set(entry.id, entry.stroke)
      const before = this.known.get(entry.id)
      if (!before) added.push(entry)
      else if (before !== entry.stroke) added.push(entry)
    }
    const removed: Array<Entry<S>> = []
    for (const [id, stroke] of this.known) if (!now.has(id)) removed.push({ id, stroke })
    if (!added.length && !removed.length) return

    // A removed stroke and an added stroke that are the same shape shifted by a constant are a move.
    const moves: Array<{ id: string; stroke: S }> = []
    const freshAdds: Array<Entry<S>> = []
    const unmatched = new Map<string, Entry<S>[]>()
    const removedById = new Map(removed.map((entry) => [entry.id, entry]))
    for (const entry of removed) {
      const key = shapeKey(entry.stroke)
      unmatched.set(key, [...(unmatched.get(key) ?? []), entry])
    }
    for (const entry of added) {
      if (this.known.has(entry.id)) {
        // Same id, new object: the board replaced the stroke in place (resized, recoloured).
        moves.push({ id: entry.id, stroke: entry.stroke })
        continue
      }
      const candidates = unmatched.get(shapeKey(entry.stroke))
      const index = candidates ? candidates.findIndex((candidate) => translationOf(candidate.stroke, entry.stroke)) : -1
      if (candidates && index >= 0) {
        const [match] = candidates.splice(index, 1)
        removedById.delete(match.id)
        this.ids.set(entry.stroke, match.id)
        moves.push({ id: match.id, stroke: entry.stroke })
      } else {
        freshAdds.push(entry)
      }
    }

    this.doc.transact(() => {
      for (const { id, stroke } of removedById.values()) this.bury(id, stroke)
      for (const { id, stroke } of moves) {
        const entry = this.strokes.get(id)
        const before = this.known.get(id)
        // An equal copy the board made of the stroke is no change, also when the page has grown since it was written.
        if (!entry || (before && this.isCopy(before, stroke))) continue
        const json = this.encode(stroke)
        if (entry.get('j') !== json) entry.set('j', json)
        this.remember(stroke, id, json)
      }
      for (const { id, stroke } of freshAdds) this.put(id, stroke, Date.now() * 1000 + (this.order = (this.order + 1) % 1000))
    }, INK_LOCAL)
    // Ids may have been re-pointed by move matching, so the map is rebuilt from the objects.
    this.known = new Map()
    for (const stroke of strokes) this.known.set(this.ids.get(stroke) as string, stroke)
    void now
  }

  private observe(events: Array<Y.YEvent<any>>, transaction: Y.Transaction) {
    if (transaction.origin === INK_LOCAL) return
    const arrived: Array<StoredEntry<S>> = []
    const removed: S[] = []
    const replaced: Array<{ from: S; to: S }> = []
    const touched = new Set<string>()
    for (const event of events) {
      if (event.target === this.strokes) {
        for (const [id, change] of event.keys) {
          if (change.action === 'delete') {
            const old = this.known.get(id)
            this.known.delete(id)
            if (old) removed.push(old)
          } else {
            touched.add(id)
          }
        }
      } else if (event.path.length === 1) {
        touched.add(String(event.path[0]))
      }
    }
    for (const id of touched) {
      const entry = this.strokes.get(id)
      if (!entry) continue
      const before = this.known.get(id)
      const stroke = this.read(id, entry)
      if (!stroke || stroke === before) continue
      if (before) {
        this.known.set(id, stroke)
        replaced.push({ from: before, to: stroke })
      } else {
        arrived.push({ id, stroke, framed: !this.unframed.has(stroke) })
      }
    }
    const twice = this.pageTwice(arrived, this.known.keys())
    // Not inside the change that is just being taken in.
    if (twice.size) globalThis.setTimeout(() => this.dropCopies(twice), 0)
    const added = arrived.filter((entry) => !twice.has(entry.id)).map((entry) => {
      this.known.set(entry.id, entry.stroke)
      return entry.stroke
    })
    if (added.length || removed.length || replaced.length) this.onRemote({ added, removed, replaced })
  }

  /** Loose ids of the strokes in the document (the ink basis: what both a file and the share hold). */
  looseIds(): string[] {
    return this.current().map((stroke) => looseIdOf(stroke))
  }

  /**
   * Strokes erased while no session ran: in `basis` (both had them at the last sync) but gone from the local copy.
   * They are erased in the document too. Call before attach.
   */
  eraseMissing(local: readonly S[], basis: ReadonlySet<string>) {
    if (!basis.size) return 0
    const { rest } = this.pair(this.assign(local, true), this.entries())
    const gone = rest.filter(({ stroke }) => looseIdsAround(stroke).some((loose) => basis.has(loose)))
    if (!gone.length) return 0
    this.doc.transact(() => {
      for (const { id, stroke } of gone) {
        this.bury(id, stroke)
        this.known.delete(id)
      }
    }, INK_LOCAL)
    return gone.length
  }

  /**
   * Called by the board after it applied a remote change, so its next push does not echo it back. What this person changed or
   * erased a moment before and has not been pushed yet stays known: the next push then sends it as the change it is. Forgotten,
   * a changed stroke was added next to the old one, and an erased one came back.
   */
  acknowledge(strokes: readonly S[]) {
    const known = new Map<string, S>()
    let waiting = false
    for (const stroke of strokes) {
      const id = this.ids.get(stroke)
      if (id) known.set(id, stroke)
      else waiting = true
    }
    for (const [id, stroke] of this.known) if (!known.has(id) && this.strokes.has(id)) { known.set(id, stroke); waiting = true }
    this.known = known
    this.lastSnapshot = waiting ? null : strokes.slice()
  }
}
