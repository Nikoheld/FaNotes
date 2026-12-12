package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.Density
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import java.time.LocalDate
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Rule
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.GraphicsMode

/**
 * Base for the redesign screenshots: the real [CompanionRoot] over [DemoWeek], German, written to KANTI_SHOT_DIR as
 * `<name>-<light|dark>[-large]<suffix>.png`. Runs only with KANTI_SHOT_DIR set and the clock on the demo day
 * (android/scripts/redesign-shots.sh); CI skips it. Subclasses pick the canvas with @Config qualifiers.
 */
@RunWith(AndroidJUnit4::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
abstract class RedesignShotBase(private val suffix: String) {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val out = System.getenv("KANTI_SHOT_DIR").orEmpty()

    @Before fun language() {
        assumeTrue(out.isNotBlank() && LocalDate.now() == DemoWeek.today)
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("de")
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** Renders the app after [setup]; [fontScale] 1.3 checks large text, [odd] uses the demo week with odd times (see [DemoWeek]); [act] taps or types before the picture. */
    protected fun shot(name: String, dark: Boolean, fontScale: Float = 1f, odd: Boolean = false, act: () -> Unit = {}, setup: (CompanionModel) -> Unit) {
        val model = DemoWeek.buildModel(ApplicationProvider.getApplicationContext(), odd)
        model.lastSyncOk = System.currentTimeMillis() - 7 * 60_000L
        setup(model)
        rule.mainClock.autoAdvance = false
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CompanionTheme(themeId = "system", systemDark = dark, accent = model.desk.accent, amoled = model.desk.amoled, reducedMotion = true, online = true) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { CompanionRoot(model) }
                }
            }
        }
        repeat(60) { rule.mainClock.advanceTimeByFrame(); idle(); Thread.sleep(5) }
        // The synthetic library has no server behind it; its failed reload must not put a banner into the shot.
        model.loadError = null
        act()
        repeat(30) { rule.mainClock.advanceTimeByFrame(); idle() }
        val bitmap = rule.onRoot().captureToImage().asAndroidBitmap()
        File(out).mkdirs()
        val large = if (fontScale > 1f) "-large" else ""
        File(out, "$name-${if (dark) "dark" else "light"}$large$suffix.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
