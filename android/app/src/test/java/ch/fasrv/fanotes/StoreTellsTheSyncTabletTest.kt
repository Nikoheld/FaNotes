package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.historyDirectory
import ch.fasrv.fanotes.vault.recordNoteHistory
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Renaming, moving and trashing on the tablet marks every file that went, and no other. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class StoreTellsTheSyncTabletTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val state by lazy { ch.fasrv.fanotes.vault.syncStateFile(File(app.filesDir, "sync-state"), graph.vaultId) }

    private fun settle(what: String, done: () -> Boolean) {
        val end = System.currentTimeMillis() + 20_000
        while (!done() && System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(20))
            Thread.sleep(5)
        }
        assertTrue("timed out: $what", done())
    }

    /** An account this device was signed in to, with nothing else known: marks are kept for the next sign-in. */
    private fun signedInBefore() {
        state.writeText("""{"version":1,"accountId":"made-up","cursor":0,"files":{},"pendingDeletes":[]}""")
    }

    private fun marks(): List<String> =
        ((parseJson(state.readText()) as JsonValue.Obj).array("pendingDeletes")!!.items).map { (it as JsonValue.Str).value }

    private fun marked(vararg paths: String) = settle(paths.toList().toString()) { marks().sorted() == paths.toList().sorted() }

    private fun started(): FaNotesViewModel {
        for (name in listOf("A.md", "Zelle.md", "Zelle.famd", "Fach/Blatt.pdf", "Fach/Blatt.famd", ".fanotes/pdf-side/Fach/Blatt.pdf.famd")) {
            File(graph.defaultRoot, name).also { it.parentFile?.mkdirs() }.writeText("made up\n")
        }
        recordNoteHistory(graph.vault, "Zelle.md", "old\n")
        recordNoteHistory(graph.vault, "Fach/Blatt.famd", "old\n")
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = FaNotesViewModel(app)
        settle("the start") { model.startupFinished && model.open.value?.path == "A.md" }
        signedInBefore()
        return model
    }

    @Test
    fun aRenameMarksTheWholeNoteAndItsHistory() {
        started().rename("Zelle.md", "Organelle")
        marked("Zelle.md", "Zelle.famd", historyDirectory("Zelle.md"))
    }

    @Test
    fun aRenamedFolderMarksItsSidePagesAndTheHistoriesThatMoved() {
        started().rename("Fach", "Kurs")
        marked("Fach", ".fanotes/pdf-side/Fach", historyDirectory("Fach/Blatt.famd"))
    }

    @Test
    fun theTrashMarksTheWholeNoteButNotItsHistory() {
        started().delete("Zelle.md")
        marked("Zelle.md", "Zelle.famd")
    }
}
