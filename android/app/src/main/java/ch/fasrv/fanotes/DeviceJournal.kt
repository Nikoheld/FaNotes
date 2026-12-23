package ch.fasrv.fanotes

import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Context
import android.os.Build
import android.os.Process
import android.os.SystemClock
import ch.fasrv.fanotes.audit.AuditBundle
import ch.fasrv.fanotes.audit.AuditJournal
import ch.fasrv.fanotes.audit.AuditJournal.Level
import ch.fasrv.fanotes.audit.AuditRedactor
import ch.fasrv.fanotes.desk.isSecretDeskKey
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.sync.FanoteRolloutStatus
import ch.fasrv.fanotes.sync.SyncEvent
import ch.fasrv.fanotes.sync.SyncPublicState
import java.io.File
import java.io.OutputStream

/**
 * The journal of this tablet ([AuditJournal]) and the report the owner can make of it (docs/AUDIT.md, "Android"). It is kept
 * where no backup and no sync takes it. Its switch is a file of its own, not a setting: nothing that writes settings can
 * change it. Every call only puts an event in a list; the disk is used on the journal's own thread.
 */
class DeviceJournal(context: Context, heldSecrets: () -> Collection<String?>) {
    private val app = context.applicationContext
    val journal = AuditJournal(File(app.noBackupFilesDir, "audit"), heldSecrets)

    fun started(folder: Boolean, permissionLost: Boolean) = quietly {
        journal.record(
            Level.INFO, "app", "start", ms = SystemClock.elapsedRealtime() - Process.getStartElapsedRealtime(),
            details = mapOf("version" to installedAppVersion(app), "sdk" to Build.VERSION.SDK_INT, "folder" to folder, "folderLost" to permissionLost),
        )
    }

    fun shown(visible: Boolean) = quietly { journal.record(Level.INFO, "window", if (visible) "shown" else "hidden") }

    /** The app is about to end: the line is written before this returns, or not at all after [CRASH_WAIT_MS]. */
    fun crashed(error: Throwable) = quietly {
        journal.record(Level.ERROR, "app", "crash", error = error)
        journal.flush(CRASH_WAIT_MS)
    }

    fun opened(path: String, ms: Long) = quietly { journal.record(Level.INFO, "open", "note", note = path, ms = ms) }

    fun openFailed(path: String, error: Throwable) = quietly { journal.record(Level.WARN, "open", "failed", note = path, error = error) }

    /** The native code of the reading model ended the app. */
    fun readerCrashed(count: Int, off: Boolean) = quietly { journal.record(Level.ERROR, "recognise", "crash", details = mapOf("count" to count, "off" to off)) }

    /** An ordinary save is no news: only one that took long. */
    fun saved(path: String, ms: Long) = quietly { if (ms >= SLOW_SAVE_MS) journal.record(Level.INFO, "save", "slow", note = path, ms = ms) }

    fun saveFailed(path: String, error: Throwable) = quietly { journal.record(Level.ERROR, "save", "failed", note = path, error = error) }

    fun savedAside(path: String) = quietly { journal.record(Level.WARN, "conflict", "changed-elsewhere", note = path) }

    fun vaultUnreachable(error: Throwable) = quietly { journal.record(Level.ERROR, "vault", "unreachable", error = error) }

    /** A setting was changed. Its value only when it is a switch: anything else may be text. */
    fun setting(key: String, value: String) = quietly {
        val shown = if (value in SWITCH_VALUES && !secretKey(key)) mapOf("value" to value) else emptyMap()
        journal.record(Level.INFO, "settings", "changed", details = mapOf("key" to key) + shown)
    }

    fun sync(event: SyncEvent) = quietly {
        val level = when (event.level) { "error" -> Level.ERROR; "warn" -> Level.WARN; else -> Level.INFO }
        journal.record(level, if (event.word in CONFLICT_WORDS) "conflict" else "sync", event.word, note = event.path, ms = event.ms, code = event.code, details = event.numbers)
    }

    /** The reasons of a note that failed are messages and may hold names: only which note, never why. */
    fun converted(status: FanoteRolloutStatus) = quietly {
        when (status) {
            is FanoteRolloutStatus.Ran -> if (status.report.converted > 0 || status.report.failed.isNotEmpty()) {
                val failed = status.report.failed
                journal.record(if (failed.isEmpty()) Level.INFO else Level.WARN, "convert", "round", details = mapOf("converted" to status.report.converted, "skipped" to status.report.skipped, "failed" to failed.size, "finished" to status.report.finished))
                for ((path, _) in failed.take(20)) journal.record(Level.WARN, "convert", "note-failed", note = path)
            }
            is FanoteRolloutStatus.Stopped -> journal.record(Level.WARN, "convert", "stopped", code = status.reason)
            else -> Unit
        }
    }

