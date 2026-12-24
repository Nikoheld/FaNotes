package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.schulnetz.NotifyLink
import java.io.File
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeFalse
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A note that takes the place of an open one (a new note or a converted file that was slow to arrive): the old editor is
 * saved and lets its note go first.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class ReplacedEditorTest {
    private val fixture = ReaderFixture()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    @Before fun language() = AppLanguage.install(fixture.app)

    @After fun writable() { fixture.vault.setWritable(true) }

    private fun model(vararg notes: String): CompanionModel {
        for (name in notes) fixture.writeInkNote(name, "# $name\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1))))
        val model = fixture.model()
        model.selectNav("notes")
        idle()
        return model
    }

    private fun shown(model: CompanionModel, path: String): NoteEditorController {
        settle("$path shown") { model.editor?.path == path && model.editor?.loading == false }
        return model.editor!!
    }

    private fun draw(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.3 + i * 0.01, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private fun strokesOnDisk(path: String) = CompanionGraph(fixture.app).store.readNote(path).document.strokes.size

    private fun close(model: CompanionModel) {
        val closing = model.closeEditor()!!
        settle("closed") { closing.isCompleted }
        // What a closed editor still had running is over by now.
        repeat(20) { idle(); Thread.sleep(5) }
        assertNull(model.editor)
    }

    /** The new note's editor, once it has taken B's place; the conversion may have renamed the note while it opened. */
    private fun newNote(model: CompanionModel): NoteEditorController {
        settle("the new note opens") { model.editor.let { it != null && it.path != "B.md" && !it.loading } }
        return model.editor!!
    }

    private fun assertNothingBusy(model: CompanionModel) = assertEquals(emptySet<String>(), model.graph.busy.all())

    @Test
    fun anImageNoteThatArrivesLateSavesTheOpenNoteAndLetsItGo() {
        fixture.writeBytes("Skizze.png", Base64.getDecoder().decode(ONE_PIXEL))
        val model = model("B")
        val before = model.route
        // The new note waits its turn behind a slow write, as behind a large import.
        val slow = CompletableDeferred<Unit>()
        model.perform { slow.await() }
        model.editImageAsNote("Skizze.png")

        model.openNote("B.md")
        // The normal way in: the editor and its page are there at once.
        assertEquals("B.md", model.editor!!.path)
        assertEquals(Page.Editor, model.route.page)
        draw(shown(model, "B.md"), 0.4)

        slow.complete(Unit)
        val added = newNote(model)
        val path = added.path
        draw(added, 0.5)
        close(model)

        assertEquals(2, strokesOnDisk("B.md"))
        assertEquals(1, strokesOnDisk(path))
        assertNothingBusy(model)
        assertEquals("one editor page: back leads where it did before", before, model.route)
    }

    @Test
    fun aNewNoteCreatedWhileAnotherIsOpenSavesItFirst() {
        val model = model("B")
        val before = model.route
        model.openNote("B.md")
        draw(shown(model, "B.md"), 0.4)

        model.createNote("A")
        val added = newNote(model)
        val path = added.path
        draw(added, 0.5)
        close(model)

        assertEquals(2, strokesOnDisk("B.md"))
        assertEquals(1, strokesOnDisk(path))
        assertNothingBusy(model)
        assertEquals(before, model.route)
    }

    @Test
    fun theSameNoteOpenedTwiceKeepsTheLastStroke() {
        val model = model("B")
        val before = model.route
        model.openNote("B.md")
        val first = shown(model, "B.md")
        draw(first, 0.4)

        model.openNote("B.md")
        settle("opened again") { model.editor !== first && model.editor?.loading == false }
        val second = model.editor!!
        assertEquals("the stroke drawn just before is on the page", 2, second.document!!.strokes.size)
        draw(second, 0.5)
        close(model)

        assertEquals(3, strokesOnDisk("B.md"))
        assertFalse("no conflict copy", fixture.vault.list()!!.any { "Konflikt" in it })
        assertNothingBusy(model)
        assertEquals(before, model.route)
    }

    @Test
    fun aNoteReplacedWhileItStillLoadsIsLetGo() {
        val model = model("A", "B")
        val before = model.route
        model.openNote("B.md")
        val first = model.editor!!
        model.openNote("A.md")
        shown(model, "A.md")
        settle("the first load is over") { !first.loading }
        assertTrue("A.md" in model.graph.busy)
        assertFalse("the replaced note is free", "B.md" in model.graph.busy)
        close(model)

        assertNothingBusy(model)
        assertEquals(before, model.route)
    }

    @Test
    fun aFailedSaveKeepsTheOpenNoteOnScreen() {
        val model = model("A", "B")
        val before = model.route
        model.openNote("B.md")
        val editor = shown(model, "B.md")
        draw(editor, 0.4)
        fixture.vault.setWritable(false)
        assumeFalse("this user may write anywhere", File(fixture.vault, "probe").let { runCatching { it.createNewFile() }.getOrDefault(false) })

        model.openNote("A.md")
        settle("refused") { editor.error != null }
        repeat(20) { idle(); Thread.sleep(5) }
        assertSame("the note with the unsaved stroke stays", editor, model.editor)
        assertEquals("B.md", model.editorPath)
        assertTrue("B.md" in model.graph.busy)
        assertNotNull(editor.bannerError)

        fixture.vault.setWritable(true)
        model.openNote("A.md")
        shown(model, "A.md")
        close(model)
        assertEquals(2, strokesOnDisk("B.md"))
        assertNothingBusy(model)
        assertEquals(before, model.route)
    }

    @Test
    fun backWhileTheNextNoteWaitsForTheSaveLeaves() = leavingWhileTheNextNoteWaits { it.closeEditor() }

    @Test
    fun aNotificationWhileTheNextNoteWaitsForTheSaveWins() = leavingWhileTheNextNoteWaits { it.applyNotify(NotifyLink("grade")) }

    private fun leavingWhileTheNextNoteWaits(leave: (CompanionModel) -> Unit) {
        val model = model("A", "B")
        model.openNote("B.md")
        draw(shown(model, "B.md"), 0.4)

        model.openNote("A.md")
        leave(model)
        settle("left") { model.editor == null && model.route.page != Page.Editor }
        repeat(40) { idle(); Thread.sleep(5) }
        assertNull("the note asked for before does not come back", model.editor)
        assertEquals(2, strokesOnDisk("B.md"))
        assertNothingBusy(model)
    }

    @Test
    fun syncThenReopenAfterCloseDoesNotMarkTheNoteBusyAgain() {
        val model = model("B")
        model.openNote("B.md")
        val editor = shown(model, "B.md")
        close(model)

        model.syncThenReopen(editor)
        settle("synced") { !model.busy }
        settle("loaded") { !editor.loading }
        assertNothingBusy(model)
    }

    private companion object {
        const val ONE_PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
    }
}
