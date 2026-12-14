package ch.fasrv.fanotes.companion

import android.app.Application
import android.app.NotificationManager
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.connectionRouteKey
import ch.fasrv.fanotes.schulnetz.toNormalizedJson
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.atomic.AtomicInteger

/** A push's notice does not wait for the app's start-up, and shows without any request. Synthetic data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PushFirstTest {
    private val requests = AtomicInteger()

    private fun app(): Application {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        CompanionAlerts.ensureChannels(app)
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putBoolean("school-linked", true).commit()
        slotFile(app, ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(SchulnetzSnapshot(fetchedAt = "2026-11-04T12:00:00Z").toNormalizedJson())
        return app
    }

    /** Never booted: boot() opens the FaNotes account, which a push in a cold process used to wait for. */
    private fun graph(app: Application) = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor { requests.incrementAndGet(); throw java.io.IOException("no network") }.build()))
        .also { it.commuteRequestsAllowed = false }

    private fun posted(app: Application) = shadowOf(app.getSystemService(NotificationManager::class.java)).allNotifications

    private val grade = """{"changes":[{"id":"grade:synthetic:1","category":"grade","title":"Neue Note in Mathematik","body":"Mathematik · Test 4 · 5.5 · Gewicht 1","targetId":"grade-1","gradeKeys":["k:synthetic"],"revision":7}]}"""

    @Test fun aGradeIsShownBeforeTheAppHasStarted() {
        val app = app()
        writeGradeLedger(app, setOf("k:known"), ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT)
        val before = CompanionAlerts.shownNotices()
        val graph = graph(app)
        assertNotNull("waited for the start-up", runBlocking { withTimeoutOrNull(3_000) { graph.showPushedChanges(connectionRouteKey("0123456789abcdef0123456789abcdef"), grade) } })
        assertEquals(1, posted(app).size)
        assertEquals(1, CompanionAlerts.shownNotices() - before)
        assertEquals("no request before the notice", 0, requests.get())
        // The pull that follows brings the same change: no second notice, and nothing that looks like a missed push.
        runBlocking { withTimeoutOrNull(3_000) { graph.showPushedChanges(null, grade) } }
        assertEquals(1, CompanionAlerts.shownNotices() - before)
    }

    /** "Noten erraten": the mark stays hidden also on this faster way. */
    @Test fun aHiddenGradeStaysHidden() {
        val app = app()
        writeGradeLedger(app, setOf("k:known"), ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT)
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putBoolean(CompanionGraph.GUESS_GRADES_PREF, true).commit()
        val graph = graph(app)
        assertNotNull(runBlocking { withTimeoutOrNull(3_000) { graph.showPushedChanges(null, grade) } })
        val shown = posted(app).single()
        val text = shadowOf(shown).let { "${it.contentTitle} ${it.contentText}" }
        assertEquals("the mark is not in the notice: $text", false, "5.5" in text)
    }

    @Test fun lostPushesMakeTheChecksFrequentForADayAtMost() {
        val app = app()
        val prefs = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        val now = 1_800_000_000_000L
        assertEquals(false, pushMissedLately(0L, now))
        assertEquals(true, pushMissedLately(now - 60_000, now))
        assertEquals(false, pushMissedLately(now - PUSH_MISSED_MS, now))
        // A clock that was set back does not keep the flag for ever.
        assertEquals(false, pushMissedLately(now + 60_000, now))
        assertEquals(0L, prefs.getLong(PUSH_MISSED_PREF, 0L))
    }
}
