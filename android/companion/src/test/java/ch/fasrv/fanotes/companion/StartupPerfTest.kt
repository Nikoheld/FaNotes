package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.DerivedWorkProbe
import ch.fasrv.fanotes.schulnetz.parseNormalizedSnapshot
import ch.fasrv.fanotes.schulnetz.toNormalizedJson
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.lang.management.ManagementFactory
import java.time.LocalDate
import java.util.concurrent.atomic.AtomicInteger

/**
 * Cold-start cost of Kanti+ over the synthetic full school year of [PerfFixture] (an existing, linked user: the snapshot
 * cache, the link flag and the connection registry exist), measured on the JVM with Robolectric:
 *
 *  - how often the cached snapshot is parsed until Heute has its data (deterministic: once per connection),
 *  - main-thread time and allocation of building the graph (what `Application.onCreate` does before the first frame),
 *  - time from building the graph to `snapshotReady` and to `CompanionModel.schoolReady` (Heute's data shown).
 *
 * One discarded warm-up start, then [ROUNDS] starts in the same JVM; the median is reported. Absolute milliseconds are not
 * device numbers; compare runs on the same machine. Writes build/startup-perf.txt.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class StartupPerfTest {
    private val parses = AtomicInteger()

    @After fun clearProbe() { DerivedWorkProbe.listener = null }

    private fun idleMain() = shadowOf(Looper.getMainLooper()).idle()

    private val threads = ManagementFactory.getThreadMXBean() as com.sun.management.ThreadMXBean
    private fun allocated(): Long = threads.getThreadAllocatedBytes(Thread.currentThread().id)

    private class Start(val ctorMs: Double, val ctorBytes: Long, val readyMs: Double, val schoolReadyMs: Double, val parses: Int)

    private fun writeFixture(app: Application): Int {
        AppLanguage.install(app)
        val today = LocalDate.now()
        val json = PerfFixture.buildSnapshot(today).toNormalizedJson()
        slotFile(app, ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(json)
        app.getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE).edit().putBoolean("school-linked", true).commit()
        File(app.filesDir, "mensa.json").writeText(PerfFixture.mensaJson(today))
        return json.length
    }

    private fun coldStart(app: Application): Start {
        parses.set(0)
        val begin = System.nanoTime()
        val bytesBefore = allocated()
        val graph = CompanionGraph(app)
        val ctorNs = System.nanoTime() - begin
        val ctorBytes = allocated() - bytesBefore
        graph.commuteRequestsAllowed = false
        graph.markOnboardingSeen(); graph.setLocalAccess(true)
        val model = CompanionModel(graph)
        var readyNs = 0L
        val deadline = System.currentTimeMillis() + 30_000
        while (System.currentTimeMillis() < deadline) {
            if (readyNs == 0L && graph.snapshotReady.value) readyNs = System.nanoTime() - begin
            if (model.schoolReady) break
            idleMain(); Thread.sleep(1)
        }
        val schoolNs = System.nanoTime() - begin
        check(model.schoolReady) { "Heute data not ready" }
        check(model.snapshot.events.size >= 750) { "snapshot not loaded" }
        if (readyNs == 0L) readyNs = schoolNs
        // Let anything else the start does in the background finish before the next round.
        repeat(20) { idleMain(); Thread.sleep(5) }
        return Start(ctorNs / 1e6, ctorBytes, readyNs / 1e6, schoolNs / 1e6, parses.get())
    }

    @Test fun coldStartOverFullYear() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val size = writeFixture(app)
        DerivedWorkProbe.listener = { name, _ -> if (name == "parseNormalizedSnapshot") parses.incrementAndGet() }

        // Parse cost of the cached snapshot alone (what a cold start pays per parse).
        val text = slotFile(app, ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT, "schulnetz-snapshot.json").readText()
        repeat(3) { parseNormalizedSnapshot(text) }
        val parseRuns = (0 until ROUNDS).map {
            val bytes = allocated(); val t = System.nanoTime()
            parseNormalizedSnapshot(text)
            (System.nanoTime() - t) / 1e6 to (allocated() - bytes)
        }

        coldStart(app) // warm-up, discarded
        val starts = (0 until ROUNDS).map { coldStart(app) }
        fun median(values: List<Double>) = values.sorted()[values.size / 2]
        fun medianL(values: List<Long>) = values.sorted()[values.size / 2]

        val report = buildString {
            appendLine("=== Kanti+ cold start (JVM, Robolectric; median of $ROUNDS after 1 warm-up) ===")
            appendLine("snapshot cache: %d chars".format(size))
            appendLine("parse snapshot once:              %8.1f ms  %8.1f MB allocated".format(median(parseRuns.map { it.first }), medianL(parseRuns.map { it.second }) / 1e6))
            appendLine("snapshot parses per cold start:   %8d".format(starts.maxOf { it.parses }))
            appendLine("graph ctor (main thread):         %8.1f ms  %8.1f MB allocated".format(median(starts.map { it.ctorMs }), medianL(starts.map { it.ctorBytes }) / 1e6))
            appendLine("graph -> snapshotReady:           %8.1f ms".format(median(starts.map { it.readyMs })))
            appendLine("graph -> Heute data (schoolReady): %7.1f ms".format(median(starts.map { it.schoolReadyMs })))
            starts.forEachIndexed { i, s -> appendLine("  round %d: ctor %.1f ms, ready %.1f ms, schoolReady %.1f ms, parses %d".format(i, s.ctorMs, s.readyMs, s.schoolReadyMs, s.parses)) }
        }
        print(report)
        File("build/startup-perf.txt").also { it.parentFile?.mkdirs() }.writeText(report)

        // Deterministic guard: one connection, one parse of its cache per start.
        assertEquals("cached snapshot parses per cold start (one connection)", 1, starts.maxOf { it.parses })
        // Generous timing guard: only a gross regression (several extra parses or main-thread I/O) fails it.
        val ready = median(starts.map { it.schoolReadyMs })
        if (ready > SCHOOL_READY_BUDGET_MS) fail("cold start to Heute data took %.1f ms (median), budget %.1f ms".format(ready, SCHOOL_READY_BUDGET_MS))
    }

    companion object {
        const val ROUNDS = 5
        const val SCHOOL_READY_BUDGET_MS = 4_000.0
    }
}
