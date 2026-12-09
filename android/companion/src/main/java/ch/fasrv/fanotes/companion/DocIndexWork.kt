package ch.fasrv.fanotes.companion

import android.content.Context
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequest
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit

/**
 * Background work of the document index (see [DocSearchService]):
 *
 * - [CHANGES]: one run after the vault changed while Kanti+ is closed (a sync downloaded or deleted files), delayed by
 *   [CHANGE_DELAY_S] so a burst of changes collapses into one run. Battery and storage not low.
 * - [PERIODIC]: a catch-up every [PERIOD_HOURS] hours that walks the vault even when no change was reported.
 * - [OCR]: text recognition of deferred pages, only while charging (and battery not low).
 *
 * Every run is bounded to [RUN_LIMIT_MS]; with work left (and progress made) the next run is appended right after
 * it instead of a retry backoff loop. No wake locks beyond what WorkManager holds for a running job.
 */
object DocIndexWork {
    /** The name the earlier hand-off job used, so a job enqueued by an older version is replaced, not doubled. */
    const val CHANGES = "kanti-doc-index"
    const val PERIODIC = "kanti-doc-index-periodic"
    const val OCR = "kanti-doc-index-ocr"

    const val KIND = "kind"
    const val KIND_CHANGES = "changes"
    const val KIND_PERIODIC = "periodic"
    const val KIND_OCR = "ocr"

    const val CHANGE_DELAY_S = 90L
    const val PERIOD_HOURS = 12L
    const val RUN_LIMIT_MS = 8 * 60_000L

    private fun cheapConstraints() = Constraints.Builder().setRequiresBatteryNotLow(true).setRequiresStorageNotLow(true).build()

    fun changesRequest(delaySeconds: Long): OneTimeWorkRequest = OneTimeWorkRequestBuilder<DocIndexWorker>()
        .setInitialDelay(delaySeconds, TimeUnit.SECONDS)
        .setConstraints(cheapConstraints())
        .setInputData(workDataOf(KIND to KIND_CHANGES))
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES)
        .build()

    fun periodicRequest(): PeriodicWorkRequest = PeriodicWorkRequestBuilder<DocIndexWorker>(PERIOD_HOURS, TimeUnit.HOURS)
        .setConstraints(cheapConstraints())
        .setInputData(workDataOf(KIND to KIND_PERIODIC))
        .build()

    fun ocrRequest(): OneTimeWorkRequest = OneTimeWorkRequestBuilder<DocIndexWorker>()
        .setConstraints(Constraints.Builder().setRequiresCharging(true).setRequiresBatteryNotLow(true).setRequiresStorageNotLow(true).build())
        .setInputData(workDataOf(KIND to KIND_OCR))
        .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES)
        .build()

    /**
     * A debounced run after a change. APPEND_OR_REPLACE: a change during a running job is not dropped (the new run
     * follows it). The caller enqueues at most one request until that run starts, so a burst stays one run.
     */
    fun changed(context: Context, delaySeconds: Long = CHANGE_DELAY_S) {
        WorkManager.getInstance(context).enqueueUniqueWork(CHANGES, ExistingWorkPolicy.APPEND_OR_REPLACE, changesRequest(delaySeconds))
    }

    /** First build after sign-in: start now (a waiting debounced run is kept). */
    fun startNow(context: Context) {
        WorkManager.getInstance(context).enqueueUniqueWork(CHANGES, ExistingWorkPolicy.KEEP, changesRequest(0))
    }

    fun schedulePeriodic(context: Context) {
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, periodicRequest())
    }

    /** Text recognition waits for the charger. KEEP: one waiting job is enough. */
    fun scheduleOcr(context: Context) {
        WorkManager.getInstance(context).enqueueUniqueWork(OCR, ExistingWorkPolicy.KEEP, ocrRequest())
    }

    /** The follow-up of a run that hit [RUN_LIMIT_MS] with work left: right after it, same constraints. */
    fun continueAfter(context: Context, kind: String) {
        val (name, request) = if (kind == KIND_OCR) OCR to ocrRequest() else CHANGES to changesRequest(0)
        WorkManager.getInstance(context).enqueueUniqueWork(name, ExistingWorkPolicy.APPEND_OR_REPLACE, request)
    }

    /** Pause and sign-out: nothing runs or waits any more. */
    fun cancelAll(context: Context) {
        val manager = WorkManager.getInstance(context)
        manager.cancelUniqueWork(CHANGES)
        manager.cancelUniqueWork(PERIODIC)
        manager.cancelUniqueWork(OCR)
    }
}

/** One bounded index run in the background (any of the [DocIndexWork] jobs). */
class DocIndexWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val graph = (applicationContext as CompanionApplication).graph
        val kind = inputData.getString(DocIndexWork.KIND) ?: DocIndexWork.KIND_CHANGES
        var more = false
        // A cold process has no account until boot finished: an early pass would wipe the index as "signed out".
        val failed = runIndexPassAfterBoot({ graph.awaitBoot() }) {
            more = graph.docSearch.runBackground(kind, android.os.SystemClock.elapsedRealtime() + DocIndexWork.RUN_LIMIT_MS)
            false
        }
        if (failed) return Result.retry()
        if (more) DocIndexWork.continueAfter(applicationContext, kind)
        return Result.success()
    }
}

/** Waits for the app to boot, then runs one pass; true (more work left) when the pass could not run. */
internal suspend fun runIndexPassAfterBoot(awaitBoot: suspend () -> Unit, pass: suspend () -> Boolean): Boolean {
    try { awaitBoot() } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled } catch (_: Exception) { return true }
    return try { pass() } catch (cancelled: kotlinx.coroutines.CancellationException) { throw cancelled } catch (_: Exception) { true }
}
