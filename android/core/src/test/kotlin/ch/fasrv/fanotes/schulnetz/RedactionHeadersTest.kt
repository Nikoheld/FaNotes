package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse

class RedactionHeadersTest {
    @Test
    fun authorizationBearerHeaderOnItsOwnLineLosesTheToken() {
        val redacted = redactSchulnetzSecrets("GET /api\nAuthorization: Bearer tok-secret-123\nAccept: */*")
        assertFalse(redacted.contains("tok-secret-123"), redacted)
    }

    @Test
    fun authorizationBasicHeaderLosesTheCredentials() {
        val redacted = redactSchulnetzSecrets("Authorization: Basic dXNlcjpwYXNzd29yZA==")
        assertFalse(redacted.contains("dXNlcjpwYXNzd29yZA"), redacted)
    }

    @Test
    fun authorizationHeaderKeepsTheRestOfTheText() {
        assertEquals("Authorization: [redacted]\nnext line", redactSchulnetzSecrets("Authorization: Bearer abc\nnext line"))
    }
}
