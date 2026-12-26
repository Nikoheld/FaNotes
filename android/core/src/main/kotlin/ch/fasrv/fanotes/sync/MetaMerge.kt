package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.math.BigDecimal
import java.nio.ByteBuffer
import java.nio.charset.CodingErrorAction
import java.time.Instant

/**
 * Semantic merge of the JSON data files under `.fanotes/`. The Kotlin twin of `fanotes/src/lib/sync/metaMerge.ts`:
 * the same rules, the same output bytes (checked against fanotes/scripts/fixtures/meta-merge-vectors.json in
 * MetaMergeTest). See the TypeScript file for the rules.
 */
/** How sync settles a clash of a `.fanotes/` file; see `MetaSyncPolicy` in metaMerge.ts. */
enum class MetaSyncPolicy { MERGE, THREE_WAY, WHOLE }

private val CONFLICT_COPY_NAME = Regex(""" \((?:$CONFLICT_WORDS) .+ \d{4}-\d{2}-\d{2} \d{2}-\d{2}(?: \d{1,13})?\)\.[^./]+$""")
private val SCHOOL_LATEST = Regex("""^\.fanotes/schulnetz/(?:connections/[^/]+/)?(?:snapshot|lease|link)\.json$""")
private val LOCAL_ONLY = Regex("""^\.fanotes/(?:history|trash|tree-cache)/""")
private val DERIVED_TEXT = Regex("""^\.fanotes/(?:page-text|pdf-ocr)/[^/]+\.json$""")
private val RENDERED_PAGE = Regex("""^\.fanotes/assets/[^/]+\.png$""")
private val PER_NOTE = Regex("""^\.fanotes/(?:assets|worksheets)/""")

/** Mirrors `metaSyncPolicy` in metaMerge.ts. */
fun metaSyncPolicy(path: String): MetaSyncPolicy? {
    if (!path.startsWith(".fanotes/") || CONFLICT_COPY_NAME.containsMatchIn(path)) return null
    val lower = path.lowercase(java.util.Locale.ROOT)
    if (LOCAL_ONLY.containsMatchIn(path) || path == ".fanotes/onboarding.json") return null
    if (DERIVED_TEXT.matches(path) || SCHOOL_LATEST.matches(path)) return MetaSyncPolicy.WHOLE
    if (RENDERED_PAGE.matches(lower)) return MetaSyncPolicy.WHOLE
    if (!lower.endsWith(".json")) return null
    if (PER_NOTE.containsMatchIn(path)) return MetaSyncPolicy.THREE_WAY
    return MetaSyncPolicy.MERGE
}

/** A `.fanotes/` JSON file whose identity for sync is its data, not its layout. */
fun isMetaJsonPath(path: String): Boolean = metaSyncPolicy(path) != null && path.lowercase(java.util.Locale.ROOT).endsWith(".json")

data class MetaMergeTie(val localMtimeMs: Long, val remoteMtimeMs: Long, val localDevice: String, val remoteDevice: String)

private const val MAX_MERGE_BYTES = 4 * 1024 * 1024
private const val MAX_DEPTH = 64
private val TIME_FIELDS = listOf("updatedAt", "modifiedAt", "changedAt", "savedAt", "mtimeMs")
private val ISO_UTC = Regex("""^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$""")

private class Unmergeable : Exception()

private data class MergeContext(val hasBase: Boolean, val localWins: Boolean, val depth: Int)

/** Key-order independent text of a value: equality and set membership. */
fun canonicalMetaJson(value: JsonValue?): String = when (value) {
    null -> "\u0000"
    is JsonValue.Null -> "null"
    is JsonValue.Bool -> if (value.value) "true" else "false"
    is JsonValue.Num -> jsNumberText(value.value)
    is JsonValue.Str -> jsJsonString(value.value)
    is JsonValue.Arr -> value.items.joinToString(",", "[", "]") { canonicalMetaJson(it) }
    is JsonValue.Obj -> value.fields.keys.sorted().joinToString(",", "{", "}") { "${jsJsonString(it)}:${canonicalMetaJson(value.fields[it])}" }
}

