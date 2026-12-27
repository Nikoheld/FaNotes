package ch.fasrv.fanotes

import androidx.compose.runtime.mutableStateOf
import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HOMEWORK_CALENDAR_NAME
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.deleteHomeworkTask
import ch.fasrv.fanotes.desk.homeworkStamp
import ch.fasrv.fanotes.desk.isHomeworkEventId
import java.time.Instant
import java.util.UUID

/** Stands before the title of a done task in the calendar only. */
internal const val TASK_DONE_MARK = "✓ "

internal const val TASK_ANEW_NOTICE = "Die Aufgabe wurde inzwischen gelöscht. Dein Text steht jetzt in einer neuen Aufgabe."

internal const val TASK_GONE_NOTICE = "Die Aufgabe wurde inzwischen gelöscht. Deine Änderung steht jetzt als Termin im Kalender."

/** The task list after a change in the calendar. [orphans]: changed entries whose task is gone, as ordinary events. */
internal class HomeworkCalendarEdit(val homework: HomeworkDocument, val orphans: List<CalendarEvent>)

private fun changedHomeworkEvents(before: CalendarDocument, after: CalendarDocument): List<CalendarEvent> {
    // The calendar of the tasks was removed, not the tasks.
    if (after.calendars.none { it.name == HOMEWORK_CALENDAR_NAME }) return emptyList()
    val kept = after.events.associateBy { it.id }
    return before.events.filter { isHomeworkEventId(it.id) && kept[it.id] != it }
}

internal fun changesHomeworkEvents(before: CalendarDocument, after: CalendarDocument) = changedHomeworkEvents(before, after).isNotEmpty()

/**
 * What a change in the calendar ([before] to [after]) means for the task list, as the desktop's `taskPatchOfEvent`. Only what
 * changed is taken over: title, notes, due day and time. A task has no length, repeat, place or other calendar.
 */
internal fun homeworkCalendarEdit(before: CalendarDocument, after: CalendarDocument, homework: HomeworkDocument, now: Instant = Instant.now()): HomeworkCalendarEdit {
    val kept = after.events.associateBy { it.id }
    val orphans = ArrayList<CalendarEvent>()
    var tasks = homework
    for (was in changedHomeworkEvents(before, after)) {
        val id = was.id.removePrefix("hw:")
        val event = kept[was.id]
        if (event == null) {
            tasks = deleteHomeworkTask(tasks, id, now) ?: tasks
            continue
        }
        val title = if (was.title.startsWith(TASK_DONE_MARK)) event.title.removePrefix(TASK_DONE_MARK) else event.title
        val task = tasks.tasks.find { it.id == id }
        if (task == null) {
            orphans += event.copy(id = UUID.randomUUID().toString(), title = title, notePath = "")
            continue
        }
        fun time(of: CalendarEvent) = if (of.allDay) null else of.start.substringAfter('T', "").take(5).ifEmpty { null }
        val next = task.copy(
            title = if (event.title != was.title && title.isNotBlank()) title.trim() else task.title,
            notes = if (event.notes != was.notes) event.notes else task.notes,
            dueDate = if (event.start.take(10) != was.start.take(10)) event.start.take(10) else task.dueDate,
            dueTime = if (time(event) != time(was)) time(event) else task.dueTime,
        )
        if (next == task) continue
        val stamped = next.copy(updatedAt = homeworkStamp(tasks, id, now))
        tasks = tasks.copy(tasks = tasks.tasks.map { if (it.id == id) stamped else it })
    }
    return HomeworkCalendarEdit(tasks, orphans)
}

/** A change that can be taken back while [notice] is on the screen. */
internal class ListUndo(val notice: String, val vault: String, val undo: () -> Unit)

/**
 * [current] with [task] as it was before it was deleted. Newer than its delete, so the task stays on the other devices too.
 * A list that still shows the task (its delete is not saved yet) keeps its own, newer version of it.
 */
internal fun withTaskBack(current: HomeworkDocument, task: ch.fasrv.fanotes.desk.HomeworkTask, now: Instant = Instant.now()): HomeworkDocument {
    val back = (current.tasks.find { it.id == task.id } ?: task).copy(updatedAt = homeworkStamp(current, task.id, now))
    return current.copy(
        tasks = listOf(back) + current.tasks.filter { it.id != task.id },
        deletedTasks = current.deletedTasks.filter { it.id != task.id },
    )
}

/** [now] with what was changed from [was] to [typed]; what another device changed meanwhile stays. */
internal fun withTypedChange(was: ch.fasrv.fanotes.desk.HomeworkTask, typed: ch.fasrv.fanotes.desk.HomeworkTask, now: ch.fasrv.fanotes.desk.HomeworkTask): ch.fasrv.fanotes.desk.HomeworkTask {
    fun <T> pick(field: (ch.fasrv.fanotes.desk.HomeworkTask) -> T) = field(if (field(typed) != field(was)) typed else now)
    return now.copy(
        title = pick { it.title }, notes = pick { it.notes }, subject = pick { it.subject }, dueDate = pick { it.dueDate }, dueTime = pick { it.dueTime },
        kind = pick { it.kind }, priority = pick { it.priority },
    )
}

/** A task somebody is typing: a new one, or a change of one that is there. */
internal class TypedTask() {
    /** The task as it was when its change was begun. */
    var was: ch.fasrv.fanotes.desk.HomeworkTask? = null
        private set

    constructor(task: ch.fasrv.fanotes.desk.HomeworkTask) : this() {
        was = task
        title.value = task.title
        subject.value = task.subject
        due.value = task.dueDate.orEmpty()
        dueTime.value = task.dueTime.orEmpty()
        notes.value = task.notes
        kind.value = task.kind
        priority.value = task.priority
    }

    val title = mutableStateOf("")
    val subject = mutableStateOf("")
    val due = mutableStateOf(ch.fasrv.fanotes.desk.HOMEWORK_DEFAULT_DUE)
    val dueTime = mutableStateOf("")
    val notes = mutableStateOf("")
    val kind = mutableStateOf(ch.fasrv.fanotes.desk.HOMEWORK_DEFAULT_KIND)
    val priority = mutableStateOf(ch.fasrv.fanotes.desk.HOMEWORK_DEFAULT_PRIORITY)

    /** A date or subject alone is what the last task left behind, not something typed. */
    val empty get() = title.value.isBlank() && notes.value.isBlank()

    /** Something differs from the task the change was begun with. */
    val changed get() = was?.let {
        title.value != it.title || subject.value != it.subject || due.value != it.dueDate.orEmpty() || dueTime.value != it.dueTime.orEmpty() ||
            notes.value != it.notes || kind.value != it.kind || priority.value != it.priority
    } == true
}
