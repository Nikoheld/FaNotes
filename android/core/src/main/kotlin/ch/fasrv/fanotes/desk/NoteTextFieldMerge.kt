package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString

/**
 * Per-box merge of note text boxes, ported from `fanotes/electron/noteTextFieldMerge.mjs`, plus the deleted-box
 * records (`textFieldTombstones`) and the style ladder of `fanotes/src/lib/noteTextField.ts`.
 *
 * A box carries `updatedAt` (epoch ms of its last edit). A deleted box leaves `{ id, deletedAt }` in the payload key
 * `textFieldTombstones`, next to `textFields`, so a stale edit of it can be told apart from a box that never existed.
 */

data class NoteTextFieldTombstone(val id: String, val deletedAt: Long)

/**
 * One side's changes. [bases] holds the copy each changed box was edited from (none for a new box), so the receiver
 * can merge part by part ([combineNoteTextFields]); without it the whole-box rule applies.
 */
data class NoteTextFieldOps(
    val upserts: List<NoteTextField>,
    val deletes: List<NoteTextFieldTombstone>,
    val bases: List<NoteTextField> = emptyList(),
)

data class NoteTextFieldMergeResult(val fields: List<NoteTextField>, val tombstones: List<NoteTextFieldTombstone>)

const val NOTE_TEXT_FIELD_TOMBSTONE_LIMIT = 200

/** A tombstone older than this is dropped; a stale window that old has long been reloaded. */
const val NOTE_TEXT_FIELD_TOMBSTONE_TTL_MS = 30L * 24 * 60 * 60 * 1000

/** A stamp this far ahead of the local clock is clamped, so one skewed device cannot win every conflict. */
const val NOTE_TEXT_FIELD_CLOCK_SKEW_MS = 5L * 60 * 1000

/** Desktop font-size ladder of the text-box toolbar. */
val NOTE_TEXT_FIELD_FONT_SIZES = listOf(10, 12, 14, 16, 18, 20, 24, 28, 32, 40, 48)

/** A colour choice of the text-box toolbar; a null value is the default dark ink. */
data class NoteTextFieldColor(val value: String?, val label: String, val css: String)

val NOTE_TEXT_FIELD_COLORS = listOf(
    NoteTextFieldColor(null, "Schwarz", "#20222b"),
    NoteTextFieldColor("#c62f4a", "Rot", "#c62f4a"),
    NoteTextFieldColor("#c8741a", "Orange", "#c8741a"),
    NoteTextFieldColor("#1f8a5b", "Grün", "#1f8a5b"),
    NoteTextFieldColor("#2563c9", "Blau", "#2563c9"),
    NoteTextFieldColor("#7a4bc4", "Violett", "#7a4bc4"),
)

/** Page width (layout px) at which a stored font size is shown 1:1 on a PDF. */
const val NOTE_TEXT_FIELD_REFERENCE_PAGE_WIDTH = 820.0

private val TOMBSTONE_ID = Regex("^[a-zA-Z0-9._-]{1,96}$")
private const val STAMP_MAX = 8_640_000_000_000_000L

/** A font size the box ladder accepts (10..48); anything else is not remembered. */
fun noteTextFieldFontSizeOrNull(value: Int?): Int? = value?.takeIf { it in 10..48 }

/** Next/previous step of the font-size ladder; unknown sizes snap to the nearest rung first. */
fun stepNoteTextFieldFontSize(size: Int, direction: Int): Int {
    val sizes = NOTE_TEXT_FIELD_FONT_SIZES
    var nearest = 0
    for (index in 1 until sizes.size) {
        if (kotlin.math.abs(sizes[index] - size) < kotlin.math.abs(sizes[nearest] - size)) nearest = index
    }
    val exact = sizes[nearest] == size
    val target = when {
        exact -> nearest + direction
        direction > 0 -> if (sizes[nearest] > size) nearest else nearest + 1
        else -> if (sizes[nearest] < size) nearest else nearest - 1
    }
    return sizes[target.coerceIn(0, sizes.size - 1)]
}

/**
 * Restyles one box like the desktop toolbar does. [color] is applied when [setColor] is true (null: default ink).
 * A change stamps the box; a patch that changes nothing returns the list unchanged.
 */
