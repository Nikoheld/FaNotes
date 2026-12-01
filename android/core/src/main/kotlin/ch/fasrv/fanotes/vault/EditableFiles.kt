package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.json.JsonValue
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/** A plain-text file opens for editing only up to this size; a bigger one stays read-only. */
const val TEXT_FILE_EDIT_MAX_BYTES = 2L * 1024 * 1024

/** Extensions of plain-text files that open in the in-app text editor (after a content check, see [sniffText]). */
val TEXT_FILE_EXTENSIONS = setOf(
    ".txt", ".text", ".csv", ".tsv", ".json", ".jsonl", ".xml", ".yaml", ".yml", ".ini", ".cfg", ".conf", ".toml", ".properties",
    ".log", ".tex", ".bib", ".html", ".htm", ".css", ".js", ".mjs", ".ts", ".tsx", ".jsx", ".py", ".java", ".kt", ".kts",
    ".c", ".cpp", ".cc", ".h", ".hpp", ".cs", ".go", ".rs", ".rb", ".php", ".sql", ".r", ".swift", ".lua",
    ".sh", ".bash", ".bat", ".ps1", ".gradle", ".srt", ".vtt",
)

/** True when the file name says plain text. Only a hint: the bytes still decide ([sniffText]). */
fun isTextFileName(name: String): Boolean = extensionOf(name) in TEXT_FILE_EXTENSIONS

/**
 * True when [bytes] (a file or its head) read as UTF-8 text: no NUL byte, valid UTF-8 (a character cut off at the end of a
 * head is allowed) and hardly any control characters other than tab, newline and carriage return.
 */
fun sniffText(bytes: ByteArray, truncated: Boolean = false): Boolean {
    if (bytes.isEmpty()) return true
    if (bytes.any { it == 0.toByte() }) return false
    // A head that ends inside a multi-byte character is still text: retry without up to three trailing bytes.
    val text = (0..(if (truncated) 3 else 0)).firstNotNullOfOrNull { cut ->
        val decoder = Charsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT).onUnmappableCharacter(CodingErrorAction.REPORT)
        try { decoder.decode(ByteBuffer.wrap(bytes, 0, bytes.size - cut)).toString() } catch (_: CharacterCodingException) { null }
    } ?: return false
    val control = text.count { it.code < 32 && it != '\n' && it != '\r' && it != '\t' && it != '\u000C' }
    return control * 100 <= text.length
}

/** The line ending a file uses; text in the editor always has `\n`. */
enum class LineEnding(val text: String) { LF("\n"), CRLF("\r\n"), CR("\r") }

/**
 * A text file as the editor holds it: [text] has `\n` line ends, the rest remembers how the file was written.
 * [size] and [mtime] are what the file looked like when it was read; a save refuses to replace a file that changed since.
 */
data class TextFileContent(val text: String, val lineEnding: LineEnding, val bom: Boolean, val size: Long = -1, val mtime: Long = -1)

/** Decodes a text file's bytes; the dominant line ending and a byte order mark are remembered for [encodeTextFile]. */
fun decodeTextFile(bytes: ByteArray): TextFileContent {
    val bom = bytes.size >= 3 && bytes[0] == 0xEF.toByte() && bytes[1] == 0xBB.toByte() && bytes[2] == 0xBF.toByte()
    val raw = String(bytes, if (bom) 3 else 0, bytes.size - if (bom) 3 else 0, Charsets.UTF_8)
    val crlf = Regex("\r\n").findAll(raw).count()
    val lf = raw.count { it == '\n' } - crlf
    val cr = raw.count { it == '\r' } - crlf
    val ending = when {
        crlf == 0 && lf == 0 && cr > 0 -> LineEnding.CR
        crlf > lf -> LineEnding.CRLF
        else -> LineEnding.LF
    }
    return TextFileContent(raw.replace("\r\n", "\n").replace('\r', '\n'), ending, bom)
}

/** The bytes to write back: the original line ending and byte order mark; a trailing newline stays as it is in [text]. */
fun encodeTextFile(content: TextFileContent): ByteArray {
    val body = content.text.replace("\r\n", "\n").replace('\r', '\n').let { if (content.lineEnding == LineEnding.LF) it else it.replace("\n", content.lineEnding.text) }
    val bytes = body.toByteArray(Charsets.UTF_8)
    return if (content.bom) byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte()) + bytes else bytes
}

/**
 * Why a file is (not) edited as text. Only [Editable] is ever written back. [Mixed] is a file whose line endings differ
 * from line to line: it could not be written back byte for byte, so it stays read-only.
 */
