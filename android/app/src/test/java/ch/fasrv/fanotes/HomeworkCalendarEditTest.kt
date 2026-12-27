package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.time.LocalDateTime

/** A task entry changed in the calendar changes the task; it was made anew from the old task at the next load. */
class HomeworkCalendarEditTest {
    private val now = Instant.parse("2026-12-26T10:00:00Z")
    private val task = HomeworkTask("t1", "Aufsatz", notes = "Seite 3", subject = "Deutsch", dueDate = "2026-12-28", dueTime = "08:15", updatedAt = "2026-12-20T10:00:00.000Z")
    private val tasks = HomeworkDocument(tasks = listOf(task))
    private val calendar = applyHomeworkToCalendar(parseCalendarMarkdown(""), tasks)
    private val event = calendar.events.single { it.id == "hw:t1" }

    private fun edited(change: (CalendarEvent) -> CalendarEvent, list: HomeworkDocument = tasks, from: CalendarDocument = calendar) =
        homeworkCalendarEdit(from, from.copy(events = from.events.map { if (it.id == "hw:t1") change(it) else it }), list, now)

    @Test
    fun aChangedEntryChangesItsTaskAndLastsTheNextLoad() {
        val edit = edited({ it.copy(title = "Aufsatz 2", notes = "Seite 4") })
        val next = edit.homework.tasks.single()
        assertEquals(task.copy(title = "Aufsatz 2", notes = "Seite 4", updatedAt = next.updatedAt), next)
        assertTrue(next.updatedAt > task.updatedAt)
        assertEquals("Aufsatz 2", applyHomeworkToCalendar(calendar, edit.homework).events.single { it.id == "hw:t1" }.title)
    }

    @Test
    fun aMovedEntryMovesTheDueDayAndTime() {
        val moved = moveCalendarOccurrence(calendar, "${event.id}@${event.start.take(10)}", LocalDateTime.parse("2026-12-30T14:00"))
        val byHand = edited({ it.copy(start = "2026-12-30T14:00", end = "2026-12-30T14:45") })
        assertEquals("2026-12-30" to "14:00", byHand.homework.tasks.single().let { it.dueDate to it.dueTime })
        if (moved != calendar) assertEquals(byHand.homework.tasks, homeworkCalendarEdit(calendar, moved, tasks, now).homework.tasks)
        val wholeDay = edited({ it.copy(allDay = true, start = "2026-12-30", end = "2026-12-30") })
        assertEquals("2026-12-30" to null, wholeDay.homework.tasks.single().let { it.dueDate to it.dueTime })
        val later = homeworkCalendarEdit(calendar, shiftCalendarEvent(calendar, "hw:t1", 1), tasks, now)
        assertEquals("2026-12-29" to "08:15", later.homework.tasks.single().let { it.dueDate to it.dueTime })
    }

    @Test
    fun theTickOfADoneTaskIsNoPartOfItsTitle() {
        val done = HomeworkDocument(tasks = listOf(task.copy(done = true)))
        val from = applyHomeworkToCalendar(parseCalendarMarkdown(""), done)
        val next = edited({ it.copy(title = it.title + "!") }, done, from).homework.tasks.single()
        assertEquals("Aufsatz!" to true, next.title to next.done)
    }

    @Test
    fun aDeletedEntryDeletesTheTaskWithItsMark() {
        val edit = homeworkCalendarEdit(calendar, deleteCalendarEvent(calendar, "hw:t1"), tasks, now)
        assertTrue(edit.homework.tasks.isEmpty())
        assertEquals("t1", edit.homework.deletedTasks.single().id)
        assertTrue(applyHomeworkToCalendar(calendar, edit.homework).events.isEmpty())
    }

    @Test
    fun aChangeOfATaskThatIsGoneStaysAsAnEvent() {
        val edit = edited({ it.copy(title = "Neu") }, HomeworkDocument(emptyList()))
        assertTrue(edit.homework.tasks.isEmpty())
        val kept = edit.orphans.single()
        assertEquals("Neu", kept.title)
        assertTrue(!isHomeworkEventId(kept.id))
    }

    @Test
    fun otherChangesAndARemovedTaskCalendarLeaveTheTasksAlone() {
        val own = CalendarEvent("e1", calendar.calendars.first().id, "Arzt", "2026-12-29", "2026-12-29")
        assertFalse(changesHomeworkEvents(calendar, calendar.copy(events = calendar.events + own)))
        assertFalse(changesHomeworkEvents(calendar, deleteCalendarList(calendar, event.calendarId)))
    }

    @Test
    fun aDeletedTaskComesBackNewerThanItsDelete() {
        val gone = deleteHomeworkTask(tasks, "t1", now)!!
        val back = withTaskBack(gone, task, now)
        assertTrue(back.deletedTasks.isEmpty())
        assertTrue(back.tasks.single().updatedAt > gone.deletedTasks.single().deletedAt)
        assertEquals(task, back.tasks.single().copy(updatedAt = task.updatedAt))
        assertEquals("only once", 1, withTaskBack(back, task, now).tasks.size)
    }

    @Test
    fun aTypedChangeLeavesWhatAnotherDeviceChanged() {
        val elsewhere = task.copy(notes = "Seite 9", done = true)
        assertEquals(elsewhere.copy(title = "Neu"), withTypedChange(task, task.copy(title = "Neu"), elsewhere))
    }

    @Test
    fun aListThatStillShowsTheTaskBringsItBackToo() {
        val file = serializeHomeworkMarkdown(tasks)
        val deleted = serializeHomeworkMarkdown(deleteHomeworkTask(tasks, "t1", now)!!)
        val screen = serializeHomeworkMarkdown(withTaskBack(tasks, task, now.plusSeconds(1)))
        assertEquals(listOf("t1"), parseHomeworkMarkdown(mergeHomeworkMarkdownText(file, screen, deleted)!!).tasks.map { it.id })
    }

    @Test
    fun aFormWithoutTitleAndNotesIsEmptyAndAnUntouchedOneUnchanged() {
        val form = TypedTask().apply { due.value = "2026-12-28"; subject.value = "Deutsch" }
        assertTrue(form.empty)
        form.notes.value = "Seite 3"
        assertFalse(form.empty)
        val edited = TypedTask(task)
        assertFalse(edited.changed)
        edited.dueTime.value = "09:00"
        assertTrue(edited.changed)
    }
}
