package ch.fasrv.fanotes

import androidx.test.core.app.ApplicationProvider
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
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * What the sync changes of a `.fanote` it changes under the lock of the note, never while a pack of its working copy is
 * going on: the pack's result counts, and the sync looks again ([ch.fasrv.fanotes.vault.ifFileUnchanged]).
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class SyncHostLockTest {
    private val generator = FanoteGenerator("FaNotes", "1", "android")
    private fun archive(text: String) = newMarkdownFanote("Zelle", text.encodeToByteArray(), generator, "2026-12-01T08:00:00.000Z")
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private val path = "Bio/Zelle.fanote"
    private val file get() = File(graph.defaultRoot, path)

    @Before
    fun archivesOn() = graph.writeDesk(graph.readDesk() + ("fanote-format" to "on"))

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
        val note = File(graph.defaultRoot, "Alt.md").apply { parentFile!!.mkdirs(); writeText("von hier\n") }
        val here = note.readBytes()
        val history = File(graph.defaultRoot, ch.fasrv.fanotes.vault.historyDirectory("Alt.md")).apply { parentFile!!.mkdirs(); writeText("x") }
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
        for (name in listOf("Kalender.md", "Kalender.fanote")) File(graph.defaultRoot, name).apply { parentFile!!.mkdirs() }.writeBytes(archive("x\n"))
        val options = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("options").apply { isAccessible = true }.get(graph.engine) as ch.fasrv.fanotes.sync.SyncEngineOptions
        graph.listsBesideArchives.quietMs = 0
        options.onApplied(listOf("Kalender.md"), emptyList())
        runBlocking { withTimeout(5_000) { graph.listsBesideArchives.pause(soon = false) } }
    }
}
