package ch.fasrv.fanotes.fanote

import ch.fasrv.fanotes.json.JsonValue
import java.security.MessageDigest

/*
 * Whole .fanote archives, the Kotlin twin of fanotes/src/lib/fanote/archive.ts. writeFanote gives the same bytes as
 * the desktop for the same input (FanoteVectorsTest checks the shared golden vectors); openFanote refuses hostile
 * archives with the same codes.
 */

data class FanoteLimits(val zip: ZipLimits = ZipLimits(), val maxManifestBytes: Long = 1024L * 1024)

private val MIMETYPE_BYTES = FANOTE_MIME_TYPE.toByteArray(Charsets.UTF_8)

fun sha256Hex(data: ByteArray): String =
    MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it.toInt() and 0xff) }

/** SHA-256 over `name NUL sha256 LF` of every entry except preview.pdf, in entry-name byte order. */
fun fanoteContentHash(entries: Map<String, FanoteEntryRecord>): String {
    val text = entries.keys.filter { it != ENTRY_PREVIEW_PDF }.sortedWith(entryNameOrder)
        .joinToString("") { "$it\u0000${entries.getValue(it).sha256}\n" }
    return sha256Hex(text.toByteArray(Charsets.UTF_8))
}

/** Cheap check of the first bytes: FaNotes writes the stored `mimetype` entry first. */
fun looksLikeFanote(head: ByteArray): Boolean {
    val name = ENTRY_MIMETYPE.toByteArray(Charsets.UTF_8)
    if (head.size < 30 + name.size + MIMETYPE_BYTES.size) return false
    if (head[0] != 0x50.toByte() || head[1] != 0x4b.toByte() || head[2] != 0x03.toByte() || head[3] != 0x04.toByte()) return false
    for (i in name.indices) if (head[30 + i] != name[i]) return false
    for (i in MIMETYPE_BYTES.indices) if (head[30 + name.size + i] != MIMETYPE_BYTES[i]) return false
    return true
}

sealed class FanotePreviewInput {
    /** preview.pdf in the entries was rendered from exactly these entries. */
    data object Current : FanotePreviewInput()

    /** preview.pdf is an older rendering of the content with this contentHash (kept, marked stale). */
    data class Source(val source: String) : FanotePreviewInput()
}

class FanoteWriteInput(
    val kind: String,
    val title: String,
    val created: String,
    val modified: String,
    val generator: FanoteGenerator,
    /** Every entry except mimetype and manifest.json; unknown entries from a read are passed back here. */
    val entries: Map<String, ByteArray>,
    val preview: FanotePreviewInput? = null,
    val legacyExtension: String? = null,
    val unknownKeys: Map<String, JsonValue> = emptyMap(),
)

class FanoteWriteResult(val bytes: ByteArray, val manifest: FanoteManifest)

