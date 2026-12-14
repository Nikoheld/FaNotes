package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.NoticeLedger
import ch.fasrv.fanotes.schulnetz.openPushPayload
import ch.fasrv.fanotes.schulnetz.backgroundFlexMinutes
import ch.fasrv.fanotes.schulnetz.backgroundCheckMinutes
import ch.fasrv.fanotes.schulnetz.BackgroundMode
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.parseConnectionRegistry
import ch.fasrv.fanotes.schulnetz.slotChangeId
import ch.fasrv.fanotes.schulnetz.slotVaultPath
import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.content.BroadcastReceiver
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.os.Bundle
import android.widget.RemoteViews
import androidx.core.app.NotificationCompat
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.escapeJson
import ch.fasrv.fanotes.json.parseJson
import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.content.ContextCompat
import ch.fasrv.fanotes.schulnetz.AlertGate
import ch.fasrv.fanotes.schulnetz.DiagnosticTrace
import ch.fasrv.fanotes.schulnetz.changeIsOver
import ch.fasrv.fanotes.schulnetz.isUnreleasedChange
import ch.fasrv.fanotes.schulnetz.NotifyPrefs
import ch.fasrv.fanotes.schulnetz.notifySettingsFromPrefs
import ch.fasrv.fanotes.schulnetz.schoolAlertGate
import ch.fasrv.fanotes.schulnetz.SchoolGrade
import ch.fasrv.fanotes.schulnetz.SchulnetzChange
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.hiddenGradePortraitUrl
import ch.fasrv.fanotes.schulnetz.changeFromPayload
import ch.fasrv.fanotes.schulnetz.gradeTargetId
import ch.fasrv.fanotes.schulnetz.settleGradeNotifications
import ch.fasrv.fanotes.schulnetz.changeIsHidden
import ch.fasrv.fanotes.schulnetz.hiddenGradeBody
import ch.fasrv.fanotes.schulnetz.hiddenGradeTitle
import ch.fasrv.fanotes.schulnetz.isNotificationProbe
import ch.fasrv.fanotes.schulnetz.newGradeTargetIds
import ch.fasrv.fanotes.schulnetz.probeLogLine
import ch.fasrv.fanotes.schulnetz.probeLogSummary
import ch.fasrv.fanotes.schulnetz.stampProbeChange
import ch.fasrv.fanotes.schulnetz.tamNextCheckMs
import ch.fasrv.fanotes.schulnetz.notifyPayload
import ch.fasrv.fanotes.schulnetz.parseNormalizedSnapshot
import ch.fasrv.fanotes.schulnetz.prepareGradeNotifications
import ch.fasrv.fanotes.schulnetz.redactGradeChange
import ch.fasrv.fanotes.schulnetz.endsAt
import ch.fasrv.fanotes.schulnetz.isCancelled
import ch.fasrv.fanotes.schulnetz.isSubstitution
import ch.fasrv.fanotes.schulnetz.parseDeskPrefs
import ch.fasrv.fanotes.schulnetz.parseHiddenLessons
import ch.fasrv.fanotes.schulnetz.cleanSchulnetzText
import ch.fasrv.fanotes.schulnetz.displayClock
import ch.fasrv.fanotes.schulnetz.startsAt
import ch.fasrv.fanotes.schulnetz.WidgetSpan
import ch.fasrv.fanotes.schulnetz.upcomingLessons
import androidx.work.workDataOf
import java.time.LocalDate
import java.util.concurrent.Executors
import ch.fasrv.fanotes.schulnetz.visibleEvents
import ch.fasrv.fanotes.schulnetz.widgetSizeDp
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import ch.fasrv.fanotes.schulnetz.nextLessonBoundary
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.concurrent.TimeUnit

/**
 * Which school connection a notice belongs to: its storage slot (seen ids, grade ledger, settings,
 * hidden lessons), its id (opening the notice shows that connection) and its name, which is put in
 * front of the title once there is more than one connection.
 */
data class AlertScope(val slot: String = PRIMARY_SLOT, val connectionId: String = "", val label: String = "", val labelled: Boolean = false) {
    companion object {
        val PRIMARY = AlertScope()
    }
}

object CompanionAlerts {
    const val CHANNEL = "schulnetz-alerts"
    const val COMMUTE_CHANNEL = "commute-alerts"
    const val EXTRA_CONNECTION = "ch.fasrv.fanotes.companion.NOTIFY_CONNECTION"
    const val EXTRA_CATEGORY = "ch.fasrv.fanotes.companion.NOTIFY_CATEGORY"
    const val EXTRA_TARGET_ID = "ch.fasrv.fanotes.companion.NOTIFY_TARGET_ID"
    const val EXTRA_TARGET_IDS = "ch.fasrv.fanotes.companion.NOTIFY_TARGET_IDS"
    const val EXTRA_COURSE_ID = "ch.fasrv.fanotes.companion.NOTIFY_COURSE_ID"
    const val EXTRA_DATE = "ch.fasrv.fanotes.companion.NOTIFY_DATE"
    const val EXTRA_PAYLOAD = "ch.fasrv.fanotes.companion.NOTIFY_PAYLOAD"
    private const val SEEN = "seen-changes"
    private val SEEN_LOCK = Any()
    private val shownCount = java.util.concurrent.atomic.AtomicInteger()

    /** Notices shown by this process so far. */
    internal fun shownNotices(): Int = shownCount.get()

    private val portraitLoader = Executors.newSingleThreadExecutor { runnable ->
        Thread(runnable, "kanti-portrait").apply { isDaemon = true }
    }

    fun ensureChannels(context: Context) {
        val localized = AppLanguage.wrap(context)
        val manager = context.getSystemService(NotificationManager::class.java)
        fun channel(id: String, nameId: Int, importance: Int) {
            manager.createNotificationChannel(NotificationChannel(id, localized.getString(nameId), importance))
        }
        channel(CHANNEL, R.string.channel_alerts, NotificationManager.IMPORTANCE_HIGH)
        channel("schulnetz-grade", R.string.channel_grade, NotificationManager.IMPORTANCE_HIGH)
        channel("schulnetz-timetable", R.string.channel_timetable, NotificationManager.IMPORTANCE_HIGH)
        channel("schulnetz-exam", R.string.channel_exam, NotificationManager.IMPORTANCE_DEFAULT)
        channel("schulnetz-absence", R.string.channel_absence, NotificationManager.IMPORTANCE_DEFAULT)
        channel("schulnetz-deadline", R.string.channel_deadline, NotificationManager.IMPORTANCE_HIGH)
        channel("schulnetz-event", R.string.channel_event, NotificationManager.IMPORTANCE_DEFAULT)
        channel(COMMUTE_CHANNEL, R.string.channel_commute, NotificationManager.IMPORTANCE_HIGH)
    }

    fun retireLegacyPush(context: Context) {
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.cancel(42)
        manager.deleteNotificationChannel("schulnetz-live")
        val work = WorkManager.getInstance(context)
        work.cancelUniqueWork(SCHOOL_WORK_FAST)
        work.cancelUniqueWork(SCHOOL_WORK)
    }

