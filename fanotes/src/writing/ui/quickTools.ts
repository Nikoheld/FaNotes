// Small pure helpers for the writing mode's keyboard tools: the quick scene
// switcher (ranking), keyboard reordering in the binder, comment navigation
// and the scene template (what a new scene takes over).
import type { Doc, Selection } from '../editor/doc'
import { comparePos } from '../editor/doc'
import { TRASH_ID, parentOf, walkBinder, type DropPosition } from '../model/binder'
import type { BinderNode } from '../model/types'

export type SwitchEntry = { id: string; kind: 'scene' | 'chapter' | 'part'; title: string; chapter: string; synopsis: string; excluded: boolean }

/** Every scene, chapter and part in reading order (the trash and what is in it are left out). */
export const switchEntries = (binder: BinderNode[]): SwitchEntry[] => {
  const out: SwitchEntry[] = []
  const walk = (nodes: BinderNode[], chapter: string, excluded: boolean) => {
    for (const node of nodes) {
      if (node.id === TRASH_ID) continue
      const off = excluded || Boolean(node.exclude)
      if (node.kind === 'scene') out.push({ id: node.id, kind: 'scene', title: node.title, chapter, synopsis: node.synopsis ?? '', excluded: off })
      else {
        const container = node.kind === 'chapter' || node.kind === 'part'
        if (container) out.push({ id: node.id, kind: node.kind as 'chapter' | 'part', title: node.title, chapter, synopsis: node.synopsis ?? '', excluded: off })
        walk(node.children ?? [], container ? node.title : chapter, off)
      }
    }
  }
  walk(binder, '', false)
  return out
}

const fold = (text: string) => text.toLocaleLowerCase().normalize('NFD').replace(/\p{M}+/gu, '')

/** Entries that match every word of the query (title best, then chapter and synopsis); reading order within a rank. */
export const rankEntries = (entries: SwitchEntry[], query: string, limit = 40): SwitchEntry[] => {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return entries.slice(0, limit)
  const scored: Array<{ entry: SwitchEntry; score: number; index: number }> = []
  entries.forEach((entry, index) => {
    const title = fold(entry.title)
    const rest = fold(`${entry.chapter} ${entry.synopsis}`)
    let score = entry.kind === 'scene' ? 0.5 : 0
    for (const word of words) {
      const at = title.indexOf(word)
      if (at === 0 || (at > 0 && /[\s\p{P}]/u.test(title[at - 1]))) score += 3
      else if (at > 0) score += 2
      else if (rest.includes(word)) score += 1
      else return
    }
    scored.push({ entry, score, index })
  })
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.slice(0, limit).map((item) => item.entry)
}

/**
 * Where Alt+Up/Down puts a node: past the neighbouring sibling, or, at the edge
 * of its chapter, into the neighbouring chapter. The caller validates with moveNode.
 */
export const keyboardMove = (binder: BinderNode[], id: string, direction: -1 | 1): { targetId: string; position: DropPosition } | null => {
  if (id === TRASH_ID) return null
  const parent = parentOf(binder, id)
  const siblings = (parent ? parent.children : binder) ?? []
  const index = siblings.findIndex((node) => node.id === id)
  if (index < 0) return null
  const next = siblings[index + direction]
  if (next && next.id !== TRASH_ID) return { targetId: next.id, position: direction < 0 ? 'before' : 'after' }
  if (next || !parent) return null
  const aunts = parentOf(binder, parent.id)?.children ?? binder
  const neighbour = aunts[aunts.findIndex((node) => node.id === parent.id) + direction]
  if (!neighbour || neighbour.id === TRASH_ID || !neighbour.children) return null
  if (!neighbour.children.length) return { targetId: neighbour.id, position: 'inside' }
  return direction < 0 ? { targetId: neighbour.children[neighbour.children.length - 1].id, position: 'after' } : { targetId: neighbour.children[0].id, position: 'before' }
}

export type CommentSpot = { id: string; sceneId: string; block: string; from: number; to: number }

/** Open (unresolved) comment anchors in manuscript order. */
export const commentSpots = (doc: Doc): CommentSpot[] => {
  const out: CommentSpot[] = []
  const seen = new Set<string>()
  for (const block of doc.flow) {
    if (block.ref.kind !== 'para' || !block.sceneId) continue
    const comments = doc.scenes.get(block.sceneId)?.comments
    if (!comments) continue
    let offset = 0
    const found = new Map<string, { from: number; to: number }>()
    for (const run of block.runs) {
      const id = run.m?.cm ? String(run.m.cm) : null
      const comment = id ? comments[id] : undefined
      if (id && comment && !comment.deleted && !comment.resolved && !seen.has(id)) {
        const entry = found.get(id)
        if (entry) entry.to = offset + run.text.length
        else found.set(id, { from: offset, to: offset + run.text.length })
      }
      offset += run.text.length
    }
    for (const [id, range] of found) { seen.add(id); out.push({ id, sceneId: block.sceneId, block: block.key, ...range }) }
  }
  return out
}

/** The next (or previous) open comment relative to the caret, wrapping around. Null when there is none. */
export const stepComment = (doc: Doc, selection: Selection, direction: -1 | 1): { spot: CommentSpot; index: number; total: number } | null => {
  const spots = commentSpots(doc)
  if (!spots.length) return null
  const start = (spot: CommentSpot) => ({ block: spot.block, offset: spot.from })
  let pick = -1
  if (direction > 0) pick = spots.findIndex((spot) => comparePos(doc, start(spot), selection.head) > 0 && comparePos(doc, start(spot), selection.anchor) > 0)
  else for (let index = spots.length - 1; index >= 0; index -= 1) if (comparePos(doc, start(spots[index]), selection.head) < 0 && comparePos(doc, start(spots[index]), selection.anchor) < 0) { pick = index; break }
  if (pick < 0) pick = direction > 0 ? 0 : spots.length - 1
  return { spot: spots[pick], index: pick + 1, total: spots.length }
}

/** What a new scene takes over from the scene it follows (a scene template: point of view, characters, places, label, word goal). */
export const inheritedSceneMeta = (from: BinderNode): Partial<BinderNode> => ({
  ...(from.pov ? { pov: from.pov } : {}),
  ...(from.characters?.length ? { characters: [...from.characters] } : {}),
  ...(from.places?.length ? { places: [...from.places] } : {}),
  ...(from.label ? { label: from.label } : {}),
  ...(from.goal ? { goal: from.goal } : {}),
})

/** Ids of binder nodes that are not in `before`. */
export const newNodeIds = (binder: BinderNode[], before: Set<string>) => {
  const out: string[] = []
  walkBinder(binder, (node) => { if (!before.has(node.id)) out.push(node.id) })
  return out
}
