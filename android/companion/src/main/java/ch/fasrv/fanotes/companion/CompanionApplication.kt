package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import kotlinx.coroutines.launch

class CompanionApplication : Application() {
    lateinit var graph: CompanionGraph
        private set

    override fun attachBaseContext(base: Context) {
        super.attachBaseContext(AppLanguage.wrap(base))
    }

    override fun onCreate() {
        super.onCreate()
        // Debug builds die on network I/O on the main thread, so such a bug shows up at once in testing.
        if (BuildConfig.DEBUG) {
            android.os.StrictMode.setThreadPolicy(
                android.os.StrictMode.ThreadPolicy.Builder()
                    .detectNetwork()
                    .penaltyLog()
                    .penaltyDeath()
                    .build(),
            )
        }
        AppLanguage.install(this)
        if (android.os.Build.VERSION.SDK_INT >= 28) {
            android.webkit.WebView.setDataDirectorySuffix("schulnetz")
        }
        // No CookieManager here: WebView accepts cookies by default, and touching it loads the whole WebView engine on
        // the main thread at every process start (also for a widget tick, a push or a background job). The sign-in and
        // the Schulnetz reads load it when they need it.
        graph = CompanionGraph(this)
        graph.restoreDiagnosticTrace()
        installCrashLog()
        CompanionAlerts.ensureChannels(this)
        prepareFirebase(this)
        graph.startFanoteUpkeep()
        graph.scope.launch {
            // Only for the log; it asks the system for the last exit and may read its trace, so not before the first frame.
            runCatching { graph.notePreviousExit() }
            graph.recordOpenToday()
            // boot() also retires the legacy push channel and jobs (configurePushDelivery).
            graph.boot()
        }
    }

    private fun installCrashLog() {
        val next = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            runCatching {
                graph.schulnetzLog.crash(
                    BuildConfig.VERSION_NAME,
                    BuildConfig.VERSION_CODE,
                    thread.name,
                    error,
                    graph.trail.snapshot(),
                )
            }
            if (next != null) next.uncaughtException(thread, error)
            else android.os.Process.killProcess(android.os.Process.myPid())
        }
    }
}
