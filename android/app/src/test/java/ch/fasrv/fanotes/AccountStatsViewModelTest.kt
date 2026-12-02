package ch.fasrv.fanotes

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
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The tablet's account statistics: the page statistics kept in a note before are imported once, the time a note is
 * open is booked into this device's `.fanotes/stats/<id>.json`, and the Statistik page sums every device's file.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class AccountStatsViewModelTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, timeoutMs: Long = 10_000, until: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            idle()
            if (until()) return
            Thread.sleep(10)
        }
        idle()
        assertTrue("timed out waiting for $what", until())
    }

    private fun file(path: String) = java.io.File(graph.defaultRoot, path)

    private fun write(path: String, text: String) {
        file(path).parentFile?.mkdirs()
        file(path).writeText(text)
    }

    private fun ownDoc() = file(accountStatsPath(graph.statsDevice)).takeIf { it.isFile }?.let { parseAccountStats(it.readText(), graph.statsDevice) }

    @Test
    fun oldPageStatsAreImportedOnceAndTheOpenNotesTimeAddsUp() {
        val hour = 3_600_000L
        write("Mathe/Algebra.md", "# Algebra\n")
        val pageStats = JsonValue.Obj()
            .put("dwellMs", jsonNumber(hour.toDouble()))
            .put("createdAt", jsonString("2026-09-01T08:00:00.000Z"))
            .put("firstOpenedAt", jsonString("2026-09-01T08:00:00.000Z"))
        write("Mathe/Algebra.famd", serializeFamd("# Algebra\n", emptyFamdPayload("2026-09-01T08:00:00.000Z").put("pageStats", pageStats)))
        // Another device of the account (a laptop) already counted 10 minutes.
        val laptop = emptyAccountStats("laptop0001", "desktop")
        recordAccountActivity(laptop, AccountActivity("Mathe/Algebra.md", dwellMs = 600_000, opened = true), System.currentTimeMillis())
        write(accountStatsPath("laptop0001"), serializeAccountStats(laptop))

        val model = FaNotesViewModel(app)
        settle("open note") { model.open.value?.path == "Mathe/Algebra.md" }
        // Signed out: the file is created right away, with the hour from before as its baseline.
        settle("baseline") { ownDoc()?.base != null }
        assertEquals(hour, mergeAccountStats(listOf(ownDoc()!!)).dwellMs)

        model.resumeAccountStats()
        Thread.sleep(40)
        model.pauseAccountStats()
        settle("open time written") { (ownDoc()?.let { mergeAccountStats(listOf(it)).dwellMs } ?: 0L) > hour }
        val own = ownDoc()!!
        assertEquals("tablet", own.kind)
        assertEquals(1, own.days.size)

        // A second start of the import adds nothing: the file has its baseline.
        val before = file(accountStatsPath(graph.statsDevice)).readText()
        graph.accountStats().migrate({ ch.fasrv.fanotes.desk.famdPageStatsEntries(graph.vault) }, wordsFromDocument = true)
        assertEquals(before, file(accountStatsPath(graph.statsDevice)).readText())

        // Statistik: the sum of both devices, or this tablet only.
        val tabletMs = mergeAccountStats(listOf(own)).dwellMs
        model.loadVaultStats(force = true)
        settle("all devices") { model.vaultStats.value?.time?.devices == 2 && model.vaultStatsProgress.value == null }
        assertEquals(tabletMs + 600_000L, model.vaultStats.value!!.time.dwellMs)
        model.showStatsOfThisDevice(true)
        settle("this device") { model.vaultStats.value?.time?.devices == 1 && model.vaultStatsProgress.value == null }
        assertNotNull(model.vaultStats.value)
        assertEquals(tabletMs, model.vaultStats.value!!.time.dwellMs)
    }
}
