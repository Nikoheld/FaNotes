package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.SectionTurns
import ch.fasrv.fanotes.ink.foldedPlaces
import ch.fasrv.fanotes.ink.foldedSectionIds
import ch.fasrv.fanotes.ink.hiddenSectionPictureIds
import ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max

/*
 * Where the text boxes and placed pictures go when a section step is undone or redone. One rule for both, on the tablet and in
 * Kanti+. Every one has a home: its true place, a height on the paper or a place in the body of a folded section. Undo and
 * redo take the home back or on by exactly what the step did to the paper ([SectionTurns.land]); what is shown follows from
 * it and is never the other way round. Where the page has no room for the home (a shorter page, a fold that may not take the
 * box away), it is shown as near as can be and the home is kept. Only the user's own move gives a new home.
 */

/** The sheet of a page, without its ink (a step must not keep strokes alive beside the ink history). */
data class SheetFrame(val width: Double, val height: Double, val originX: Double, val originY: Double) {
    constructor(page: InkDocument) : this(page.sourceWidth, page.sourceHeight, page.originX, page.originY)
}

/** Where a box or picture lies: left, top and width in px of the paper, from its origin. A page that grows changes none of them. */
data class BoxPlace(val left: Double, val top: Double, val width: Double) {
    fun near(other: BoxPlace) = nearAcross(other) && nearTop(other)
    internal fun same(other: BoxPlace) = abs(left - other.left) < 1e-6 && abs(top - other.top) < 1e-6 && abs(width - other.width) < 1e-6
    fun nearTop(other: BoxPlace) = abs(top - other.top) < NEAR
    fun nearAcross(other: BoxPlace) = abs(left - other.left) < NEAR && abs(width - other.width) < NEAR

    companion object {
        private const val NEAR = 0.5
        fun of(field: NoteTextField, frame: SheetFrame) =
            BoxPlace(field.x * frame.width - frame.originX, noteTextFieldTopPx(field, frame.width, frame.height) - frame.originY, field.width * frame.width)
        fun of(picture: SheetImagePlacement, frame: SheetFrame) =
            BoxPlace(picture.x * frame.width - frame.originX, picture.y * frame.width - frame.originY, picture.width * frame.width)
    }
}

/** [field] at [place] on a sheet of [frame]. A box folded away may lie below the short sheet: its basis is taller then. */
fun placedOn(field: NoteTextField, place: BoxPlace, frame: SheetFrame): NoteTextField {
    val top = (place.top + frame.originY).coerceAtLeast(0.0)
    var aspect = noteTextFieldSheetAspect(frame.width, frame.height) ?: return field
    if (top > aspect * frame.width) aspect = (ceil(top / frame.width * 1e6) / 1e6).coerceAtMost(200.0)
    return field.copy(
        x = ((place.left + frame.originX) / frame.width).coerceIn(0.0, 1.0),
        y = (top / (aspect * frame.width)).coerceIn(0.0, 1.0),
        width = (place.width / frame.width).coerceIn(BOX_MIN_WIDTH, BOX_MAX_WIDTH),
        aspect = aspect,
    )
}

// What a stored box is held to (`clampWidth`).
private const val BOX_MIN_WIDTH = 0.12
private const val BOX_MAX_WIDTH = 0.92

/** A box is never narrower or wider than a share of the sheet: this one as the sheet [frame] alone leaves it. */
fun BoxPlace.heldBy(frame: SheetFrame) = copy(width = width.coerceIn(BOX_MIN_WIDTH * frame.width, BOX_MAX_WIDTH * frame.width))

/** The text boxes as they lay on one side of a step. [homes]: those that are folded away or shown elsewhere than their home. */
class BoxSide private constructor(val frame: SheetFrame, fields: List<NoteTextField>, private val homes: Map<String, SectionTurns.Landing>) {
    private val byId = fields.associateBy { it.id }
    fun field(id: String): NoteTextField? = byId[id]
    fun place(id: String): BoxPlace? = byId[id]?.let { BoxPlace.of(it, frame) }
    internal fun home(id: String): SectionTurns.Landing? = homes[id] ?: place(id)?.let { SectionTurns.Landing(it.top) }

    companion object {
        /** The boxes [fields] on [page] now. [last]: as the last step, undo or redo left them; one still shown there has its home, too. */
        fun of(page: InkDocument, fields: List<NoteTextField>, last: BoxSide? = null): BoxSide {
            val frame = SheetFrame(page)
            return BoxSide(frame, fields, homesNow(page, pictures = false, fields.associate { it.id to BoxPlace.of(it, frame) }, last?.homes, last?.let { it::place }))
        }

        internal fun of(page: InkDocument, fields: List<NoteTextField>, homes: Map<String, SectionTurns.Landing>) = BoxSide(SheetFrame(page), fields, homes)
    }
}

