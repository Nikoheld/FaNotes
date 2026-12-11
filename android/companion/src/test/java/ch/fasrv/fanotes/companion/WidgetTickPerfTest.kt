package ch.fasrv.fanotes.companion

import android.app.Application
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Intent
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.DerivedWorkProbe
import ch.fasrv.fanotes.schulnetz.toNormalizedJson
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.time.LocalDate
import java.util.concurrent.ConcurrentLinkedQueue

/**
 * The "Nächste Lektion" widget redraws at every minute flip while a lesson counts down or runs (also while Kanti+ itself is
 * open). Measures, over the synthetic full school year of [PerfFixture], what one minute tick ([WidgetTickReceiver]) costs
 * on the main thread and how often the full-year schedule is merged for it, and that the widget is still drawn.
 * Writes build/widget-tick-perf.txt.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class WidgetTickPerfTest {
    @After fun clearProbe() { DerivedWorkProbe.listener = null }

    private fun idleMain() = shadowOf(Looper.getMainLooper()).idle()

    @Test fun minuteTickOverFullYear() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        slotFile(app, ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(PerfFixture.buildSnapshot(LocalDate.now()).toNormalizedJson())
        val manager = AppWidgetManager.getInstance(app)
        val id = shadowOf(manager).createWidget(NextLessonWidget::class.java, R.layout.widget_next_lesson_medium)
        assertTrue(manager.getAppWidgetIds(ComponentName(app, NextLessonWidget::class.java)).contains(id))

        val mainThread = Looper.getMainLooper().thread
        val mainHits = ConcurrentLinkedQueue<String>()
        val allHits = ConcurrentLinkedQueue<String>()
        val receiver = WidgetTickReceiver()
        fun tick(): Double {
            val start = System.nanoTime()
            receiver.onReceive(app, Intent(app, WidgetTickReceiver::class.java))
            val mainMs = (System.nanoTime() - start) / 1e6
            // Work handed to a worker thread finishes before the next tick.
            NextLessonWidget.awaitIdle()
            idleMain()
            return mainMs
        }
        repeat(3) { tick() } // warm-up: the first tick parses the snapshot file once
        DerivedWorkProbe.listener = { name, _ ->
            allHits += name
            if (Thread.currentThread() === mainThread) mainHits += name
        }
        val ticks = (0 until ROUNDS).map { tick() }
        DerivedWorkProbe.listener = null
        val sorted = ticks.sorted()
        val views = shadowOf(manager).getViewFor(id)
        val report = buildString {
            appendLine("=== Lesson widget minute tick (JVM, Robolectric; $ROUNDS ticks after 3 warm-up) ===")
            appendLine("main-thread time per tick: median %.2f ms, max %.2f ms".format(sorted[sorted.size / 2], sorted.last()))
            appendLine("schedule merges per tick (any thread): %.1f".format(allHits.count { it == "mergedScheduleEvents" } / ROUNDS.toDouble()))
            appendLine("derived work on the main thread: ${mainHits.size} calls (${mainHits.groupingBy { it }.eachCount()})")
            appendLine("snapshot parses during ticks: ${allHits.count { it == "parseNormalizedSnapshot" }}")
        }
        print(report)
        File("build/widget-tick-perf.txt").also { it.parentFile?.mkdirs() }.writeText(report)
        assertTrue("widget drawn", views != null)
        if (allHits.count { it == "parseNormalizedSnapshot" } > 0) fail("the minute tick parsed the snapshot again:\n$report")
        if (mainHits.isNotEmpty()) fail("the minute tick ran schedule work on the main thread:\n$report")
    }

    companion object { const val ROUNDS = 20 }
}