private fun same(left: JsonValue?, right: JsonValue?) = canonicalMetaJson(left) == canonicalMetaJson(right)

private fun timeOf(value: JsonValue?): Double? = when {
    value is JsonValue.Num && value.value.isFinite() -> value.value
    value is JsonValue.Str && ISO_UTC.matches(value.value) -> runCatching { Instant.parse(value.value).toEpochMilli().toDouble() }.getOrNull()
    else -> null
}

private fun entryTime(value: JsonValue.Obj): Double? {
    for (field in TIME_FIELDS) {
        if (!value.fields.containsKey(field)) continue
        timeOf(value.fields[field])?.let { return it }
    }
    return null
}

/** True when the local side wins a change both sides made. */
fun metaLocalWins(tie: MetaMergeTie) =
    if (tie.localMtimeMs != tie.remoteMtimeMs) tie.localMtimeMs > tie.remoteMtimeMs else tie.localDevice >= tie.remoteDevice

private fun contextFor(local: JsonValue.Obj, remote: JsonValue.Obj, context: MergeContext): MergeContext {
    val localTime = entryTime(local)
    val remoteTime = entryTime(remote)
    if (localTime == null || remoteTime == null || localTime == remoteTime) return context
    return context.copy(localWins = localTime > remoteTime)
}

private fun mergeValue(base: JsonValue?, local: JsonValue?, remote: JsonValue?, context: MergeContext): JsonValue? {
    if (context.depth > MAX_DEPTH) throw Unmergeable()
    if (same(local, remote)) return local
    if (context.hasBase) {
        if (same(local, base)) return remote
        if (same(remote, base)) return local
    } else {
        if (local == null) return remote
        if (remote == null) return local
    }
    if (local is JsonValue.Obj && remote is JsonValue.Obj) {
        val inner = contextFor(local, remote, context.copy(depth = context.depth + 1))
        val out = JsonValue.Obj()
        val keys = local.fields.keys.toList() + remote.fields.keys.filter { !local.fields.containsKey(it) }
        for (key in keys) {
            val merged = mergeValue((base as? JsonValue.Obj)?.fields?.get(key), local.fields[key], remote.fields[key], inner)
            if (merged != null) out.fields[key] = merged
        }
        return out
    }
    if (local is JsonValue.Arr && remote is JsonValue.Arr) {
        mergeArray((base as? JsonValue.Arr)?.items, local.items, remote.items, context.copy(depth = context.depth + 1))?.let { return JsonValue.Arr(it.toMutableList()) }
    }
    return if (context.localWins) local else remote
}

/** A record whose values are all scalars (a subject book, a lesson): no nested lists or objects. */
private fun isFlatRecord(value: JsonValue): Boolean =
    value is JsonValue.Obj && value.fields.values.all { it !is JsonValue.Obj && it !is JsonValue.Arr }

/**
 * What identifies an item of a list across versions: its string `id`; for flat records without one, the values of
 * the text fields every item has (times left out), e.g. a subject book's subject and book. Null: no key (a set).
 */
private fun listKey(lists: List<List<JsonValue>>): ((JsonValue) -> String)? {
    val all = lists.flatten()
    if (all.isEmpty()) return null
    if (all.all { ((it as? JsonValue.Obj)?.fields?.get("id")) is JsonValue.Str }) {
        return { item -> ((item as JsonValue.Obj).fields["id"] as JsonValue.Str).value }
    }
    if (!all.all(::isFlatRecord)) return null
    var fields: List<String>? = null
    for (item in all) {
        val own = (item as JsonValue.Obj).fields.filter { (key, value) -> value is JsonValue.Str && key !in TIME_FIELDS }.keys.toList()
        fields = fields?.filter { it in own } ?: own
    }
    val keyFields = fields.orEmpty().sorted()
    if (keyFields.isEmpty()) return null
    return { item -> canonicalMetaJson(JsonValue.Arr(keyFields.mapTo(mutableListOf()) { (item as JsonValue.Obj).fields.getValue(it) })) }
}

private fun uniqueKeys(items: List<JsonValue>, keyOf: (JsonValue) -> String): LinkedHashSet<String>? {
    val keys = linkedSetOf<String>()
    for (item in items) if (!keys.add(keyOf(item))) return null
    return keys
}

