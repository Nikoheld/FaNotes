package ch.fasrv.fanotes

import android.content.Context
import androidx.work.CoroutineWorker
import androidx.work.Constraints
import androidx.work.ExistingPeriodicWorkPolicy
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
            engine.syncNow("background")
            // The engine arms a one-minute timer after a cycle. Without a visible app that would keep a cached
            // process busy until the system kills it, so the job stops it again; the next job (or the app) restarts it.
            if (!app.appVisible) engine.pauseAutomaticSync()
            Result.success()
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
