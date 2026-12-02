package ch.fasrv.fanotes.vault

/**
 * Files other apps hand to FaNotes ("Teilen" / "Öffnen mit"): a PDF from mail, Teams or the browser, a photo of a
 * worksheet, a Markdown file. Each becomes a note in the vault, the way the desktop imports files:
 *
 * - PDF: a PDF note (desktop "PDF importieren"),
 * - image: a new note with the image as a worksheet (desktop "Arbeitsblatt importieren" without an open note),
 * - Markdown or plain text: a Markdown note with that text.
 *
 * Pure rules only; the app reads the content URIs.
 */
enum class IncomingKind { PDF, IMAGE, MARKDOWN, FANOTE, UNSUPPORTED }

/** The MIME type of a `.fanote` (FANOTE_FORMAT.md 5). */
const val FANOTE_MIME = "application/vnd.fasrv.fanote+zip"

/** Largest file taken in. School PDFs are big, but a share must not exhaust the heap (`largeHeap` is ~512 MB). */
const val INCOMING_MAX_BYTES = 160L * 1024 * 1024

/** Text is decoded and copied several times on import, so a text file is capped far lower than a PDF (A-41). */
const val INCOMING_MAX_TEXT_BYTES = 5L * 1024 * 1024

/** A photo is decoded to a bitmap and re-encoded. */
const val INCOMING_MAX_IMAGE_BYTES = 32L * 1024 * 1024

/** All files of one share together: the import holds them in memory, so many big files must not add up past the heap. */
const val INCOMING_MAX_TOTAL_BYTES = 200L * 1024 * 1024

/** The size limit of one incoming file by kind. */
fun incomingMaxBytes(kind: IncomingKind): Long = when (kind) {
    IncomingKind.PDF, IncomingKind.FANOTE -> INCOMING_MAX_BYTES
    IncomingKind.IMAGE -> INCOMING_MAX_IMAGE_BYTES
    IncomingKind.MARKDOWN -> INCOMING_MAX_TEXT_BYTES
    IncomingKind.UNSUPPORTED -> INCOMING_MAX_TEXT_BYTES
}

/** At most this many files of one share are imported. */
const val INCOMING_MAX_FILES = 20

private val IMAGE_EXTENSIONS = setOf("png", "jpg", "jpeg", "webp", "gif", "heic", "heif", "bmp")
private val MARKDOWN_EXTENSIONS = setOf("md", "markdown", "mdown", "txt")

fun incomingKind(name: String?, mime: String?): IncomingKind {
    val type = mime.orEmpty().lowercase().substringBefore(';').trim()
    val extension = name.orEmpty().substringAfterLast('.', "").lowercase()
    return when {
        type == FANOTE_MIME || extension == "fanote" -> IncomingKind.FANOTE
        type == "application/pdf" || extension == "pdf" -> IncomingKind.PDF
        type.startsWith("image/") || extension in IMAGE_EXTENSIONS -> IncomingKind.IMAGE
        type == "text/markdown" || type == "text/x-markdown" || extension in MARKDOWN_EXTENSIONS -> IncomingKind.MARKDOWN
        type == "text/plain" -> IncomingKind.MARKDOWN
        else -> IncomingKind.UNSUPPORTED
    }
}

/**
 * A safe file name for an incoming file: the provider's display name without folders or characters a vault cannot
 * hold, with the extension its kind needs. [index] numbers unnamed files of one share.
 */
fun incomingFileName(displayName: String?, mime: String?, kind: IncomingKind, index: Int = 0): String {
    val leaf = displayName.orEmpty().replace('\\', '/').substringAfterLast('/')
        .replace(Regex("""[\u0000-\u001f<>:"|?*]"""), "")
        .trim().trim('.')
        .take(120)
    val fallback = when (kind) {
        IncomingKind.PDF -> "Geteiltes PDF"
        IncomingKind.IMAGE -> "Geteiltes Bild"
        IncomingKind.MARKDOWN, IncomingKind.FANOTE -> "Geteilte Notiz"
        IncomingKind.UNSUPPORTED -> "Geteilte Datei"
    }.let { if (index > 0) "$it ${index + 1}" else it }
    val stem = leaf.substringBeforeLast('.', leaf).trim().ifEmpty { fallback }
    val current = leaf.substringAfterLast('.', "").lowercase()
    val extension = when (kind) {
        IncomingKind.PDF -> "pdf"
        IncomingKind.IMAGE -> current.takeIf { it in IMAGE_EXTENSIONS } ?: imageExtension(mime)
        IncomingKind.MARKDOWN -> "md"
        IncomingKind.FANOTE -> "fanote"
        IncomingKind.UNSUPPORTED -> current.ifEmpty { "bin" }
    }
    return "$stem.$extension"
}

private fun imageExtension(mime: String?): String = when (mime.orEmpty().lowercase()) {
    "image/png" -> "png"
    "image/webp" -> "webp"
    "image/gif" -> "gif"
    "image/heic" -> "heic"
    "image/heif" -> "heif"
    else -> "jpg"
}

/** Text of a shared Markdown or text file: UTF-8 (a BOM is dropped), line endings as `\n`. */
fun incomingMarkdownText(bytes: ByteArray): String {
    var text = bytes.decodeToString()
    if (text.startsWith("﻿")) text = text.substring(1)
    return text.replace("\r\n", "\n").replace('\r', '\n')
}

/** Text shared without a file (`EXTRA_TEXT`, e.g. a link from the browser) becomes a note body. */
fun sharedTextNote(subject: String?, text: String): Pair<String, String> {
    val title = subject?.trim()?.lines()?.firstOrNull()?.take(80)?.ifBlank { null } ?: "Geteilter Text"
    val body = "# $title\n\n${text.trim()}\n"
    return title to body
}

/** The message after a share, the desktop's tone. */
fun incomingSummary(imported: Int, skipped: Int, tooLarge: Int): String = buildString {
    append(
        when (imported) {
            0 -> "Nichts importiert."
            1 -> "1 Datei importiert."
            else -> "$imported Dateien importiert."
        },
    )
    if (skipped > 0) append(" $skipped nicht unterstützt (PDF, Bilder, Markdown).")
    if (tooLarge > 0) append(" $tooLarge zu gross.")
}

/**
 * Whether the share intake may read [scheme]://[authority]. Only `content` URIs of other apps: the intake is
 * exported, so an explicit intent could otherwise hand it `file://` paths or the app's own providers and make it
 * copy private files into the vault. [ownAuthorities] are this app's own provider authorities.
 */
fun isAcceptableIncomingUri(scheme: String?, authority: String?, ownAuthorities: Set<String>): Boolean {
    if (!"content".equals(scheme, ignoreCase = true)) return false
    val host = authority?.substringAfter('@')?.lowercase().orEmpty()
    if (host.isEmpty()) return false
    return ownAuthorities.none { it.lowercase() == host }
}
