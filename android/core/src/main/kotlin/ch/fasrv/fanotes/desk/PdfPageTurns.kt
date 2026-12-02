package ch.fasrv.fanotes.desk

import java.util.zip.Inflater

/**
 * The page's own `/Rotate` of every page of a PDF, in page order (0, 90, 180 or 270, clockwise).
 *
 * Android's PdfRenderer reports page sizes with the rotation applied and draws rotated pages, but it never says by
 * how much a page is turned. The desktop needs that to tell its two ink frames apart (see `fanotes/src/lib/pdfFrame.ts`),
 * so this reads it from the file: the page tree from the catalog down, `/Rotate` inherited from `/Pages` nodes, and
 * objects inside compressed object streams (`/Type /ObjStm`, FlateDecode). Read-only and bounded; null when the tree
 * cannot be followed (an encrypted object stream, a damaged file). Callers treat null as "no page is turned", the
 * frame every Android build used before.
 */
fun pdfPageTurns(bytes: ByteArray, maxPages: Int = 20_000): List<Int>? = try {
    PdfTurnReader(bytes).pageTurns(maxPages)
} catch (_: Exception) {
    null
} catch (_: StackOverflowError) {
    null
}

/** True when any page carries its own /Rotate: only then do the desktop's two ink frames differ. */
fun pdfHasOwnTurn(turns: List<Int>?): Boolean = turns.orEmpty().any { it % 360 != 0 }

/** A quarter turn in 0, 90, 180, 270 (clockwise). */
fun normalizePdfTurn(degrees: Int): Int {
    val quarters = Math.round(degrees / 90.0).toInt()
    return ((quarters % 4 + 4) % 4) * 90
}

private class PdfTurnReader(private val bytes: ByteArray) {
    /** Object number -> offset just past its `obj` keyword (the latest definition in the file wins). */
    private val direct = HashMap<Int, Int>()
    /** Objects that live in object streams, as text. Only used for numbers without a direct definition. */
    private val packed = HashMap<Int, String>()
    private val textCache = HashMap<Int, String>()

    init {
        indexObjects()
    }

    fun pageTurns(maxPages: Int): List<Int>? {
        val root = lastRootRef() ?: return null
        val catalog = objectText(root) ?: return null
        val pagesRef = REF_AFTER("Pages").find(catalog)?.groupValues?.get(1)?.toIntOrNull() ?: return null
        val turns = ArrayList<Int>()
        val visited = HashSet<Int>()
        fun walk(number: Int, inherited: Int, depth: Int): Boolean {
            if (depth > 64 || !visited.add(number) || turns.size > maxPages) return false
            val text = objectText(number) ?: return false
            val own = rotateOf(text)
            val turn = own ?: inherited
            val kids = KIDS.find(text)
            if (kids != null) {
                for (match in REF.findAll(kids.groupValues[1])) {
                    val kid = match.groupValues[1].toIntOrNull() ?: return false
                    if (!walk(kid, turn, depth + 1)) return false
                }
                return true
            }
            turns += normalizePdfTurn(turn)
            return true
        }
        if (!walk(pagesRef, 0, 0)) return null
        return turns.takeIf { it.isNotEmpty() && it.size <= maxPages }
    }

    private fun rotateOf(text: String): Int? {
        ROTATE_REF.find(text)?.let { match ->
            val target = match.groupValues[1].toIntOrNull() ?: return null
            return objectText(target)?.trim()?.toIntOrNull()
        }
        return ROTATE.find(text)?.groupValues?.get(1)?.toIntOrNull()
    }

    private fun lastRootRef(): Int? {
        val needle = "/Root".toByteArray(Charsets.ISO_8859_1)
        var index = lastIndexOf(needle, bytes.size - needle.size)
        while (index >= 0) {
            val window = latin1(index, minOf(bytes.size, index + 64))
            ROOT.find(window)?.let { return it.groupValues[1].toIntOrNull() }
            index = lastIndexOf(needle, index - 1)
        }
        return null
    }

