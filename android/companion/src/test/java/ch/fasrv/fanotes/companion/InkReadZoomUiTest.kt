package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Color
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.pinch
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.newInkDocument
import java.io.File
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Lesen of a handwritten note on the JVM: the handwriting zooms with the text, a stroke and a text box land at the
 * same place of the ink block at 1x and 2x (twice as far from its corner), pinch and the buttons zoom it, and none of
 * it writes the note. Synthetic data, English strings.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class InkReadZoomUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()

    @Before fun language() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun settle(ms: Long = 2500) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { rule.waitForIdle(); idle(); Thread.sleep(20) }
    }

    private fun dot(color: String, x: Double, y: Double) = InkStroke(listOf(StrokePoint(x, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(x + 0.004, y, 8.0, 0.5, 0.0, 0.0, "pen")), 7.0, false, color)

    /** Centre of the pixels [match] picks inside [area] (root px). */
    private fun centroid(bitmap: Bitmap, area: androidx.compose.ui.geometry.Rect, match: (Int) -> Boolean): Pair<Double, Double> {
        var sx = 0.0; var sy = 0.0; var n = 0
        val x0 = area.left.toInt().coerceAtLeast(0); val x1 = area.right.toInt().coerceAtMost(bitmap.width)
        val y0 = area.top.toInt().coerceAtLeast(0); val y1 = area.bottom.toInt().coerceAtMost(bitmap.height)
        for (y in y0 until y1) for (x in x0 until x1) if (match(bitmap.getPixel(x, y))) { sx += x; sy += y; n++ }
        assertTrue("pixels found: $n", n > 6)
        return sx / n to sy / n
    }

    private fun isRed(c: Int) = Color.red(c) > 170 && Color.green(c) < 70 && Color.blue(c) < 70
    private fun isBoxText(c: Int) = Color.blue(c) > 150 && Color.red(c) < 40 && Color.green(c) < 140 && Color.green(c) > 60

    @Test fun theHandwritingZoomsWithTheTextAndStaysWhereItWasWritten() {
        val ink = newInkDocument("Punkte", "blank", "2026-12-11T08:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 1300.0, strokes = listOf(dot("#e01010", 0.2, 0.05)))
        val box = NoteTextField("tf-ui", 0, 0.05, 0.12, 0.3, "Box", 40, color = "#0f62fe", bold = true)
        val fixture = ReaderFixture(app)
        fixture.writeInkNote("Punkte", "", ink, listOf(box))
        val md = File(fixture.vault, "Punkte.md").readBytes()
        val famd = File(fixture.vault, "Punkte.famd").readBytes()
        val model = fixture.model()
        val editor = fixture.open(model, "Punkte.md")
        saveReaderTextZoom(app, 1f)
        var round by mutableFloatStateOf(1f)
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { key(round) { NoteEditorScreen(model) } }
            }
        }
        // Where the red dot and the text box sit, measured from the ink block's top left corner.
        fun measure(zoom: Float): Pair<Pair<Double, Double>, Pair<Double, Double>> {
            val band = rule.onNodeWithContentDescription("Handwriting preview").fetchSemanticsNode().boundsInRoot
            // The whole ink block: the column wide times the zoom, the sheet's ratio tall.
            val block = band.copy(bottom = band.top + band.width * zoom * 1300f / 900f)
            val shot = rule.onRoot().captureToImage().asAndroidBitmap()
            val (rx, ry) = centroid(shot, block, ::isRed)
            val (bx, by) = centroid(shot, block, ::isBoxText)
            return (rx - block.left to ry - block.top) to (bx - block.left to by - block.top)
        }
        settle()
        val column = rule.onNodeWithContentDescription("Handwriting preview").fetchSemanticsNode().boundsInRoot.width
        val (red1, box1) = measure(1f)
        // The dot where the sheet says, at 1x: (0.2, 0.05) of a sheet the column wide.
        assertEquals(0.2 * column, red1.first, 3.0)
        assertEquals(0.05 * 1300 / 900 * column, red1.second, 3.0)
        saveReaderTextZoom(app, 2f); round = 2f
        settle()
        val (red2, box2) = measure(2f)
        // At 2x every point of the handwriting is twice as far from the block's corner: strokes and boxes alike.
        assertEquals(red1.first * 2, red2.first, 3.0); assertEquals(red1.second * 2, red2.second, 3.0)
        assertEquals(box1.first * 2, box2.first, 4.0); assertEquals(box1.second * 2, box2.second, 4.0)
        rule.onNodeWithText("200 %").assertExists()

        // A pinch over the handwriting zooms the whole view, the buttons too; none of it changes the note.
        rule.onRoot().performTouchInput { pinch(Offset(centerX - 60f, centerY), Offset(centerX - 200f, centerY), Offset(centerX + 60f, centerY), Offset(centerX + 200f, centerY), 400) }
        settle(800)
        assertTrue("pinched to ${readerTextZoom(app)}", readerTextZoom(app) > 2f)
        rule.onNodeWithContentDescription("Zoom out").performClick()
        settle(800)
        rule.onNodeWithContentDescription("Handwriting preview").assertExists()
        assertFalse(editor.dirty)
        assertArrayEquals(md, File(fixture.vault, "Punkte.md").readBytes())
        assertArrayEquals(famd, File(fixture.vault, "Punkte.famd").readBytes())
    }
}