    /** How the app ended since the last look, from Android's own list (Android 11 and later). Not on the main thread. */
    fun ends() = quietly {
        if (Build.VERSION.SDK_INT < 30) return@quietly
        val seen = File(app.noBackupFilesDir, "audit-ends")
        val before = runCatching { seen.readText().trim().toLong() }.getOrDefault(0L)
        val fresh = exits().filter { it.timestamp > before }.sortedBy { it.timestamp }
        for (exit in fresh) {
            val level = when (exit.reason) {
                ApplicationExitInfo.REASON_CRASH, ApplicationExitInfo.REASON_CRASH_NATIVE, ApplicationExitInfo.REASON_ANR, ApplicationExitInfo.REASON_INITIALIZATION_FAILURE -> Level.ERROR
                ApplicationExitInfo.REASON_LOW_MEMORY, ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE -> Level.WARN
                else -> Level.INFO
            }
            journal.record(level, "app", "ended", at = exit.timestamp, code = exitWord(exit.reason), details = mapOf("status" to exit.status, "importance" to exit.importance, "rssKb" to exit.rss))
        }
        fresh.lastOrNull()?.let { seen.writeText(it.timestamp.toString()) }
    }

    /**
     * The report: a ZIP with the journal and what [AppGraph] knows about its state, without names and texts. It reads no note.
     * Waits for the disk: never on the main thread.
     */
    fun report(graph: AppGraph, out: OutputStream): JsonValue.Obj {
        val parts = linkedMapOf<String, JsonValue>()
        for ((name, part) in listOf<Pair<String, () -> JsonValue>>(
            "ends" to { endings() },
            "sync" to { syncPart(graph.engine.state.value, graph.automatic()) },
            "conversion" to { conversionPart(graph.fanoteRolloutStatus.value, graph.fanoteEnabled()) },
            "storage" to { storagePart(listOf("files" to app.filesDir, "private" to app.noBackupFilesDir, "cache" to app.cacheDir)) },
            "settings" to { settingsPart(graph.readDesk()) },
        )) parts[name] = try { part() } catch (error: Exception) { jsonObject("failed" to jsonString(error.javaClass.simpleName)) }
        val about = jsonObject(
            "version" to jsonString(installedAppVersion(app)), "platform" to jsonString("android"), "sdk" to jsonNumber(Build.VERSION.SDK_INT.toDouble()),
            "folder" to jsonBool(graph.savedTree() != null), "folderLost" to jsonBool(graph.vaultPermissionLost),
        )
        return AuditBundle.write(out, journal, about, parts, names = false)
    }

    @androidx.annotation.RequiresApi(30)
    private fun exits(): List<ApplicationExitInfo> = app.getSystemService(ActivityManager::class.java).getHistoricalProcessExitReasons(app.packageName, 0, 16)

    private fun endings(): JsonValue = JsonValue.Arr(
        (if (Build.VERSION.SDK_INT < 30) emptyList() else exits()).mapTo(mutableListOf()) { exit ->
            val frames = if (exit.reason != ApplicationExitInfo.REASON_ANR) emptyList() else runCatching {
                exit.traceInputStream?.use { input -> mainThreadFrames(input.bufferedReader().lineSequence()) }
            }.getOrNull().orEmpty()
            jsonObject(
                "t" to jsonNumber(exit.timestamp.toDouble()), "reason" to jsonString(exitWord(exit.reason)), "status" to jsonNumber(exit.status.toDouble()),
                "importance" to jsonNumber(exit.importance.toDouble()), "rssKb" to jsonNumber(exit.rss.toDouble()),
                "mainThread" to JsonValue.Arr(frames.mapTo(mutableListOf()) { jsonString(it) }).takeIf { frames.isNotEmpty() },
            )
        },
    )

    private inline fun quietly(run: () -> Unit) {
        try { run() } catch (_: Exception) { /* the journal never disturbs what it describes */ }
    }