fun restyleNoteTextField(
    fields: List<NoteTextField>,
    id: String,
    fontSize: Int? = null,
    setColor: Boolean = false,
    color: String? = null,
    bold: Boolean? = null,
    now: Long = System.currentTimeMillis(),
): List<NoteTextField> {
    val current = parseNoteTextFieldList(fields)
    var changed = false
    val next = current.map { field ->
        if (field.id != id) return@map field
        val styled = field.copy(
            fontSize = noteTextFieldFontSizeOrNull(fontSize) ?: field.fontSize,
            color = if (setColor) color?.lowercase()?.takeIf { Regex("^#[0-9a-f]{6}$").matches(it) } else field.color,
            bold = bold ?: field.bold,
            form = movedNoteTextFieldForm(field, fontSize = noteTextFieldFontSizeOrNull(fontSize)),
        )
        if (sameNoteTextFieldContent(styled, field)) field else {
            changed = true
            styled.copy(updatedAt = maxOf(now, (field.updatedAt ?: 0L) + 1L))
        }
    }
    return if (changed) next else fields
}

/** Everything the user sees or edits, without the edit time. */
fun sameNoteTextFieldContent(left: NoteTextField, right: NoteTextField): Boolean =
    left.page == right.page &&
        left.x == right.x &&
        left.y == right.y &&
        left.aspect == right.aspect &&
        left.side == right.side &&
        left.width == right.width &&
        left.fontSize == right.fontSize &&
        left.text == right.text &&
        left.color == right.color &&
        left.bold == right.bold &&
        left.form == right.form

private fun stampOf(field: NoteTextField?): Long = field?.updatedAt ?: 0L

/** Same place on the page; numbers compare as numbers (0.0 equals -0.0, as on the desktop). */
private fun sameNoteTextFieldPlace(left: NoteTextField, right: NoteTextField): Boolean {
    val leftAspect = left.aspect
    val rightAspect = right.aspect
    return left.page == right.page &&
        left.side == right.side &&
        left.x == right.x &&
        left.y == right.y &&
        left.width == right.width &&
        left.form == right.form &&
        (if (leftAspect == null || rightAspect == null) leftAspect == null && rightAspect == null else leftAspect == rightAspect)
}

/**
 * Same text and style: whatever differs between the two copies (if anything) is only the place. A box changed only
 * that way (a section edit moved it) never keeps a box alive that the other side deleted (desktop `sameNoteTextFieldWords`).
 */
private fun sameNoteTextFieldWords(left: NoteTextField, right: NoteTextField): Boolean =
    left.text == right.text && left.fontSize == right.fontSize && left.color == right.color && left.bold == right.bold

private class ChangedSpan(val from: Int, val to: Int, val insert: String)

/** The one span of [base] that [next] replaced, and what stands there now. Never cuts through an emoji. */
private fun changedSpan(base: String, next: String): ChangedSpan {
    val most = minOf(base.length, next.length)
    var from = 0
    while (from < most && base[from] == next[from]) from += 1
    if (from > 0 && base[from - 1].isHighSurrogate()) from -= 1
    var end = 0
    while (end < most - from && base[base.length - 1 - end] == next[next.length - 1 - end]) end += 1
    if (end > 0 && base[base.length - end].isLowSurrogate()) end -= 1
    return ChangedSpan(from, base.length - end, next.substring(from, next.length - end))
}

/**
 * The text with both edits when they touch different places of [base], the text both were made from (typing at the
 * start here, a line added at the end there). Null when they touch or overlap: then nothing is guessed and the newer
 * edit wins. The answer does not depend on the side, so every device comes to the same text (desktop
 * `mergeNoteTextFieldTexts`).
 */
fun mergeNoteTextFieldTexts(base: String, local: String, remote: String): String? {
    val (first, second) = listOf(changedSpan(base, local), changedSpan(base, remote)).sortedWith(compareBy({ it.from }, { it.to }))
    if (first.to >= second.from) return null
    val text = base.substring(0, first.from) + first.insert + base.substring(first.to, second.from) + second.insert + base.substring(second.to)
    return text.takeIf { it.length <= TEXT_FIELD_MAX_CHARS }
}

/**
 * Three-way merge of one box both sides changed since [base], part by part, as on the desktop
 * (`combineNoteTextFields`): the place (page, side, x, y with its aspect, width, form), the text, the size, the colour and
 * bold. A part only one side changed comes from that side, so a section move on one device and typing on another both
 * survive; a part both changed comes from the newer edit (a tie keeps [local]), except a text changed in different
 * places: it keeps both edits ([mergeNoteTextFieldTexts]) and is newer than each of them. The result carries the newer stamp.
 */
