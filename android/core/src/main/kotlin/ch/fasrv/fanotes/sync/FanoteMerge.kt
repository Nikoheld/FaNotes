package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.identitySyncBytes
import ch.fasrv.fanotes.fanote.ENTRY_MANIFEST
import ch.fasrv.fanotes.fanote.ENTRY_MIMETYPE
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteArchive
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.extractZipEntry
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.vault.placeholderPreviewPdf
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.util.Base64

// Merging two versions of one `.fanote` (docs/FANOTE_FORMAT.md 8.4): an entry-wise three-way merge against the
// version both devices last had in common. Port of fanotes/src/lib/sync/fanoteMerge.ts: either every edit of both sides
// is kept or the result is null, and null means "keep both archives" (the conflict copy). Entries are compared by CRC-32
// and size from the zip directory, so a large `document.pdf` is never inflated to find out it did not change.

/** Entries that hold famd or markdown text and so can be merged line by line and stroke by stroke. */
private val MERGEABLE = setOf(ENTRY_NOTE_MD, ENTRY_NOTE_FAMD, ENTRY_SIDE_PAGES)
private const val BASE_VERSION = 1
private const val MAX_BASE_TEXT_BYTES = 6L * 1024 * 1024
private const val MAX_BASE_BYTES = 8 * 1024 * 1024

/** Archives larger than this are not merged on this device (they are held in memory here): both are kept. */
const val MAX_FANOTE_MERGE_BYTES = 48 * 1024 * 1024

/** Every entry of [before] is still there, and no text, ink or drawing record shrank to less than a quarter. */
private fun holdsEntriesOf(kept: FanoteArchive, before: FanoteArchive): Boolean {
    fun sizes(archive: FanoteArchive) = archive.directory.entries.filter { !it.directory && isContentEntry(it.name) }.associate { it.name to it.size }
    val now = sizes(kept)
    return sizes(before).all { (name, size) -> now[name]?.let { !Regex("\\.(?:md|famd|json)$", RegexOption.IGNORE_CASE).containsMatchIn(name) || it * 4 >= size } == true }
}

/** Whether [kept] is the note of [before] under another name, with everything it held (it may have been edited since). */
fun isNoteKept(kept: ByteArray, before: ByteArray): Boolean = try {
    val left = openFanote(kept)
    val right = openFanote(before)
    val pdf = ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
    !left.readOnly && !right.readOnly && left.kind != null && left.kind == right.kind &&
        left.manifest.created.isNotEmpty() && left.manifest.created == right.manifest.created &&
        fingerprintsOf(left)[pdf] == fingerprintsOf(right)[pdf] && holdsEntriesOf(left, right)
} catch (_: Exception) {
    false
}

/**
 * Whether [other] is a note of another kind that was there before [list] was made: only such a note can have made room for
 * it. False when either does not open or has no usable date.
 */
fun isOlderOtherKind(other: ByteArray, list: ByteArray): Boolean = try {
    val left = openFanote(other)
    val right = openFanote(list)
    fun made(archive: FanoteArchive) = java.time.OffsetDateTime.parse(archive.manifest.created).toInstant()
    !left.readOnly && !right.readOnly && left.kind != null && left.kind != right.kind && made(left) < made(right)
} catch (_: Exception) {
    false
}

/**
 * Whether a note made at [created] is another one than the note made at [common]: a note keeps its date for life, so a later
 * one was written in its place. False when either is no date.
 */
fun isLaterNote(created: String?, common: String?): Boolean = try {
    java.time.OffsetDateTime.parse(created!!).toInstant() > java.time.OffsetDateTime.parse(common!!).toInstant()
} catch (_: Exception) {
    false
}

/** Whether two notes were surely made at different times, whichever came first. False when either is no date: that proves nothing. */
fun madeAtAnotherTime(one: String?, other: String?): Boolean = isLaterNote(one, other) || isLaterNote(other, one)

