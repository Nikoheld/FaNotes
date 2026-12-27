package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.click
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.compose.ui.test.swipeUp
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.newPdfFanote
import java.io.File
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Work that reaches a note after it turned read-only (`.fanote` switched off, or undone for the account) is in a recovery copy
 * before the note can be left; a copy that fails is a failed save; a note that is only read makes no copy. Made-up data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
class LateWorkTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val fixture = ReaderFixture()
    private val apps = OpenedApps()
    private lateinit var model: CompanionModel
    private val kept get() = File(fixture.app.filesDir, "note-recovery")
    private val file get() = File(fixture.vault, "Z.fanote")
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")
    private val created = "2026-12-01T08:00:00.000Z"

    @Before fun app() {
        AppLanguage.install(fixture.app)
        AppLanguage.choose("en")
        kept.mkdirs()
        writable(true)
        model = apps.add(fixture.model())
    }

    @After fun release() { kept.setWritable(true); writable(true); apps.release() }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun advance(ms: Long) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms)); repeat(20) { Thread.sleep(5); idle() } }
    private fun settle(what: String, done: () -> Boolean) {
        val until = System.currentTimeMillis() + 20_000
        while (!done()) { assertTrue("timed out: $what", System.currentTimeMillis() < until); idle(); Thread.sleep(5) }
    }

    private fun writable(on: Boolean) {
        fixture.app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putBoolean(CompanionGraph.FANOTE_FORMAT_PREF, on).commit()
    }

    private fun stroke(editor: NoteEditorController, y: Double, count: Int) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0 until count) session.addSample(StrokePoint(0.3 + i * 0.01, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private fun saved(editor: NoteEditorController) {
        advance(800)
        settle("the autosave") { !editor.dirty && !editor.saving }
        assertNull(editor.error)
    }

    private fun packed(): ByteArray { model.graph.fanoteWorkspace.packAll(); return file.readBytes() }

    private fun copies() = model.graph.noteRecovery.list().map { copy -> model.graph.noteRecovery.read(copy).document.strokes.map { it.points.size } }

    /** The open note with one stroke of three points that is in its file, and read-only since. */
    private fun turnedReadOnly(): NoteEditorController {
        fixture.writeBytes("Z.fanote", newMarkdownFanote("Z", "# Z\n".toByteArray(), generator, created))
        val editor = fixture.open(model, "Z.fanote")
        stroke(editor, 0.2, 3)
        saved(editor)
        writable(false)
        assertTrue(editor.readOnly)
        return editor
    }

    /** In the library: the copy is in the list, and the line about kept work is there. */
    private fun assertFound(strokes: List<Int>) {
        assertNull("still in the note", model.editor)
        assertTrue(model.route.page != Page.Editor)
        assertEquals("exactly one copy, with everything", listOf(strokes), copies())
        settle("the copy is in the list") { model.recovery.items.size == 1 }
        assertTrue("the library says so", model.recovery.unseen)
    }

    @Test
    fun aCopyThatFailsIsAFailedSaveUntilItWorks() {
        val editor = turnedReadOnly()
        val bytes = packed()
        assertTrue(kept.setWritable(false))
        stroke(editor, 0.4, 5)
        settle("the person is told") { editor.error != null }
        assertEquals(t(R.string.could_not_save_draft), editor.error)
        assertTrue("the stroke counts as unsaved", editor.dirty)
        model.closeEditor(); advance(100)
        assertSame("the note is not left", editor, model.editor)
        assertNull("there is no copy to leave it with", model.leaveQuestion)
        assertEquals(emptyList<List<Int>>(), copies())
        assertEquals(listOf(3, 5), editor.session!!.document.strokes.map { it.points.size })

        assertTrue(kept.setWritable(true))
        model.closeEditor()
        settle("the question") { model.leaveQuestion != null }
        model.leaveNote()
        settle("left") { model.editor == null }
        assertFound(listOf(3, 5))
        assertTrue("nothing is written into the note", bytes.contentEquals(packed()))
    }

    @Test
    fun aFailedCopyIsSavedIntoTheNoteOnceItMayBeWrittenAgain() {
        val editor = turnedReadOnly()
        assertTrue(kept.setWritable(false))
        stroke(editor, 0.4, 5)
        settle("the person is told") { editor.error != null }
        writable(true)
        model.closeEditor()
        settle("left") { model.editor == null }
        assertEquals(listOf(3, 5), model.graph.store.readNote("Z.fanote").document.strokes.map { it.points.size })
        assertEquals(emptyList<List<Int>>(), copies())
    }

    @Test
    fun leavingInTheMomentOfTheStrokeWaitsForTheCopy() {
        val editor = turnedReadOnly()
        val bytes = packed()
        stroke(editor, 0.4, 5)
        model.closeEditor()
        settle("left") { model.editor == null }
        assertFound(listOf(3, 5))
        assertNull("no question: the work is kept", model.leaveQuestion)
        assertTrue("nothing is written into the note", bytes.contentEquals(packed()))
    }

    @Test
    fun leavingInTheMomentOfTheStrokeDoesNotLeaveBehindAFailedCopy() {
        val editor = turnedReadOnly()
        assertTrue(kept.setWritable(false))
        stroke(editor, 0.4, 5)
        model.closeEditor()
        settle("the person is told") { editor.error != null }
        advance(100)
        assertSame("the note is not left", editor, model.editor)
        assertTrue(editor.dirty)
        assertEquals(listOf(3, 5), editor.session!!.document.strokes.map { it.points.size })
    }

    @Test
    fun strokesInQuickSuccessionAreAllInTheOneCopy() {
        val editor = turnedReadOnly()
        stroke(editor, 0.4, 5)
        stroke(editor, 0.5, 6)
        model.openNote("Z.fanote")
        settle("read anew") { model.editor !== editor && model.editor?.loading == false }
        assertEquals(listOf(listOf(3, 5, 6)), copies())
        settle("the copy is in the list") { model.recovery.items.size == 1 }
    }

    /** Opened, scrolled, zoomed, tapped and left, with the calls the views make without an edit. */
    private fun onlyRead(prepare: (NoteEditorController) -> Unit = {}, look: (NoteEditorController) -> Unit = {}) {
        prepare(fixture.open(model, "Z.fanote").also { check(it.note != null) { "not opened: ${it.error}" } })
        val first = model.editor!!
        saved(first)
        model.closeEditor()
        settle("left") { model.editor == null }
        val bytes = packed()
        writable(false)

        val editor = fixture.open(model, "Z.fanote")
        assertTrue(editor.readOnly)
        rule.setContent { CompanionTheme(themeId = "system", systemDark = false) { if (model.editor != null) NoteEditorScreen(model) } }
        rule.waitForIdle()
        rule.onRoot().performTouchInput { swipeUp(); swipeDown(); click(center) }
        for (label in listOf(R.string.zoom_in, R.string.zoom_out, R.string.zoom_reset)) {
            val button = rule.onAllNodes(hasContentDescription(t(label)))
            if (button.fetchSemanticsNodes().isNotEmpty()) button[0].performClick()
        }
        rule.waitForIdle()
        look(editor)
        editor.editText(editor.markdown)
        editor.inkChanged()
        editor.selectTextField(null)
        editor.flush()
        advance(800)
        assertNull(editor.error)
        assertFalse(editor.dirty)
        model.closeEditor()
        settle("left") { model.editor == null }
        assertEquals("no copy", emptyList<List<Int>>(), copies())
        assertTrue("the note is as it was", bytes.contentEquals(packed()))
    }

    @Test
    fun aTextThatIsOnlyReadMakesNoCopy() {
        fixture.writeBytes("Z.fanote", newMarkdownFanote("Z", ("# Z\n\n" + "A line of made-up text.\n\n".repeat(80)).toByteArray(), generator, created))
        onlyRead()
    }

    @Test
    fun aHandwrittenPageThatIsOnlyReadMakesNoCopy() {
        fixture.writeBytes("Z.fanote", newMarkdownFanote("Z", "# Z\n".toByteArray(), generator, created))
        onlyRead(prepare = { editor ->
            stroke(editor, 0.2, 3)
            settle("the pictures are read") { editor.sectionWorkIdle }
            editor.placeSection(0.5, false)
            editor.placeTextField(100.0, 100.0)
            editor.setTextFieldText(editor.textFields.single().id, "A box")
        }) { editor ->
            val section = ch.fasrv.fanotes.ink.sectionsOf(editor.document!!).single().id
            editor.toggleSection(section); editor.openSectionMenu(section); editor.editSectionTitle(section); editor.setSectionTitle(section, "Other")
            editor.beginSectionPlacing(false); editor.placeSection(0.8, false)
            val box = editor.textFields.single()
            editor.selectTextField(box.id); editor.setTextFieldText(box.id, box.text)
            // The sheet grows at its end: every stroke and the box stay where they are on the paper.
            val page = editor.session!!.document
            editor.session!!.replace(page.copy(sourceHeight = page.sourceHeight * 2, strokes = page.strokes.map { stroke -> stroke.copy(points = stroke.points.map { it.copy(y = it.y / 2) }) }))
            editor.inkChanged()
        }
    }

    @Test
    fun aPdfThatIsOnlyReadMakesNoCopy() {
        fixture.writeBytes("Z.fanote", newPdfFanote("Z", "%PDF-1.7\n% OWN\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray(), generator, created))
        onlyRead { editor -> assertNotNull(editor.preparePdf(List(3) { PdfRenderedPage(595.0, 842.0) }, false)) }
    }

    /** What was typed or put into a box is an edit as much as a stroke is. */
    @Test
    fun lateTextAndBoxesAreKeptToo() {
        val editor = turnedReadOnly()
        editor.editText("# Z\n\nTyped late\n")
        settle("the copy") { !editor.dirty && copies().size == 1 }
        val copy = model.graph.noteRecovery.list().single()
        assertTrue(model.graph.noteRecovery.read(copy).markdown.orEmpty().contains("Typed late"))
        assertNull(editor.error)
    }
}
