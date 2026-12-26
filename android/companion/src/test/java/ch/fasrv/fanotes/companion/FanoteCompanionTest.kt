package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.sync.retrySoon
import ch.fasrv.fanotes.vault.FANOTE_READ_ONLY_MESSAGE
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.readManagedNote
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * `.fanote` in Kanti+ (phase 2): notes open from their archives and edits land there, the planner reads and writes
 * `Hausaufgaben.fanote`, the flag keeps archives untouched while off, the task and calendar notes stay out of the note
 * list under both names, a PDF note's reader gets `document.pdf`, and the search index reads archives without a
 * working copy. No exported activity and no packaging change: this is all inside the graph.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class FanoteCompanionTest {
    private val fixture = ReaderFixture()
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")
    private val now = "2026-12-01T08:00:00.000Z"

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** As the app's `onCreate` does (not run here). Without it `t()` throws unless an earlier class of the run installed it. */
    @Before fun language() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    /** The flag straight into the settings, whatever its default (the beta switches it on by default). */
    private fun flag(on: Boolean) {
        ApplicationProvider.getApplicationContext<Application>().getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE)
            .edit().putBoolean(CompanionGraph.FANOTE_FORMAT_PREF, on).commit()
    }

    private fun file(path: String) = File(fixture.vault, path)

    private fun homeworkArchive(vararg tasks: HomeworkTask) =
        newMarkdownFanote("Hausaufgaben", serializeHomeworkMarkdown(HomeworkDocument(tasks.toList())).toByteArray(), generator, now)

    @Test
    fun thePlannerReadsAndWritesHausaufgabenFanote() {
        fixture.writeBytes("Hausaufgaben.fanote", homeworkArchive(HomeworkTask("t1", "Mathe", updatedAt = now)))
        val model = fixture.model()
        model.graph.setFanoteEnabled(true)
        assertEquals(listOf("t1"), model.graph.homework().tasks.map { it.id })
        model.graph.setHomeworkDone("t1", true)
        val stored = parseHomeworkMarkdown(readManagedNote(model.graph.baseVault, "Hausaufgaben.md")!!.decodeToString())
        assertTrue(stored.tasks.single().done)
        assertFalse(file("Hausaufgaben.md").exists())
        assertTrue(model.graph.notes().none { it.path.startsWith("Hausaufgaben") || it.path.startsWith("Kalender") })
    }

    @Test
    fun editingAndCompletingATaskKeepsItsLessonAndUnknownFields() {
        val task = HomeworkTask(
            "t1", "Mathe", updatedAt = now,
            lesson = ch.fasrv.fanotes.desk.HomeworkLesson("Mathematik", "2026-12-14T08:00", "opaque-key-1"),
            extra = mapOf("futureField" to """{"a":[1,"x"]}"""),
        )
        fixture.writeBytes("Hausaufgaben.fanote", homeworkArchive(task))
        val model = fixture.model()
        model.graph.setFanoteEnabled(true)
        model.graph.saveHomeworkTask(model.graph.homework().tasks.single().copy(title = "Mathe 2"))
        model.graph.setHomeworkDone("t1", true)
        val stored = parseHomeworkMarkdown(readManagedNote(model.graph.baseVault, "Hausaufgaben.md")!!.decodeToString()).tasks.single()
        assertEquals("Mathe 2", stored.title)
        assertTrue(stored.done)
        assertEquals(task.lesson, stored.lesson)
        assertEquals(task.extra, stored.extra)
    }

    @Test
    fun withTheFlagOffNothingIsWrittenIntoAnArchive() {
        val bytes = homeworkArchive(HomeworkTask("t1", "Mathe", updatedAt = now))
        fixture.writeBytes("Hausaufgaben.fanote", bytes)
        fixture.writeBytes("Bio/Zelle.fanote", newMarkdownFanote("Zelle", "# Zelle\n\nalt\n".toByteArray(), generator, now))
        flag(false)
        val model = fixture.model()
        val error = runCatching { model.graph.setHomeworkDone("t1", true) }.exceptionOrNull()
        assertEquals(FANOTE_READ_ONLY_MESSAGE, error?.message)
        assertArrayEquals(bytes, file("Hausaufgaben.fanote").readBytes())
        val editor = fixture.open(model, "Bio/Zelle.fanote")
        assertTrue(editor.markdown.contains("alt"))
        assertTrue("an archive is read-only while the flag is off", editor.readOnly)
    }

    @Test
    fun aNoteEditedInKantiPlusLandsInItsArchive() {
        fixture.writeBytes("Bio/Zelle.fanote", newMarkdownFanote("Zelle", "# Zelle\n\nalt\n".toByteArray(), generator, now))
        val model = fixture.model()
        model.graph.setFanoteEnabled(true)
        assertTrue(model.graph.notes("Bio").any { it.path == "Bio/Zelle.fanote" })
        val editor = fixture.open(model, "Bio/Zelle.fanote")
        assertFalse(editor.readOnly)
        editor.editText("# Zelle\n\nvom Handy\n")
        editor.flush()
        val end = System.currentTimeMillis() + 10_000
        fun packed() = runCatching { openFanote(file("Bio/Zelle.fanote").readBytes()).readText(ENTRY_NOTE_MD).contains("vom Handy") }.getOrDefault(false)
        while (!packed() && System.currentTimeMillis() < end) { idle(); Thread.sleep(20) }
        assertTrue("the edit is packed into the archive", packed())
        assertFalse(file("Bio/Zelle.md").exists())
    }

    /** Another note, from the same template, took the name while the editor held an edit: that edit goes into a copy of the old one. */
    @Test
    fun anUnsavedEditGoesIntoACopyWhenAnotherNoteTookTheName() {
        val text = "# Zelle\n\nVorlage\n"
        fixture.writeBytes("Bio/Zelle.fanote", newMarkdownFanote("Zelle", text.toByteArray(), generator, now))
        val model = fixture.model()
        model.graph.setFanoteEnabled(true)
        val editor = fixture.open(model, "Bio/Zelle.fanote")
        val another = newMarkdownFanote("Zelle", text.toByteArray(), generator, "2026-12-20T08:00:00.000Z")
        fixture.writeBytes("Bio/Zelle.fanote", another)
        editor.editText(text + "spät vom Handy\n")
        editor.flush()
        fun copies() = file("Bio").list().orEmpty().filter { "(Konflikt " in it }
        val end = System.currentTimeMillis() + 10_000
        while ((copies().isEmpty() || editor.note?.created != "2026-12-20T08:00:00.000Z") && System.currentTimeMillis() < end) { idle(); Thread.sleep(20) }
        assertTrue(openFanote(file("Bio/${copies().single()}").readBytes()).readText(ENTRY_NOTE_MD).contains("spät vom Handy"))
        assertEquals("the page shows the new note", "2026-12-20T08:00:00.000Z", editor.note?.created)
        assertFalse(editor.note!!.markdown.contains("spät vom Handy"))
        model.graph.packFanotes()
        assertTrue("the new note, byte for byte", another.contentEquals(file("Bio/Zelle.fanote").readBytes()))
    }

    @Test
    fun aPdfNoteReadsItsDocumentAndSearchReadsArchivesWithoutAWorkingCopy() {
        val pdf = ByteArray(30_000) { (it % 89).toByte() }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }
        fixture.writeBytes(
            "Skript.fanote",
            writeFanote(
                FanoteWriteInput(
                    "pdf", "Skript", now, now, generator,
                    mapOf(ENTRY_DOCUMENT_PDF to pdf, "note.famd" to ByteArray(0), ENTRY_PREVIEW_PDF to pdf),
                    FanotePreviewInput.Current,
                ),
            ).bytes,
        )
        fixture.writeBytes("Chemie.fanote", newMarkdownFanote("Chemie", "# Chemie\n\nTitration\n".toByteArray(), generator, now))
        val model = fixture.model()
        val snapshot = ch.fasrv.fanotes.vault.readFanoteNoteSnapshot(model.graph.vault, "Chemie.fanote")!!
        assertTrue(snapshot.markdown.contains("Titration"))
        assertTrue("no working copy for the index", model.graph.fanoteWorkspace.openPaths().isEmpty())
        fixture.open(model, "Skript.fanote")
        assertArrayEquals(pdf, model.graph.pdfFileOf("Skript.fanote").readBytes())
    }

    /** FANOTE-REVIEW-1: the background job packs working copies first, so unpacked edits reach the archive. */
    @Test
    fun theBackgroundJobPacksEditsLeftInWorkingCopies() {
        fixture.writeBytes("Bio/Hinten.fanote", newMarkdownFanote("Hinten", "# Hinten\n\nalt\n".toByteArray(), generator, now))
        val model = fixture.model()
        // The flag straight into the settings: setFanoteEnabled would start a conversion that packs on its own.
        ApplicationProvider.getApplicationContext<Application>().getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE)
            .edit().putBoolean(CompanionGraph.FANOTE_FORMAT_PREF, true).commit()
        val note = model.graph.store.readNote("Bio/Hinten.fanote")
        model.graph.store.save(note, note.document, "# Hinten\n\nim Hintergrund\n")
        assertFalse(openFanote(file("Bio/Hinten.fanote").readBytes()).readText(ENTRY_NOTE_MD).contains("im Hintergrund"))
        kotlinx.coroutines.runBlocking { model.graph.backgroundSync() }
        assertTrue(openFanote(file("Bio/Hinten.fanote").readBytes()).readText(ENTRY_NOTE_MD).contains("im Hintergrund"))
    }

    /**
     * Re-review merge of #1704 into #1685: the sync streams the files on disk (baseVault), never through the overlay,
     * which serves (and opens) an open note's working copy for some paths, such as a PDF note's side pages.
     */
    @Test
    fun theSyncStreamsTheFilesOnDiskNotTheWorkingCopies() {
        val pdf = ByteArray(30_000) { (it % 89).toByte() }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }
        fixture.writeBytes(
            "Skript.fanote",
            writeFanote(
                FanoteWriteInput(
                    "pdf", "Skript", now, now, generator,
                    mapOf(ENTRY_DOCUMENT_PDF to pdf, "note.famd" to ByteArray(0), ENTRY_PREVIEW_PDF to pdf),
                    FanotePreviewInput.Current,
                ),
            ).bytes,
        )
        val side = ".fanotes/pdf-side/Skript.fanote.famd"
        val onDisk = "side pages as the sync knows them".toByteArray()
        fixture.writeBytes(side, onDisk)
        val model = fixture.model()
        val host = model.graph.host()
        assertTrue(host.streams)
        assertArrayEquals(onDisk, host.openStream(side)!!.use { it.readBytes() })
        assertTrue("the sync opened no working copy", model.graph.fanoteWorkspace.openPaths().isEmpty())
        assertTrue(host.openSource("Skript.fanote") != null)
        kotlinx.coroutines.runBlocking { host.remove(side) }
        assertFalse(file(side).exists())
        assertTrue(model.graph.fanoteWorkspace.openPaths().isEmpty())
    }

    /** A large background download reaches the phone's vault only whole and checked; a wrong one leaves the old file. */
    @Test
    fun theSyncWritesALargeDownloadOnlyWhenItIsIntact() {
        val old = ByteArray(5_000) { 1 }
        fixture.writeBytes("Docs/Big.pdf", old)
        val model = fixture.model()
        val host = model.graph.host()
        val pdf = ByteArray(200_000) { (it % 97).toByte() }
        val sha = ch.fasrv.fanotes.sync.sha256Hex(pdf)
        val damaged = pdf.copyOf().also { it[100] = 7 }
        val refused = runCatching { kotlinx.coroutines.runBlocking { host.writeVerified("Docs/Big.pdf", { damaged.inputStream() }, damaged.size.toLong(), sha, 1_000) } }
        assertTrue(refused.isFailure)
        assertArrayEquals(old, file("Docs/Big.pdf").readBytes())
        val stat = kotlinx.coroutines.runBlocking { host.writeVerified("Docs/Big.pdf", { pdf.inputStream() }, pdf.size.toLong(), sha, 1_000) }
        assertEquals(pdf.size.toLong(), stat.size)
        assertArrayEquals(pdf, file("Docs/Big.pdf").readBytes())
        assertTrue("no temp files stay", file("Docs").listFiles().orEmpty().all { it.name == "Big.pdf" })
    }

    /** Desktop re-review 3: switching the flag on records when, so an undo after that is not converted again. */
    @Test
    fun switchingTheFlagOnRecordsWhenForTheUndoRule() {
        flag(false)
        val model = fixture.model()
        val prefs = ApplicationProvider.getApplicationContext<Application>().getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE)
        assertEquals(0L, prefs.getLong(CompanionGraph.FANOTE_FORMAT_SINCE_PREF, 0L))
        val before = System.currentTimeMillis()
        model.graph.setFanoteEnabled(true)
        val since = prefs.getLong(CompanionGraph.FANOTE_FORMAT_SINCE_PREF, 0L)
        assertTrue(since >= before)
        // Switching it on while on keeps the time; off and on again moves it.
        model.graph.setFanoteEnabled(true)
        assertEquals(since, prefs.getLong(CompanionGraph.FANOTE_FORMAT_SINCE_PREF, 0L))
        idle()
    }

    @Test
    fun kantiPlusKeepsItsPackaging() {
        val manifest = File("src/main/AndroidManifest.xml").readText()
        assertFalse("no .fanote intent filter in Kanti+", manifest.contains("fanote"))
    }

    /**
     * Beta.5 check: the conversion (on by default) leaves a note open in the editor alone, so writing in it never
     * turns into a conflict copy; the rest converts, the planner hold does not stop it, and the note converts once
     * the editor is closed.
     */
    @Test
    fun aNoteOpenInTheEditorIsNotConvertedUnderIt() {
        flag(true)
        fixture.write("Bio/Zelle.md", "# Zelle\n\nalt\n")
        fixture.write("Bio/Andere.md", "# Andere\n")
        fixture.write("Kalender.md", "# Kalender\n")
        val model = fixture.model()
        model.graph.setPlannerHold(true)
        model.graph.fanoteBusyWaitMs = 0
        model.graph.fanoteQuietMs = 0
        val editor = fixture.open(model, "Bio/Zelle.md")
        kotlinx.coroutines.runBlocking { model.graph.runFanoteRollout() }
        assertTrue(file("Bio/Zelle.md").exists())
        assertFalse("no archive under the open note", file("Bio/Zelle.fanote").exists())
        assertTrue(file("Bio/Andere.fanote").exists())
        assertTrue("the planner hold does not stop the conversion", file("Kalender.fanote").exists())
        assertTrue(model.graph.fanoteRolloutStatus.value.retrySoon())
        editor.editText("# Zelle\n\nneu\n")
        assertTrue(kotlinx.coroutines.runBlocking { editor.close() })
        assertTrue(file("Bio/Zelle.md").readText().contains("neu"))
        assertEquals(listOf("Andere.fanote", "Zelle.md"), file("Bio").list()!!.sorted())
        kotlinx.coroutines.runBlocking { model.graph.runFanoteRollout() }
        assertFalse(file("Bio/Zelle.md").exists())
        assertTrue(openFanote(file("Bio/Zelle.fanote").readBytes()).readText(ENTRY_NOTE_MD).contains("neu"))
    }
}
