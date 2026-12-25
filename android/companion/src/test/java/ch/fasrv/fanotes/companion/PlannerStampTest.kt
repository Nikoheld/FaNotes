package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.HomeworkTombstone
import ch.fasrv.fanotes.desk.mergeHomeworkDocuments
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import java.time.Instant
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A change is stamped after every stamp the task
 * already has (`homeworkStamp`), so it also wins when another device's clock is ahead.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PlannerStampTest {
    private val fixture = ReaderFixture()
    private val future = "2099-01-01T00:00:00.000Z"
    private val past = "2026-12-01T10:00:00.000Z"

    private fun task(updatedAt: String) = HomeworkTask("t1", "Read chapter 3", createdAt = past, updatedAt = updatedAt)

    private fun written(document: HomeworkDocument) = fixture.write("Hausaufgaben.md", serializeHomeworkMarkdown(document))

    private fun stored(graph: CompanionGraph) = graph.homework().tasks.single { it.id == "t1" }

    @Test
    fun aTickOnATaskFromAClockThatIsAheadWins() {
        val before = HomeworkDocument(listOf(task(future)))
        written(before)
        val graph = fixture.model().graph
        graph.setHomeworkDone("t1", true)
        assertEquals("2099-01-01T00:00:00.001Z", stored(graph).updatedAt)
        assertTrue(mergeHomeworkDocuments(graph.homework(), before).tasks.single().done)
    }

    @Test
    fun aSavedEditOfATaskFromAClockThatIsAheadWins() {
        written(HomeworkDocument(listOf(task(future))))
        val graph = fixture.model().graph
        graph.saveHomeworkTask(stored(graph).copy(title = "Read chapter 4"))
        assertEquals("2099-01-01T00:00:00.001Z", stored(graph).updatedAt)
    }

    @Test
    fun aChangeIsStampedAfterTheDeletionMarkOfItsId() {
        written(HomeworkDocument(listOf(task(past)), deletedTasks = listOf(HomeworkTombstone("t1", future))))
        val graph = fixture.model().graph
        graph.setHomeworkDone("t1", true)
        assertTrue(Instant.parse(stored(graph).updatedAt).isAfter(Instant.parse(future)))
    }

    @Test
    fun anUnreadableStampCountsAsNone() {
        written(HomeworkDocument(listOf(task("yesterday"))))
        val graph = fixture.model().graph
        val start = Instant.now().minusSeconds(1)
        graph.setHomeworkDone("t1", true)
        assertTrue(Instant.parse(stored(graph).updatedAt).isAfter(start))
    }
}
