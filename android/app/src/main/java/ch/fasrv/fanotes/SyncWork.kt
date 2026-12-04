package ch.fasrv.fanotes

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequest
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Background sync while the app is closed: a periodic WorkManager job with a network constraint, not an always-on
 * foreground service (Play's foreground-service policy accepts dataSync only for a transfer the user started, and
 * Android 15 limits it to six hours a day). WorkManager keeps the job across reboots; it is scheduled while the
 * user is signed in and cancelled at sign-out (and by the job itself when it finds no session).
 */
object SyncWork {
    const val PERIODIC = "fanotes-sync-periodic"

    /** The shortest period WorkManager allows. */
    const val PERIOD_MINUTES = 15L

    fun schedule(context: Context) {
        val request = PeriodicWorkRequestBuilder<SyncWorker>(PERIOD_MINUTES, TimeUnit.MINUTES)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .build()
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request)
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        WorkManager.getInstance(context).cancelUniqueWork(CONTINUE)
    }

    /** One job soon (with a network) for a chunked upload that is not finished yet. */
    const val CONTINUE = "fanotes-sync-continue"

    fun continueRequest(): OneTimeWorkRequest = OneTimeWorkRequestBuilder<SyncWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()

    /**
     * A large upload goes on in the background: the app left the screen (or a job ended) with a chunked upload not
     * finished, so a job follows at once instead of in up to 15 minutes. Each job sends what it can within Android's
     * limits; the upload resumes from the server's offset in the next one.
     */
    fun continueSoon(context: Context) {
        WorkManager.getInstance(context).enqueueUniqueWork(CONTINUE, ExistingWorkPolicy.APPEND_OR_REPLACE, continueRequest())
    }
}

/**
 * One sync cycle for a process that may have been started just for this job (no ViewModel, so nothing started the
 * engine yet). The engine's own safety rules apply unchanged: this only asks it to run a cycle it would run anyway.
 */
class SyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val app = applicationContext as FaNotesApplication
        val engine = app.graph.engine
        return try {
            if (!engine.startIfNeeded()) {
                // Signed out (or the session ended): nothing to keep alive.
                SyncWork.cancel(applicationContext)
                return Result.success()
            }
            val progress = engine.uploadProgress()
            engine.syncNow("background")
            // The engine arms a one-minute timer after a cycle. Without a visible app that would keep a cached
            // process busy until the system kills it, so the job stops it again; the next job (or the app) restarts it.
            if (!app.appVisible) {
                engine.pauseAutomaticSync()
                // Another job only when this one moved an unfinished upload on (never a chain of jobs that send nothing).
                if (engine.continueUploadsAfter(progress)) SyncWork.continueSoon(applicationContext)
            }
            Result.success()
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
