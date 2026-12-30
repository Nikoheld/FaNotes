package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.BoxPlace
import ch.fasrv.fanotes.desk.BoxSide
import ch.fasrv.fanotes.desk.BoxesOverStep
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.SheetFrame
import ch.fasrv.fanotes.desk.boxesOverStep
import ch.fasrv.fanotes.desk.heldBy
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.SectionTurns

/**
 * The text boxes of one page step: where they lay [before] and [after] it, and the boxes it [made] for the titles of the bands
 * it took away. Undo and redo renew the side they leave, as the ink session does with the page.
 */
class PageStep(var before: BoxSide, var after: BoxSide, private val turns: SectionTurns) {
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

    /** The boxes [fields], [now], as they lie on the other side of the step, on the page [to]: core's rule for both apps. */
    fun boxes(fields: List<NoteTextField>, now: BoxSide, back: Boolean, to: InkDocument): BoxesOverStep =
        boxesOverStep(fields, now, if (back) after else before, if (back) before else after, turns, back, to)
}

/**
 * What lies beside the ink in the undo history of one loaded page, by the id of the ink step ([ch.fasrv.fanotes.ink.InkSession.pageStep]).
 * The order of the steps is the ink's alone.
 */
class PageSteps {
    private val steps = LinkedHashMap<Long, PageStep>()

    operator fun get(id: Long): PageStep? = steps[id]
    fun clear() { steps.clear(); last = null }

    /** The boxes as the last step, undo or redo left them. */
    private var last: BoxSide? = null
    fun left(side: BoxSide) { last = side }

    /** The boxes [fields] on [page] now, with their homes. */
    fun now(page: InkDocument, fields: List<NoteTextField>): BoxSide = BoxSide.of(page, fields, last)

    /**
     * The new step [id]. Those the ink no longer [holds] go: a new step or stroke ended their redo, or the ink history let go
     * of the oldest. Never by their number: steps that died are among them, and one that can still be undone would go instead.
     */
    fun add(id: Long, step: PageStep, holds: (Long) -> Boolean) {
        steps.keys.removeAll { !holds(it) }
        steps[id] = step
        last = step.after
    }
}
