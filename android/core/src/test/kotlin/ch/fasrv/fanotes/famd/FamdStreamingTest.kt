package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.SyntheticInk
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.json.ByteJsonReader
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.sha256Hex
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The byte-level reader and the streaming writer against the tree route they replace (`parseFamd` +
 * `parseInkDocument`, `serializeFamd` of `document.toJson()`), on generated notes with what other clients may write.
 */
class FamdStreamingTest {
    private val now = "2026-12-01T08:00:00.000Z"

    private fun randomFile(seed: Int): String {
        val random = Random(seed)
        val ink = RandomInk.randomInk(random)
        val payload = jsonObject(
            "schema" to jsonString(FAMD_SCHEMA),
            "updatedAt" to jsonString(now),
            "ink" to ink,
            "worksheets" to jsonArray(),
            "pdfFrame" to jsonNumber(2.0),
            "textFields" to jsonArray(jsonObject("id" to jsonString("tf"), "text" to jsonString("Grüezi 😀 – \"zitiert\" \\  "))),
            "futureTopLevel" to jsonObject("nested" to jsonArray(jsonString("kept"), jsonNumber(7.0))),
        )
        val encoding = if (random.nextBoolean()) "v2" else "v1"
        val body = listOf("", "# Notiz $seed\n\nText.", "# Über 😀\r\n\r\nZeile – zwei\n").random(random)
        return serializeFamd(body, payload, encoding)
    }

    private class Old(val markdown: String, val payload: JsonValue.Obj, val document: InkDocument)

    private fun oldRead(text: String): Old {
        val parsed = parseFamd(text)
        val payload = parsed.payload!!
        val ink = payload.obj("ink")
        val document = parseInkDocument(ink, "Notiz", payload.string("paperStyle") ?: "dots", payload.string("updatedAt") ?: now)
        if (ink != null) payload.put("ink", inkShell(ink, inkHasMarks(ink)))
        return Old(parsed.markdown, payload, document)
    }

    @Test
    fun theByteReaderReadsWhatTheTreeRouteReads() {
        var fast = 0
        repeat(400) { seed ->
            val text = randomFile(seed)
            val bytes = text.encodeToByteArray()
            val old = oldRead(text)
            FamdReadStats.fastStrokes = 0
            FamdReadStats.fileFallbacks = 0
            val read = readFamdForEdit(bytes, "Notiz", sha256Hex(bytes))
            assertEquals(0, FamdReadStats.fileFallbacks, "seed $seed fell back to the text route")
            fast += FamdReadStats.fastStrokes
            assertEquals(old.markdown, read.markdown, "seed $seed: markdown")
            assertEquals(old.payload.stringify(), read.payload!!.stringify(), "seed $seed: payload")
            assertEquals(old.document.toJson().stringify(), read.document.toJson().stringify(), "seed $seed: ink")
        }
        assertTrue(fast > 500, "most strokes are read in place ($fast)")
    }

    @Test
    fun theStreamingWriterWritesWhatSerializeFamdWrites() {
        repeat(400) { seed ->
            val text = randomFile(seed)
            val read = readFamdForEdit(text.encodeToByteArray(), "Notiz", null)
            val document = read.document
            val encoding = if (seed % 3 == 0) "v1" else "v2"
            val tree = JsonValue.Obj(LinkedHashMap(read.payload!!.fields)).put("ink", document.toJson())
            val expected = serializeFamd(read.markdown, tree, encoding)
            val written = writeFamdFile(read.markdown, read.payload!!, document, encoding)
            assertEquals(expected, written.bytes.decodeToString(), "seed $seed")
            assertEquals(FamdIntegrity.INTACT, famdIntegrity(written.bytes))
        }
    }

