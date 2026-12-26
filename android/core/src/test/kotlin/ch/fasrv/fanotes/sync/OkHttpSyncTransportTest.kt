package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.SyncDocumentLimitException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer
import okhttp3.mockwebserver.SocketPolicy
import java.util.concurrent.TimeUnit
import kotlin.test.AfterTest
import kotlin.test.BeforeTest
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** The real OkHttp transport against a local HTTP server (N1-AS1, N1-AS2, N1-AS4). */
class OkHttpSyncTransportTest {
    private lateinit var server: MockWebServer
    private val session = SyncSession("account", "device", "token", "", "ada@example.com")

    @BeforeTest
    fun start() {
        server = MockWebServer()
        server.start()
    }

    @AfterTest
    fun stop() {
        server.shutdown()
    }

    private fun origin() = server.url("/").toString().trimEnd('/')

    private fun api(timeoutMs: Long = SYNC_REQUEST_TIMEOUT_MS) = SyncApi(OkHttpSyncTransport(plainHttpTestClient(), defaultHeaders = { emptyMap() }), origin(), timeoutMs)

    @Test
    fun accountDeletionSendsTheAuthKeyInTheDeleteBody() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("{}"))
        api().deleteAccount(session, "secret-auth-key")
        val request = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("DELETE", request.method)
        assertEquals("/api/v1/sync/account", request.path)
        assertEquals("""{"authKey":"secret-auth-key"}""", request.body.readUtf8())
        assertEquals("Bearer token", request.getHeader("Authorization"))
    }

    @Test
    fun aFileDeleteStillSendsItsHeadersAndAGetSendsNoBody() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"revision":8}"""))
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"entries":[],"revision":0,"more":false,"nextSince":0}"""))
        assertEquals(8L, api().remove(session, "f".repeat(64), 7))
        val delete = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("DELETE", delete.method)
        assertEquals("7", delete.getHeader("If-Match"))
        assertEquals("1", delete.getHeader("X-FaNotes-Delete"))
        api().changes(session, 0)
        val get = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("GET", get.method)
        assertEquals(0L, get.bodySize)
    }

    @Test
    fun anUploadReportsTheBytesThatWentOut() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("""{"revision":3}"""))
        val blob = ByteArray(200_000) { it.toByte() }
        val sent = java.util.Collections.synchronizedList(mutableListOf<Long>())
        assertEquals(3L, api().upload(session, "f".repeat(64), 0, "meta", sha256Hex(blob), blob) { sent += it })
        assertEquals(listOf(65_536L, 131_072L, 196_608L, 200_000L), sent.toList())
        val request = server.takeRequest(5, TimeUnit.SECONDS)!!
        assertEquals("200000", request.getHeader("Content-Length"))
        assertTrue(request.body.readByteArray().contentEquals(blob), "the body is unchanged")
    }

    @Test
    fun defaultHeadersNeverReplaceTheRequestsOwn() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("{}"))
        server.enqueue(MockResponse().setResponseCode(200).setBody("{}"))
        val transport = OkHttpSyncTransport(plainHttpTestClient(), defaultHeaders = { mapOf("Accept-Language" to "en") })
        transport.execute(SyncHttpRequest("GET", "${origin()}/a", emptyMap(), null))
        transport.execute(SyncHttpRequest("GET", "${origin()}/b", mapOf("accept-language" to "de"), null))
        assertEquals("en", server.takeRequest(5, TimeUnit.SECONDS)!!.getHeader("Accept-Language"))
        assertEquals("de", server.takeRequest(5, TimeUnit.SECONDS)!!.getHeader("Accept-Language"))
    }

    @Test
    fun aBodyThatBreaksOffHalfWayFailsTheRequestInsteadOfHangingIt() = runBlocking {
        val body = "x".repeat(256 * 1024)
        repeat(2) { server.enqueue(MockResponse().setResponseCode(200).setBody(body).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY)) }
        val transport = OkHttpSyncTransport(plainHttpTestClient(), defaultHeaders = { emptyMap() })
        withTimeout(10_000) {
            assertFailsWith<java.io.IOException> { transport.execute(SyncHttpRequest("GET", "${origin()}/files/x", emptyMap(), null)) }
        }
        // Through the API it is a lost connection (offline), so the cycle ends and a logout does not wait.
        server.enqueue(MockResponse().setResponseCode(200).setBody(body).setSocketPolicy(SocketPolicy.DISCONNECT_DURING_RESPONSE_BODY))
        val error = withTimeout(10_000) { assertFailsWith<SyncApiError> { api().download(session, "f".repeat(64)) } }
        assertTrue(error.offline)
    }

    @Test
    fun aDeclaredBodyAboveTheMemoryBudgetIsRefusedBeforeItIsRead() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("tiny").setHeader("Content-Length", (4L * 1024 * 1024 * 1024).toString()).setSocketPolicy(SocketPolicy.DISCONNECT_AT_END))
        withTimeout(10_000) {
            assertFailsWith<SyncDocumentLimitException> { api().download(session, "f".repeat(64)) }
        }
        Unit
    }

    @Test
    fun aServerThatNeverAnswersEndsAtTheDeadline() = runBlocking {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val started = System.nanoTime()
        val error = withTimeout(10_000) { assertFailsWith<SyncApiError> { api(timeoutMs = 300).changes(session, 0) } }
        assertTrue(error.timedOut && error.offline && error.transient, "a timeout counts as offline")
        assertTrue((System.nanoTime() - started) / 1_000_000 < 5_000, "the deadline ended the request")
    }

    @Test
    fun aBodyThatStallsAfterTheHeadersEndsAtTheDeadline() = runBlocking {
        server.enqueue(MockResponse().setResponseCode(200).setBody("x".repeat(64 * 1024)).throttleBody(1024, 1, TimeUnit.SECONDS))
        val error = withTimeout(10_000) { assertFailsWith<SyncApiError> { api(timeoutMs = 300).download(session, "f".repeat(64)) } }
        assertTrue(error.timedOut)
    }

    @Test
    fun theDeadlineGrowsWithTheTransferSize() {
        assertEquals(60_000L, syncRequestTimeoutMs(0))
        assertEquals(61_000L, syncRequestTimeoutMs(32 * 1024))
        assertEquals(61_001L, syncRequestTimeoutMs(32 * 1024, 60_001))
        assertEquals(60_000L + 3_200_000L, syncRequestTimeoutMs(100L * 1024 * 1024))
    }

    @Test
    fun abortInFlightEndsAWaitingRequestAsAborted() = runBlocking {
        server.enqueue(MockResponse().setSocketPolicy(SocketPolicy.NO_RESPONSE))
        val api = api()
        val pending = async { runCatching { api.changes(session, 0) } }
        withTimeout(10_000) { while (server.requestCount == 0) delay(5) }
        api.abortInFlight()
        val error = withTimeout(10_000) { pending.await() }.exceptionOrNull()
        assertTrue(error is SyncApiError && error.aborted, "aborted: $error")
    }
}
