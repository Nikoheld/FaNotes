package ch.fasrv.fanotes.companion

import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** POST /refresh of [SchulnetzClient.serverRead] against a fake server (synthetic data). Robolectric: the client sends the app language. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class SchulnetzServerReadTest {
    private val auth = SchoolAuth(token = "t", accountId = "a", guest = false)

    private fun client(code: Int, text: String, seen: MutableList<String> = mutableListOf()): SchulnetzClient {
        val fake = Interceptor { chain ->
            seen += chain.request().method + " " + chain.request().url.encodedPath
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("x")
                .body(text.toResponseBody("application/json".toMediaType())).build()
        }
        return SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } }
    }

    @Test fun aFreshServerReadIsParsed() {
        val seen = mutableListOf<String>()
        val read = client(200, """{"ok":true,"read":true,"needsReauth":false,"revision":42,"lastPollAt":"2026-12-10T08:00:00Z","lastError":""}""", seen).serverRead(auth)
        assertEquals(ServerRead(ok = true, read = true, needsReauth = false, revision = 42L, lastError = ""), read)
        assertTrue(seen.single().startsWith("POST ") && seen.single().endsWith("/refresh"))
    }

    @Test fun aSignedOutServerIsReported() {
        val read = client(200, """{"ok":false,"read":false,"needsReauth":true,"revision":7,"lastError":"microsoft"}""").serverRead(auth)!!
        assertEquals(false, read.ok)
        assertEquals(true, read.needsReauth)
        assertEquals("microsoft", read.lastError)
    }

    @Test fun unavailableAnswersAreNull() {
        for (code in listOf(404, 409, 429, 503)) assertNull("http $code", client(code, """{"error":"x"}""").serverRead(auth))
        assertNull(client(200, "<html>garbage</html>").serverRead(auth))
        assertNull(client(200, """{"read":true}""").serverRead(auth))
    }
}
