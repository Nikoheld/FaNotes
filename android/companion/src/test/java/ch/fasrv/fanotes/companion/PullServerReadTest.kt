package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.SCHULNETZ_API_PATH
import kotlinx.coroutines.runBlocking
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.CopyOnWriteArrayList

/**
 * Pull-to-refresh on a server-linked connection whose server sign-in works: the server reads Schulnetz
 * (POST /refresh) and the app takes its copy; the phone's slow own read is not awaited in the pull.
 * Fake Kanti+ server, synthetic data, no Schulnetz.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class PullServerReadTest {
    private val seen = CopyOnWriteArrayList<String>()

    private fun fakeServer(fetchedAt: String) = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath.removePrefix(SCHULNETZ_API_PATH)
        seen += "${request.method} $path"
        val body = when {
            request.method == "POST" && path == "/guest" -> """{"accountId":"0123456789abcdef0123456789abcdef","token":"${"g".repeat(43)}"}"""
            request.method == "POST" && path == "/refresh" -> """{"ok":true,"read":true,"needsReauth":false,"revision":5,"lastPollAt":"$fetchedAt","lastError":""}"""
            request.method == "GET" && path == "/changes" -> """{"changes":[]}"""
            request.method == "GET" && path == "/snapshot" -> """{"revision":5,"fetchedAt":"$fetchedAt","grades":[],"events":[],"exams":[],"absences":[],"homework":[],"messages":[],"vacations":[],"konto":[],"kontoSaldo":"","startMessages":[]}"""
            request.method == "GET" && path == "/status" -> """{"linked":true,"needsReauth":false,"revision":5,"mode":"web"}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x")
            .body(body.toResponseBody("application/json".toMediaType())).build()
    }

    @Test fun aPullAsksTheServerToReadAndDoesNotWaitForTheOwnRead() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        AppLanguage.choose("en")
        val now = System.currentTimeMillis()
        // A connection the server reads; the phone's own read ran recently, so nothing starts it afterwards.
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit()
            .putBoolean("school-linked", true)
            .putLong("last-own-read", now)
            .commit()
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        val client = SchulnetzClient(OkHttpClient.Builder().addInterceptor(fakeServer(java.time.Instant.ofEpochMilli(now).toString())).build())
        val graph = CompanionGraph(app, client)
        graph.commuteRequestsAllowed = false
        var result: Boolean? = null
        var failure: Throwable? = null
        val worker = Thread {
            try {
                result = runBlocking {
                    // CompanionApplication boots the graph on a phone.
                    graph.boot()
                    seen.clear()
                    graph.syncOnForeground("pull", force = true)
                }
            } catch (error: Throwable) { failure = error }
        }
        worker.start()
        val until = System.currentTimeMillis() + 20_000
        while (worker.isAlive) {
            if (System.currentTimeMillis() > until) fail("the pull did not finish: $seen\n" + worker.stackTrace.take(25).joinToString("\n"))
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        failure?.let { throw it }
        assertEquals(true, result)
        val calls = seen.toList()
        val refresh = calls.indexOf("POST /refresh")
        assertTrue("the pull asked the server to read: $calls", refresh >= 0)
        assertTrue("the server's new copy was taken after its read: $calls", calls.subList(refresh, calls.size).contains("GET /snapshot"))
        assertTrue("the phone's own read (status, then Schulnetz) was not awaited: $calls", "GET /status" !in calls)
    }
}
