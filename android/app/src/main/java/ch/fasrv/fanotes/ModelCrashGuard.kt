package ch.fasrv.fanotes

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Process
import android.provider.Settings
import java.io.File
import java.io.FileOutputStream
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

/**
 * Native code of the line model that crashes takes the whole app with it, and nothing in the app can catch that. The model
 * also starts by itself soon after the app, so such a crash would come back at every start. A mark on the disk stands
 * while the native code works ([working], [rested]); a start that finds one looks up how that process ended.
 *
 * After [LIMIT] native deaths with the same app version and model file ([key]) nothing starts the model by itself any
 * more ([stopped]). What the user asks for still runs, and [tryAgain] gives the automatic reading one more try.
 */
class ModelCrashGuard(
    private val directory: File,
    private val key: () -> String,
    private val system: ProcessEnds,
    /** Deaths so far, and whether the automatic reading is off now. */
    private val onCrash: (Int, Boolean) -> Unit = { _, _ -> },
) {
    /** What Android knows about processes and starts of the device. */
    interface ProcessEnds {
        val pid: Int
        /** Which start of the device this is; null when unknown. */
        val boot: Int?
        /**
         * How the process [pid], alive at [since] (ms), ended; null when the system does not say (Android 10, or no entry).
         * Numbers of processes come back after a restart of the device: an older entry is about another process.
         */
        fun endOf(pid: Int, since: Long): End?
    }

    enum class End { NATIVE_CRASH, OTHER }

    private val mark = File(directory, "running")
    private val state = File(directory, "crashes")
    private var looked = false
    private var marked = false
    private var onScreen = false
    private val _stopped = MutableStateFlow(false)
    /** Nothing may start the model by itself. True only after [look]. */
    val stopped: StateFlow<Boolean> = _stopped

    /** Counts the mark an ended process left. Reads the disk; every other call comes through here first. */
    @Synchronized
    fun look() {
        if (looked) return
        looked = true
        val key = key()
        var (count, last) = readState(key)
        val left = runCatching { mark.readLines() }.getOrNull()
        if (left != null) {
            // A mark counts once, also when the app ended before the mark was deleted.
            val name = left.take(2).joinToString(" ")
            if (left.getOrNull(4) == key && name != last && diedInside(left)) {
                count += 1
                writeState(key, count, name)
                runCatching { onCrash(count, count >= LIMIT) }
            }
            mark.delete()
        }
        _stopped.value = count >= LIMIT
    }

    /** [stopped] once the mark of an ended process was looked at. */
    suspend fun stoppedNow(): Boolean {
        withContext(Dispatchers.IO) { look() }
        return stopped.value
    }

    /** Returns when the model may start by itself: at once, or after the user asked for another try. */
    suspend fun awaitAllowed() {
        if (stoppedNow()) stopped.first { !it }
    }

    /**
     * Only a native crash counts. Where the system does not say how the process ended: only when the app was on the screen and
     * the device has not started again since. The system ends an app in the background, swiping it away takes it off the
     * screen first, and an update changes [key].
     */
    private fun diedInside(left: List<String>): Boolean {
        val pid = left.getOrNull(0)?.toIntOrNull() ?: return false
        val since = left.getOrNull(1)?.toLongOrNull() ?: return false
        return when (system.endOf(pid, since)) {
            End.NATIVE_CRASH -> true
            End.OTHER -> false
            null -> left.getOrNull(3) == "shown" && system.boot != null && left.getOrNull(2) == system.boot.toString()
        }
    }

    /** The native code is about to work. The mark is on the disk when this returns. */
    @Synchronized
    fun working() {
        look()
        if (marked) return
        marked = true
        writeMark()
    }

    /** The native code has returned, with a result or an exception. */
    @Synchronized
    fun rested() {
        if (!marked) return
        marked = false
        mark.delete()
    }

    /** Off the screen the system may end the app at any time. */
    @Synchronized
    fun shown(visible: Boolean) {
        if (onScreen == visible) return
        onScreen = visible
        if (marked) writeMark()
    }

    /** The user wants the automatic reading back: one more crash ends it again. */
    @Synchronized
    fun tryAgain() {
        look()
        if (!_stopped.value) return
        writeState(key(), LIMIT - 1, readState(key()).second)
        _stopped.value = false
    }

    private var markName = 0L

    private fun writeMark() {
        if (markName == 0L) markName = System.currentTimeMillis()
        // Without room for the mark the model still runs: a full disk is no reason not to read.
        runCatching { writeSynced(mark, listOf(system.pid, markName, system.boot ?: "", if (onScreen) "shown" else "hidden", key()).joinToString("\n")) }
    }

    private fun readState(key: String): Pair<Int, String> {
        val lines = runCatching { state.readLines() }.getOrDefault(emptyList())
        return if (lines.getOrNull(0) == key) (lines.getOrNull(1)?.toIntOrNull() ?: 0) to lines.getOrElse(2) { "" } else 0 to ""
    }

    private fun writeState(key: String, count: Int, last: String) {
        runCatching { writeSynced(state, "$key\n$count\n$last") }
    }

    private fun writeSynced(target: File, text: String) {
        directory.mkdirs()
        val temporary = File(directory, "${target.name}.tmp")
        FileOutputStream(temporary).use {
            it.write(text.toByteArray())
            it.fd.sync()
        }
        check(temporary.renameTo(target))
    }

    companion object {
        const val LIMIT = 2
    }
}

/** Android's own list of how the processes of this app ended (Android 11 and later). */
class SystemProcessEnds(context: Context) : ModelCrashGuard.ProcessEnds {
    private val app = context.applicationContext
    override val pid: Int get() = Process.myPid()
    override val boot: Int? by lazy { runCatching { Settings.Global.getInt(app.contentResolver, Settings.Global.BOOT_COUNT) }.getOrNull() }

    override fun endOf(pid: Int, since: Long): ModelCrashGuard.End? {
        if (Build.VERSION.SDK_INT < 30) return null
        val exit = runCatching {
            app.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(app.packageName, pid, 1).firstOrNull()
        }.getOrNull()?.takeIf { it.timestamp >= since } ?: return null
        return when (exit.reason) {
            ApplicationExitInfo.REASON_CRASH_NATIVE -> ModelCrashGuard.End.NATIVE_CRASH
            // The signal is noted first, "native crash" only once the crash report is written.
            ApplicationExitInfo.REASON_SIGNALED -> if (exit.status in CRASH_SIGNALS) ModelCrashGuard.End.NATIVE_CRASH else ModelCrashGuard.End.OTHER
            ApplicationExitInfo.REASON_UNKNOWN -> null
            else -> ModelCrashGuard.End.OTHER
        }
    }

    private companion object {
        /** SIGILL, SIGTRAP, SIGABRT, SIGBUS, SIGFPE, SIGSEGV. */
        val CRASH_SIGNALS = setOf(4, 5, 6, 7, 8, 11)
    }
}
