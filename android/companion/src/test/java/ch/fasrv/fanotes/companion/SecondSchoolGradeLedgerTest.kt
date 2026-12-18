package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import kotlinx.coroutines.runBlocking
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Each school keeps its own list of announced grades: a push for one never checks or fills the other's. Synthetic data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SecondSchoolGradeLedgerTest {
    private val slot = "cbbbbbb02"
    private val registry = ConnectionRegistry(listOf(
        SchoolConnection("aaaaaa01", SchoolProvider.SCHULNETZ, "Alte Kanti", "https://www.schulnetz-ag.ch/aksa", PRIMARY_SLOT, "2026-11-09T20:00:00Z"),
        SchoolConnection("bbbbbb02", SchoolProvider.SCHULNETZ, "Neue Kanti", "https://www.schulnetz-ag.ch/nksa", slot, "2026-12-01T20:00:00Z"),
    ), "aaaaaa01", together = true)

    private fun grade(n: Int) = """{"changes":[{"id":"grade:synthetic:$n","category":"grade","title":"Neue Note in Mathematik","body":"Mathematik · Test $n · 5.5 · Gewicht 1","targetId":"grade-$n","gradeKeys":["k:same"],"revision":$n}]}"""

    @Test fun aPushForTheSecondSchoolUsesItsOwnLedger() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        shadowOf(app).grantPermissions(android.Manifest.permission.POST_NOTIFICATIONS)
        CompanionAlerts.ensureChannels(app)
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit()
            .putString(CompanionGraph.CONNECTIONS_PREF, registry.toJson()).putString(CompanionGraph.ACTIVE_SLOT_PREF, PRIMARY_SLOT)
            .putBoolean("school-linked", true).commit()
        for (s in listOf(PRIMARY_SLOT, slot)) slotFile(app, s, "schulnetz-snapshot.json").writeText(SchulnetzSnapshot(fetchedAt = "2026-11-04T12:00:00Z").toNormalizedJson())
        writeGradeLedger(app, setOf("k:primary-known"), PRIMARY_SLOT)
        writeGradeLedger(app, setOf("k:second-known"), slot)
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor { throw java.io.IOException("no network") }.build()))
            .also { it.commuteRequestsAllowed = false }
        val before = CompanionAlerts.shownNotices()

        runBlocking { graph.sessionById("bbbbbb02")!!.showPushedChanges(grade(1)) }
        assertEquals("the second school's grade is shown", 1, CompanionAlerts.shownNotices() - before)
        assertTrue("k:same" in readGradeLedger(app, slot).orEmpty())
        assertFalse("the first school's ledger is untouched", "k:same" in readGradeLedger(app, PRIMARY_SLOT).orEmpty())

        // The first school's grade with the same key is its own news, not a duplicate of the other school's.
        runBlocking { graph.sessionById("aaaaaa01")!!.showPushedChanges(grade(2)) }
        assertEquals(2, CompanionAlerts.shownNotices() - before)
    }
}
