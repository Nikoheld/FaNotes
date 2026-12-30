package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.noteTextFieldSheetAspect
import ch.fasrv.fanotes.desk.noteTextFieldTopPx
import ch.fasrv.fanotes.ink.InkDocument
import kotlin.math.abs
import kotlin.math.ceil

/** The sheet of a page, without its ink (a step must not keep strokes alive beside the ink history). */
data class SheetFrame(val width: Double, val height: Double, val originX: Double, val originY: Double) {
    constructor(page: InkDocument) : this(page.sourceWidth, page.sourceHeight, page.originX, page.originY)
}

/** Where a box lies: left, top and width in px of the paper, from its origin. A page that grows changes none of them. */
data class BoxPlace(val left: Double, val top: Double, val width: Double) {
    fun near(other: BoxPlace) = abs(left - other.left) < NEAR && abs(top - other.top) < NEAR && abs(width - other.width) < NEAR

    companion object {
        private const val NEAR = 0.5
        /** Not held to the sheet's end: a box folded away may lie below the short sheet, and that is its place all the same. */
        fun of(field: NoteTextField, frame: SheetFrame) =
            BoxPlace(field.x * frame.width - frame.originX, (field.aspect?.let { field.y * it * frame.width } ?: noteTextFieldTopPx(field, frame.width, frame.height)) - frame.originY, field.width * frame.width)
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
        width = (place.width / frame.width).coerceIn(MIN_WIDTH, MAX_WIDTH),
        aspect = aspect,
    )
}

// What a stored box is held to (core `clampWidth`).
private const val MIN_WIDTH = 0.12
private const val MAX_WIDTH = 0.92

/** A box is never narrower or wider than a share of the sheet: this one as the sheet [frame] alone leaves it. */
private fun BoxPlace.heldBy(frame: SheetFrame) = copy(width = width.coerceIn(MIN_WIDTH * frame.width, MAX_WIDTH * frame.width))

/**
 * The text boxes as they lay on one side of a step. [tops]: the true height of those that could only be shown elsewhere, because
 * there is no such place on this page. Undo and redo reckon with the true one, so the way through a short page loses nothing.
 */
class BoxSide(val frame: SheetFrame, val fields: List<NoteTextField>, private val tops: Map<String, Double> = emptyMap()) {
    private val byId = fields.associateBy { it.id }
    fun field(id: String): NoteTextField? = byId[id]
    fun shown(id: String): BoxPlace? = byId[id]?.let { BoxPlace.of(it, frame) }
    fun place(id: String): BoxPlace? = shown(id)?.let { shown -> tops[id]?.let { shown.copy(top = it) } ?: shown }

    /** The boxes [fields] on this same page, later: one still shown at the height it was given here has its true one, too. */
    fun later(frame: SheetFrame, fields: List<NoteTextField>) = BoxSide(frame, fields, tops.filterKeys { id ->
        val now = fields.firstOrNull { it.id == id } ?: return@filterKeys false
        abs(BoxPlace.of(now, frame).top - shown(id)!!.top) < 0.5
    })
}

/**
 * The text boxes of one page step: where they lay [before] and [after] it, and the boxes it [made] for the titles of the bands
 * it took away. Undo and redo renew the side they leave, as the ink session does with the page.
 */
class PageStep(var before: BoxSide, var after: BoxSide) {
    var made: List<Made> = emptyList()

    /** A title's box as the step made it, and as it was last seen on the side after the step ([last], at [place]). */
    class Made(private val first: NoteTextField, private val firstPlace: BoxPlace, val last: NoteTextField = first, val place: BoxPlace = firstPlace) {
        val id get() = first.id
        fun seen(field: NoteTextField, frame: SheetFrame) = Made(first, firstPlace, field, BoxPlace.of(field, frame))

        /** Still as it was made, however often it was undone and redone: nothing anybody did is lost with it. */
        fun untouched(field: NoteTextField, frame: SheetFrame): Boolean {
            val now = BoxPlace.of(field, frame)
            return field.text == first.text && field.fontSize == first.fontSize && field.color == first.color && field.bold == first.bold &&
                now.near(firstPlace.heldBy(frame))
        }
    }

    /**
     * [now], the boxes [fields] as they lie on the other side of the step, on a page of [to]. A box both sides know
     * goes where it was there, moved by what the user has moved it since; every other one keeps its place on the paper.
     * Also one that is folded away now: it can have been moved while its section was open.
     */
    fun boxes(fields: List<NoteTextField>, now: BoxSide, back: Boolean, to: SheetFrame): BoxSide {
        val from = now.frame
        val tops = HashMap<String, Double>()
        fun placed(field: NoteTextField, place: BoxPlace) = placedOn(field, place, to).also {
            if (abs(BoxPlace.of(it, to).top - place.top) > 1e-3) tops[field.id] = place.top
        }
        val left = if (back) after else before
        val goal = if (back) before else after
        return BoxSide(to, fields.map { field ->
            val was = left.place(field.id)
            val there = goal.field(field.id)
            val place = now.place(field.id)!!
            if (was == null || there == null) return@map if (from == to && place == now.shown(field.id)) field else placed(field, place)
            val target = goal.place(field.id)!!
            val still = place.near(was)
            if (still && goal.frame == to) return@map field.also { if (target != goal.shown(field.id)) tops[field.id] = target.top }.copy(x = there.x, y = there.y, width = there.width, aspect = there.aspect)
            val wider = place.width - was.heldBy(from).width
            placed(field, if (still) target else BoxPlace(target.left + place.left - was.left, target.top + place.top - was.top, target.width + wider))
        }, tops)
    }
}

/**
 * What lies beside the ink in the undo history of one loaded page, by the id of the ink step ([ch.fasrv.fanotes.ink.InkSession.pageStep]).
 * The order of the steps is the ink's alone.
 */
class PageSteps {
    private val steps = LinkedHashMap<Long, PageStep>()

    operator fun get(id: Long): PageStep? = steps[id]
    fun clear() { steps.clear(); shown = null }

    /** The boxes as the last step, undo or redo left them. */
    private var shown: BoxSide? = null
    fun left(side: BoxSide) { shown = side }

    /** The boxes [fields] as they lie now, with their true heights. */
    fun now(frame: SheetFrame, fields: List<NoteTextField>): BoxSide = shown?.later(frame, fields) ?: BoxSide(frame, fields)

    /**
     * The new step [id]. Those the ink no longer [holds] go: a new step or stroke ended their redo, or the ink history let go
     * of the oldest. Never by their number: steps that died are among them, and one that can still be undone would go instead.
     */
    fun add(id: Long, step: PageStep, holds: (Long) -> Boolean) {
        steps.keys.removeAll { !holds(it) }
        steps[id] = step
        shown = step.after
    }
}
