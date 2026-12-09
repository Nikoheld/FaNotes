package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.widget.FrameLayout
import android.widget.TextView
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.commute.*
import ch.fasrv.fanotes.schulnetz.WidgetSpan
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The commute widget draws only trips that have not left, and has no countdown that could freeze. Synthetic data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class CommuteWidgetFreshnessTest {
    @Before fun language() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("en")
    }

    private val route = CommuteSamples.route(mode = ScheduleMode.FIRST_LESSON)
    private val board = CommuteSamples.board(CommuteSamples.trip("07:05"), CommuteSamples.trip("07:15", delay = 10), CommuteSamples.trip("07:40"))
    private fun ms(clock: String) = isoMillis(CommuteSamples.at(clock))!!
    private fun content(clock: String): CommuteWidgetContent {
        val ui = CommuteSamples.ui(board, listOf(route))
        val now = ms(clock)
        return commuteContent(ui, route, ui.relevant(now), now)
    }

    @Test fun departedTripsAreNotInTheWidgetAndTheDelayedOneStaysUntilItLeaves() {
        assertEquals(listOf("07:05", "07:25", "07:40"), (content("07:00") as CommuteWidgetContent.Trips).rows.map { it.departClock })
        // 07:10: the 07:05 has left; the 07:15 trip runs 10 minutes late (07:25) and stays.
        assertEquals(listOf("07:25", "07:40"), (content("07:10") as CommuteWidgetContent.Trips).rows.map { it.departClock })
        assertEquals(listOf("07:40"), (content("07:30") as CommuteWidgetContent.Trips).rows.map { it.departClock })
        // Everything has left: no stale rows, the "no connection" state.
        assertTrue(content("08:00") is CommuteWidgetContent.NoConnection)
    }

    @Test fun theSmallWidgetShowsTheFirstTripThatHasNotLeftAndNoCountdown() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val trips = content("07:10") as CommuteWidgetContent.Trips
        assertEquals("t-07:15", trips.shown?.id)
        val small = commuteWidgetViews(context, 1, WidgetSpan.SMALL, trips, CommuteRowStyle.COMPACT, 0).apply(context, FrameLayout(context))
        assertEquals("07:25", small.findViewById<TextView>(R.id.widget_dep).text.toString())
        val detail = small.findViewById<TextView>(R.id.widget_detail).text.toString()
        assertTrue(detail, !detail.contains(commuteInText(15)) && detail.isNotBlank())
        val large = commuteWidgetViews(context, 1, WidgetSpan.LARGE, trips, CommuteRowStyle.FULL, 4).apply(context, FrameLayout(context))
        assertEquals(2, large.findViewById<android.view.ViewGroup>(R.id.widget_rows).childCount)
    }

    @Test fun theNextRedrawIsDueWhenTheFirstShownTripLeaves() {
        val trips = content("07:10") as CommuteWidgetContent.Trips
        assertEquals(ms("07:25") + NEXT_GRACE_MS + 1, trips.refreshAt(ms("07:10")))
        assertNotNull(trips.refreshAt(ms("07:26")))
        assertNull((content("07:30") as CommuteWidgetContent.Trips).refreshAt(ms("07:42")))
    }

    /** School times are Zurich wall-clock times whatever zone the tablet is in; the sources must not fall back to the device zone. */
    @Test fun schoolEventsUseTheSchoolZoneNotTheDeviceZone() {
        val src = java.io.File("src/main/java/ch/fasrv/fanotes/companion")
        for (name in listOf("CompanionModel.kt", "PlannerScreens.kt")) {
            assertTrue("$name uses the device zone for school times", !java.io.File(src, name).readText().contains("ZoneId.systemDefault()"))
        }
        val push = java.io.File(src, "Push.kt").readText()
        val widget = push.substring(push.indexOf("class NextLessonWidget"), push.indexOf("private fun scheduleWidgetTick"))
        assertTrue(!widget.contains("systemDefault"))
        assertEquals(ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE, java.time.ZoneId.of("Europe/Zurich"))
        // The default of the widget's rows is the school zone even when the device is elsewhere.
        val saved = java.util.TimeZone.getDefault()
        try {
            java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("Pacific/Auckland"))
            val data = NextLessonWidget.Companion.WidgetData(null, emptyList(), false)
            assertTrue(NextLessonWidget.rowsFor(data).isEmpty())
        } finally { java.util.TimeZone.setDefault(saved) }
    }
}
