package ch.fasrv.fanotes.famd

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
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
}
