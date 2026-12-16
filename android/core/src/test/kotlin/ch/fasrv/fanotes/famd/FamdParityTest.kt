package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class FamdParityTest {
    private fun nested(levels: Int): String {
        var inner = """{"strokes":[{"famdPts":"!!!!!"}]}"""
        repeat(levels) { inner = """{"sections":[{"hidden":$inner}]}""" }
        return inner
    }

    @Test
    fun strokesParkedInDeepCollapsedSectionsCountAsMarks() {
        val payload = parseJson("""{"ink":${nested(3)}}""") as JsonValue.Obj
        assertTrue(inkHasMarks(payload))
        assertFalse(payloadIsStatsOnly(payload, "", false, "dots"))
    }

    @Test
    fun aNoteWithoutClosingBraceIsStrippedInLinearTime() {
        val body = buildString { repeat(40_000) { append("\n{ line $it\n") } } + "end"
        val started = System.nanoTime()
        assertEquals(body.trimEnd(), stripFamdPayload(body))
        assertTrue((System.nanoTime() - started) / 1_000_000 < 2_000)
    }

    @Test
    fun aTrailingSidecarJsonIsStillStripped() {
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"x","ink":null,"worksheets":[]}"""
        assertEquals("text", stripFamdPayload("text\n$json\n"))
        assertEquals("a\n{ not json }", stripFamdPayload("a\n{ not json }"))
    }

    @Test
    fun aProseLineStartingWithABraceBeforeTheSidecarIsKept() {
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"x","ink":null,"worksheets":[]}"""
        val prose = "Intro\n{ a set }\nmore text\n{\"x\": 1}\nend"
        assertEquals(prose, stripFamdPayload("$prose\n$json\n"))
        // Many brace lines in front still find the sidecar (64 candidates are tried from the end).
        val many = buildString { repeat(40) { append("{ line $it }\n") } } + "tail"
        assertEquals(many, stripFamdPayload("$many\n$json"))
        // Without a sidecar the text is unchanged.
        assertEquals("a\n{ x }\nb }", stripFamdPayload("a\n{ x }\nb }"))
    }

    @Test
    fun v2RoundTripStillLocatesTheHeaderInABigNote() {
        val body = "x".repeat(200_000)
        val payload = emptyFamdPayload("2026-01-02T03:04:05.000Z")
        val text = serializeFamd(body, payload, "v2")
        val parsed = parseFamd(text)
        assertEquals(body, parsed.markdown)
        assertEquals("2026-01-02T03:04:05.000Z", parsed.payload?.string("updatedAt"))
    }

    @Test
    fun desktopSectionFieldsSurviveAFamdRoundTripThroughTheInkModel() {
        // As the desktop writes them (serializeSections): edges left out at 0/1, title, a subsection, a parked one.
        // The hidden stroke is written in the shape this client encodes strokes, so the comparison can be byte for byte.
        val sections = """[{"id":"a","top":0.1,"bodyTop":0.13,"collapsed":false,"left":0.2,"width":0.75,"title":"Kapitel","hidden":null},""" +
            """{"id":"a1","top":0.2,"bodyTop":0.22,"collapsed":false,"parentId":"a","left":0.2,"width":0.75,"hidden":null},""" +
            """{"id":"b","top":0.5,"bodyTop":0.53,"collapsed":true,"left":0.2,"width":0.75,"hidden":{"widthPx":900,"heightPx":300,"strokes":[],""" +
            """"sections":[{"id":"b1","top":0.1,"bodyTop":0.2,"collapsed":true,"parentId":"b","left":0.2,"width":0.75,"title":"Unter","hidden":{"widthPx":900,"heightPx":40,""" +
            """"strokes":[{"points":[{"x":0.5,"y":0.5,"t":0,"pressure":0.5,"tiltX":0,"tiltY":0,"pointerType":"pen"}],"baseWidth":3,"pressureEnabled":false,"color":"#000000"}]}}]}}]"""
        val ink = """{"schemaVersion":1,"title":"Seite","paperStyle":"dots","sourceWidth":900,"sourceHeight":2000,"strokes":[],"sections":$sections}"""
        val payload = parseJson("""{"schema":"fanotes-famd-v1","updatedAt":"2026-01-02T03:04:05.000Z","ink":$ink,"worksheets":[]}""") as JsonValue.Obj
        // Ink parked two levels down still counts as a mark.
        assertTrue(inkHasMarks(payload))
        val text = serializeFamd("Text", payload, "v2")
        val read = parseFamd(text).payload!!.obj("ink")!!
        val document = ch.fasrv.fanotes.ink.parseInkDocument(read, "Seite", "dots", "2026-01-02T03:04:05.000Z")
        val again = ch.fasrv.fanotes.ink.withSections(document, ch.fasrv.fanotes.ink.sectionsOf(document))
        assertEquals(parseJson(sections).stringify(), again.toJson()["sections"]!!.stringify())
        val parsed = ch.fasrv.fanotes.ink.sectionsOf(document)
        assertEquals(listOf(null, "a", null), parsed.map { it.parentId })
        assertEquals("Unter", parsed[2].hidden!!.sections.single().title)
        assertTrue(parsed[2].hidden!!.sections.single().collapsed)
    }
}