/** The placed pictures as they lay on one side of a step. */
internal class PictureSide private constructor(val frame: SheetFrame, val places: Map<String, SheetImagePlacement>, private val homes: Map<String, SectionTurns.Landing>) {
    fun place(id: String): BoxPlace? = places[id]?.let { BoxPlace.of(it, frame) }
    fun home(id: String): SectionTurns.Landing? = homes[id] ?: place(id)?.let { SectionTurns.Landing(it.top) }

    companion object {
        fun of(page: InkDocument, places: Map<String, SheetImagePlacement>, last: PictureSide? = null): PictureSide {
            val frame = SheetFrame(page)
            return PictureSide(frame, places, homesNow(page, pictures = true, places.mapValues { BoxPlace.of(it.value, frame) }, last?.homes, last?.let { it::place }))
        }

        fun of(page: InkDocument, places: Map<String, SheetImagePlacement>, homes: Map<String, SectionTurns.Landing>) = PictureSide(SheetFrame(page), places, homes)
    }
}

/** What is folded away has its home there; what is still shown where [last] left it, the one it had there. */
private fun homesNow(page: InkDocument, pictures: Boolean, shown: Map<String, BoxPlace>, homes: Map<String, SectionTurns.Landing>?, last: ((String) -> BoxPlace?)?): Map<String, SectionTurns.Landing> {
    val folded = foldedPlaces(page, pictures)
    if (homes.isNullOrEmpty() || last == null) return folded
    return homes.filter { (id, _) -> id !in folded && shown[id]?.let { now -> last(id)?.nearTop(now) } == true } + folded
}

/** The result of [placeOverStep]. [still]: its home is the one of the step; [stillAcross]: left and width, too. [fold]: folded away there. */
internal data class StepPlace(val place: BoxPlace, val home: SectionTurns.Landing, val still: Boolean, val stillAcross: Boolean, val fold: SectionTurns.Landing? = null)

private fun SectionTurns.Landing.same(other: SectionTurns.Landing) =
    section == other.section && if (section == null) abs(top - other.top) < 0.5 else abs(at - other.at) < 1e-6

/**
 * The rule. [now] is the place shown on the page being left and [home] the true one; [was] and [wasHome] what the step gave it
 * there, [there] and [thereHome] what it had on the other side (null: not known to the step). [untouched]: its numbers are the
 * step's own. [held]: the width of [was] that the sheet [from] alone leaves it. [height] is its own height.
 * A fold its home lies in has to be one of [folds] (one that held it before), else it stays on show where the user put it. It
 * hangs no further below the page [to] than it did below the page [from].
 */
internal fun placeOverStep(
    now: BoxPlace, home: SectionTurns.Landing, was: BoxPlace?, wasHome: SectionTurns.Landing?, there: BoxPlace?, thereHome: SectionTurns.Landing?,
    untouched: Boolean, held: Double?, height: Double,
    turns: SectionTurns, back: Boolean, folds: Set<String>, from: SheetFrame, to: SheetFrame,
): StepPlace {
    val known = was != null && there != null
    val still = known && (home.same(wasHome!!) || (untouched && home.section == null && wasHome.section == null))
    val stillAcross = known && (untouched || now.nearAcross(was!!))
    var left = if (stillAcross) there!!.left else now.left
    val width = when {
        stillAcross || (known && held != null && abs(now.width - held) < 0.5) -> there!!.width
        else -> now.width
    }
    if (still) return StepPlace(BoxPlace(left, there!!.top, width), thereHome!!, true, stillAcross)
    val next = turns.land(home, back)
    // Folded away: the numbers it is stored with say nothing until it comes out again.
    if (next.section != null && next.section in folds) return StepPlace(BoxPlace(left, now.top, width), next, false, stillAcross, next)
    val below = if (home.section != null) 0.0 else max(0.0, now.top + height - (from.height - from.originY))
    val top = (if (next.section != null) now.top else next.top).coerceAtMost(to.height - to.originY - height + below)
    if (now.left + now.width <= from.width - from.originX + 0.5) left = left.coerceAtMost(to.width - to.originX - width)
    return StepPlace(BoxPlace(left.coerceAtLeast(-to.originX), top.coerceAtLeast(-to.originY), width), next, false, stillAcross)
}

/** The boxes ([side], [fields]) or pictures after an undo or redo, and which are folded away now or (null) no longer; for `withFolded`. */
class BoxesOverStep internal constructor(val fields: List<NoteTextField>, val side: BoxSide, val folds: Map<String, SectionTurns.Landing?>)