fun writeFanote(input: FanoteWriteInput): FanoteWriteResult {
    val kind = FanoteKind.of(input.kind) ?: throw fanoteError(FanoteErrorCode.INVALID_INPUT, "Unknown kind ${input.kind}")
    val names = input.entries.keys.toList()
    val folded = HashSet<String>()
    for (name in names) {
        assertEntryName(name)
        if (name.endsWith('/')) throw fanoteError(FanoteErrorCode.BAD_ENTRY_NAME, "Directory entry \"$name\" cannot be written")
        if (name == ENTRY_MIMETYPE || name == ENTRY_MANIFEST) throw fanoteError(FanoteErrorCode.INVALID_INPUT, "$name is written by the format itself")
        if (!folded.add(entryFoldKey(name))) throw fanoteError(FanoteErrorCode.DUPLICATE_ENTRY, "Entry \"$name\" appears twice")
    }
    if (kind.main !in names) throw fanoteError(FanoteErrorCode.MISSING_ENTRY, "A ${kind.id} note needs ${kind.main}")
    if (kind == FanoteKind.PDF && ENTRY_DOCUMENT_PDF !in names) throw fanoteError(FanoteErrorCode.MISSING_ENTRY, "A PDF note needs document.pdf")
    val hasPreview = ENTRY_PREVIEW_PDF in names
    if (hasPreview != (input.preview != null)) {
        throw fanoteError(
            FanoteErrorCode.INVALID_INPUT,
            if (hasPreview) "preview.pdf needs a preview source" else "A preview source was given without preview.pdf",
        )
    }
    for (key in input.unknownKeys.keys) {
        if (key in KNOWN_MANIFEST_KEYS) throw fanoteError(FanoteErrorCode.INVALID_INPUT, "$key is not an unknown manifest key")
    }

    val sorted = names.sortedWith(entryNameOrder)
    val records = LinkedHashMap<String, FanoteEntryRecord>()
    for (name in sorted) {
        val data = input.entries.getValue(name)
        records[name] = FanoteEntryRecord(sha256Hex(data), data.size.toLong())
    }
    val contentHash = fanoteContentHash(records)
    val previewSource = when (val preview = input.preview) {
        null -> null
        FanotePreviewInput.Current -> contentHash
        is FanotePreviewInput.Source -> preview.source
    }
    if (previewSource != null && !isSha256Hex(previewSource)) throw fanoteError(FanoteErrorCode.INVALID_INPUT, "Preview source must be a SHA-256 hex string")
    val manifest = FanoteManifest(
        formatVersion = FANOTE_FORMAT_VERSION.toLong(),
        minReaderVersion = 1,
        kind = kind.id,
        title = input.title,
        created = input.created,
        modified = input.modified,
        generator = input.generator,
        main = kind.main,
        entries = records,
        contentHash = contentHash,
        preview = previewSource?.let { FanotePreview(ENTRY_PREVIEW_PDF, it, it != contentHash) },
        legacyExtension = input.legacyExtension?.takeIf { it.isNotEmpty() },
        unknownKeys = input.unknownKeys,
    )
    val manifestBytes = canonicalJson(manifest.toJson()).toByteArray(Charsets.UTF_8)
    parseManifest(manifestBytes)
    val zipEntries = ArrayList<ZipWriteEntry>()
    zipEntries.add(ZipWriteEntry(ENTRY_MIMETYPE, MIMETYPE_BYTES, METHOD_STORED))
    zipEntries.add(ZipWriteEntry(ENTRY_MANIFEST, manifestBytes, METHOD_DEFLATED))
    for (name in sorted) {
        val data = input.entries.getValue(name)
        zipEntries.add(ZipWriteEntry(name, data, if (data.isEmpty() || isStoredByName(name)) METHOD_STORED else METHOD_DEFLATED))
    }
    return FanoteWriteResult(writeZip(zipEntries), manifest)
}

/** Non-fatal findings, the same codes as FanoteWarning in archive.ts. */
data class FanoteWarning(val code: String, val name: String? = null)

class FanoteArchive internal constructor(
    private val data: ByteArray,
    val manifest: FanoteManifest,
    val kind: FanoteKind?,
    /** Needs a newer reader or has an unknown kind: show the preview, never write. */
    val readOnly: Boolean,
    /** Entry names except mimetype and manifest.json, in archive order. */
    val names: List<String>,
    val directory: ZipDirectory,
) {
    private val warningList = ArrayList<FanoteWarning>()
    private val hashes = HashMap<String, String>()
    private val present = names.toHashSet()

    val warnings: List<FanoteWarning> get() = warningList.toList()

    internal fun warn(warning: FanoteWarning) {
        warningList.add(warning)
    }

    fun has(name: String) = name in present

    /** Uncompressed, CRC-checked bytes; a sha256 other than the manifest's adds a hash-mismatch warning. */
    fun read(name: String): ByteArray {
        val entry = directory.byName[name]
        if (entry == null || entry.directory || name == ENTRY_MIMETYPE || name == ENTRY_MANIFEST) {
            throw fanoteError(FanoteErrorCode.MISSING_ENTRY, "No entry \"$name\"")
        }
        val bytes = extractZipEntry(data, entry)
        if (name !in hashes) {
            val hash = sha256Hex(bytes)
            hashes[name] = hash
            val listed = manifest.entries[name]
            if (listed != null && (listed.sha256 != hash || listed.size != bytes.size.toLong())) warn(FanoteWarning("hash-mismatch", name))
        }
        return bytes
    }

    fun readText(name: String): String = String(read(name), Charsets.UTF_8)

    fun readAll(): LinkedHashMap<String, ByteArray> {
        val all = LinkedHashMap<String, ByteArray>()
        for (name in names) all[name] = read(name)
        return all
    }

    /** The contentHash of what the archive actually holds (the manifest's can be stale after a hand edit). */
    fun actualContentHash(): String {
        val records = LinkedHashMap<String, FanoteEntryRecord>()
        for (name in names) {
            if (name !in hashes) read(name)
            records[name] = FanoteEntryRecord(hashes.getValue(name), directory.byName.getValue(name).size)
        }
        val actual = fanoteContentHash(records)
        if (actual != manifest.contentHash && warningList.none { it.code == "content-hash-mismatch" }) {
            warn(FanoteWarning("content-hash-mismatch"))
        }
        return actual
    }
}

