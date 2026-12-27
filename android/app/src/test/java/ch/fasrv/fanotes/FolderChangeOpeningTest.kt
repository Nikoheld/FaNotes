package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.SearchHit
import ch.fasrv.fanotes.desk.WorkspaceMemory
import ch.fasrv.fanotes.desk.parseWorkspaceMemory
import ch.fasrv.fanotes.desk.workspaceMemoryJson
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.io.File
import java.time.Duration
import kotlinx.coroutines.Dispatchers
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A note of the old folder is still being read when the folder changes. It must not appear in the new folder: what is typed
 * or drawn there would be saved under the same name in the new one.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class FolderChangeOpeningTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private lateinit var model: FaNotesViewModel
    private lateinit var old: File
    private val new get() = graph.defaultRoot

    @After
    fun restore() { FaNotesViewModel.vaultIo = Dispatchers.IO }

    /** What the page and the split showed since the folder changed. */
    private val shown = LinkedHashSet<String>()
    private var watching = false

    private fun idle(ms: Long = 0) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        if (!watching) return
        model.open.value?.let { shown += "${it.path}: ${words(model.markdown.value)}" }
        model.splitPath.value?.let { shown += "split $it: ${words(model.splitMarkdown.value)}" }
    }

    private fun words(text: String) = text.substringAfter("\n\n").trim()

    private fun rest(ms: Long) {
        val end = System.currentTimeMillis() + 400
        repeat(20) { idle(ms / 20) }
        while (System.currentTimeMillis() < end) { idle(); Thread.sleep(10) }
    }

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 8_000
        while (System.currentTimeMillis() < end) {
            idle()
            if (until()) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what; message=${model.message.value} open=${model.open.value?.path}", until())
    }

    private fun files(root: File) = root.walkTopDown().filter { it.isFile && !it.relativeTo(root).path.startsWith(".") }.associate { it.relativeTo(root).path to it.readText() }.toSortedMap()

    /** The old folder is open and shows `Alt.md`; its `Nur.md` is held while it is read. */
    private fun oldFolder(inNew: Map<String, String>): GatedVault {
        old = java.nio.file.Files.createTempDirectory("old-folder").toFile()
        File(old, "Alt.md").writeText("# Alt\n\nalter Ordner, Alt\n")
        File(old, "Nur.md").writeText("# Nur\n\nalter Ordner, Nur [[Nur]]\n")
        File(old, "Hausaufgaben.md").writeText("# Hausaufgaben\n\nalter Ordner, Hausaufgaben\n")
        for ((name, text) in inNew) File(new, name).writeText(text)
        graph.useDirectory(old)
        graph.writeDesk(mapOf("last-open" to "Alt.md", "welcomed" to "yes"))
        model = FaNotesViewModel(app)
        settle("the start") { model.startupFinished && model.open.value?.path == "Alt.md" && model.openJob?.isCompleted == true }
        val gated = GatedVault(DirectoryVault(old.toPath()))
        graph.vault = gated
        graph.store = NoteStore(gated, graph::noteSaved)
        return gated
    }

    private fun draw() {
        model.session.beginStroke()
        for (i in 0..5) model.session.addSample(StrokePoint(0.1 + i * 0.01, 0.1, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        model.session.endStroke(model.style.value, "2026-12-26T10:00:00.000Z")
        model.inkEdited()
    }

    private class Outcome(val shown: List<String>, val newFiles: Map<String, String>, val oldFiles: Map<String, String>)

    /**
     * [open] is under way when the folder changes, and its read ends while the new folder's list is still being read (a slow
     * folder). Whatever is on the page then is typed and drawn on.
     */
    private fun changeDuring(name: String, inNew: Map<String, String>, split: Boolean = false, held: String = "Nur.md", waits: Boolean = false, open: () -> Unit): Outcome {
        val gated = oldFolder(inNew)
        val before = files(old)
        val tree = HeldDispatcher()
        gated.holdRead = held
        open()
        settle("the read is held") { gated.entered.count == 0L }
        FaNotesViewModel.vaultIo = tree
        model.usePrivateVault()
        if (waits) {
            rest(1_000)
            assertTrue("$name: the folder changes only after the look at the list", graph.vault === gated)
            gated.release.countDown()
        }
        settle("the folder has changed") { graph.vault !== gated && tree.waiting > 0 }
        watching = true
        gated.release.countDown()
        settle("the read ended") { gated.finished > 0 }
        rest(50)
        if (split) {
            if (model.splitPath.value != null) model.updateSplitMarkdown("# Nur\n\nim Split getippt\n")
        } else if (model.open.value != null) {
            model.updateMarkdown("# Nur\n\ngetippt\n")
            draw()
        }
        rest(6_000)
        tree.release()
        settle("the new folder is open") { model.tree.value.map { it.path }.let { there -> "Hausaufgaben.md" !in there && there.containsAll(inNew.keys) } }
        rest(6_000)
        return Outcome(shown.toList(), files(new), files(old)).also {
            println("FOLDER $name: shown ${it.shown}; new folder ${it.newFiles.mapValues { (path, text) -> if (path.endsWith(".md")) words(text) else "${"\"points\"".toRegex().findAll(text).count()} strokes" }}; old folder unchanged ${it.oldFiles == before}")
            assertEquals("$name: the old folder", before, it.oldFiles)
        }
    }

    private val sameName = mapOf("Nur.md" to "# Nur\n\nneuer Ordner, Nur\n")
    private val otherNames = mapOf("Eins.md" to "# Eins\n\nneuer Ordner, Eins\n")

    private fun nothingOfTheOldFolder(name: String, inNew: Map<String, String>, split: Boolean = false, held: String = "Nur.md", waits: Boolean = false, open: () -> Unit) {
        val end = changeDuring(name, inNew, split, held, waits, open)
        assertEquals("$name: shown in the new folder", emptyList<String>(), end.shown.filter { "alter Ordner" in it })
        assertEquals("$name: the new folder", inNew.toSortedMap(), end.newFiles.filterKeys { it.endsWith(".md") })
    }

    @Test fun aNoteFromTheList() = nothingOfTheOldFolder("list, same name", sameName) { model.openPath("Nur.md") }
    @Test fun aNoteTheNewFolderDoesNotHave() = nothingOfTheOldFolder("list, other names", otherNames) { model.openPath("Nur.md") }
    @Test fun aNewFolderWithoutNotes() = nothingOfTheOldFolder("list, empty folder", emptyMap()) { model.openPath("Nur.md") }
    @Test fun aSearchHit() = nothingOfTheOldFolder("search", sameName) { model.openSearchHit(SearchHit(path = "Nur.md", line = 1, text = "Nur")) }
    @Test fun aWikiLink() = nothingOfTheOldFolder("link", sameName) { model.openWikiTarget("Nur") }
    @Test fun aPlacedLink() = nothingOfTheOldFolder("placed link", sameName) { model.openPlacedNoteLink("Nur.md") }
    @Test fun theSplitNote() = nothingOfTheOldFolder("split", sameName, split = true) { model.loadSplit("Nur.md") }

    /** Sync brought a newer file for the open note: the reload that follows it. */
    @Test fun aNoteTheSyncReplaces() = nothingOfTheOldFolder("sync", mapOf("Alt.md" to "# Alt\n\nneuer Ordner, Alt\n"), held = "Alt.md") {
        model.openPath("Alt.md", force = true, replacesChangedFile = true)
    }

    /** The task list opened from the calendar. The change of folder waits for that look, as for every save of a list. */
    @Test fun theTaskNote() = nothingOfTheOldFolder("tasks", sameName, held = "Hausaufgaben.md", waits = true) { model.openHomeworkNote() }

    /** What the new folder had open last comes back, whatever still ran in the old one. */
    @Test
    fun theTabsOfTheNewFolderComeBack() {
        val memory = WorkspaceMemory(tabs = listOf("Eins.md", "Zwei.md"), pinned = emptyList(), active = "Zwei.md", split = null)
        val home = ch.fasrv.fanotes.vault.directoryVaultId(new.absolutePath)
        graph.writeWorkspace(home, workspaceMemoryJson(memory))
        val two = otherNames + ("Zwei.md" to "# Zwei\n\nneuer Ordner, Zwei\n")
        val end = changeDuring("tabs", two) { model.openPath("Nur.md") }
        assertEquals(two.toSortedMap(), end.newFiles.filterKeys { it.endsWith(".md") })
        assertEquals(memory.tabs, parseWorkspaceMemory(graph.readWorkspace(home)!!)?.tabs)
        assertEquals(memory.tabs, model.openTabs.value)
        assertEquals("Zwei.md", model.open.value?.path)
    }

    /** The note that opens in the new folder is that folder's: work goes on there as always. */
    @Test
    fun workGoesOnInTheNewFolder() {
        val end = changeDuring("goes on", sameName) { model.openPath("Nur.md") }
        assertEquals(sameName.toSortedMap(), end.newFiles.filterKeys { it.endsWith(".md") })
        settle("its own note is open") { model.open.value?.path == "Nur.md" && "neuer Ordner" in model.markdown.value }
        model.updateMarkdown("# Nur\n\nneuer Ordner, weiter\n")
        draw()
        rest(6_000)
        settle("saved") { !model.unsaved.value }
        assertEquals("# Nur\n\nneuer Ordner, weiter", files(new)["Nur.md"]!!.substringBefore("<!-- fanotes-ink:").trim())
        assertTrue("the stroke is beside it", "Nur.famd" in files(new))
        assertTrue("alter Ordner" in files(old)["Nur.md"]!!)
    }
}
