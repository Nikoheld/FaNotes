package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.io.File
import java.io.IOException
import org.junit.After
import org.junit.Assert.assertEquals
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
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/** The question itself, over the open note, in German on made-up data. A PNG is written only with KANTI_SHOT_DIR set. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class KantiStuckDialogTest {
    @get:Rule val compose = createAndroidComposeRule<ComponentActivity>()
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private var composition by mutableStateOf(0)

    @Before fun setUp() {
        AppLanguage.install(app); AppLanguage.choose("de"); fixture = ReaderFixture(app)
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    @After fun release() = apps.release()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun settle() = repeat(50) { idle(); Thread.sleep(10) }

    private fun openSheet(): Pair<CompanionModel, NoteEditorController> {
        fixture.writeInkNote("Blatt", "# Blatt\n", SectionFixtures.base())
        val model = apps.add(fixture.model())
        val editor = fixture.open(model, "Blatt.md")
        editor.beforeSave = { throw IOException("synthetic: the disk refused") }
        return model to editor
    }

    private fun stroke(editor: NoteEditorController) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.3 + i * 0.01, 0.3, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private fun strokesKept(model: CompanionModel) = model.graph.noteRecovery.list().map { model.graph.noteRecovery.read(it).document.strokes.size }

    private fun asked() = compose.onAllNodes(hasText(t(R.string.leave_unsaved_title))).fetchSemanticsNodes().size == 1

    private fun back(model: CompanionModel) { compose.runOnUiThread { model.closeEditor() }; settle(); compose.waitForIdle() }

    @Test fun stayBackRotationAndLeave() {
        val (model, editor) = openSheet()
        stroke(editor)
        compose.setContent { CompanionTheme(themeId = "system", systemDark = false) { key(composition) { CompanionRoot(model) } } }
        compose.waitForIdle()
        back(model)
        assertTrue("no question", asked())
        val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
        if (out.isNotBlank()) {
            val bitmap = compose.onNode(isDialog()).captureToImage().asAndroidBitmap()
            File(out).mkdirs()
            File(out, "stuck-dialog-de.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        compose.onNodeWithText(t(R.string.leave_unsaved_stay)).performClick()
        compose.waitForIdle()
        assertTrue(!asked())
        assertSame(editor, model.editor)

        back(model)
        assertTrue(asked())
        compose.runOnUiThread { @Suppress("DEPRECATION") ShadowDialog.getLatestDialog().onBackPressed() }
        settle(); compose.waitForIdle()
        assertTrue("back is Stay", !asked())
        assertNull(model.leaveQuestion)
        assertSame(editor, model.editor)
        assertEquals(Page.Editor, model.route.page)

        back(model)
        // As after a rotation: the screen is built anew from the model.
        composition++
        compose.waitForIdle()
        assertTrue("the question is gone after rebuilding", asked())
        compose.onNodeWithText(t(R.string.leave_unsaved_leave)).performClick()
        settle(); compose.waitForIdle()
        assertNull(model.editor)
        assertTrue(model.route.page != Page.Editor)
        assertEquals(listOf(SectionFixtures.base().strokes.size + 1), strokesKept(model))
    }

    private fun inkView(view: View): CompanionInkView? = view as? CompanionInkView
        ?: (view as? ViewGroup)?.let { group -> (0 until group.childCount).firstNotNullOfOrNull { inkView(group.getChildAt(it)) } }

    private fun pen(view: CompanionInkView, action: Int, x: Float, y: Float) {
        val now = SystemClock.uptimeMillis()
        val event = MotionEvent.obtain(now, now, action, 1,
            arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = MotionEvent.TOOL_TYPE_STYLUS }),
            arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 0.5f }), 0, 0, 1f, 1f, 0, 0, 0, 0)
        view.onTouchEvent(event)
        event.recycle()
    }

    @Test fun theStrokeUnderThePenGoesIntoTheCopy() {
        val (model, editor) = openSheet()
        stroke(editor)
        compose.setContent { CompanionTheme(themeId = "system", systemDark = false) { MarkdownInkPane(editor, InkTools(), Modifier.fillMaxSize()); LeaveUnsavedDialog(model) } }
        compose.waitForIdle()
        val view = inkView(compose.activity.window.decorView)!!
        back(model)
        assertNotNull(model.leaveQuestion)
        compose.runOnUiThread {
            pen(view, MotionEvent.ACTION_DOWN, view.width * 0.3f, view.height * 0.5f)
            pen(view, MotionEvent.ACTION_MOVE, view.width * 0.5f, view.height * 0.55f)
        }
        assertEquals("still under the pen", SectionFixtures.base().strokes.size + 1, editor.session!!.document.strokes.size)
        compose.runOnUiThread { model.leaveNote() }
        settle(); compose.waitForIdle()
        assertNull(model.editor)
        assertEquals(listOf(SectionFixtures.base().strokes.size + 2), strokesKept(model))
    }
}
