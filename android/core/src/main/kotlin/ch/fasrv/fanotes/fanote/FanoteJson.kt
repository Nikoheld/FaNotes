package ch.fasrv.fanotes.fanote

import ch.fasrv.fanotes.json.JsonValue

/*
 * Canonical JSON for manifest.json, the rules of fanotes/src/lib/fanote/canonicalJson.ts: keys sorted by UTF-16
 * code units, `JSON.stringify(value, null, 2)` layout plus a final newline, JSON.stringify string escapes, numbers
 * only as safe integers. The parser is strict RFC 8259 (as `JSON.parse`), not the lenient app-wide one: both
 * platforms must accept and refuse the same manifests.
 */

private const val MAX_SAFE_INTEGER = 9_007_199_254_740_991.0
private const val MAX_DEPTH = 32

private fun invalid(detail: String) = fanoteError(FanoteErrorCode.MANIFEST_INVALID, "Invalid manifest: $detail")

/** True when [value] is an integer `Number.isSafeInteger` accepts (and not -0). */
internal fun isCanonicalInteger(value: Double): Boolean =
    !value.isNaN() && !value.isInfinite() && value == Math.floor(value) && Math.abs(value) <= MAX_SAFE_INTEGER &&
        !(value == 0.0 && 1.0 / value < 0)

fun canonicalInteger(value: Long): JsonValue.Num {
    require(Math.abs(value.toDouble()) <= MAX_SAFE_INTEGER) { "not a safe integer" }
    return JsonValue.Num(value.toString(), value.toDouble())
}

fun canonicalJson(value: JsonValue): String = buildString {
    writeCanonical(value, "")
    append('\n')
}

private fun StringBuilder.writeCanonical(value: JsonValue, indent: String) {
    when (value) {
        is JsonValue.Null -> append("null")
        is JsonValue.Bool -> append(if (value.value) "true" else "false")
        is JsonValue.Str -> appendJsString(value.value)
        is JsonValue.Num -> {
            if (!isCanonicalInteger(value.value)) throw invalid("numbers must be safe integers (got ${value.raw})")
            append(value.value.toLong().toString())
        }
        is JsonValue.Arr -> {
            if (value.items.isEmpty()) {
                append("[]")
                return
            }
            val inner = "$indent  "
            append("[\n")
            value.items.forEachIndexed { index, item ->
                if (index > 0) append(",\n")
                append(inner)
                writeCanonical(item, inner)
            }
            append('\n').append(indent).append(']')
        }
        is JsonValue.Obj -> {
            if (value.fields.isEmpty()) {
                append("{}")
                return
            }
            val inner = "$indent  "
            append("{\n")
            value.fields.keys.sorted().forEachIndexed { index, key ->
                if (index > 0) append(",\n")
                append(inner)
                appendJsString(key)
                append(": ")
                writeCanonical(value.fields.getValue(key), inner)
            }
            append('\n').append(indent).append('}')
        }
    }
}

/** `JSON.stringify` of a string: ", \, \b \f \n \r \t, other controls and lone surrogates as \u escapes. */
internal fun StringBuilder.appendJsString(value: String) {
    append('"')
    var i = 0
    while (i < value.length) {
        val c = value[i]
        when {
            c == '"' -> append("\\\"")
            c == '\\' -> append("\\\\")
            c == '\b' -> append("\\b")
            c == '\u000C' -> append("\\f")
            c == '\n' -> append("\\n")
            c == '\r' -> append("\\r")
            c == '\t' -> append("\\t")
            c.code < 0x20 -> append("\\u").append(String.format(java.util.Locale.ROOT, "%04x", c.code))
            Character.isHighSurrogate(c) && i + 1 < value.length && Character.isLowSurrogate(value[i + 1]) -> {
                append(c).append(value[i + 1])
                i += 1
            }
            Character.isSurrogate(c) -> append("\\u").append(String.format(java.util.Locale.ROOT, "%04x", c.code))
            else -> append(c)
        }
        i += 1
    }
    append('"')
}

/** Throws unless every number in [value] is a canonical integer; same depth rule as assertCanonicalNumbers. */
internal fun assertCanonicalNumbers(value: JsonValue, depth: Int = 0) {
    if (depth > MAX_DEPTH) throw invalid("nests too deeply")
    when (value) {
        is JsonValue.Num -> if (!isCanonicalInteger(value.value)) throw invalid("numbers must be safe integers (got ${value.raw})")
        is JsonValue.Arr -> value.items.forEach { assertCanonicalNumbers(it, depth + 1) }
        is JsonValue.Obj -> value.fields.values.forEach { assertCanonicalNumbers(it, depth + 1) }
        else -> Unit
    }
}

