// Per-box merge of note text boxes (the "Textfeld" tool on PDF and markdown notes).
//
// A note can be open in two windows, on a second device, or in a live share at
// the same time. The old save replaced the whole `textFields` array, so the
// last writer silently deleted every box the others had added or edited. The
// functions here decide box by box instead. They are pure and shared by the
// Electron main process (require), the renderer (import) and the checks.
//
// A box is the sanitised shape of `src/lib/noteTextField.ts`:
//   { id, page, x, y, width, fontSize, text, color?, bold?, updatedAt?, aspect?, side?, form? }
// `aspect` is the sheet height/width that `y` was written against (additive).
// `form` is the exact fit of a box to a form field of a PDF page (additive; a flat object of numbers and strings).
// `updatedAt` is the epoch millisecond of the last edit of that one box. A
// deleted box leaves a tombstone `{ id, deletedAt }` in the payload so a stale
// edit of it can be told apart from a box that never existed.

export const NOTE_TEXT_FIELD_LIMIT = 200
export const NOTE_TEXT_FIELD_TOMBSTONE_LIMIT = 200
/** A tombstone older than this is dropped; a stale window that old has long been reloaded. */
export const NOTE_TEXT_FIELD_TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** A stamp this far ahead of the local clock is clamped, so one skewed device cannot win every conflict. */
export const NOTE_TEXT_FIELD_CLOCK_SKEW_MS = 5 * 60 * 1000

const stampOf = (box) => (box && Number.isFinite(box.updatedAt) ? box.updatedAt : 0)

const byId = (list) => {
  const map = new Map()
  for (const box of list ?? []) map.set(box.id, box)
  return map
}

const FORM_KEYS = ['kind', 'x', 'y', 'w', 'h', 'size', 'baseline', 'gap', 'count', 'cells', 'align', 'name']

/** Two fits are the same when every key holds the same value (missing equals missing). */
export const sameNoteTextFieldForm = (left, right) => {
  if (!left || !right) return !left && !right
  return FORM_KEYS.every((key) => (left[key] ?? null) === (right[key] ?? null))
}

/** Everything the user sees or edits, without the edit time. */
export const sameNoteTextFieldContent = (left, right) => (
  left.page === right.page
  && left.x === right.x
  && left.y === right.y
  && (left.aspect ?? null) === (right.aspect ?? null)
  && left.width === right.width
  && left.fontSize === right.fontSize
  && left.text === right.text
  && (left.color ?? null) === (right.color ?? null)
  && Boolean(left.bold) === Boolean(right.bold)
  && Boolean(left.side) === Boolean(right.side)
  && sameNoteTextFieldForm(left.form, right.form)
)

/**
 * The parts of a box that different edits change on their own. A section edit on a handwriting sheet moves the place
 * of every box below it while another window or device may be typing into one of them; a restyle and typing are just
 * as independent. A merge takes each part from the side that changed it, so a move never takes back typed text and
 * typed text never takes back a move. Only when both sides changed the same part does the newer edit win that part.
 * The place is one part on purpose: `y` is measured against `aspect`, and a drag sets x and y (and maybe the page)
 * together, so they always come from one edit.
 */
const NOTE_TEXT_FIELD_PARTS = [
  {
    keys: ['page', 'side', 'x', 'y', 'aspect', 'width', 'form'],
    same: (left, right) => (
      left.page === right.page
      && Boolean(left.side) === Boolean(right.side)
      && left.x === right.x
      && left.y === right.y
      && (left.aspect ?? null) === (right.aspect ?? null)
      && left.width === right.width
      && sameNoteTextFieldForm(left.form, right.form)
    ),
  },
  { keys: ['text'], same: (left, right) => left.text === right.text },
  { keys: ['fontSize'], same: (left, right) => left.fontSize === right.fontSize },
  { keys: ['color'], same: (left, right) => (left.color ?? null) === (right.color ?? null) },
  { keys: ['bold'], same: (left, right) => Boolean(left.bold) === Boolean(right.bold) },
]

/**
 * Same text and style: whatever differs between the two copies (if anything) is only the place. A box changed only
 * that way (a section edit moved it) never keeps a box alive that the other side deleted.
 */
export const sameNoteTextFieldWords = (left, right) => NOTE_TEXT_FIELD_PARTS.every((part, index) => index === 0 || part.same(left, right))

