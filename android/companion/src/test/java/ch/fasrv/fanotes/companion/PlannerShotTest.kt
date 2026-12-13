package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.performTouchInput
import org.junit.Test
import org.robolectric.annotation.Config

/**
 * Screenshots of the redesigned Planer (Tag, Woche, Aufgaben) on the demo week: light, dark and large text.
 * Run with android/scripts/redesign-shots.sh <out> --tests '*PlannerShot*'.
 */
abstract class PlannerShotBase(suffix: String) : RedesignShotBase(suffix) {
    @Test fun day() = shot("planer-tag", dark = false) { it.selectNav("planner"); it.planWeek = false }
    @Test fun dayDark() = shot("planer-tag", dark = true) { it.selectNav("planner"); it.planWeek = false }
    @Test fun dayLarge() = shot("planer-tag", dark = false, fontScale = 1.3f) { it.selectNav("planner"); it.planWeek = false }
    @Test fun week() = shot("planer-woche", dark = false) { it.selectNav("planner"); it.planWeek = true }
    @Test fun weekDark() = shot("planer-woche", dark = true) { it.selectNav("planner"); it.planWeek = true }
    @Test fun weekLarge() = shot("planer-woche", dark = false, fontScale = 1.3f) { it.selectNav("planner"); it.planWeek = true }
    // The week with odd start times on one day, a double lesson and two overlapping lessons, on the time axis.
    @Test fun weekOdd() = shot("planer-woche-odd", dark = false, odd = true) { it.selectNav("planner"); it.planWeek = true }
    @Test fun weekOddDark() = shot("planer-woche-odd", dark = true, odd = true) { it.selectNav("planner"); it.planWeek = true }
    @Test fun weekOddLarge() = shot("planer-woche-odd", dark = false, fontScale = 1.3f, odd = true) { it.selectNav("planner"); it.planWeek = true }
    @Test fun tasks() = shot("planer-aufgaben", dark = false) { it.selectNav("planner"); it.plannerTasks = true }
    @Test fun tasksDark() = shot("planer-aufgaben", dark = true) { it.selectNav("planner"); it.plannerTasks = true }
    @Test fun tasksLarge() = shot("planer-aufgaben", dark = false, fontScale = 1.3f) { it.selectNav("planner"); it.plannerTasks = true }
}

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
class PlannerShotTest : PlannerShotBase("") {
    /** The date row half way to the next week, the finger still down. */
    @Test fun daySwipe() = shot("planer-tag-wischen", dark = false, act = {
        rule.onNodeWithContentDescription(dateLabel(DemoWeek.today), substring = true).performTouchInput { down(center); repeat(12) { moveBy(Offset(-25f, 0f)) } }
    }) { it.selectNav("planner"); it.planWeek = false }
}

@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h2400dp-xhdpi")
class PlannerShotFullTest : PlannerShotBase("-full")

@Config(sdk = [34], application = Application::class, qualifiers = "w360dp-h780dp-xhdpi")
class PlannerShotSmallTest : PlannerShotBase("-small")
