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
fun fanoteContentHash(entries: Map<String, FanoteEntryRecord>): String = fanoteContentHashOf(entries.mapValues { it.value.sha256 })

/** [fanoteContentHash] from the SHA-256 of each entry. */
internal fun fanoteContentHashOf(hashes: Map<String, String>): String {
    val text = hashes.keys.filter { it != ENTRY_PREVIEW_PDF }.sortedWith(entryNameOrder)
        .joinToString("") { "$it\u0000${hashes.getValue(it)}\n" }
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

/** An entry's bytes for the streaming writer: in memory, or a stream opened twice (hash pass, then write). */
sealed class FanoteEntryData {
    abstract val size: Long

    class Bytes(val bytes: ByteArray) : FanoteEntryData() {
        override val size: Long get() = bytes.size.toLong()
    }

    /**
     * A big entry (a PDF, a picture) read from a file. [open] must give the same [size] bytes every time; [sha256]
     * and [crc32] may be passed when known (a stored entry of the archive being rewritten), otherwise a first pass
     * computes them. An entry the format deflates is read into memory instead (only small text entries are).
     */
    class Stream(
        override val size: Long,
        val open: () -> java.io.InputStream,
        val sha256: String? = null,
        val crc32: Long? = null,
    ) : FanoteEntryData()
}

class FanoteStreamInput(
    val kind: String,
    val title: String,
    val created: String,
    val modified: String,
    val generator: FanoteGenerator,
    val entries: Map<String, FanoteEntryData>,
    val preview: FanotePreviewInput? = null,
    val legacyExtension: String? = null,
    val unknownKeys: Map<String, JsonValue> = emptyMap(),
)

private fun hashStream(data: FanoteEntryData.Stream): Pair<String, Long> {
    if (data.sha256 != null && data.crc32 != null) return data.sha256 to data.crc32
    val digest = MessageDigest.getInstance("SHA-256")
    val crc = java.util.zip.CRC32()
    var total = 0L
    data.open().use { input ->
        val buffer = ByteArray(64 * 1024)
        while (true) {
            val n = input.read(buffer)
            if (n < 0) break
            digest.update(buffer, 0, n)
            crc.update(buffer, 0, n)
            total += n
        }
    }
    if (total != data.size) throw java.io.IOException("An entry changed size while it was read ($total of ${data.size} bytes)")
    return digest.digest().joinToString("") { "%02x".format(it.toInt() and 0xff) } to crc.value
}

private fun readStreamFully(data: FanoteEntryData.Stream): ByteArray {
    if (data.size > Int.MAX_VALUE - 8L) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Entry too large to compress")
    val bytes = data.open().use { it.readNBytes(data.size.toInt()) }
    if (bytes.size.toLong() != data.size) throw java.io.IOException("An entry changed size while it was read")
    return bytes
}

private class PlannedFanote(val plans: List<ZipEntryPlan>, val manifest: FanoteManifest)

private fun planFanote(input: FanoteStreamInput): PlannedFanote {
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
    // Entries the format deflates are small text; a streamed one of those is read into memory (same bytes either way).
    val resolved = LinkedHashMap<String, FanoteEntryData>()
    for (name in sorted) {
        val data = input.entries.getValue(name)
        resolved[name] = if (data is FanoteEntryData.Stream && data.size > 0 && !isStoredByName(name)) {
            FanoteEntryData.Bytes(readStreamFully(data))
        } else data
    }
    val records = LinkedHashMap<String, FanoteEntryRecord>()
    val crcs = HashMap<String, Long>()
    for ((name, data) in resolved) {
        when (data) {
            is FanoteEntryData.Bytes -> records[name] = FanoteEntryRecord(sha256Hex(data.bytes), data.size)
            is FanoteEntryData.Stream -> {
                val (sha, crc) = hashStream(data)
                records[name] = FanoteEntryRecord(sha, data.size)
                crcs[name] = crc
            }
        }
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
    val plans = ArrayList<ZipEntryPlan>()
    plans.add(planZipEntry(ZipWriteEntry(ENTRY_MIMETYPE, MIMETYPE_BYTES, METHOD_STORED)))
    plans.add(planZipEntry(ZipWriteEntry(ENTRY_MANIFEST, manifestBytes, METHOD_DEFLATED)))
    for ((name, data) in resolved) {
        plans.add(
            when (data) {
                is FanoteEntryData.Bytes -> planZipEntry(
                    ZipWriteEntry(name, data.bytes, if (data.bytes.isEmpty() || isStoredByName(name)) METHOD_STORED else METHOD_DEFLATED),
                )
                is FanoteEntryData.Stream -> planStoredZipEntry(name, crcs.getValue(name), data.size, data.open)
            },
        )
    }
    return PlannedFanote(plans, manifest)
}

fun writeFanote(input: FanoteWriteInput): FanoteWriteResult {
    val planned = planFanote(
        FanoteStreamInput(
            kind = input.kind,
            title = input.title,
            created = input.created,
            modified = input.modified,
            generator = input.generator,
            entries = input.entries.mapValues { FanoteEntryData.Bytes(it.value) },
            preview = input.preview,
            legacyExtension = input.legacyExtension,
            unknownKeys = input.unknownKeys,
        ),
    )
    val total = zipSizeOf(planned.plans)
    if (total > Int.MAX_VALUE - 8L) throw fanoteError(FanoteErrorCode.TOO_LARGE, "Archive would exceed 4 GiB")
    val out = java.io.ByteArrayOutputStream(total.toInt())
    writeZipTo(planned.plans, out)
    return FanoteWriteResult(out.toByteArray(), planned.manifest)
}

/**
 * The streaming twin of [writeFanote]: the same bytes for the same content, but big stored entries are copied from
 * their streams instead of being held (two passes: hash, then write). Returns the manifest and the archive size.
 */
fun writeFanoteTo(input: FanoteStreamInput, out: java.io.OutputStream): Pair<FanoteManifest, Long> {
    val planned = planFanote(input)
    writeZipTo(planned.plans, out)
    return planned.manifest to zipSizeOf(planned.plans)
}

/** The manifest [writeFanoteTo] would write, without writing (for "is a rewrite needed" checks). */
fun planFanoteManifest(input: FanoteStreamInput): FanoteManifest = planFanote(input).manifest

/** Non-fatal findings, the same codes as FanoteWarning in archive.ts. */
data class FanoteWarning(val code: String, val name: String? = null)

class FanoteArchive internal constructor(
    private val source: FanoteSource,
    val manifest: FanoteManifest,
    val kind: FanoteKind?,
    /** Needs a newer reader or has an unknown kind: show the preview, never write. */
    val readOnly: Boolean,
    /** Entry names except mimetype and manifest.json, in archive order. */
    val names: List<String>,
    val directory: ZipDirectory,
    private val ownsSource: Boolean = false,
) : java.io.Closeable {
    private val warningList = ArrayList<FanoteWarning>()
    private val hashes = HashMap<String, String>()
    private val present = names.toHashSet()

    val warnings: List<FanoteWarning> get() = warningList.toList()

    /** Size of the archive in bytes. */
    val archiveSize: Long get() = source.length

    internal fun warn(warning: FanoteWarning) {
        warningList.add(warning)
    }

    fun has(name: String) = name in present

    private fun entryOf(name: String): ZipEntryInfo {
        val entry = directory.byName[name]
        if (entry == null || entry.directory || name == ENTRY_MIMETYPE || name == ENTRY_MANIFEST) {
            throw fanoteError(FanoteErrorCode.MISSING_ENTRY, "No entry \"$name\"")
        }
        return entry
    }

    /** Uncompressed size of an entry, or -1 when there is none. Reads nothing. */
    fun sizeOf(name: String): Long = directory.byName[name]?.takeIf { !it.directory && name in present }?.size ?: -1L

    private fun noteHash(name: String, hash: String, size: Long) {
        if (name in hashes) return
        hashes[name] = hash
        val listed = manifest.entries[name]
        if (listed != null && (listed.sha256 != hash || listed.size != size)) warn(FanoteWarning("hash-mismatch", name))
    }

    /** Uncompressed, CRC-checked bytes; a sha256 other than the manifest's adds a hash-mismatch warning. */
    fun read(name: String): ByteArray {
        val entry = entryOf(name)
        val bytes = extractZipEntry(source, entry)
        noteHash(name, sha256Hex(bytes), bytes.size.toLong())
        return bytes
    }

    fun readText(name: String): String = String(read(name), Charsets.UTF_8)

    /**
     * Streams an entry to [out] (64 KiB at a time, CRC and size checked at the end) and returns its SHA-256. For big
     * entries: nothing is held in memory. When it throws, what was written is not the entry and must be discarded.
     */
    fun copyTo(name: String, out: java.io.OutputStream): String {
        val entry = entryOf(name)
        val hash = copyZipEntry(source, entry, out)
        noteHash(name, hash, entry.size)
        return hash
    }

    /**
     * The archive offset and length of a stored entry's bytes (stored data is the file's own bytes), or null for a
     * deflated or missing entry. Not CRC-checked: use [copyTo] where integrity matters.
     */
    fun storedRange(name: String): LongArray? {
        val entry = directory.byName[name] ?: return null
        if (entry.directory || entry.method != METHOD_STORED || name !in present) return null
        return longArrayOf(entry.dataOffset, entry.size)
    }

    /** An unchecked stream of a stored entry's bytes (see [storedRange]), or null when it is not stored. */
    fun openStored(name: String): java.io.InputStream? {
        val range = storedRange(name) ?: return null
        return FanoteRangeStream(source, range[0], range[1])
    }

    /** SHA-256 of an entry, streamed (nothing held in memory) and remembered. */
    fun sha256Of(name: String): String {
        hashes[name]?.let { return it }
        return copyTo(name, NullOutput)
    }

    fun readAll(): LinkedHashMap<String, ByteArray> {
        val all = LinkedHashMap<String, ByteArray>()
        for (name in names) all[name] = read(name)
        return all
    }

    /** Reads and CRC-checks every entry (streamed) without keeping it: the read-back of a fresh write. */
    fun verifyAll() {
        for (name in names) sha256Of(name)
    }

    /** The contentHash of what the archive actually holds (the manifest's can be stale after a hand edit). */
    fun actualContentHash(): String {
        val records = LinkedHashMap<String, FanoteEntryRecord>()
        for (name in names) {
            records[name] = FanoteEntryRecord(sha256Of(name), directory.byName.getValue(name).size)
        }
        val actual = fanoteContentHash(records)
        if (actual != manifest.contentHash && warningList.none { it.code == "content-hash-mismatch" }) {
            warn(FanoteWarning("content-hash-mismatch"))
        }
        return actual
    }

    override fun close() {
        if (ownsSource) source.close()
    }
}

private object NullOutput : java.io.OutputStream() {
    override fun write(b: Int) {}
    override fun write(b: ByteArray, off: Int, len: Int) {}
}

/** Opens untrusted bytes: checks the container and the manifest; other entries are inflated only when read. */
fun openFanote(data: ByteArray, limits: FanoteLimits = FanoteLimits()): FanoteArchive =
    openFanote(ByteArrayFanoteSource(data), limits)

/** Opens an archive file for ranged reads; close the result to release the file. */
fun openFanoteFile(file: java.io.File, limits: FanoteLimits = FanoteLimits()): FanoteArchive {
    val source = ChannelFanoteSource.open(file)
    try {
        return openFanote(source, limits, ownsSource = true)
    } catch (error: Throwable) {
        source.close()
        throw error
    }
}

/**
 * [openFanote] over a random-access source: only the end record, the directory, the local headers, `mimetype` and
 * `manifest.json` are read. With [ownsSource], closing the archive closes the source.
 */
fun openFanote(source: FanoteSource, limits: FanoteLimits = FanoteLimits(), ownsSource: Boolean = false): FanoteArchive {
    val directory = readZipDirectory(source, limits.zip)
    val early = ArrayList<FanoteWarning>()
    val files = directory.entries.filter { !it.directory }
    val mimetype = directory.byName[ENTRY_MIMETYPE]
    if (mimetype == null) {
        early.add(FanoteWarning("mimetype-missing"))
    } else {
        if (files.firstOrNull() !== mimetype) early.add(FanoteWarning("mimetype-not-first"))
        if (mimetype.size > 256) throw fanoteError(FanoteErrorCode.BAD_MIMETYPE, "mimetype entry is too large")
        val value = String(extractZipEntry(source, mimetype), Charsets.UTF_8).trim()
        if (value != FANOTE_MIME_TYPE) throw fanoteError(FanoteErrorCode.BAD_MIMETYPE, "Unexpected mimetype \"${value.take(80)}\"")
    }
    val manifestEntry = directory.byName[ENTRY_MANIFEST] ?: throw fanoteError(FanoteErrorCode.MANIFEST_MISSING, "The archive has no manifest.json")
    if (manifestEntry.size > limits.maxManifestBytes) throw fanoteError(FanoteErrorCode.TOO_LARGE, "manifest.json is too large")
    val manifest = parseManifest(extractZipEntry(source, manifestEntry))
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
    val archive = FanoteArchive(source, manifest, kind, readOnly, names, directory, ownsSource)
    early.forEach(archive::warn)
    return archive
}

/** True when two manifests describe the same content, preview state and title (no rewrite needed). */
fun sameFanoteContent(a: FanoteManifest, b: FanoteManifest): Boolean =
    a.contentHash == b.contentHash && a.preview?.source == b.preview?.source && a.title == b.title