/** The most characters a box holds; the readers (`famd.cjs`, `src/lib/noteTextField.ts`) cut a longer text. */
const NOTE_TEXT_FIELD_MAX_CHARS = 8000

const isHighSurrogate = (text, at) => at >= 0 && (text.charCodeAt(at) & 0xfc00) === 0xd800
const isLowSurrogate = (text, at) => at < text.length && (text.charCodeAt(at) & 0xfc00) === 0xdc00

/** The one span of `base` that `next` replaced, and what stands there now. Never cuts through an emoji. */
const changedSpan = (base, next) => {
  const most = Math.min(base.length, next.length)
  let from = 0
  while (from < most && base[from] === next[from]) from += 1
  if (isHighSurrogate(base, from - 1)) from -= 1
  let end = 0
  while (end < most - from && base[base.length - 1 - end] === next[next.length - 1 - end]) end += 1
  if (end && isLowSurrogate(base, base.length - end)) end -= 1
  return { from, to: base.length - end, insert: next.slice(from, next.length - end) }
}

/**
 * The text with both edits when they touch different places of `base`, the text both were made from (typing at the start
 * here, a line added at the end there). Null when they touch or overlap: then nothing is guessed and the newer edit wins.
 * The answer does not depend on which side is `local`, so every device comes to the same text.
 */
export const mergeNoteTextFieldTexts = (base, local, remote) => {
  const [first, second] = [changedSpan(base, local), changedSpan(base, remote)].sort((left, right) => left.from - right.from || left.to - right.to)
  if (first.to >= second.from) return null
  const text = base.slice(0, first.from) + first.insert + base.slice(first.to, second.from) + second.insert + base.slice(second.to)
  return text.length > NOTE_TEXT_FIELD_MAX_CHARS ? null : text
}

/**
 * Three-way merge of one box both sides changed since `base`, part by part (see NOTE_TEXT_FIELD_PARTS). A part only
 * one side changed comes from that side; a part both changed comes from the newer edit (a tie keeps `local`), except a
 * text changed in different places: it keeps both edits (mergeNoteTextFieldTexts). The result carries the newer stamp. `stamp` reads an edit time (the main process clamps stamps from a clock far ahead).
 */
export const combineNoteTextFields = (base, local, remote, stamp = stampOf) => {
  const localNewer = stamp(local) >= stamp(remote)
  const out = { ...(localNewer ? local : remote) }
  let joined = 0
  for (const part of NOTE_TEXT_FIELD_PARTS) {
    const localChanged = !part.same(local, base)
    const remoteChanged = !part.same(remote, base)
    const source = localChanged && remoteChanged ? (localNewer ? local : remote) : localChanged ? local : remote
    for (const key of part.keys) {
      if (source[key] === undefined) delete out[key]
      else out[key] = source[key]
    }
    if (localChanged && remoteChanged && part.keys[0] === 'text' && local.text !== remote.text) {
      const both = mergeNoteTextFieldTexts(base.text, local.text, remote.text)
      if (both !== null) { out.text = both; joined = 1 }
    }
  }
  // A text that holds both edits is newer than each of them, for a device that can only compare the stamps.
  const updatedAt = Math.max(stamp(local), stamp(remote)) + joined
  if (updatedAt > 0) out.updatedAt = updatedAt
  return out
}

/**
 * The sync AutoMerge of one box both devices changed since `base`: like combineNoteTextFields, but only when no part
 * was changed on both sides to different values (a move here and typing there both survive). A real same-part
 * conflict returns null, so the caller keeps both versions (the conflict copy). Nothing is guessed.
 * Android's `mergeNoteTextFieldParts` (sync/NoteTextFieldParts.kt) gives the same answers (merge-golden.json).
 * A field this version does not know never reaches this merge on the desktop: `parseFamd` and `serializeFamd`
 * sanitise every box. Android merges the raw JSON, so its port refuses a box whose unknown fields differ between the
 * two sides (the conflict copy), and keeps them when they are the same.
 */
export const mergeNoteTextFieldParts = (base, local, remote) => {
  for (const part of NOTE_TEXT_FIELD_PARTS) {
    if (!part.same(local, base) && !part.same(remote, base) && !part.same(local, remote)) return null
  }
  return combineNoteTextFields(base, local, remote)
}