    companion object {
        const val CRASH_WAIT_MS = 1_000L
        const val SLOW_SAVE_MS = 1_000L
        internal val SWITCH_VALUES = setOf("on", "off", "true", "false", "")
        private val CONFLICT_WORDS = setOf("conflict", "conflict-settled", "merged")
        private val PLAIN_NUMBER = Regex("-?[0-9]{1,4}(?:\\.[0-9]{1,3})?")
        private val FRAME = Regex("^\\s*at ([A-Za-z0-9_.$]{1,160})\\((?:[A-Za-z0-9_.]{1,80}:[0-9]{1,6}|Native method|[A-Za-z0-9_.]{1,80})\\)$")
        private const val MAX_TRACE_LINES = 20_000
        private const val MAX_FILES = 20_000

        internal fun secretKey(key: String) = isSecretDeskKey(key) || AuditRedactor.isSecretKey(key)

        /** Of the trace of an app that did not answer: where its main thread stood. Only classes and methods, nothing else of the text. */
        internal fun mainThreadFrames(lines: Sequence<String>): List<String> {
            val frames = mutableListOf<String>()
            var inside = false
            for (line in lines.take(MAX_TRACE_LINES)) {
                if (line.startsWith("\"")) { if (inside) break; inside = line.startsWith("\"main\"") }
                if (inside) FRAME.matchEntire(line)?.let { frames += it.groupValues[1] }
                if (frames.size == 40) break
            }
            return frames
        }

        internal fun exitWord(reason: Int): String = when (reason) {
            1 -> "exit-self"; 2 -> "signaled"; 3 -> "low-memory"; 4 -> "crash"; 5 -> "crash-native"; 6 -> "anr"; 7 -> "start-failed"
            8 -> "permission-change"; 9 -> "resource-use"; 10 -> "user-requested"; 11 -> "user-stopped"; 12 -> "dependency-died"
            13 -> "other"; 14 -> "freezer"; 15 -> "package-state"; 16 -> "package-updated"; else -> "reason-$reason"
        }

        /** Numbers and states only: the account, the texts of its log and of an error hold names. */
        internal fun syncPart(state: SyncPublicState, automatic: Boolean) = jsonObject(
            "status" to jsonString(state.status.name.lowercase()), "signedIn" to jsonBool(state.account != null), "automatic" to jsonBool(automatic), "lastSyncAt" to state.lastSyncAt?.let(::jsonString),
            "hasError" to jsonBool(state.error != null), "pendingLocal" to jsonNumber(state.pendingLocal.toDouble()), "trackedFiles" to jsonNumber(state.trackedFiles.toDouble()),
            "conflicts" to jsonNumber(state.conflicts.size.toDouble()), "heldNotes" to jsonNumber(state.heldNotes.toDouble()), "backgroundDownloads" to jsonNumber(state.backgroundDownloads.toDouble()),
            "otherAccountsNotes" to jsonBool(state.foreignVault != null), "warnings" to jsonNumber(state.log.count { it.level != "info" }.toDouble()),
        )

        internal fun conversionPart(status: FanoteRolloutStatus?, on: Boolean) = jsonObject(
            "on" to jsonBool(on),
            "last" to jsonString(when (status) {
                null -> "none"; is FanoteRolloutStatus.FlagOff -> "off"; is FanoteRolloutStatus.Waiting -> "waiting"; is FanoteRolloutStatus.Blocked -> "blocked"
                is FanoteRolloutStatus.OtherLeader -> "other-device"; is FanoteRolloutStatus.Ran -> "ran"; is FanoteRolloutStatus.Stopped -> "stopped"
            }),
            "converted" to (status as? FanoteRolloutStatus.Ran)?.let { jsonNumber(it.report.converted.toDouble()) }, "failed" to (status as? FanoteRolloutStatus.Ran)?.let { jsonNumber(it.report.failed.size.toDouble()) },
            "blockedBy" to (status as? FanoteRolloutStatus.Blocked)?.let { jsonNumber(it.devices.size.toDouble()) },
        )

        /** How much the app's own folders hold. Their names are the app's; nothing below them is named. */
        internal fun storagePart(roots: List<Pair<String, File>>): JsonValue {
            var left = MAX_FILES
            val out = jsonObject("freeBytes" to jsonNumber(roots.first().second.usableSpace.toDouble()))
            for ((root, folder) in roots) {
                val sizes = JsonValue.Obj()
                for (child in folder.listFiles().orEmpty().sortedBy { it.name }) {
                    if (!child.isDirectory || !OWN_FOLDER.matches(child.name)) continue
                    var files = 0
                    var bytes = 0L
                    for (file in child.walkTopDown()) { if (left <= 0) break; if (file.isFile) { files += 1; bytes += file.length(); left -= 1 } }
                    sizes.put(child.name, jsonObject("files" to jsonNumber(files.toDouble()), "bytes" to jsonNumber(bytes.toDouble())))
                }
                out.put(root, sizes)
            }
            if (left <= 0) out.put("cut", jsonBool(true))
            return out
        }

        private val OWN_FOLDER = Regex("[a-z][a-z0-9-]{0,39}")
        private val OWN_KEY = Regex("[a-z][a-z0-9-]{0,47}")

        /** A switch and a small number as they are; of everything else only whether it is set. Secrets: the same, never more. */
        internal fun settingsPart(settings: Map<String, String>): JsonValue = JsonValue.Obj().also { out ->
            for ((key, value) in settings.toSortedMap()) {
                if (!OWN_KEY.matches(key)) continue
                val plain = !secretKey(key) && (value in SWITCH_VALUES || PLAIN_NUMBER.matches(value))
                out.put(key, if (plain) jsonString(value) else jsonObject("set" to jsonBool(value.isNotBlank())))
            }
        }
    }
}
