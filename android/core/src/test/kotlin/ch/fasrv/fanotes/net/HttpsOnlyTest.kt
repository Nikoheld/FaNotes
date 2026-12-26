package ch.fasrv.fanotes.net

import ch.fasrv.fanotes.desk.isLocalAiHost
import ch.fasrv.fanotes.sync.SyncHttpRequest
import ch.fasrv.fanotes.sync.OkHttpSyncTransport
import ch.fasrv.fanotes.sync.defaultSyncHttpClient
import kotlinx.coroutines.runBlocking
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.mockwebserver.MockResponse
import okhttp3.mockwebserver.MockWebServer

/**
 * The app's network security config permits cleartext only so the AI client can reach a LAN server. Every other
 * client must refuse http itself. This lists the clients that live in core; the app and companion clients build on the
 * same [httpsOnly] and are covered in their own tests.
 */
class HttpsOnlyTest {
    private fun refusing(client: OkHttpClient, url: String) {
        assertFailsWith<CleartextRefusedException> { client.newCall(Request.Builder().url(url).build()).execute() }
    }

    @Test
    fun everyCoreClientRefusesPlainHttpBeforeConnecting() {
        val clients = mapOf(
            "sync" to defaultSyncHttpClient(),
            "httpsOnlyClient" to httpsOnlyClient(),
            "builder" to OkHttpClient.Builder().httpsOnly().build(),
        )
        MockWebServer().use { server ->
            server.start()
            for ((name, client) in clients) {
                runCatching { refusing(client, server.url("/").toString()) }.onFailure { throw AssertionError("$name accepted http", it) }
            }
            assertEquals(0, server.requestCount, "no connection may be opened for a refused http request")
        }
    }

    @Test
    fun syncTransportRefusesHttp() {
        val transport = OkHttpSyncTransport(defaultHeaders = { emptyMap() })
        assertFailsWith<CleartextRefusedException> {
            runBlocking { transport.execute(SyncHttpRequest("GET", "http://sync.example.org/", emptyMap(), null)) }
        }
    }

    @Test
    fun requireHttpsOnlyAcceptsHttps() {
        assertEquals("https://a.example/x", requireHttps("  https://a.example/x "))
        assertEquals("HTTPS://A.example", requireHttps("HTTPS://A.example"))
        for (bad in listOf("http://a.example", "HTTP://192.168.1.2:1234", "ftp://a", "//a.example", "a.example", "")) {
            assertFailsWith<CleartextRefusedException>(bad) { requireHttps(bad) }
        }
    }

    @Test
    fun aiClientMayUsePlainHttpOnlyForAllowedHosts() {
        val client = OkHttpClient.Builder().addInterceptor(AiCleartextInterceptor(::isLocalAiHost)).build()
        MockWebServer().use { server ->
            server.enqueue(MockResponse().setBody("ok"))
            server.start()
            client.newCall(Request.Builder().url("http://127.0.0.1:${server.port}/").build()).execute().use { assertTrue(it.isSuccessful) }
        }
        refusing(client, "http://example.com/v1/models")
        refusing(client, "http://8.8.8.8:1234/v1/models")
    }

    @Test
    fun aiHostAllowlist() {
        val accepted = listOf(
            "localhost", "LOCALHOST", "127.0.0.1", "127.1.2.3", "10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.254",
            "192.168.1.5", "169.254.10.20", "[::1]", "::1", "fe80::1", "febf::1", "fc00::1", "fd12:3456::1", "fdff::1",
            "::ffff:192.168.1.5", "::ffff:c0a8:0105", "mypc.local", "my-pc.local", "a.b.local", "MyPC.LOCAL", "mypc.local.",
        )
        for (host in accepted) assertTrue(isLocalAiHost(host), "should accept $host")
        val refused = listOf(
            "", "example.com", "8.8.8.8", "1.1.1.1", "172.15.0.1", "172.32.0.1", "192.167.1.1", "192.169.1.1", "169.253.1.1",
            "11.0.0.1", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255", "fd.example.com", "fcbank.com", "fe80.example.com",
            "10.0.0.1e1", "10.0.0.1.example.com", "0x7f.1", "010.0.0.1", "10.0.0", "10.0.0.256", "2001:db8::1", "fec0::1", "fe00::1",
            "::", "::2", "::ffff:8.8.8.8", "1:2:3:4:5:6:7:8:9", "fd00::g", "local", ".local", "evil.local.example.com", "localhost.example.com",
            "xn--mypc.local.evil.com", "my pc.local", "my_pc.local", "ü.local", "metadata.google.internal", "169.254.169.254.nip.io",
            "192.168.1.5.nip.io",
        )
        for (host in refused) assertFalse(isLocalAiHost(host), "should refuse '$host'")
    }
}
