package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber

// The sync AutoMerge of one text box that both devices changed since the base: a port of the desktop's
// `mergeNoteTextFieldParts` (fanotes/electron/noteTextFieldMerge.mjs). It works on the raw JSON of the box, not on the
// desk package's NoteTextField: that model has no `form`, clamps and defaults its values, and drops fields it does
// not know, which would lose data in a sync merge. The part rules are the same as `combineNoteTextFields` in
// desk/NoteTextFieldMerge.kt (place, text, size, colour, bold; the newer edit wins a part both changed).
// merge-golden.json pins the two platforms to the same bytes.

private val FORM_KEYS = listOf("kind", "x", "y", "w", "h", "size", "baseline", "gap", "count", "cells", "align", "name")

/** JS `===` for the values a box holds: an absent value equals only an absent one; objects and arrays never match. */
private fun strictEq(a: JsonValue?, b: JsonValue?): Boolean = when {
    a == null || b == null -> a == null && b == null
    a is JsonValue.Num && b is JsonValue.Num -> a.value == b.value
    a is JsonValue.Str && b is JsonValue.Str -> a.value == b.value
    a is JsonValue.Bool && b is JsonValue.Bool -> a.value == b.value
    a === JsonValue.Null && b === JsonValue.Null -> true
    else -> false
}

/** `value ?? null`. */
private fun orNull(value: JsonValue?): JsonValue = value ?: JsonValue.Null

private fun truthy(value: JsonValue?): Boolean = when (value) {
    null, JsonValue.Null -> false
    is JsonValue.Bool -> value.value
    is JsonValue.Num -> value.value != 0.0 && !value.value.isNaN()
    is JsonValue.Str -> value.value.isNotEmpty()
    else -> true
}

private fun get(box: JsonValue.Obj, key: String): JsonValue? = box.fields[key]

private fun strictEqNullish(left: JsonValue.Obj, right: JsonValue.Obj, key: String) =
    strictEq(orNull(get(left, key)), orNull(get(right, key)))

private fun sameForm(left: JsonValue?, right: JsonValue?): Boolean {
    if (!truthy(left) || !truthy(right)) return !truthy(left) && !truthy(right)
    return FORM_KEYS.all { key -> strictEq(orNull((left as? JsonValue.Obj)?.fields?.get(key)), orNull((right as? JsonValue.Obj)?.fields?.get(key))) }
}

private class Part(val keys: List<String>, val same: (JsonValue.Obj, JsonValue.Obj) -> Boolean)

private val PARTS = listOf(
    Part(listOf("page", "side", "x", "y", "aspect", "width", "form")) { l, r ->
        strictEq(get(l, "page"), get(r, "page")) &&
            truthy(get(l, "side")) == truthy(get(r, "side")) &&
            strictEq(get(l, "x"), get(r, "x")) &&
            strictEq(get(l, "y"), get(r, "y")) &&
            strictEqNullish(l, r, "aspect") &&
            strictEq(get(l, "width"), get(r, "width")) &&
            sameForm(get(l, "form"), get(r, "form"))
    },
    Part(listOf("text")) { l, r -> strictEq(get(l, "text"), get(r, "text")) },
    Part(listOf("fontSize")) { l, r -> strictEq(get(l, "fontSize"), get(r, "fontSize")) },
    Part(listOf("color")) { l, r -> strictEqNullish(l, r, "color") },
    Part(listOf("bold")) { l, r -> truthy(get(l, "bold")) == truthy(get(r, "bold")) },
)

private fun stampOf(box: JsonValue.Obj): Double = box.double("updatedAt")?.takeIf { it.isFinite() } ?: 0.0

