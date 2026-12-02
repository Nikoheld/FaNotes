package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.AccountActivity
import ch.fasrv.fanotes.desk.accountStatsPath
import ch.fasrv.fanotes.desk.emptyAccountStats
import ch.fasrv.fanotes.desk.mergeAccountStats
import ch.fasrv.fanotes.desk.parseAccountStats
import ch.fasrv.fanotes.desk.recordAccountActivity
import ch.fasrv.fanotes.desk.serializeAccountStats
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Kanti+ books the time a note is open into its own account statistics file (`.fanotes/stats/<id>.json`), and the
 * Statistik screen shows the sum over the account's devices.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class AccountStatsCompanionTest {
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @Test
    fun anOpenNoteCountsAndTheFileIsWrittenWhileSignedOut() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val graph = CompanionGraph(app)
        val recorder = graph.accountStats
        assertTrue("a per-install id", ch.fasrv.fanotes.desk.isAccountStatsDevice(recorder.device))
        // Signed out: nothing can come back from an account, the file may be created right away.
        val waitStart = System.currentTimeMillis()
        while (!recorder.canCreate && System.currentTimeMillis() - waitStart < 10_000) { idle(); Thread.sleep(10) }
        assertTrue(recorder.canCreate)
        recorder.record(AccountActivity("Mathe/Algebra.md", dwellMs = 90_000, opened = true))
        assertTrue(recorder.flush())
        val text = graph.vault.read(accountStatsPath(recorder.device))?.decodeToString()
        assertNotNull(text)
        val doc = parseAccountStats(text!!, recorder.device)
        assertNotNull(doc)
        assertEquals("phone", doc!!.kind)
        assertEquals(90_000L, mergeAccountStats(listOf(doc)).dwellMs)
        // The same id after a restart of the app (a second graph on the same storage).
        assertEquals(recorder.device, CompanionGraph(app).accountStats.device)
    }

    @Test
    fun theScreenGroupsTheSumOfAllDevicesBySubject() {
        val laptop = emptyAccountStats("laptop01", "desktop")
        val phone = emptyAccountStats("phone001", "phone")
        val day = java.time.LocalDate.of(2026, 12, 1).atTime(10, 0).atZone(java.time.ZoneId.systemDefault()).toInstant().toEpochMilli()
        recordAccountActivity(laptop, AccountActivity("Mathe/Algebra.md", dwellMs = 600_000), day)
        recordAccountActivity(phone, AccountActivity("Mathe/Algebra.md", dwellMs = 120_000), day)
        recordAccountActivity(phone, AccountActivity("Notiz.md", dwellMs = 60_000), day)
        val totals = mergeAccountStats(listOf(laptop, phone).map { parseAccountStats(serializeAccountStats(it))!! })
        assertEquals(listOf("Mathe" to 720_000L, "Eingang" to 60_000L), studyTimeBySubject(totals))
        assertEquals(2, totals.devices)
    }
}