/** Opens untrusted bytes: checks the container and the manifest; other entries are inflated only when read. */
fun openFanote(data: ByteArray, limits: FanoteLimits = FanoteLimits()): FanoteArchive {
    val directory = readZipDirectory(data, limits.zip)
    val early = ArrayList<FanoteWarning>()
    val files = directory.entries.filter { !it.directory }
    val mimetype = directory.byName[ENTRY_MIMETYPE]
    if (mimetype == null) {
        early.add(FanoteWarning("mimetype-missing"))
    } else {
        if (files.firstOrNull() !== mimetype) early.add(FanoteWarning("mimetype-not-first"))
        if (mimetype.size > 256) throw fanoteError(FanoteErrorCode.BAD_MIMETYPE, "mimetype entry is too large")
        val value = String(extractZipEntry(data, mimetype), Charsets.UTF_8).trim()
        if (value != FANOTE_MIME_TYPE) throw fanoteError(FanoteErrorCode.BAD_MIMETYPE, "Unexpected mimetype \"${value.take(80)}\"")
    }
    val manifestEntry = directory.byName[ENTRY_MANIFEST] ?: throw fanoteError(FanoteErrorCode.MANIFEST_MISSING, "The archive has no manifest.json")
    if (manifestEntry.size > limits.maxManifestBytes) throw fanoteError(FanoteErrorCode.TOO_LARGE, "manifest.json is too large")
    val manifest = parseManifest(extractZipEntry(data, manifestEntry))
    val names = files.map { it.name }.filter { it != ENTRY_MIMETYPE && it != ENTRY_MANIFEST }
    val present = names.toHashSet()
    val kind = FanoteKind.of(manifest.kind)
    val readOnly = kind == null || manifest.minReaderVersion > FANOTE_READER_VERSION
    if (kind != null && manifest.minReaderVersion <= FANOTE_READER_VERSION) {
        if (kind.main !in present) throw fanoteError(FanoteErrorCode.MISSING_ENTRY, "The ${kind.id} note has no ${kind.main}")
        if (manifest.main != kind.main) throw fanoteError(FanoteErrorCode.MANIFEST_INVALID, "main must be ${kind.main} for a ${kind.id} note")
    }
    for (name in names) if (name !in manifest.entries) early.add(FanoteWarning("unlisted-entry", name))
    for (name in manifest.entries.keys) if (name !in present) early.add(FanoteWarning("listed-entry-missing", name))
    val archive = FanoteArchive(data, manifest, kind, readOnly, names, directory)
    early.forEach(archive::warn)
    return archive
}

/** True when two manifests describe the same content, preview state and title (no rewrite needed). */
fun sameFanoteContent(a: FanoteManifest, b: FanoteManifest): Boolean =
    a.contentHash == b.contentHash && a.preview?.source == b.preview?.source && a.title == b.title
