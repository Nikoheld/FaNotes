package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.BackEventCompat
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
import java.io.File
import java.time.LocalDate
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Frames of a predictive back gesture over the real [CompanionRoot] on the synthetic [DemoWeek], with motion on:
 * School > Noten, a swipe that peeks at School, a cancel, a second swipe and its commit. Written to KANTI_SHOT_DIR as
 * `back-<KANTI_SHOT_NAME>-<step>.png`. Runs only with KANTI_SHOT_DIR set on the demo day (android/scripts/redesign-shots.sh).
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
class PredictiveBackShotTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
    private val name = System.getenv("KANTI_SHOT_NAME") ?: "after"

    @Before fun language() {
        assumeTrue(out.isNotBlank() && LocalDate.now() == DemoWeek.today)
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("de")
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun frames(n: Int) = repeat(n) { rule.mainClock.advanceTimeByFrame(); idle() }
    private fun ui(block: () -> Unit) { rule.runOnUiThread(block); idle() }
    private val dispatcher get() = rule.activity.onBackPressedDispatcher
    private fun ev(p: Float) = BackEventCompat(8f, 900f, p, BackEventCompat.EDGE_LEFT)

    private fun shot(step: String) {
        val bitmap = rule.onRoot().captureToImage().asAndroidBitmap()
        File(out).mkdirs()
        File(out, "back-$name-$step.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun gestureFrames() {
        val model = DemoWeek.buildModel(ApplicationProvider.getApplicationContext())
        model.lastSyncOk = System.currentTimeMillis() - 7 * 60_000L
        rule.mainClock.autoAdvance = false
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false, accent = model.desk.accent, amoled = model.desk.amoled, reducedMotion = false, online = true) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { CompanionRoot(model) }
            }
        }
        frames(60)
        ui { model.selectNav("school") }; frames(40)
        ui { model.navigate(Page.Grades) }; frames(60)
        // The synthetic library has no server behind it; its failed reload must not put a banner into the shot.
        model.loadError = null
        frames(10)
        shot("0-start")
        ui { dispatcher.dispatchOnBackStarted(ev(0f)) }
        ui { dispatcher.dispatchOnBackProgressed(ev(0.3f)) }; frames(4)
        shot("1-peek30")
        ui { dispatcher.dispatchOnBackProgressed(ev(0.8f)) }; frames(4)
        shot("2-peek80")
        ui { dispatcher.dispatchOnBackCancelled() }; frames(4)
        shot("3-cancel-64ms")
        frames(8)
        shot("4-cancel-192ms")
        frames(40)
        shot("5-cancelled")
        ui { dispatcher.dispatchOnBackStarted(ev(0f)) }
        ui { dispatcher.dispatchOnBackProgressed(ev(0.7f)) }; frames(4)
        shot("6-peek70")
        ui { dispatcher.onBackPressed() }; frames(5)
        shot("7-commit-80ms")
        frames(8)
        shot("8-commit-208ms")
        frames(40)
        shot("9-committed")
    }
}
