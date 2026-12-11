package ch.fasrv.fanotes.companion

import android.app.Application
import android.app.NotificationManager
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.DerivedWorkProbe
import ch.fasrv.fanotes.schulnetz.SchulnetzChange
import ch.fasrv.fanotes.schulnetz.toNormalizedJson
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicInteger

/**
 * A push with school changes is shown at once. Showing it must not read and parse the whole cached school year per notice:
 * the snapshot is only needed to hide a new grade ("Noten erraten"), and then once per batch. Synthetic full-year fixture.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PushNoticeCostTest {
    private val parses = AtomicInteger()

    @After fun clearProbe() { DerivedWorkProbe.listener = null }

    private fun setUp(): Application {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        CompanionAlerts.ensureChannels(app)
        slotFile(app, ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(PerfFixture.buildSnapshot(LocalDate.now()).toNormalizedJson())
        DerivedWorkProbe.listener = { name, _ -> if (name == "parseNormalizedSnapshot") parses.incrementAndGet() }
        return app
    }

    private fun changes(prefix: String) = listOf(
        SchulnetzChange("$prefix-exam", "exam", "Neue Prüfung", "Geschichte · 24.11.2026"),
        SchulnetzChange("$prefix-timetable", "timetable", "Stundenänderung", "Französisch fällt aus"),
        SchulnetzChange("$prefix-event", "event", "Mitteilung", "Synthetischer Text"),
    )

    private fun posted(app: Application) = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications.size

    @Test fun batchWithoutGuessGradesParsesNothing() {
        val app = setUp()
        CompanionAlerts.showAll(app, changes("plain"))
        assertTrue("notices shown", posted(app) >= 3)
        assertEquals("snapshot parses for a batch of 3 notices without guess grades", 0, parses.get())
    }

    @Test fun batchWithGuessGradesParsesOnce() {
        val app = setUp()
        app.getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE).edit().putBoolean(CompanionGraph.GUESS_GRADES_PREF, true).commit()
        CompanionAlerts.showAll(app, changes("guess") + SchulnetzChange("guess-grade", "grade", "Neue Note in Mathematik", "Test 4 · 5.5", targetId = "grade-1"))
        assertTrue("notices shown", posted(app) >= 3)
        assertTrue("snapshot parsed at most once per batch with guess grades, was ${parses.get()}", parses.get() <= 1)
    }
}
