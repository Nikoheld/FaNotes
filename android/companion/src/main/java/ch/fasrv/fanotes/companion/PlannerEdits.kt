package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkTask

/*
 * A task or event dialog can stay open while sync brings another device's version of the same entry. Its Save writes
 * only what the user changed in it (where [edited] differs from the entry as the dialog was [opened] with), onto the
 * entry as it is now. A field changed on both sides takes the user's value.
 */

/** The entry the dialog was opened with is no longer in the file: another device deleted it. Nothing was written. */
internal class PlannerEntryGone(message: String) : IllegalStateException(message)

/** Due date and time count as one field. */
internal fun HomeworkTask.withChanges(opened: HomeworkTask, edited: HomeworkTask): HomeworkTask {
    fun <T> pick(field: (HomeworkTask) -> T): T = field(if (field(edited) != field(opened)) edited else this)
    val due = if (edited.dueDate != opened.dueDate || edited.dueTime != opened.dueTime) edited else this
    return copy(
        title = pick { it.title },
        notes = pick { it.notes },
        subject = pick { it.subject },
        priority = pick { it.priority },
        kind = pick { it.kind },
        dueDate = due.dueDate,
        dueTime = due.dueTime,
    )
}

/** This task with what its event in the calendar says: title, notes, day and time. A task has nothing else of an event. */
internal fun HomeworkTask.changedIn(event: CalendarEvent): HomeworkTask = copy(
    title = event.title.removePrefix("✓ "),
    notes = event.notes.take(4000),
    dueDate = event.start.take(10),
    dueTime = if (event.allDay) null else event.start.drop(11).take(5),
)

/** Start, end and all-day count as one field. */
internal fun CalendarEvent.withChanges(opened: CalendarEvent, edited: CalendarEvent): CalendarEvent {
    fun <T> pick(field: (CalendarEvent) -> T): T = field(if (field(edited) != field(opened)) edited else this)
    val time = if (edited.start != opened.start || edited.end != opened.end || edited.allDay != opened.allDay) edited else this
    return copy(
        calendarId = pick { it.calendarId },
        title = pick { it.title },
        location = pick { it.location },
        notes = pick { it.notes },
        start = time.start,
        end = time.end,
        allDay = time.allDay,
    )
}
