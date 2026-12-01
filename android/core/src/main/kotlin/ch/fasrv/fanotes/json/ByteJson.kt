package ch.fasrv.fanotes.json

/**
 * The bytes hold something [ByteJsonReader] does not read exactly as [parseJson] reads the decoded text (a Unicode
 * space between tokens, a broken escape). The caller then reads the text the old way; never shown to a user.
 */
class ByteJsonUnsupported(message: String) : Exception(message)

/**
 * [parseJson] over UTF-8 bytes in place: a note file is read without decoding it into one big string first. Values
 * come out as [parseJson] makes them (same number lexemes, same strings, insertion-ordered objects); the token
 * level is exposed so a caller (the famd ink reader) can stream a large part, such as stroke points, into its own
 * arrays instead of a tree. [nodes] counts the tree values built through [readValue] against [limits].
 *
 * The range must be well-formed UTF-8 (the famd reader checks that first).
 */
class ByteJsonReader(val bytes: ByteArray, start: Int, val end: Int, private val limits: JsonLimits = JsonLimits()) {
    var index = start
    private var nodes = 0

    fun atEnd(): Boolean = index >= end

    /** The byte at [index], or -1 at the end. */
    fun peek(): Int = if (index < end) bytes[index].toInt() and 0xFF else -1

    /** Skips whitespace the way `Char.isWhitespace` does for the text parser. */
    fun skip() {
        while (index < end) {
            val b = bytes[index].toInt() and 0xFF
            if (b == 0x20 || b in 0x09..0x0D || b in 0x1C..0x1F) {
                index++
                continue
            }
            if (b >= 0x80) {
                // A non-ASCII character where a token may start: the text parser skips Unicode spaces too.
                val char = decodeCharAt(index)
                if (char != null && char.isWhitespace()) throw ByteJsonUnsupported("unicode whitespace")
            }
            return
        }
    }

    private fun decodeCharAt(at: Int): Char? {
        val lead = bytes[at].toInt() and 0xFF
        val size = when {
            lead in 0xC2..0xDF -> 2
            lead in 0xE0..0xEF -> 3
            else -> return null
        }
        if (at + size > end) return null
        return String(bytes, at, size, Charsets.UTF_8).singleOrNull()
    }

    fun expect(char: Char) {
        if (peek() != char.code) throw JsonParseException("Expected '$char' at $index")
        index++
    }

    /** Consumes [char] when it is next (after whitespace). */
    fun consume(char: Char): Boolean {
        skip()
        if (peek() == char.code) {
            index++
            return true
        }
        return false
    }

    /** A value as a tree at [depth] (1 for the root), counted against [limits]. */
    fun readValue(depth: Int): JsonValue {
        skip()
        if (index >= end) throw JsonParseException("Unexpected end of JSON")
        nodes += 1
        if (depth > limits.maxDepth || nodes > limits.maxNodes) throw JsonLimitException(depth, nodes)
        return when (val b = peek()) {
            '{'.code -> readObject(depth)
            '['.code -> readArray(depth)
            '"'.code -> JsonValue.Str(readString())
            't'.code -> literal("true", jsonBool(true))
            'f'.code -> literal("false", jsonBool(false))
            'n'.code -> literal("null", jsonNull())
            '-'.code, in '0'.code..'9'.code -> readNumber()
            else -> throw JsonParseException("Unexpected byte $b at $index")
        }
    }

    private fun literal(token: String, value: JsonValue): JsonValue {
        if (index + token.length > end) throw JsonParseException("Expected $token at $index")
        for (i in token.indices) if (bytes[index + i].toInt() != token[i].code) throw JsonParseException("Expected $token at $index")
        index += token.length
        return value
    }

    private fun readObject(depth: Int): JsonValue.Obj {
        index++
        val obj = JsonValue.Obj()
        skip()
        if (peek() == '}'.code) {
            index++
            return obj
        }
        while (true) {
            skip()
            if (peek() != '"'.code) throw JsonParseException("Expected object key at $index")
            val key = readString()
            skip()
            expect(':')
            obj.fields[key] = readValue(depth + 1)
            skip()
            when (peek()) {
                '}'.code -> { index++; return obj }
                ','.code -> index++
                else -> throw JsonParseException("Expected ',' or '}' at $index")
            }
        }
    }

