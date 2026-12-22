'use strict'

// A loose `X.famd` beside the archive `X.fanote` of a typed note (docs/FANOTE_FORMAT.md 11.6). Up to 2026.12.1 the
// desktop did not find the handwriting inside such an archive and wrote ink, text boxes, marks and links beside it. This
// decides what the archive's `note.famd` becomes. Nothing is dropped: what cannot be united is named in `copy` and has
// to stay visible as a conflict copy.

const famd = require('./famd.cjs')
const layout = require('./fanote-layout.cjs')

const decode = (bytes) => new TextDecoder('utf-8', { fatal: true }).decode(bytes)
const lines = (text) => String(text ?? '').replace(/^\uFEFF/u, '').replace(/\r\n/gu, '\n').trim()
const stable = (value) => JSON.stringify(value, (_key, item) => (item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]])) : item)) ?? ''
const without = (value, ...keys) => Object.fromEntries(Object.entries(value ?? {}).filter(([key]) => !keys.includes(key)))
const timeOf = (payload) => Math.max(Date.parse(payload?.updatedAt) || 0, Date.parse(payload?.ink?.updatedAt) || 0)

/** Every stroke of a drawing, also the ones folded away in sections. */
const strokesOf = (ink) => {
  const found = []
  const walk = (value, depth = 0) => {
    if (!value || typeof value !== 'object' || depth > 24) return
    if (Array.isArray(value)) { for (const item of value) walk(item, depth + 1); return }
    if (Array.isArray(value.points) || Array.isArray(value.figurePaths)) { found.push(value); return }
    for (const key of ['strokes', 'ink', 'hidden', 'sections']) walk(value[key], depth + 1)
  }
  walk(ink)
  return found
}

/** True when `newer` still has every stroke of `older`: it was drawn on from there. Strokes are known by id, else by content. */
const continues = (newer, older) => {
  const [a, b] = [strokesOf(newer), strokesOf(older)]
  const byId = [a, b].every((list) => list.every((stroke) => typeof stroke.id === 'string') && new Set(list.map((stroke) => stroke.id)).size === list.length)
  const keyOf = (stroke) => (byId ? stroke.id : stable(stroke))
  const have = new Set(a.map(keyOf))
  return b.every((stroke) => have.has(keyOf(stroke)))
}

/**
 * True when `one` has every stroke, box and mark of `other` just as it is there (a box it deleted does not count): then it
 * is the note, whatever the times say. A file that was only opened later is no newer drawing. By content, not by id: a
 * stroke moved since is another one.
 */
const holdsAll = (one, other) => {
  const has = (mine, theirs) => {
    const have = new Set((mine ?? []).map((item) => stable(without(item, 'updatedAt'))))
    return (theirs ?? []).every((item) => have.has(stable(without(item, 'updatedAt'))))
  }
  const deleted = new Map((one.textFieldTombstones ?? []).map((item) => [item.id, item.deletedAt]))
  const lists = Object.keys(other.ink ?? {}).filter((key) => key !== 'strokes' && Array.isArray(other.ink[key]))
  // Links are united below; the same link at two places is a change, and only the time can say which one is newer.
  const links = new Map((one.noteLinks ?? []).map((link) => [link.id, stable(link)]))
  return has(strokesOf(one.ink), strokesOf(other.ink))
    && (other.noteLinks ?? []).every((link) => !links.has(link.id) || links.get(link.id) === stable(link))
    && lists.every((key) => Array.isArray(one.ink?.[key]) ? has(one.ink[key], other.ink[key]) : !other.ink[key].length)
    && has(one.textFields, (other.textFields ?? []).filter((box) => !(deleted.get(box.id) >= (box.updatedAt ?? 0))))
    && has(one.annotations, other.annotations)
}

/** Items with an id from both sides, the newer side first, so that uniting the result again changes nothing. Null when one item differs: nobody can say which of the two counts. */
const uniteById = (newer = [], older = [], gone = () => false) => {
  const out = new Map()
  for (const item of [...newer, ...older]) {
    const there = out.get(item.id)
    if (there && stable(without(there, 'updatedAt')) !== stable(without(item, 'updatedAt'))) return null
    if (!there) out.set(item.id, item)
  }
  return [...out.values()].filter((item) => !gone(item))
}

/**
 * The paper of `ink` and of the note. The side with more strokes can be the older one: the paper chosen last counts then,
 * not the one that came with the strokes. Everything that says where a stroke lies stays with the strokes.
 */
const withPaperOf = (last, united) => {
  const chosen = last.paperStyle || last.ink?.paperStyle
  if (!chosen) return united
  return {
    ...united,
    ...(last.paperStyle || united.paperStyle ? { paperStyle: chosen } : {}),
    ...(united.ink && (last.ink?.paperStyle || united.ink.paperStyle) ? { ink: { ...united.ink, paperStyle: chosen } } : {}),
  }
}

