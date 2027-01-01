package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.sync.SyncHost
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.vault.FanotePackResult
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.asCoroutineDispatcher
import kotlinx.coroutines.async
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * What the sync changes of a `.fanote` it changes under the lock of the note, never while a pack of its working copy is
 * going on: the pack's result counts, and the sync looks again ([ch.fasrv.fanotes.vault.ifFileUnchanged]).
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SyncHostLockTest {
    private val generator = FanoteGenerator("FaNotes", "1", "android")
    private fun archive(text: String) = newMarkdownFanote("Zelle", text.encodeToByteArray(), generator, "2026-12-01T08:00:00.000Z")
    private val fixture = ReaderFixture()
    private val graph = fixture.model().graph
    private val path = "Bio/Zelle.fanote"
    private val file = File(fixture.vault, path)

    private fun refusedDuringAPack(step: suspend (SyncHost, String) -> Any?) {
        file.parentFile!!.mkdirs()
        file.writeBytes(archive("alt\n"))
        val expected = sha256Hex(file.readBytes())
        val note = graph.store.readNote(path)
        graph.store.save(note, note.document, "von hier\n")
        val engine = Executors.newSingleThreadExecutor()
        try {
            val result = graph.fanoteWorkspace.editing(path) {
                val sync = CoroutineScope(engine.asCoroutineDispatcher()).async { step(graph.host(), expected) }
                Thread.sleep(500)
                assertFalse("the sync waits for the note", sync.isCompleted)
                engine.submit {}.get(10, TimeUnit.SECONDS) // and answers meanwhile
                assertTrue(graph.fanoteWorkspace.pack(path) is FanotePackResult.Written)
                sync
            }
            val done = runBlocking { withTimeout(10_000) { result.await() } }
            assertTrue("$done", done == null || done == false)
            assertEquals("von hier", openFanote(file.readBytes()).read(ENTRY_NOTE_MD).decodeToString().trim())
        } finally {
            engine.shutdown()
        }
    }

    @Test
    fun aVersionFromElsewhereWaits() = refusedDuringAPack { host, expected -> host.writeIfUnchanged(path, archive("fremd\n"), 1L, expected) }

    @Test
    fun aLargeDownloadWaits() = refusedDuringAPack { host, expected ->
        val bytes = archive("fremd\n")
        host.writeVerifiedIfUnchanged(path, { bytes.inputStream() }, bytes.size.toLong(), sha256Hex(bytes), 1L, expected)
    }

    @Test
    fun aDeleteFromElsewhereWaits() = refusedDuringAPack { host, expected -> host.removeIfUnchanged(path, expected) }

    @Test
    fun aClearedNoteWaits() = refusedDuringAPack { host, expected -> host.trashIfUnchanged(path, expected) }

    /**
     * The task list and the calendar, under both names: every change of the sync waits for an edit that holds the planner
     * lock, on another thread than its own, and then finds the edit. Also a delete: the edit wins.
     */
    private fun refusedDuringAnEdit(step: suspend (SyncHost, String, String) -> Any?) {
        for (name in listOf("Kalender.md", "Hausaufgaben.fanote")) {
            val list = File(fixture.vault, name)
            list.writeText("before")
            val expected = sha256Hex(list.readBytes())
            val engine = Executors.newSingleThreadExecutor()
            try {
                val sync = synchronized(graph.plannerLock) {
                    val running = CoroutineScope(engine.asCoroutineDispatcher()).async { step(graph.host(), name, expected) }
                    Thread.sleep(500)
                    assertFalse("$name: the sync waits", running.isCompleted)
                    engine.submit {}.get(10, TimeUnit.SECONDS)
                    list.writeText("edited")
                    running
                }
                val done = runBlocking { withTimeout(10_000) { sync.await() } }
                assertTrue("$name: $done", done == null || done == false)
                assertEquals("edited", list.readText())
            } finally {
                engine.shutdown()
            }
        }
    }

    @Test
    fun aListFromElsewhereWaitsForAnEdit() = refusedDuringAnEdit { host, name, expected -> host.writeIfUnchanged(name, "x".encodeToByteArray(), 1L, expected) }

    @Test
    fun aLargeListWaitsForAnEdit() = refusedDuringAnEdit { host, name, expected ->
        val bytes = "x".encodeToByteArray()
        host.writeVerifiedIfUnchanged(name, { bytes.inputStream() }, 1L, sha256Hex(bytes), 1L, expected)
    }

    @Test
    fun theDeleteOfAListWaitsForAnEdit() = refusedDuringAnEdit { host, name, expected -> host.removeIfUnchanged(name, expected) }

    @Test
    fun aClearedListWaitsForAnEdit() = refusedDuringAnEdit { host, name, expected -> host.trashIfUnchanged(name, expected) }

    @Test
    fun withoutAPackTheChangeIsMade() {
        file.parentFile!!.mkdirs()
        file.writeBytes(archive("alt\n"))
        val fremd = archive("fremd\n")
        runBlocking {
            assertEquals(fremd.size.toLong(), graph.host().writeIfUnchanged(path, fremd, 1L, sha256Hex(file.readBytes()))?.size)
            assertTrue(graph.host().removeIfUnchanged(path, sha256Hex(fremd)))
        }
        assertFalse(file.exists())
    }

    /** Handwriting in an old `X.md` goes into the history before the file is replaced; without room there nothing is written. */
    @Test
    fun aVersionIsKeptOrNothingIsReplaced() {
        val note = File(fixture.vault, "Alt.md").apply { parentFile!!.mkdirs(); writeText("von hier\n") }
        val here = note.readBytes()
        val history = File(fixture.vault, ch.fasrv.fanotes.vault.historyDirectory("Alt.md")).apply { parentFile!!.mkdirs(); writeText("x") }
        fun replace(seen: ByteArray) = runBlocking { runCatching { graph.host().writeKeeping("Alt.md", "fremd\n".encodeToByteArray(), 1L, seen) } }
        assertTrue(replace(here).exceptionOrNull() is ch.fasrv.fanotes.vault.VersionNotKeptException)
        assertEquals("von hier\n", note.readText())
        history.delete()
        assertEquals(null, replace("vorher\n".encodeToByteArray()).getOrThrow())
        assertFalse(history.exists())
        assertEquals(6L, replace(here).getOrThrow()?.size)
        assertEquals("fremd\n", note.readText())
        assertEquals(listOf("von hier\n"), history.listFiles()!!.filter { it.extension == "md" }.map { it.readText() })
    }

    /** What the sync brings reaches the pause before the next round of the conversion, so a new entry is not hidden for an hour. */
    @Test
    fun aListThatArrivesBesideItsArchiveCallsForTheConversion() {
        for (name in listOf("Kalender.md", "Kalender.fanote")) File(fixture.vault, name).apply { parentFile!!.mkdirs() }.writeBytes(archive("x\n"))
        val options = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("options").apply { isAccessible = true }.get(graph.engine) as ch.fasrv.fanotes.sync.SyncEngineOptions
        graph.listsBesideArchives.quietMs = 0
        options.onApplied(listOf("Kalender.md"), emptyList())
        runBlocking { withTimeout(5_000) { graph.listsBesideArchives.pause(soon = false) } }
    }
}
