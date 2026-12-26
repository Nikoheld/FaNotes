package ch.fasrv.fanotes

import ch.fasrv.fanotes.net.CleartextRefusedException
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareException
import ch.fasrv.fanotes.sync.SyncHttpRequest
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/**
 * The network security config allows cleartext for the AI client on the home network, so every other client of the
 * app has to refuse plain http itself. The 127.0.0.1:9 address has no server: a refused request fails with
 * [CleartextRefusedException] before any connection attempt, a merely unreachable one would fail differently.
 */
class AppClientsRefuseHttpTest {
    private val plain = "http://127.0.0.1:9/x"

    @Test
    fun diagnosticsRefuseHttp() {
        val transport = OkHttpDiagnosticsTransport()
        assertThrows(CleartextRefusedException::class.java) { runBlocking { transport.post(plain, "{}") } }
        assertThrows(CleartextRefusedException::class.java) { runBlocking { transport.delete(plain) } }
    }

    @Test
    fun shareRefusesHttpWithAClearMessage() {
        val error = assertThrows(ShareException::class.java) {
            OkHttpShareTransport().exchange(ShareHttpRequest("GET", plain, emptyMap(), ""))
        }
        assertEquals(ch.fasrv.fanotes.net.HTTPS_REQUIRED_MESSAGE, error.message)
    }

    @Test
    fun workRequestsRefuseHttpForCallsAndStreams() {
        val transport = OkHttpWorkRequestsTransport(ch.fasrv.fanotes.sync.OkHttpSyncTransport(defaultHeaders = { emptyMap() }))
        val request = SyncHttpRequest("GET", plain, emptyMap(), null)
        assertThrows(CleartextRefusedException::class.java) { runBlocking { transport.execute(request) } }
        assertThrows(CleartextRefusedException::class.java) { runBlocking { transport.stream(request) { } } }
    }
}