    private fun objectText(number: Int): String? {
        textCache[number]?.let { return it }
        val offset = direct[number]
        val text = if (offset != null) directText(offset) else packed[number]
        if (text != null) textCache[number] = text
        return text
    }

    /** The object's text up to `stream` or `endobj`, at most 256 KiB. */
    private fun directText(offset: Int): String {
        val limit = minOf(bytes.size, offset + 256 * 1024)
        val end = minOf(indexOf(STREAM, offset, limit).takeIf { it >= 0 } ?: limit, indexOf(ENDOBJ, offset, limit).takeIf { it >= 0 } ?: limit)
        return latin1(offset, end)
    }

    private fun indexObjects() {
        var index = 0
        val size = bytes.size
        while (true) {
            index = indexOf(OBJ, index, size)
            if (index < 0) break
            val after = index + OBJ.size
            val delimited = after >= size || isDelimiter(bytes[after])
            if (delimited && index > 0 && isWhite(bytes[index - 1])) {
                val number = objectNumberBefore(index)
                if (number != null) direct[number] = after
            }
            index = after
        }
        // Object streams: only after every direct object is known, so a direct definition always wins.
        for ((_, offset) in direct.toList()) {
            val head = directText(offset)
            if (!OBJSTM.containsMatchIn(head)) continue
            runCatching { readObjectStream(offset, head) }
        }
    }

    private fun readObjectStream(offset: Int, head: String) {
        if (FILTER.find(head)?.groupValues?.get(1)?.let { it != "FlateDecode" } == true) return
        if (head.contains("/DecodeParms")) return
        val count = INT_AFTER("N").find(head)?.groupValues?.get(1)?.toIntOrNull() ?: return
        val first = INT_AFTER("First").find(head)?.groupValues?.get(1)?.toIntOrNull() ?: return
        if (count <= 0 || count > 1_000_000 || first < 0) return
        val streamAt = indexOf(STREAM, offset, minOf(bytes.size, offset + 256 * 1024))
        if (streamAt < 0) return
        var start = streamAt + STREAM.size
        if (start < bytes.size && bytes[start] == '\r'.code.toByte()) start += 1
        if (start < bytes.size && bytes[start] == '\n'.code.toByte()) start += 1
        val length = REF_AFTER("Length").find(head)?.groupValues?.get(1)?.toIntOrNull()?.let { ref -> objectText(ref)?.trim()?.toIntOrNull() }
            ?: INT_AFTER("Length").find(head)?.groupValues?.get(1)?.toIntOrNull()
            ?: (indexOf(ENDSTREAM, start, bytes.size).takeIf { it >= 0 }?.minus(start))
            ?: return
        if (length <= 0 || start + length > bytes.size) return
        val data = inflate(bytes, start, length) ?: return
        val text = String(data, Charsets.ISO_8859_1)
        val header = text.substring(0, minOf(first, text.length)).trim().split(WHITE).mapNotNull { it.toIntOrNull() }
        val pairs = header.chunked(2).filter { it.size == 2 }.take(count)
        for ((position, pair) in pairs.withIndex()) {
            val number = pair[0]
            if (direct.containsKey(number) || packed.containsKey(number)) continue
            val from = first + pair[1]
            val to = pairs.getOrNull(position + 1)?.let { first + it[1] } ?: text.length
            if (from < 0 || from > text.length || to < from) continue
            packed[number] = text.substring(from, minOf(to, text.length))
        }
    }

    private fun objectNumberBefore(objIndex: Int): Int? {
        // "<number> <generation> obj"
        var cursor = objIndex - 1
        while (cursor >= 0 && isWhite(bytes[cursor])) cursor -= 1
        val genEnd = cursor
        while (cursor >= 0 && isDigit(bytes[cursor])) cursor -= 1
        if (cursor == genEnd || genEnd - cursor > 5) return null
        if (cursor < 0 || !isWhite(bytes[cursor])) return null
        while (cursor >= 0 && isWhite(bytes[cursor])) cursor -= 1
        val numEnd = cursor
        while (cursor >= 0 && isDigit(bytes[cursor])) cursor -= 1
        if (cursor == numEnd || numEnd - cursor > 10) return null
        if (cursor >= 0 && !isDelimiter(bytes[cursor])) return null
        return latin1(cursor + 1, numEnd + 1).toIntOrNull()
    }

