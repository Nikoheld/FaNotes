package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonLimitException
import ch.fasrv.fanotes.json.JsonShape
import ch.fasrv.fanotes.json.shape
import ch.fasrv.fanotes.json.jsonString

/** What a file is allowed to do on the next sync upload. */
enum class NoteSyncKind { PRESENT, BLANK, UNREADABLE }

/**
 * Largest note sync parses into a document (identity, blank check, page stats). A larger note is
 * synced as opaque bytes, like a PDF: no document is built, so it costs one copy, and the download
 * budget (`readSyncResponseBody`) still bounds it. It used to be skipped, so it never reached the phone.
 */
const val MAX_SYNC_DOCUMENT_BYTES = 16 * 1024 * 1024

/** A normal note, including a short guest document, must not consult the live heap. */
const val MODEST_SYNC_DOCUMENT_BYTES = 1024 * 1024

/** Packed sync keeps points packed, so two copies are enough headroom for a large note. */
const val SYNC_DOCUMENT_HEADROOM = 2L

private val SYNC_JSON_LIMITS = JsonLimits(maxDepth = 64, maxNodes = 100_000)

/**
 * Hard cap misses are permanent for that document. A headroom miss on a legal
 * note is transient: the caller retries without treating the note as blank.
 */
class SyncDocumentLimitException(val transient: Boolean = false) : IllegalStateException(
    "Sync document exceeds the safe memory budget; local and remote copies were kept.",
)

enum class SyncBudget { ALLOW, REJECT }

/** Heap pressure is ignored for a modest document. Only an oversized or unsafe note is rejected. */
fun syncDocumentBudget(bytes: Long, availableBytes: Long): SyncBudget {
    if (bytes < 0L || bytes > MAX_SYNC_DOCUMENT_BYTES) return SyncBudget.REJECT
    if (bytes <= MODEST_SYNC_DOCUMENT_BYTES) return SyncBudget.ALLOW
    val room = availableBytes.coerceAtLeast(0L)
    if (room < bytes * SYNC_DOCUMENT_HEADROOM) return SyncBudget.REJECT
    return SyncBudget.ALLOW
}

/** A note too large to parse during sync. It is compared and stored as opaque bytes. */
fun isOpaqueSyncDocument(path: String, bytes: Long): Boolean = isFamdSyncPath(path) && bytes > MAX_SYNC_DOCUMENT_BYTES

fun requireSyncDocumentBudget(path: String, bytes: Long) {
    if (!isFamdSyncPath(path)) return
    // Modest notes never read the live heap. Packed sync does not need spare copies of them.
    if (bytes >= 0L && bytes <= MODEST_SYNC_DOCUMENT_BYTES) return
    if (bytes < 0L) throw SyncDocumentLimitException(transient = false)
    // Opaque: no document is built, so no headroom is needed beyond the bytes themselves.
    if (bytes > MAX_SYNC_DOCUMENT_BYTES) return
    val runtime = Runtime.getRuntime()
    fun available() = runtime.maxMemory() - (runtime.totalMemory() - runtime.freeMemory())
    if (syncDocumentBudget(bytes, available()) == SyncBudget.ALLOW) return
    // One collection covers a transient spike. A note that still cannot fit is
    // retried by the engine; it is not stored and not reported as a blank note.
    runtime.gc()
    if (syncDocumentBudget(bytes, available()) == SyncBudget.REJECT) throw SyncDocumentLimitException(transient = true)
}

private fun storedDocument(path: String, bytes: ByteArray, text: String? = null): FamdDocument {
    requireSyncDocumentBudget(path, bytes.size.toLong())
    return parseFamd(text ?: bytes.toString(Charsets.UTF_8), unpackPoints = false, limits = SYNC_JSON_LIMITS)
}

private const val IDENTITY_STAMP = "1970-01-01T00:00:00.000Z"