    @Test
    fun copiedStrokesGiveTheSameNoteAndASecondSaveIsAFixedPoint() {
        repeat(300) { seed ->
            val original = randomFile(seed).encodeToByteArray()
            val sha = sha256Hex(original)
            val read = readFamdForEdit(original, "Notiz", sha)
            val encoding = famdEncodingForSaveBytes(original)
            // First save: unchanged strokes are copied from the original file.
            val first = writeFamdFile(read.markdown, read.payload!!, read.document, encoding, original, sha)
            val firstSha = sha256Hex(first.bytes)
            first.adoptOrigins(firstSha)
            assertEquals(FamdIntegrity.INTACT, famdIntegrity(first.bytes), "seed $seed")
            // It reads back to the same note as the tree route would have written.
            val reread = readFamdForEdit(first.bytes, "Notiz", firstSha)
            assertEquals(read.document.toJson().stringify(), reread.document.toJson().stringify(), "seed $seed: ink")
            assertEquals(oldRead(first.bytes.decodeToString()).document.toJson().stringify(), reread.document.toJson().stringify(), "seed $seed: old reader")
            // Second save of the re-read note: byte-identical, every stroke copied.
            val second = writeFamdFile(reread.markdown, reread.payload!!, reread.document, famdEncodingForSaveBytes(first.bytes), first.bytes, firstSha)
            assertContentEquals(first.bytes, second.bytes, "seed $seed: not a fixed point")
            assertEquals(0, second.encodedStrokes, "seed $seed")
            // And saving the same document object again (origins adopted from the first save) copies too.
            val third = writeFamdFile(read.markdown, read.payload!!, read.document, encoding, first.bytes, firstSha)
            assertContentEquals(first.bytes, third.bytes, "seed $seed: adopted origins")
        }
    }

    @Test
    fun anEditedStrokeIsEncodedAndTheOthersCopied() {
        val original = SyntheticInk.v2File(4_000, pointsPerStroke = 100)
        val sha = sha256Hex(original)
        val read = readFamdForEdit(original, "Gross", sha)
        val session = InkSession(read.document)
        // Erase through the middle of the first stroke: it is replaced by its pieces.
        val first = read.document.strokes[0]
        val middle = first.point(first.pointCount / 2)
        session.erase(listOf(middle), 4.0, now)
        session.beginStroke()
        session.addSample(StrokePoint(0.5, 0.5, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.51, 0.5, 2.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), now)
        val document = session.document
        val written = writeFamdFile(read.markdown, read.payload!!, document, "v2", original, sha)
        val changed = document.strokes.count { it.origin == null }
        assertEquals(changed, written.encodedStrokes)
        assertEquals(document.strokes.size - changed, written.copiedStrokes)
        assertTrue(written.copiedStrokes >= 38)
        val tree = JsonValue.Obj(LinkedHashMap(read.payload!!.fields)).put("ink", document.toJson())
        val expected = parseFamd(serializeFamd(read.markdown, tree, "v2")).payload!!.obj("ink")!!.stringify()
        assertEquals(expected, parseFamd(written.bytes.decodeToString()).payload!!.obj("ink")!!.stringify())
    }

    @Test
    fun aStrokeFromAnotherFileVersionIsNotCopied() {
        val original = SyntheticInk.v2File(1_000)
        val read = readFamdForEdit(original, "Gross", sha256Hex(original))
        val other = SyntheticInk.v2File(1_000, seed = 99)
        val written = writeFamdFile(read.markdown, read.payload!!, read.document, "v2", other, sha256Hex(other))
        assertEquals(0, written.copiedStrokes)
        assertEquals(read.document.toJson().stringify(), readFamdForEdit(written.bytes, "Gross", null).document.toJson().stringify())
    }

    @Test
    fun aStrokeTooLongForAnyReaderIsRefusedBeforeItIsEncoded() {
        val document = SyntheticInk.document(strokes = 1, pointsPerStroke = 760_000)
        val payload = emptyFamdPayload(now)
        assertFailsWith<FamdTooLargeException> { writeFamdFile("", payload, document, "v2") }
        assertFailsWith<FamdTooLargeException> { writeFamdFile("", payload, document, "v1") }
        val wide = SyntheticInk.document(strokes = 3_000, pointsPerStroke = 100)
        assertTrue(writeFamdFile("", payload, wide, "v2").bytes.size < MAX_FAMD_PAYLOAD_CHARS)
    }