/** [fields], the boxes [now] on the page [from], as they lie on the other side of the step, on the page [to]. [left] and [goal]: the step's two sides. */
fun boxesOverStep(fields: List<NoteTextField>, now: BoxSide, left: BoxSide, goal: BoxSide, turns: SectionTurns, back: Boolean, to: InkDocument): BoxesOverStep {
    val was = now.frame
    val frame = SheetFrame(to)
    val hiddenThere = hiddenSectionTextBoxIds(to)
    val closed = foldedSectionIds(to)
    val folds = LinkedHashMap<String, SectionTurns.Landing?>()
    val homes = HashMap<String, SectionTurns.Landing>()
    val next = fields.map { field ->
        if (field.side || field.form != null) return@map field
        val old = left.field(field.id)
        val there = goal.field(field.id)
        val same = old != null && old.x == field.x && old.y == field.y && old.width == field.width && old.aspect == field.aspect
        val place = now.place(field.id)!!
        // Lines that wrap are not known here.
        val height = field.fontSize * 1.5 * (field.text.count { it == '\n' } + 1) + 8.0
        val at = placeOverStep(place, now.home(field.id)!!, left.place(field.id), left.home(field.id), goal.place(field.id), goal.home(field.id), same,
            left.place(field.id)?.heldBy(was)?.width, height, turns, back, if (field.id in hiddenThere) closed else emptySet(), was, frame)
        if (at.fold != null) folds[field.id] = at.fold else if (!at.still && field.id in hiddenThere) folds[field.id] = null
        if (at.home.section != null || abs(at.home.top - at.place.top) > 1e-3) homes[field.id] = at.home
        if (at.still && goal.frame == frame) {
            if (at.stillAcross) return@map field.copy(x = there!!.x, y = there.y, width = there.width, aspect = there.aspect)
            return@map placedOn(field, at.place, frame).copy(y = there!!.y, aspect = there.aspect)
        }
        // On the same sheet and not moved: every number stays as the user's edit wrote it.
        val sheetSame = was == frame || (field.aspect != null && was.copy(height = 0.0) == frame.copy(height = 0.0))
        if (at.place.same(place) && sheetSame) field else placedOn(field, at.place, frame)
    }
    return BoxesOverStep(next, BoxSide.of(to, next, homes), folds)
}

internal class PicturesOverStep(val side: PictureSide, val folds: Map<String, SectionTurns.Landing?>)

/** The same for the placed pictures. */
internal fun picturesOverStep(sheets: List<PlacedSheet>, now: PictureSide, left: PictureSide, goal: PictureSide, turns: SectionTurns, back: Boolean, to: InkDocument): PicturesOverStep {
    val was = now.frame
    val frame = SheetFrame(to)
    val hiddenThere = hiddenSectionPictureIds(to)
    val closed = foldedSectionIds(to)
    val folds = LinkedHashMap<String, SectionTurns.Landing?>()
    val homes = HashMap<String, SectionTurns.Landing>()
    val next = LinkedHashMap<String, SheetImagePlacement>()
    for (sheet in sheets) {
        val place = now.place(sheet.id)!!
        val untouched = left.places[sheet.id] == sheet.placement
        val height = place.width * clampSheetAspect(sheet.aspect)
        // A picture's numbers do not follow a sheet that grows wider: moved only, it has the width of the step.
        val known = goal.place(sheet.id)?.takeIf { left.places[sheet.id]?.width == sheet.placement.width }
        val at = placeOverStep(place, now.home(sheet.id)!!, left.place(sheet.id), left.home(sheet.id), goal.place(sheet.id), goal.home(sheet.id), untouched,
            null, height, turns, back, if (sheet.id in hiddenThere) closed else emptySet(), was, frame)
            .let { if (known == null) it else it.copy(place = it.place.copy(width = known.width)) }
        if (at.fold != null) folds[sheet.id] = at.fold else if (!at.still && sheet.id in hiddenThere) folds[sheet.id] = null
        if (at.home.section != null || abs(at.home.top - at.place.top) > 1e-3) homes[sheet.id] = at.home
        val there = goal.places[sheet.id]
        next[sheet.id] = if (at.still && at.stillAcross && goal.frame == frame) there!!
        else if (at.place.same(place) && was.copy(height = 0.0) == frame.copy(height = 0.0)) sheet.placement
        else clampSheetPlacement(SheetImagePlacement((at.place.left + frame.originX) / frame.width, (at.place.top + frame.originY) / frame.width, at.place.width / frame.width))
    }
    return PicturesOverStep(PictureSide.of(to, next, homes), folds)
}
