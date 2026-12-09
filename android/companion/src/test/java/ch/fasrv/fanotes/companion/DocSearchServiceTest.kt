package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.Configuration
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files
import java.util.concurrent.TimeUnit

/** The service's triggers, WorkManager jobs, power rules and account safety, with a synthetic vault. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class DocSearchServiceTest {
    private lateinit var context: Context
    private lateinit var dir: File
    private lateinit var host: FakeHost
    private lateinit var scope: CoroutineScope
    private val dbs = mutableListOf<CountingDb>()

    @Before fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
        context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().clear().commit()
        File(context.noBackupFilesDir, "doc-search").deleteRecursively()
        dir = Files.createTempDirectory("kanti-service").toFile()
        BenchVault.build(File(dir, "vault"), notes = 60, pdfs = 6, scans = 2)
        host = FakeHost(File(dir, "vault"))
        scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    }

    @After fun tearDown() { scope.cancel(); dir.deleteRecursively() }

    private fun service() = DocSearchService(context, host, scope, openDb = { file -> CountingDb(phoneLikeDb(file)).also { dbs += it } },
        elapsed = { System.nanoTime() / 1_000_000 }, firstPassDelayMs = 0)

    private fun work(name: String): List<WorkInfo> = WorkManager.getInstance(context).getWorkInfosForUniqueWork(name).get()
    private fun live(name: String) = work(name).filter { !it.state.isFinished }

    @Test fun aBackgroundSyncChangeSchedulesOneDebouncedRun() {
        val docs = service()
        repeat(12) { docs.onVaultChanged(listOf("Fach 1/Notiz $it.md")) }
        val runs = live(DocIndexWork.CHANGES)
        assertEquals("a burst collapses into one run", 1, runs.size)
        assertEquals(WorkInfo.State.ENQUEUED, runs.single().state)
        assertEquals(TimeUnit.SECONDS.toMillis(DocIndexWork.CHANGE_DELAY_S), runs.single().initialDelayMillis)
        assertTrue(runs.single().constraints.requiresBatteryNotLow())
        assertTrue(runs.single().constraints.requiresStorageNotLow())
    }

    @Test fun changesThatCannotAffectTheIndexScheduleNothing() {
        val docs = service()
        docs.onVaultChanged(listOf(".fanotes/stats/phone.json", "Bilder/a.jpg"))
        assertTrue(live(DocIndexWork.CHANGES).isEmpty())
    }

    @Test fun aChangeWhileARunIsGoingIsNotLost() = runBlocking {
        val docs = service()
        docs.onVaultChanged(listOf("A.md"))
        assertEquals(1, live(DocIndexWork.CHANGES).size)
        // The run starts (the pending flag clears); a change during it asks for one follow-up run.
        docs.runBackground(DocIndexWork.KIND_CHANGES, Long.MAX_VALUE)
        docs.onVaultChanged(listOf("B.md"))
        docs.onVaultChanged(listOf("C.md"))
        assertEquals(2, live(DocIndexWork.CHANGES).size)
    }

    @Test fun signInRegistersThePeriodicCatchUpOnceAndStartsTheFirstBuild() {
        val docs = service()
        docs.onAccount(signedIn = true, seenSignedIn = false)
        docs.onAccount(signedIn = true, seenSignedIn = true)
        val periodic = live(DocIndexWork.PERIODIC)
        assertEquals(1, periodic.size)
        assertEquals(TimeUnit.HOURS.toMillis(DocIndexWork.PERIOD_HOURS), periodic.single().periodicityInfo!!.repeatIntervalMillis)
        assertTrue(periodic.single().constraints.requiresBatteryNotLow())
        val first = live(DocIndexWork.CHANGES)
        assertEquals("first build without opening the search page", 1, first.size)
        assertEquals(0L, first.single().initialDelayMillis)
        docs.onAccount(signedIn = false, seenSignedIn = true)
        assertTrue(live(DocIndexWork.PERIODIC).isEmpty())
        assertTrue(live(DocIndexWork.CHANGES).isEmpty())
    }

    @Test fun ocrWaitsForTheChargerAndRunsThen() = runBlocking {
        val docs = service()
        host.power = PowerState(charging = false, batteryLow = false, powerSave = false)
        docs.runBackground(DocIndexWork.KIND_CHANGES, Long.MAX_VALUE)
        assertEquals("not charging: no text recognition", 0, host.extractor.ocrPages.get())
        assertEquals(12, docs.status.value.stats.ocrWaiting)
        assertTrue("notes are searchable already", docs.search("Marke7").isNotEmpty())
        val ocr = live(DocIndexWork.OCR)
        assertEquals(1, ocr.size)
        assertTrue(ocr.single().constraints.requiresCharging())
        assertTrue(ocr.single().constraints.requiresBatteryNotLow())

        host.power = PowerState(charging = true, batteryLow = false, powerSave = true)
        docs.runBackground(DocIndexWork.KIND_OCR, Long.MAX_VALUE)
        assertEquals("never with battery saver on", 0, host.extractor.ocrPages.get())

        host.power = PowerState(charging = true, batteryLow = false, powerSave = false)
        val more = docs.runBackground(DocIndexWork.KIND_OCR, Long.MAX_VALUE)
        assertFalse(more)
        assertEquals(12, host.extractor.ocrPages.get())
        assertEquals(0, docs.status.value.stats.ocrWaiting)
        assertTrue(docs.search("Fotosynthese3").isNotEmpty())
    }

    @Test fun inTheAppOcrRunsOnlyWhileTheSearchPageIsOpen() = runBlocking {
        val docs = service()
        host.inForeground = true
        host.power = PowerState(charging = true, batteryLow = false, powerSave = false)
        docs.runPass(null, force = true, policy = OcrPolicy.PageOpen)
        assertEquals("charging alone does not start OCR in the app", 0, host.extractor.ocrPages.get())
        docs.setPageOpen(true)
        docs.runPass(null, force = false, policy = OcrPolicy.PageOpen)
        assertEquals(12, host.extractor.ocrPages.get())
        docs.setPageOpen(false)
    }

    @Test fun anUnchangedVaultIsNotWalkedAgain() = runBlocking {
        val docs = service()
        docs.runPass(null, force = true)
        val scans = host.scans.get()
        val opened = host.extractor.opened.get()
        val writes = dbs.last().writes.get()
        docs.runPass(null, force = false)
        assertEquals("no walk without a change", scans, host.scans.get())
        BenchVault.touch(host.root, "Fach 3/Notiz 3.md", "Ergänzung Thermodynamik")
        docs.onVaultChanged(listOf("Fach 3/Notiz 3.md"))
        docs.runPass(null, force = false)
        assertEquals(scans + 1, host.scans.get())
        assertEquals("only the edited note is read", opened + 1, host.extractor.opened.get())
        assertTrue(writes < dbs.last().writes.get())
        assertTrue(docs.search("Thermodynamik").isNotEmpty())
    }

    @Test fun pausingCancelsEveryJobAndStopsScheduling() = runBlocking {
        val docs = service()
        docs.onAccount(signedIn = true, seenSignedIn = false)
        DocIndexWork.scheduleOcr(context)
        docs.setPaused(true)
        assertTrue(live(DocIndexWork.CHANGES).isEmpty())
        assertTrue(live(DocIndexWork.PERIODIC).isEmpty())
        assertTrue(live(DocIndexWork.OCR).isEmpty())
        docs.onVaultChanged(listOf("A.md"))
        assertTrue("no run while paused", live(DocIndexWork.CHANGES).isEmpty())
        assertFalse(docs.runBackground(DocIndexWork.KIND_PERIODIC, Long.MAX_VALUE))
        assertEquals("a worker started before the pause reads nothing", 0, host.extractor.opened.get())
        docs.setPaused(false)
        assertEquals(1, live(DocIndexWork.PERIODIC).size)
    }

    @Test fun signOutDuringARunWipesAndNothingIsWrittenAfterwards() = runBlocking {
        val docs = service()
        host.extractor.holdAt = "Fach 5/Notiz 5.md"
        val run = async(Dispatchers.IO) { docs.runBackground(DocIndexWork.KIND_CHANGES, Long.MAX_VALUE) }
        assertTrue(host.extractor.reached.await(20, TimeUnit.SECONDS))
        // Sign-out as CompanionModel.logout does it: the account goes, then the index is forgotten.
        host.account = null
        docs.forgetAll()
        assertTrue("search answers nothing at once", docs.search("Marke7").isEmpty())
        host.extractor.release.countDown()
        assertFalse(run.await())
        val deadline = System.currentTimeMillis() + 10_000
        while (File(context.noBackupFilesDir, "doc-search").listFiles()?.isNotEmpty() == true && System.currentTimeMillis() < deadline) Thread.sleep(20)
        assertTrue("index files deleted", File(context.noBackupFilesDir, "doc-search").listFiles().isNullOrEmpty())
        assertTrue(dbs.single().closed)
        assertEquals("no write after the wipe", 0, dbs.single().usedAfterClose)
        val opened = host.extractor.opened.get()
        assertFalse(docs.runBackground(DocIndexWork.KIND_PERIODIC, Long.MAX_VALUE))
        assertEquals("no account: nothing read", opened, host.extractor.opened.get())
        assertTrue(File(context.noBackupFilesDir, "doc-search").listFiles().isNullOrEmpty())
        assertFalse(docs.status.value.ready)
    }

    @Test fun anotherAccountNeverSeesTheFirstAccountsIndex() = runBlocking {
        val docs = service()
        docs.runPass(null)
        assertTrue(docs.search("Marke7").isNotEmpty())
        host.account = "account-b"
        assertTrue("another account's index is never answered", docs.search("Marke7").isEmpty())
        docs.runPass(null)
        assertEquals("only the new account's file is left", 1, File(context.noBackupFilesDir, "doc-search").listFiles()!!.count { it.name.endsWith(".db") })
    }

    @Test fun searchAnswersFromAPartialIndexWhileAPassRuns() = runBlocking {
        val docs = service()
        docs.runPass(null)
        File(host.root, "Neu").mkdirs()
        File(host.root, "Neu/Blockiert.md").writeText("# Blockiert\n\nInhalt über Vulkanismus.")
        host.extractor.holdAt = "Neu/Blockiert.md"
        docs.onVaultChanged(listOf("Neu/Blockiert.md"))
        val pass = async(Dispatchers.IO) { docs.runPass(null, force = false) }
        assertTrue(host.extractor.reached.await(20, TimeUnit.SECONDS))
        val started = System.nanoTime()
        val hits = docs.search("Marke7")
        val ms = (System.nanoTime() - started) / 1_000_000
        host.extractor.release.countDown()
        pass.await()
        assertTrue(hits.isNotEmpty())
        assertTrue("search did not wait for the pass ($ms ms)", ms < 5_000)
        assertTrue(docs.search("Vulkanismus").isNotEmpty())
    }

    @Test fun aDamagedIndexIsRebuilt() = runBlocking {
        val docs = service()
        docs.runPass(null)
        val file = File(context.noBackupFilesDir, "doc-search").listFiles()!!.first { it.name.endsWith(".db") }
        docs.forgetAll()
        val deadline = System.currentTimeMillis() + 10_000
        while (File(context.noBackupFilesDir, "doc-search").listFiles()?.isNotEmpty() == true && System.currentTimeMillis() < deadline) Thread.sleep(20)
        file.parentFile!!.mkdirs()
        file.writeText("this is not a database")
        val again = service()
        again.runPass(null)
        assertTrue(again.search("Marke7").isNotEmpty())
    }
}