    private fun readArray(depth: Int): JsonValue.Arr {
        index++
        val array = JsonValue.Arr()
        skip()
        if (peek() == ']'.code) {
            index++
            return array
        }
        while (true) {
            array.items += readValue(depth + 1)
            skip()
            when (peek()) {
                ']'.code -> { index++; return array }
                ','.code -> index++
                else -> throw JsonParseException("Expected ',' or ']' at $index")
            }
        }
    }

    /**
     * After an object's `{` or a member: true when another member follows (the `,` is consumed), false at `}` (consumed).
     * [first] is true right after the `{`.
     */
    fun nextMember(first: Boolean): Boolean {
        skip()
        if (first) {
            if (peek() == '}'.code) { index++; return false }
            return true
        }
        return when (peek()) {
            '}'.code -> { index++; false }
            ','.code -> { index++; true }
            else -> throw JsonParseException("Expected ',' or '}' at $index")
        }
    }

    /** The same for an array's items. */
    fun nextItem(first: Boolean): Boolean {
        skip()
        if (first) {
            if (peek() == ']'.code) { index++; return false }
            return true
        }
        return when (peek()) {
            ']'.code -> { index++; false }
            ','.code -> { index++; true }
            else -> throw JsonParseException("Expected ',' or ']' at $index")
        }
    }

    /** Reads `"key"` and the `:` after it. */
    fun readKey(): String {
        skip()
        if (peek() != '"'.code) throw JsonParseException("Expected object key at $index")
        val key = readString()
        skip()
        expect(':')
        skip()
        return key
    }

    /**
     * When the string at [index] has no escape, its content range `[start, end)` (the quotes are consumed);
     * null (nothing consumed) when it has one.
     */
    fun plainStringRange(): IntArray? {
        if (peek() != '"'.code) throw JsonParseException("Expected string at $index")
        var scan = index + 1
        while (scan < end) {
            val b = bytes[scan].toInt() and 0xFF
            if (b == '"'.code) {
                val range = intArrayOf(index + 1, scan)
                index = scan + 1
                return range
            }
            if (b == '\\'.code) return null
            if (b < 0x20) throw JsonParseException("Raw control character in string")
            scan++
        }
        throw JsonParseException("Unterminated string")
    }

    fun readString(): String {
        if (peek() != '"'.code) throw JsonParseException("Expected '\"' at $index")
        val start = index + 1
        var scan = start
        while (scan < end) {
            val b = bytes[scan].toInt() and 0xFF
            if (b == '"'.code) {
                index = scan + 1
                return String(bytes, start, scan - start, Charsets.UTF_8)
            }
            if (b == '\\'.code) break
            if (b < 0x20) throw JsonParseException("Raw control character in string")
            scan++
        }
        // With escapes: plain runs are decoded as UTF-8, escapes as the text parser reads them.
        val out = StringBuilder()
        var run = start
        index = start
        while (index < end) {
            val b = bytes[index].toInt() and 0xFF
            when {
                b == '"'.code -> {
                    out.append(String(bytes, run, index - run, Charsets.UTF_8))
                    index++
                    return out.toString()
                }
                b == '\\'.code -> {
                    out.append(String(bytes, run, index - run, Charsets.UTF_8))
                    index++
                    out.append(readEscape())
                    run = index
                }
                b < 0x20 -> throw JsonParseException("Raw control character in string")
                else -> index++
            }
        }
        throw JsonParseException("Unterminated string")
    }

    private fun readEscape(): Char {
        if (index >= end) throw JsonParseException("Bad escape")
        return when (val b = bytes[index++].toInt() and 0xFF) {
            '"'.code, '\\'.code, '/'.code -> b.toChar()
            'b'.code -> '\b'
            'f'.code -> '\u000C'
            'n'.code -> '\n'
            'r'.code -> '\r'
            't'.code -> '\t'
            'u'.code -> {
                if (index + 4 > end) throw JsonParseException("Bad unicode escape")
                for (i in 0 until 4) if (bytes[index + i] < 0) throw ByteJsonUnsupported("non-ASCII in a unicode escape")
                val hex = String(bytes, index, 4, Charsets.ISO_8859_1)
                index += 4
                val code = hex.toIntOrNull(16) ?: throw JsonParseException("Bad unicode escape")
                code.toChar()
            }
            else -> throw JsonParseException("Bad escape \\${b.toChar()}")
        }
    }

