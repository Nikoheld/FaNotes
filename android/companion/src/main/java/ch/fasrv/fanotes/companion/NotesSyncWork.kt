package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.BackgroundMode
import android.content.Context
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ListenableWorker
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

    /**
     * Hours between two runs. It was 15 minutes: up to 96 wake-ups a day, nearly all with nothing to do. This job only keeps
     * the notes fresh for opening them without a network: opening the app syncs at once, and edits and added files go up
     * right away when the app is left ([syncSoon]).
     */
    fun periodHours(mode: BackgroundMode): Long = if (mode == BackgroundMode.SAVER) 12L else 4L

    /** The flex window lets the system run it together with other jobs, so it seldom needs a wake-up of its own. */
    fun request(mode: BackgroundMode = BackgroundMode.NORMAL): PeriodicWorkRequest =
        PeriodicWorkRequestBuilder<NotesSyncWorker>(periodHours(mode), TimeUnit.HOURS, periodHours(mode) / 2, TimeUnit.HOURS)
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).setRequiresBatteryNotLow(true).build())
            .build()

    private const val ARMED_HOURS_PREF = "notes-sync-hours"

    /** KEEP leaves a running schedule alone; UPDATE applies a new period (also to the 15-minute job of an older version). */
    fun schedule(context: Context) {
        val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        val mode = backgroundMode(context)
        val changed = prefs.getLong(ARMED_HOURS_PREF, 0L) != periodHours(mode)
        WorkManager.getInstance(context).enqueueUniquePeriodicWork(PERIODIC, if (changed) ExistingPeriodicWorkPolicy.UPDATE else ExistingPeriodicWorkPolicy.KEEP, request(mode))
        if (changed) prefs.edit().putLong(ARMED_HOURS_PREF, periodHours(mode)).apply()
    }

    fun cancel(context: Context) {
        context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().remove(ARMED_HOURS_PREF).apply()
        WorkManager.getInstance(context).cancelUniqueWork(PERIODIC)
        WorkManager.getInstance(context).cancelUniqueWork(CONTINUE)
        WorkManager.getInstance(context).cancelUniqueWork(UPLOAD_NOW)
    }

    /** The job for files the user just added, and for any other unsynced change when the app is left. */
    const val UPLOAD_NOW = "kanti-notes-upload-now"

    /** After this many failed attempts in a row the job gives up; the periodic job and the next opening go on. */
    const val UPLOAD_MAX_ATTEMPTS = 6

    /**
     * Expedited from Android 12 (JobScheduler's expedited jobs: run at once, also from the background and in Doze, a few
     * minutes each, limited by a quota; out of quota the work runs as an ordinary job). Android 10 and 11 would need a
     * foreground service with a notification for expedited work, so there it is an ordinary job with a network
     * constraint (the same choice as enqueuePushSync). A user-initiated data transfer job (Android 14 and later) was not
     * chosen: WorkManager does not offer it, it exists only from API 34 (minSdk is 29, so a second path would be needed
     * for 29 to 33), it needs a notification the whole time, and it may be started only while the app is visible.
     */
    fun uploadRequest(sdk: Int = android.os.Build.VERSION.SDK_INT): androidx.work.OneTimeWorkRequest {
        val builder = androidx.work.OneTimeWorkRequestBuilder<NotesUploadWorker>()
            .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
            .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
        if (sdk >= 31) builder.setExpedited(androidx.work.OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
        return builder.build()
    }

    /**
     * One cycle soon, surviving the app being left or its process killed (WorkManager keeps the request on disk).
     * REPLACE: a newer request cancels a waiting or running job of its own kind, so a second batch added right after
     * the first always has a job that starts after it (a running job's cycle is not cut short: the engine's cycle runs
     * on its own thread and a second request only queues behind it, see [SyncJobHost.cycle]).
     */
    fun syncSoon(context: Context) {
        WorkManager.getInstance(context).enqueueUniqueWork(UPLOAD_NOW, androidx.work.ExistingWorkPolicy.REPLACE, uploadRequest())
    }

    /** Tests replace the engine behind the jobs. */
    @Volatile internal var hostOverride: ((Context) -> SyncJobHost)? = null

    internal fun hostFor(context: Context): SyncJobHost =
        hostOverride?.invoke(context) ?: GraphSyncJobHost((context as CompanionApplication).graph)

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

/** What a sync job needs from the app; the real one is [GraphSyncJobHost]. */
internal interface SyncJobHost {
    suspend fun awaitBoot()
    val inForeground: Boolean
    fun uploadProgress(): Long
    fun completedCycles(): Long
    fun hasPendingUploads(): Boolean
    fun continueUploadsAfter(mark: Long): Boolean
    fun pauseAutomaticSync()

    /**
     * One sync cycle; false when signed out. Never runs beside another cycle: the engine takes its cycle lock, and a
     * request that arrives during a cycle waits for it and makes it run once more (so what was added meanwhile goes up).
     */
    suspend fun cycle(waitForDownloads: Boolean): Boolean
}

internal class GraphSyncJobHost(private val graph: CompanionGraph) : SyncJobHost {
    override suspend fun awaitBoot() = graph.awaitBoot()
    override val inForeground: Boolean get() = graph.inForeground
    override fun uploadProgress() = graph.engine.uploadProgress()
    override fun completedCycles() = graph.engine.completedCycles()
    override fun hasPendingUploads() = graph.engine.hasPendingUploads()
    override fun continueUploadsAfter(mark: Long) = graph.engine.continueUploadsAfter(mark)
    override fun pauseAutomaticSync() = graph.engine.pauseAutomaticSync()
    override suspend fun cycle(waitForDownloads: Boolean) = graph.backgroundSync(waitForDownloads)
}

/**
 * The work of a sync job. A job that is stopped half way (the system's time limit, a lost network) leaves the vault as
 * a killed process would: the engine saves per file and resumes a chunked upload at the server's offset. WorkManager
 * starts such a job again by itself; a started chunked upload also gets a continuation job at once.
 */
internal suspend fun runSyncJob(
    host: SyncJobHost,
    context: Context,
    attempt: Int,
    waitForDownloads: Boolean,
    retryFailedCycle: Boolean,
): ListenableWorker.Result {
    return try {
        host.awaitBoot()
        val progress = host.uploadProgress()
        val cycles = host.completedCycles()
        if (!host.cycle(waitForDownloads)) {
            NotesSyncWork.cancel(context)
            return ListenableWorker.Result.success()
        }
        // The engine arms a one-minute timer after a cycle; without a visible app it is stopped again.
        if (!host.inForeground) {
            host.pauseAutomaticSync()
            // Another job only when this one moved an unfinished upload on (never a chain of jobs that send nothing).
            if (host.continueUploadsAfter(progress)) NotesSyncWork.continueSoon(context)
        }
        // No cycle ended well (offline, server error): try again with a growing delay, a few times.
        if (retryFailedCycle && host.completedCycles() == cycles && attempt < NotesSyncWork.UPLOAD_MAX_ATTEMPTS) ListenableWorker.Result.retry()
        else ListenableWorker.Result.success()
    } catch (cancelled: kotlinx.coroutines.CancellationException) {
        // Stopped by the system or replaced: a started upload goes on in a later job.
        if (host.hasPendingUploads()) NotesSyncWork.continueSoon(context)
        throw cancelled
    } catch (_: Exception) {
        ListenableWorker.Result.retry()
    }
}

/** One notes sync cycle for a process that may have been started just for this job. The engine's safety rules apply unchanged. */
class NotesSyncWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result =
        runSyncJob(NotesSyncWork.hostFor(applicationContext), applicationContext, runAttemptCount, waitForDownloads = true, retryFailedCycle = false)
}

/**
 * The job behind [NotesSyncWork.syncSoon]: files added in the app and unsynced edits go up now. It does not wait for
 * background downloads (they would only keep the expedited job busy) and it tries again when its cycle failed.
 */
class NotesUploadWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
    override suspend fun doWork(): Result =
        runSyncJob(NotesSyncWork.hostFor(applicationContext), applicationContext, runAttemptCount, waitForDownloads = false, retryFailedCycle = true)
}