/** Strict JSON (`JSON.parse` grammar: whitespace is space, tab, LF, CR only). */
fun parseStrictJson(text: String): JsonValue = StrictJsonParser(text).parseDocument()

private class StrictJsonParser(private val text: String) {
    private var index = 0
    private var depth = 0

    fun parseDocument(): JsonValue {
        val value = readValue()
        skip()
        if (index != text.length) throw invalid("trailing data")
        return value
    }

    private fun readValue(): JsonValue {
        skip()
        if (index >= text.length) throw invalid("unexpected end")
        depth += 1
        // Far past any manifest, low enough that recursion can never overflow the stack.
        if (depth > 512) throw invalid("nests too deeply")
        val value = when (text[index]) {
            '{' -> readObject()
            '[' -> readArray()
            '"' -> JsonValue.Str(readString())
            't' -> literal("true", JsonValue.Bool(true))
            'f' -> literal("false", JsonValue.Bool(false))
            'n' -> literal("null", JsonValue.Null)
            '-', in '0'..'9' -> readNumber()
            else -> throw invalid("unexpected character")
        }
        depth -= 1
        return value
    }

    private fun literal(token: String, value: JsonValue): JsonValue {
        if (!text.startsWith(token, index)) throw invalid("bad literal")
        index += token.length
        return value
    }

    private fun readObject(): JsonValue.Obj {
        index += 1
        val result = JsonValue.Obj()
        skip()
        if (peek('}')) {
            index += 1
            return result
        }
        while (true) {
            skip()
            if (!peek('"')) throw invalid("expected key")
            val key = readString()
            skip()
            expect(':')
            result.fields[key] = readValue()
            skip()
            when {
                peek(',') -> index += 1
                peek('}') -> {
                    index += 1
                    return result
                }
                else -> throw invalid("expected , or }")
            }
        }
    }

    private fun readArray(): JsonValue.Arr {
        index += 1
        val result = JsonValue.Arr()
        skip()
        if (peek(']')) {
            index += 1
            return result
        }
        while (true) {
            result.items.add(readValue())
            skip()
            when {
                peek(',') -> index += 1
                peek(']') -> {
                    index += 1
                    return result
                }
                else -> throw invalid("expected , or ]")
            }
        }
    }

    private fun readString(): String {
        index += 1
        val out = StringBuilder()
        while (index < text.length) {
            val c = text[index++]
            when {
                c == '"' -> return out.toString()
                c == '\\' -> {
                    if (index >= text.length) throw invalid("bad escape")
                    when (val e = text[index++]) {
                        '"', '\\', '/' -> out.append(e)
                        'b' -> out.append('\b')
                        'f' -> out.append('\u000C')
                        'n' -> out.append('\n')
                        'r' -> out.append('\r')
                        't' -> out.append('\t')
                        'u' -> {
                            if (index + 4 > text.length) throw invalid("bad unicode escape")
                            val hex = text.substring(index, index + 4)
                            if (!hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) throw invalid("bad unicode escape")
                            out.append(hex.toInt(16).toChar())
                            index += 4
                        }
                        else -> throw invalid("bad escape")
                    }
                }
                c.code < 0x20 -> throw invalid("control character in string")
                else -> out.append(c)
            }
        }
        throw invalid("unterminated string")
    }

    private fun readNumber(): JsonValue.Num {
        val start = index
        if (peek('-')) index += 1
        if (index >= text.length || text[index] !in '0'..'9') throw invalid("bad number")
        if (text[index] == '0') index += 1 else while (index < text.length && text[index] in '0'..'9') index += 1
        if (peek('.')) {
            index += 1
            if (index >= text.length || text[index] !in '0'..'9') throw invalid("bad number")
            while (index < text.length && text[index] in '0'..'9') index += 1
        }
        if (index < text.length && (text[index] == 'e' || text[index] == 'E')) {
            index += 1
            if (index < text.length && (text[index] == '+' || text[index] == '-')) index += 1
            if (index >= text.length || text[index] !in '0'..'9') throw invalid("bad number")
            while (index < text.length && text[index] in '0'..'9') index += 1
        }
        val raw = text.substring(start, index)
        return JsonValue.Num(raw, raw.toDouble())
    }

    private fun skip() {
        while (index < text.length && (text[index] == ' ' || text[index] == '\t' || text[index] == '\n' || text[index] == '\r')) index += 1
    }

    private fun peek(c: Char) = index < text.length && text[index] == c

    private fun expect(c: Char) {
        if (!peek(c)) throw invalid("expected $c")
        index += 1
    }
}