    /** The extent of the number at [index] (grammar checked like the text parser); [index] moves past it. */
    private fun scanNumber(): Int {
        val start = index
        if (peek() == '-'.code) index++
        if (!digitAt(index)) throw JsonParseException("Bad number")
        if (bytes[index].toInt() == '0'.code) index++ else while (digitAt(index)) index++
        if (peek() == '.'.code) {
            index++
            if (!digitAt(index)) throw JsonParseException("Bad number")
            while (digitAt(index)) index++
        }
        if (peek() == 'e'.code || peek() == 'E'.code) {
            index++
            if (peek() == '+'.code || peek() == '-'.code) index++
            if (!digitAt(index)) throw JsonParseException("Bad number")
            while (digitAt(index)) index++
        }
        return start
    }

    private fun digitAt(at: Int) = at < end && bytes[at] >= '0'.code.toByte() && bytes[at] <= '9'.code.toByte()

    private fun readNumber(): JsonValue.Num {
        val start = scanNumber()
        val raw = String(bytes, start, index - start, Charsets.ISO_8859_1)
        val value = raw.toDoubleOrNull() ?: throw JsonParseException("Bad number $raw")
        return JsonValue.Num(raw, value)
    }

    /** True when a number starts at [index] (after whitespace). */
    fun atNumber(): Boolean {
        skip()
        val b = peek()
        return b == '-'.code || b in '0'.code..'9'.code
    }

    /**
     * The value of the number at [index], exactly as `raw.toDouble()` gives it, without building its lexeme for the
     * common short decimals (at most 15 significant digits, exponent within ±22: one exact division or product).
     */
    fun readDouble(): Double {
        val start = scanNumber()
        var at = start
        val negative = bytes[at].toInt() == '-'.code
        if (negative) at++
        var mantissa = 0L
        var digits = 0
        var exponent = 0
        var simple = true
        var fraction = false
        while (at < index) {
            val b = bytes[at].toInt()
            when {
                b >= '0'.code && b <= '9'.code -> {
                    if (mantissa != 0L || b != '0'.code) {
                        if (digits >= 15) { simple = false; break }
                        mantissa = mantissa * 10 + (b - '0'.code)
                        digits++
                    }
                    if (fraction) exponent--
                }
                b == '.'.code -> fraction = true
                else -> { simple = false; break } // An exponent part: leave it to the full parser.
            }
            at++
        }
        if (simple && exponent >= -22) {
            val magnitude = if (exponent == 0) mantissa.toDouble() else mantissa.toDouble() / POWERS[-exponent]
            return if (negative) -magnitude else magnitude
        }
        val raw = String(bytes, start, index - start, Charsets.ISO_8859_1)
        return raw.toDoubleOrNull() ?: throw JsonParseException("Bad number $raw")
    }

    /** Skips one value without building it (strings, numbers, nested containers). */
    fun skipValue() {
        skip()
        when (peek()) {
            '{'.code, '['.code -> {
                var depth = 0
                while (index < end) {
                    when (bytes[index].toInt()) {
                        '{'.code, '['.code -> { depth++; index++ }
                        '}'.code, ']'.code -> {
                            depth--
                            index++
                            if (depth == 0) return
                        }
                        '"'.code -> skipString()
                        else -> index++
                    }
                }
                throw JsonParseException("Unterminated value")
            }
            '"'.code -> skipString()
            else -> readValue(1)
        }
    }

    private fun skipString() {
        index++
        while (index < end) {
            when (bytes[index].toInt()) {
                '"'.code -> { index++; return }
                '\\'.code -> index += 2
                else -> index++
            }
        }
        throw JsonParseException("Unterminated string")
    }

    private companion object {
        val POWERS = DoubleArray(23).also { table ->
            var value = 1.0
            for (i in table.indices) {
                table[i] = value
                value *= 10.0
            }
        }
    }
}
