package ch.fasrv.fanotes.fanote

import ch.fasrv.fanotes.json.JsonValue
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/* manifest.json, the rules of fanotes/src/lib/fanote/manifest.ts. Unknown top-level keys are kept verbatim. */

const val FANOTE_FORMAT = "fanote"
const val FANOTE_FORMAT_VERSION = 1
const val FANOTE_READER_VERSION = 1
const val FANOTE_EXTENSION = ".fanote"
const val FANOTE_MIME_TYPE = "application/vnd.fasrv.fanote+zip"

const val ENTRY_MIMETYPE = "mimetype"
const val ENTRY_MANIFEST = "manifest.json"
const val ENTRY_NOTE_MD = "note.md"
const val ENTRY_NOTE_FAMD = "note.famd"
const val ENTRY_DOCUMENT_PDF = "document.pdf"
const val ENTRY_SIDE_PAGES = "side-pages.famd"
const val ENTRY_PREVIEW_PDF = "preview.pdf"
const val DIR_PICTURES = "pictures/"
const val DIR_ASSETS = "assets/"
const val DIR_FILES = "files/"

/** The main entry of a story archive. */
const val ENTRY_STORY_JSON = "story.json"

enum class FanoteKind(val id: String, val main: String) {
    MARKDOWN("markdown", ENTRY_NOTE_MD),
    FAMD("famd", ENTRY_NOTE_FAMD),
    PDF("pdf", ENTRY_DOCUMENT_PDF),

    /**
     * A story (`Name.story/` folder on the desktop, FANOTE_FORMAT.md 3.1): every file of the folder is an entry under
     * its relative path, `story.json` the main one. Android reads it (preview, sync) but does not edit it.
     */
    STORY("story", ENTRY_STORY_JSON),
    ;

    /** Whether Android edits this kind in a working copy (a story is shown by its preview only). */
    val editable: Boolean get() = this != STORY

    companion object {
        fun of(id: String): FanoteKind? = entries.firstOrNull { it.id == id }
    }
}

data class FanoteEntryRecord(val sha256: String, val size: Long)
data class FanoteGenerator(val app: String, val version: String, val platform: String)
data class FanotePreview(val path: String, val source: String, val stale: Boolean)

data class FanoteManifest(
    val formatVersion: Long,
    val minReaderVersion: Long,
    val kind: String,
    val title: String,
    val created: String,
    val modified: String,
    val generator: FanoteGenerator,
    val main: String,
    val entries: Map<String, FanoteEntryRecord>,
    val contentHash: String,
    val preview: FanotePreview?,
    val legacyExtension: String?,
    /** Keys this version does not know, written back unchanged. */
    val unknownKeys: Map<String, JsonValue>,
) {
    fun toJson(): JsonValue.Obj {
        val obj = JsonValue.Obj()
        for ((key, value) in unknownKeys) obj.fields[key] = value
        obj.fields["format"] = JsonValue.Str(FANOTE_FORMAT)
        obj.fields["formatVersion"] = canonicalInteger(formatVersion)
        obj.fields["minReaderVersion"] = canonicalInteger(minReaderVersion)
        obj.fields["kind"] = JsonValue.Str(kind)
        obj.fields["title"] = JsonValue.Str(title)
        obj.fields["created"] = JsonValue.Str(created)
        obj.fields["modified"] = JsonValue.Str(modified)
        obj.fields["generator"] = JsonValue.Obj().apply {
            fields["app"] = JsonValue.Str(generator.app)
            fields["version"] = JsonValue.Str(generator.version)
            fields["platform"] = JsonValue.Str(generator.platform)
        }
        obj.fields["main"] = JsonValue.Str(main)
        obj.fields["entries"] = JsonValue.Obj().apply {
            for ((name, record) in entries) {
                fields[name] = JsonValue.Obj().apply {
                    fields["sha256"] = JsonValue.Str(record.sha256)
                    fields["size"] = canonicalInteger(record.size)
                }
            }
        }
        obj.fields["contentHash"] = JsonValue.Str(contentHash)
        obj.fields["preview"] = preview?.let {
            JsonValue.Obj().apply {
                fields["path"] = JsonValue.Str(it.path)
                fields["source"] = JsonValue.Str(it.source)
                fields["stale"] = JsonValue.Bool(it.stale)
            }
        } ?: JsonValue.Null
        if (legacyExtension != null) obj.fields["legacyExtension"] = JsonValue.Str(legacyExtension)
        return obj
    }
}

