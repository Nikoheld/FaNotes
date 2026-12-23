package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.material3.Text
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.FixMethodOrder
import org.junit.Rule
import org.junit.Test
import org.junit.rules.ExternalResource
import org.junit.runner.RunWith
import org.junit.runners.MethodSorters
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** [ComposeDispatcherReset]: a test that leaves a redraw queued does not stop the tests after it. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@FixMethodOrder(MethodSorters.NAME_ASCENDING)
class ComposeDispatcherResetTest {
    private val count = mutableIntStateOf(0)
    private var leaveQueued = false

    /** Outside the Compose rule, so it writes after that has closed the activity and nothing turns the looper again. */
    @get:Rule(order = 0) val afterwards = object : ExternalResource() {
        override fun after() { if (leaveQueued) count.intValue++ }
    }
    @get:Rule(order = 1) val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun aTestEndsWithARedrawStillQueued() {
        rule.setContent { Text("count ${count.intValue}") }
        rule.waitForIdle()
        leaveQueued = true
    }

    @Test fun bTheNextTestStillRedraws() {
        rule.mainClock.autoAdvance = false
        rule.setContent { Text("count ${count.intValue}") }
        fun frames() = repeat(3) { rule.mainClock.advanceTimeByFrame(); shadowOf(Looper.getMainLooper()).idle() }
        frames()
        rule.runOnUiThread { count.intValue = 1 }
        frames()
        rule.onNodeWithText("count 1").assertExists()
    }
}