    /** Two days before the server's sign-in ends: renewing now keeps grade alerts on time. */
    fun showReauthSoon(context: Context, scope: AlertScope = AlertScope.PRIMARY) {
        show(scope, context, ch.fasrv.fanotes.schulnetz.linkedChange(
            "schulnetz-login-required",
            "event",
            t(R.string.reauth_soon_title),
            t(R.string.reauth_soon_body),
            targetId = "settings",
        ))
    }

    fun showTest(context: Context) {
        show(context, ch.fasrv.fanotes.schulnetz.linkedChange(
            "push-test",
            "settings",
            t(R.string.test_notification),
            t(R.string.test_notification_body),
            targetId = "settings",
        ))
    }

    fun notificationsAllowed(context: Context): Boolean {
        val manager = context.getSystemService(NotificationManager::class.java)
        if (!manager.areNotificationsEnabled()) return false
        if (Build.VERSION.SDK_INT < 33) return true
        return ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
    }

    /** Newest delivery-test lines, for the settings screen. Empty when none have been shown. */
    fun probeSummaries(context: Context, limit: Int = 8): List<String> {
        val file = java.io.File(context.filesDir, PROBE_LOG)
        if (!file.isFile) return emptyList()
        val zone = ZoneId.systemDefault()
        return runCatching {
            file.readLines().filter { it.isNotBlank() }.takeLast(limit).reversed().mapNotNull { line ->
                probeLogSummary(line, zone).ifBlank { null }
            }
        }.getOrDefault(emptyList())
    }

    /** Removes local probe receipts. School cache, sessions and ordinary notification ids stay. */
    fun clearProbeState(context: Context) {
        java.io.File(context.filesDir, PROBE_LOG).delete()
        val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        val seen = prefs.getStringSet(SEEN, emptySet()).orEmpty()
        val kept = seen.filterNot { it.startsWith("probe:") }.toSet()
        prefs.edit()
            .remove(PROBE_SERVER_AT)
            .remove(PROBE_RECEIVED_AT)
            .putStringSet(SEEN, kept)
            .apply()
    }

    private fun appendProbeLog(context: Context, line: String) {
        val file = java.io.File(context.filesDir, PROBE_LOG)
        val kept = runCatching { if (file.isFile) file.readLines() else emptyList() }.getOrDefault(emptyList())
            .filter { it.isNotBlank() }
        file.writeText((kept + line).takeLast(40).joinToString("\n") + "\n")
    }

    fun showAll(context: Context, changes: List<SchulnetzChange>, gradeKeysSettled: Boolean = false) = showAll(AlertScope.PRIMARY, context, changes, gradeKeysSettled)

    fun showAll(scope: AlertScope, context: Context, changes: List<SchulnetzChange>, gradeKeysSettled: Boolean = false) {
        val prefs = slotPrefs(context, scope)
        val guess = prefs.getBoolean(CompanionGraph.GUESS_GRADES_PREF, false)
        // The cached school year is read only to hide new grades, and then once for the whole batch (a push arrives
        // in a freshly started process: parsing the year per notice delayed every notice behind it).
        val snapshot = lazy { cachedSnapshot(context, scope) }
        if (guess) rememberUnrevealed(context, newGradeTargetIds(changes), scope)
        prepareGradeNotifications(changes, guess, if (guess) snapshot.value ?: SchulnetzSnapshot() else SchulnetzSnapshot())
            .forEach { show(scope, context, it, gradeKeysSettled, snapshot) }
    }

    private fun cachedSnapshot(context: Context, scope: AlertScope): SchulnetzSnapshot? =
        CompanionGraph.snapshotFile(context, scope.slot).takeIf { it.isFile }?.readText()?.let { parseNormalizedSnapshot(it) }

