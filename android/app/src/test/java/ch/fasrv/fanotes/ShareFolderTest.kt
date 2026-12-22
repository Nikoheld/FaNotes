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
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.NoteStore
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/** What this device itself does with a shared folder's notes is never taken for another folder. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareFolderTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    /** Takes uploads; has no page to show, so only what is kept here can tell the folder. */
    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())

        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method == "GET") return ShareHttpResponse(503, "")
            if (request.method == "PUT") uploads += request.body
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20) }
    private val record get() = service.shares.value.single()
    private val store by lazy {
        NoteStore(graph.vault, fanote = graph.fanoteWorkspace, changes = service.noteChanges)
    }

    @Before
    fun loose() {
        graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))
        graph.newNotesAsArchives = { false }
        check(graph.shares.shares.value.isEmpty())
    }

    private fun file(path: String) = File(graph.defaultRoot, path).also { it.parentFile?.mkdirs() }

    private fun settle(until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end && !until()) {
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        assertTrue(until())
    }

    private fun sharedFolder() {
        for ((name, text) in listOf("Eins" to "Zelle", "Zwei" to "Kern", "Drei" to "Wand")) file("Bio/$name.md").writeText("# $name\n$text\n")
        file("Bio/Leer.md").writeText("")
        service.openDialog("Bio", true)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
        assertEquals(4, record.holds.size)
    }

    private fun edit(path: String, text: String) {
        val note = store.readNote(path)
        store.save(note, note.document, "$text\n")
    }

    private fun sends(path: String): Int {
        val before = server.uploads.size
        service.noteSaved(path)
        Thread.sleep(700)
        shadowOf(Looper.getMainLooper()).idle()
        return server.uploads.size - before
    }

    @Test
    fun editingEveryNoteHereKeepsTheFolder() {
        sharedFolder()
        for (name in listOf("Eins", "Zwei", "Drei", "Leer")) edit("Bio/$name.md", "# $name\nganz neu $name")
        assertEquals(1, sends("Bio/Eins.md"))
        settle { !record.notUpdated }
    }

    @Test
    fun deletingAndMovingNotesOutHereKeepsTheFolder() {
        sharedFolder()
        store.trashEntry("Bio/Eins.md", "folder-1", "2026-12-22T00:00:00.000Z")
        file("Anderswo").mkdirs()
        store.moveEntry("Bio/Zwei.md", "Anderswo")
        store.delete("Bio/Leer.md")
        file("Bio/Vier.md").writeText("# Vier\nneu\n")
        assertEquals(1, sends("Bio/Vier.md"))
    }

    @Test
    fun convertingTheFolderHereKeepsIt() {
        sharedFolder()
        val hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {})
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("folder-work").toFile(), generator, hooks = hooks).run().finished)
        edit("Bio/Eins.fanote", "# Eins\nnach der Umwandlung")
        edit("Bio/Zwei.fanote", "# Zwei\nnach der Umwandlung")
        edit("Bio/Drei.fanote", "# Drei\nnach der Umwandlung")
        assertEquals(1, sends("Bio/Eins.fanote"))
    }

    @Test
    fun convertedElsewhereKeepsTheFolderByItsBytes() {
        sharedFolder()
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("folder-else").toFile(), generator).run().finished)
        assertEquals(1, sends("Bio/Eins.fanote"))
    }

    /** The store the app really saves with tells the app's own share service. */
    @Test
    fun theAppsStoreTellsTheAppsShares() {
        sharedFolder()
        graph.shares.shares.value = listOf(record)
        graph.store.trashEntry("Bio/Drei.md", "folder-2", "2026-12-22T00:00:00.000Z")
        assertEquals(3, graph.shares.shares.value.single().holds.size)
    }
}
