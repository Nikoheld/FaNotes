'use strict'

// A loose `X.famd` beside the archive `X.fanote` of a typed note (docs/FANOTE_FORMAT.md 11.6). Up to 2026.12.1 the
// desktop did not find the handwriting inside such an archive and wrote ink, text boxes, marks and links beside it. This
// decides what the archive's `note.famd` becomes. Nothing is dropped: what cannot be united is named in `copy` and has
// to stay visible as a conflict copy.

const { createHash } = require('node:crypto')
const famd = require('./famd.cjs')
const { uniteArrivedInk } = require('./ink-arrival.cjs')
const { frameOf, idOf, pairStrokes, signature } = require('./inkStrokeMatch.mjs')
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

/**
 * How two drawings that each app wrote in its own way lie on each other: strokes are the same by their place on the paper and
 * by what was drawn (inkStrokeMatch.mjs). `lacks`: how many strokes of the archive the loose file has not; `shared`: how many
 * it has, `more`: how many only it has. `sure`: the others are other strokes, not the same ones moved, and nothing else in the drawings is at odds.
 */
const compareInk = (held, loose) => {
  const [a, b] = [held?.strokes ?? [], loose?.strokes ?? []]
  const plain = (list) => Array.isArray(list) && list.every((stroke) => Array.isArray(stroke?.points) && stroke.points.length && stroke.points.every((point) => Number.isFinite(point?.x) && Number.isFinite(point?.y)))
  const unsure = { sure: false, more: 0, lacks: strokesOf(held).length, shared: 0 }
  if (!plain(a) || !plain(b)) return unsure
  const [here, there] = [frameOf(held), frameOf(loose)]
  if (Boolean(here) !== Boolean(there)) return unsure
  const unit = { w: 1000, h: 1000, ox: 0, oy: 0 }
  const looks = (list) => list.map((stroke) => signature(stroke, true))
  const { pairs, moved } = pairStrokes(b, there ?? unit, looks(b), a, here ?? unit, looks(a))
  const paired = new Set(pairs)
  const alone = a.filter((_stroke, index) => !paired.has(index))
  const ids = new Set(alone.map(idOf).filter(Boolean))
  const lists = Object.keys(loose ?? {}).filter((key) => key !== 'strokes' && key !== 'inkHistory' && Array.isArray(loose[key]) && loose[key].length)
  return {
    sure: !moved && !b.some((stroke, index) => pairs[index] < 0 && ids.has(idOf(stroke)))
      && lists.every((key) => stable(loose[key]) === stable(held?.[key])) && stable(loose?.pdfLayout) === stable(held?.pdfLayout),
    more: pairs.filter((index) => index < 0).length,
    lacks: alone.length + strokesOf(held).length - a.length,
    shared: paired.size - (paired.has(-1) ? 1 : 0),
  }
}

/** The `more` strokes of the loose drawing on the page of the archive. The same on every device; null when nobody can say how they lie. */
const joinInk = (held, loose, more) => {
  const ids = new Map()
  const newId = () => { const number = ids.size; const id = createHash('sha256').update(`${number}\n${stable(loose)}`).digest('hex').slice(0, 32); ids.set(id, number); return id }
  const result = uniteArrivedInk(null, loose, held, newId)
  // Counted: a stroke in another colour on top of one of the archive is not the same one, and none may be missing here.
  if (result.kind === 'united') return result.added === more ? result.ink : null
  return result.kind === 'same' && !more ? held : null
}

/** Whether the archive has a box, mark or link that the loose file neither has (perhaps edited) nor deleted. */
const lacksItems = (loose, held) => {
  const deleted = new Map((loose.textFieldTombstones ?? []).map((item) => [item.id, item.deletedAt]))
  return ['textFields', 'annotations', 'noteLinks'].some((key) => {
    const have = new Set((loose[key] ?? []).map((item) => item.id))
    return (held[key] ?? []).some((item) => !have.has(item.id) && !(key === 'textFields' && deleted.get(item.id) >= (item.updatedAt ?? 0)))
  })
}

/** Both payloads in one, or null when something of the older one would be lost. `joined`: the drawing of both, where it is known. */
const unite = (newer, older, joined = null) => {
  let ink = joined ?? newer.ink
  if (joined) { /* has the strokes of both */ } else if (!famd.inkHasMarks(newer.ink)) ink = famd.inkHasMarks(older.ink) ? older.ink : newer.ink ?? older.ink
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
  // The paper of a sheet that is empty, while the archive has handwriting, was not chosen for that handwriting.
  const empty = !famd.inkHasMarks(left.payload.ink) && famd.inkHasMarks(right.payload.ink)
  const last = !empty && timeOf(left.payload) > timeOf(right.payload) ? left.payload : right.payload
  const both = unite(newer, older)
  let united = both && withPaperOf(last, both)
  if (!united) {
    // A version that did not find the handwriting in the archive showed an empty sheet: what was drawn there is newer, and is
    // not all there is. So both go into the archive's page, when it is certain which strokes are the same.
    const ink = compareInk(right.payload.ink, left.payload.ink)
    const sameText = [body, right.markdown].some((text) => lines(left.markdown) === lines(text))
    const joined = ink.sure && sameText && famd.inkHasMarks(right.payload.ink) && famd.inkHasMarks(left.payload.ink) ? joinInk(right.payload.ink, left.payload.ink, ink.more) : null
    const all = joined && unite(right.payload, left.payload, joined)
    // The paper of a sheet without any of the note's strokes was not chosen for them.
    united = all && withPaperOf(ink.shared ? last : right.payload, all)
    // Only a file that lacks nothing of the archive may take its place.
    if (!united) return looseIsNewer && ink.sure && !ink.lacks && !lacksItems(left.payload, right.payload) ? { next: write(left.payload, looseText), copy: 'held' } : { next: null, copy: 'loose' }
  }
  // The same as in the archive: it is not written again only because this app rounds in another way.
  const said = (payload) => payloadOf({ payload: Object.fromEntries(Object.entries(payload).filter(([, value]) => !Array.isArray(value) || value.length)) })
  if (said(united) === said(right.payload)) return { next: null, copy: null }
  const updatedAt = (Date.parse(older.updatedAt) || 0) > (Date.parse(newer.updatedAt) || 0) ? older.updatedAt : newer.updatedAt
  const next = write({ ...united, updatedAt }, looseText)
  return payloadOf(famd.parseFamd(next.toString('utf8'))) === payloadOf(right) ? { next: null, copy: null } : { next, copy: null }
}