/** Whether a note made at [created] is surely another one than the note known by [dates]: a readable date that is none of them. */
fun isAnotherNote(created: String?, dates: List<String>): Boolean = dates.isNotEmpty() && dates.all { madeAtAnotherTime(created, it) }

/** Whether two notes of one name were made at different times. Dates that cannot be read differ when their text does. */
fun differentDates(one: String?, other: String?): Boolean = one != other && try {
    java.time.OffsetDateTime.parse(one!!).toInstant() != java.time.OffsetDateTime.parse(other!!).toInstant()
} catch (_: Exception) {
    true
}

/** The date in the manifest of [archive], or null when it does not open. */
fun fanoteCreated(archive: ByteArray): String? = try { openFanote(archive).manifest.created } catch (_: Exception) { null }

/** The merge base of one archive: the manifest facts and the small text entries, never `document.pdf` or the preview. */
class FanoteBase(
    val archiveSha256: String,
    val kind: String,
    val title: String,
    val created: String,
    val contentHash: String,
    /** name -> "crc32:size" of every entry except mimetype, manifest.json and preview.pdf. */
    val fingerprints: Map<String, String>,
    /** name -> bytes of the mergeable text entries. */
    val texts: Map<String, ByteArray>,
)

private fun isContentEntry(name: String) = name != ENTRY_MIMETYPE && name != ENTRY_MANIFEST && name != ENTRY_PREVIEW_PDF

internal fun fingerprintsOf(archive: FanoteArchive): Map<String, String> {
    val result = LinkedHashMap<String, String>()
    for (entry in archive.directory.entries) {
        if (entry.directory || !isContentEntry(entry.name)) continue
        result[entry.name] = "${entry.crc32}:${entry.size}"
    }
    return result
}