    private fun slotPrefs(context: Context, scope: AlertScope) = SlotPrefs(context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE), scope.slot)

    /** Forgets a removed connection's shown ids. Its ledger and settings go with its storage. */
    fun forgetAll(scope: AlertScope, context: Context) {
        slotPrefs(context, scope).edit().remove(SEEN).apply()
    }

    /**
     * Drop grades this account has already been told about, and on the first
     * run after this fix record every grade currently on file without telling
     * anyone again. [gradeKeysSettled] on the following [showAll] must be true.
     */
    fun settledChanges(context: Context, changes: List<SchulnetzChange>, grades: List<SchoolGrade>): List<SchulnetzChange> =
        settledChanges(AlertScope.PRIMARY, context, changes, grades)

    fun settledChanges(scope: AlertScope, context: Context, changes: List<SchulnetzChange>, grades: List<SchoolGrade>): List<SchulnetzChange> = synchronized(SEEN_LOCK) {
        val ledger = readGradeLedger(context, scope.slot)
        val settled = settleGradeNotifications(changes, grades, ledger)
        writeGradeLedger(context, settled.keys, scope.slot)
        settled.changes
    }

    /**
     * Records [keys] in the grade ledger and returns false when all of them were already there (the grade was announced).
     * A push and a foreground refresh can run together; reading and writing the ledger under one lock keeps one of them
     * from overwriting the keys the other just stored, which announced the same grade twice.
     */
    internal fun claimGradeKeys(context: Context, slot: String, keys: Collection<String>): Boolean = synchronized(SEEN_LOCK) {
        val known = readGradeLedger(context, slot) ?: emptySet()
        if (keys.all { it in known }) return@synchronized false
        writeGradeLedger(context, known + keys, slot)
        true
    }

    fun show(context: Context, change: SchulnetzChange, gradeKeysSettled: Boolean = false) = show(AlertScope.PRIMARY, context, change, gradeKeysSettled)

    fun show(scope: AlertScope, context: Context, change: SchulnetzChange, gradeKeysSettled: Boolean = false) =
        show(scope, context, change, gradeKeysSettled, lazy { cachedSnapshot(context, scope) })

    private fun show(scope: AlertScope, context: Context, change: SchulnetzChange, gradeKeysSettled: Boolean, cached: Lazy<SchulnetzSnapshot?>) {
        if (change.category != "settings" && slotPrefs(context, scope).getBoolean("school-disconnected", false)) return
        if (change.id.isBlank()) return
        if (!notificationsAllowed(context)) return
        // Also guards pushes from a server that has not been updated yet.
        if (changeIsOver(change)) { DiagnosticTrace.record("push", "stale", 0, "dropped", change.category); return }
        // Preference filter before the notice is posted. A disabled alert is not shown and then cancelled.
        val stored = SlotPrefs(context.getSharedPreferences(NotifyPrefs.FILE, Context.MODE_PRIVATE), scope.slot)
        val gate = schoolAlertGate(
            notifySettingsFromPrefs(present = { stored.contains(it) }, read = { stored.getBoolean(it, false) }),
            change,
            notificationsPermitted = true,
        )
        if (gate != AlertGate.DELIVER) return
        // "Grade entered, not released yet" is a notice about a course, not a mark: no grade keys, no hiding, no reveal.
        val isMark = change.category == "grade" && !isUnreleasedChange(change)
        if (!gradeKeysSettled && isMark && !isNotificationProbe(change.id)) {
            val keys = change.gradeKeys.filter { it.isNotBlank() }
            if (keys.isNotEmpty() && !claimGradeKeys(context, scope.slot, keys)) return
        }
        if (!remember(context, change.id, scope)) {
            if (isNotificationProbe(change.id)) {
                DiagnosticTrace.record("push", "duplicate", 0, "dropped", change.correlation.ifBlank { "probe" })
            }
            return
        }
        val hidden = runCatching {
            val file = java.io.File(context.filesDir, "vault/${slotVaultPath(scope.slot, CompanionGraph.HIDDEN_PATH)}")
            if (!file.isFile) emptyList() else parseHiddenLessons(file.readText())
        }.getOrDefault(emptyList())
        val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        val guess = slotPrefs(context, scope).getBoolean(CompanionGraph.GUESS_GRADES_PREF, false)
        // Only a new grade with "Noten erraten" on reads the school year ([cached]), to redact it.
        if (changeIsHidden(change, hidden)) return
        var shown = change
        if (guess && isMark && !isNotificationProbe(change.id)) {
            rememberUnrevealed(context, change.linkIds(), scope)
            shown = cached.value?.let { redactGradeChange(change, it) } ?: change.copy(
                title = hiddenGradeTitle(change, change.courseId.ifBlank { "einem Fach" }),
                body = hiddenGradeBody(change.body.substringAfter(" · ").substringBefore(" · ").ifBlank { "Tippen zum Aufdecken" }),
            )
            if (shown.linkIds().size > 1) {
                shown = shown.copy(title = "${shown.linkIds().size} neue Noten – tippen zum Aufdecken", body = "Tippen zum Aufdecken")
            }
        } else if (guess && isMark) {
            shown = cached.value?.let { redactGradeChange(change, it) } ?: change.copy(
                title = hiddenGradeTitle(change, change.body.substringBefore(" · ").ifBlank { "einem Fach" }),
                body = hiddenGradeBody(change.body.substringAfter(" · ").substringBefore(" · ").ifBlank { "Tippen zum Aufdecken" }),
            )
        }
        if (isNotificationProbe(shown.id)) {
            val storedServer = prefs.getString(PROBE_SERVER_AT, "").orEmpty()
            val receivedAt = if (storedServer.isNotBlank() && storedServer == shown.serverAt) prefs.getLong(PROBE_RECEIVED_AT, 0L) else 0L
            val displayedAt = System.currentTimeMillis()
            shown = stampProbeChange(shown, receivedAt, displayedAt, ZoneId.systemDefault())
            appendProbeLog(context, probeLogLine(shown, receivedAt, displayedAt))
            val mark = buildString {
                append(shown.correlation.ifBlank { "probe" })
                if (shown.sequence > 0) append(" #").append(shown.sequence)
            }
            DiagnosticTrace.record("push", "display", 0, "ok", mark)
        }
        val channel = when (shown.category) {
            "grade" -> "schulnetz-grade"
            "timetable" -> "schulnetz-timetable"
            "exam" -> "schulnetz-exam"
            "absence" -> "schulnetz-absence"
            "deadline" -> "schulnetz-deadline"
            "event" -> "schulnetz-event"
            "commute" -> COMMUTE_CHANNEL
            else -> CHANNEL
        }
        // The same change id in two connections is two notices.
        val noticeId = slotChangeId(scope.slot, shown.id).hashCode()
        val open = PendingIntent.getActivity(
            context,
            noticeId,
            notifyIntent(context, shown, scope),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val bare = shownText(shown.title.ifBlank { t(R.string.schulnetz) })
        val title = if (scope.labelled && scope.label.isNotBlank()) "${scope.label} · $bare" else bare
        val body = shownText(shown.body)
        val lock = lockScreenNotice()
        val publicTitle = shownText(lock.publicTitle, fragments = false)
        val publicText = shownText(lock.publicText, fragments = false)
        val publicVersion = NotificationCompat.Builder(context, channel)
            .setSmallIcon(R.drawable.ic_stat)
            .setContentTitle(publicTitle)
            .setContentText(publicText)
            .build()
        val manager = context.getSystemService(NotificationManager::class.java)
        val id = noticeId
        fun post(picture: android.graphics.Bitmap?) {
            val builder = NotificationCompat.Builder(context, channel)
                .setSmallIcon(R.drawable.ic_stat)
                .setContentTitle(title)
                .setContentText(body)
                .setTicker(title)
                .setVisibility(lock.visibility)
                .setPublicVersion(publicVersion)
                .setContentIntent(open)
                .setAutoCancel(true)
                .setPriority(NotificationCompat.PRIORITY_HIGH)
            if (picture == null) {
                builder.setStyle(NotificationCompat.BigTextStyle().bigText(body).setBigContentTitle(title))
            } else {
                builder.setLargeIcon(picture)
                builder.setStyle(NotificationCompat.BigPictureStyle().bigPicture(picture).setBigContentTitle(title).setSummaryText(body))
            }
            manager.notify(id, builder.build())
        }
        post(null)
        shownCount.incrementAndGet()
        // The portrait only exists for a hidden grade (guess on); nothing else needs the school year.
        val portrait = if (guess && isMark) guessPortraitUrl(guess, shown, cached.value) else null
        if (portrait != null) {
            portraitLoader.execute {
                val picture = runCatching { fetchCelebrityPortrait(portrait, maxEdge = 360) }.getOrNull() ?: return@execute
                runCatching { post(picture) }
            }
        }
    }

    /** Portrait for a single hidden mark. The notice text never includes this URL or the age. */
    private fun guessPortraitUrl(guess: Boolean, shown: SchulnetzChange, snapshot: SchulnetzSnapshot?): String? {
        if (snapshot == null) return null
        val id = shown.linkIds().singleOrNull()
        val mark = id?.let { target -> snapshot.grades.firstOrNull { gradeTargetId(it) == target }?.mark }
        return hiddenGradePortraitUrl(guess, shown, mark, LocalDate.now(ZoneId.of("Europe/Zurich")))
    }

    fun rememberUnrevealed(context: Context, ids: Collection<String>, scope: AlertScope = AlertScope.PRIMARY) {
        val next = ids.filter { it.isNotBlank() }
        if (next.isEmpty()) return
        val prefs = slotPrefs(context, scope)
        val stored = prefs.getStringSet(CompanionGraph.UNREVEALED_PREF, emptySet()).orEmpty().toMutableSet()
        if (!stored.addAll(next)) return
        prefs.edit().putStringSet(CompanionGraph.UNREVEALED_PREF, stored).apply()
    }

    fun onPushPayload(context: Context, payload: String) {
        val parsed = changeFromPayload(payload)
        if (parsed != null) {
            show(context, parsed)
            return
        }
        val obj = runCatching { parseJson(payload) as? JsonValue.Obj }.getOrNull()
        if (obj?.string("event") == "keepalive" || obj?.string("event") == "open") return
        if (payload.isBlank()) return
        show(context, SchulnetzChange(payload.hashCode().toString(), "event", "Schulnetz", payload.take(180)))
    }

    fun notifyIntent(context: Context, change: SchulnetzChange, scope: AlertScope = AlertScope.PRIMARY): Intent {
        val ids = ArrayList(change.linkIds())
        return Intent(context, MainActivity::class.java)
            .putExtra(EXTRA_CONNECTION, scope.connectionId)
            .setAction(Intent.ACTION_VIEW)
            .addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_NEW_TASK)
            .putExtra(EXTRA_CATEGORY, change.category)
            .putExtra(EXTRA_TARGET_ID, ids.joinToString(","))
            .putStringArrayListExtra(EXTRA_TARGET_IDS, ids)
            .putExtra(EXTRA_COURSE_ID, change.courseId)
            .putExtra(EXTRA_DATE, change.date)
            .putExtra(EXTRA_PAYLOAD, notifyPayload(change))
    }

    fun forget(context: Context, id: String) = forget(AlertScope.PRIMARY, context, id)

    fun forget(scope: AlertScope, context: Context, id: String) {
        context.getSystemService(NotificationManager::class.java)?.cancel(slotChangeId(scope.slot, id).hashCode())
        val prefs = slotPrefs(context, scope)
        val seen = prefs.getStringSet(SEEN, emptySet()).orEmpty().toMutableSet()
        if (!seen.remove(id)) return
        prefs.edit().putStringSet(SEEN, seen).apply()
    }

    /**
     * True the first time [id] is shown on this connection. The server push and the app's own read
     * give one school change the same id, so whichever arrives second is dropped. Both can run at
     * once (FCM thread and a foreground refresh), hence the lock around read-modify-write.
     */
    private fun remember(context: Context, id: String, scope: AlertScope): Boolean = synchronized(SEEN_LOCK) {
        val prefs = slotPrefs(context, scope)
        val ledger = NoticeLedger(prefs.getStringSet(SEEN, emptySet()).orEmpty())
        if (!ledger.firstTime(id)) return@synchronized false
        prefs.edit().putStringSet(SEEN, ledger.ids().toSet()).commit()
        true
    }
}

