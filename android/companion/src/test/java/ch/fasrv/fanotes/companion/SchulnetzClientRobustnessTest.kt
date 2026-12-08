package ch.fasrv.fanotes.companion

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

/** The token calls and file downloads of [SchulnetzClient] against a fake server (synthetic data). */
class SchulnetzClientRobustnessTest {
    private fun client(code: Int, text: String): SchulnetzClient {
        val fake = Interceptor { chain ->
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("x")
                .body(text.toResponseBody("application/json".toMediaType())).build()
        }
        return SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } }
    }

    @Test fun rejectedSignInNamesTheServersReason() {
        val error = try {
            client(400, """{"error":"invalid_grant"}""").refresh("https://www.schulnetz-ag.ch/aksa", "r", "dev")
            fail("expected a rejection"); return
        } catch (e: SchulnetzHttpException) { e }
        assertTrue(error.message.orEmpty(), error.message.orEmpty().contains("invalid_grant"))
    }

    @Test fun rejectedSignInWithoutReasonFallsBackToStatus() {
        val error = try {
            client(503, "<html>down</html>").refresh("https://www.schulnetz-ag.ch/aksa", "r", "dev")
            fail("expected a rejection"); return
        } catch (e: SchulnetzHttpException) { e }
        assertEquals("Schulnetz hat die Anmeldung abgelehnt (http-503).", error.message)
    }
}
