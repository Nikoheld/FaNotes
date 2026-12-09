// Paragraph-level merge of two versions of one scene, for sync. Every
// paragraph carries a version vector (device → edit count). For each
// paragraph id:
//   - one version's vector dominates the other's → that version wins;
//   - the vectors are concurrent (both devices changed it) → the version with
//     the larger vector sum (then the larger content string) keeps the id, and
//     the other is kept right after it as a new paragraph marked `conflictOf`;
//   - an edit concurrent with a delete keeps the edit;
//   - present on one side only → kept (a new paragraph or a tombstone).
// The result is the same whichever side is "local", so two devices that merge
// each other's versions converge, and no text is ever dropped.
import { SCENE_FORMAT, type BinderNode, type Comment, type NodeTombstone, type Paragraph, type Scene, type StoryManifest } from './types'

type Order = 'equal' | 'left' | 'right' | 'concurrent'

export const compareVectors = (left: Record<string, number>, right: Record<string, number>): Order => {
  let leftAhead = false
  let rightAhead = false
  for (const device of new Set([...Object.keys(left), ...Object.keys(right)])) {
    const a = left[device] ?? 0
    const b = right[device] ?? 0
    if (a > b) leftAhead = true
    if (b > a) rightAhead = true
  }
  if (leftAhead && rightAhead) return 'concurrent'
  if (leftAhead) return 'left'
  if (rightAhead) return 'right'
  return 'equal'
}

export const mergeVectors = (left: Record<string, number>, right: Record<string, number>) => {
  const out: Record<string, number> = { ...left }
  for (const [device, count] of Object.entries(right)) out[device] = Math.max(out[device] ?? 0, count)
  return out
}

const content = (paragraph: Paragraph) => JSON.stringify([paragraph.deleted ? 1 : 0, paragraph.style, paragraph.align ?? '', paragraph.lang ?? '', paragraph.breakBefore ?? '', paragraph.runs])
const vectorSum = (vector: Record<string, number>) => Object.values(vector).reduce((sum, count) => sum + count, 0)

/** Deterministic preference between two concurrent versions. */
const prefer = (left: Paragraph, right: Paragraph) => {
  const sums = vectorSum(left.v) - vectorSum(right.v)
  if (sums !== 0) return sums > 0 ? left : right
  return content(left) >= content(right) ? left : right
}

/** A stable short hash, so both devices give the kept copy the same id. */
const shortHash = (value: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(36).padStart(7, '0')
}

export type SceneMerge = { scene: Scene; conflicts: number; changedFromLeft: boolean; changedFromRight: boolean }

/**
 * `pickComment` decides between two live copies of one comment id (default: the left one). Crash recovery
 * passes a picker that keeps the disk copy unless the journal really changed the comment.
 */
export const mergeScenes = (left: Scene, right: Scene, pickComment: (left: Comment, right: Comment) => Comment = (a) => a): SceneMerge => {
  const leftById = new Map(left.paragraphs.map((paragraph) => [paragraph.id, paragraph]))
  const rightById = new Map(right.paragraphs.map((paragraph) => [paragraph.id, paragraph]))
  const merged: Paragraph[] = []
  let conflicts = 0
  for (const id of new Set([...leftById.keys(), ...rightById.keys()])) {
    const a = leftById.get(id)
    const b = rightById.get(id)
    if (!a || !b) {
      merged.push({ ...(a ?? b)! })
      continue
    }
    const order = compareVectors(a.v, b.v)
    if (order === 'left' || (order === 'equal' && content(a) === content(b))) {
      merged.push({ ...a })
      continue
    }
    if (order === 'right') {
      merged.push({ ...b })
      continue
    }
    if (content(a) === content(b)) {
      merged.push({ ...a, v: mergeVectors(a.v, b.v) })
      continue
    }
    // Both changed it. An edit wins over a delete; two edits are both kept.
    if (a.deleted || b.deleted) {
      const kept = a.deleted ? b : a
      merged.push({ ...kept, v: mergeVectors(a.v, b.v) })
      continue
    }
    const winner = prefer(a, b)
    const other = winner === a ? b : a
    conflicts += 1
    merged.push({ ...winner, v: mergeVectors(a.v, b.v) })
    const copyId = `${id.slice(0, 24)}x${shortHash(content(other))}`
    if (!leftById.has(copyId) && !rightById.has(copyId)) {
      merged.push({ ...other, id: copyId, key: `${winner.key}V${shortHash(copyId).replace(/0+$/u, '') || 'V'}`, conflictOf: id })
    }
  }
  merged.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.id.localeCompare(y.id)))
  const footnotes = { ...(right.footnotes ?? {}), ...(left.footnotes ?? {}) }
  const comments: Record<string, Comment> = { ...(right.comments ?? {}), ...(left.comments ?? {}) }
  for (const [id, mine] of Object.entries(left.comments ?? {})) {
    const theirs = right.comments?.[id]
    if (theirs) comments[id] = mergeCommentRecord(mine, theirs, pickComment)
  }
  const scene: Scene = {
    format: SCENE_FORMAT,
    id: left.id,
    paragraphs: merged,
    ...(Object.keys(footnotes).length ? { footnotes } : {}),
    ...(Object.keys(comments).length ? { comments } : {}),
  }
  const same = (x: Scene, y: Scene) => JSON.stringify(x.paragraphs) === JSON.stringify(y.paragraphs)
  return { scene, conflicts, changedFromLeft: !same(scene, left), changedFromRight: !same(scene, right) }
}