/** No content: times, statistics, undo steps, and what the merge calls derived (`INK_DERIVED` in src/lib/sync/autoMerge.ts). */
const NO_CONTENT = new Set(['updatedAt', 'pageStats', 'inkHistory',
  'searchTranscript', 'transcriptUpdatedAt', 'transcriptMode', 'recognitionPreference', 'detectedRecognitionMode',
  'mathSolverEnabled', 'mathSolverHistory', 'overlayQuality', 'overlayQualityZoom'])
/** Say where the strokes lie: missing on one side only is another place too, also on an empty sheet. */
const PLACE = ['sourceWidth', 'sourceHeight', 'sourceOriginX', 'sourceOriginY']
const SIDE_PAGES = 'fanotes-pdf-side-pages'
const isRecord = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const says = (value) => value !== undefined && value !== null && !(Array.isArray(value) && !value.length)

/** Every item of `held` is in `loose` with the same content, equal ones as often. */
const hasItems = (loose, held) => {
  const count = new Map()
  for (const item of loose) { const key = stable(isRecord(item) ? without(item, 'updatedAt') : item); count.set(key, (count.get(key) ?? 0) + 1) }
  return held.every((item) => {
    const key = stable(isRecord(item) ? without(item, 'updatedAt') : item)
    const left = count.get(key) ?? 0
    count.set(key, left - 1)
    return left > 0
  })
}
/** Every field of `held` is in `loose`: a list with all its items, anything else with the same value. */
const hasFields = (loose, held, own = {}) => Object.entries(held).every(([key, value]) => {
  if (NO_CONTENT.has(key) || !says(value)) return true
  if (own[key]) return own[key](loose[key], value)
  if (Array.isArray(value)) return Array.isArray(loose[key]) && hasItems(loose[key], value)
  return stable(loose[key]) === stable(value)
})
const hasInk = (loose, held) => {
  if (!isRecord(held)) return stable(loose) === stable(held)
  if (!isRecord(loose)) return false
  if (PLACE.some((key) => stable(loose[key]) !== stable(held[key]))) return false
  if (held.kind !== SIDE_PAGES) return hasFields(loose, held)
  const pages = (list) => new Map((Array.isArray(list) ? list : []).map((entry) => [entry?.page, entry]))
  return hasFields(loose, held, {
    ink: (mine, theirs) => {
      if (!Array.isArray(theirs)) return stable(mine) === stable(theirs)
      const [here, there] = [pages(mine), pages(theirs)]
      // The same page twice: nobody can say which of them counts.
      return Array.isArray(mine) && there.size === theirs.length && here.size === mine.length
        && [...there].every(([page, entry]) => isRecord(entry) && isRecord(here.get(page)) && hasFields(here.get(page), entry, { ink: hasInk }))
    },
  })
}

/** Whether both have the same typed text. */
const sameTyped = (one, other) => { try { return lines(famd.stripFamdPayload(one)) === lines(famd.stripFamdPayload(other)) } catch { return false } }

/**
 * Whether the `.famd` text `loose` contains everything of `held` (FANOTE_FORMAT.md 11.3): only then it may take its place in
 * the archive of a PDF. By content, never by id alone, and also the fields this version does not know. False in doubt.
 */
const containsHandwriting = (loose, held) => {
  try {
    if (!sameTyped(loose, held)) return false
    const [mine, theirs] = [famd.parseFamd(loose, { raw: true }), famd.parseFamd(held, { raw: true })]
    if (!mine.payload || (!theirs.payload && famd.famdLooksStored(held))) return false
    if (!theirs.payload) return true
    // The frame says how the strokes of a turned page are read. Also without any: new ones would lie elsewhere (11.3).
    if (stable(mine.payload.pdfFrame) !== stable(theirs.payload.pdfFrame)) return false
    // As stored: what this version would drop counts too. The two files may be packed in another way.
    return hasFields(mine.stored, without(theirs.stored, 'schema'), { ink: hasInk })
  } catch { return false }
}

module.exports = { containsHandwriting, planCompanion, sameTyped, strokesOf }
