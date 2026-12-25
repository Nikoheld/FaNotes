package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.HomeworkTombstone
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.mergeHomeworkDocuments
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.sync.sha256Hex
import kotlin.concurrent.thread
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Kanti+ writes `Hausaufgaben.md` and `Kalender.md` while sync brings other devices' versions of them: an edit
 * dialog that stayed open, and a merge arriving between the read and the write of an edit. Synthetic data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PlannerConcurrentEditTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ReaderFixture()
    private val stamp = "2026-12-01T10:00:00.000Z"

    @Before fun language() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("en")
    }

    private fun task(id: String = "t1", title: String = "Read chapter 3") =
        HomeworkTask(id, title, subject = "Biology", dueDate = "2026-12-20", createdAt = stamp, updatedAt = stamp)

    private fun event(id: String = "e1", title: String = "Study group") =
        CalendarEvent(id, "school", title, "2026-12-20T10:00", "2026-12-20T11:00", allDay = false, location = "Room 1")

    private fun homeworkBytes(vararg tasks: HomeworkTask) = serializeHomeworkMarkdown(HomeworkDocument(tasks.toList())).toByteArray()
    private fun calendarBytes(vararg events: CalendarEvent) = serializeCalendarMarkdown(emptyCalendar().copy(events = events.toList())).toByteArray()

    /** What sync does when another device's version arrives. */
    private fun arrives(vararg tasks: HomeworkTask) = fixture.writeBytes("Hausaufgaben.md", homeworkBytes(*tasks))
    private fun arrives(vararg events: CalendarEvent) = fixture.writeBytes("Kalender.md", calendarBytes(*events))

    private var closed = false

    private fun show(content: @Composable (dismiss: () -> Unit) -> Unit) {
        rule.setContent { CompanionTheme(themeId = "system", systemDark = false) { content { closed = true } } }
        rule.waitForIdle()
    }

    private fun type(shown: String, typed: String) =
        rule.onNode(hasSetTextAction() and hasText(shown, substring = false)).performScrollTo().performTextReplacement(typed)

    /** Presses the button and waits for the save to end: the sheet closes, or its error shows. */
    private fun save(button: Int, model: CompanionModel, error: String? = null) {
        rule.onNodeWithText(t(button)).performClick()
        val start = System.currentTimeMillis()
        while (!closed && System.currentTimeMillis() - start < 10_000) {
            shadowOf(Looper.getMainLooper()).idle()
            rule.waitForIdle()
            if (error != null && rule.onAllNodes(hasText(error)).fetchSemanticsNodes().isNotEmpty()) break
            Thread.sleep(10)
        }
        rule.waitForIdle()
    }

    @Test
    fun savingAnOpenTaskKeepsWhatAnotherDeviceChangedInOtherFields() {
        arrives(task())
        val model = fixture.model()
        val opened = model.graph.homework().tasks.single()
        show { dismiss -> TaskForm(model, opened, dismiss) }
        arrives(task().copy(done = true, notes = "Pages 40 to 52", dueDate = "2026-12-22", updatedAt = "2026-12-02T10:00:00.000Z"))
        type("Read chapter 3", "Read chapter 4")
        save(R.string.save_task, model)
        val stored = model.graph.homework().tasks.single()
        assertEquals("Read chapter 4", stored.title)
        assertEquals("Pages 40 to 52", stored.notes)
        assertEquals("2026-12-22", stored.dueDate)
        assertTrue("ticked on the other device", stored.done)
    }

    @Test
    fun aFieldChangedOnBothDevicesTakesTheValueJustTyped() {
        arrives(task())
        val model = fixture.model()
        val opened = model.graph.homework().tasks.single()
        show { dismiss -> TaskForm(model, opened, dismiss) }
        arrives(task(title = "Read chapter 9").copy(updatedAt = "2026-12-02T10:00:00.000Z"))
        type("Read chapter 3", "Read chapter 4")
        save(R.string.save_task, model)
        assertEquals("Read chapter 4", model.graph.homework().tasks.single().title)
    }

    @Test
    fun savingAnUnchangedTaskWritesNothing() {
        arrives(task())
        val model = fixture.model()
        val opened = model.graph.homework().tasks.single()
        show { dismiss -> TaskForm(model, opened, dismiss) }
        arrives(task(title = "Read chapter 9").copy(updatedAt = "2026-12-02T10:00:00.000Z"))
        val before = model.graph.baseVault.read("Hausaufgaben.md")!!.decodeToString()
        save(R.string.save_task, model)
        assertEquals(before, model.graph.baseVault.read("Hausaufgaben.md")!!.decodeToString())
    }

    @Test
    fun aTaskDeletedElsewhereComesBackOnlyOnASecondSaveAndKeepsTheTyping() {
        arrives(task(), task("t2", "Vocabulary"))
        val model = fixture.model()
        val opened = model.graph.homework().tasks.first()
        show { dismiss -> TaskForm(model, opened, dismiss) }
        // Deleted on a device whose clock is far ahead: the mark stays in the file.
        val deleted = HomeworkDocument(listOf(task("t2", "Vocabulary")), deletedTasks = listOf(HomeworkTombstone("t1", "2099-01-01T00:00:00.000Z")))
        fixture.writeBytes("Hausaufgaben.md", serializeHomeworkMarkdown(deleted).toByteArray())
        type("Read chapter 3", "Read chapter 4")
        val message = "This task was deleted on another device. Save again to add it back."
        save(R.string.save_task, model, message)
        assertEquals("not back without a word", listOf("Vocabulary"), model.graph.homework().tasks.map { it.title })
        assertFalse("the dialog stays open", closed)
        rule.onNodeWithText(message).assertIsDisplayed()
        rule.onNode(hasSetTextAction() and hasText("Read chapter 4")).assertExists()
        save(R.string.save_task, model)
        assertEquals(listOf("Vocabulary", "Read chapter 4"), model.graph.homework().tasks.map { it.title })
        val merged = mergeHomeworkDocuments(model.graph.homework(), deleted)
        assertTrue("the delete does not take it again", merged.tasks.any { it.id == "t1" })
    }

    @Test
    fun savingAnOpenEventKeepsWhatAnotherDeviceChangedInOtherFields() {
        arrives(event())
        val model = fixture.model()
        val opened = model.graph.calendar().events.single()
        show { dismiss -> EventForm(model, opened, dismiss) }
        arrives(
            event().copy(start = "2026-12-21T14:00", end = "2026-12-21T15:00", location = "Room 7", recurrence = "weekly", exceptionDates = listOf("2026-12-28")),
        )
        type("Study group", "Study group Bio")
        save(R.string.save_event, model)
        val stored = model.graph.calendar().events.single()
        assertEquals("Study group Bio", stored.title)
        assertEquals("Room 7", stored.location)
        assertEquals("2026-12-21T14:00", stored.start)
        assertEquals("2026-12-21T15:00", stored.end)
        assertEquals("weekly", stored.recurrence)
        assertEquals(listOf("2026-12-28"), stored.exceptionDates)
    }

    @Test
    fun savingAnOpenEventKeepsANewerAppsFieldAndTheTextAroundTheBlock() {
        arrives(event())
        val model = fixture.model()
        val opened = model.graph.calendar().events.single()
        show { dismiss -> EventForm(model, opened, dismiss) }
        val newer = calendarBytes(event().copy(extra = mapOf("futureEvent" to "1"))).decodeToString() + "Own line\n"
        fixture.writeBytes("Kalender.md", newer.toByteArray())
        type("Room 1", "Room 3")
        save(R.string.save_event, model)
        val stored = model.graph.baseVault.read("Kalender.md")!!.decodeToString()
        assertTrue(stored, "\"futureEvent\":1" in stored)
        assertTrue(stored, "Own line" in stored)
        assertEquals("Room 3", model.graph.calendar().events.single().location)
    }

    @Test
    fun anEventDeletedElsewhereComesBackOnlyOnASecondSave() {
        arrives(event(), event("e2", "Dentist"))
        val model = fixture.model()
        val opened = model.graph.calendar().events.first()
        show { dismiss -> EventForm(model, opened, dismiss) }
        arrives(event("e2", "Dentist"))
        type("Room 1", "Room 3")
        val message = "This event was deleted on another device. Save again to add it back."
        save(R.string.save_event, model, message)
        assertEquals(listOf("e2"), model.graph.calendar().events.map { it.id })
        assertFalse(closed)
        rule.onNodeWithText(message).assertIsDisplayed()
        save(R.string.save_event, model)
        val back = model.graph.calendar().events.single { it.id == "e1" }
        assertEquals("Study group", back.title)
        assertEquals("Room 3", back.location)
    }

    @Test
    fun aNewTaskAndANewEventAreStillSaved() {
        arrives(task())
        arrives(event())
        val model = fixture.model()
        model.graph.saveHomeworkTask(task("n", "New task"))
        model.graph.saveCalendarEvent(event("n", "New event"))
        assertEquals(listOf("t1", "n"), model.graph.homework().tasks.map { it.id })
        assertEquals(listOf("e1", "n"), model.graph.calendar().events.map { it.id })
    }

    /** The desktop's fault FN-01 (an open list written back whole): every Kanti+ write reads the file again first. */
    @Test
    fun writesMadeFromAScreenThatIsBehindKeepWhatArrivedMeanwhile() {
        arrives(task("t1"), task("t2", "Vocabulary"))
        arrives(event("e1"), event("e2", "Dentist"))
        val model = fixture.model()
        val tasks = model.graph.homework().tasks
        val events = model.graph.calendar().events
        arrives(task("t1"), task("t2", "Vocabulary"), task("new", "Added on the laptop"))
        arrives(event("e1"), event("e2", "Dentist"), event("new", "Added on the laptop"))
        model.graph.saveHomeworkTask(tasks[0].copy(title = "Read chapter 4"))
        model.graph.setHomeworkDone("t1", true)
        model.graph.deleteHomeworkTask("t2")
        model.graph.saveCalendarEvent(events[0].copy(title = "Study group Bio"))
        model.graph.deleteCalendarEvent("e2")
        assertEquals(listOf("t1", "new"), model.graph.homework().tasks.map { it.id })
        assertEquals(listOf("e1", "new"), model.graph.calendar().events.map { it.id })
    }

    // ── A merge between the read and the write of an edit ──

    /**
     * Runs [edit] on its own thread and stops it where it has read the note and is about to write (it waits for the
     * archive's lock). Then the sync writes the merge [merged] it made from the version before the edit. Returns
     * whether that write was taken.
     */
    private fun syncDuringAnEdit(graph: CompanionGraph, note: String, merged: ByteArray, edit: () -> Unit): Boolean {
        val before = graph.baseVault.read(note)!!
        val lockOf = graph.fanoteWorkspace.javaClass.getDeclaredMethod("lockOf", String::class.java).apply { isAccessible = true }
        var taken: Boolean? = null
        var failed: Throwable? = null
        lateinit var app: Thread
        lateinit var sync: Thread
        synchronized(lockOf.invoke(graph.fanoteWorkspace, note.removeSuffix(".md") + ".fanote")) {
            app = thread { runCatching(edit).onFailure { failed = it } }
            val start = System.currentTimeMillis()
            while (app.state != Thread.State.BLOCKED) {
                check(app.isAlive && System.currentTimeMillis() - start < 10_000) { "the edit did not stop before its write: ${app.state} $failed" }
                Thread.sleep(5)
            }
            sync = thread { taken = runBlocking { graph.host().writeIfUnchanged(note, merged, System.currentTimeMillis(), sha256Hex(before)) } != null }
            sync.join(1_000)
        }
        app.join(10_000)
        sync.join(10_000)
        assertEquals(null, failed)
        return taken!!
    }

    @Test
    fun aSyncMergeCannotBeOverwrittenByACalendarEditThatReadEarlier() {
        arrives(event())
        val graph = fixture.model().graph
        val taken = syncDuringAnEdit(graph, "Kalender.md", calendarBytes(event(), event("remote", "From the laptop"))) {
            graph.saveCalendarEvent(event("mine", "From the phone"))
        }
        val ids = graph.calendar().events.map { it.id }
        assertTrue("the edit is there: $ids", "mine" in ids)
        assertTrue("a merge that was taken is not lost again (taken=$taken): $ids", !taken || "remote" in ids)
    }

    @Test
    fun aSyncMergeCannotBeOverwrittenByATaskEditThatReadEarlier() {
        arrives(task())
        val graph = fixture.model().graph
        val taken = syncDuringAnEdit(graph, "Hausaufgaben.md", homeworkBytes(task(), task("remote", "From the laptop"))) {
            graph.setHomeworkDone("t1", true)
        }
        val tasks = graph.homework().tasks
        assertTrue("the tick is there", tasks.single { it.id == "t1" }.done)
        assertTrue("a merge that was taken is not lost again (taken=$taken): ${tasks.map { it.id }}", !taken || tasks.any { it.id == "remote" })
    }

    @Test
    fun theSyncStillWritesWhenNothingElseDoes() {
        arrives(event())
        val graph = fixture.model().graph
        val before = graph.baseVault.read("Kalender.md")!!
        val merged = calendarBytes(event(), event("remote", "From the laptop"))
        runBlocking {
            assertTrue(graph.host().writeIfUnchanged("Kalender.md", merged, 1L, sha256Hex(byteArrayOf(1))) == null)
            assertTrue(graph.host().writeIfUnchanged("Kalender.md", merged, 1L, null) == null)
            assertTrue(graph.host().writeIfUnchanged("Kalender.md", merged, 1L, sha256Hex(before)) != null)
            assertTrue(graph.host().writeIfUnchanged("Hausaufgaben.md", homeworkBytes(task()), 1L, null) != null)
        }
        assertEquals(listOf("e1", "remote"), graph.calendar().events.map { it.id })
    }
}
