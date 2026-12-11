package ch.fasrv.fanotes.companion

import android.app.Application
import java.time.LocalTime
import org.junit.Test
import org.robolectric.annotation.Config

/** Heute on the demo day (RedesignShotBase): "heute-*" in the morning, "heute-evening-*" when the clock is set after 17:00. */
abstract class HeuteShotBase(suffix: String) : RedesignShotBase(suffix) {
    private val name get() = if (LocalTime.now().hour >= 17) "heute-evening" else "heute"
    // The notification tip depends on the test device permission, not on the design.
    private fun open(model: CompanionModel) { model.dismissNotifyTip(); model.selectNav("today") }
    @Test fun light() = shot(name, dark = false) { open(it) }
    @Test fun dark() = shot(name, dark = true) { open(it) }
    @Test fun large() = shot(name, dark = false, fontScale = 1.3f) { open(it) }
}

/** First screen of a tall phone, 412 x 879 dp. */
@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
class HeuteShotTest : HeuteShotBase("")

/** The whole page. */
@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h2400dp-xhdpi")
class HeuteShotFullTest : HeuteShotBase("-full")

/** A small phone, 360 dp wide. */
@Config(sdk = [34], application = Application::class, qualifiers = "w360dp-h780dp-xhdpi")
class HeuteShotSmallTest : HeuteShotBase("-small")