/** Both payloads in one, or null when something of the older one would be lost. */
const unite = (newer, older) => {
  let ink = newer.ink
  if (!famd.inkHasMarks(newer.ink)) ink = famd.inkHasMarks(older.ink) ? older.ink : newer.ink ?? older.ink
  else if (famd.inkHasMarks(older.ink) && !continues(newer.ink, older.ink)) return null
  const deleted = new Map()
  for (const { id, deletedAt } of [...(newer.textFieldTombstones ?? []), ...(older.textFieldTombstones ?? [])]) deleted.set(id, Math.max(deleted.get(id) ?? 0, deletedAt))
  const textFields = uniteById(newer.textFields, older.textFields, (box) => deleted.has(box.id) && deleted.get(box.id) >= (box.updatedAt ?? 0))
  const annotations = uniteById(newer.annotations, older.annotations)
  if (!textFields || !annotations) return null
  const both = (key) => [...new Map([...(newer[key] ?? []), ...(older[key] ?? [])].map((item) => [stable(item), item])).values()]
  return {
    ...older, ...newer, ink, textFields, annotations,
    textFieldTombstones: [...deleted].filter(([id]) => !textFields.some((box) => box.id === id)).map(([id, deletedAt]) => ({ id, deletedAt })),
    noteLinks: both('noteLinks'),
    noteBackups: both('noteBackups'),
  }
}

/**
 *   loose      bytes of the loose `X.famd`
 *   held       bytes of the archive's `note.famd`, or null
 *   markdown   bytes of the archive's `note.md`
 * Returns `{ next, copy }`: `next` is the new `note.famd` (null: the archive stays as it is) and `copy` the version that
 * has to stay visible beside the note ('loose', 'held' or null). The same on every device.
 */
const planCompanion = ({ loose, held, markdown }) => {
  const looseText = decode(loose)
  const left = famd.parseFamd(looseText)
  let right = null
  let broken = false
  try {
    const text = held ? decode(held) : null
    right = text === null ? null : famd.parseFamd(text)
    broken = Boolean(text) && famd.famdLooksStored(text) && !right.payload
  } catch { broken = true }
  const body = famd.stripFamdPayload(decode(markdown))
  const inkIds = layout.inkIdsIn(body)
  // The app writes the note's text into the companion too. Another text means an older version of the note, or another
  // note that only has the name: the drawing the note points at tells them apart.
  const ours = !lines(left.markdown) || lines(left.markdown) === lines(body) || (right && lines(left.markdown) === lines(right.markdown))
    || (typeof left.payload?.ink?.id === 'string' && (inkIds.includes(left.payload.ink.id) || left.payload.ink.id === right?.payload?.ink?.id))
    || inkIds.some((id) => layout.inkIdsIn(left.markdown).includes(id))
  const payloadOf = (parsed) => stable({ ...without(parsed.payload, 'updatedAt', 'pageStats'), ink: parsed.payload?.ink ? without(parsed.payload.ink, 'updatedAt') : null })
  const write = (payload, likeText) => Buffer.from(famd.serializeFamd(body, { ...payload, worksheets: famd.worksheetIdsFromMarkdown(body) }, famd.famdEncodingForSave(likeText)), 'utf8')
  if (!right?.payload) {
    if (!left.payload) return { next: null, copy: ours ? null : 'loose' }
    // Handwriting in the archive that cannot be read (here) is not thrown away for the readable one.
    if (broken) return ours ? { next: write(left.payload, looseText), copy: 'held' } : { next: null, copy: 'loose' }
    const same = lines(left.markdown) === lines(body)
    return { next: same ? Buffer.from(loose) : write(left.payload, looseText), copy: ours ? null : 'loose' }
  }
  if (!ours) return { next: null, copy: 'loose' }
  if (!left.payload || payloadOf(left) === payloadOf(right)) return { next: null, copy: null }
  // One side that has all of the other is the note. Else the time decides, and at the same time the archive counts as the
  // newer one: an earlier, interrupted repair ends in the same result.
  const [looseHasAll, archiveHasAll] = [holdsAll(left.payload, right.payload), holdsAll(right.payload, left.payload)]
  const looseIsNewer = looseHasAll === archiveHasAll ? timeOf(left.payload) > timeOf(right.payload) : looseHasAll
  const [newer, older] = looseIsNewer ? [left.payload, right.payload] : [right.payload, left.payload]
  const both = unite(newer, older)
  const united = both && withPaperOf(timeOf(left.payload) > timeOf(right.payload) ? left.payload : right.payload, both)
  if (!united) return looseIsNewer ? { next: write(left.payload, looseText), copy: 'held' } : { next: null, copy: 'loose' }
  const updatedAt = (Date.parse(older.updatedAt) || 0) > (Date.parse(newer.updatedAt) || 0) ? older.updatedAt : newer.updatedAt
  const next = write({ ...united, updatedAt }, looseText)
  return payloadOf(famd.parseFamd(next.toString('utf8'))) === payloadOf(right) ? { next: null, copy: null } : { next, copy: null }
}

module.exports = { planCompanion, strokesOf }