private const val GRADE_LEDGER = "notified-grades-v1.json"

internal fun gradeLedgerFile(context: Context, slot: String = PRIMARY_SLOT) = slotFile(context, slot, GRADE_LEDGER)

/** Null when this install has never recorded grade identities. That is the migration. */
internal fun readGradeLedger(context: Context, slot: String = PRIMARY_SLOT): Set<String>? {
    val file = gradeLedgerFile(context, slot)
    if (!file.isFile) return null
    val obj = runCatching { parseJson(file.readText()) as? JsonValue.Obj }.getOrNull() ?: return null
    if (obj.double("version") != 1.0) return null
    val keys = obj.array("keys")?.items?.mapNotNull { (it as? JsonValue.Str)?.value } ?: return null
    return keys.toSet()
}

internal fun writeGradeLedger(context: Context, keys: Set<String>, slot: String = PRIMARY_SLOT) {
    val body = buildString {
        append("{\"version\":1,\"keys\":[")
        keys.sorted().forEachIndexed { index, key ->
            if (index > 0) append(',')
            append(escapeJson(key))
        }
        append("]}")
    }
    val file = gradeLedgerFile(context, slot)
    file.parentFile?.mkdirs()
    val temporary = java.io.File(file.parentFile, "${file.name}.${System.nanoTime()}.tmp")
    temporary.writeText(body)
    if (!temporary.renameTo(file)) {
        file.writeText(body)
        temporary.delete()
    }
}

internal const val SCHOOL_WORK = "schulnetz"
internal const val SCHOOL_WORK_FAST = "schulnetz-fast"
internal const val SCHOOL_FALLBACK = "schulnetz-fallback"
internal const val SCHOOL_WATCH = "schulnetz-fcm-watch"
internal const val LAST_PUSH_PREF = "last-push-at"
internal const val PROBE_SERVER_AT = "probe-server-at"
internal const val PROBE_RECEIVED_AT = "probe-received-at"
private const val PROBE_LOG = "notification-probe-log.jsonl"
internal const val SCHOOL_FALLBACK_MS = 6 * 60 * 60_000L
internal const val FCM_HEALTHY_MS = 12 * 60 * 60_000L

/** The periodic background check's interval for the chosen mode (see backgroundCheckMinutes). */
fun schoolFallbackIntervalMs(context: Context): Long = backgroundCheckMinutes(backgroundMode(context), pushTrusted(context)) * 60_000L

internal const val BACKGROUND_MODE_PREF = "background-mode"
private const val ARMED_MINUTES_PREF = "school-check-minutes"
internal const val SCHOOL_PUSH = "schulnetz-push"

fun backgroundMode(context: Context): BackgroundMode =
    BackgroundMode.of(context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).getString(BACKGROUND_MODE_PREF, null))

/** Push can reach this device: Firebase runs and the app holds an FCM token (sent to the server on every refresh). */
fun pushReady(context: Context): Boolean =
    firebaseConfigured(context) && !context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).getString("fcm-token", null).isNullOrBlank()

internal const val PUSH_MISSED_PREF = "push-missed-at"
internal const val PUSH_MISSED_MS = 24 * 60 * 60_000L

/**
 * Push is there and has not failed lately. After a periodic check showed news that no push had brought, the checks run often
 * again until the next push arrives (at most a day), so a phone whose pushes get lost does not wait hours for a grade.
 */
fun pushTrusted(context: Context, now: Long = System.currentTimeMillis()): Boolean =
    pushReady(context) && !pushMissedLately(context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).getLong(PUSH_MISSED_PREF, 0L), now)

internal fun pushMissedLately(missedAt: Long, now: Long): Boolean = missedAt > 0L && now - missedAt in 0 until PUSH_MISSED_MS

/** A periodic check showed [shown] notices; a push should have brought them. */
internal fun noteCheckResult(context: Context, shown: Int) {
    if (shown <= 0 || !pushTrusted(context)) return
    context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putLong(PUSH_MISSED_PREF, System.currentTimeMillis()).commit()
    armSchoolDelivery(context)
}

fun setBackgroundMode(context: Context, mode: BackgroundMode) {
    context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putString(BACKGROUND_MODE_PREF, mode.wire).apply()
    armSchoolDelivery(context)
}

fun fcmPushHealthy(lastPushAt: Long, now: Long, firebaseReady: Boolean): Boolean =
    firebaseReady && lastPushAt > 0L && now - lastPushAt in 0 until FCM_HEALTHY_MS

fun deliveryModeLabel(firebaseReady: Boolean, lastPushAt: Long, now: Long): String =
    if (fcmPushHealthy(lastPushAt, now, firebaseReady)) "Instant via push" else "Fallback"

fun cancelSchoolDelivery(context: Context) {
    val work = WorkManager.getInstance(context)
    work.cancelUniqueWork(SCHOOL_WORK)
    work.cancelUniqueWork(SCHOOL_WORK_FAST)
    work.cancelUniqueWork(SCHOOL_FALLBACK)
    work.cancelUniqueWork(SCHOOL_WATCH)
    context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().remove(ARMED_MINUTES_PREF).apply()
}

