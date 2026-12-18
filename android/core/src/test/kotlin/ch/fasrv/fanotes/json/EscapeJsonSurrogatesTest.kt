package ch.fasrv.fanotes.json

import kotlin.test.Test
import kotlin.test.assertEquals

/** `JSON.stringify` keeps a valid pair as it is and writes an unpaired surrogate as a lower-case \uXXXX escape. */
class EscapeJsonSurrogatesTest {
    private fun bytesOf(text: String) = escapeJson(text).toByteArray(Charsets.UTF_8)

    @Test
    fun loneHighSurrogateIsEscaped() {
        assertEquals("\"\\ud83d\"", escapeJson("\uD83D"))
        assertEquals("\"a\\ud83db\"", escapeJson("a\uD83Db"))
        assertEquals("\"\\ud83d\"", String(bytesOf("\uD83D"), Charsets.UTF_8))
    }

    @Test
    fun loneLowSurrogateIsEscaped() {
        assertEquals("\"\\ude00\"", escapeJson("\uDE00"))
        assertEquals("\"\\ude00\\ud83d\"", escapeJson("\uDE00\uD83D"))
    }

    @Test
    fun reversedPairIsTwoEscapes() {
        assertEquals("\"\\ude00\\ud83d\"", escapeJson("\uDE00\uD83D"))
        assertEquals("\"\\ud83d\\ud83d\\ude00\"".replace("\\ud83d\\ude00", "\uD83D\uDE00"), escapeJson("\uD83D\uD83D\uDE00"))
    }

    @Test
    fun validPairAndNormalTextStayUnchanged() {
        assertEquals("\"😀 Grüße 日本語\"", escapeJson("😀 Grüße 日本語"))
        assertEquals("\"😀\"", escapeJson("\uD83D\uDE00"))
        assertEquals("\"a\\n\\u0001\\\"\\\\\"", escapeJson("a\n\u0001\"\\"))
    }

    @Test
    fun roundTripKeepsEveryString() {
        val samples = listOf("\uD83D", "\uDE00", "\uDE00\uD83D", "\uD83D\uDE00", "x\uD83Dy\uDE00z", "plain", "a\uD83D\uD83D\uDE00")
        for (text in samples) {
            assertEquals(text, (parseJson(escapeJson(text)) as JsonValue.Str).value, "text parser: ${text.map { it.code.toString(16) }}")
            val bytes = escapeJson(text).toByteArray(Charsets.UTF_8)
            val read = ByteJsonReader(bytes, 0, bytes.size).readString()
            assertEquals(text, read, "byte reader: ${text.map { it.code.toString(16) }}")
            val obj = JsonValue.Obj().also { it.fields[text] = JsonValue.Str(text) }
            val back = parseJson(obj.stringify()) as JsonValue.Obj
            assertEquals(text, (back.fields[text] as JsonValue.Str).value)
        }
    }
}
