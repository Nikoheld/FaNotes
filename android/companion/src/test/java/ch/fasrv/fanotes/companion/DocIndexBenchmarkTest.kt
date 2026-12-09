package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.Configuration
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/**
 * Synthetic vault: 2,000 notes (200 with a worksheet), 200 text PDFs (8 pages), 5 image-only PDFs (6 pages, fake OCR
 * at 20 ms a page). Times every kind of pass through the real service on JDBC SQLite configured like the phone
 * (WAL, synchronous=NORMAL). Prints the numbers; the assertions are generous (shared CI hosts are slow).
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class DocIndexBenchmarkTest {
    @Test fun passesOnASyntheticVault() = runBlocking {
        val context = ApplicationProvider.getApplicationContext<Context>()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        File(context.noBackupFilesDir, "doc-search").deleteRecursively()
        val dir = Files.createTempDirectory("kanti-bench").toFile()
        val root = File(dir, "vault")
        BenchVault.build(root)
        val host = FakeHost(root)
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
        val wal = System.getenv("BENCH_JOURNAL") != "default"
        fun service() = DocSearchService(context, host, scope, openDb = { if (wal) phoneLikeDb(it) else JdbcIndexDb(it) },
            elapsed = { System.nanoTime() / 1_000_000 }, firstPassDelayMs = 0)
        val numbers = LinkedHashMap<String, Long>()
        suspend fun timed(label: String, block: suspend () -> Unit): Long {
            val opened = host.extractor.opened.get()
            val scans = host.scans.get()
            val t0 = System.nanoTime()
            block()
            val ms = (System.nanoTime() - t0) / 1_000_000
            numbers[label] = ms
            println("doc-index bench AFTER${if (wal) "" else " (default journal)"} $label: $ms ms, opened=${host.extractor.opened.get() - opened}, walks=${host.scans.get() - scans}, ocrPages=${host.extractor.ocrPages.get()}")
            return ms
        }
        var docs = service()
        var newestAt = -1L
        val t0 = System.nanoTime()
        val watch = scope.launch {
            docs.status.collect { if (newestAt < 0 && it.progress.done >= 50) newestAt = (System.nanoTime() - t0) / 1_000_000 }
        }
        val cheap = timed("full build, cheap tier (all text searchable)") { docs.runPass(null, force = true, policy = OcrPolicy.Never) }
        watch.cancel()
        println("doc-index bench AFTER: the 50 most recent documents were searchable after ~$newestAt ms")
        host.power = PowerState(charging = true, batteryLow = false, powerSave = false)
        val ocr = timed("full build, OCR tier (30 scanned pages, charging)") { docs.runBackground(DocIndexWork.KIND_OCR, Long.MAX_VALUE) }
        println("doc-index bench AFTER full build total: ${cheap + ocr} ms")
        val readsBefore = host.textReads.get()
        timed("no change, soft request (nothing reported)") { docs.runPass(null, force = false) }
        val warmOpened = host.extractor.opened.get()
        timed("no change, forced walk (warm process)") { docs.runPass(null, force = true) }
        docs = service()
        timed("no change, forced walk (cold process)") { docs.runPass(null, force = true) }
        assertEquals("no document read on unchanged passes", warmOpened, host.extractor.opened.get())
        assertEquals("no note read for worksheet ids (cached in the index)", readsBefore, host.textReads.get())
        BenchVault.touch(root, "Fach 7/Notiz 1007.md", "Neuer Absatz Photosynthese")
        docs.onVaultChanged(listOf("Fach 7/Notiz 1007.md"))
        timed("one change") { docs.runPass(null, force = false) }
        assertEquals(warmOpened + 1, host.extractor.opened.get())
        assertTrue(docs.search("Photosynthese").isNotEmpty())
        assertEquals("never on the main thread", 0, host.extractor.onMainThread)
        assertEquals(2205, docs.status.value.stats.documents)
        assertEquals(0, docs.status.value.stats.ocrWaiting)
        assertTrue("cheap build ${numbers.values.first()} ms", cheap < 120_000)
        assertTrue(numbers.getValue("no change, soft request (nothing reported)") < 2_000)
        assertTrue(numbers.getValue("one change") < 20_000)
        scope.cancel()
        dir.deleteRecursively()
        Unit
    }
}