fun isFamdSyncPath(path: String): Boolean {
    val lower = path.lowercase()
    return lower.endsWith(".md") || lower.endsWith(".markdown") || lower.endsWith(".famd")
}

fun noteSyncKind(path: String, bytes: ByteArray): NoteSyncKind {
    if (bytes.isEmpty()) return NoteSyncKind.BLANK
    if (isZeroedFile(path, bytes)) return NoteSyncKind.UNREADABLE
    if (ch.fasrv.fanotes.vault.isFanotePath(path)) return fanoteSyncKind(bytes)
    if (!isFamdSyncPath(path)) return NoteSyncKind.PRESENT
    // A note this large is not blank and is not parsed, but its payload is still checked in one pass (header, length,
    // checksum): a cut-off one is unreadable and must never be uploaded over the good copy.
    if (isOpaqueSyncDocument(path, bytes.size.toLong())) {
        return if (famdIntegrity(bytes) == FamdIntegrity.CORRUPT) NoteSyncKind.UNREADABLE else NoteSyncKind.PRESENT
    }
    requireSyncDocumentBudget(path, bytes.size.toLong())
    val text = bytes.toString(Charsets.UTF_8)
    val parsed = try {
        storedDocument(path, bytes, text)
    } catch (_: JsonLimitException) {
        // Too deep or too many nodes to build safely: opaque, never blank.
        return NoteSyncKind.PRESENT
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (_: Exception) {
        return NoteSyncKind.UNREADABLE
    }
    if (hasFamdHeaderStart(text) && parsed.payload == null) {
        return NoteSyncKind.UNREADABLE
    }
    return if (documentIsBlank(parsed)) NoteSyncKind.BLANK else NoteSyncKind.PRESENT
}

/** Bytes compared for "did this note change": page statistics and timestamps are ignored. */
fun identitySyncBytes(path: String, bytes: ByteArray, onShape: (JsonShape) -> Unit = {}): ByteArray? {
    if (isZeroedFile(path, bytes)) return null
    if (ch.fasrv.fanotes.vault.isFanotePath(path)) return fanoteIdentityBytes(bytes)
    // A `.fanotes/` data file is the same when its data is: another writer's layout or key order is not an edit.
    if (ch.fasrv.fanotes.sync.isMetaJsonPath(path)) return if (bytes.isEmpty()) bytes else ch.fasrv.fanotes.sync.canonicalMetaBytes(bytes) ?: bytes
    if (!isFamdSyncPath(path)) return bytes
    if (isOpaqueSyncDocument(path, bytes.size.toLong())) return bytes.takeIf { famdIntegrity(it) != FamdIntegrity.CORRUPT }
    requireSyncDocumentBudget(path, bytes.size.toLong())
    val text = bytes.toString(Charsets.UTF_8)
    val parsed = try {
        storedDocument(path, bytes, text)
    } catch (_: JsonLimitException) {
        return bytes
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (_: Exception) {
        return null
    }
    if (hasFamdHeaderStart(text) && parsed.payload == null) return null
    val payload = parsed.payload ?: return canonicalSyncBytes(path, bytes)
    onShape(payload.shape(SYNC_JSON_LIMITS))
    val copy = JsonValue.Obj(LinkedHashMap(payload.fields))
    copy.put("pageStats", null)
    copy.put("updatedAt", jsonString(IDENTITY_STAMP))
    payload.obj("ink")?.let { ink ->
        copy.put("ink", JsonValue.Obj(LinkedHashMap(ink.fields)).put("updatedAt", jsonString(IDENTITY_STAMP)))
    }
    return serializeFamd(parsed.markdown, copy, famdEncodingForSave(text)).toByteArray(Charsets.UTF_8)
}

/** The bytes actually uploaded. Page statistics stay on the device. */
fun canonicalSyncBytes(path: String, bytes: ByteArray): ByteArray {
    if (!isFamdSyncPath(path)) return bytes
    if (isOpaqueSyncDocument(path, bytes.size.toLong())) return bytes
    requireSyncDocumentBudget(path, bytes.size.toLong())
    val text = bytes.toString(Charsets.UTF_8)
    val parsed = try {
        storedDocument(path, bytes, text)
    } catch (_: JsonLimitException) {
        return bytes
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (_: Exception) {
        return bytes
    }
    val payload = parsed.payload ?: return bytes
    if (payload.obj("pageStats") == null) return bytes
    val copy = JsonValue.Obj(LinkedHashMap(payload.fields))
    copy.put("pageStats", null)
    return serializeFamd(parsed.markdown, copy, famdEncodingForSave(text)).toByteArray(Charsets.UTF_8)
}

fun withLocalPageStats(downloaded: ByteArray, local: ByteArray, path: String): ByteArray {
    if (!isFamdSyncPath(path)) return downloaded
    if (isOpaqueSyncDocument(path, downloaded.size.toLong()) || isOpaqueSyncDocument(path, local.size.toLong())) return downloaded
    val stats = try {
        storedDocument(path, local).payload?.obj("pageStats")
    } catch (_: JsonLimitException) {
        return downloaded
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (_: Exception) {
        null
    } ?: return downloaded
    val remote = try {
        storedDocument(path, downloaded)
    } catch (_: JsonLimitException) {
        return downloaded
    } catch (error: SyncDocumentLimitException) {
        throw error
    } catch (_: Exception) {
        return downloaded
    }
    val payload = remote.payload ?: return downloaded
    val copy = JsonValue.Obj(LinkedHashMap(payload.fields))
    copy.put("pageStats", stats)
    return try {
        serializeFamd(remote.markdown, copy, famdEncodingForSave(downloaded.toString(Charsets.UTF_8))).toByteArray(Charsets.UTF_8)
    } catch (_: FamdTooLargeException) {
        // The local statistics would push the payload over what readers accept: keep the download as it came.
        downloaded
    }
}

private fun documentIsBlank(parsed: FamdDocument): Boolean {
    if (parsed.markdown.isNotBlank()) return false
    val payload = parsed.payload ?: return true
    if (inkHasMarks(payload)) return false
    val fields = payload.array("textFields")?.items.orEmpty()
    // A word bank with terms is the user's work too; only an empty one is blank.
    val hasAnnotation = payload.array("annotations")?.items.orEmpty().any { item ->
        val obj = item as? JsonValue.Obj ?: return@any false
        if (obj.string("kind") != "terms") return@any true
        obj.array("list")?.items.orEmpty().any { !(it as? JsonValue.Str)?.value.isNullOrBlank() }
    }
    if (hasAnnotation) return false
    return fields.none { field ->
        val text = (field as? JsonValue.Obj)?.string("text")
        !text.isNullOrBlank()
    }
}



/**
 * A `.fanote` for the sync guards (FANOTE_FORMAT.md 8.2): unreadable when the archive is refused, an entry fails its
 * CRC or the main `.famd` fails its integrity check (never uploaded, never overwritten); blank when the main entry is
 * blank by the famd rules and there is no `document.pdf`; otherwise present. An archive from a newer version counts
 * as present (it is never judged blank by a reader that cannot read it).
 */
fun fanoteSyncKind(bytes: ByteArray): NoteSyncKind {
    val archive = try {
        ch.fasrv.fanotes.fanote.openFanote(bytes)
    } catch (_: Exception) {
        return NoteSyncKind.UNREADABLE
    }
    return fanoteSyncKind(archive)
}

/**
 * [fanoteSyncKind] of an archive read by offset from its file (a large `.fanote` is never held in memory for the
 * sync): every entry is streamed through its CRC.
 */
fun fanoteSyncKind(source: ch.fasrv.fanotes.fanote.FanoteSource): NoteSyncKind {
    val archive = try {
        ch.fasrv.fanotes.fanote.openFanote(source)
    } catch (_: Exception) {
        return NoteSyncKind.UNREADABLE
    }
    return fanoteSyncKind(archive)
}

/** [fanoteIdentityBytes] of an archive read by offset. */
fun fanoteIdentityBytes(source: ch.fasrv.fanotes.fanote.FanoteSource): ByteArray? = try {
    val archive = ch.fasrv.fanotes.fanote.openFanote(source)
    ("fanote:" + logicalContentHash(archive)).toByteArray(Charsets.UTF_8)
} catch (_: Exception) {
    null
}

/**
 * The content hash of an archive as sync compares it: a note's famd text without its page statistics and
 * timestamps (every open and close changes them, and two devices doing that were taken for two edits). Every other
 * entry counts by its bytes. Twin of `fanoteIdentityBytes` in src/lib/famd.ts.
 */
private fun logicalContentHash(archive: ch.fasrv.fanotes.fanote.FanoteArchive): String {
    val records = LinkedHashMap<String, ch.fasrv.fanotes.fanote.FanoteEntryRecord>()
    for (name in archive.names) {
        if (name == ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD || name == ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES) {
            val logical = try { identitySyncBytes("note.famd", archive.read(name)) } catch (_: Exception) { null }
            if (logical != null) {
                records[name] = ch.fasrv.fanotes.fanote.FanoteEntryRecord(ch.fasrv.fanotes.fanote.sha256Hex(logical), logical.size.toLong())
                continue
            }
        }
        records[name] = ch.fasrv.fanotes.fanote.FanoteEntryRecord(archive.sha256Of(name), archive.directory.byName.getValue(name).size)
    }
    return ch.fasrv.fanotes.fanote.fanoteContentHash(records)
}

private fun fanoteSyncKind(archive: ch.fasrv.fanotes.fanote.FanoteArchive): NoteSyncKind {
    try {
        archive.verifyAll()
    } catch (_: Exception) {
        return NoteSyncKind.UNREADABLE
    }
    val kind = archive.kind ?: return NoteSyncKind.PRESENT
    if (archive.readOnly) return NoteSyncKind.PRESENT
    if (archive.has(ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF)) return NoteSyncKind.PRESENT
    // A story is present when its main entry is (it was checked to be there when the archive opened).
    if (kind == ch.fasrv.fanotes.fanote.FanoteKind.STORY) return NoteSyncKind.PRESENT
    val parts = listOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD, ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD).filter { archive.has(it) }
    var present = false
    for (name in parts) {
        val data = archive.read(name)
        val sub = noteSyncKind(if (name.endsWith(".famd")) "note.famd" else "note.md", data)
        if (sub == NoteSyncKind.UNREADABLE) return NoteSyncKind.UNREADABLE
        if (sub == NoteSyncKind.PRESENT) present = true
    }
    if (kind.main !in parts) return NoteSyncKind.UNREADABLE
    return if (present) NoteSyncKind.PRESENT else NoteSyncKind.BLANK
}

/**
 * Identity of a `.fanote` for "did this note change": its content hash (8.3). Two archives with equal `contentHash`
 * are the same note, whatever their preview or write time; an unreadable archive has none.
 */
fun fanoteIdentityBytes(bytes: ByteArray): ByteArray? = try {
    val archive = ch.fasrv.fanotes.fanote.openFanote(bytes)
    ("fanote:" + logicalContentHash(archive)).toByteArray(Charsets.UTF_8)
} catch (_: Exception) {
    null
}

// A real header starts a line with the comment opener and is followed by its payload. Prose that only names the marker,
// or a header line typed into the note, is user text and not a damaged document.
internal fun hasFamdHeaderStart(text: String): Boolean {
    if (!text.contains("fanotes-famd:")) return false
    val probe = stringProbe(text)
    return lastRealHeader(text, 1, probe) >= 0 || lastRealHeader(text, 2, probe) >= 0
}
