package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.schulnetz.NotifyLink
import ch.fasrv.fanotes.vault.NoteKind
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A note that cannot be saved and is whole in its recovery copy can be left after a question: no stroke is lost, and the
 * work opens again from the list. Every stroke has its own height. Made-up data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class KantiStuckEditorTest {
    private val fixture = ReaderFixture()
    private val apps = OpenedApps()
    private val own = "#220000"
    private val small = 4_000L
    private val large = 50L * 1024 * 1024
    private val kept get() = File(fixture.app.filesDir, "note-recovery")

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun settle() = repeat(50) { idle(); Thread.sleep(10) }
    private fun waitFor(what: String, done: () -> Boolean) {
        val until = System.currentTimeMillis() + 30_000
        while (!done()) { check(System.currentTimeMillis() < until) { "timed out: $what" }; idle(); Thread.sleep(5) }
    }

    @Before fun app() {
        AppLanguage.install(fixture.app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(fixture.app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    @After fun release() { kept.setWritable(true); apps.release() }

    private fun pdf(file: File, size: Long) {
        file.parentFile!!.mkdirs()
        file.writeBytes("%PDF-1.7\n% OWN\n1 0 obj<<>>endobj\ntrailer<<>>\n".toByteArray())
        RandomAccessFile(file, "rw").use { if (size > it.length()) it.setLength(size) }
    }

    private inner class Stuck(val dir: String = "p", size: Long = small, inked: Boolean = true, waitHash: Boolean = true) {
        val model: CompanionModel
        val scan: File
        val path = "$dir/Scan.pdf"
        val editor: NoteEditorController
        val drawn = ArrayList<Int>()

        init {
            fixture.vault.listFiles()?.forEach { it.deleteRecursively() }
            kept.setWritable(true); kept.deleteRecursively()
            model = apps.add(fixture.model())
            scan = File(fixture.vault, path)
            pdf(scan, size)
            scan.setLastModified(System.currentTimeMillis() - 600_000)
            fixture.write("B.md", "# B\n")
            fixture.write("C.md", "# C\n")
            editor = fixture.open(model, path)
            if (inked) write()
            if (waitHash) waitFor("hash") { editor.note?.pdf?.hash != null }
        }

        fun write() {
            val height = drawn.size + 1
            drawn += height
            val session = editor.session!!
            session.beginStroke()
            for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, height / 20.0, i * 8.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(color = own), "2026-12-24T12:00:00.000Z")
            editor.inkChanged()
            kotlinx.coroutines.runBlocking { editor.save(urgent = true) }
            settle()
        }

        fun refuseSaves() { editor.beforeSave = { throw IOException("synthetic: the disk refused") } }

        fun heights(strokes: List<InkStroke>) = strokes.filter { it.color == own }.map { Math.round(it.points.first().y * 20).toInt() }.sorted()
        fun copies() = model.graph.noteRecovery.list().map { heights(model.graph.noteRecovery.read(it).document.strokes) }
        fun inNote(path: String) = heights(model.graph.store.readNote(path).document.strokes)
        fun isPdfNote(path: String) = model.graph.store.readNote(path).kind == NoteKind.PDF
        fun orphans() = File(fixture.vault, dir).listFiles().orEmpty().filter { it.extension == "famd" && !File(it.parentFile, it.nameWithoutExtension + ".pdf").exists() }
            .associate { it.name to it.readText() }

        /** The back arrow. */
        fun back() { model.closeEditor(); settle() }
        fun leave() { model.leaveNote(); settle() }

        fun left() {
            assertNull("still in the note", model.editor)
            assertTrue("still on the editor page", model.route.page != Page.Editor)
            assertNull(model.leaveQuestion)
        }

        /** Opens the one copy from the list, as a person does, and returns the new note. */
        fun restore(): String {
            waitFor("listed") { model.recovery.items.size == 1 }
            val before = notes()
            model.recovery.open(model.recovery.items.single())
            waitFor("restored") { model.recovery.opening == null && notes() != before }
            return (notes() - before).single { !it.endsWith(".famd") }
        }

        private fun notes() = fixture.vault.walkTopDown().filter { it.isFile && ".fanotes" !in it.path }.map { it.relativeTo(fixture.vault).path }.toSet()
    }

    private data class Row(val label: String, val size: Long, val inked: Boolean, val wait: Boolean, val famdToo: Boolean, val touch: Boolean = false)

    /** Deleted (with and without its handwriting file) or only touched: asked, left, one copy, restored, another note opens. */
    private fun stuckAndLeft(row: Row) {
        val page = Stuck(size = row.size, inked = row.inked, waitHash = row.wait)
        val famd = File(fixture.vault, "${page.dir}/Scan.famd")
        if (row.touch) check(page.scan.setLastModified(System.currentTimeMillis())) else { page.scan.delete(); if (row.famdToo) famd.delete() }
        val before = page.orphans()
        page.write(); page.write()
        page.back()
        assertNotNull("not asked (${page.editor.error})", page.model.leaveQuestion)
        assertSame("the note stays while asked", page.editor, page.model.editor)
        page.leave()
        page.left()
        assertEquals("the copies", listOf(page.drawn), page.copies())
        assertEquals("a handwriting file was written without its PDF", before, page.orphans())
        waitFor("listed at once") { page.model.recovery.items.size == 1 }
        assertTrue("the library says so", page.model.recovery.unseen)
        page.model.openNote("B.md")
        waitFor("another note") { page.model.editor?.path == "B.md" && page.model.editor?.loading == false }
        page.model.closeEditor(); settle()
        val restored = page.restore()
        assertEquals("restored strokes", page.drawn, page.inNote(restored))
        assertEquals("the PDF comes back with a touched note only: $restored", row.touch, page.isPdfNote(restored))
    }

    @Test fun smallWithInkPdfOnly() = stuckAndLeft(Row("small with-ink", small, true, true, false))
    @Test fun smallFirstStrokePdfOnly() = stuckAndLeft(Row("small first-stroke", small, false, true, false))
    @Test fun largeWithInkPdfOnly() = stuckAndLeft(Row("large with-ink", large, true, false, false))
    @Test fun largeFirstStrokePdfOnly() = stuckAndLeft(Row("large first-stroke", large, false, false, false))
    @Test fun smallWithInkPdfAndFamd() = stuckAndLeft(Row("small with-ink", small, true, true, true))
    @Test fun smallFirstStrokePdfAndFamd() = stuckAndLeft(Row("small first-stroke", small, false, true, true))
    @Test fun largeWithInkPdfAndFamd() = stuckAndLeft(Row("large with-ink", large, true, false, true))
    @Test fun largeFirstStrokePdfAndFamd() = stuckAndLeft(Row("large first-stroke", large, false, false, true))
    @Test fun touchedBeforeItWasRead() = stuckAndLeft(Row("touch", large, false, false, false, touch = true))

    @Test fun aRenamedPdfComesBackWithTheCopy() {
        val page = Stuck()
        page.refuseSaves()
        page.write()
        check(page.scan.renameTo(File(fixture.vault, "p/Elsewhere.pdf")))
        check(File(fixture.vault, "p/Scan.famd").renameTo(File(fixture.vault, "p/Elsewhere.famd")))
        page.back(); page.leave(); page.left()
        val restored = page.restore()
        assertTrue(restored, page.isPdfNote(restored))
        assertEquals(page.drawn, page.inNote(restored))
        assertEquals("the renamed note is not changed", listOf(1), page.inNote("p/Elsewhere.pdf"))
    }

    @Test fun stayThenThePdfComesBackAndTheSaveWorks() {
        val page = Stuck()
        val bytes = page.scan.readBytes()
        page.scan.delete()
        page.write()
        page.back()
        assertNotNull(page.model.leaveQuestion)
        page.scan.writeBytes(bytes)
        page.model.stayInNote()
        assertSame(page.editor, page.model.editor)
        assertEquals(Page.Editor, page.model.route.page)
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofSeconds(20))
        waitFor("saved without a further stroke") { !page.editor.dirty && !page.editor.saving }
        assertEquals(page.drawn, page.inNote(page.path))
        page.write()
        page.back()
        page.left()
        assertEquals(page.drawn, page.inNote(page.path))
        assertEquals(emptyList<List<Int>>(), page.copies())
    }

    @Test fun aSaveThatWorksByTheTimeOfLeavingLeavesNoCopy() {
        val page = Stuck()
        val bytes = page.scan.readBytes()
        page.scan.delete()
        page.write()
        page.back()
        assertNotNull(page.model.leaveQuestion)
        page.scan.writeBytes(bytes)
        page.leave()
        page.left()
        assertEquals(page.drawn, page.inNote(page.path))
        assertEquals(emptyList<List<Int>>(), page.copies())
    }

    private fun staysWithoutAQuestion(page: Stuck) {
        page.back()
        assertNull("asked", page.model.leaveQuestion)
        assertSame(page.editor, page.model.editor)
        assertEquals(Page.Editor, page.model.route.page)
        assertNotNull("its message", page.editor.error)
        page.model.openNote("B.md"); settle()
        assertNull(page.model.leaveQuestion)
        assertSame(page.editor, page.model.editor)
        page.model.applyNotify(NotifyLink("exam")); settle()
        assertNull(page.model.leaveQuestion)
        assertSame(page.editor, page.model.editor)
    }

    @Test fun noCopyNoLeaving() {
        val page = Stuck()
        page.refuseSaves()
        kept.deleteRecursively(); kept.writeText("not a folder")
        page.write()
        staysWithoutAQuestion(page)
    }

    @Test fun tooLargeNoLeaving() {
        val page = Stuck()
        page.editor.beforeSave = { throw OutOfMemoryError("synthetic") }
        page.write()
        staysWithoutAQuestion(page)
    }

    @Test fun leaveIsRefusedWhenTheCopyFallsBehindWhileAsked() {
        val page = Stuck()
        page.refuseSaves()
        page.write()
        page.back()
        assertNotNull(page.model.leaveQuestion)
        check(kept.setWritable(false))
        page.write()
        page.leave()
        assertSame(page.editor, page.model.editor)
        assertEquals(Page.Editor, page.model.route.page)
        assertNull(page.model.leaveQuestion)
        assertNotNull(page.editor.error)
        check(kept.setWritable(true))
        page.back(); page.leave(); page.left()
        assertEquals(listOf(page.drawn), page.copies())
    }

    @Test fun anotherNoteOpensAfterLeaving() {
        val page = Stuck()
        page.refuseSaves(); page.write()
        page.model.openNote("B.md"); settle()
        assertNotNull(page.model.leaveQuestion)
        assertSame(page.editor, page.model.editor)
        page.leave()
        waitFor("B") { page.model.editor?.path == "B.md" && page.model.editor?.loading == false }
        assertEquals(Page.Editor, page.model.route.page)
        assertEquals(listOf(page.drawn), page.copies())
        page.back(); page.left()
    }

    @Test fun aTappedNotificationGoesThereAfterLeaving() {
        val page = Stuck()
        page.refuseSaves(); page.write()
        page.model.applyNotify(NotifyLink("exam")); settle()
        assertNotNull(page.model.leaveQuestion)
        assertSame(page.editor, page.model.editor)
        page.leave()
        page.left()
        assertEquals(listOf(page.drawn), page.copies())
    }

    @Test fun theNewestWishWins() {
        val page = Stuck()
        page.refuseSaves(); page.write()
        page.back()
        page.model.openNote("B.md"); settle()
        page.model.openNote("C.md"); settle()
        page.leave()
        waitFor("C") { page.model.editor?.path == "C.md" && page.model.editor?.loading == false }
        assertEquals(listOf(page.drawn), page.copies())
    }

    /** A second wish while "Leave" still saves. */
    private fun whileLeaving(wish: (Stuck) -> Unit): Stuck {
        val page = Stuck()
        val gate = java.util.concurrent.Semaphore(100)
        page.editor.beforeSave = { gate.acquire(); gate.release(); throw IOException("synthetic: the disk refused") }
        page.write()
        page.back()
        assertNotNull(page.model.leaveQuestion)
        gate.drainPermits()
        page.model.leaveNote()
        idle()
        wish(page)
        idle()
        gate.release(100)
        settle()
        assertEquals(listOf(page.drawn), page.copies())
        return page
    }

    @Test fun backWhileLeavingIsNoBlankPage() = whileLeaving { it.model.closeEditor() }.left()

    @Test fun aNoteOpenedWhileLeavingOpens() {
        val page = whileLeaving { it.model.openNote("B.md") }
        waitFor("B") { page.model.editor?.path == "B.md" && page.model.editor?.loading == false }
        assertEquals(Page.Editor, page.model.route.page)
    }

    @Test fun aNotificationWhileLeavingIsFollowed() = whileLeaving { it.model.applyNotify(NotifyLink("exam")) }.left()

    @Test fun killedWhileAskedTheCopyIsListedAndOpens() {
        val page = Stuck()
        page.scan.delete()
        page.write(); page.write()
        page.back()
        assertNotNull(page.model.leaveQuestion)
        // A new process: a new graph over the same files.
        val next = apps.add(fixture.model())
        next.recovery.refresh()
        waitFor("listed") { next.recovery.items.size == 1 }
        assertTrue(next.recovery.items.single().complete)
        next.recovery.open(next.recovery.items.single())
        fun restored() = File(fixture.vault, "p").listFiles()!!.filter { "(recovered)" in it.name && it.extension != "famd" }
        waitFor("restored") { next.recovery.opening == null && restored().isNotEmpty() }
        assertEquals(page.drawn, page.inNote("p/${restored().single().name}"))
    }

    @Test fun noQuestionWhenTheSaveWorks() {
        val page = Stuck()
        page.write()
        page.back()
        page.left()
        assertEquals(emptyList<List<Int>>(), page.copies())
    }

    @Test fun noQuestionForAConflict() {
        fixture.writeInkNote("A", "# A\n", SectionFixtures.base())
        val model = apps.add(fixture.model())
        val editor = fixture.open(model, "A.md")
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.3 + i * 0.01, 0.3, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = own), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
        // Another app writes the note before the save.
        fixture.writeInkNote("A", "# A\n", SectionFixtures.base(listOf(SectionFixtures.stroke(900.0 / SectionFixtures.H))))
        model.closeEditor()
        waitFor("the conflict copy") { fixture.vault.list().orEmpty().any { "Konflikt" in it } }
        settle()
        assertNull(model.leaveQuestion)
        assertSame(editor, model.editor)
        assertEquals(Page.Editor, model.route.page)
    }

    @Test fun noQuestionWhileTheNoteLoads() {
        fixture.write("B.md", "# B\n")
        val model = apps.add(fixture.model())
        model.openNote("B.md")
        model.closeEditor()
        assertNull(model.leaveQuestion)
        settle()
        assertNull(model.leaveQuestion)
    }

    @Test fun signedOutThePageIsLeftAsBefore() {
        val page = Stuck()
        page.refuseSaves(); page.write()
        page.model.notesAccount = false
        page.back()
        assertNull(page.model.leaveQuestion)
        assertSame(page.editor, page.model.editor)
        assertTrue(page.model.route.page != Page.Editor)
    }
}
