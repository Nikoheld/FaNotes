package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.DeskPrefs
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** The Mensa store retries a failed request soon, and the model asks for a fresh menu on pull and on a timer. Synthetic data, no network. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class MensaRefreshTest {
    private val app: Application = ApplicationProvider.getApplicationContext()
    private fun dir() = File(app.filesDir, "mensa-test-${System.nanoTime()}").also { it.mkdirs() }
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun body(vararg dates: String) = """{"fetchedAt":"2026-11-10T07:00:00Z","stale":false,"days":[${dates.joinToString(",") { """{"date":"$it","closed":false,"menus":[{"name":"Dish","description":"","label":"Daily","price":10.5,"studentPrice":8.0}]}""" }}]}"""
    // Tuesday 2026-11-10 09:00 Zurich, in epoch millis.
    private val t0 = java.time.LocalDateTime.parse("2026-11-10T09:00").atZone(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE).toInstant().toEpochMilli()
    private val week = arrayOf("2026-11-09", "2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13")

    @Test
    fun failedFetchIsRetriedAfterTheBackoffAndNeverReplacesTheCache() {
        var now = t0
        var answer: String? = null
        val calls = AtomicInteger()
        val store = MensaStore(File(dir(), "mensa.json"), { calls.incrementAndGet(); answer }, { now })
        assertNull(store.refresh())
        assertEquals(1, calls.get())
        now += 30_000
        assertNull(store.refresh())
        assertEquals("inside the first minute nothing is asked", 1, calls.get())
        now += 40_000
        answer = body(*week)
        assertNotNull(store.refresh())
        assertEquals(2, calls.get())
        // A later failure keeps the good cache; an empty answer does not replace it either.
        now += 11 * 60_000
        answer = null
        assertEquals(5, store.refresh(force = true)!!.days.size)
        answer = body()
        assertEquals(5, store.refresh(force = true)!!.days.size)
    }

    @Test
    fun cacheWithoutTheTargetDayIsAskedAgainAfterTenMinutes() {
        var now = t0
        val calls = AtomicInteger()
        val store = MensaStore(File(dir(), "mensa.json"), { calls.incrementAndGet(); body("2026-11-09", "2026-11-11") }, { now })
        store.refresh(force = true)
        assertEquals(1, calls.get())
        now += 5 * 60_000
        store.refresh()
        assertEquals("inside 10 minutes of the last try nothing is asked", 1, calls.get())
        now += 6 * 60_000
        store.refresh()
        assertEquals("the missing day is asked for again", 2, calls.get())
    }

    private fun model(store: MensaStore): CompanionModel {
        val graph = CompanionGraph(app)
        graph.commuteRequestsAllowed = false
        graph.saveDeskPrefs(DeskPrefs(theme = "system", showMensa = true))
        graph.markOnboardingSeen(); graph.setLocalAccess(true)
        graph.mensaStoreOverride = store
        val model = CompanionModel(graph)
        model.notesAccount = true
        model.desk = model.desk.copy(showMensa = true)
        return model
    }

    private fun settle(done: () -> Boolean) {
        val end = System.currentTimeMillis() + 20_000
        while (!done() && System.currentTimeMillis() < end) { idle(); Thread.sleep(10) }
        idle()
        assertTrue(done())
    }

    @Test
    fun pullAndForegroundAskForTheMenuAndAFailedTryIsRetriedLater() {
        var now = t0
        var answer: String? = null
        val calls = AtomicInteger()
        val model = model(MensaStore(File(dir(), "mensa.json"), { calls.incrementAndGet(); answer }, { now }))
        model.pullRefresh()
        settle { calls.get() >= 1 && !model.mensaRefreshing }
        val afterPull = calls.get()
        assertEquals("pull-to-refresh forces a request", 1, afterPull)
        // The foreground call right after a failure stays quiet (backoff), a later one asks again.
        model.refreshMensa()
        settle { !model.mensaRefreshing }
        assertEquals(afterPull, calls.get())
        now += 61_000
        answer = body(*week)
        model.refreshMensa()
        settle { model.mensa != null }
        assertEquals(afterPull + 1, calls.get())
        assertEquals(5, model.mensa!!.days.size)
    }
}
