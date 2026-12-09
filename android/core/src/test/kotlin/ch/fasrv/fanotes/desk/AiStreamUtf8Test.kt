package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals

class AiStreamUtf8Test {
    @Test
    fun aMultiByteCharacterSplitAcrossReadsSurvivesIntact() {
        val text = "data: {\"t\":\"Grüße, 日本語 😀\"}\n\n"
        val bytes = text.toByteArray(Charsets.UTF_8)
        for (size in listOf(1, 2, 3, 5, 7)) {
            val decoder = Utf8StreamDecoder()
            val out = StringBuilder()
            var at = 0
            while (at < bytes.size) {
                val end = minOf(bytes.size, at + size)
                out.append(decoder.push(bytes.copyOfRange(at, end)))
                at = end
            }
            out.append(decoder.finish())
            assertEquals(text, out.toString(), "slice size $size")
        }
    }

    @Test
    fun aStreamThatEndsInsideACharacterStillReturnsTheRest() {
        val decoder = Utf8StreamDecoder()
        assertEquals("a", decoder.push(byteArrayOf('a'.code.toByte(), 0xC3.toByte())))
        assertEquals("�", decoder.finish())
    }
}