/**
 * Bumps this writer's counter on every paragraph that differs from the last
 * saved version (text, style, order, deletion). Run before each save.
 */
export const stampEdits = (current: Scene, saved: Scene | null, writer: string): Scene => {
  const before = new Map((saved?.paragraphs ?? []).map((paragraph) => [paragraph.id, paragraph]))
  let changed = false
  const paragraphs = current.paragraphs.map((paragraph) => {
    const previous = before.get(paragraph.id)
    if (previous && previous.key === paragraph.key && content(previous) === content(paragraph)) {
      // Unchanged, but the saved copy may carry newer counters (saved while this was being edited elsewhere in the doc).
      if (compareVectors(previous.v, paragraph.v) === 'equal') return paragraph
      changed = true
      return { ...paragraph, v: mergeVectors(previous.v, paragraph.v) }
    }
    changed = true
    const base = previous ? mergeVectors(previous.v, paragraph.v) : paragraph.v
    return { ...paragraph, v: { ...base, [writer]: (base[writer] ?? 0) + 1 } }
  })
  // A paragraph that is gone without a tombstone would come back on the next
  // merge with a device that still has it; record the delete.
  const present = new Set(current.paragraphs.map((paragraph) => paragraph.id))
  for (const previous of saved?.paragraphs ?? []) {
    if (present.has(previous.id)) continue
    changed = true
    paragraphs.push({ id: previous.id, key: previous.key, style: previous.style, runs: [], deleted: true, v: { ...previous.v, [writer]: (previous.v[writer] ?? 0) + 1 } })
  }
  if (!changed) return current
  paragraphs.sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.id.localeCompare(y.id)))
  return { ...current, paragraphs }
}

/**
 * A scene that left the document (an undone split): the same file with a
 * tombstone for every paragraph, so its text is not adopted a second time
 * as a stray scene. A paragraph another device edited meanwhile wins on merge.
 */
export const retireScene = (saved: Scene, writer: string): Scene => ({
  format: SCENE_FORMAT,
  id: saved.id,
  paragraphs: saved.paragraphs.map((paragraph) => (paragraph.deleted
    ? paragraph
    : { id: paragraph.id, key: paragraph.key, style: paragraph.style, runs: [], deleted: true, v: { ...paragraph.v, [writer]: (paragraph.v[writer] ?? 0) + 1 } })),
})


// ── Comment tombstones ─────────────────────────────────────────────────────

/**
 * A deleted comment stays in the scene as a tombstone that keeps the text it had
 * (`deleted: true`; an older tombstone with empty text counts as "any version").
 * The tombstone removes a live copy only when that copy is unchanged since the
 * deletion; a comment the other device edited afterwards is kept.
 */
export const commentRemoved = (live: Comment, tombstone: Comment) => (
  tombstone.text === '' || (live.text === tombstone.text && live.author === tombstone.author && live.at === tombstone.at)
)

