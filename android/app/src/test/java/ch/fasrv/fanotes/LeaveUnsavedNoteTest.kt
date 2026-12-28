package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File
import java.time.Duration
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The PDF of the open note is gone, or it was touched before anything said which one it was: the note cannot be saved any more.
 * Its work is in a recovery copy, so the user can leave it every way, with the notice that names the copy. A touched PDF whose content
 * is known is the same one: the note is saved as always.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class LeaveUnsavedNoteTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private lateinit var model: FaNotesViewModel
    private lateinit var folder: File

    private fun idle(ms: Long = 0) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) { idle(20); if (until()) return; Thread.sleep(10) }
        assertTrue("timed out: $what; message=${model.message.value} open=${model.open.value?.path} split=${model.splitPath.value}", until())
    }

    private fun stroke(session: ch.fasrv.fanotes.ink.InkSession, y: Double) {
        session.beginStroke()
        for (i in 0..5) session.addSample(StrokePoint(0.1 + i * 0.01, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(model.style.value, "2026-12-26T10:00:00.000Z")
    }

    private enum class Pdf { DELETED, TOUCHED_UNREAD, TOUCHED }

    /** A large PDF still being read: its content is not known yet. */
    private class NotReadYet(private val inner: VaultIo) : VaultIo by inner {
        override fun openInput(path: String): java.io.InputStream? = if (path == "Scan.pdf") null else inner.openInput(path)
    }

    private fun scan() = File(folder, "Scan.pdf")

    /** The note with the PDF is open (or in the split) and drawn on after something happened to its [pdf]. */
    private fun unsaved(pdf: Pdf, split: Boolean) {
        folder = java.nio.file.Files.createTempDirectory("leave").toFile()
        File(folder, "Eins.md").writeText("# Eins\n")
        scan().writeBytes("%PDF-1.4\n% own\n%%EOF\n".toByteArray())
        File(graph.defaultRoot, "Neu.md").writeText("# Neu\n")
        File(graph.defaultRoot, "Neu2.md").writeText("# Neu2\n")
        graph.noteRecovery.list().forEach { graph.noteRecovery.delete(it) }
        graph.useDirectory(folder)
        graph.writeDesk(mapOf("last-open" to "Eins.md", "welcomed" to "yes"))
        model = FaNotesViewModel(app)
        settle("the start") { model.startupFinished && model.open.value?.path == "Eins.md" && model.openJob?.isCompleted == true }
        if (pdf == Pdf.TOUCHED_UNREAD) { graph.vault = NotReadYet(graph.vault); graph.store = NoteStore(graph.vault, graph::noteSaved) }
        if (split) { model.loadSplit("Scan.pdf"); settle("the split") { model.splitPath.value == "Scan.pdf" }; repeat(40) { idle(20); Thread.sleep(10) } }
        else { model.openPath("Scan.pdf"); settle("the scan") { model.open.value?.path == "Scan.pdf" && model.openJob?.isCompleted == true } }
        val content = (if (split) splitNote() else model.open.value)!!.pdf!!
        if (pdf != Pdf.TOUCHED_UNREAD) settle("the content of the PDF is known") { content.hash != null } else assertEquals(null, content.hash)
        if (pdf == Pdf.DELETED) assertTrue(scan().delete()) else assertTrue(scan().setLastModified(scan().lastModified() + 60_000))
        if (split) { stroke(model.splitSession, 0.1); model.splitChanged() } else { stroke(model.session, 0.1); model.inkEdited() }
    }

    private fun splitNote() = FaNotesViewModel::class.java.getDeclaredField("splitNote").apply { isAccessible = true }.get(model) as ch.fasrv.fanotes.vault.OpenNote?
    private fun saved() = if (File(folder, "Scan.famd").exists() && scan().exists()) NoteStore(DirectoryVault(folder.toPath())).readNote("Scan.pdf").document.strokes.size else 0
    private fun recovered() = graph.noteRecovery.list().flatMap { graph.noteRecovery.read(it).document.strokes }.size

    private fun left(name: String, split: Boolean = false, pdf: Pdf, away: () -> Boolean, leave: () -> Unit): String? {
        unsaved(pdf, split)
        leave()
        val end = System.currentTimeMillis() + 6_000
        while (!away() && System.currentTimeMillis() < end) { idle(50); Thread.sleep(10) }
        idle(3_000)
        val row = "$name, $pdf: left ${away()}, strokes in recovery copies ${recovered()}, in the note ${saved()}, notice ${model.message.value?.take(60)}"
        println("LEAVE $row")
        assertEquals("nothing of it beside no PDF", false, pdf == Pdf.DELETED && File(folder, "Scan.famd").exists())
        val kept = if (pdf == Pdf.TOUCHED) saved() == 1 else recovered() == 1 && model.message.value == KEPT
        return if (away() && kept) null else row
    }

    private fun every(name: String, split: Boolean = false, away: () -> Boolean, leave: () -> Unit) =
        assertEquals(emptyList<String>(), Pdf.entries.mapNotNull { left(name, split, it, away, leave) })

    @Test fun anotherNote() = every("another note", away = { model.open.value?.path == "Eins.md" }) { model.openPath("Eins.md") }
    @Test fun theTabIsClosed() = every("close the tab", away = { model.open.value?.path != "Scan.pdf" }) { model.closeTab("Scan.pdf") }
    @Test fun theSplitIsClosed() = every("close the split", split = true, away = { model.splitPath.value == null }) { model.closeSplit() }
    @Test fun anotherNoteInTheSplit() = every("another note in the split", split = true, away = { model.splitPath.value == "Neu2.md" }) {
        File(folder, "Neu2.md").writeText("# Neu2\n"); model.loadSplit("Neu2.md")
    }
    @Test fun anotherFolder() = every("another folder", away = { graph.vaultId == ch.fasrv.fanotes.vault.directoryVaultId(graph.defaultRoot.absolutePath) && model.open.value?.path == "Neu.md" }) { model.usePrivateVault() }
    @Test fun anotherFolderWithTheSplit() = every("another folder, split", split = true, away = { graph.vaultId == ch.fasrv.fanotes.vault.directoryVaultId(graph.defaultRoot.absolutePath) && model.splitPath.value == null }) { model.usePrivateVault() }

    /** Work saved in the new folder takes nothing away from the copies of the old one, from the main view and from the split. */
    @Test fun theCopiesStayWhileWorkGoesOnInTheNewFolder() {
        for (split in listOf(false, true)) {
            unsaved(Pdf.DELETED, split)
            model.usePrivateVault()
            settle("the new folder") { model.open.value?.path == "Neu.md" && model.openJob?.isCompleted == true }
            assertEquals(1, recovered())
            stroke(model.session, 0.2); model.inkEdited()
            settle("the work in the new folder is saved") { !model.unsaved.value }
            model.loadSplit("Neu2.md"); settle("the split") { splitNote()?.path == "Neu2.md" }
            stroke(model.splitSession, 0.2); model.splitChanged()
            settle("the work in the new split is saved") { !model.splitUnsaved.value }
            idle(3_000)
            assertEquals("the work that could not be saved, split $split", 1, recovered())
            assertEquals(false, File(graph.defaultRoot, "Scan.famd").exists())
        }
    }

    /** To the background: the work is in the copy, and the note is still there on return. */
    @Test fun toTheBackground() {
        for (pdf in Pdf.entries) {
            unsaved(pdf, split = false)
            val job = model.saveInBackground()
            settle("the save in the background ended") { job.isCompleted }
            println("LEAVE background, $pdf: strokes in recovery copies ${recovered()}, in the note ${saved()}")
            assertEquals(1, if (pdf == Pdf.TOUCHED) saved() else recovered())
            assertEquals("Scan.pdf", model.open.value?.path)
        }
    }

    /** Not even the app's storage takes the work: the note stays, and so does the folder. */
    @Test fun withoutARecoveryCopyTheNoteStays() {
        unsaved(Pdf.DELETED, split = false)
        val store = File(app.filesDir, "note-recovery")
        store.deleteRecursively(); assertTrue(store.createNewFile())
        try {
            model.usePrivateVault()
            repeat(60) { idle(50); Thread.sleep(10) }
            assertEquals("Scan.pdf", model.open.value?.path)
            assertTrue(model.unsaved.value)
            model.openPath("Eins.md")
            repeat(60) { idle(50); Thread.sleep(10) }
            assertEquals("Scan.pdf", model.open.value?.path)
            assertEquals(1, model.session.document.strokes.size)
        } finally { store.delete() }
    }

    /** Holds the saves of [path]: each asks this once, right before it writes. Its first [gates] wait for theirs, [broken] ones fail. */
    private inner class Held(private val path: String, private val inner: VaultIo, count: Int, private val broken: String = "") : VaultIo by inner {
        val saves = java.util.concurrent.atomic.AtomicInteger()
        val gates = List(count) { java.util.concurrent.CountDownLatch(1) }
        override fun isReadOnly(path: String): Boolean {
            if (path == this.path) gates.getOrNull(saves.getAndIncrement())?.await(20, java.util.concurrent.TimeUnit.SECONDS)
            return path == broken || inner.isReadOnly(path)
        }
        init { graph.vault = this; graph.store = NoteStore(this, graph::noteSaved) }
    }
    private fun rest() = repeat(20) { idle(50); Thread.sleep(10) }

    /**
     * The autosave comes due while the save on leaving runs. It waits for that one and fails too, after the note was given up to its
     * copy: the notice that names note and copy stays, and the next note starts clean. A failure of its own still shows there.
     */
    @Test fun anAutosaveThatFailsAfterTheNoteWasLeftSaysNothing() {
        unsaved(Pdf.TOUCHED_UNREAD, split = false)
        val held = Held("Scan.famd", graph.vault, 2, broken = "Eins.md")
        model.openPath("Eins.md")
        settle("the save on leaving runs") { held.saves.get() == 1 }
        idle(10_000)
        assertEquals("the autosave waits", 1, held.saves.get())
        held.gates[0].countDown()
        settle("the note is given up to its copy, the autosave runs") { held.saves.get() == 2 && model.message.value == KEPT }
        held.gates[1].countDown()
        settle("the other note") { model.open.value?.path == "Eins.md" && model.openJob?.isCompleted == true }
        rest()
        assertEquals(KEPT, model.message.value)
        assertEquals("the next note starts clean", "saved", model.savePhase.value)
        assertEquals(1, recovered())
        model.message.value = null
        model.updateMarkdown("# Eins\nneu\n")
        settle("its own failure shows") { model.savePhase.value == "error" && model.message.value != null }
    }

    /** The autosave runs already when the user draws on: it is cancelled for that, the note is not left, and its failure is told. */
    @Test fun anAutosaveCancelledByNewerWorkTellsItsFailure() {
        unsaved(Pdf.TOUCHED_UNREAD, split = false)
        val held = Held("Scan.famd", graph.vault, 2)
        settle("the autosave runs") { idle(500); held.saves.get() == 1 }
        stroke(model.session, 0.3); model.inkEdited()
        model.message.value = null
        held.gates[0].countDown()
        val end = System.currentTimeMillis() + 10_000
        // Without any time for the next autosave.
        while (System.currentTimeMillis() < end && model.message.value == null) { idle(); Thread.sleep(10) }
        assertEquals(1, held.saves.get())
        assertEquals(ch.fasrv.fanotes.vault.PDF_UNCHECKED, model.message.value)
        assertEquals("error", model.savePhase.value)
        assertEquals("Scan.pdf", model.open.value?.path)
        held.gates[1].countDown()
        settle("all of it is in the copy") { model.openPath("Eins.md"); recovered() == 2 }
    }

    /** The split needs no such rule: its saves take turns, so the one on leaving always speaks last. It has to stay so. */
    @Test fun aLateAutosaveOfTheSplitSaysNothing() {
        unsaved(Pdf.TOUCHED_UNREAD, split = true)
        File(folder, "Neu2.md").writeText("# Neu2\n")
        val held = Held("Scan.famd", graph.vault, 2)
        settle("the autosave runs") { idle(500); held.saves.get() == 1 }
        model.loadSplit("Neu2.md")
        rest()
        held.gates[0].countDown()
        settle("the save on leaving runs") { held.saves.get() == 2 }
        held.gates[1].countDown()
        settle("the other note") { model.splitPath.value == "Neu2.md" }
        rest()
        assertEquals(KEPT, model.message.value)
        assertEquals(1, recovered())
    }

    private companion object { val KEPT = WORK_KEPT_NOTICE.replace("{1}", "Scan") }
}
