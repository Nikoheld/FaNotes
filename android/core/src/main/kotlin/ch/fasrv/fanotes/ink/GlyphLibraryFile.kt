package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.File

/** What [loadGlyphLibraryFile] found: the samples to use, and the copy it set aside when the file was damaged. */
data class GlyphLibraryLoad(val samples: List<GlyphSample>, val keptAside: File? = null)

/**
 * Reads the letter samples of [file]. [decodeGlyphLibrary] answers an empty list for a file it cannot read, and the next
 * save then wrote that emptiness over the user's samples. A file that is not a sample library at all is moved aside
 * (never deleted) so the next save starts a new one; a library with entries that do not decode is copied aside and its
 * good entries are used.
 */
fun loadGlyphLibraryFile(file: File, now: Long = System.currentTimeMillis()): GlyphLibraryLoad {
    if (!file.isFile) return GlyphLibraryLoad(emptyList())
    val text = try { file.readText() } catch (_: java.io.IOException) { return GlyphLibraryLoad(emptyList()) }
    if (text.isBlank()) return GlyphLibraryLoad(emptyList())
    val items = (runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull())?.array("samples")?.items
    val aside = File(file.parentFile, "${file.nameWithoutExtension}.damaged-$now.${file.extension}")
    if (items == null) {
        val moved = runCatching { file.renameTo(aside) }.getOrDefault(false)
        return GlyphLibraryLoad(emptyList(), aside.takeIf { moved })
    }
    val samples = decodeGlyphLibrary(text)
    if (samples.size == items.size) return GlyphLibraryLoad(samples)
    val copied = runCatching { file.copyTo(aside, overwrite = false); true }.getOrDefault(false)
    return GlyphLibraryLoad(samples, aside.takeIf { copied })
}