enum class TextFileState { Editable, TooLarge, NotText, Mixed }

/** The edit is refused because the file changed on disk after it was read. */
class TextFileChangedException : java.io.IOException("The file changed since it was opened")

/**
 * Reads [path] for the text editor: its content and whether it may be edited. Null when the file does not exist.
 * A file is only [TextFileState.Editable] when it was read completely, is valid UTF-8 and decodes and encodes back to the
 * very same bytes, so saving without a change can never alter it.
 */
fun readTextFile(io: VaultIo, path: String, maxBytes: Long = TEXT_FILE_EDIT_MAX_BYTES): Pair<TextFileState, TextFileContent?>? {
    if (!io.exists(path)) return null
    val size = io.size(path)
    val mtime = io.mtime(path)
    if (size > maxBytes) {
        val head = io.readHead(path, 8192)
        return if (head != null && sniffText(head.bytes, truncated = !head.complete)) TextFileState.TooLarge to null else TextFileState.NotText to null
    }
    val bytes = io.read(path) ?: return null
    // The file grew past the cap between the size check and the read.
    if (bytes.size > maxBytes) return TextFileState.TooLarge to null
    if (!sniffText(bytes)) return TextFileState.NotText to null
    val content = decodeTextFile(bytes).copy(size = bytes.size.toLong(), mtime = mtime)
    if (!encodeTextFile(content).contentEquals(bytes)) return TextFileState.Mixed to null
    return TextFileState.Editable to content
}

/**
 * Writes the edited text through the vault's atomic write (temp file, then rename); the file keeps its line ending and
 * byte order mark. Refuses a text over [maxBytes] and a file that changed on disk since it was read. Returns the content
 * with the new size and time, the base of the next save.
 */
fun writeTextFile(io: VaultIo, path: String, content: TextFileContent, maxBytes: Long = TEXT_FILE_EDIT_MAX_BYTES): TextFileContent {
    val bytes = encodeTextFile(content)
    if (bytes.size > maxBytes) throw FileTooLargeException(maxBytes)
    if (content.size >= 0) {
        if (!io.exists(path) || io.size(path) != content.size || io.mtime(path) != content.mtime) throw TextFileChangedException()
    }
    io.write(path, bytes)
    return content.copy(size = bytes.size.toLong(), mtime = io.mtime(path))
}

/** Pictures that can become a handwriting worksheet. HEIC and HEIF are decoded by the device first. */
val IMAGE_EDIT_EXTENSIONS = setOf(".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".heif")

fun isImageEditable(name: String): Boolean = extensionOf(name) in IMAGE_EDIT_EXTENSIONS

/** True for the Word and PowerPoint files the desktop converts to a PDF note. */
fun isOfficeFile(name: String): Boolean = extensionOf(name).let { it == ".docx" || it == ".pptx" }

private const val OFFICE_NAME_SLOTS = 40

/** `Name.pdf`, `Name (Word).pdf`, `Name (Word 2).pdf` ... the names the desktop gives a conversion, in order. */
fun officePdfCandidates(officePath: String): List<String> {
    val folder = officePath.substringBeforeLast('/', "")
    val stem = officePath.substringAfterLast('/').substringBeforeLast('.')
    val suffix = if (extensionOf(officePath) == ".pptx") "PowerPoint" else "Word"
    return (0 until OFFICE_NAME_SLOTS).map { index ->
        val leaf = when (index) { 0 -> "$stem.pdf"; 1 -> "$stem ($suffix).pdf"; else -> "$stem ($suffix $index).pdf" }
        if (folder.isEmpty()) leaf else "$folder/$leaf"
    }
}

/**
 * The PDF note the desktop made from the Word or PowerPoint file [officePath]: a candidate PDF whose `.famd` records the
 * file as its `officeSource` (newest conversion wins). Null when there is none.
 */
fun findConvertedOfficePdf(io: VaultIo, officePath: String): String? {
    if (!isOfficeFile(officePath)) return null
    var best: String? = null
    var bestAt = ""
    for (candidate in officePdfCandidates(officePath)) {
        if (!io.exists(candidate)) continue
        val famd = companionPath(candidate, ".famd")
        val source = runCatching {
            val text = io.read(famd)?.decodeToString() ?: return@runCatching null
            parseFamd(text, unpackPoints = false).payload?.obj("officeSource")
        }.getOrNull() ?: continue
        val recorded = (source["path"] as? JsonValue.Str)?.value?.trim() ?: continue
        if (recorded != officePath) continue
        val at = source.string("convertedAt").orEmpty()
        if (best == null || at >= bestAt) { best = candidate; bestAt = at }
    }
    return best
}