private fun logicalOf(bytes: ByteArray): String? = try {
    identitySyncBytes("note.famd", bytes)?.toString(Charsets.UTF_8)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

/** The base to keep for [archiveBytes]; null when it does not open or the text entries are too large to keep. */
fun buildFanoteBase(archiveBytes: ByteArray, archiveSha256: String): ByteArray? = try {
    val archive = openFanote(archiveBytes)
    val texts = JsonValue.Obj()
    var total = 0L
    var tooLarge = false
    for (name in MERGEABLE) {
        val entry = archive.directory.byName[name]?.takeIf { !it.directory } ?: continue
        total += entry.size
        if (total > MAX_BASE_TEXT_BYTES) { tooLarge = true; break }
        texts.fields[name] = jsonString(Base64.getEncoder().encodeToString(archive.read(name)))
    }
    if (tooLarge) null else {
        val prints = JsonValue.Obj()
        for ((name, print) in fingerprintsOf(archive)) prints.fields[name] = jsonString(print)
        val base = JsonValue.Obj()
        base.fields["v"] = JsonValue.Num("1", 1.0)
        base.fields["archiveSha256"] = jsonString(archiveSha256)
        base.fields["kind"] = jsonString(archive.manifest.kind)
        base.fields["title"] = jsonString(archive.manifest.title)
        base.fields["created"] = jsonString(archive.manifest.created)
        base.fields["contentHash"] = jsonString(archive.manifest.contentHash)
        base.fields["fingerprints"] = prints
        base.fields["texts"] = texts
        base.stringify().toByteArray(Charsets.UTF_8).takeIf { it.size <= MAX_BASE_BYTES }
    }
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

/** The base stored in [bytes], when it was taken from the archive with this SHA-256. */
fun parseFanoteBase(bytes: ByteArray, archiveSha256: String): FanoteBase? = try {
    val parsed = parseJson(bytes.toString(Charsets.UTF_8)) as? JsonValue.Obj
    if (parsed == null || parsed.double("v") != BASE_VERSION.toDouble() || parsed.string("archiveSha256") != archiveSha256) null else {
        val prints = parsed.obj("fingerprints")
        val texts = parsed.obj("texts")
        val kind = parsed.string("kind")
        val title = parsed.string("title")
        val created = parsed.string("created")
        val contentHash = parsed.string("contentHash")
        if (prints == null || texts == null || kind == null || title == null || created == null || contentHash == null) null else {
            FanoteBase(
                archiveSha256, kind, title, created, contentHash,
                prints.fields.mapValues { (it.value as? JsonValue.Str)?.value ?: return@parseFanoteBase null },
                texts.fields.mapValues { Base64.getDecoder().decode((it.value as? JsonValue.Str)?.value ?: return@parseFanoteBase null) },
            )
        }
    }
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

/**
 * Two archives that hold the same note in other bytes: every entry that counts is there on both sides, byte for byte
 * (CRC-32 and size), or, for the text entries, the same note written by another writer ([sameNoteContent]: key order,
 * line endings, statistics and save times aside). The preview, the title and the manifest's times are no content.
 * The desktop's `sameFanoteContent`.
 */
fun sameFanoteContent(local: ByteArray, remote: ByteArray): Boolean = try {
    local.size <= MAX_FANOTE_MERGE_BYTES && remote.size <= MAX_FANOTE_MERGE_BYTES && sameFanoteContentOrThrow(local, remote)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    false
}

private fun sameFanoteContentOrThrow(local: ByteArray, remote: ByteArray): Boolean {
    val left = openFanote(local)
    val right = openFanote(remote)
    val kind = left.kind
    if (left.readOnly || right.readOnly || kind == null || kind != right.kind) return false
    val leftPrints = fingerprintsOf(left)
    val rightPrints = fingerprintsOf(right)
    if (leftPrints.size != rightPrints.size) return false
    for ((name, print) in leftPrints) {
        val other = rightPrints[name] ?: return false
        if (other == print) continue
        if (name !in MERGEABLE || !sameNoteContent(left.read(name), right.read(name))) return false
    }
    return true
}

private fun hasPreview(archive: FanoteArchive) = archive.has(ENTRY_PREVIEW_PDF) && archive.manifest.preview != null

/**
 * SHA-256 of the pages that only say there is no preview yet: this app's ([placeholderPreviewPdf]) and the desktop's
 * (`placeholderPreviewPdf` in fanote-store.cjs). A changed page is added here; the old ones stay, notes still hold them.
 */
internal val PLACEHOLDER_PREVIEWS = mapOf(
    "69a0ef702cc45fc559ea46f7618c36f27a8f574901290443b11b2e5f2c7614a7" to 615L,
    "0822a61cc1c7cedb854b56719327ed47b8950b19a92205426d08318111122bbf" to 820L,
)

/**
 * A preview that shows the note. The page itself decides, never the source beside it: a note over the size limit gets
 * the placeholder under its old source, and what this app renders has the source of a placeholder.
 */
private fun hasRenderedPreview(archive: FanoteArchive): Boolean =
    hasPreview(archive) && !(archive.sizeOf(ENTRY_PREVIEW_PDF) in PLACEHOLDER_PREVIEWS.values && archive.sha256Of(ENTRY_PREVIEW_PDF) in PLACEHOLDER_PREVIEWS)

private fun sizesOf(fingerprints: Map<String, String>) = fingerprints.mapValues { it.value.substringAfter(':').toLong() }

/** Every entry of [before] is still there in [now], none with text or ink is under a quarter of its size there, nor is the whole. */
private fun keepsContent(before: Map<String, Long>, now: Map<String, Long>): Boolean =
    before.isNotEmpty() && now.values.sum() * 4 >= before.values.sum() && before.all { (name, size) ->
        val kept = now[name]
        kept != null && (listOf(".md", ".famd", ".json").none { name.endsWith(it, ignoreCase = true) } || kept * 4 >= size)
    }

/**
 * [next] is much shorter than the version [base] was taken from, but only by its preview: every entry of that version is
 * still there, no text or drawing is under a quarter of its size there, and neither is the whole without the previews.
 * Lost ink beside a large picture is not "only the preview", so the entries are looked at one by one. In doubt false.
 */
fun shorterOnlyByPreview(base: FanoteBase, next: ByteArray): Boolean = try {
    val archive = openFanote(next)
    !archive.readOnly && archive.manifest.kind == base.kind && keepsContent(sizesOf(base.fingerprints), sizesOf(fingerprintsOf(archive)))
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    false
}

/** Every value of a manifest by its place, without the date: what [withDate] must leave as it is. */
private fun manifestWithoutDate(archive: ByteArray): Map<String, String> {
    val found = LinkedHashMap<String, String>()
    fun walk(at: String, value: JsonValue) {
        when (value) {
            is JsonValue.Obj -> { found[at] = "{}"; for ((key, part) in value.fields) walk("$at/${key.length}:$key", part) }
            is JsonValue.Arr -> { found[at] = "[${value.items.size}]"; value.items.forEachIndexed { index, part -> walk("$at/$index", part) } }
            else -> found[at] = value.stringify()
        }
    }
    val root = parseJson(extractZipEntry(archive, openFanote(archive).directory.byName.getValue(ENTRY_MANIFEST)).toString(Charsets.UTF_8)) as JsonValue.Obj
    for ((key, value) in root.fields) if (key != "created") walk(key, value)
    return found
}

/**
 * [archive] with [created] as its date and nothing else changed: every entry and every other value of the manifest stays, also
 * those this build does not know. Null when it cannot be written like that, or only read by this build.
 */
fun withDate(archive: ByteArray, created: String, maxBytes: Long = syncMaxFileBytes): ByteArray? = try {
    val left = openFanote(archive)
    val kind = left.kind
    if (left.readOnly || kind == null || archive.size > MAX_FANOTE_MERGE_BYTES) null
    else writeFanote(
        FanoteWriteInput(
            kind = kind.id,
            title = left.manifest.title,
            created = created,
            modified = left.manifest.modified,
            generator = left.manifest.generator,
            entries = fingerprintsOf(left).keys.associateWithTo(LinkedHashMap()) { left.read(it) }.also { if (hasPreview(left)) it[ENTRY_PREVIEW_PDF] = left.read(ENTRY_PREVIEW_PDF) },
            preview = left.manifest.preview?.takeIf { hasPreview(left) }?.let { FanotePreviewInput.Source(it.source) },
            legacyExtension = left.manifest.legacyExtension,
            unknownKeys = left.manifest.unknownKeys,
        ),
    ).also { ch.fasrv.fanotes.vault.verifyArchiveBytes(it.bytes, left.manifest.contentHash) }.bytes
        .takeIf { it.size <= maxBytes && manifestWithoutDate(it) == manifestWithoutDate(archive) }
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

/**
 * [local] with the rendered preview of [remote], as old as it is there; null when it has one itself, there is none, or
 * the archive would pass [maxBytes], the sync's limit for one file. Null also when [local] lost content [remote] still
 * has: with the preview a wiped note would be large enough to pass the size guard.
 */
fun withPreviewOf(local: ByteArray, remote: ByteArray, generator: FanoteGenerator, maxBytes: Long = syncMaxFileBytes): ByteArray? = try {
    val left = openFanote(local)
    val right = openFanote(remote)
    val kind = left.kind
    if (left.readOnly || kind == null || hasRenderedPreview(left) || !hasRenderedPreview(right) || !keepsContent(sizesOf(fingerprintsOf(right)), sizesOf(fingerprintsOf(left)))) null
    else writeFanote(
        FanoteWriteInput(
            kind = kind.id,
            title = left.manifest.title,
            created = left.manifest.created,
            modified = left.manifest.modified,
            generator = generator,
            entries = fingerprintsOf(left).keys.associateWithTo(LinkedHashMap()) { left.read(it) }.also { it[ENTRY_PREVIEW_PDF] = right.read(ENTRY_PREVIEW_PDF) },
            preview = FanotePreviewInput.Source(right.manifest.preview!!.source),
            legacyExtension = left.manifest.legacyExtension,
            unknownKeys = left.manifest.unknownKeys,
        ),
    ).also { ch.fasrv.fanotes.vault.verifyArchiveBytes(it.bytes, left.manifest.contentHash) }.bytes.takeIf { it.size <= maxBytes }
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

sealed class FanoteMergeOutcome {
    /** The archive that keeps both sides' edits. */
    class Merged(val bytes: ByteArray) : FanoteMergeOutcome()

    /** Everything the local archive had is in the remote one already: no merge needed. */
    data object Remote : FanoteMergeOutcome()
}

/** Null: something cannot be merged losslessly (an entry changed differently on both sides, a deletion against an edit,
 * another kind, another note of the same name ([isAnotherNote] with the [dates] the common one is known by), an archive this build cannot edit, an archive too large to hold here or to sync): keep both archives. */
fun mergeFanote(base: FanoteBase, local: ByteArray, remote: ByteArray, generator: FanoteGenerator, nowIso: String, maxBytes: Long = syncMaxFileBytes, dates: List<String> = listOf(base.created)): FanoteMergeOutcome? = try {
    mergeFanoteOrThrow(base, local, remote, generator, nowIso, maxBytes, dates)
} catch (error: kotlinx.coroutines.CancellationException) {
    throw error
} catch (_: Exception) {
    null
}

private fun mergeFanoteOrThrow(base: FanoteBase, local: ByteArray, remote: ByteArray, generator: FanoteGenerator, nowIso: String, maxBytes: Long, dates: List<String>): FanoteMergeOutcome? {
    if (local.size > MAX_FANOTE_MERGE_BYTES || remote.size > MAX_FANOTE_MERGE_BYTES) return null
    val left = openFanote(local)
    val right = openFanote(remote)
    val leftKind = left.kind
    if (left.readOnly || right.readOnly || leftKind == null || leftKind != right.kind || leftKind.id != base.kind) return null
    if (isAnotherNote(left.manifest.created, dates) || isAnotherNote(right.manifest.created, dates)) return null
    val leftPrints = fingerprintsOf(left)
    val rightPrints = fingerprintsOf(right)
    val names = sortedSetOf<String>().apply { addAll(base.fingerprints.keys); addAll(leftPrints.keys); addAll(rightPrints.keys) }
    val merged = LinkedHashMap<String, ByteArray>()
    val fromLocal = HashSet<String>()
    // Both sides wrote the first ink of this note: FirstInkMerge.kt.
    fun textOf(bytes: ByteArray?) = bytes?.let { strictText(it) }
    val baseMd = textOf(base.texts[ENTRY_NOTE_MD])
    val remoteMd = if (ENTRY_NOTE_MD in rightPrints) textOf(right.read(ENTRY_NOTE_MD)) else null
    val localMd = if (ENTRY_NOTE_MD in leftPrints) textOf(left.read(ENTRY_NOTE_MD)) else null
    val firstInk = baseMd != null && localMd != null && remoteMd != null && beganInkTwice(baseMd, localMd, remoteMd)
    for (name in names) {
        val before = base.fingerprints[name]
        val mine = leftPrints[name]
        val theirs = rightPrints[name]
        if (name == ENTRY_NOTE_FAMD && before == null && mine != null && theirs != null && mine != theirs) {
            val text = if (firstInk) mergeFirstInkText(baseMd!!, localMd!!, remoteMd!!) ?: return null else null
            merged[name] = mergeFirstFamd(baseMd, text, left.read(name), right.read(name)) ?: return null
            fromLocal.add(name)
        } else if (mine == theirs) {
            if (mine != null) merged[name] = left.read(name)
        } else if (mine == before) {
            if (theirs != null) merged[name] = right.read(name)
        } else if (theirs == before) {
            fromLocal.add(name)
            if (mine != null) merged[name] = left.read(name)
        } else if (name in MERGEABLE && mine != null && theirs != null && base.texts[name] != null) {
            val baseBytes = base.texts.getValue(name)
            val mineBytes = left.read(name)
            val theirBytes = right.read(name)
            // Page statistics and timestamps change on every open and close: they are no edit.
            val mineLogical = logicalOf(mineBytes)
            val theirLogical = logicalOf(theirBytes)
            val baseLogical = logicalOf(baseBytes)
            if (mineLogical != null && (mineLogical == theirLogical || mineLogical == baseLogical)) {
                merged[name] = theirBytes
                continue
            }
            if (theirLogical != null && theirLogical == baseLogical) {
                fromLocal.add(name)
                merged[name] = mineBytes
                continue
            }
            val result = mergeNoteStrict(baseBytes, mineBytes, theirBytes) ?: return null
            fromLocal.add(name)
            merged[name] = result
        } else {
            return null
        }
    }
    if (firstInk) {
        // The drawing's record mirrors the page: the web app reads only the record.
        val record = inkRecordOf(merged[ENTRY_NOTE_FAMD] ?: return null) ?: return null
        val name = "${ch.fasrv.fanotes.fanote.DIR_ASSETS}${record.first}.json"
        if (name in merged) merged[name] = record.second
    }
    if (fromLocal.isEmpty() && merged.size == rightPrints.size) return FanoteMergeOutcome.Remote
    // The preview is rendering, not content: either side's, kept with its old source so it stays stale.
    // A rendered one goes before a placeholder: it is most of a short note's bytes, and a merge without it would look like
    // a note that was wiped (the size guards here and on the server). The server's is taken only when the merge still holds
    // what is there, so that it never hides a note that was wiped.
    val takesRemote = !hasRenderedPreview(right) || keepsContent(sizesOf(rightPrints), merged.mapValues { it.value.size.toLong() })
    val previewFrom = listOfNotNull(left, right.takeIf { takesRemote }).let { sides -> sides.firstOrNull(::hasRenderedPreview) ?: sides.firstOrNull(::hasPreview) }
    if (previewFrom != null) merged[ENTRY_PREVIEW_PDF] = previewFrom.read(ENTRY_PREVIEW_PDF)
    val title = if (left.manifest.title != base.title) left.manifest.title else right.manifest.title
    val unknownKeys = LinkedHashMap(right.manifest.unknownKeys).also { it.putAll(left.manifest.unknownKeys) }
    val legacyExtension = left.manifest.legacyExtension ?: right.manifest.legacyExtension
    fun write(modified: String) = writeFanote(
        FanoteWriteInput(
            kind = leftKind.id,
            title = title,
            created = base.created,
            modified = modified,
            generator = generator,
            entries = merged,
            preview = previewFrom?.let { FanotePreviewInput.Source(it.manifest.preview!!.source) },
            legacyExtension = legacyExtension,
            unknownKeys = unknownKeys,
        ),
    )
    var written = write(nowIso)
    if (written.bytes.size > maxBytes && previewFrom != null && hasRenderedPreview(previewFrom)) {
        // Past the sync limit: the placeholder under the old source, as FanoteWorkspace does it.
        merged[ENTRY_PREVIEW_PDF] = placeholderPreviewPdf()
        written = write(nowIso)
    }
    if (written.bytes.size > maxBytes) return null
    // Keep the timestamp of a side whose content the merge did not change: `modified` moves only with the content.
    for (side in listOf(left, right)) {
        if (side.manifest.contentHash == written.manifest.contentHash && side.manifest.modified != written.manifest.modified) {
            return FanoteMergeOutcome.Merged(write(side.manifest.modified).bytes)
        }
    }
    return FanoteMergeOutcome.Merged(written.bytes)
}
