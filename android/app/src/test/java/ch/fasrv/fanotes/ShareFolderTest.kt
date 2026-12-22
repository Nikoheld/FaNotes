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
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.nio.file.Files

/** A shared folder under the desktop's rule, with no page to ask: only what the link remembers decides. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShareFolderTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    private class Server : ShareTransport {
        val uploads: MutableList<String> = java.util.Collections.synchronizedList(ArrayList<String>())

        override fun exchange(request: ShareHttpRequest): ShareHttpResponse {
            if (request.method == "GET") return ShareHttpResponse(503, "")
            if (request.method == "PUT") uploads += request.body
            return ShareHttpResponse(200, "{}")
        }
    }

    private val server = Server()
    @Volatile private var later = 0L
    private val service by lazy { ShareService(app, graph, server, liveDelayMs = 20, clock = { System.currentTimeMillis() + later }) }
    private val record get() = service.shares.value.single()
    private val store by lazy { NoteStore(graph.vault, fanote = graph.fanoteWorkspace, changes = service.noteChanges) }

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

    private fun sharedFolder(vararg names: String) {
        for (name in names) file("Bio/$name.md").writeText("# $name\nText $name\n")
        service.openDialog("Bio", true)
        service.publish(ShareMode.LIVE)
        settle { service.dialog.value?.created != null || service.dialog.value?.error != null }
        assertEquals(null, service.dialog.value?.error)
        service.closeDialog()
        assertEquals(names.size, record.folder.held.size)
    }

    private fun sends(path: String): Int {
        val before = server.uploads.size
        service.noteSaved(path)
        Thread.sleep(700)
        shadowOf(Looper.getMainLooper()).idle()
        return server.uploads.size - before
    }

    @Test
    fun notesInTheOldFormatEditedElsewhereKeepTheFolder() {
        sharedFolder("Eins", "Zwei", "Drei", "Vier", "Fuenf")
        for (name in listOf("Eins", "Zwei", "Drei")) file("Bio/$name.md").writeText("ganz anderer Text $name\n")
        assertEquals(1, sends("Bio/Eins.md"))
    }

    @Test
    fun notesThatWentAwayElsewhereAreWaitedForAndStillCount() {
        sharedFolder("Eins", "Zwei", "Drei")
        val held = record.folder.held
        assertTrue(file("Bio/Drei.md").delete())
        file("Bio/Neu.md").writeText("neu\n")
        assertEquals(0, sends("Bio/Neu.md"))
        assertFalse(record.notUpdated)
        later = 60_000
        assertEquals(1, sends("Bio/Neu.md"))
        assertEquals(held, record.folder.held)
        // The next one goes too: of the three that were shared one is left, and there is no page to say more.
        assertTrue(file("Bio/Zwei.md").delete())
        file("Bio/Privat.md").writeText("privat\n")
        later = 120_000
        assertEquals(0, sends("Bio/Privat.md"))
        settle { record.notUpdated }
    }

    @Test
    fun renamingMovingAndDeletingHereIsTakenAlongAtOnce() {
        sharedFolder("Eins", "Zwei", "Drei", "Vier")
        file("Anderswo").mkdirs()
        store.rename("Bio/Eins.md", "Anders")
        store.moveEntry("Bio/Zwei.md", "Anderswo")
        store.trashEntry("Bio/Drei.md", "folder-1", "2026-12-22T00:00:00.000Z")
        assertEquals(1, sends("Bio/Vier.md"))
        store.delete("Bio/Vier.md")
        assertEquals(1, sends("Bio/Anders.md"))
    }

    @Test
    fun convertingHereIsTakenAlongAtOnce() {
        sharedFolder("Eins", "Zwei", "Drei")
        val hooks = service.rememberingConversion(graph.vaultId, graph.vault, object : MigrationSyncHooks {})
        assertTrue(FanoteMigration(graph.vault, Files.createTempDirectory("folder-work").toFile(), generator, hooks = hooks).run().finished)
        assertEquals(1, sends("Bio/Eins.fanote"))
        assertTrue(record.folder.held.all { '.' in it })
    }

    /** The store the app really saves with tells the app's own share service. */
    @Test
    fun theAppsStoreTellsTheAppsShares() {
        sharedFolder("Eins", "Zwei", "Drei")
        graph.shares.shares.value = listOf(record)
        graph.store.trashEntry("Bio/Drei.md", "folder-2", "2026-12-22T00:00:00.000Z")
        assertEquals(2, graph.shares.shares.value.single().folder.held.size)
    }
}