private fun combineParts(base: JsonValue.Obj, local: JsonValue.Obj, remote: JsonValue.Obj): JsonValue.Obj {
    val localNewer = stampOf(local) >= stampOf(remote)
    val out = JsonValue.Obj(LinkedHashMap((if (localNewer) local else remote).fields))
    for (part in PARTS) {
        val localChanged = !part.same(local, base)
        val remoteChanged = !part.same(remote, base)
        val source = if (localChanged && remoteChanged) (if (localNewer) local else remote) else if (localChanged) local else remote
        for (key in part.keys) {
            val value = source.fields[key]
            if (value == null) out.fields.remove(key) else out.fields[key] = value
        }
    }
    val updatedAt = maxOf(stampOf(local), stampOf(remote))
    if (updatedAt > 0) out.fields["updatedAt"] = jsonNumber(updatedAt)
    return inWritingOrder(out)
}

/** The order the desktop writes a box in (`sanitizeNoteTextField`), so both platforms give the same bytes. */
private val WRITING_ORDER = listOf("id", "page", "x", "y", "width", "fontSize", "text", "color", "bold", "updatedAt", "aspect", "side", "form")

private fun inWritingOrder(box: JsonValue.Obj): JsonValue.Obj {
    val ordered = LinkedHashMap<String, JsonValue>()
    for (key in WRITING_ORDER) box.fields[key]?.let { ordered[key] = it }
    for ((key, value) in box.fields) if (key !in ordered) ordered[key] = value
    return JsonValue.Obj(ordered)
}

/**
 * Merges one box that is on the base, local and remote and that both sides changed, part by part. Null (keep both
 * versions, the conflict copy) when a part was changed to different values on both sides.
 */
fun mergeNoteTextFieldParts(base: JsonValue.Obj, local: JsonValue.Obj, remote: JsonValue.Obj): JsonValue.Obj? {
    for (part in PARTS) {
        if (!part.same(local, base) && !part.same(remote, base) && !part.same(local, remote)) return null
    }
    // A field this version does not know (a newer app wrote it) is no part we can merge: unless both sides have it
    // the same, keep both versions. The same field on both sides stays in the result.
    val known = PARTS.flatMap { it.keys }.toSet() + setOf("id", "updatedAt")
    val keys = LinkedHashSet<String>().apply { addAll(local.fields.keys); addAll(remote.fields.keys) }
    for (key in keys) {
        if (key !in known && stable(local.fields[key]) != stable(remote.fields[key])) return null
    }
    if (!sameFormExtras(base.fields["form"], local.fields["form"], remote.fields["form"])) return null
    return combineParts(base, local, remote)
}

/**
 * What `form` holds beyond the keys the part rule compares (a newer app's keys inside it, or a value that is no
 * object) must be the same on both sides, else the merge would keep one side's copy and drop the other's edit.
 * An object against nothing (absent or null) is an ordinary change of the form and left to the part rule.
 */
private fun sameFormExtras(base: JsonValue?, local: JsonValue?, remote: JsonValue?): Boolean {
    fun nothing(value: JsonValue?) = value == null || value === JsonValue.Null
    fun extrasOf(form: JsonValue.Obj) = form.fields.filterKeys { it !in FORM_KEYS }
    // One side removed the form, the other kept it: its extra keys must be what the base had, else its edit of them
    // would be dropped with the form.
    if (base is JsonValue.Obj && nothing(local) != nothing(remote)) {
        val kept = (if (nothing(local)) remote else local) as? JsonValue.Obj
        if (kept != null && stable(JsonValue.Obj(LinkedHashMap(extrasOf(kept)))) != stable(JsonValue.Obj(LinkedHashMap(extrasOf(base))))) return false
    }
    if (local is JsonValue.Obj && remote is JsonValue.Obj) {
        val keys = LinkedHashSet<String>().apply { addAll(local.fields.keys); addAll(remote.fields.keys) }
        return keys.all { it in FORM_KEYS || stable(local.fields[it]) == stable(remote.fields[it]) }
    }
    val plain = { value: JsonValue? -> nothing(value) || value is JsonValue.Obj }
    return (plain(local) && plain(remote)) || stable(local) == stable(remote)
}