fun firebaseConfigured(context: Context): Boolean =
    context.resources.getIdentifier("google_app_id", "string", context.packageName) != 0

/** Starts Firebase only when the Google Services plugin generated an app id. */
fun prepareFirebase(context: Context): Boolean {
    if (!firebaseConfigured(context)) return false
    return runCatching {
        if (FirebaseApp.getApps(context).isEmpty()) FirebaseApp.initializeApp(context)
        FirebaseApp.getApps(context).isNotEmpty()
    }.getOrDefault(false)
}

fun requestFcmToken(context: Context) {
    if (!prepareFirebase(context)) return
    val app = context.applicationContext as? CompanionApplication ?: return
    runCatching {
        FirebaseMessaging.getInstance().token.addOnSuccessListener { token ->
            if (!token.isNullOrBlank()) app.graph.scope.launch { app.graph.registerFcmToken(token) }
        }
    }
}

fun configurePushDelivery(context: Context) {
    CompanionAlerts.retireLegacyPush(context)
    armSchoolDelivery(context)
    requestFcmToken(context)
}

private fun schoolConstraints() = Constraints.Builder()
    .setRequiredNetworkType(NetworkType.CONNECTED)
    .setRequiresBatteryNotLow(true)
    .build()

internal fun linkedForPush(context: Context): Boolean {
    val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    if (!prefs.getBoolean("school-linked", false) && !prefs.getString("push-topic", null).isNullOrBlank()) {
        prefs.edit().putBoolean("school-linked", true).remove("push-topic").remove("push-server").apply()
    }
    // Any server-linked connection keeps push delivery armed.
    val slots = parseConnectionRegistry(prefs.getString(CompanionGraph.CONNECTIONS_PREF, null))?.connections
        ?.filter { it.provider == SchoolProvider.SCHULNETZ }?.map { it.slot } ?: listOf(PRIMARY_SLOT)
    return slots.ifEmpty { listOf(PRIMARY_SLOT) }.any { slot ->
        val scoped = SlotPrefs(prefs, slot)
        scoped.getBoolean("school-linked", false) && !scoped.getBoolean("school-disconnected", false)
    }
}

internal data class LockScreenNotice(val visibility: Int, val publicTitle: String, val publicText: String)

internal fun lockScreenNotice(): LockScreenNotice = LockScreenNotice(
    NotificationCompat.VISIBILITY_PRIVATE,
    "Neue Schulnetz-Meldung",
    "Neue Schulnetz-Meldung",
)

/**
 * One periodic background check, only while a connection is linked. It asks the Kanti+ server for its
 * change feed (never Schulnetz), needs a network and a battery that is not low, and WorkManager may
 * batch it with other jobs (flex) and defer it in Doze. Push is the fast path; this check catches a
 * missed push. KEEP leaves a running schedule alone; UPDATE applies a new interval (mode, push).
 */
internal fun armSchoolDelivery(context: Context) {
    val work = WorkManager.getInstance(context)
    if (!linkedForPush(context)) {
        cancelSchoolDelivery(context)
        return
    }
    // Earlier versions armed a 12-hour watch instead of a steady check.
    work.cancelUniqueWork(SCHOOL_WATCH)
    val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    val minutes = backgroundCheckMinutes(backgroundMode(context), pushTrusted(context))
    val request = PeriodicWorkRequestBuilder<SchulnetzWorker>(minutes, TimeUnit.MINUTES, backgroundFlexMinutes(minutes), TimeUnit.MINUTES)
        .setConstraints(schoolConstraints())
        .build()
    val changed = prefs.getLong(ARMED_MINUTES_PREF, 0L) != minutes
    work.enqueueUniquePeriodicWork(SCHOOL_FALLBACK, if (changed) ExistingPeriodicWorkPolicy.UPDATE else ExistingPeriodicWorkPolicy.KEEP, request)
    if (changed) prefs.edit().putLong(ARMED_MINUTES_PREF, minutes).apply()
}

/**
 * The push's own pull did not finish (no network yet, timeout): one more try as soon as the network
 * allows. Expedited on Android 12 and later; older versions would need a foreground service for
 * expedited work, so they get ordinary one-off work. One unique name per connection: a newer push
 * replaces a waiting try instead of adding another.
 */
fun enqueuePushSync(context: Context, route: String?) {
    val builder = OneTimeWorkRequestBuilder<SchoolPushWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setInputData(workDataOf("route" to route.orEmpty()))
        .setBackoffCriteria(androidx.work.BackoffPolicy.EXPONENTIAL, 30, TimeUnit.SECONDS)
    if (android.os.Build.VERSION.SDK_INT >= 31) builder.setExpedited(androidx.work.OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
    WorkManager.getInstance(context).enqueueUniqueWork(pushWorkName(route), ExistingWorkPolicy.REPLACE, builder.build())
}

/** After a "reauth" push: read Schulnetz on the phone and hand the server fresh cookies (SignInHealWorker). */
fun enqueueSignInHeal(context: Context, route: String?) {
    val builder = OneTimeWorkRequestBuilder<SignInHealWorker>()
        .setConstraints(Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build())
        .setInputData(workDataOf("route" to route.orEmpty()))
    if (android.os.Build.VERSION.SDK_INT >= 31) builder.setExpedited(androidx.work.OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST)
    WorkManager.getInstance(context).enqueueUniqueWork("$SIGN_IN_HEAL-${route.orEmpty()}", ExistingWorkPolicy.KEEP, builder.build())
}

internal const val SIGN_IN_HEAL = "kanti-sign-in-heal"

class SignInHealWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        val route = inputData.getString("route")?.takeIf { it.isNotBlank() }
        // A whole read with the Microsoft chain can take a minute; the read's own rules decide about the alert.
        withTimeoutOrNull(150_000) { runCatching { app.graph.healServerSignOut(route) } }
        return Result.success()
    }
}

internal fun pushWorkName(route: String?): String = if (route.isNullOrBlank()) SCHOOL_PUSH else "$SCHOOL_PUSH-$route"

class SchoolPushWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        val route = inputData.getString("route")?.takeIf { it.isNotBlank() }
        val ok = withTimeoutOrNull(20_000) { app.graph.pullChangeDelta(route) } == true
        return if (ok || runAttemptCount >= 3) Result.success() else Result.retry()
    }
}

fun notePushReceived(context: Context) {
    context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
        .edit().putLong(LAST_PUSH_PREF, System.currentTimeMillis()).remove(PUSH_MISSED_PREF).apply()
    armSchoolDelivery(context)
}

/** Sends the authenticated probe after a short wait, including if the app left Recents. */
class ProbeDeliveryWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        if (!app.graph.diagnosticMode()) return Result.success()
        val scenario = inputData.getString("scenario") ?: "standard"
        val auth = runCatching { app.graph.schoolAuth() }.getOrNull() ?: return Result.success()
        val token = app.graph.fcmToken().orEmpty()
        if (token.isBlank()) return Result.success()
        return try {
            val ack = app.graph.client.probePush(auth, token, scenario)
            DiagnosticTrace.record("push", "delayed", 0, "ok", ack.correlation.take(40))
            Result.success()
        } catch (error: Exception) {
            DiagnosticTrace.record("push", "delayed", 0, "error", error.javaClass.simpleName)
            Result.success()
        }
    }
}

