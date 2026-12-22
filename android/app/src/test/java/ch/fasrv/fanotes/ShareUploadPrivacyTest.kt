package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.share.ShareHttpRequest
import ch.fasrv.fanotes.share.ShareHttpResponse
import ch.fasrv.fanotes.share.ShareMode
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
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

/**
 * A link uploads on its own, so it must never carry another note's text: not while the conversion runs, not after a
 * rename, not from a note that could not be read. Every step goes through the app's own share service and converter.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareUploadPrivacyTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    /** Every upload as `root: path=text; path=text`. */
    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())
        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method == "PUT") {
                val body = JSONObject(request.body)
                val notes = body.getJSONArray("notes")
                uploads += body.getString("rootPath") + ": " + (0 until notes.length()).joinToString("; ") { at ->
                    notes.getJSONObject(at).let { it.getString("path") + "=" + it.optString("content").trim() }
                }
            }
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20) }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    private fun converted(path: String, text: String) =
        file(path).writeBytes(newMarkdownFanote(path.substringAfterLast('/').removeSuffix(".fanote"), "$text\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z"))

    private fun settle(until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end && !until()) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    private fun shareLive(path: String, folder: Boolean = false) {
        service.openDialog(path, folder)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
    }

    /** What [step] uploads: waits well past the collection of a burst of saves. */
    private fun uploadsOf(step: () -> Unit): List<String> {
        val before = server.uploads.size
        step()
        Thread.sleep(700)
        shadowOf(Looper.getMainLooper()).idle()
        return server.uploads.toList().drop(before)
    }

    private fun edit(path: String, text: String) {
        val note = graph.store.readNote(path)
        graph.store.save(note, note.document, "$text\n")
        graph.fanoteWorkspace.close(path)
    }

    private fun migration(open: String? = null) =
        FanoteMigration(graph.vault, Files.createTempDirectory("share-work").toFile(), generator, inUse = { it == open }, busyWaitMs = 0)

    /** `S/Plan.md` is shared live; `S/Plan.fanote` beside it is another note. */
    private fun sharedBesideAnotherNote() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        converted("S/Plan.fanote", "OTHER NOTE")
        file("S/Plan.md").writeText("MY NOTE\n")
        file("S/Offen.md").writeText("offen\n")
        shareLive("S/Plan.md")
        assertEquals(listOf("S/Plan.md: S/Plan.md=MY NOTE"), server.uploads.toList())
    }

    private fun saveTheOtherNote(): List<String> = uploadsOf {
        edit("S/Plan.fanote", "OTHER NOTE, edited")
        service.noteSaved("S/Plan.fanote")
    }

    @Test
    fun whileAnOpenNoteHoldsTheConversionUpTheOtherNoteNeverGoesOut() {
        sharedBesideAnotherNote()
        assertTrue(!migration(open = "S/Offen.md").run().finished)
        assertEquals(emptyList<String>(), saveTheOtherNote())
        assertEquals(listOf("S/Plan.md: S/Plan.md=MY NOTE"), uploadsOf { service.noteSaved("S/Plan (2).fanote") })
    }

    @Test
    fun afterAStoppedConversionTheOtherNoteNeverGoesOut() {
        sharedBesideAnotherNote()
        // Another note is still to come, so the run can be stopped right after `S/Plan.md`.
        file("S/Zuletzt.md").writeText("zuletzt\n")
        val vault = graph.vault
        assertTrue(!migration().run(shouldContinue = { !vault.exists("S/Plan (2).fanote") }).finished)
        assertEquals(emptyList<String>(), saveTheOtherNote())
        assertEquals(listOf("S/Plan.md: S/Plan.md=MY NOTE"), uploadsOf { service.noteSaved("S/Plan (2).fanote") })
    }

    @Test
    fun afterARenameOfTheConvertedNoteTheOtherNoteNeverGoesOut() {
        sharedBesideAnotherNote()
        assertTrue(migration().run().finished)
        assertEquals(listOf("S/Plan.md: S/Plan.md=MY NOTE"), uploadsOf { service.noteSaved("S/Plan (2).fanote") })
        graph.store.rename("S/Plan (2).fanote", "Mein Plan")
        assertEquals(emptyList<String>(), saveTheOtherNote())
        assertEquals(emptyList<String>(), uploadsOf { service.noteSaved("S/Mein Plan.fanote") })
    }

    /** Another device converted and its alias list is not here (or it never wrote one): the name alone is no proof. */
    @Test
    fun aGoneNoteIsNotReplacedByTheOneWhoseNameFits() {
        sharedBesideAnotherNote()
        file("S/Plan.md").delete()
        assertEquals(emptyList<String>(), saveTheOtherNote())
    }

    /** An offline cloud folder lists a file and then gives no content for it. */
    @Test
    fun aListedNoteThatCannotBeReadIsNeverSentAsEmptyText() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        file("Weg/Alt.md").writeText("ALT\n")
        file("Weg/Zwei.md").writeText("ZWEI\n")
        val folder = graph.vault
        val offline = object : VaultIo by folder {
            override fun read(path: String): ByteArray? = if (path == "Weg/Alt.md") null else folder.read(path)
        }
        for ((root, isFolder) in listOf("Weg/Alt.md" to false, "Weg" to true)) {
            val sent = runCatching { shareNotesOf(offline, NoteStore(offline), root, isFolder) }.getOrDefault(emptyList())
            assertEquals("$root must send nothing", emptyList<String>(), sent.map { it.path + "=" + it.content })
        }
    }

    /** A folder link holds the whole folder: a note that silently drops out of it is not the last version either. */
    @Test
    fun aFolderWithANoteThatCannotBeToldSendsNothing() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        converted("Ordner/Eins.fanote", "EINS")
        file("Ordner/Kaputt.fanote").writeText("no archive")
        val sent = runCatching { shareNotesOf(graph.vault, graph.store, "Ordner", true) }.getOrDefault(emptyList())
        assertEquals(emptyList<String>(), sent.map { it.path })
    }

    /** The cases that must go on working, with nothing but what a link made before this version remembers. */
    @Test
    fun linksKeepFollowingAnUnchangedAndAConvertedNote() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        file("A/Gleich.md").writeText("GLEICH\n")
        file("B/Text.md").writeText("TEXT\n")
        shareLive("A/Gleich.md")
        shareLive("B/Text.md")
        shareLive("B", folder = true)
        assertEquals(listOf("A/Gleich.md: A/Gleich.md=GLEICH"), uploadsOf { service.noteSaved("A/Gleich.md") })
        // Converted here, as the app does it: the links learn where their notes went.
        val hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : ch.fasrv.fanotes.vault.MigrationSyncHooks {})
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("share-work").toFile(), generator, hooks = hooks).run().finished)
        edit("B/Text.fanote", "TEXT, edited")
        assertEquals(
            listOf("B/Text.md: B/Text.md=TEXT, edited", "B: B/Text.md=TEXT, edited").sorted(),
            uploadsOf { service.noteSaved("B/Text.fanote") }.sorted(),
        )
    }
}