/** Two records of one comment id. `pick` decides between two live ones (and two tombstones, by larger JSON). */
export const mergeCommentRecord = (a: Comment, b: Comment, pick: (a: Comment, b: Comment) => Comment): Comment => {
  if (Boolean(a.deleted) !== Boolean(b.deleted)) {
    const [live, tombstone] = a.deleted ? [b, a] : [a, b]
    return commentRemoved(live, tombstone) ? tombstone : live
  }
  if (a.deleted) return JSON.stringify(a) >= JSON.stringify(b) ? a : b
  return pick(a, b)
}

// ── Binder tombstones ──────────────────────────────────────────────────────

const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().filter((key) => (value as Record<string, unknown>)[key] !== undefined).map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

/** What a binder node looked like (without its children), to tell later whether it was changed. */
export const nodeFingerprint = (node: BinderNode) => {
  const { children: _children, ...own } = node
  return shortHash(canonical(own))
}

const flatNodes = (nodes: readonly BinderNode[], into = new Map<string, BinderNode>()) => {
  for (const node of nodes) {
    into.set(node.id, node)
    if (node.children) flatNodes(node.children, into)
  }
  return into
}

const isTombstoneRecord = (value: unknown): value is NodeTombstone => (
  Boolean(value) && typeof value === 'object' && typeof (value as NodeTombstone).at === 'string' && typeof (value as NodeTombstone).fp === 'string'
)

/**
 * The manifest to save: `next` plus a tombstone for every binder node `previous` had and `next`
 * no longer has, and a `back` mark where a tombstoned node is in the binder again. Another device
 * merging this manifest removes such a node only if it is unchanged since (same fingerprint).
 */
export const withRemovalTombstones = (previous: StoryManifest | null, next: StoryManifest): StoryManifest => {
  const nextNodes = flatNodes(next.binder)
  const removed: Record<string, NodeTombstone> = { ...(next.removed ?? {}) }
  let changed = false
  if (previous) {
    for (const [id, node] of flatNodes(previous.binder)) {
      if (nextNodes.has(id)) continue
      const known = removed[id]
      if (known && !known.back && known.fp === nodeFingerprint(node)) continue
      removed[id] = { at: next.updatedAt, fp: nodeFingerprint(node), ...(node.title ? { title: node.title } : {}) }
      changed = true
    }
  }
  for (const [id, mark] of Object.entries(removed)) {
    if (nextNodes.has(id) && !mark.back) {
      removed[id] = { ...mark, at: next.updatedAt, back: true }
      changed = true
    }
  }
  return changed ? { ...next, removed } : next
}

const mergeRemoved = (newer: unknown, older: unknown): Record<string, NodeTombstone> | undefined => {
  const out: Record<string, NodeTombstone> = {}
  for (const source of [older, newer]) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) continue
    for (const [id, value] of Object.entries(source)) {
      if (!isTombstoneRecord(value)) continue
      const current = out[id]
      if (!current || value.at > current.at || (value.at === current.at && JSON.stringify(value) > JSON.stringify(current))) out[id] = value
    }
  }
  const ids = Object.keys(out).sort()
  return ids.length ? Object.fromEntries(ids.map((id) => [id, out[id]])) : undefined
}

/** Drops the nodes a tombstone covers (unchanged since the deletion); their surviving children move up. */
const applyRemoved = (nodes: readonly BinderNode[], removed: Record<string, NodeTombstone> | undefined): BinderNode[] => {
  if (!removed) return [...nodes]
  const out: BinderNode[] = []
  for (const node of nodes) {
    const children = node.children ? applyRemoved(node.children, removed) : undefined
    const mark = removed[node.id]
    if (mark && !mark.back && mark.fp === nodeFingerprint(node)) out.push(...(children ?? []))
    else out.push(children ? { ...node, children } : node)
  }
  return out
}

// ── Manifest merge ─────────────────────────────────────────────────────────

type BinderRecord = { id: string; children?: BinderRecord[] } & Record<string, unknown>

const binderIds = (nodes: readonly BinderRecord[], into = new Set<string>()) => {
  for (const node of nodes) {
    into.add(node.id)
    if (Array.isArray(node.children)) binderIds(node.children, into)
  }
  return into
}

/**
 * The newer binder decides structure, titles and attributes; every node only
 * the older one has is kept, at its place among its older siblings. Nothing
 * is dropped, so a node deleted on one side and edited on the other stays.
 */