fun scheduleDelayedProbe(context: Context, scenario: String) {
    val name = when (scenario) {
        "duplicate", "reorder" -> scenario
        else -> "standard"
    }
    val request = OneTimeWorkRequestBuilder<ProbeDeliveryWorker>()
        .setInitialDelay(25, TimeUnit.SECONDS)
        .setInputData(workDataOf("scenario" to name))
        .build()
    WorkManager.getInstance(context).enqueueUniqueWork("kanti-probe-delay", ExistingWorkPolicy.REPLACE, request)
}

/** The periodic background check: the server's change feed for every connection (never Schulnetz). */
class SchulnetzWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        val before = CompanionAlerts.shownNotices()
        withTimeoutOrNull(20_000) { app.graph.pullChangeDelta() }
        // The app in front pulls by itself, so its notices say nothing about push.
        if (!app.graph.inForeground) noteCheckResult(applicationContext, CompanionAlerts.shownNotices() - before)
        return Result.success()
    }
}

/** Fires only after a long quiet stretch, then starts the slow fallback. */
/**
 * The TAM check chain: one read of every TAM connection (light), then the next check is queued with the delay
 * [tamNextCheckMs] gives (every 20 min on school days 07:00-18:00, every 3 h otherwise, nothing at night).
 * There is no exact or waking alarm; WorkManager runs it when the network is there and the battery is not low.
 */
class TamCheckWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        if (!app.graph.hasTamConnection()) return Result.success()
        runCatching { app.graph.refreshTamConnections("tam-background", light = true) }
        // Last, so a check that was cut short still queues the next one.
        enqueueTamCheck(applicationContext, app.graph.tamNextCheckDelayMs(), replace = true)
        return Result.success()
    }
}

/** The 12-hour safety job: it only starts the chain again when it is missing. */
class TamRefreshWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        val app = applicationContext as? CompanionApplication ?: return Result.success()
        if (!app.graph.hasTamConnection()) return Result.success()
        val infos = runCatching { WorkManager.getInstance(applicationContext).getWorkInfosForUniqueWork(TAM_CHECK).get() }.getOrNull().orEmpty()
        if (infos.none { !it.state.isFinished }) enqueueTamCheck(applicationContext, app.graph.tamNextCheckDelayMs(), replace = false)
        return Result.success()
    }
}

internal const val TAM_REFRESH = "kanti-tam-refresh"
internal const val TAM_CHECK = "kanti-tam-check"
internal const val TAM_SAFETY_HOURS = 12L

/** Queues the next TAM check [delayMs] from now. [replace]: the chain's own next link; otherwise only when none is queued. */
internal fun enqueueTamCheck(context: Context, delayMs: Long, replace: Boolean) {
    val request = OneTimeWorkRequestBuilder<TamCheckWorker>()
        .setInitialDelay(delayMs.coerceAtLeast(60_000L), TimeUnit.MILLISECONDS)
        .setConstraints(schoolConstraints())
        .build()
    WorkManager.getInstance(context).enqueueUniqueWork(TAM_CHECK, if (replace) ExistingWorkPolicy.REPLACE else ExistingWorkPolicy.KEEP, request)
}

/** Keeps the TAM check chain and its 12-hour safety job armed while a TAM connection exists; cancels both when none is left. */
internal fun armTamRefresh(context: Context, any: Boolean) {
    val work = WorkManager.getInstance(context)
    if (!any) {
        work.cancelUniqueWork(TAM_REFRESH)
        work.cancelUniqueWork(TAM_CHECK)
        return
    }
    val safety = androidx.work.PeriodicWorkRequestBuilder<TamRefreshWorker>(TAM_SAFETY_HOURS, TimeUnit.HOURS)
        .setConstraints(schoolConstraints())
        .build()
    // UPDATE: an install that still has the old 3-hour job gets the 12-hour one.
    work.enqueueUniquePeriodicWork(TAM_REFRESH, androidx.work.ExistingPeriodicWorkPolicy.UPDATE, safety)
    val delay = tamNextCheckMs(java.time.ZonedDateTime.now(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE), lessonsToday = false, holiday = false, mode = backgroundMode(context))
    enqueueTamCheck(context, delay, replace = false)
}

/** Armed by versions before beta.22; a queued one now only re-arms the steady check. */
class FcmWatchWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result {
        armSchoolDelivery(applicationContext)
        return Result.success()
    }
}

class CompanionFcmService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        val app = applicationContext as? CompanionApplication ?: return
        app.graph.scope.launch { app.graph.registerFcmToken(token) }
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val app = applicationContext as? CompanionApplication ?: return
        // The notice comes first; booking the push (and the job schedule behind it) waits until it is on the screen.
        try { deliver(app, message) } finally { notePushReceived(applicationContext) }
    }

    private fun deliver(app: CompanionApplication, message: RemoteMessage) {
        CompanionAlerts.ensureChannels(applicationContext)
        if (message.data["probe"] == "1") {
            val serverAt = message.data["serverAt"].orEmpty()
            if (serverAt.isNotBlank()) {
                applicationContext.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
                    .edit()
                    .putString(PROBE_SERVER_AT, serverAt)
                    .putLong(PROBE_RECEIVED_AT, System.currentTimeMillis())
                    .apply()
            }
            val correlation = message.data["correlation"].orEmpty()
            val detail = if (correlation.matches(Regex("^probe:[0-9]{1,20}$"))) correlation else "probe"
            DiagnosticTrace.record("push", "receipt", 0, "ok", detail)
        }
        when (message.data["event"].orEmpty()) {
            // Data-only message. Foreground and background both reach pullChangeDelta, which filters before display.
            // The push names its connection by route key; pull only that one.
            // The pull runs right here (a high-priority message gives the app a few seconds); when it
            // does not finish, expedited work tries again as soon as the network allows.
            "sync" -> {
                val route = message.data["route"]
                // The notices themselves, sealed for this device: shown right away, with no request
                // first (the grade promise). Older servers send none; the pull below shows them then.
                val sealed = message.data["n"].orEmpty()
                if (sealed.isNotBlank() && message.data["v"] == "1") {
                    val opened = openPushPayload(app.graph.pushKey(), sealed)
                    if (opened != null) runBlocking { withTimeoutOrNull(4_000) { app.graph.showPushedChanges(route, opened) } }
                    DiagnosticTrace.record("push", "sealed", 0, if (opened != null) "ok" else "unopened", if (message.data["more"] == "1") "more" else "all")
                }
                // Then the change cursor, the snapshot and the widgets; already shown notices stay single.
                val ok = runBlocking { withTimeoutOrNull(8_000) { app.graph.pullChangeDelta(route) } } == true
                if (!ok) enqueuePushSync(applicationContext, route)
            }
            // Silent data push: a tracked trip changed. Refresh the board and the widget; the alert itself, when there is one,
            // comes as an ordinary notice through the change feed.
            "commute" -> runBlocking {
                withTimeoutOrNull(8_000) {
                    app.graph.awaitBoot()
                    app.graph.commute.loadCache()
                    app.graph.commute.refresh(force = true)
                }
            }
            // The server lost its own sign-in. The phone repairs it silently with its own (the same
            // Microsoft sign-in); it asks the user only when its own silent sign-in fails too.
            "reauth" -> enqueueSignInHeal(applicationContext, message.data["route"])
            // The server asks again (silently, FCM only) while its own sign-in stays broken.
            "heal" -> enqueueSignInHeal(applicationContext, message.data["route"])
            "reauth-soon" -> CompanionAlerts.showReauthSoon(applicationContext, runBlocking { app.graph.alertScopeForRoute(message.data["route"]) })
            "test" -> CompanionAlerts.showTest(applicationContext)
        }
    }
}

class WidgetTickReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        // The minute tick also fires while Kanti+ is open: the redraw runs on the widget's own thread, not between frames.
        val pending: PendingResult? = goAsync()
        NextLessonWidget.post(context) { pending?.finish() }
    }
}

class NextLessonWidget : android.appwidget.AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val pending: PendingResult? = goAsync()
        val app = context.applicationContext
        worker.execute { try { runCatching { update(app, manager, ids) } } finally { pending?.finish() } }
    }

    override fun onAppWidgetOptionsChanged(context: Context, manager: AppWidgetManager, id: Int, newOptions: Bundle) {
        val pending: PendingResult? = goAsync()
        val app = context.applicationContext
        worker.execute { try { runCatching { update(app, manager, intArrayOf(id)) } } finally { pending?.finish() } }
    }

    override fun onDisabled(context: Context) {
        context.getSystemService(AlarmManager::class.java)?.cancel(widgetTickIntent(context))
    }

    companion object {
        /** All drawing runs here, one redraw at a time, never on the main thread. */
        private val worker = java.util.concurrent.Executors.newSingleThreadExecutor { runnable -> Thread(runnable, "lesson-widget").apply { isDaemon = true } }

        /** Redraws every placed widget on the widget thread. Callable from any thread; returns at once. */
        fun update(context: Context) = post(context) {}

        /** Redraws on the widget thread, then runs [done] (also when drawing failed). */
        internal fun post(context: Context, done: () -> Unit) {
            val app = context.applicationContext
            worker.execute {
                try {
                    runCatching {
                        val manager = AppWidgetManager.getInstance(app)
                        val ids = manager.getAppWidgetIds(ComponentName(app, NextLessonWidget::class.java))
                        // No widget placed: nothing to read or draw, only a stale tick alarm to drop.
                        if (ids.isEmpty()) app.getSystemService(AlarmManager::class.java)?.cancel(widgetTickIntent(app))
                        else update(app, manager, ids)
                    }
                } finally { done() }
            }
        }

        /** Tests: waits until every redraw queued so far has finished. */
        internal fun awaitIdle() { worker.submit {}.get(30, TimeUnit.SECONDS) }

        /** What the widget reads: the shown connection's snapshot, hidden lessons, the compact setting, and when a sign-in was last asked for. */
        internal class WidgetData(
            val snapshot: SchulnetzSnapshot?,
            val hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>,
            val compact: Boolean,
            val reauthAt: Long = 0L,
            val demo: Boolean = false,
        )

        /** The parsed snapshots of the last draw, kept while their files are unchanged: the countdown redraws each minute without parsing again. */
        private class Parsed(val modified: Long, val length: Long, val snapshot: SchulnetzSnapshot?)
        private val parsed = java.util.concurrent.ConcurrentHashMap<String, Parsed>()
        /** The common view of the last draw, kept while every school's snapshot is the same. */
        @Volatile private var together: ch.fasrv.fanotes.schulnetz.CombinedSchools? = null

        private fun cachedSnapshot(file: java.io.File): SchulnetzSnapshot? {
            if (!file.isFile) { parsed.remove(file.path); return null }
            val modified = file.lastModified()
            val length = file.length()
            parsed[file.path]?.takeIf { it.modified == modified && it.length == length }?.let { return it.snapshot }
            val snapshot = file.readText().let { parseNormalizedSnapshot(it) }
            parsed[file.path] = Parsed(modified, length, snapshot)
            return snapshot
        }

        internal fun loadData(context: Context): WidgetData {
            val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
            val demo = prefs.getBoolean(CompanionGraph.DEMO_PREF, false)
            // Demo mode never writes the cache; the widget builds the same invented week itself.
            // The widget shows the connection the app shows, from that connection's own cache.
            val slot = prefs.getString(CompanionGraph.ACTIVE_SLOT_PREF, PRIMARY_SLOT).orEmpty()
            if (!demo) togetherData(context, prefs)?.let { return it }
            parsed.keys.retainAll(setOf(CompanionGraph.snapshotFile(context, slot).path))
            together = null
            val snapshot = if (demo) ch.fasrv.fanotes.schulnetz.demoSnapshot(java.time.LocalDate.now(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE))
                else cachedSnapshot(CompanionGraph.snapshotFile(context, slot))
            return WidgetData(snapshot, hiddenOf(context, slot), compact(context), if (demo) 0L else prefs.getLong(widgetReauthKey(slot), 0L), demo)
        }

        private fun hiddenOf(context: Context, slot: String): List<ch.fasrv.fanotes.schulnetz.HiddenLesson> =
            java.io.File(context.filesDir, "vault/${slotVaultPath(slot, CompanionGraph.HIDDEN_PATH)}").takeIf { it.isFile }?.readText()?.let { parseHiddenLessons(it) }.orEmpty()

        private fun compact(context: Context): Boolean =
            java.io.File(context.filesDir, "vault/${CompanionGraph.DESK_PATH}").takeIf { it.isFile }?.readText()?.let { parseDeskPrefs(it) }?.widgetCompact == true

        /** Every school's lessons in one widget while the app shows them together; null when it shows one connection. */
        private fun togetherData(context: Context, prefs: android.content.SharedPreferences): WidgetData? {
            val registry = parseConnectionRegistry(prefs.getString(CompanionGraph.CONNECTIONS_PREF, null))?.takeIf { it.showsAll } ?: return null
            val parts = registry.connections.mapNotNull { connection ->
                cachedSnapshot(CompanionGraph.snapshotFile(context, connection.slot))?.let { ch.fasrv.fanotes.schulnetz.SchoolPart(connection.slot, connection.label, it) }
            }
            if (parts.isEmpty()) return null
            val known = together
            val same = known != null && known.parts.size == parts.size && known.parts.zip(parts).all { (a, b) -> a.slot == b.slot && a.label == b.label && a.snapshot === b.snapshot }
            val view = if (same) known else ch.fasrv.fanotes.schulnetz.CombinedSchools(parts).also { together = it }
            // One school that asks for a sign-in is enough, but only when its own last read is older than that.
            val asks = parts.any { part -> prefs.getLong(widgetReauthKey(part.slot), 0L) > (snapshotInstant(part.snapshot.fetchedAt)?.toEpochMilli() ?: 0L) }
            return WidgetData(view.snapshot, view.hidden(parts.associate { it.slot to hiddenOf(context, it.slot) }), compact(context), if (asks) Long.MAX_VALUE else 0L)
        }

        /**
         * The full year's lessons merged with exams and hiding rules, kept while the snapshot and the hidden lessons are the
         * same: the minute tick only needs the rows of now, not the merge of every lesson of the year again.
         */
        private class Merged(val snapshot: SchulnetzSnapshot, val hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, val zone: ZoneId, val events: List<ch.fasrv.fanotes.schulnetz.AgendaEvent>)
        @Volatile private var merged: Merged? = null

        private fun mergedFor(snapshot: SchulnetzSnapshot, hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, zone: ZoneId): List<ch.fasrv.fanotes.schulnetz.AgendaEvent> {
            merged?.takeIf { it.snapshot === snapshot && it.zone == zone && it.hidden == hidden }?.let { return it.events }
            return ch.fasrv.fanotes.schulnetz.mergedScheduleEvents(snapshot.events, snapshot.exams, hidden, zone).also { merged = Merged(snapshot, hidden, zone, it) }
        }

        internal fun rowsFor(data: WidgetData, zone: ZoneId = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE, now: java.time.Instant = java.time.Instant.now()): List<ch.fasrv.fanotes.schulnetz.WidgetRow> =
            data.snapshot?.let { ch.fasrv.fanotes.schulnetz.widgetRowsOf(mergedFor(it, data.hidden, zone), now, zone) }.orEmpty()

        /** Freshness and the next exam, for the footer. Pure apart from the clock, so tests can drive it. */
        internal fun extrasFor(data: WidgetData, today: java.time.LocalDate, now: java.time.Instant, zone: ZoneId = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE): LessonExtras {
            val snapshot = data.snapshot ?: return LessonExtras()
            val fetched = snapshotInstant(snapshot.fetchedAt)
            // Asked to sign in after the last good read: the cached timetable is getting old.
            val reauth = data.reauthAt > 0L && (fetched == null || data.reauthAt > fetched.toEpochMilli())
            val updated = if (!data.demo && fetched != null && now.toEpochMilli() - fetched.toEpochMilli() > WIDGET_STALE_MS)
                fetched.atZone(zone).format(DateTimeFormatter.ofPattern("EEE HH:mm", java.util.Locale.getDefault())) else ""
            val exam = nextExamFor(snapshot, data.hidden, today, zone)
            return LessonExtras(reauth, updated, exam)
        }

        /** The footer's next exam changes with the day, the snapshot or the hidden lessons, not every minute. */
        private class Exam(val snapshot: SchulnetzSnapshot, val hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, val today: java.time.LocalDate, val zone: ZoneId, val exam: ch.fasrv.fanotes.schulnetz.WidgetExam?)
        @Volatile private var exam: Exam? = null

        private fun nextExamFor(snapshot: SchulnetzSnapshot, hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, today: java.time.LocalDate, zone: ZoneId): ch.fasrv.fanotes.schulnetz.WidgetExam? {
            exam?.takeIf { it.snapshot === snapshot && it.today == today && it.zone == zone && it.hidden == hidden }?.let { return it.exam }
            return ch.fasrv.fanotes.schulnetz.nextWidgetExam(snapshot.events, snapshot.exams, hidden, today, zone).also { exam = Exam(snapshot, hidden, today, zone, it) }
        }

        /** Draws [ids] now, on the calling thread: only the widget thread calls it. */
        internal fun update(context: Context, manager: AppWidgetManager, ids: IntArray) {
            val data = loadData(context)
            val snapshot = data.snapshot
            val zone = ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
            val now = java.time.Instant.now()
            val rows = rowsFor(data, zone, now)
            val today = java.time.LocalDate.now(zone)
            val content = lessonWidgetContent(snapshot, rows, today)
            val extras = extrasFor(data, today, now, zone)
            val portrait = context.resources.configuration.orientation != Configuration.ORIENTATION_LANDSCAPE
            ids.forEach { id ->
                val options = runCatching { manager.getAppWidgetOptions(id) }.getOrNull()
                val (width, height) = if (options == null) 180 to 110 else widgetSizeDp(
                    options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_WIDTH, 0),
                    options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_WIDTH, 0),
                    options.getInt(AppWidgetManager.OPTION_APPWIDGET_MIN_HEIGHT, 0),
                    options.getInt(AppWidgetManager.OPTION_APPWIDGET_MAX_HEIGHT, 0),
                    portrait,
                )
                // The compact setting keeps the one-line layout at every size.
                val variants = lessonWidgetVariants(context, id, content, rows, today, now, extras)
                val views = responsiveViews(variants, width, height, forced = variants.first().takeIf { data.compact })
                manager.updateAppWidget(id, views)
            }
            scheduleWidgetTick(context, snapshot, data.hidden, zone, (content as? LessonWidgetContent.Next)?.row, now)
        }

        /**
         * One non-waking alarm: at the next minute flip while the shown lesson counts down or runs (so "in 12 min" and the
         * progress stay true while the screen is on; nothing fires while it is off, and a flip missed meanwhile is drawn the
         * moment the screen comes on), else at the next lesson boundary or when the countdown begins. Placed so it is never
         * late ([scheduleWidgetAlarm], WidgetSchedule.kt).
         */
        private fun scheduleWidgetTick(context: Context, snapshot: SchulnetzSnapshot?, hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>, zone: ZoneId, hero: ch.fasrv.fanotes.schulnetz.WidgetRow?, now: java.time.Instant) {
            val pending = widgetTickIntent(context)
            val ids = AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, NextLessonWidget::class.java))
            if (ids.isEmpty()) {
                scheduleWidgetAlarm(context, pending, null)
                return
            }
            val boundary = snapshot?.let { nextLessonBoundary(mergedFor(it, hidden, zone), now, zone) }
            val counting = hero?.takeIf { !it.nextDay }
            val at = ch.fasrv.fanotes.schulnetz.lessonWidgetTickAt(counting?.startsAt, counting?.endsAt, boundary, now)
            scheduleWidgetAlarm(context, pending, lessonAlarmAt(lessonTickOrMidnight(at, now, zone)), now.toEpochMilli())
        }

        private val CLOCK: DateTimeFormatter = DateTimeFormatter.ofPattern("HH:mm")
    }
}

/** Per connection: when a sign-in was last asked for. The widget's footer asks too while no newer read has come in. */
internal fun widgetReauthKey(slot: String) = "widget-reauth-at-$slot"

/** The timetable is called old in the widget after a day without a read. */
internal const val WIDGET_STALE_MS = 24 * 3_600_000L

private fun snapshotInstant(raw: String): java.time.Instant? =
    if (raw.isBlank()) null else runCatching { java.time.Instant.parse(raw) }.getOrNull() ?: runCatching { java.time.OffsetDateTime.parse(raw).toInstant() }.getOrNull()

private fun widgetTickIntent(context: Context): PendingIntent =
    PendingIntent.getBroadcast(
        context,
        7,
        Intent(context, WidgetTickReceiver::class.java),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
    )