export const noteTextFieldsEqual = (left, right) => (
  left.length === right.length
  && left.every((box, index) => (
    box.id === right[index].id
    && stampOf(box) === stampOf(right[index])
    && sameNoteTextFieldContent(box, right[index])
  ))
)

/**
 * The boxes that belong on disk. A box that was only just placed and is still
 * empty stays in the window; it is written once it holds text, or when the
 * disk already knows it (a box another device placed empty must not be deleted).
 */
export const persistableNoteTextFields = (local, base) => {
  const known = new Set((base ?? []).map((box) => box.id))
  return local.filter((box) => box.text.trim() !== '' || known.has(box.id))
}

/**
 * What this window changed relative to the disk state it last saw (`base`).
 * Only changed boxes are sent: an untouched stale copy must never overwrite
 * an edit another window made in the meantime. `bases` holds the copy each
 * changed or deleted box was edited from, so the receiver can tell which
 * parts of it this window changed (a section move changes only the place).
 */
export const diffNoteTextFields = (base, local, now) => {
  const baseById = byId(base)
  const localIds = new Set()
  const upserts = []
  const bases = []
  for (const box of local) {
    localIds.add(box.id)
    const before = baseById.get(box.id)
    if (before && sameNoteTextFieldContent(before, box)) continue
    // A change always carries a stamp newer than the copy it replaces.
    const updatedAt = stampOf(box) > stampOf(before) ? box.updatedAt : Math.max(now, stampOf(before) + 1)
    upserts.push({ ...box, updatedAt })
    if (before) bases.push(before)
  }
  const deletes = []
  for (const before of base ?? []) {
    if (localIds.has(before.id)) continue
    deletes.push({ id: before.id, deletedAt: Math.max(now, stampOf(before) + 1) })
    bases.push(before)
  }
  return bases.length ? { upserts, deletes, bases } : { upserts, deletes }
}

/**
 * Apply one window's changes to the boxes stored on disk (main process, inside
 * the per-file write queue). Per box the newer edit wins; a delete and an edit
 * of the same box are compared by time, so typed text is never lost to an older
 * delete and a delete is never undone by an older edit. At the very same
 * millisecond the box stays. When the window sent the copy it edited from
 * (`ops.bases`) and the disk changed that box too, both edits are kept part by
 * part (combineNoteTextFields): a section move in one window and typing in
 * another both survive, whichever is newer. Delete against edit, with the
 * base the op was made from: a delete removes a box only when the deleting
 * window had seen its text and style (a move it had not seen does not keep
 * the box), and typing the deleting window had not seen keeps the box,
 * whatever the stamps: typed text is never lost to a delete. Ops without a
 * base (older builds, a new box) keep the time rule.
 *
 * @returns {{ fields: object[], tombstones: object[] }}
 */