private fun distinctSet(items: List<JsonValue>): Set<String>? {
    val keys = hashSetOf<String>()
    for (item in items) {
        if (item !is JsonValue.Str && item !is JsonValue.Obj) return null
        if (!keys.add(canonicalMetaJson(item))) return null
    }
    return keys
}

private fun mergeArray(base: List<JsonValue>?, local: List<JsonValue>, remote: List<JsonValue>, context: MergeContext): List<JsonValue>? {
    val baseItems = if (context.hasBase) base.orEmpty() else emptyList()
    val keyOf = listKey(listOf(baseItems, local, remote))
    if (keyOf != null) {
        val localKeys = uniqueKeys(local, keyOf)
        val remoteKeys = uniqueKeys(remote, keyOf)
        val baseKeys = uniqueKeys(baseItems, keyOf)
        if (localKeys != null && remoteKeys != null && baseKeys != null) {
            fun find(items: List<JsonValue>, key: String) = items.firstOrNull { keyOf(it) == key }
            val order = localKeys.toList() + remoteKeys.filter { it !in localKeys }
            return order.mapNotNull { key -> mergeValue(if (key in baseKeys) find(baseItems, key) else null, find(local, key), find(remote, key), context) }
        }
    }
    val localSet = distinctSet(local) ?: return null
    val remoteSet = distinctSet(remote) ?: return null
    val baseSet = distinctSet(baseItems) ?: return null
    val out = local.filter { item ->
        val key = canonicalMetaJson(item)
        !(key in baseSet && key !in remoteSet)
    }.toMutableList()
    for (item in remote) {
        val key = canonicalMetaJson(item)
        if (key !in localSet && key !in baseSet) out += item
    }
    return out
}

private data class MetaDocument(val value: JsonValue, val text: String)

private fun parseDocument(bytes: ByteArray): MetaDocument? {
    if (bytes.size > MAX_MERGE_BYTES) return null
    return try {
        val text = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes))
            .toString()
        MetaDocument(parseJson(if (text.startsWith('﻿')) text.substring(1) else text), text)
    } catch (_: Exception) {
        null
    }
}

data class MetaJsonLayout(val indent: String, val newline: Boolean)

private val LAYOUT = Regex("""^\s*[\[{][ \t]*\r?\n([ \t]+)\S""")

/** Indent and final newline of a file, so a merge keeps how its writer lays it out. */
fun metaJsonLayout(text: String): MetaJsonLayout =
    MetaJsonLayout(LAYOUT.find(text)?.groupValues?.get(1).orEmpty(), text.endsWith("\n"))

/**
 * The merge of [local] and [remote] ([base] may be null), as the bytes to keep, or null when the files are not
 * both JSON objects or both JSON arrays (the caller then keeps a conflict copy, as before).
 */
fun mergeMetaJson(base: ByteArray?, local: ByteArray, remote: ByteArray, tie: MetaMergeTie, path: String? = null): ByteArray? {
    if (path == SCHOOL_SUBJECTS_PATH) return mergeSchoolSubjects(base, local, remote, tie)
    val localDocument = parseDocument(local) ?: return null
    val remoteDocument = parseDocument(remote) ?: return null
    val bothObjects = localDocument.value is JsonValue.Obj && remoteDocument.value is JsonValue.Obj
    val bothArrays = localDocument.value is JsonValue.Arr && remoteDocument.value is JsonValue.Arr
    if (!bothObjects && !bothArrays) return null
    val baseDocument = base?.let { parseDocument(it) }
    val hasBase = baseDocument != null && (baseDocument.value is JsonValue.Obj) == bothObjects && (baseDocument.value is JsonValue.Arr) == bothArrays
    return try {
        val merged = mergeValue(if (hasBase) baseDocument!!.value else null, localDocument.value, remoteDocument.value, MergeContext(hasBase, metaLocalWins(tie), 0)) ?: return null
        serializeMetaJson(merged, metaJsonLayout(localDocument.text)).toByteArray(Charsets.UTF_8)
    } catch (_: Unmergeable) {
        null
    }
}

