package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals

/** The server words its errors in the language of `Accept-Language`, and in English without it. */
class AcceptLanguageTest {
    @Test
    fun theHeaderNamesTheLanguageTheAppShows() {
        assertEquals("fr", acceptLanguageHeader("fr", listOf("de-CH"))["Accept-Language"]?.take(2))
        assertEquals("de", acceptLanguageHeader("de", listOf("en-US"))["Accept-Language"]?.take(2))
        // No choice made: the device's language, as in the app.
        assertEquals("it", acceptLanguageHeader(null, listOf("it-CH"))["Accept-Language"]?.take(2))
    }
}
