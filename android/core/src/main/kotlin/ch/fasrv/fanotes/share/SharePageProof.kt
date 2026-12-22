package ch.fasrv.fanotes.share

import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.security.MessageDigest

/*
 * Proof for a link whose note or folder this device cannot name (the desktop's rule): what the server's page shows is
 * exactly what would be sent now. The page is data only: it is compared and thrown away.
 */

/** The notes of a link's page as the server answers it, or null when [body] is no page. */
fun parseSharePage(body: String): List<ShareNote>? {
    val root = runCatching { parseJson(body, JsonLimits(maxNodes = 4_000_000)) as? JsonValue.Obj }.getOrNull() ?: return null
    val notes = root.array("notes")?.items ?: return null
    return notes.map { item ->
        val note = item as? JsonValue.Obj ?: return null
        val strokes = note.obj("ink")?.array("strokes")?.items.orEmpty().mapNotNull { raw ->
            val stroke = raw as? JsonValue.Obj ?: return@mapNotNull null
            val points = stroke.array("points")?.items.orEmpty().mapNotNull { point ->
                val at = point as? JsonValue.Obj
                val x = at?.double("x")
                val y = at?.double("y")
                if (x == null || y == null) null else x to y
            }
            ShareInkStroke(stroke.string("color").orEmpty(), stroke.double("width") ?: 0.0, stroke.double("opacity") ?: 1.0, points)
        }
        val fields = note.array("textFields")?.items.orEmpty().mapNotNull { raw ->
            (raw as? JsonValue.Obj)?.string("text")?.let { ShareTextField(1, 0.0, 0.0, 0.0, 16, it) }
        }
        ShareNote(
            path = note.string("path").orEmpty(),
            title = note.string("title").orEmpty(),
            content = note.string("content") ?: return null,
            ink = if (strokes.isEmpty()) null else ShareInk(0, 0, strokes),
            textFields = fields,
        )
    }
}

private fun sha256(text: String) = MessageDigest.getInstance("SHA-256").digest(text.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

/**
 * One value for the text, the text boxes and the strokes a page shows of [note], after the cuts the server makes too
 * (share-api.mjs): equal values are exactly the same note. [placed]: with its place in a folder. Null when the note
 * says nothing that tells it from another one ([tellsNoteApart]): a blank or title-only page is no proof.
 */
fun shownPrint(note: ShareNote, placed: Boolean = false): String? {
    if (!tellsNoteApart(note)) return null
    var points = 0
    val strokes = mutableListOf<JsonValue>()
    for (stroke in note.ink?.strokes.orEmpty()) {
        if (strokes.size >= SHARE_INK_STROKES || points >= SHARE_INK_POINTS) break
        val kept = stroke.points.take(minOf(SHARE_INK_POINTS_PER_STROKE, SHARE_INK_POINTS - points))
        if (kept.isEmpty()) continue
        points += kept.size
        strokes += jsonString("${stroke.color} " + kept.joinToString(";") { (x, y) -> "$x,$y" })
    }
    val boxes = note.textFields.map { it.text.trim() }.filter { it.isNotEmpty() }
    return sha256(
        JsonValue.Arr(
            mutableListOf(
                jsonString(if (placed) ch.fasrv.fanotes.vault.withoutNoteEnding(note.path) else ""),
                jsonString(note.content.trim()),
                JsonValue.Arr(boxes.map { jsonString(it) as JsonValue }.toMutableList()),
                JsonValue.Arr(strokes),
            ),
        ).stringify(),
    )
}

/** [shownPrint] of the page of a one-note link, read as the note at [path]. */
fun pagePrint(page: List<ShareNote>, path: String): String? = page.singleOrNull()?.let { shownPrint(it.copy(path = path)) }

/** The page of a one-note link shows exactly [mine]. */
fun pageShows(page: List<ShareNote>, mine: ShareNote): Boolean {
    val theirs = pagePrint(page, mine.path) ?: return false
    return theirs == shownPrint(mine)
}

/** More than half of the page's notes that tell something apart are among [prints], exactly and at their place. */
fun pageShowsFolder(page: List<ShareNote>, prints: Set<String>): Boolean {
    val theirs = page.mapNotNull { shownPrint(it, placed = true) }
    return theirs.count { it in prints } * 2 > theirs.size
}

/**
 * The note a one-note link found while the server could not be asked: its identity and what it showed then
 * ([shownPrint]). No proof by itself: the page has to show exactly that, and the note may have been edited since.
 */
data class ShareCandidate(val identity: String, val print: String)