    private fun latin1(from: Int, to: Int) = String(bytes, from, (to - from).coerceAtLeast(0), Charsets.ISO_8859_1)

    private fun indexOf(needle: ByteArray, from: Int, until: Int): Int {
        val last = until - needle.size
        var index = from.coerceAtLeast(0)
        outer@ while (index <= last) {
            if (bytes[index] != needle[0]) { index += 1; continue }
            for (k in 1 until needle.size) if (bytes[index + k] != needle[k]) { index += 1; continue@outer }
            return index
        }
        return -1
    }

    private fun lastIndexOf(needle: ByteArray, from: Int): Int {
        var index = minOf(from, bytes.size - needle.size)
        outer@ while (index >= 0) {
            for (k in needle.indices) if (bytes[index + k] != needle[k]) { index -= 1; continue@outer }
            return index
        }
        return -1
    }

    companion object {
        private val OBJ = "obj".toByteArray(Charsets.ISO_8859_1)
        private val STREAM = "stream".toByteArray(Charsets.ISO_8859_1)
        private val ENDSTREAM = "endstream".toByteArray(Charsets.ISO_8859_1)
        private val ENDOBJ = "endobj".toByteArray(Charsets.ISO_8859_1)
        private val WHITE = Regex("\\s+")
        private val ROOT = Regex("^/Root\\s+(\\d+)\\s+\\d+\\s+R")
        private val KIDS = Regex("/Kids\\s*\\[([^\\]]*)\\]")
        private val REF = Regex("(\\d+)\\s+\\d+\\s+R")
        private val ROTATE = Regex("/Rotate\\s+(-?\\d+)(?![\\d.])")
        private val ROTATE_REF = Regex("/Rotate\\s+(\\d+)\\s+\\d+\\s+R")
        private val OBJSTM = Regex("/Type\\s*/ObjStm\\b")
        private val FILTER = Regex("/Filter\\s*\\[?\\s*/([A-Za-z0-9]+)")
        private fun REF_AFTER(key: String) = Regex("/$key\\s+(\\d+)\\s+\\d+\\s+R")
        private fun INT_AFTER(key: String) = Regex("/$key\\s+(\\d+)(?![\\d.]|\\s+\\d+\\s+R)")

        private fun isWhite(byte: Byte) = byte == 0x20.toByte() || byte == 0x0A.toByte() || byte == 0x0D.toByte() || byte == 0x09.toByte() || byte == 0x0C.toByte() || byte == 0x00.toByte()
        private fun isDigit(byte: Byte) = byte in '0'.code.toByte()..'9'.code.toByte()
        private fun isDelimiter(byte: Byte) = isWhite(byte) || byte.toInt().toChar() in "()<>[]{}/%"

        private fun inflate(bytes: ByteArray, start: Int, length: Int): ByteArray? {
            val inflater = Inflater()
            return try {
                inflater.setInput(bytes, start, length)
                val out = java.io.ByteArrayOutputStream(minOf(length.toLong() * 4, 1L shl 20).toInt().coerceAtLeast(32))
                val buffer = ByteArray(64 * 1024)
                while (!inflater.finished()) {
                    val read = inflater.inflate(buffer)
                    if (read == 0) {
                        if (inflater.needsInput() || inflater.needsDictionary()) break
                    }
                    out.write(buffer, 0, read)
                    if (out.size() > 64 * 1024 * 1024) return null
                }
                out.toByteArray()
            } catch (_: Exception) {
                null
            } catch (_: OutOfMemoryError) {
                null
            } finally {
                inflater.end()
            }
        }
    }
}
