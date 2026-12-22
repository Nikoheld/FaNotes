package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.vault.FANOTE_ALIASES_PATH
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/** What a live link remembers about its note, and what it says when it cannot tell which note that is. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareStateTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        @Volatile var down = false
        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method != "PUT") return ShareHttpResponse(200, "{}")
            if (down) return ShareHttpResponse(503, "")
            val note = JSONObject(request.body).getJSONArray("notes").getJSONObject(0)
            uploads += note.getString("path") + "=" + note.optString("content").trim()
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20) }
    private val record get() = service.shares.value.single()

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    private fun converted(path: String, text: String) =
        file(path).writeBytes(newMarkdownFanote("t", "$text\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z"))

    private fun settle(until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end && !until()) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue(until())
    }

    private fun shareLive(path: String) {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        service.openDialog(path)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null }
    }

    private fun saved(path: String): List<String> {
        val before = server.uploads.size
        service.noteSaved(path)
        Thread.sleep(700)
        return server.uploads.toList().drop(before)
    }

    private fun convert(hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) =
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("state-work").toFile(), generator, hooks = hooks).run().finished)

    @Test
    fun theLinkRemembersWhereTheConversionPutItsNoteAlsoWithoutTheAliasList() {
        file("S/X.md").writeText("MINE\n")
        converted("S/X.fanote", "OTHER")
        shareLive("S/X.md")
        convert(service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {}))
        assertEquals("S/X (2).fanote", record.archive)
        // A sync conflict or another device's write loses the alias.
        file(FANOTE_ALIASES_PATH).delete()
        assertEquals(listOf("S/X.md=MINE"), saved("S/X (2).fanote"))
        assertEquals(emptyList<String>(), saved("S/X.fanote"))
        assertEquals(false, record.notUpdated)
    }

    @Test
    fun aLinkThatCannotTellItsNoteSaysSoUntilItCanAgain() {
        file("S/X.md").writeText("MINE\n")
        shareLive("S/X.md")
        assertEquals(false, record.notUpdated)
        file("S/X.md").delete()
        converted("S/X.fanote", "OTHER")
        assertEquals(emptyList<String>(), saved("S/X.fanote"))
        settle { record.notUpdated }
        // The alias list of the converting device arrives: the next save of the note updates the link again.
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/X.md":"S/X.fanote"}}""")
        assertEquals(listOf("S/X.md=OTHER"), saved("S/X.fanote"))
        settle { !record.notUpdated && record.archive == "S/X.fanote" }
    }

    @Test
    fun aFailedUploadShowsInTheStateAndTheScreenMarksALostNote() {
        file("S/X.md").writeText("MINE\n")
        shareLive("S/X.md")
        server.down = true
        saved("S/X.md")
        settle { record.notUpdated }
        server.down = false
        assertEquals(listOf("S/X.md=MINE"), saved("S/X.md"))
        settle { !record.notUpdated }
        file("S/X.md").delete()
        service.checkLinks()
        settle { record.notUpdated }
    }

    @Test
    fun theSamePathInAnotherFolderNeverGoesOut() {
        file("S/X.md").writeText("MINE\n")
        shareLive("S/X.md")
        assertEquals(graph.vaultId, record.vault)
        val other = Files.createTempDirectory("state-other").toFile()
        File(other, "S").mkdirs()
        File(other, "S/X.md").writeText("SOMEONE ELSE'S\n")
        graph.useDirectory(other)
        assertEquals(emptyList<String>(), saved("S/X.md"))
        settle { record.notUpdated }
        graph.useDirectory(graph.defaultRoot)
        assertEquals(listOf("S/X.md=MINE"), saved("S/X.md"))
        settle { !record.notUpdated }
    }

    /** `X.md` of a second note, shared while the old name already leads to the first: its alias is never followed. */
    @Test
    fun aSecondNoteOfAnOldNameNeverTurnsIntoTheFirst() {
        converted("S/X.fanote", "FIRST")
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/X.md":"S/X.fanote"}}""")
        file("S/X.md").writeText("SECOND\n")
        shareLive("S/X.md")
        assertEquals("S/X.fanote", record.otherArchive)
        // Another device converts the second note and keeps the old name with the first.
        file("S/X.md").delete()
        converted("S/X (2).fanote", "SECOND")
        assertEquals(emptyList<String>(), saved("S/X.fanote"))
        settle { record.notUpdated }
    }

    @Test
    fun aSecondNoteOfAnOldNameConvertedHereIsFollowed() {
        converted("S/X.fanote", "FIRST")
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/X.md":"S/X.fanote"}}""")
        file("S/X.md").writeText("SECOND\n")
        shareLive("S/X.md")
        convert(service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {}))
        assertEquals(emptyList<String>(), saved("S/X.fanote"))
        assertEquals(listOf("S/X.md=SECOND"), saved("S/X (2).fanote"))
    }
}
