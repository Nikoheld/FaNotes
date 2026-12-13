package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.TouchInjectionScope
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeLeft
import androidx.compose.ui.test.swipeRight
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The date row of the Planer follows the finger: to the left the next week, to the right the previous one. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class PlannerWeekSwipeTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val start = LocalDate.parse("2026-12-15")
    private var day by mutableStateOf(start)

    private fun show(reduced: Boolean = false) {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("de")
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false, reducedMotion = reduced, online = true) {
                val monday = day.with(java.time.DayOfWeek.MONDAY)
                Box(Modifier.testTag("strip")) {
                    WeekStrip((0L..4L).map { monday.plusDays(it) }, day, start, emptyMap(), emptyMap(), onWeek = { day = day.plusWeeks(it.toLong()) }) { day = it }
                }
            }
        }
    }

    private fun touch(block: TouchInjectionScope.() -> Unit): LocalDate {
        rule.onNodeWithTag("strip").performTouchInput(block)
        rule.waitForIdle()
        return day
    }

    @Test fun aSwipeOpensTheNextOrThePreviousWeekOnTheSameWeekday() {
        show()
        assertEquals(start.plusWeeks(1), touch { swipeLeft() })
        assertEquals(start.plusWeeks(2), touch { swipeLeft() })
        assertEquals(start.plusWeeks(1), touch { swipeRight() })
        assertEquals(start, touch { swipeRight() })
        assertEquals(start.minusWeeks(1), touch { swipeRight() })
    }

    @Test fun itWorksWithReducedMotionToo() {
        show(reduced = true)
        assertEquals(start.plusWeeks(1), touch { swipeLeft() })
        assertEquals(start, touch { swipeRight() })
    }

    @Test fun aSmallSlowPullGoesBackAndChangesNothing() {
        show()
        assertEquals(start, touch { down(center); repeat(10) { moveBy(Offset(-10f, 0f), 60) }; advanceEventTime(300); up() })
        assertEquals(start, touch { down(center); repeat(10) { moveBy(Offset(0f, 12f)) }; up() })
    }

    @Test fun aTapStillPicksTheDayAlsoAfterASwipe() {
        show()
        touch { swipeLeft() }
        val thursday = LocalDate.parse("2026-12-24")
        rule.onNodeWithContentDescription(dateLabel(thursday), substring = true).performClick()
        rule.waitForIdle()
        assertEquals(thursday, day)
    }

    @Test fun talkBackHasBothWeeksAsActions() {
        show()
        val node = rule.onNodeWithContentDescription(dateLabel(start), substring = true).fetchSemanticsNode()
        val actions = node.config[SemanticsActions.CustomActions]
        assertEquals(listOf("Nächste Woche", "Vorherige Woche"), actions.map { it.label })
        rule.runOnUiThread { actions.first().action() }
        rule.waitForIdle()
        assertEquals(start.plusWeeks(1), day)
    }

    @Test fun lettingGoDecidesByDistanceOrFlick() {
        assertEquals(1, weekSwipe(-200f, 0f, 150f, 1000f))
        assertEquals(-1, weekSwipe(200f, 0f, 150f, 1000f))
        assertEquals(0, weekSwipe(-100f, 0f, 150f, 1000f))
        assertEquals(1, weekSwipe(-40f, -1500f, 150f, 1000f))
        // Flicked back before letting go: stay.
        assertEquals(0, weekSwipe(-300f, 1500f, 150f, 1000f))
        assertEquals(0, weekSwipe(0f, 3000f, 150f, 1000f))
    }
}
