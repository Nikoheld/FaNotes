package ch.fasrv.fanotes.share

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.json.JsonLimits
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** A dense note on a link: all of it or nothing, also with a server that takes less. Synthetic notes only. */
class ShareLimitsTest {
    private val id = "0123456789abcdef0123456789abcdef"

    private fun note(strokes: Int, points: Int) = shareNoteFrom(
        "A.md", "# A\n",
        InkDocument(
            title = "t", paperStyle = "dots", sourceWidth = 900.0, sourceHeight = 38_190.0, createdAt = "", updatedAt = "",
            strokes = (0 until strokes).map { n ->
                InkStroke((0 until points).map { StrokePoint((n % 90) / 100.0 + it / 10_000.0, n / strokes.toDouble(), it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#112233")
            },
        ),
        null,
    )

    private fun send(note: ShareNote, status: Int = 200, sent: MutableList<String> = mutableListOf()): List<String> {
        publishShare(ShareTransport { sent += it.body; ShareHttpResponse(status, if (status == 200) "{\"ok\":true}" else "{\"error\":\"Ungültige Freigabe.\"}") }, id, ShareMode.LIVE, "A.md", listOf(note), "now")
        return sent
    }

    private fun version(body: String) = (parseJson(body, JsonLimits(maxNodes = 4_000_000)) as JsonValue.Obj).double("schemaVersion")

    @Test
    fun aFullPageGoesOutWithEveryStroke() {
        val dense = note(SHARE_INK_STROKES, 35)
        val strokes = dense.ink!!.strokes
        assertEquals(SHARE_INK_STROKES, strokes.size)
        assertTrue(!dense.inkCut)
        val points = strokes.sumOf { it.points.size }
        assertTrue(points in SHARE_INK_POINTS / 2..SHARE_INK_POINTS, "$points")
        // Coarser, but from its start to its end.
        assertEquals(0.0 to 0.0, strokes[0].points.first())
        assertEquals(0.0034 to 0.0, strokes[0].points.last())
        val body = send(dense).single()
        assertTrue(body.length < SHARE_MAX_BODY_BYTES, "${body.length}")
        assertEquals(dense.ink!!.strokes.map { it.points }, parseSharePage(body)!!.single().ink!!.strokes.map { it.points })
    }

    @Test
    fun aNoteWithinTheLimitsKeepsEveryPoint() {
        assertEquals(6000 * 40, note(6000, 40).ink!!.strokes.sumOf { it.points.size })
        assertEquals(listOf(500, 0.0999), note(1, 1000).ink!!.strokes.single().points.let { listOf(it.size, it.last().first) })
    }

    @Test
    fun onlyALargeNoteUsesTheVersionAnOldServerRefuses() {
        assertEquals(1.0, version(send(note(2500, 16)).single()))
        assertEquals(2.0, version(send(note(2501, 2)).single()))
        assertEquals(2.0, version(send(note(2001, 20)).single()))
    }

    @Test
    fun aServerThatDoesNotTakeItGetsItOnceAndNothingLess() {
        for (status in listOf(400, 413)) {
            val sent = mutableListOf<String>()
            val refused = assertFailsWith<ShareException> { send(note(2501, 2), status, sent) }
            assertEquals(SHARE_TOO_LARGE, refused.message)
            assertTrue(refused.tooLarge)
            assertEquals(1, sent.size)
        }
        // A small note that is refused is not called too large.
        assertTrue(!assertFailsWith<ShareException> { send(note(1, 2), 400) }.tooLarge)
    }

    @Test
    fun theLinkSaysWhyItStandsStill() {
        val record = ShareLinkRecord(id, "l", "T", "A.md", ShareMode.LIVE, "note", "2026-12-23T10:00:00.000Z", notUpdated = true, tooLarge = true)
        assertEquals(listOf(SHARE_STANDS_STILL_LARGE), shareCutMessages(record))
        assertEquals(record, parseShareDirectory(serializeShareDirectory(listOf(record))).single())
    }
}