fun combineNoteTextFields(
    base: NoteTextField,
    local: NoteTextField,
    remote: NoteTextField,
    stamp: (NoteTextField) -> Long = ::stampOf,
): NoteTextField {
    val localNewer = stamp(local) >= stamp(remote)
    fun part(same: (NoteTextField, NoteTextField) -> Boolean): NoteTextField {
        val localChanged = !same(local, base)
        val remoteChanged = !same(remote, base)
        return when {
            localChanged && remoteChanged -> if (localNewer) local else remote
            localChanged -> local
            else -> remote
        }
    }
    val place = part(::sameNoteTextFieldPlace)
    val bothTyped = local.text != base.text && remote.text != base.text && local.text != remote.text
    val joined = if (bothTyped) mergeNoteTextFieldTexts(base.text, local.text, remote.text) else null
    val newest = maxOf(stamp(local), stamp(remote)) + if (joined != null) 1 else 0
    return (if (localNewer) local else remote).copy(
        page = place.page,
        side = place.side,
        x = place.x,
        y = place.y,
        aspect = place.aspect,
        width = place.width,
        form = place.form,
        text = joined ?: part { a, b -> a.text == b.text }.text,
        fontSize = part { a, b -> a.fontSize == b.fontSize }.fontSize,
        color = part { a, b -> a.color == b.color }.color,
        bold = part { a, b -> a.bold == b.bold }.bold,
        updatedAt = newest.takeIf { it > 0 },
    )
}

fun parseNoteTextFieldTombstones(array: JsonValue.Arr?): List<NoteTextFieldTombstone> {
    val latest = LinkedHashMap<String, Long>()
    for (item in array?.items.orEmpty()) {
        val obj = item as? JsonValue.Obj ?: continue
        val id = obj.string("id")?.takeIf { TOMBSTONE_ID.matches(it) } ?: continue
        val stamp = obj.double("deletedAt")?.takeIf { it.isFinite() && it > 0 && it <= STAMP_MAX }?.let { kotlin.math.floor(it).toLong() }
            ?: continue
        latest[id] = maxOf(latest[id] ?: 0L, stamp)
    }
    return latest.entries
        .sortedByDescending { it.value }
        .take(NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)
        .map { NoteTextFieldTombstone(it.key, it.value) }
}

fun noteTextFieldTombstonesJson(tombstones: List<NoteTextFieldTombstone>): JsonValue.Arr =
    JsonValue.Arr(tombstones.map { jsonObject("id" to jsonString(it.id), "deletedAt" to jsonNumber(it.deletedAt.toDouble())) }.toMutableList())

/** Writes both keys on a payload copy; an empty list removes its key, as the desktop serializer does. */
fun writeNoteTextFieldsAndTombstones(
    payload: JsonValue.Obj,
    fields: List<NoteTextField>,
    tombstones: List<NoteTextFieldTombstone>,
): JsonValue.Obj {
    val next = writeNoteTextFields(payload, fields)
    next.put("textFieldTombstones", if (tombstones.isEmpty()) null else noteTextFieldTombstonesJson(tombstones))
    return next
}

/**
 * Deletes one box and records it in `textFieldTombstones`, so a desktop window or device that still has the box
 * does not bring it back on its next merge. Returns the payload copy and the remaining boxes.
 */
fun deleteNoteTextFieldInPayload(
    payload: JsonValue.Obj,
    fields: List<NoteTextField>,
    id: String,
    now: Long = System.currentTimeMillis(),
): Pair<JsonValue.Obj, List<NoteTextField>> {
    val current = parseNoteTextFieldList(fields)
    val gone = current.firstOrNull { it.id == id } ?: return (payload.deepCopy() as JsonValue.Obj) to current
    val remaining = current.filter { it.id != id }
    val stored = parseNoteTextFieldTombstones(payload.array("textFieldTombstones"))
    val tombstones = pruneTombstones(stored + NoteTextFieldTombstone(id, maxOf(now, stampOf(gone) + 1)), now)
    return writeNoteTextFieldsAndTombstones(payload, remaining, tombstones) to remaining
}

private fun pruneTombstones(list: List<NoteTextFieldTombstone>, now: Long): List<NoteTextFieldTombstone> {
    val latest = LinkedHashMap<String, Long>()
    for (entry in list) latest[entry.id] = maxOf(latest[entry.id] ?: 0L, entry.deletedAt)
    return latest.entries
        .filter { it.value > now - NOTE_TEXT_FIELD_TOMBSTONE_TTL_MS }
        .sortedByDescending { it.value }
        .take(NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)
        .map { NoteTextFieldTombstone(it.key, it.value) }
}

