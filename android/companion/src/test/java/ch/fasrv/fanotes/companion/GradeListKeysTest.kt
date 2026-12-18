package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The grade lists never give two rows the same key: Compose crashes on a repeated key. Synthetic data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class GradeListKeysTest {
    private val app get() = ApplicationProvider.getApplicationContext<Application>()

    @Test fun theSameMarkListedTwiceGetsTwoKeys() {
        val mark = WeightedMark(5.0, 1.0, "Vortrag", targetId = "t1", date = "2026-11-02")
        val keys = listOf(mark, mark.copy(), mark.copy(mark = 4.5)).mapIndexed { index, it -> schoolMarkKey(index, it) }
        assertEquals(keys.size, keys.toSet().size)
    }

    @Test fun twoConnectionsWithTheSameNameGetTwoSchoolHeads() {
        AppLanguage.install(app)
        // Two connections to the same school carry the same default label.
        val twins = SecondSchool.registry.copy(connections = SecondSchool.registry.connections.map { it.copy(label = "Schulnetz AKSA") })
        val first = SchulnetzSnapshot(revision = 1, fetchedAt = "2026-12-15T08:31:00Z",
            grades = listOf(SchoolGrade("k1", "Deutsch", "D", "Deutsch", "Aufsatz", "2026-11-12", 5.0, 1.0, true, null, "")))
        slotFile(app, PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(first.toNormalizedJson())
        SecondSchool.install(app, twins)
        val graph = CompanionGraph(app).also { it.commuteRequestsAllowed = false }
        val until = System.currentTimeMillis() + 20_000
        while (!graph.snapshotReady.value && System.currentTimeMillis() < until) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        val model = CompanionModel(graph)
        shadowOf(Looper.getMainLooper()).idle()
        val courses = courseSummaries(model.snapshot.grades, emptyList(), emptySet(), model.gradeBook)
        val groups = model.schoolGroups(courses)
        assertEquals(2, groups.size)
        assertEquals(listOf("Schulnetz AKSA", "Schulnetz AKSA"), groups.map { it.label })
        assertEquals(2, groups.map { it.key }.toSet().size)
    }
}