/** School subject ↔ note folder, shared with Kanti+ (fanotes/docs/KANTI_SUBJECTS.md). */
const val SCHOOL_SUBJECTS_PATH = ".fanotes/schulnetz/subjects.json"

/**
 * `subjects.json` merges per subject key and never fails, so it never becomes a conflict copy (twin of
 * mergeSchoolSubjects in metaMerge.ts). An entry both sides changed: the newer `updatedAt` wins (a tie: the usual
 * device rule); the loser's fields the winner lacks stay. Other top-level fields merge like any `.fanotes` file.
 */
fun mergeSchoolSubjects(base: ByteArray?, local: ByteArray, remote: ByteArray, tie: MetaMergeTie): ByteArray {
    val localWins = metaLocalWins(tie)
    val localDocument = parseDocument(local)
    val remoteDocument = parseDocument(remote)
    val localValue = localDocument?.value as? JsonValue.Obj
    val remoteValue = remoteDocument?.value as? JsonValue.Obj
    if (localValue == null && remoteValue == null) return if (localWins) local else remote
    if (localValue == null) return remote
    if (remoteValue == null) return local
    val baseValue = base?.let { parseDocument(it) }?.value as? JsonValue.Obj
    fun withoutSubjects(value: JsonValue.Obj) = JsonValue.Obj(LinkedHashMap(value.fields.filterKeys { it != "subjects" }))
    val rest = try {
        mergeValue(baseValue?.let { withoutSubjects(it) }, withoutSubjects(localValue), withoutSubjects(remoteValue), MergeContext(baseValue != null, localWins, 0))
    } catch (_: Unmergeable) {
        withoutSubjects(if (localWins) localValue else remoteValue)
    }
    val ours = localValue.fields["subjects"] as? JsonValue.Obj ?: JsonValue.Obj()
    val theirs = remoteValue.fields["subjects"] as? JsonValue.Obj ?: JsonValue.Obj()
    val subjects = JsonValue.Obj()
    for (key in ours.fields.keys.toList() + theirs.fields.keys.filter { !ours.fields.containsKey(it) }) {
        val left = ours.fields[key]
        val right = theirs.fields[key]
        val entry: JsonValue? = when {
            left == null || right == null || same(left, right) -> left ?: right
            left !is JsonValue.Obj || right !is JsonValue.Obj -> when {
                left is JsonValue.Obj -> left
                right is JsonValue.Obj -> right
                else -> if (localWins) left else right
            }
            else -> {
                val leftTime = timeOf(left.fields["updatedAt"])
                val rightTime = timeOf(right.fields["updatedAt"])
                val leftWins = when {
                    leftTime != null && rightTime != null && leftTime != rightTime -> leftTime > rightTime
                    leftTime != null && rightTime == null -> true
                    leftTime == null && rightTime != null -> false
                    else -> localWins
                }
                val winner = if (leftWins) left else right
                val loser = if (leftWins) right else left
                val combined = JsonValue.Obj(LinkedHashMap(winner.fields))
                for ((field, value) in loser.fields) if (!combined.fields.containsKey(field)) combined.fields[field] = value
                combined
            }
        }
        if (entry != null) subjects.fields[key] = entry
    }
    val restObject = rest as? JsonValue.Obj ?: JsonValue.Obj()
    val out = JsonValue.Obj()
    for (key in localValue.fields.keys.toList() + remoteValue.fields.keys.filter { !localValue.fields.containsKey(it) }) {
        if (key == "subjects") out.fields[key] = subjects
        else restObject.fields[key]?.let { out.fields[key] = it }
    }
    if (!out.fields.containsKey("subjects")) out.fields["subjects"] = subjects
    return serializeMetaJson(out, metaJsonLayout(localDocument!!.text)).toByteArray(Charsets.UTF_8)
}

/** Same data, whatever the layout or key order: identical canonical text. Null when the bytes are not JSON. */
fun canonicalMetaBytes(bytes: ByteArray): ByteArray? = parseDocument(bytes)?.let { canonicalMetaJson(it.value).toByteArray(Charsets.UTF_8) }

