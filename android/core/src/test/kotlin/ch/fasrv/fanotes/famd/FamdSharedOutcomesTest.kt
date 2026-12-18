package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The outcomes in `famd/shared/outcomes.json`, the same file the desktop suite reads (famd-format.test.cjs): a damaged
 * header is not text, so the payload never turns up in (or gets saved into) the note body; a byte order mark at either
 * end of a real payload changes nothing.
 */
class FamdSharedOutcomesTest {
    private fun resource(name: String): ByteArray =
        requireNotNull(javaClass.getResourceAsStream("/famd/shared/$name")) { name }.use { it.readBytes() }

    private val outcomes = (parseJson(resource("outcomes.json").decodeToString()) as JsonValue.Obj).obj("files")!!

    @Test fun sharedOutcomesAreReadTheSameWay() {
        assertTrue(outcomes.fields.size >= 19, "the fixtures are listed")
        for ((name, value) in outcomes.fields) {
            val expected = value as JsonValue.Obj
            val bytes = resource(name)
            val text = bytes.decodeToString()
            val markdown = expected.string("markdown")!!
            assertEquals(markdown, stripFamdPayload(text), name)
            if (expected.string("outcome") == "payload") {
                val parsed = parseFamd(text)
                assertEquals(markdown, parsed.markdown, name)
                assertNotNull(parsed.payload, name)
                assertEquals(FamdIntegrity.INTACT, famdIntegrity(bytes), name)
                assertNotEquals(NoteSyncKind.UNREADABLE, noteSyncKind("n.famd", bytes), name)
                assertNotNull(identitySyncBytes("n.famd", bytes), name)
                assertNotNull(readFamdPayloadWithoutInk(bytes), name)
                // A save writes one payload and keeps the text: nothing is duplicated into the body.
                val saved = serializeFamd(markdown + "\nmore", parsed.payload!!, famdEncodingForSave(text))
                assertEquals(markdown + "\nmore", stripFamdPayload(saved), name)
                assertEquals(1, Regex("""<!--\s*fanotes-famd:""").findAll(saved).count(), name)
                continue
            }
            if (expected.string("outcome") == "text") {
                // Prose that names the token above a JSON line: the note is text, no payload, nothing thrown.
                val parsed = parseFamd(text)
                assertEquals(markdown, parsed.markdown, name)
                assertNull(parsed.payload, name)
                // A typed `<!-- fanotes-famd:vN` opener inside a line is still read as a cut-off header by the byte-level
                // integrity check (an older, separate limit; the desktop has it for v2 too). Reading and stripping above agree.
                if (expected.string("integrity") != "midline-opener") {
                    assertNotEquals(FamdIntegrity.CORRUPT, famdIntegrity(bytes), name)
                    assertNotEquals(NoteSyncKind.UNREADABLE, noteSyncKind("n.famd", bytes), name)
                }
                continue
            }
            if (name.contains("-v2-")) {
                assertFailsWith<FamdCorruptException>(name) { parseFamd(text) }
            } else {
                assertNull(parseFamd(text).payload, name)
            }
            assertEquals(FamdIntegrity.CORRUPT, famdIntegrity(bytes), name)
            assertEquals(NoteSyncKind.UNREADABLE, noteSyncKind("n.famd", bytes), name)
            assertNull(identitySyncBytes("n.famd", bytes), name)
        }
    }

    @Test fun aHeaderLookingLineStaysTextUnlessItCarriesADamageSign() {
        for (text in listOf(
            "a\n<!-- fanotes-famd:v1 chars=5 -->\nTail",
            "a\n<!-- fanotes-famd:v1 chars=5 -->\n{abc}\nTail",
            "a\n<!-- fanotes-famd:v1 chars=x -->\nTail",
            "<!-- fanotes-famd:v1 chars=5 -->\n{\"schema\" is how it starts}\nTail",
        )) assertEquals(text, stripFamdPayload(text), text)
        assertEquals("a", stripFamdPayload("a\n<!-- fanotes-famd:v2 chars=5 crc=00000000 -->\nTail"))
        assertEquals("a", stripFamdPayload("a\n<!-- fanotes-famd:v1 chars=5 -->\n"))
        assertEquals("a", stripFamdPayload("a\n<!-- fanotes-famd:v1 chars=x -->\n{\"schema\":\"fanotes-famd-v1\"}"))
    }

    @Test fun parseAndStripChooseTheSameV1Header() {
        val good = serializeFamd("hello", emptyFamdPayload("2026-01-01T00:00:00.000Z"), "v1")
        val source = "$good\n<!-- fanotes-famd:v1 chars=5 -->\n{abc}\ntyped after"
        assertEquals("hello", stripFamdPayload(source))
        assertNotNull(parseFamd(source).payload)
    }

    @Test fun aByteOrderMarkInFrontOfAnEmptyBodyPayloadDoesNotHideItsHeader() {
        for (encoding in listOf("v1", "v2")) {
            val text = "﻿" + serializeFamd("", emptyFamdPayload("2026-01-01T00:00:00.000Z"), encoding)
            assertEquals("", stripFamdPayload(text), encoding)
            assertNotNull(parseFamd(text).payload, encoding)
            val bytes = text.encodeToByteArray()
            assertEquals(FamdIntegrity.INTACT, famdIntegrity(bytes), encoding)
            assertEquals(encoding, famdEncodingForSaveBytes(bytes), encoding)
        }
    }

    @Test fun headerScanningIsLinearInTheNumberOfTypedHeaderLines() {
        val line = "<!-- fanotes-famd:v1 chars=5 -->\n{abc}\ntext text text\n"
        fun build(size: Int) = line.repeat(size / line.length + 1)
        fun time(source: String): Double {
            val bytes = source.encodeToByteArray()
            val started = System.nanoTime()
            assertEquals(source.trimEnd(), stripFamdPayload(source))
            parseFamd(source)
            assertEquals(FamdIntegrity.NO_PAYLOAD, famdIntegrity(bytes))
            return (System.nanoTime() - started) / 1e6
        }
        time(build(100_000))
        val half = time(build(1_000_000))
        val full = time(build(2_000_000))
        assertTrue(full < 4 * maxOf(half, 20.0) + 200, "2 MB took $full ms against $half ms for 1 MB")
        assertTrue(full < 5000, "2 MB took $full ms")
    }
}
