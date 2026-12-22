package ch.fasrv.fanotes

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.writeFamdFile
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.recognition.PageReading
import ch.fasrv.fanotes.recognition.ReadLine
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Handwriting of notes nobody opened is read for the search: once, without a change to any note, and never against the pen. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class InkBacklogTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private val vault get() = graph.defaultRoot
    private val reads = AtomicInteger()

    /** Ink whose first point names it: the reader below "reads" a word from it. */
    private fun ink(at: Double, transcript: String = "") = InkDocument(
        title = "Seite", paperStyle = "plain", sourceWidth = 900.0, sourceHeight = 1273.0,
        strokes = listOf(
            InkStroke(
                points = List(8) { StrokePoint(at + it * 0.01, 0.3, it * 8.0, 0.5, 0.0, 0.0, "pen") },
                baseWidth = 2.6, pressureEnabled = false, color = "#202333", purpose = "handwriting",
            ),
        ),
        createdAt = "2026-12-01T10:00:00.000Z", updatedAt = "2026-12-01T10:00:00.000Z",
        extras = if (transcript.isEmpty()) JsonValue.Obj() else JsonValue.Obj().also { it.put("searchTranscript", JsonValue.Str(transcript)) },
    )

    private fun famd(document: InkDocument) = writeFamdFile("", JsonValue.Obj(), document, "v2").bytes

    private fun word(ink: NoteInk) = when ((ink.strokes.first().points.first().x * 10).toInt()) {
        1 -> "Schmetterling"
        2 -> "Regenbogen"
        3 -> "Lokomotive"
        else -> "Birnbaum"
    }

    private suspend fun read(ink: NoteInk): PageReading {
        reads.incrementAndGet()
        return PageReading(listOf(ReadLine(0.3, 0.02, word(ink))), emptyList())
    }

    /** Robolectric's own clock stands still. */
    private fun quiet() = QuietInput { System.nanoTime() / 1_000_000 }.also { it.shown(true) }

    private fun backlog(quiet: QuietInput = quiet(), awaitModel: suspend () -> Unit = {}, readings: InkReadingStore = graph.inkReadings, read: suspend (NoteInk) -> PageReading = ::read) = InkBacklog(
        graph.docIndex.sources, readings, DoneFiles(File(graph.defaultRoot.parentFile, "recognition/readings/done")), quiet,
        graph.docIndex::inkOf, awaitModel, read, graph.docIndex::putHandwriting, quietMs = 20, shortestRestMs = 1,
    )

    private fun hits(word: String) = graph.docIndex.search(word).map { it.path }

    private suspend fun until(what: String, holds: () -> Boolean) {
        withTimeoutOrNull(20_000) { while (!holds()) delay(20) } ?: throw AssertionError("Not reached: $what")
    }

    private fun running(reader: InkBacklog, body: suspend () -> Unit) = runBlocking {
        val scope = CoroutineScope(Dispatchers.Default)
        val job = scope.launch { reader.run() }
        try {
            body()
        } finally {
            job.cancel()
            job.join()
            scope.cancel()
        }
    }

    @Test
    fun handwritingOfNotesNobodyOpenedIsFoundAndNothingElseChanges() {
        File(vault, "Allein.famd").writeBytes(famd(ink(0.1)))
        File(vault, "Mit Text.md").writeText("# Mit Text\n\nGetippt\n")
        File(vault, "Mit Text.famd").writeBytes(famd(ink(0.2, transcript = "0.3000\tApfelkuchen")))
        File(vault, "Heft.pdf").writeBytes("%PDF-1.4 kein Text".toByteArray())
        File(vault, "Heft.famd").writeBytes(famd(ink(0.3)))
        val fanote = writeFanote(
            FanoteWriteInput(
                kind = "famd", title = "Archiv", created = "2026-12-01T10:00:00.000Z", modified = "2026-12-01T10:00:00.000Z",
                generator = FanoteGenerator("FaNotes", "2026.12.3", "linux"),
                entries = mapOf(ENTRY_NOTE_FAMD to famd(ink(0.4)), ENTRY_PREVIEW_PDF to "%PDF-1.4\n%%EOF\n".toByteArray()),
                preview = FanotePreviewInput.Source(ch.fasrv.fanotes.vault.UNRENDERED_PREVIEW_SOURCE),
            ),
        ).bytes
        File(vault, "Archiv.fanote").writeBytes(fanote)
        val files = vault.listFiles()!!.filter { it.isFile }
        files.forEach { it.setLastModified(1_760_000_000_000) }
        val before = files.associate { it.name to it.readBytes() }

        graph.docIndex.refresh()
        running(backlog()) {
            until("the archive is read") { hits("Birnbaum") == listOf("Archiv.fanote") }
            until("the others too") { hits("Regenbogen").isNotEmpty() && hits("Lokomotive").isNotEmpty() && hits("Schmetterling").isNotEmpty() }
        }
        assertEquals(listOf("Allein.famd"), hits("Schmetterling"))
        assertEquals(listOf("Mit Text.md"), hits("Regenbogen"))
        assertEquals("the note's own text stays findable", listOf("Mit Text.md"), hits("Apfelkuchen"))
        assertEquals("handwriting on a PDF", listOf("Heft.pdf"), hits("Lokomotive"))
        assertEquals("the typed text is still there", listOf("Mit Text.md"), hits("Getippt"))
        assertEquals(4, reads.get())
        for (file in vault.listFiles()!!.filter { it.isFile }) {
            assertArrayEquals(file.name, before[file.name], file.readBytes())
            assertEquals(file.name, 1_760_000_000_000, file.lastModified())
        }

        // The next start: nothing is read again, a file that only got a new time included.
        File(vault, "Allein.famd").setLastModified(1_760_000_100_000)
        val index = DocIndexService(ApplicationProvider.getApplicationContext<Application>(), graph)
        index.refresh()
        val looked = AtomicInteger()
        running(InkBacklog(index.sources, InkReadingStore(File(graph.defaultRoot.parentFile, "recognition/readings")), DoneFiles(File(graph.defaultRoot.parentFile, "recognition/readings/done")), quiet(), { files, source -> looked.incrementAndGet(); index.inkOf(files, source) }, {}, ::read, index::putHandwriting, 20, 1)) {
            until("the index is up") { index.sources.value != null }
            delay(600)
        }
        assertEquals(4, reads.get())
        assertEquals("only the file with the new time is looked at", 1, looked.get())
        assertEquals(listOf("Allein.famd"), index.search("Schmetterling").map { it.path })
    }

    @Test
    fun handwritingThatIsGoneIsNotFoundAnyMore() {
        val note = File(vault, "Notiz.famd").apply { writeBytes(famd(ink(0.1))) }
        File(vault, "Notiz.md").writeText("Text")
        graph.docIndex.refresh()
        running(backlog()) {
            until("read") { hits("Schmetterling").isNotEmpty() }
            note.writeBytes(famd(ink(0.1).copy(strokes = emptyList())))
            note.setLastModified(1_760_000_200_000)
            graph.docIndex.refresh()
            until("gone") { hits("Schmetterling").isEmpty() }
        }
    }

    @Test
    fun aTouchStopsTheReadingAtOnceAndItStartsAgainAtTheNextRest() = runBlocking {
        val quiet = quiet()
        val started = AtomicInteger()
        var stopped = false
        val reading = async(Dispatchers.Default) {
            quiet.whileQuiet(40) {
                if (started.incrementAndGet() == 1) try { awaitCancellation() } finally { stopped = true }
                "read"
            }
        }
        until("the first try") { started.get() == 1 }
        quiet.touched()
        until("stopped") { stopped }
        assertEquals("read", withTimeout(20_000) { reading.await() })
        assertEquals(2, started.get())
        // Out of sight nothing starts.
        quiet.shown(false)
        assertNull(withTimeoutOrNull(300) { quiet.whileQuiet(1) { "read" } })
    }

    @Test
    fun aReaderThatDoesNotWorkIsLeftAloneAndAPageThatFailsTwiceToo() = runBlocking {
        for (at in 1..4) File(vault, "Seite $at.famd").writeBytes(famd(ink(at / 10.0)))
        graph.docIndex.refresh()
        val tries = AtomicInteger()
        val broken: suspend (NoteInk) -> PageReading = { tries.incrementAndGet(); throw IllegalStateException("broken") }
        withTimeout(20_000) { backlog(read = broken).run() }
        assertEquals(3, tries.get())
        // The next start tries the same three once more, then only the fourth page is left.
        withTimeout(20_000) { backlog(read = broken).run() }
        assertEquals(6, tries.get())
        running(backlog()) { until("the fourth") { hits("Birnbaum").isNotEmpty() } }
        assertEquals(1, reads.get())
        assertTrue(hits("Schmetterling").isEmpty())
    }

    /** Every pause while writing leaves a reading of the page as it was then: the full store drops those, not the reader. */
    @Test
    fun aFullStoreMakesRoomFromOldVersions() = runBlocking {
        for (at in 1..3) File(vault, "Seite $at.famd").writeBytes(famd(ink(at / 10.0)))
        graph.docIndex.refresh()
        val readings = InkReadingStore(File(graph.defaultRoot.parentFile, "small"), maxEntries = 20)
        for (at in 1..19) readings.save(at.toString().padStart(64, '0'), "0.3000\talt")
        assertTrue(readings.full)
        running(backlog(readings = readings)) { until("all three are read") { reads.get() == 3 && DoneFiles(File(graph.defaultRoot.parentFile, "recognition/readings/done")).readings().size == 3 } }
        assertFalse(readings.has("1".padStart(64, '0')))
        assertTrue(DoneFiles(File(graph.defaultRoot.parentFile, "recognition/readings/done")).readings().all { readings.has(it) })
    }

    @Test
    fun aStoreFullOfReadingsInUseEndsTheReading() = runBlocking {
        for (at in 1..4) File(vault, "Seite $at.famd").writeBytes(famd(ink(at / 10.0)))
        graph.docIndex.refresh()
        val readings = InkReadingStore(File(graph.defaultRoot.parentFile, "tiny"), maxEntries = 2)
        withTimeout(20_000) { backlog(readings = readings).run() }
        assertEquals("nothing pushes out what was just read", 2, reads.get())
    }

    /** A full disk: the page is not counted as read, the next start reads it. */
    @Test
    fun aPageWhoseReadingWasNotSavedIsReadAgain() = runBlocking {
        for (at in 1..3) File(vault, "Seite $at.famd").writeBytes(famd(ink(at / 10.0)))
        graph.docIndex.refresh()
        val noFolder = File(graph.defaultRoot.parentFile, "no-folder").apply { parentFile!!.mkdirs(); writeText("a file") }
        repeat(3) { withTimeout(20_000) { backlog(readings = InkReadingStore(noFolder)).run() } }
        assertEquals("three pages a start, never given up", 9, reads.get())
        running(backlog()) { until("read once there is room") { hits("Schmetterling").isNotEmpty() && hits("Regenbogen").isNotEmpty() && hits("Lokomotive").isNotEmpty() } }
    }

    @Test
    fun inkWithoutAPointIsNoHandwriting() = runBlocking {
        val document = ink(0.1)
        File(vault, "Leer.famd").writeBytes(famd(document.copy(strokes = document.strokes.map { it.copy(points = emptyList()) })))
        File(vault, "Seite.famd").writeBytes(famd(ink(0.2)))
        graph.docIndex.refresh()
        running(backlog()) { until("the real page") { hits("Regenbogen").isNotEmpty() } }
        assertEquals(1, reads.get())
    }

    @Test
    fun theModelComesByItselfOnceAndNeverAfterTheUserRemovedIt() = runBlocking {
        val scope = CoroutineScope(Dispatchers.Default)
        val context = ApplicationProvider.getApplicationContext<Application>()
        fun store() = InkModelStore(context, scope).also { it.refresh() }
        val asked = AtomicInteger()
        suspend fun waited(store: InkModelStore, free: Boolean) = withTimeoutOrNull(500) { store.awaitForSearch { asked.incrementAndGet(); free } }
        val metered = store()
        assertNull(waited(metered, free = false))
        assertTrue("nothing loads on a network that costs", metered.state.value is ch.fasrv.fanotes.recognition.InkModelState.Missing)
        assertEquals(1, asked.get())
        metered.remove()
        assertNull(waited(store(), free = true))
        assertEquals("the network is not even looked at", 1, asked.get())
        assertFalse(File(context.filesDir, "recognition/fanotes-ink").exists())
        scope.cancel()
    }
}