const mergeBinders = (newer: readonly BinderRecord[], older: readonly BinderRecord[]): BinderRecord[] => {
  const inNewer = binderIds(newer)
  const placed = new Set<string>()
  // Older-only nodes with their older-only descendants.
  const olderOnly = (node: BinderRecord): BinderRecord => {
    placed.add(node.id)
    const out: BinderRecord = { ...node }
    if (Array.isArray(node.children)) out.children = node.children.filter((child) => !inNewer.has(child.id) && !placed.has(child.id)).map(olderOnly)
    return out
  }
  const olderChildren = new Map<string | null, BinderRecord[]>()
  const indexOlder = (nodes: readonly BinderRecord[], parent: string | null) => {
    olderChildren.set(parent, [...nodes])
    for (const node of nodes) if (Array.isArray(node.children)) indexOlder(node.children, node.id)
  }
  indexOlder(older, null)
  /** Inserts a parent's older-only children after their nearest older sibling that is already in the list. */
  const weave = (list: BinderRecord[], parent: string | null): BinderRecord[] => {
    const extra = olderChildren.get(parent) ?? []
    const out = [...list]
    let anchor: string | null = null
    for (const node of extra) {
      if (inNewer.has(node.id)) { anchor = node.id; continue }
      if (placed.has(node.id)) continue
      const kept = olderOnly(node)
      const at = anchor === null ? -1 : out.findIndex((entry) => entry.id === anchor)
      out.splice(at + 1, 0, kept)
      anchor = node.id
    }
    return out
  }
  const walk = (nodes: readonly BinderRecord[], parent: string | null): BinderRecord[] => {
    const own: BinderRecord[] = []
    for (const node of nodes) {
      if (placed.has(node.id)) continue
      placed.add(node.id)
      const out: BinderRecord = { ...node }
      const children = walk(Array.isArray(node.children) ? node.children : [], node.id)
      if (Array.isArray(node.children) || children.length) out.children = children
      own.push(out)
    }
    return weave(own, parent)
  }
  return walk(newer, null)
}

const unionList = (first: unknown, second: unknown): string[] | undefined => {
  const lists = [first, second].filter((value): value is unknown[] => Array.isArray(value))
  if (!lists.length) return undefined
  const out: string[] = []
  const seen = new Set<string>()
  for (const list of lists) for (const value of list) if (typeof value === 'string' && !seen.has(value)) { seen.add(value); out.push(value) }
  return out
}

export type ManifestMerge = { manifest: StoryManifest; changedFromLeft: boolean; changedFromRight: boolean }

/**
 * Merges two versions of `story.json`. The version with the newer `updatedAt`
 * (ties: the larger JSON, so both devices pick the same) gives titles,
 * attributes, page setup, goals and styles; styles only the older one has are
 * kept. The binder is merged by node id (see `mergeBinders`), the story
 * dictionary and ignored findings are unioned. Fields this version of the app
 * does not know are carried over. The result is the same whichever side is
 * "left", so two devices converge.
 */
export const mergeManifests = (left: StoryManifest, right: StoryManifest): ManifestMerge => {
  const leftJson = JSON.stringify(left)
  const rightJson = JSON.stringify(right)
  const leftNewer = left.updatedAt !== right.updatedAt ? left.updatedAt > right.updatedAt : leftJson >= rightJson
  const newer = leftNewer ? left : right
  const older = leftNewer ? right : left
  const merged = { ...older, ...newer } as StoryManifest & Record<string, unknown>
  merged.createdAt = older.createdAt && older.createdAt < newer.createdAt ? older.createdAt : newer.createdAt
  merged.updatedAt = newer.updatedAt
  if (newer.styles || older.styles) merged.styles = { ...(older.styles ?? {}), ...(newer.styles ?? {}) }
  const removed = mergeRemoved(newer.removed, older.removed)
  if (removed) merged.removed = removed
  else delete merged.removed
  merged.binder = applyRemoved(mergeBinders((newer.binder ?? []) as unknown as BinderRecord[], (older.binder ?? []) as unknown as BinderRecord[]) as unknown as BinderNode[], removed)
  const dictionary = unionList(newer.dictionary, older.dictionary)
  if (dictionary) merged.dictionary = dictionary
  const ignored = unionList(newer.ignored, older.ignored)
  if (ignored) merged.ignored = ignored
  const json = JSON.stringify(merged)
  return { manifest: merged, changedFromLeft: json !== leftJson, changedFromRight: json !== rightJson }
}