val KNOWN_MANIFEST_KEYS: Set<String> = setOf(
    "format", "formatVersion", "minReaderVersion", "kind", "title", "created", "modified", "generator", "main", "entries",
    "contentHash", "preview", "legacyExtension",
)

private val HEX64 = Regex("^[0-9a-f]{64}$")
private const val MAX_TEXT = 1024

private fun invalid(detail: String) = fanoteError(FanoteErrorCode.MANIFEST_INVALID, "Invalid manifest: $detail")

private fun text(value: JsonValue?, key: String, max: Int = MAX_TEXT): String {
    val string = (value as? JsonValue.Str)?.value
    if (string == null || string.length > max) throw invalid("$key must be a string of at most $max characters")
    return string
}

private fun positiveInt(value: JsonValue?, key: String): Long {
    val number = value as? JsonValue.Num
    if (number == null || !isCanonicalInteger(number.value) || number.value < 1) throw invalid("$key must be a positive integer")
    return number.value.toLong()
}

internal fun isSha256Hex(value: String) = HEX64.matches(value)

fun parseManifest(bytes: ByteArray): FanoteManifest {
    val root = try {
        var json = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
            .decode(ByteBuffer.wrap(bytes))
            .toString()
        if (json.startsWith('﻿')) json = json.substring(1)
        parseStrictJson(json)
    } catch (_: CharacterCodingException) {
        throw invalid("not UTF-8 JSON")
    } catch (_: FanoteException) {
        throw invalid("not UTF-8 JSON")
    }
    if (root !is JsonValue.Obj) throw invalid("not an object")
    assertCanonicalNumbers(root)
    if ((root["format"] as? JsonValue.Str)?.value != FANOTE_FORMAT) throw invalid("format is not \"fanote\"")
    val formatVersion = positiveInt(root["formatVersion"], "formatVersion")
    val minReaderVersion = positiveInt(root["minReaderVersion"], "minReaderVersion")
    val kind = text(root["kind"], "kind", 64)
    val title = text(root["title"], "title")
    val created = text(root["created"], "created", 64)
    val modified = text(root["modified"], "modified", 64)
    val generatorObj = root["generator"] as? JsonValue.Obj ?: throw invalid("generator must be an object")
    val generator = FanoteGenerator(
        text(generatorObj["app"], "generator.app", 64),
        text(generatorObj["version"], "generator.version", 64),
        text(generatorObj["platform"], "generator.platform", 64),
    )
    val main = text(root["main"], "main")
    if (entryNameProblem(main) != null) throw invalid("main is not a valid entry name")
    val entriesObj = root["entries"] as? JsonValue.Obj ?: throw invalid("entries must be an object")
    val entries = LinkedHashMap<String, FanoteEntryRecord>()
    for ((name, record) in entriesObj.fields) {
        if (entryNameProblem(name) != null || name.endsWith('/')) throw invalid("entries has a bad name \"$name\"")
        val sha = ((record as? JsonValue.Obj)?.get("sha256") as? JsonValue.Str)?.value
        if (sha == null || !isSha256Hex(sha)) throw invalid("entries.$name.sha256")
        val size = (record as JsonValue.Obj)["size"] as? JsonValue.Num
        if (size == null || !isCanonicalInteger(size.value) || size.value < 0) throw invalid("entries.$name.size")
        entries[name] = FanoteEntryRecord(sha, size.value.toLong())
    }
    val contentHash = (root["contentHash"] as? JsonValue.Str)?.value
    if (contentHash == null || !isSha256Hex(contentHash)) throw invalid("contentHash")
    val previewValue = root["preview"]
    val preview = when (previewValue) {
        is JsonValue.Null -> null
        is JsonValue.Obj -> {
            val path = text(previewValue["path"], "preview.path")
            if (entryNameProblem(path) != null) throw invalid("preview.path")
            val source = (previewValue["source"] as? JsonValue.Str)?.value
            if (source == null || !isSha256Hex(source)) throw invalid("preview.source")
            val stale = (previewValue["stale"] as? JsonValue.Bool)?.value ?: throw invalid("preview.stale")
            FanotePreview(path, source, stale)
        }
        else -> throw invalid("preview must be an object or null")
    }
    val legacyExtension = root["legacyExtension"]?.let { text(it, "legacyExtension", 16) }
    val unknown = LinkedHashMap<String, JsonValue>()
    for ((key, value) in root.fields) if (key !in KNOWN_MANIFEST_KEYS) unknown[key] = value
    return FanoteManifest(
        formatVersion, minReaderVersion, kind, title, created, modified, generator, main, entries, contentHash, preview,
        legacyExtension, unknown,
    )
}
