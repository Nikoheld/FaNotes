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

/** The commute widget draws only trips that have not left, and its countdown is redrawn at each minute flip. Synthetic data. */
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

    @Test fun theSmallWidgetShowsTheFirstTripThatHasNotLeftWithItsCountdown() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val trips = content("07:10") as CommuteWidgetContent.Trips
        assertEquals("t-07:15", trips.shown?.id)
        val small = commuteWidgetViews(context, 1, WidgetSpan.SMALL, trips, CommuteRowStyle.COMPACT, 0).apply(context, FrameLayout(context))
        assertEquals("07:25", small.findViewById<TextView>(R.id.widget_dep).text.toString())
        val detail = small.findViewById<TextView>(R.id.widget_detail).text.toString()
        // 07:10 and the trip leaves at 07:25: "in 15 min", true because the widget is drawn again at each minute flip.
        assertTrue(detail, detail.contains(commuteInText(15)))
        val large = commuteWidgetViews(context, 1, WidgetSpan.LARGE, trips, CommuteRowStyle.FULL, 4).apply(context, FrameLayout(context))
        // The first trip is the hero card; the one after it is the only row.
        assertEquals("07:25", large.findViewById<TextView>(R.id.widget_dep).text.toString())
        assertEquals(commuteInText(15), large.findViewById<TextView>(R.id.widget_when).text.toString())
        assertEquals(1, large.findViewById<android.view.ViewGroup>(R.id.widget_rows).childCount)
    }

    @Test fun theNextRedrawIsDueWhenTheFirstShownTripLeaves() {
        val trips = content("07:10") as CommuteWidgetContent.Trips
        assertEquals(ms("07:25") + NEXT_GRACE_MS + 1, trips.refreshAt(ms("07:10")))
        assertNotNull(trips.refreshAt(ms("07:26")))
        assertNull((content("07:30") as CommuteWidgetContent.Trips).refreshAt(ms("07:42")))
    }

    @Test fun theCountdownIsRedrawnAtEachMinuteFlipAndAfterADeparture() {
        val trips = content("07:10") as CommuteWidgetContent.Trips
        // 07:10:20: the 07:25 trip flips from 14 to 13 minutes at 07:11:00.
        assertEquals(ms("07:11"), trips.tickAt(ms("07:10") + 20_000))
        // Far from any departure: once, when the countdown horizon begins.
        val early = content("05:30") as CommuteWidgetContent.Trips
        assertEquals(ms("06:05"), early.tickAt(ms("05:30")))
    }

    @Test fun theFactsSayWhenTheSavedTripsRunOut() {
        val ui = CommuteSamples.ui(board, listOf(route))
        fun facts(clock: String) = commuteWidgetFacts(ui, listOf(content(clock)))
        // 07:10: two usable trips ahead (07:25, 07:40); the lead is the 07:25.
        assertEquals(CommuteWidgetFacts(true, ui.boardAt, false, ms("07:25")), facts("07:10"))
        // 07:30: one left, the widget wants the next ones.
        assertTrue(facts("07:30").exhausted)
        assertTrue(facts("08:00").exhausted)
        // No route, no fetch; a route without a board yet: fetch.
        assertTrue(!commuteWidgetFacts(CommuteSamples.ui(null, emptyList()), listOf(CommuteWidgetContent.NoRoute)).exhausted)
        assertTrue(commuteWidgetFacts(CommuteSamples.ui(null, listOf(route)), listOf(CommuteWidgetContent.Loading(route))).exhausted)
        // A pinned route shows its one connection: that is not running out.
        val pinned = CommuteWidgetContent.Trips(route, board.copy(pinned = PinnedState(PinStatus.OK, CommuteSamples.DAY, Pin(), CommuteSamples.trip("07:40"), null)),
            (content("07:30") as CommuteWidgetContent.Trips).rows, "", "", "", null, now = ms("07:30"))
        assertTrue(!commuteWidgetFacts(ui, listOf(pinned)).exhausted)
    }

    @Test fun whenTheSavedTripsHaveAllLeftTheWidgetSaysSoAndHowOldTheyAre() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        // The answer is from 06:48, only twelve minutes before the last trip left: still the age shows, never a bare card.
        val ui = CommuteSamples.ui(board, listOf(route)).copy(boardAt = ms("07:41"))
        val gone = commuteContent(ui, route, ui.relevant(ms("07:45")), ms("07:45")) as CommuteWidgetContent.NoConnection
        assertTrue(gone.departed)
        assertEquals(context.getString(R.string.commute_stale_since, "07:41"), gone.stale)
        val small = commuteWidgetViews(context, 1, WidgetSpan.SMALL, gone, CommuteRowStyle.COMPACT, 0).apply(context, FrameLayout(context))
        val detail = small.findViewById<TextView>(R.id.widget_detail).text.toString()
        assertTrue(detail, detail.contains(context.getString(R.string.commute_widget_trips_left)) && detail.contains("07:41"))
        // A board the server sent without trips still says there is no connection.
        val none = commuteContent(ui, route, CommuteSamples.board(), ms("07:45")) as CommuteWidgetContent.NoConnection
        assertTrue(!none.departed)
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
