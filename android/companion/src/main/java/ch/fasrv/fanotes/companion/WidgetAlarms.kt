package ch.fasrv.fanotes.companion

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.os.Build
import android.os.PowerManager

/**
 * The widgets' one alarm each: non-waking (RTC), so it never wakes the phone; one that came due while the phone slept is
 * delivered at wake-up. Exact where the system allows it without asking (before Android 12, or when the exact-alarm access
 * happens to be granted); otherwise inexact, placed by [inexactTriggerFor] so it is never late. Null [atMs] cancels it.
 */
internal fun scheduleWidgetAlarm(context: Context, pending: PendingIntent, atMs: Long?, nowMs: Long = System.currentTimeMillis()) {
    val alarm = context.getSystemService(AlarmManager::class.java) ?: return
    if (atMs == null) { alarm.cancel(pending); return }
    try {
        if (Build.VERSION.SDK_INT < 31 || alarm.canScheduleExactAlarms()) {
            try { alarm.setExact(AlarmManager.RTC, atMs, pending); return } catch (_: SecurityException) {}
        }
        alarm.set(AlarmManager.RTC, inexactTriggerFor(atMs, nowMs), pending)
    } catch (_: Exception) {
        alarm.cancel(pending)
    }
}

/** The screen is on (the user can see the widgets). */
internal fun screenInteractive(context: Context): Boolean =
    context.getSystemService(PowerManager::class.java)?.isInteractive ?: true

/** A network that reaches the internet. */
internal fun networkOnline(context: Context): Boolean {
    val manager = context.getSystemService(ConnectivityManager::class.java) ?: return true
    val caps = runCatching { manager.getNetworkCapabilities(manager.activeNetwork) }.getOrNull() ?: return false
    return caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)
}

/** A Samsung phone with a Kanti+ widget on the home screen: the settings then explain Samsung's sleeping apps. */
internal fun samsungWithWidgets(context: Context): Boolean {
    if (!Build.MANUFACTURER.equals("samsung", ignoreCase = true)) return false
    val manager = runCatching { android.appwidget.AppWidgetManager.getInstance(context) }.getOrNull() ?: return false
    return listOf(CommuteWidget::class.java, NextLessonWidget::class.java).any {
        runCatching { manager.getAppWidgetIds(android.content.ComponentName(context, it)).isNotEmpty() }.getOrDefault(false)
    }
}