/** What this device changed relative to the disk state it last saw ([base]). Only changed boxes are sent. */
fun diffNoteTextFields(base: List<NoteTextField>, local: List<NoteTextField>, now: Long): NoteTextFieldOps {
    val baseById = base.associateBy { it.id }
    val localIds = HashSet<String>()
    val upserts = ArrayList<NoteTextField>()
    val bases = ArrayList<NoteTextField>()
    for (box in local) {
        localIds += box.id
        val before = baseById[box.id]
        if (before != null && sameNoteTextFieldContent(before, box)) continue
        val updatedAt = if (stampOf(box) > stampOf(before)) box.updatedAt!! else maxOf(now, stampOf(before) + 1)
        upserts += box.copy(updatedAt = updatedAt)
        if (before != null) bases += before
    }
    val gone = base.filter { it.id !in localIds }
    val deletes = gone.map { NoteTextFieldTombstone(it.id, maxOf(now, stampOf(it) + 1)) }
    return NoteTextFieldOps(upserts, deletes, bases + gone)
}

/**
 * Applies one side's changes to the boxes stored on disk. Per box the newer edit wins; a delete and an edit of the
 * same box are compared by time, so typed text is never lost to an older delete and a delete is never undone by an
 * older edit. At the very same millisecond the box stays. With the copy an op was made from, a delete removes a box
 * only when that copy had its text and style, and typing made since that copy keeps a deleted box, whatever the
 * stamps: typed text is never lost to a delete. When the ops carry the copy a box was edited from
 * ([NoteTextFieldOps.bases]) and the stored box changed too, both edits are kept part by part
 * ([combineNoteTextFields]).
 */
fun applyNoteTextFieldOps(
    current: List<NoteTextField>,
    tombstones: List<NoteTextFieldTombstone>,
    ops: NoteTextFieldOps,
    now: Long,
): NoteTextFieldMergeResult {
    val fields = LinkedHashMap<String, NoteTextField>()
    for (box in current) fields[box.id] = box
    val dead = LinkedHashMap<String, Long>()
    for (entry in tombstones) dead[entry.id] = entry.deletedAt
    val ceiling = now + NOTE_TEXT_FIELD_CLOCK_SKEW_MS
    fun seen(stamp: Long) = minOf(stamp, ceiling)
    val bases = ops.bases.associateBy { it.id }
    for (raw in ops.upserts) {
        val updatedAt = seen(stampOf(raw).takeIf { it > 0 } ?: now)
        val existing = fields[raw.id]
        val before = bases[raw.id]
        if (existing != null && before != null && !sameNoteTextFieldContent(existing, before)) {
            // The stored box changed since this side read it: keep what each side changed.
            fields[raw.id] = combineNoteTextFields(before, raw.copy(updatedAt = updatedAt), existing) { seen(stampOf(it)) }
            dead.remove(raw.id)
            continue
        }
        if (existing != null && before != null) {
            // On disk is still what this side edited, at most with a later stamp (a device whose clock is ahead).
            fields[raw.id] = raw.copy(updatedAt = maxOf(updatedAt, seen(stampOf(existing)) + 1))
            dead.remove(raw.id)
            continue
        }
        // Deleted on disk (tombstone, or one that expired) while this side only moved the box: the delete stands.
        if (existing == null && before != null && sameNoteTextFieldWords(before, raw)) continue
        if (existing != null && seen(stampOf(existing)) > updatedAt) continue
        val deletedAt = dead[raw.id]
        // Typed (or restyled) here since this side's base: whoever deleted the box had not seen that, so the box stays
        // with it, whatever the stamps. Without a base, the time rule.
        val typedHere = before != null && !sameNoteTextFieldWords(before, raw)
        if (deletedAt != null && updatedAt < seen(deletedAt) && !typedHere) continue
        fields[raw.id] = raw.copy(updatedAt = updatedAt)
        dead.remove(raw.id)
    }
    for (gone in ops.deletes) {
        val deletedAt = seen(gone.deletedAt.takeIf { it > 0 } ?: now)
        val existing = fields[gone.id]
        val before = bases[gone.id]
        if (existing != null) {
            // With the copy this side deleted: the delete goes through only if that copy had the text and style stored
            // now (a move it had not seen does not matter); typing it had not seen keeps the box, whatever the stamps.
            // Without a base (an older build), the newer of the edit and the delete wins.
            val keep = if (before != null) !sameNoteTextFieldWords(before, existing) else seen(stampOf(existing)) >= deletedAt
            if (keep) continue
        }
        fields.remove(gone.id)
        dead[gone.id] = maxOf(deletedAt, dead[gone.id] ?: 0L)
    }
    val kept = dead.entries
        .filter { it.value > now - NOTE_TEXT_FIELD_TOMBSTONE_TTL_MS }
        .sortedByDescending { it.value }
        .take(NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)
        .map { NoteTextFieldTombstone(it.key, it.value) }
    return NoteTextFieldMergeResult(fields.values.take(NOTE_TEXT_FIELD_LIMIT), kept)
}