    @Test
    fun aV1PageThatOutgrewV1IsWrittenAsV2LikeOnTheDesktop() {
        // Under the cap in points, but past it in v1 chars (300k points of about 130 chars): as on the desktop
        // (famd-limit.test.cjs "a v1 note whose page outgrew v1 is written as v2") it becomes a v2 note, not a refusal.
        val wide = SyntheticInk.document(strokes = 3_000, pointsPerStroke = 100)
        val payload = emptyFamdPayload(now)
        val written = writeFamdFile("note", payload, wide, "v1")
        assertEquals("v2", written.encoding)
        val text = written.bytes.decodeToString()
        assertTrue(text.contains("<!-- fanotes-famd:v2 "))
        assertEquals(FamdIntegrity.INTACT, famdIntegrity(written.bytes))
        assertEquals("v2", famdEncodingForSave(text))
        assertEquals(wide.strokes.size, readFamdForEdit(written.bytes, "note", null).document.strokes.size)
        // An ordinary v1 page stays v1.
        val small = SyntheticInk.document(strokes = 5, pointsPerStroke = 10)
        assertEquals("v1", writeFamdFile("note", payload, small, "v1").encoding)
    }

    @Test
    fun aCorruptFileFailsAsBefore() {
        val text = randomFile(3).let { if (it.contains("fanotes-famd:v2")) it else randomFile(4) }
        assertTrue(text.contains("fanotes-famd:v2"))
        val flipped = text.encodeToByteArray().also { it[it.size - 20] = (if (it[it.size - 20] == 'A'.code.toByte()) 'B' else 'A').code.toByte() }
        assertFailsWith<FamdCorruptException> { parseFamd(flipped.decodeToString()) }
        assertFailsWith<FamdCorruptException> { readFamdForEdit(flipped, "Notiz", null) }
    }

    @Test
    fun theOpenNotesPayloadHoldsNoStrokesButKnowsItHasMarks() {
        val read = readFamdForEdit(SyntheticInk.v2File(500), "Gross", null)
        val ink = assertNotNull(read.payload!!.obj("ink"))
        assertEquals(null, ink["strokes"])
        assertTrue(inkHasMarks(ink))
        assertTrue(ch.fasrv.fanotes.ink.payloadHoldsPlacedContent(read.payload))
    }

    @Test
    fun byteNumbersReadExactlyAsTheTextParserReadsThem() {
        val random = Random(5)
        val lexemes = ArrayList<String>()
        repeat(20_000) {
            val digits = (1..random.nextInt(1, 20)).joinToString("") { random.nextInt(10).toString() }.trimStart('0').ifEmpty { "0" }
            val fraction = if (random.nextBoolean()) "." + (1..random.nextInt(1, 18)).joinToString("") { random.nextInt(10).toString() } else ""
            val exponent = if (random.nextInt(5) == 0) "e" + listOf("", "+", "-").random(random) + random.nextInt(0, 30) else ""
            lexemes += (if (random.nextBoolean()) "-" else "") + digits + fraction + exponent
        }
        lexemes += listOf("0", "-0", "0.1", "0.30000000000000004", "1733040000000.25", "123456789012345", "1234567890123456", "1e22", "1e23", "5e-324", "0.000001", "9007199254740993")
        for (lexeme in lexemes) {
            val bytes = lexeme.encodeToByteArray()
            val value = ByteJsonReader(bytes, 0, bytes.size).readDouble()
            assertEquals(lexeme.toDouble().toRawBits(), value.toRawBits(), lexeme)
        }
    }

    @Test
    fun byteJsonReadsWhatParseJsonReads() {
        val samples = listOf(
            """{"a":[1,2.50,-0,1e3,"x\"y\\z\/\b\f\n\r\té "],"b":{"c":null,"d":true,"e":false},"ü😀":"Grüezi 😀"}""",
            """[ ]""", """ { } """, """{"a":1,"a":2}""", "\t[1,\n2]\r\n",
        )
        for (sample in samples) {
            val bytes = sample.encodeToByteArray()
            val reader = ByteJsonReader(bytes, 0, bytes.size)
            val value = reader.readValue(1)
            reader.skip()
            assertTrue(reader.atEnd())
            assertEquals(parseJson(sample).stringify(), value.stringify(), sample)
        }
    }
}
