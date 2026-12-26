package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.vault.VaultNode
import java.io.File
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Renaming, moving and trashing a note in Kanti+ marks every file that went, and no other. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class StoreTellsTheSyncTest {
    private val fixture = ReaderFixture()
    private val model by lazy { fixture.model() }
    private val state by lazy { ch.fasrv.fanotes.vault.syncStateFile(File(fixture.app.filesDir, "sync-state"), model.graph.vaultId) }

    @Before fun language() = AppLanguage.install(fixture.app)

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        assertTrue("timed out: $what, marked are ${marks()}", done())
    }

    /** An account this device was signed in to, with nothing else known: marks are kept for the next sign-in. */
    private fun signedInBefore() {
        state.writeText("""{"version":1,"accountId":"made-up","cursor":0,"files":{},"pendingDeletes":[]}""")
    }

    private fun marks(): List<String> =
        ((parseJson(state.readText()) as JsonValue.Obj).array("pendingDeletes")!!.items).map { (it as JsonValue.Str).value }

    private fun marked(vararg paths: String) = settle(paths.toList().toString()) { marks().sorted() == paths.toList().sorted() }

    private fun node(path: String): VaultNode = model.graph.store.tree().first { it.path == path }

    private fun notes() {
        for (name in listOf("Zelle.md", "Zelle.famd", "Blatt.pdf", "Blatt.famd", ".fanotes/pdf-side/Blatt.pdf.famd", "Bio/.keep")) fixture.write(name, "made up\n")
        signedInBefore()
    }

    @Test
    fun aRenameMarksTheWholeNote() {
        notes()
        model.renameNote(node("Zelle.md"), "Organelle")
        marked("Zelle.md", "Zelle.famd")
    }

    @Test
    fun aMoveMarksThePdfItsDrawingAndItsSidePages() {
        notes()
        model.moveNote(node("Blatt.pdf"), "Bio")
        marked("Blatt.pdf", "Blatt.famd", ".fanotes/pdf-side/Blatt.pdf.famd")
    }

    @Test
    fun theTrashMarksTheWholeNote() {
        notes()
        model.trashNote(node("Zelle.md"))
        marked("Zelle.md", "Zelle.famd")
    }
}