private fun pickBox(base: NoteTextField?, local: NoteTextField, remote: NoteTextField): NoteTextField = when {
    sameNoteTextFieldContent(local, remote) -> remote
    base != null && sameNoteTextFieldContent(local, base) -> remote
    base != null && sameNoteTextFieldContent(remote, base) -> local
    // Both sides changed it: each keeps what it changed (a move here, typing there); a part both changed goes to the newer edit.
    base != null -> combineNoteTextFields(base, local, remote)
    // Nothing is known about the common state: the newer edit wins, a tie stays local.
    else -> if (stampOf(remote) > stampOf(local)) remote else local
}

/**
 * Three-way merge of this device's boxes ([local]) with the boxes now on disk ([remote]), against the disk state
 * this device last saw ([base]). Local boxes keep their order; boxes new from disk follow.
 */
fun mergeNoteTextFields(base: List<NoteTextField>, local: List<NoteTextField>, remote: List<NoteTextField>): List<NoteTextField> {
    val baseById = base.associateBy { it.id }
    val remoteById = remote.associateBy { it.id }
    val merged = ArrayList<NoteTextField>()
    val seen = HashSet<String>()
    for (box in local) {
        seen += box.id
        val before = baseById[box.id]
        val stored = remoteById[box.id]
        if (stored == null) {
            // Deleted elsewhere: it stays gone unless its text or style was edited here (a move alone does not keep it).
            if (before != null && sameNoteTextFieldWords(box, before)) continue
            merged += box
            continue
        }
        merged += pickBox(before, box, stored)
    }
    for (stored in remote) {
        if (stored.id in seen) continue
        val before = baseById[stored.id]
        // Deleted here: it stays gone unless its text or style was edited elsewhere (a move alone does not keep it).
        if (before != null && sameNoteTextFieldWords(stored, before)) continue
        merged += stored
    }
    return merged.take(NOTE_TEXT_FIELD_LIMIT)
}

/**
 * What this device compares its boxes with after a merge: the boxes on disk, and the known copy of a box that was
 * deleted there but stays here because its text was edited (desktop `noteTextFieldsKnown`). Without that copy the next
 * save would send the box like a new one, and the newer delete would take the typed text along.
 */
fun noteTextFieldsKnown(base: List<NoteTextField>, merged: List<NoteTextField>, remote: List<NoteTextField>): List<NoteTextField> {
    val stored = remote.mapTo(HashSet()) { it.id }
    val kept = merged.mapTo(HashSet()) { it.id }
    return remote + base.filter { it.id in kept && it.id !in stored }
}

/**
 * The boxes and tombstones to save when the file on disk ([disk]) may have changed since this device read it
 * ([base], the boxes as last read or saved). When the disk still holds [base], the local state is written as is;
 * otherwise only this device's own changes are applied on top of the disk, box by box (desktop main-process rule).
 */
fun noteTextFieldsForSave(
    base: List<NoteTextField>,
    local: List<NoteTextField>,
    localTombstones: List<NoteTextFieldTombstone>,
    disk: List<NoteTextField>,
    diskTombstones: List<NoteTextFieldTombstone>,
    now: Long,
): NoteTextFieldMergeResult {
    val diskUnchanged = disk.size == base.size && disk.zip(base).all { (a, b) -> a.id == b.id && stampOf(a) == stampOf(b) && sameNoteTextFieldContent(a, b) }
    if (diskUnchanged) return NoteTextFieldMergeResult(local, pruneTombstones(localTombstones + diskTombstones, now))
    val ops = diffNoteTextFields(base, local, now)
    return applyNoteTextFieldOps(disk, pruneTombstones(diskTombstones + localTombstones, now), ops, now)
}
