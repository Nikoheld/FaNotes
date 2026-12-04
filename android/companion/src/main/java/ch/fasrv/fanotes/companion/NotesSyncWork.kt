package ch.fasrv.fanotes.companion

import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.NetworkType
import androidx.work.PeriodicWorkRequest
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import java.util.concurrent.TimeUnit

/**
 * Notes sync while Kanti+ is closed: a periodic WorkManager job with a network constraint, the same as the FaNotes
 * tablet app's (app/SyncWork.kt). Without it a note edited on the desktop reached the phone only when Kanti+ was
 * opened, and a note edited on the phone left it only while the app was open. Scheduled while a FaNotes account is
 * signed in, cancelled at sign-out (and by the job itself when it finds no session).
 */
object NotesSyncWork {
    const val PERIODIC = "kanti-notes-sync"

    /** The shortest period WorkManager allows. */
    const val PERIOD_MINUTES = 15L

    fun request(): PeriodicWorkRequest = PeriodicWorkRequestBuilder<NotesSyncWorker>(PERIOD_MINUTES, TimeUnit.MINUTES)
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()

    fun schedule(context: Context) {
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, ExistingPeriodicWorkPolicy.KEEP, request())
    }

    fun cancel(context: Context) {
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        WorkManager.getInstance(context).cancelUniqueWork(CONTINUE)
    }

    /** One job soon (with a network) for a chunked upload that is not finished yet. */
    const val CONTINUE = "kanti-notes-sync-continue"

    fun continueRequest(): androidx.work.OneTimeWorkRequest = androidx.work.OneTimeWorkRequestBuilder<NotesSyncWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .build()

    /** A large upload goes on in the background (see the tablet's SyncWork.continueSoon). */
    fun continueSoon(context: Context) {
        WorkManager.getInstance(context).enqueueUniqueWork(CONTINUE, androidx.work.ExistingWorkPolicy.APPEND_OR_REPLACE, continueRequest())
    }

    enum class Action { SCHEDULE, CANCEL, NONE }

    /**
     * What a change of the signed-in state does to the job. The session is still loading when the process starts
     * (also when this job started it), which is not a sign-out: only a sign-out seen in this process cancels.
     */
    fun action(signedIn: Boolean, seenSignedIn: Boolean): Action = when {
        signedIn -> Action.SCHEDULE
        seenSignedIn -> Action.CANCEL
        else -> Action.NONE
    }
}

/** One notes sync cycle for a process that may have been started just for this job. The engine's safety rules apply unchanged. */
class NotesSyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result {
        val graph = (applicationContext as CompanionApplication).graph
        return try {
            graph.awaitBoot()
            val engine = graph.engine
            if (!engine.startIfNeeded()) {
                NotesSyncWork.cancel(applicationContext)
                return Result.success()
            }
            val progress = engine.uploadProgress()
            engine.syncNow("background")
            // The engine arms a one-minute timer after a cycle; without a visible app it is stopped again.
            if (!graph.inForeground) {
                engine.pauseAutomaticSync()
                // Another job only when this one moved an unfinished upload on (never a chain of jobs that send nothing).
                if (engine.continueUploadsAfter(progress)) NotesSyncWork.continueSoon(applicationContext)
            }
            Result.success()
        } catch (cancelled: kotlinx.coroutines.CancellationException) {
            throw cancelled
        } catch (_: Exception) {
            Result.retry()
        }
    }
}
