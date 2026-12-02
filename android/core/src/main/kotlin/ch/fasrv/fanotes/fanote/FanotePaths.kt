package ch.fasrv.fanotes.fanote

import java.text.Normalizer
import java.util.Locale

/*
 * Entry names, the rules of fanotes/src/lib/fanote/paths.ts. Written without regular expressions where JavaScript
 * and Java disagree (\s, ., $), so both platforms accept and refuse exactly the same names.
 */

const val MAX_ENTRY_NAME_BYTES = 1024
const val MAX_SEGMENT_BYTES = 255
const val MAX_ENTRY_DEPTH = 8

private const val FORBIDDEN = "\\:*?\"<>|"

private fun isSpace(c: Char): Boolean = when (c) {
    '\t', '\n', '\u000B', '\u000C', '\r', ' ', '\u00a0', '\u1680', '\u2028', '\u2029', '\u202f', '\u205f', '\u3000', '\ufeff' -> true
    else -> c in '\u2000'..'\u200a'
}

private val WINDOWS_DEVICES: Set<String> = buildSet {
    addAll(listOf("con", "prn", "aux", "nul"))
    for (digit in listOf("0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "¹", "²", "³")) {
        add("com$digit")
        add("lpt$digit")
    }
}

private fun isWindowsDevice(segment: String): Boolean {
    val dot = segment.indexOf('.')
    val stem = (if (dot < 0) segment else segment.substring(0, dot)).trimEnd(' ')
    return stem.lowercase(Locale.ROOT) in WINDOWS_DEVICES
}

internal fun utf8Length(text: String): Int = text.toByteArray(Charsets.UTF_8).size

private fun hasLoneSurrogate(text: String): Boolean {
    var i = 0
    while (i < text.length) {
        val c = text[i]
        if (Character.isHighSurrogate(c) && i + 1 < text.length && Character.isLowSurrogate(text[i + 1])) {
            i += 2
            continue
        }
        if (Character.isSurrogate(c)) return true
        i += 1
    }
    return false
}

/** Null when [name] is a valid entry path (a trailing slash marks a directory); otherwise the reason. */
fun entryNameProblem(name: String): String? {
    if (name.isEmpty()) return "empty name"
    if (hasLoneSurrogate(name)) return "lone surrogate"
    if (utf8Length(name) > MAX_ENTRY_NAME_BYTES) return "name too long"
    if (name != Normalizer.normalize(name, Normalizer.Form.NFC)) return "name is not NFC"
    val trimmed = if (name.endsWith('/')) name.dropLast(1) else name
    if (trimmed.isEmpty()) return "empty name"
    if (trimmed.startsWith('/')) return "absolute path"
    val segments = trimmed.split('/')
    if (segments.size > MAX_ENTRY_DEPTH) return "nested too deeply"
    for (segment in segments) {
        if (segment.isEmpty()) return "empty path segment"
        if (segment == "." || segment == "..") return "relative path segment"
        if (segment.any { it.code < 0x20 || it.code == 0x7f || it in FORBIDDEN }) return "forbidden character"
        if (isSpace(segment.first()) || isSpace(segment.last()) || segment.last() == '.') return "leading space or trailing space/dot"
        if (isWindowsDevice(segment)) return "reserved Windows name"
        if (utf8Length(segment) > MAX_SEGMENT_BYTES) return "path segment too long"
    }
    return null
}

fun assertEntryName(name: String) {
    val problem = entryNameProblem(name) ?: return
    throw fanoteError(FanoteErrorCode.BAD_ENTRY_NAME, "Bad entry name \"$name\": $problem")
}

/** The key two names collide under on a case-insensitive file system. */
fun entryFoldKey(name: String): String = Normalizer.normalize(name, Normalizer.Form.NFC).lowercase(Locale.ROOT)

/** Byte order of the UTF-8 encodings. */
val entryNameOrder: Comparator<String> = Comparator { a, b ->
    val x = a.toByteArray(Charsets.UTF_8)
    val y = b.toByteArray(Charsets.UTF_8)
    val n = minOf(x.size, y.size)
    for (i in 0 until n) {
        val d = (x[i].toInt() and 0xff) - (y[i].toInt() and 0xff)
        if (d != 0) return@Comparator d
    }
    x.size - y.size
}

val STORED_EXTENSIONS: Set<String> = setOf(
    "7z", "aac", "avif", "br", "bz2", "docx", "epub", "fanote", "flac", "gif", "gz", "heic", "heif", "jpeg", "jpg", "jxl",
    "m4a", "mkv", "mov", "mp3", "mp4", "odp", "ods", "odt", "oga", "ogg", "opus", "pdf", "png", "pptx", "webm", "webp",
    "woff", "woff2", "xlsx", "xz", "zip", "zst",
)

fun entryExtension(name: String): String {
    val base = name.substring(name.lastIndexOf('/') + 1)
    val dot = base.lastIndexOf('.')
    return if (dot > 0) base.substring(dot + 1).lowercase(Locale.ROOT) else ""
}

fun isStoredByName(name: String): Boolean = entryExtension(name) in STORED_EXTENSIONS
