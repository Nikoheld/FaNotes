package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The ink of a section edit is saved and the pictures it moved cannot be written to their records (here: their folder
 * refuses new files). Synthetic notes only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PicturePlacesTest {
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private val folder get() = File(fixture.vault, ".fanotes/worksheets")
    private val recordFile get() = File(folder, "pic1.json")

    private fun record(y: Double): String =
        """{"id":"pic1","kind":"image","sourceRelativePath":".fanotes/worksheets/pic1.png","placement":{"x":0.1,"y":$y,"width":0.5},"aspect":0.75,"textBoxes":[{"id":"t1","text":"keep me"}],"updatedAt":"2026-12-01T08:00:00.000Z"}"""

    private fun place() = (parseJson(recordFile.readText()) as JsonValue.Obj).obj("placement")!!.double("y")!!

    /** One stroke above the insert point and one below; the picture's top is at 1.0 paper widths, below it too. */
    private fun open(): NoteEditorController {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        fixture = ReaderFixture(app)
        val ink = SectionFixtures.base(listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.7)))
        fixture.writeInkNote("Sections", "Text\n\n<!-- fanotes-worksheet:pic1 -->\n", ink)
        fixture.write(".fanotes/worksheets/pic1.json", record(1.0))
        model = fixture.model()
        val editor = fixture.open(model, "Sections.md")
        waitFor("pictures loaded") { editor.sectionWorkIdle }
        return editor
    }

    @After
    fun writableAgain() { if (::fixture.isInitialized) folder.setWritable(true) }

    private fun refuseRecords() = assertTrue(folder.setWritable(false))
    private fun acceptRecords() = assertTrue(folder.setWritable(true))

    private fun waitFor(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        idle()
        assertTrue("timed out: $what", done())
    }

    private fun save(editor: NoteEditorController) = runBlocking { editor.save() }

    /** How far the stroke below the insert point has moved down, in paper widths: the picture must move as far. */
    private fun moved(editor: NoteEditorController): Double =
        editor.session!!.document.let { it.strokes[1].y(0) * it.sourceHeight / it.sourceWidth } - 0.7 * SectionFixtures.H / SectionFixtures.W

    private fun notes() = fixture.vault.list()!!.filter { it.endsWith(".md") }.sorted()

    /** The same, as the note file holds it. */
    private fun storedMoved(): Double {
        val ink = model.graph.store.readNote("Sections.md").document
        return ink.strokes[1].y(0) * ink.sourceHeight / ink.sourceWidth - 0.7 * SectionFixtures.H / SectionFixtures.W
    }

    @Test
    fun aPlaceThatCannotBeWrittenNeverMakesAConflictCopy() {
        val editor = open()
        editor.placeSection(0.3, false)
        val delta = moved(editor)
        assertTrue(delta > 0.0)
        refuseRecords()
        // Not saved as a whole, and the user is told; the ink is on disk.
        assertFalse(save(editor))
        assertNotNull(editor.error)
        assertEquals(1.0, place(), 0.0)
        assertFalse(editor.dirty)
        // The next save tries the picture again and does not take the ink written here for another device's.
        assertFalse(save(editor))
        acceptRecords()
        assertTrue(save(editor))
        assertNull(editor.error)
        assertEquals(1.0 + delta, place(), 1e-6)
        assertEquals(listOf("Sections.md"), notes())
    }

    @Test
    fun aNewStrokeAfterAFailedPlaceIsSavedIntoTheSameNote() {
        val editor = open()
        editor.placeSection(0.3, false)
        val delta = moved(editor)
        refuseRecords()
        assertFalse(save(editor))
        acceptRecords()
        val ink = editor.session!!
        ink.beginStroke()
        for (i in 0..3) ink.addSample(ch.fasrv.fanotes.ink.StrokePoint(0.5 + i * 0.02, 0.05, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        ink.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(color = "#202333", baseWidth = 3.0, pressureEnabled = false), "2026-12-25T08:00:00.000Z")
        editor.inkChanged()
        assertTrue(save(editor))
        assertEquals(listOf("Sections.md"), notes())
        assertEquals(1.0 + delta, place(), 1e-6)
    }

    @Test
    fun aLaterMoveOfTheSamePictureWins() {
        val editor = open()
        refuseRecords()
        editor.placeSection(0.3, false)
        assertFalse(save(editor))
        val first = moved(editor)
        editor.placeSection(0.2, false)
        assertFalse(save(editor))
        val both = moved(editor)
        assertTrue(both > first)
        acceptRecords()
        assertTrue(save(editor))
        assertEquals(1.0 + both, place(), 1e-6)
        assertEquals(both, storedMoved(), 1e-6)
    }

    @Test
    fun aMoveMadeWhileTheFirstIsBeingWrittenWinsToo() {
        val editor = open()
        editor.placeSection(0.3, false)
        val entered = CountDownLatch(1)
        val release = CountDownLatch(1)
        editor.beforeSave = { entered.countDown(); release.await(20, TimeUnit.SECONDS) }
        var done = false
        val scope = MainScope()
        scope.launch { editor.save(); done = true }
        waitFor("first save running") { entered.count == 0L }
        editor.placeSection(0.2, false)
        val both = moved(editor)
        editor.beforeSave = {}
        release.countDown()
        waitFor("first save done") { done }
        assertTrue(save(editor))
        assertEquals(1.0 + both, place(), 1e-6)
    }

    @Test
    fun closingKeepsTheNoteOpenUntilThePlaceIsWritten() {
        val editor = open()
        editor.placeSection(0.3, false)
        val delta = moved(editor)
        refuseRecords()
        assertFalse(runBlocking { editor.close() })
        assertFalse(runBlocking { editor.close() })
        assertNotNull(editor.error)
        acceptRecords()
        assertTrue(runBlocking { editor.close() })
        assertEquals(1.0 + delta, place(), 1e-6)
        assertEquals(listOf("Sections.md"), notes())
    }

    @Test
    fun leavingTheAppTriesThePlaceAgain() {
        val editor = open()
        editor.placeSection(0.3, false)
        val delta = moved(editor)
        refuseRecords()
        assertFalse(save(editor))
        acceptRecords()
        editor.flush()
        waitFor("place written") { place() != 1.0 }
        assertEquals(1.0 + delta, place(), 1e-6)
        waitFor("message gone") { editor.error == null }
    }

    @Test
    fun aPlaceAnotherDeviceSetMeanwhileIsNotWrittenOver() {
        val editor = open()
        editor.placeSection(0.3, false)
        refuseRecords()
        assertFalse(save(editor))
        acceptRecords()
        recordFile.writeText(record(3.0))
        assertTrue(save(editor))
        assertEquals(record(3.0), recordFile.readText())
        // The next move starts from where the picture lies now.
        editor.placeSection(0.2, false)
        assertTrue(save(editor))
        assertTrue(place() > 3.0)
    }
}
