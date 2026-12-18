package ch.fasrv.fanotes.famd

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull

/**
 * User text that names the marker or types a header-looking line is never cut, and a real trailing payload still is.
 * The `shared/` fixtures are the same files the desktop suite reads (famd-format.test.cjs).
 */
class FamdMarkerInTextTest {
    private val body = "# Format\n\nThe file starts with fanotes-famd:v2 in prose.\n<!-- fanotes-famd:v1 chars=5 -->\nTail after the typed line."

    private fun fixture(name: String): ByteArray =
        requireNotNull(javaClass.getResourceAsStream("/famd/shared/marker-in-text-$name.famd")).use { it.readBytes() }

    @Test fun sharedFixturesLoseNothingTyped() {
        for (name in listOf("plain", "v1", "v2")) {
            val bytes = fixture(name)
            val text = bytes.decodeToString()
            assertEquals(body, stripFamdPayload(text), name)
            val parsed = parseFamd(text)
            assertEquals(body, parsed.markdown, name)
            if (name == "plain") {
                assertNull(parsed.payload)
                assertEquals(FamdIntegrity.NO_PAYLOAD, famdIntegrity(bytes))
            } else {
                val box = parsed.payload!!.array("textFields")!!.items.first() as ch.fasrv.fanotes.json.JsonValue.Obj
                assertEquals("box says fanotes-famd:v1", box.string("text"), name)
                assertEquals(FamdIntegrity.INTACT, famdIntegrity(bytes), name)
                assertEquals(name, famdEncodingForSave(text), name)
                assertEquals(name, famdEncodingForSaveBytes(bytes), name)
                val saved = serializeFamd(body + "\nmore", parsed.payload!!, name)
                assertEquals(body + "\nmore", stripFamdPayload(saved), name)
            }
            assertEquals(NoteSyncKind.PRESENT, noteSyncKind("n.famd", bytes), name)
        }
    }

    @Test fun typedMarkerShapesInAPlainNoteStayText() {
        for (text in listOf(
            "a\nuses fanotes-famd:v2 as marker.\nTail",
            "a\n<!-- see fanotes-famd:v2 -->\nTail",
            "a\n<!-- fanotes-famd:v2 chars=5 crc=00000000 -->\nTail",
            "a\n<!-- fanotes-famd:v1 chars=5 -->\nTail",
            "a\n<!-- fanotes-famd:v1 chars=2 -->\n{}\nTail",
        )) {
            assertEquals(text, stripFamdPayload(text), text)
            assertEquals(text, parseFamd(text).markdown, text)
            assertEquals(FamdIntegrity.NO_PAYLOAD, famdIntegrity(text.encodeToByteArray()), text)
            assertEquals(NoteSyncKind.PRESENT, noteSyncKind("a.famd", text.encodeToByteArray()), text)
        }
    }

    @Test fun aPayloadCutShortIsStillRemovedFromTheText() {
        for (encoding in listOf("v1", "v2")) {
            val good = serializeFamd("hello", emptyFamdPayload("2026-01-01T00:00:00.000Z"), encoding)
            assertEquals("hello", stripFamdPayload(good.dropLast(20)), encoding)
        }
        val v2 = serializeFamd("hello", emptyFamdPayload("2026-01-01T00:00:00.000Z"), "v2")
        assertEquals("hello", stripFamdPayload(v2.substring(0, v2.indexOf("crc="))))
    }

    @Test fun aRealPayloadWithTextAppendedStillReads() {
        for (encoding in listOf("v1", "v2")) {
            val good = serializeFamd("hello", emptyFamdPayload("2026-01-01T00:00:00.000Z"), encoding)
            val appended = good + "\nappended by a tool\n"
            assertEquals("hello", stripFamdPayload(appended), encoding)
            assertNotNull(parseFamd(appended).payload, encoding)
        }
    }

    @Test fun aCrlfHeaderLineReadsLikeOnTheDesktop() {
        for (encoding in listOf("v1", "v2")) {
            val good = serializeFamd("hello", emptyFamdPayload("2026-01-01T00:00:00.000Z"), encoding)
            val crlf = good.replaceFirst("-->\n", "-->\r\n")
            assertFalse(crlf == good)
            assertEquals("hello", stripFamdPayload(crlf), encoding)
            assertNotNull(parseFamd(crlf).payload, encoding)
            assertEquals(FamdIntegrity.INTACT, famdIntegrity(crlf.encodeToByteArray()), encoding)
        }
    }

    @Test fun detachingAWorksheetKeepsOtherBlankLines() {
        val id = "ws-1"
        assertEquals("A\n\n\n\nB\nC", detachWorksheet("A\n\n\n\nB\n\n<!-- fanotes-worksheet:$id -->\nC", id))
        assertEquals("\n\nA\n", detachWorksheet("\n\nA\n\n<!-- fanotes-worksheet:$id -->", id))
    }
}
