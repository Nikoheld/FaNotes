package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.withSections
import java.io.File
import org.junit.After
import org.junit.Assume.assumeTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A note before and after "Dissolve section" (German, synthetic ink). Runs only with KANTI_SHOT_DIR set; CI never sets it. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SectionTitleShotTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
    private val apps = OpenedApps()

    @After fun release() = apps.release()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun settle(ms: Long = 3000) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { rule.waitForIdle(); idle(); Thread.sleep(20) }
    }

    private fun save(name: String) {
        settle()
        val bitmap = rule.onRoot().captureToImage().asAndroidBitmap()
        File(out).mkdirs()
        File(out, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun beforeAndAfterDissolvingASection() {
        assumeTrue(out.isNotBlank())
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        AppLanguage.choose("de")
        val fixture = ReaderFixture(app)
        // The handwriting of the sample sheet, pushed into the two bodies.
        val words = syntheticHandwriting()
        fun block(from: Double, to: Double, at: Double) = words.strokes.filter { it.points.all { p -> p.y >= from && p.y < to } }
            .map { stroke -> stroke.copy(points = stroke.points.map { it.copy(y = it.y - from + at) }) }
        val doc = withSections(
            words.copy(sourceHeight = 1300.0, strokes = block(0.12, 0.30, 0.13) + block(0.30, 0.45, 0.50)),
            listOf(InkSection("a", 0.03, 0.03 + 72 / 1300.0, title = "Mitose"), InkSection("b", 0.39, 0.39 + 72 / 1300.0, title = "Zellatmung")),
        )
        fixture.writeInkNote("Zellteilung", "Biologie\n", doc)
        val model = apps.add(fixture.model())
        val editor = fixture.open(model, "Zellteilung.md")
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { NoteEditorScreen(model) }
            }
        }
        save("sections-before.png")
        rule.runOnIdle { editor.removeSection("b") }
        save("sections-after.png")
    }
}
