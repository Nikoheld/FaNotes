package ch.fasrv.fanotes.ink

/**
 * What a section step did to the paper, in the order it did it: which part moved, how far, and what it folded away. All in px
 * from the paper's origin ([InkDocument.originX], [InkDocument.originY]), so a page that grows since changes none of it.
 */
class SectionTurns internal constructor(private val turns: List<Turn>) {
    internal sealed interface Turn

    /** Everything from [from] down moved by [by]. */
    internal class Shift(val from: Double, val by: Double) : Turn

    /** The body [top] until [bottom] of [section] was folded away, or came back when it [opens]; what lies below moved along. */
    internal class Fold(val section: String, val top: Double, val bottom: Double, val opens: Boolean) : Turn

    /** Bands that changed places. */
    internal class Order(val bands: List<Band>) : Turn
    internal class Band(val start: Double, val end: Double, val by: Double)

    /** Where a place lies on the other side of the step: at [top], or [at] (0 to 1) of the body folded away in [section]. */
    data class Landing(val top: Double, val section: String? = null, val at: Double = 0.0)

    /** The place [top] after this step, or before it with [back]. What the step did not move stays, also in the room it made. */
    internal fun land(top: Double, back: Boolean): Landing = land(Landing(top), back)

    /** The same for a place that may be folded away on this side: it comes out where its section's body opens. */
    internal fun land(start: Landing, back: Boolean): Landing {
        var y = start.top
        var folded = start.section
        for (turn in if (back) turns.asReversed() else turns) if (folded != null) {
            if (turn is Fold && turn.section == folded && turn.opens != back) { y = turn.top + start.at * (turn.bottom - turn.top); folded = null }
        } else when (turn) {
            is Shift -> if (!back) { if (reaches(y, turn.from)) y += turn.by } else if (reaches(y, turn.from + turn.by)) y -= turn.by
            is Fold -> {
                val height = turn.bottom - turn.top
                if (!reaches(y, turn.top)) continue
                if (turn.opens != back) y += height
                else if (reaches(y, turn.bottom)) y -= height
                else return Landing(0.0, turn.section, ((y - turn.top) / height).coerceIn(0.0, 1.0))
            }
            is Order -> turn.bands.firstOrNull { band ->
                val moved = if (back) band.by else 0.0
                reaches(y, band.start + moved) && !reaches(y, band.end + moved)
            }?.let { y += if (back) -it.by else it.by }
        }
        return if (folded != null) start else Landing(y)
    }

    /** The engine takes what begins exactly on an edge along; the way over the sheet's fractions may round it a hair up. */
    private fun reaches(y: Double, edge: Double) = y >= edge - 0.01

    companion object {
        val NONE = SectionTurns(emptyList())
    }
}

/**
 * [document] with [boxes] and [pictures] listed where they are folded away now: in that section's hidden body, or nowhere (null).
 * Only ids named here change; the file's format does not. The same object when nothing changes.
 */
fun withFolded(document: InkDocument, boxes: Map<String, SectionTurns.Landing?>, pictures: Map<String, SectionTurns.Landing?>): InkDocument {
    if (boxes.isEmpty() && pictures.isEmpty()) return document
    var changed = false
    fun <T> put(list: List<T>, section: String, ids: Map<String, SectionTurns.Landing?>, idOf: (T) -> String, yOf: (T) -> Double, moved: (T, Double) -> T, made: (String, Double) -> T): List<T> {
        if (ids.isEmpty()) return list
        val here = ids.filterValues { it?.section == section }
        val kept = list.filter { idOf(it) !in ids || idOf(it) in here }.map { one -> here[idOf(one)]?.takeIf { it.at != yOf(one) }?.let { moved(one, it.at) } ?: one }
        val there = kept.mapTo(HashSet(), idOf)
        val next = kept + here.filterKeys { it !in there }.map { (id, at) -> made(id, at!!.at) }
        if (next == list) return list
        changed = true
        return next
    }
    fun visit(list: List<InkSection>): List<InkSection> = list.map { section ->
        val hidden = section.hidden ?: return@map section
        section.copy(hidden = hidden.copy(
            textBoxes = put(hidden.textBoxes, section.id, boxes, { it.id }, { it.y }, { one, y -> one.copy(y = y) }) { id, y -> HiddenSectionTextBox(id, y) },
            pictures = put(hidden.pictures, section.id, pictures, { it.id }, { it.y }, { one, y -> one.copy(y = y) }) { id, y -> HiddenSectionPicture(id, y) },
            sections = visit(hidden.sections),
        ))
    }
    val sections = visit(sectionsOf(document))
    return if (changed) withSections(document, sections) else document
}

/** The text boxes, or the [pictures], that are folded away now, by id: in which section, and where in its body. */
internal fun foldedPlaces(document: InkDocument, pictures: Boolean): Map<String, SectionTurns.Landing> {
    val places = HashMap<String, SectionTurns.Landing>()
    fun visit(list: List<InkSection>) { for (section in list) section.hidden?.let { hidden ->
        if (pictures) hidden.pictures.forEach { places[it.id] = SectionTurns.Landing(0.0, section.id, it.y) } else hidden.textBoxes.forEach { places[it.id] = SectionTurns.Landing(0.0, section.id, it.y) }
        visit(hidden.sections)
    } }
    visit(sectionsOf(document))
    return places
}

/** Every section that is folded now, those inside a folded one included. */
internal fun foldedSectionIds(document: InkDocument): Set<String> {
    val ids = HashSet<String>()
    fun visit(list: List<InkSection>) { for (section in list) section.hidden?.let { ids += section.id; visit(it.sections) } }
    visit(sectionsOf(document))
    return ids
}