export const applyNoteTextFieldOps = (current, tombstones, ops, now) => {
  const fields = byId(current)
  const bases = byId(ops?.bases)
  const dead = new Map((tombstones ?? []).map((entry) => [entry.id, entry.deletedAt]))
  // Stamps from a clock far ahead count as "a little ahead", on both sides of every comparison:
  // a box (or tombstone) written by such a device must not become impossible to edit here.
  const ceiling = now + NOTE_TEXT_FIELD_CLOCK_SKEW_MS
  const seen = (stamp) => Math.min(stamp, ceiling)
  for (const raw of ops?.upserts ?? []) {
    const updatedAt = seen(stampOf(raw) || now)
    const existing = fields.get(raw.id)
    const before = bases.get(raw.id)
    if (existing && before && !sameNoteTextFieldContent(existing, before)) {
      // The disk copy changed since this window read it: keep what each side changed.
      fields.set(raw.id, combineNoteTextFields(before, { ...raw, updatedAt }, existing, (box) => seen(stampOf(box))))
      dead.delete(raw.id)
      continue
    }
    if (existing && before) {
      // On disk is still what this window edited, at most with a later stamp (a device whose clock is ahead).
      fields.set(raw.id, { ...raw, updatedAt: Math.max(updatedAt, seen(stampOf(existing)) + 1) })
      dead.delete(raw.id)
      continue
    }
    // Deleted on disk (tombstone, or one that expired) while this window only moved the box: the delete stands.
    if (!existing && before && sameNoteTextFieldWords(before, raw)) continue
    if (existing && seen(stampOf(existing)) > updatedAt) continue
    const deletedAt = dead.get(raw.id)
    // Typed (or restyled) here since this window's base: a window that deleted the box had not seen that, so the
    // box stays with it, whatever the stamps. Without a base, the time rule.
    const typedHere = Boolean(before) && !sameNoteTextFieldWords(before, raw)
    if (deletedAt !== undefined && updatedAt < seen(deletedAt) && !typedHere) continue
    fields.set(raw.id, { ...raw, updatedAt })
    dead.delete(raw.id)
  }
  for (const gone of ops?.deletes ?? []) {
    const deletedAt = seen(gone.deletedAt || now)
    const existing = fields.get(gone.id)
    const before = bases.get(gone.id)
    if (existing) {
      // With the copy this window deleted: the delete goes through only if that copy had the text and style on disk
      // now (a move it had not seen does not matter); typing it had not seen keeps the box, whatever the stamps.
      // Without a base (an older build), the newer of the edit and the delete wins.
      const keep = before ? !sameNoteTextFieldWords(before, existing) : seen(stampOf(existing)) >= deletedAt
      if (keep) continue
    }
    fields.delete(gone.id)
    dead.set(gone.id, Math.max(deletedAt, dead.get(gone.id) ?? 0))
  }
  const kept = [...dead]
    .filter(([, deletedAt]) => deletedAt > now - NOTE_TEXT_FIELD_TOMBSTONE_TTL_MS)
    .sort((left, right) => right[1] - left[1])
    .slice(0, NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)
    .map(([id, deletedAt]) => ({ id, deletedAt }))
  return { fields: [...fields.values()].slice(0, NOTE_TEXT_FIELD_LIMIT), tombstones: kept }
}

const pickBox = (base, local, remote) => {
  if (sameNoteTextFieldContent(local, remote)) return remote
  if (base && sameNoteTextFieldContent(local, base)) return remote
  if (base && sameNoteTextFieldContent(remote, base)) return local
  // Both sides changed it: each keeps what it changed (a move here, typing there); a part both changed goes to the newer edit.
  if (base) return combineNoteTextFields(base, local, remote)
  // Nothing is known about the common state: the newer edit wins, a tie stays local.
  return stampOf(remote) > stampOf(local) ? remote : local
}

/**
 * Three-way merge of the boxes in this window (`local`) with the boxes now on
 * disk (`remote`), against the disk state this window last saw (`base`).
 * A box only one side has is an add, unless `base` knew it: then the other
 * side deleted it, and that stands unless this side edited it since.
 * Local boxes keep their order; boxes new from disk follow.
 */
export const mergeNoteTextFields = (base, local, remote) => {
  const baseById = byId(base)
  const remoteById = byId(remote)
  const merged = []
  const seen = new Set()
  for (const box of local) {
    seen.add(box.id)
    const before = baseById.get(box.id)
    const stored = remoteById.get(box.id)
    if (!stored) {
      // Deleted elsewhere: it stays gone unless its text or style was edited here (a move alone does not keep it).
      if (before && sameNoteTextFieldWords(box, before)) continue
      merged.push(box)
      continue
    }
    merged.push(pickBox(before, box, stored))
  }
  for (const stored of remote) {
    if (seen.has(stored.id)) continue
    const before = baseById.get(stored.id)
    // Deleted here: it stays gone unless its text or style was edited elsewhere (a move alone does not keep it).
    if (before && sameNoteTextFieldWords(stored, before)) continue
    merged.push(stored)
  }
  return merged.slice(0, NOTE_TEXT_FIELD_LIMIT)
}

/**
 * What this window compares its boxes with after `mergeNoteTextFields(base, local, remote)`: the boxes on disk, and the
 * known copy of a box that was deleted there but stays here because its text was edited. Without that copy the next save
 * would send the box like a new one, and the newer delete would take the typed text along.
 */
export const noteTextFieldsKnown = (base, merged, remote) => {
  const stored = byId(remote)
  const kept = byId(merged)
  return [...remote, ...(base ?? []).filter((box) => kept.has(box.id) && !stored.has(box.id))]
}