/** `JSON.stringify(value, null, indent)` plus the final newline: JavaScript's key order, numbers and escapes. */
fun serializeMetaJson(value: JsonValue, layout: MetaJsonLayout): String = buildString {
    appendJs(value, layout.indent, "")
    if (layout.newline) append('\n')
}

private fun StringBuilder.appendJs(value: JsonValue, indent: String, current: String) {
    when (value) {
        is JsonValue.Null -> append("null")
        is JsonValue.Bool -> append(if (value.value) "true" else "false")
        is JsonValue.Num -> append(jsNumberText(value.value))
        is JsonValue.Str -> append(jsJsonString(value.value))
        is JsonValue.Arr -> {
            if (value.items.isEmpty()) { append("[]"); return }
            val inner = current + indent
            append('[')
            value.items.forEachIndexed { index, item ->
                if (index > 0) append(',')
                if (indent.isNotEmpty()) append('\n').append(inner)
                appendJs(item, indent, inner)
            }
            if (indent.isNotEmpty()) append('\n').append(current)
            append(']')
        }
        is JsonValue.Obj -> {
            if (value.fields.isEmpty()) { append("{}"); return }
            val inner = current + indent
            append('{')
            jsKeyOrder(value.fields.keys).forEachIndexed { index, key ->
                if (index > 0) append(',')
                if (indent.isNotEmpty()) append('\n').append(inner)
                append(jsJsonString(key)).append(':')
                if (indent.isNotEmpty()) append(' ')
                appendJs(value.fields.getValue(key), indent, inner)
            }
            if (indent.isNotEmpty()) append('\n').append(current)
            append('}')
        }
    }
}

private val ARRAY_INDEX = Regex("""^(?:0|[1-9][0-9]*)$""")

/** JavaScript enumerates array-index keys (0 … 2^32 - 2) first, ascending, then the others in insertion order. */
fun jsKeyOrder(keys: Collection<String>): List<String> {
    val (indexes, names) = keys.partition { ARRAY_INDEX.matches(it) && it.length <= 10 && it.toLong() <= 4_294_967_294L }
    return indexes.sortedBy { it.toLong() } + names
}

/** `JSON.stringify` of a string: `"`, `\`, the short escapes, other controls and lone surrogates as `\uXXXX`. */
fun jsJsonString(value: String): String = buildString(value.length + 2) {
    append('"')
    var index = 0
    while (index < value.length) {
        val char = value[index]
        when {
            char == '"' -> append("\\\"")
            char == '\\' -> append("\\\\")
            char == '\b' -> append("\\b")
            char == '\u000C' -> append("\\f")
            char == '\n' -> append("\\n")
            char == '\r' -> append("\\r")
            char == '\t' -> append("\\t")
            char.code < 0x20 -> append("\\u%04x".format(char.code))
            Character.isHighSurrogate(char) && index + 1 < value.length && Character.isLowSurrogate(value[index + 1]) -> {
                append(char).append(value[index + 1])
                index += 1
            }
            Character.isSurrogate(char) -> append("\\u%04x".format(char.code))
            else -> append(char)
        }
        index += 1
    }
    append('"')
}

/** ECMAScript Number::toString, as `JSON.stringify` prints numbers (non-finite values print as null). */
fun jsNumberText(value: Double): String {
    if (value.isNaN() || value.isInfinite()) return "null"
    if (value == 0.0) return "0"
    val decimal = BigDecimal(java.lang.Double.toString(Math.abs(value))).stripTrailingZeros()
    val digits = decimal.unscaledValue().toString()
    val k = digits.length
    val n = k - decimal.scale()
    val body = when {
        n in k..21 -> digits + "0".repeat(n - k)
        n in 1..21 -> digits.substring(0, n) + "." + digits.substring(n)
        n in -5..0 -> "0." + "0".repeat(-n) + digits
        else -> {
            val exponent = n - 1
            val mantissa = if (k == 1) digits else digits[0] + "." + digits.substring(1)
            mantissa + "e" + (if (exponent >= 0) "+" else "-") + Math.abs(exponent)
        }
    }
    return if (value < 0) "-$body" else body
}
