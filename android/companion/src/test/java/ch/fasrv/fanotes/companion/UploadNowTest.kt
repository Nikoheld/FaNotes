package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.work.Configuration
import androidx.work.ListenableWorker
import androidx.work.NetworkType
import androidx.work.WorkInfo
import androidx.work.WorkManager
import androidx.work.testing.SynchronousExecutor
import androidx.work.testing.WorkManagerTestInitHelper
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import ch.fasrv.fanotes.sync.FileSyncProblem
import ch.fasrv.fanotes.sync.FileSyncStatus
import ch.fasrv.fanotes.sync.FileSyncWait
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.distinctUntilChanged
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.test.TestScope
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.runCurrent
import kotlinx.coroutines.test.runTest
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Files added in Kanti+ reach the server at once and also when the app is left; the rows tell the truth meanwhile. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class UploadNowTest {
    private lateinit var context: Context

    @Before fun setUp() {
        context = ApplicationProvider.getApplicationContext()
        WorkManagerTestInitHelper.initializeTestWorkManager(context, Configuration.Builder().setExecutor(SynchronousExecutor()).build())
    }

    @After fun tearDown() {
        NotesSyncWork.hostOverride = null
    }

    private fun works(name: String) = WorkManager.getInstance(context).getWorkInfosForUniqueWork(name).get()

    // --- the job request -------------------------------------------------------------------------------------------

    @Test fun theUploadJobIsExpeditedNeedsANetworkAndSurvivesInTheWorkDatabase() {
        val spec = NotesSyncWork.uploadRequest().workSpec
        assertEquals(NotesUploadWorker::class.java.name, spec.workerClassName)
        assertEquals(NetworkType.CONNECTED, spec.constraints.requiredNetworkType)
        assertTrue("expedited from Android 12", spec.expedited)
        NotesSyncWork.syncSoon(context)
        assertEquals(listOf(WorkInfo.State.ENQUEUED), works(NotesSyncWork.UPLOAD_NOW).map { it.state })
    }

    @Test
    fun androidTenAndElevenGetAnOrdinaryJobBecauseExpeditedWorkWouldNeedAForegroundService() {
        assertFalse(NotesSyncWork.uploadRequest(sdk = 30).workSpec.expedited)
        assertTrue(NotesSyncWork.uploadRequest(sdk = 31).workSpec.expedited)
    }

    @Test fun twoBatchesQuicklyAfterEachOtherLeaveOneWaitingJobThatStartsAfterTheSecond() {
        NotesSyncWork.syncSoon(context)
        NotesSyncWork.syncSoon(context)
        val states = works(NotesSyncWork.UPLOAD_NOW).map { it.state }
        assertEquals("the first job is replaced, the second waits", 1, states.count { it == WorkInfo.State.ENQUEUED })
        assertTrue(states.none { it == WorkInfo.State.RUNNING })
    }

    @Test fun signingOutCancelsTheUploadJobToo() {
        NotesSyncWork.syncSoon(context)
        NotesSyncWork.continueSoon(context)
        NotesSyncWork.cancel(context)
        assertTrue(works(NotesSyncWork.UPLOAD_NOW).all { it.state == WorkInfo.State.CANCELLED })
        assertTrue(works(NotesSyncWork.CONTINUE).all { it.state == WorkInfo.State.CANCELLED })
    }

    // --- what a job does ------------------------------------------------------------------------------------------

    private class FakeHost : SyncJobHost {
        var signedIn = true
        override var inForeground = false
        var progress = 0L
        var ok = 0L
        var pending = false
        var cycleWorks = true
        var cycles = 0
        var paused = 0
        val waits = mutableListOf<Boolean>()
        var inCycle: suspend () -> Unit = {}
        override suspend fun awaitBoot() {}
        override fun uploadProgress() = progress
        override fun completedCycles() = ok
        override fun hasPendingUploads() = pending
        override fun continueUploadsAfter(mark: Long) = pending && progress != mark
        override fun pauseAutomaticSync() { paused += 1 }
        override suspend fun cycle(waitForDownloads: Boolean): Boolean {
            if (!signedIn) return false
            cycles += 1
            waits += waitForDownloads
            inCycle()
            if (cycleWorks) ok += 1
            return true
        }
    }

    private fun run(host: FakeHost, attempt: Int = 0, upload: Boolean = true) = runBlocking {
        runSyncJob(host, context, attempt, waitForDownloads = !upload, retryFailedCycle = upload)
    }

    @Test fun aFileAddedAndTheAppLeftAtOnceIsUploadedByTheJobWithoutWaitingForDownloads() {
        val host = FakeHost()
        assertEquals(ListenableWorker.Result.success(), run(host))
        assertEquals(1, host.cycles)
        assertEquals(listOf(false), host.waits)
        assertEquals("the one-minute timer is stopped again without a visible app", 1, host.paused)
    }

    @Test fun aProcessKilledBeforeTheUploadStillRunsTheJobBecauseItDoesNotAskTheEnginesMemory() {
        // A fresh process knows nothing of the change (the engine's counters start at zero); the persisted job runs anyway.
        val host = FakeHost().also { it.progress = 0; it.pending = false }
        NotesSyncWork.syncSoon(context)
        assertEquals(ListenableWorker.Result.success(), run(host))
        assertEquals(1, host.cycles)
    }

    @Test fun offlineTheJobTriesAgainWithBackoffAndOnlineItSucceeds() {
        val host = FakeHost().also { it.cycleWorks = false }
        assertEquals(ListenableWorker.Result.retry(), run(host, attempt = 0))
        assertEquals(ListenableWorker.Result.retry(), run(host, attempt = NotesSyncWork.UPLOAD_MAX_ATTEMPTS - 1))
        host.cycleWorks = true
        assertEquals(ListenableWorker.Result.success(), run(host, attempt = 2))
        assertEquals("a job that keeps failing gives up; the periodic job goes on", ListenableWorker.Result.success(), run(FakeHost().also { it.cycleWorks = false }, attempt = NotesSyncWork.UPLOAD_MAX_ATTEMPTS))
    }

    @Test fun theNormalPeriodicJobDoesNotRetryAFailedCycleItself() {
        assertEquals(ListenableWorker.Result.success(), run(FakeHost().also { it.cycleWorks = false }, upload = false))
    }

    @Test fun aLargeFileThatMovedOnGetsAContinuationJobAndAStalledOneDoesNot() {
        val moving = FakeHost().also { host ->
            host.pending = true
            host.inCycle = { host.progress += 3 }
        }
        run(moving)
        assertEquals(listOf(WorkInfo.State.ENQUEUED), works(NotesSyncWork.CONTINUE).map { it.state })
        NotesSyncWork.cancel(context)

        val stalled = FakeHost().also { it.pending = true }
        run(stalled)
        assertTrue("no chain of jobs that send nothing", works(NotesSyncWork.CONTINUE).none { it.state == WorkInfo.State.ENQUEUED })
    }

    @Test fun aJobStoppedHalfWayHandsAStartedUploadToAContinuationAndRethrows() = runBlocking {
        val host = FakeHost().also { it.pending = true }
        val started = CompletableDeferred<Unit>()
        host.inCycle = { started.complete(Unit); delay(60_000) }
        val job = launch(Dispatchers.Default) { runSyncJob(host, context, 0, waitForDownloads = false, retryFailedCycle = true) }
        started.await()
        job.cancel(CancellationException("the system stopped the job"))
        job.join()
        assertEquals(listOf(WorkInfo.State.ENQUEUED), works(NotesSyncWork.CONTINUE).map { it.state })
    }

    @Test fun aJobStoppedBeforeAnyChunkedUploadStartedLeavesTheRestToWorkManagersOwnRestart() = runBlocking {
        val host = FakeHost()
        val started = CompletableDeferred<Unit>()
        host.inCycle = { started.complete(Unit); delay(60_000) }
        val job = launch(Dispatchers.Default) { runSyncJob(host, context, 0, waitForDownloads = false, retryFailedCycle = true) }
        started.await()
        job.cancel()
        job.join()
        assertTrue(works(NotesSyncWork.CONTINUE).isEmpty())
    }

    @Test fun signedOutTheJobEndsAndCancelsTheJobsInsteadOfRetrying() {
        NotesSyncWork.schedule(context)
        NotesSyncWork.syncSoon(context)
        val host = FakeHost().also { it.signedIn = false }
        assertEquals(ListenableWorker.Result.success(), run(host))
        assertEquals(0, host.cycles)
        assertTrue(works(NotesSyncWork.PERIODIC).all { it.state == WorkInfo.State.CANCELLED })
        assertTrue(works(NotesSyncWork.UPLOAD_NOW).all { it.state == WorkInfo.State.CANCELLED })
    }

    @Test fun inTheForegroundTheJobLeavesTheAppsTimerAlone() {
        val host = FakeHost().also { it.inForeground = true }
        run(host)
        assertEquals(0, host.paused)
    }

    // --- what the row says -----------------------------------------------------------------------------------------

    private val waiting = FileSyncStatus.Waiting(FileSyncWait.QUEUED)

    /** The engine's flow, played by hand: [engine] holds the status of every path; a collector sees each change. */
    private class FakeEngine {
        val engine = MutableStateFlow<Map<String, FileSyncStatus>>(emptyMap())
        var subscriptions = 0
        fun statuses(set: Set<String>): Flow<Map<String, FileSyncStatus>> {
            subscriptions += 1
            return engine.map { all -> set.associateWith { all[it] ?: FileSyncStatus.Failed(FileSyncProblem.MISSING, "gone") } }
        }
    }

    private fun TestScope.watch(fake: FakeEngine, saved: MutableList<Set<String>> = mutableListOf(), initial: Set<String> = emptySet(), retries: IntArray = IntArray(1)) =
        UploadWatch(fake::statuses, backgroundScope, initial, { saved += it }, doneShownMs = 8_000, onRetry = { retries[0] += 1 })

    @Test fun theWatchFollowsAFileFromWaitingToUploadedAndThenLetsGo() = runTest {
        val fake = FakeEngine().also { it.engine.value = mapOf("Skript.docx" to waiting) }
        val saved = mutableListOf<Set<String>>()
        val watch = watch(fake, saved)
        watch.add(listOf("Skript.docx"))
        runCurrent()
        assertEquals(waiting, watch.states.value["Skript.docx"])
        fake.engine.value = mapOf("Skript.docx" to FileSyncStatus.Uploading(40, 100))
        runCurrent()
        assertEquals(0.4f, (watch.states.value["Skript.docx"] as FileSyncStatus.Uploading).fraction)
        fake.engine.value = mapOf("Skript.docx" to FileSyncStatus.Done(3))
        runCurrent()
        assertEquals(FileSyncStatus.Done(3), watch.states.value["Skript.docx"])
        advanceTimeBy(7_900); runCurrent()
        assertEquals("still shown", FileSyncStatus.Done(3), watch.states.value["Skript.docx"])
        advanceTimeBy(200); runCurrent()
        assertTrue("uploaded leaves after 8 s", watch.states.value.isEmpty())
        assertEquals(emptySet<String>(), saved.last())
        assertTrue(saved.any { "Skript.docx" in it })
    }

    @Test fun uploadedLeavesTheRowEvenWhenTheEngineNeverReportsAgain() = runTest {
        // The engine's flow emitted "done" once and stays quiet: the 8 s are the watch's own timer, not a poll.
        val fake = FakeEngine().also { it.engine.value = mapOf("A.docx" to FileSyncStatus.Done(1)) }
        val watch = watch(fake)
        watch.add(listOf("A.docx"))
        runCurrent()
        assertEquals(1, watch.states.value.size)
        advanceTimeBy(8_001); runCurrent()
        assertTrue(watch.states.value.isEmpty())
    }

    @Test fun aFileThatIsAddedAgainAfterItsRowWentGetsAFreshTimer() = runTest {
        val fake = FakeEngine().also { it.engine.value = mapOf("A.docx" to FileSyncStatus.Done(1)) }
        val watch = watch(fake)
        watch.add(listOf("A.docx")); runCurrent()
        advanceTimeBy(8_001); runCurrent()
        assertTrue(watch.states.value.isEmpty())
        fake.engine.value = mapOf("A.docx" to FileSyncStatus.Done(2))
        watch.add(listOf("A.docx")); runCurrent()
        assertEquals(1, watch.states.value.size)
        advanceTimeBy(8_001); runCurrent()
        assertTrue(watch.states.value.isEmpty())
    }

    @Test fun aFailedFileStaysWithItsReasonAndRetryReachesTheApp() = runTest {
        val failed = FileSyncStatus.Failed(FileSyncProblem.TOO_LARGE, "zu gross")
        val fake = FakeEngine().also { it.engine.value = mapOf("Gross.docx" to failed) }
        val retries = IntArray(1)
        val watch = watch(fake, retries = retries)
        watch.add(listOf("Gross.docx")); runCurrent()
        advanceTimeBy(10 * 60_000L); runCurrent()
        assertEquals(failed, watch.states.value["Gross.docx"])
        watch.retry()
        assertEquals(1, retries[0])
    }

    @Test fun offlineIsShownAsWaitingAndGoesOnByItselfWhenTheNetworkIsBack() = runTest {
        val offline = FileSyncStatus.Waiting(FileSyncWait.OFFLINE)
        val fake = FakeEngine().also { it.engine.value = mapOf("A.docx" to offline) }
        val watch = watch(fake)
        watch.add(listOf("A.docx")); runCurrent()
        assertEquals(offline, watch.states.value["A.docx"])
        fake.engine.value = mapOf("A.docx" to FileSyncStatus.Uploading(1, 10)); runCurrent()
        fake.engine.value = mapOf("A.docx" to FileSyncStatus.Done(1)); runCurrent()
        assertTrue(watch.states.value["A.docx"] is FileSyncStatus.Done)
    }

    @Test fun aWatchRestoredAfterARestartShowsTheFilesThatWereStillOnTheirWay() = runTest {
        val fake = FakeEngine().also { it.engine.value = mapOf("A.docx" to waiting) }
        val watch = watch(fake, initial = setOf("A.docx"))
        runCurrent()
        assertEquals(waiting, watch.states.value["A.docx"])
    }

    @Test fun aFileRemovedOrRenamedWhileWatchedLeavesTheListAndTheSavedPaths() = runTest {
        val fake = FakeEngine().also { it.engine.value = mapOf("Alt.docx" to waiting, "Bleibt.docx" to waiting) }
        val saved = mutableListOf<Set<String>>()
        val watch = watch(fake, saved)
        watch.add(listOf("Alt.docx", "Bleibt.docx")); runCurrent()
        assertEquals(2, watch.states.value.size)
        // Renamed: the old path is gone for the engine (MISSING), the new one is not watched.
        fake.engine.value = mapOf("Neu.docx" to waiting, "Bleibt.docx" to waiting); runCurrent()
        assertEquals(setOf("Bleibt.docx"), watch.states.value.keys)
        assertEquals(setOf("Bleibt.docx"), saved.last())
    }

    @Test fun signOutOrAnotherAccountClearsEveryWatchedPathAndWhatWasSaved() = runTest {
        val fake = FakeEngine().also { it.engine.value = mapOf("A.docx" to waiting) }
        val saved = mutableListOf<Set<String>>()
        val watch = watch(fake, saved)
        watch.add(listOf("A.docx")); runCurrent()
        watch.clear(); runCurrent()
        assertTrue(watch.states.value.isEmpty())
        assertEquals(emptySet<String>(), saved.last())
        fake.engine.value = mapOf("A.docx" to FileSyncStatus.Uploading(1, 2)); runCurrent()
        assertTrue("a late report of the old account's file does not bring it back", watch.states.value.isEmpty())
    }

    @Test fun aProgressStepOfOneFileDoesNotChangeTheOtherRowsFlow() = runTest {
        val fake = FakeEngine().also { it.engine.value = mapOf("A.docx" to FileSyncStatus.Uploading(1, 100), "B.docx" to waiting) }
        val watch = watch(fake)
        watch.add(listOf("A.docx", "B.docx")); runCurrent()
        val seenByB = mutableListOf<FileSyncStatus?>()
        backgroundScope.launch { watch.states.map { it["B.docx"] }.distinctUntilChanged().collect { seenByB += it } }
        runCurrent()
        for (sent in 2L..50L) { fake.engine.value = mapOf("A.docx" to FileSyncStatus.Uploading(sent, 100), "B.docx" to waiting); runCurrent() }
        assertEquals("row B recomposes once, not per step of A", listOf<FileSyncStatus?>(waiting), seenByB)
    }
}
