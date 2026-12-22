package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.serializeShareDirectory
import ch.fasrv.fanotes.vault.FANOTE_ALIASES_PATH
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationKilled
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/** A live link means one note, not a path: whatever takes the path later never goes out. And a note goes out whole. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareIdentityTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        @Volatile var down = false
        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method != "PUT") return ShareHttpResponse(200, "{}")
            if (down) return ShareHttpResponse(503, "")
            val notes = JSONObject(request.body).getJSONArray("notes")
            uploads += (0 until notes.length()).joinToString("; ") { at ->
                notes.getJSONObject(at).let { it.getString("path") + "=" + it.optString("content").trim() }
            }
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20) }
    private val record get() = service.shares.value.single()

    @Before
    fun archives() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        graph.newNotesAsArchives = { true }
    }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    private fun converted(path: String, text: String, created: String = "2020-01-01T08:00:00.000Z") =
        file(path).writeBytes(newMarkdownFanote("t", "$text\n".toByteArray(), generator, created))

    private fun settle(until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end && !until()) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue(until())
    }

    private fun publish(path: String, folder: Boolean = false) {
        service.openDialog(path, folder)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
    }

    private fun shareLive(path: String, folder: Boolean = false) {
        publish(path, folder)
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
    }

    /** What a save of [path] uploads. */
    private fun saved(path: String): List<String> {
        val before = server.uploads.size
        service.noteSaved(path)
        Thread.sleep(700)
        shadowOf(Looper.getMainLooper()).idle()
        return server.uploads.toList().drop(before)
    }

    private fun nothingFrom(path: String) {
        assertEquals(path, emptyList<String>(), saved(path))
        settle { record.notUpdated }
    }

    private fun write(path: String, text: String) {
        val note = graph.store.readNote(path)
        graph.store.save(note, note.document, "$text\n")
        graph.fanoteWorkspace.close(note.path)
    }

    private fun newNote(folder: String, title: String, text: String): String = graph.store.createMarkdown(folder, title).also { write(it, text) }

    private fun migration(hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) = FanoteMigration(
        graph.vault, Files.createTempDirectory("identity-work").toFile(), generator,
        hooks = service.rememberingConversion(graph.vaultId, graph.vault, hooks),
    )

    private fun convert(hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) = assertTrue(migration(hooks).run().finished)

    /** `S/Plan.md`, shared live, then converted here. */
    private fun sharedAndConverted() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        convert()
        assertEquals("S/Plan.fanote", record.archive)
        assertTrue(record.identity.isNotEmpty())
    }

    @Test
    fun aNewNoteUnderTheOldNameAfterARenameNeverGoesOut() {
        sharedAndConverted()
        val moved = graph.store.rename("S/Plan.fanote", "Mein Plan")
        nothingFrom(moved)
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        assertTrue(file("S/Plan.fanote").exists())
        nothingFrom("S/Plan.fanote")
        // The shared note gets its name back, after an edit and two renames it is still the one.
        graph.store.trashEntry("S/Plan.fanote", "identity-1", "2026-12-22T00:00:00.000Z")
        write(moved, "SHARED, edited")
        val back = graph.store.rename(moved, "Plan")
        assertEquals(listOf("S/Plan.md=SHARED, edited"), saved(back))
        settle { !record.notUpdated }
    }

    @Test
    fun aNewNoteUnderTheOldNameAfterADeletionNeverGoesOut() {
        sharedAndConverted()
        graph.store.trashEntry("S/Plan.fanote", "identity-2", "2026-12-22T00:00:00.000Z")
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun aLinkMadeOnTheArchiveItselfStaysWithThatNote() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        assertEquals("2020-01-01T08:00:00.000Z", record.identity)
        write("S/Plan.fanote", "SHARED, edited")
        assertEquals(listOf("S/Plan.md=SHARED, edited"), saved("S/Plan.fanote"))
        graph.store.trashEntry("S/Plan.fanote", "identity-3", "2026-12-22T00:00:00.000Z")
        newNote("S", "Plan", "PRIVATE NEW NOTE")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun aDuplicateThatTakesTheNameIsAnotherNote() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val copy = graph.store.duplicateNote("S/Plan.fanote")
        graph.store.rename("S/Plan.fanote", "Alt")
        assertEquals("S/Plan.fanote", graph.store.rename(copy, "Plan"))
        write("S/Plan.fanote", "PRIVATE COPY")
        nothingFrom("S/Plan.fanote")
    }

    @Test
    fun anImportedCopyThatTakesTheNameIsAnotherNote() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val exported = file("S/Plan.fanote").readBytes()
        graph.store.trashEntry("S/Plan.fanote", "identity-4", "2026-12-22T00:00:00.000Z")
        assertEquals("S/Plan.fanote", graph.store.importFanote("S", "Plan.fanote", exported, asArchive = true))
        nothingFrom("S/Plan.fanote")
    }

    /** Records as the version before wrote them: no identity. */
    @Test
    fun aLinkFromBeforeTakesOnlyANoteThatWasThereWhenItWasMade() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val old = record.copy(identity = "")
        service.shares.value = listOf(old)
        converted("S/Plan.fanote", "A NOTE MADE LATER", created = "2099-01-01T08:00:00.000Z")
        nothingFrom("S/Plan.fanote")
        assertEquals("", record.identity)
        converted("S/Plan.fanote", "SHARED")
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
        settle { record.identity == "2020-01-01T08:00:00.000Z" }
    }

    @Test
    fun aLinkFromBeforeLearnsItsNoteAsSoonAsTheAppStarts() {
        converted("S/Plan.fanote", "SHARED")
        shareLive("S/Plan.fanote")
        val prefs = app.getSharedPreferences("fanotes-share", android.content.Context.MODE_PRIVATE)
        prefs.edit().putString("directory", serializeShareDirectory(listOf(record.copy(identity = "")))).commit()
        val restarted = ShareService(app, graph, server, liveDelayMs = 20)
        settle { restarted.shares.value.single().identity == "2020-01-01T08:00:00.000Z" }
    }

    @Test
    fun aLooseFileUnderTheOldNameBesideTheFollowedArchiveSendsNeither() {
        sharedAndConverted()
        file("S/Plan.md").writeText("SOMETHING ELSE\n")
        nothingFrom("S/Plan.md")
        nothingFrom("S/Plan.fanote")
        convert()
        assertEquals("S/Plan.fanote", record.archive)
        nothingFrom("S/Plan (2).fanote")
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
    }

    /** Stopped between the alias and the removal, edited, converted again: the older text never comes back. */
    @Test
    fun aKillBeforeTheRemovalNeverBringsTheOlderTextBack() {
        file("S/Plan.md").writeText("VERSION 1\n")
        shareLive("S/Plan.md")
        val kill = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) = throw MigrationKilled()
        }
        assertTrue(runCatching { migration(kill).run() }.exceptionOrNull() is MigrationKilled)
        assertTrue(file("S/Plan.md").exists() && file("S/Plan.fanote").exists())
        assertEquals("", record.archive)
        file("S/Plan.md").writeText("VERSION 2\n")
        server.down = true
        assertEquals(emptyList<String>(), saved("S/Plan.md"))
        server.down = false
        convert()
        convert()
        assertEquals("S/Plan (2).fanote", record.archive)
        assertEquals(emptyList<String>(), saved("S/Plan.fanote"))
        assertEquals(listOf("S/Plan.md=VERSION 2"), saved("S/Plan (2).fanote"))
    }

    @Test
    fun anUploadWhileTheOldFileIsStillThereDoesNotCutTheLinkOff() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        val kill = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) = throw MigrationKilled()
        }
        runCatching { migration(kill).run() }
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.md"))
        convert()
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.fanote"))
    }

    @Test
    fun anArchiveFoundThroughTheAliasIsKeptFromThenOn() {
        file("S/Plan.md").writeText("SHARED\n")
        shareLive("S/Plan.md")
        file("S/Plan.md").delete()
        converted("S/Plan (2).fanote", "SHARED")
        converted("S/Plan (3).fanote", "OTHER", created = "2021-01-01T08:00:00.000Z")
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/Plan.md":"S/Plan (2).fanote"}}""")
        // Only looked at, nothing uploaded.
        service.checkLinks()
        settle { record.archive == "S/Plan (2).fanote" && record.identity == "2020-01-01T08:00:00.000Z" }
        file(FANOTE_ALIASES_PATH).writeText("""{"v":1,"aliases":{"S/Plan.md":"S/Plan (3).fanote"}}""")
        assertEquals(emptyList<String>(), saved("S/Plan (3).fanote"))
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan (2).fanote"))
    }

    @Test
    fun aConversionTakenBackGivesTheLinkItsFileAgain() {
        sharedAndConverted()
        migration().revert()
        assertTrue(file("S/Plan.md").exists() && !file("S/Plan.fanote").exists())
        assertEquals("" to "", record.archive to record.identity)
        assertEquals(listOf("S/Plan.md=SHARED"), saved("S/Plan.md"))
    }

    /** `S/Ink.md` with handwriting in its sidecar. */
    private fun inkNote() {
        graph.newNotesAsArchives = { false }
        file("S/Ink.md").writeText("# Ink\n")
        val opened = graph.store.readNote("S/Ink.md")
        val stroke = InkStroke((0 until 20).map { StrokePoint(it / 30.0, it / 40.0, it * 8.0, 0.5, 0.0, 0.0, "pen") }, 2.0, true, "#111111")
        graph.store.save(opened, opened.document.copy(strokes = listOf(stroke)), "# Ink\n")
    }

    @Test
    fun handwritingThatIsNotHereIsNeverSentAsANoteWithoutIt() {
        inkNote()
        file("T/Eins.md").writeText("EINS\n")
        shareLive("S/Ink.md")
        val famd = file("S/Ink.famd").readBytes()
        file("S/Ink.famd").delete()
        nothingFrom("S/Ink.md")
        file("S/Ink.famd").writeText("damaged")
        nothingFrom("S/Ink.md")
        publish("S/Ink.md")
        assertEquals("„Ink.md“ konnte nicht gelesen werden. Es wurde nichts gesendet.", service.dialog.value?.error)
        // A folder link holds all of its notes, so it keeps its last version as a whole.
        publish("S", folder = true)
        assertNotNull(service.dialog.value?.error)
        file("S/Ink.famd").writeBytes(famd)
        assertEquals(listOf("S/Ink.md=# Ink"), saved("S/Ink.md"))
    }
}
