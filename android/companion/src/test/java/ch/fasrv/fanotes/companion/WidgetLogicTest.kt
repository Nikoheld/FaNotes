package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.widget.FrameLayout
import android.widget.ProgressBar
import android.widget.TextView
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.commute.*
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.WidgetExam
import ch.fasrv.fanotes.schulnetz.WidgetRow
import ch.fasrv.fanotes.schulnetz.WidgetSpan
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Countdown texts, footer and state choice, size buckets and the route switch of both widgets. Synthetic data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class WidgetLogicTest {
    private val context: Context get() = ApplicationProvider.getApplicationContext()
    private val today = LocalDate.of(2026, 11, 13)

    @Before fun language() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("en")
    }

    private fun at(clock: String, day: LocalDate = today): Instant = day.atTime(LocalTime.parse(clock)).atZone(SCHOOL_ZONE).toInstant()
    private fun lesson(clock: String, title: String = "Mathematics", nextDay: Boolean = false, substitution: Boolean = false): WidgetRow {
        val day = if (nextDay) today.plusDays(1) else today
        val (a, b) = clock.split('–')
        return WidgetRow(false, day, nextDay, clock, title, "201", substitution = substitution, startsAt = at(a, day), endsAt = at(b, day), teacher = "MÜL")
    }

    @Test fun lessonCountdownTextsFollowThePhase() {
        val row = lesson("08:00–08:45")
        assertEquals(t(R.string.commute_in_minutes, 12), lessonWhenText(row, at("07:48")))
        assertEquals(t(R.string.widget_starts_now), lessonWhenText(row, at("07:59").plusSeconds(30)))
        assertEquals(t(R.string.widget_ends_in, 30), lessonWhenText(row, at("08:15")))
        assertEquals("", lessonWhenText(row, at("06:00")))
        assertEquals("", lessonWhenText(lesson("08:00–08:45", nextDay = true), at("07:48", today.plusDays(1))))
        assertEquals(t(R.string.widget_now), lessonKicker(row, today, at("08:15")))
        assertEquals(t(R.string.widget_kicker), lessonKicker(row, today, at("07:00")))
        assertEquals(t(R.string.tomorrow), lessonKicker(lesson("08:00–08:45", nextDay = true), today, at("15:00")))
    }

    @Test fun theRunningLessonShowsItsProgressAndTheCountdownPill() {
        val row = lesson("08:00–08:45")
        val views = lessonWidgetViews(context, 1, WidgetSpan.MEDIUM, LessonWidgetContent.Next(row), emptyList(), today, at("08:15")).apply(context, FrameLayout(context))
        val bar = views.findViewById<ProgressBar>(R.id.widget_progress)
        assertEquals(View.VISIBLE, bar.visibility)
        assertEquals(33, bar.progress)
        assertEquals(t(R.string.widget_ends_in, 30), views.findViewById<TextView>(R.id.widget_when).text.toString())
        assertTrue(views.findViewById<TextView>(R.id.widget_detail).text.contains("MÜL"))
        val before = lessonWidgetViews(context, 1, WidgetSpan.MEDIUM, LessonWidgetContent.Next(row), emptyList(), today, at("07:48")).apply(context, FrameLayout(context))
        assertEquals(View.GONE, before.findViewById<ProgressBar>(R.id.widget_progress).visibility)
    }

    @Test fun theFooterAsksForSignInFirstThenFreshnessThenTheExam() {
        val exam = WidgetExam("Chemistry", today.plusDays(3), AgendaEvent("x", "", "", "", "", "", emptyList(), "", "", "", "", "", ""))
        assertEquals(t(R.string.sign_in_again_to_refresh), lessonFooter(LessonExtras(reauth = true, updated = "Mon 07:12", exam = exam), today)?.first)
        assertEquals(t(R.string.widget_updated_at, "Mon 07:12"), lessonFooter(LessonExtras(updated = "Mon 07:12", exam = exam), today)?.first)
        assertEquals(tp(R.plurals.widget_exam_in_days, 3, 3, "Chemistry"), lessonFooter(LessonExtras(exam = exam), today)?.first)
        assertEquals(t(R.string.widget_exam_tomorrow, "Chemistry"), lessonFooter(LessonExtras(exam = exam.copy(day = today.plusDays(1))), today)?.first)
        assertEquals(null, lessonFooter(LessonExtras(), today))
    }

    @Test fun reauthShowsOnlyUntilANewerReadAndOldReadsAreDated() {
        val fetched = at("07:00")
        val snapshot = SchulnetzSnapshot(fetchedAt = fetched.toString())
        fun extras(reauthAt: Long, now: Instant) = NextLessonWidget.extrasFor(NextLessonWidget.Companion.WidgetData(snapshot, emptyList(), false, reauthAt), today, now)
        assertTrue(extras(fetched.toEpochMilli() + 60_000, at("08:00")).reauth)
        assertTrue(!extras(fetched.toEpochMilli() - 60_000, at("08:00")).reauth)
        assertEquals("", extras(0L, at("20:00")).updated)
        assertTrue(extras(0L, at("08:00", today.plusDays(2))).updated.isNotBlank())
    }

    @Test fun freePeriodsJoinTheTimelineButNeverEndIt() {
        val rows = listOf(lesson("08:00–08:45"), lesson("08:55–09:40", "Physics"), lesson("10:30–11:15", "History"))
        val list = lessonListRows(LessonWidgetContent.Next(rows[0]), rows)
        assertEquals(listOf("Physics", "", "History"), list.map { it.title })
        assertTrue(list[1].free)
        // From Physics on, the free period leads and is dropped.
        assertEquals(listOf("History"), lessonListRows(LessonWidgetContent.Next(rows[1]), rows).map { it.title })
        val free = lessonRowViews(context, list[1]).apply(context, FrameLayout(context))
        assertEquals(t(R.string.widget_free_until, "10:30"), free.findViewById<TextView>(R.id.row_title).text.toString())
        assertEquals(t(R.string.commute_duration_minutes, 50), free.findViewById<TextView>(R.id.row_detail).text.toString())
    }

    @Test fun sizeBucketsGrowFromTheOneLineToTheTimeline() {
        val rows = (0 until 8).map { lesson("%02d:00–%02d:45".format(8 + it, 8 + it), "L$it") }
        val variants = lessonWidgetVariants(context, 1, LessonWidgetContent.Next(rows[0]), rows, today, at("07:30"))
        // The two small layouts share the narrowest width; the timeline layouts start at 180 dp.
        assertEquals(listOf(110f, 110f), variants.take(2).map { it.min.width })
        assertEquals(0, pickVariant(variants, 130f, 60f).rows)
        assertEquals(0, pickVariant(variants, 200f, 100f).rows)
        assertTrue(pickVariant(variants, 260f, 200f).rows in 2..4)
        assertTrue(pickVariant(variants, 320f, 400f).rows >= 6)
        assertTrue(variants.size <= 16)
    }

    @Test fun commuteCountdownsAndTheLeaveTime() {
        val now = CommuteSamples.NOW // 06:50
        val rows = commuteRows(CommuteSamples.board(CommuteSamples.trip(delay = 4), CommuteSamples.trip("07:35")))
        assertEquals(t(R.string.commute_in_minutes, 19), commuteWhenText(rows[0], now))
        assertEquals(t(R.string.commute_in_minutes_short, 45), commuteRowWhenText(rows[1], now))
        assertEquals(t(R.string.commute_now), commuteWhenText(rows[0], isoMillis(CommuteSamples.at("07:09"))!! - 20_000))
        // Last lesson with a 10-minute walk: leave at 06:59 for the 07:09.
        val leave = rows[0].departMs!! - 10 * 60_000L
        assertEquals(t(R.string.commute_leave_in, 9), commuteWhenText(rows[0], now, leave))
        assertEquals(t(R.string.commute_leave_now), commuteWhenText(rows[0], leave + 5_000, leave))
        val cancelled = commuteRows(CommuteSamples.board(CommuteSamples.trip(status = TripStatus.CANCELLED)))[0]
        assertEquals("", commuteWhenText(cancelled, now))
    }

    @Test fun theSwitchCyclesThroughAutoAndEachRoute() {
        assertEquals("a", nextRouteChoice(listOf("a", "b"), ""))
        assertEquals("b", nextRouteChoice(listOf("a", "b"), "a"))
        assertEquals("", nextRouteChoice(listOf("a", "b"), "b"))
        // A route that was deleted starts over.
        assertEquals("a", nextRouteChoice(listOf("a", "b"), "gone"))
    }

    @Test fun aWidgetSwitchedToARouteShowsThatRoute() {
        val school = CommuteSamples.route()
        val home = CommuteSamples.route(id = "f6e5d4c3b2a1", name = "Home", mode = ScheduleMode.LAST_LESSON)
        val ui = CommuteSamples.ui(CommuteSamples.board(CommuteSamples.trip()), listOf(school, home)).let {
            it.copy(boards = it.boards + CommuteSamples.board(CommuteSamples.trip("16:05", id = "h1"), routeId = home.id))
        }
        val now = CommuteSamples.NOW
        assertEquals(school.id, (CommuteWidget.widgetContent(ui, "", now) as CommuteWidgetContent.Trips).route.id)
        assertEquals(home.id, (CommuteWidget.widgetContent(ui, home.id, now) as CommuteWidgetContent.Trips).route.id)
        assertEquals(school.id, (CommuteWidget.widgetContent(ui, "deleted", now) as CommuteWidgetContent.Trips).route.id)
        // Only a widget with more than one route to choose from shows the switch.
        val views = commuteWidgetViews(context, 1, WidgetSpan.MEDIUM, CommuteWidget.widgetContent(ui, "", now), CommuteRowStyle.COMPACT, 0, switchable = true).apply(context, FrameLayout(context))
        assertEquals(View.VISIBLE, views.findViewById<View>(R.id.widget_switch).visibility)
        assertEquals(t(R.string.commute_widget_switch_route), views.findViewById<View>(R.id.widget_switch).contentDescription)
    }

    @Test fun aCancelledTripFoldsIntoItsAlternativeWhichComesFirst() {
        val now = CommuteSamples.NOW
        val ui = CommuteSamples.ui(CommuteSamples.board(CommuteSamples.trip(status = TripStatus.CANCELLED), CommuteSamples.trip("07:35"),
            alternatives = listOf(CommuteSamples.trip("07:20", id = "alt"))))
        val trips = commuteContent(ui, ui.routes.first(), ui.relevant(now), now) as CommuteWidgetContent.Trips
        // By departure: the cancelled 07:05, its alternative 07:20, then 07:35.
        assertEquals(listOf("07:05", "07:20", "07:35"), trips.rows.map { it.departClock })
        assertEquals("07:20", trips.lead?.departClock)
        assertEquals("07:05", trips.replaced?.departClock)
        assertEquals("alt", trips.shown?.id)
        assertEquals(t(R.string.commute_widget_instead, "07:05"), commuteInsteadText(trips, trips.lead!!))
        // Medium: the alternative is the first row, saying what it replaces; the cancelled trip is not a row of its own.
        val medium = commuteWidgetViews(context, 1, WidgetSpan.MEDIUM, trips, CommuteRowStyle.COMPACT, 2).apply(context, FrameLayout(context))
        val list = medium.findViewById<android.view.ViewGroup>(R.id.widget_rows)
        assertEquals(listOf("07:20", "07:35"), (0 until list.childCount).map { list.getChildAt(it).findViewById<TextView>(R.id.row_dep).text.toString() })
        assertTrue(list.getChildAt(0).findViewById<TextView>(R.id.row_platform).text.startsWith(t(R.string.commute_widget_instead, "07:05")))
        assertEquals(View.GONE, list.getChildAt(0).findViewById<View>(R.id.row_status).visibility)
        // Large: the alternative is the hero; "cancelled" is said once (in the detail line, no pill).
        val large = commuteWidgetViews(context, 1, WidgetSpan.LARGE, trips, CommuteRowStyle.FULL, 1).apply(context, FrameLayout(context))
        assertEquals("07:20", large.findViewById<TextView>(R.id.widget_dep).text.toString())
        assertEquals(commuteInText(30), large.findViewById<TextView>(R.id.widget_when).text.toString())
        val detail = large.findViewById<TextView>(R.id.widget_detail).text.toString()
        assertTrue(detail, detail.startsWith(t(R.string.commute_widget_instead, "07:05")) && !detail.contains(t(R.string.commute_cancelled)))
        // Small: "07:20", then the countdown and what it replaces.
        val small = commuteWidgetViews(context, 1, WidgetSpan.SMALL, trips, CommuteRowStyle.COMPACT, 0).apply(context, FrameLayout(context))
        assertEquals("07:20", small.findViewById<TextView>(R.id.widget_dep).text.toString())
        assertTrue(small.findViewById<TextView>(R.id.widget_detail).text.toString().startsWith(commuteInText(30) + " · " + t(R.string.commute_widget_instead, "07:05")))
    }

    @Test fun bothWaysMediumShowsOneTripPerDirectionAndSmallNoDirection() {
        val route = CommuteSamples.route(mode = ScheduleMode.NEXT)
        val back = CommuteSamples.board(CommuteSamples.trip("07:12", id = "b1", arr = "07:54"), CommuteSamples.trip("07:42", id = "b2", arr = "08:24"))
        val ui = CommuteSamples.ui(CommuteSamples.board(CommuteSamples.trip(), CommuteSamples.trip("07:35", arr = "08:17"), target = TripTarget()).copy(back = back), listOf(route))
        val now = CommuteSamples.NOW
        val trips = commuteContent(ui, route, ui.relevant(now), now) as CommuteWidgetContent.Trips
        val medium = commuteWidgetViews(context, 1, WidgetSpan.MEDIUM, trips, CommuteRowStyle.COMPACT, 2).apply(context, FrameLayout(context))
        val list = medium.findViewById<android.view.ViewGroup>(R.id.widget_rows)
        assertEquals(listOf("07:05", "07:12"), (0 until list.childCount).map { list.getChildAt(it).findViewById<TextView>(R.id.row_dep).text.toString() })
        // Short direction labels: the place, not the whole stop name.
        assertEquals(t(R.string.commute_row_toward, "Testdorf"), list.getChildAt(1).findViewById<TextView>(R.id.row_platform).text.toString())
        // The two-row medium layout fits a 260 x 150 dp box.
        val variants = commuteWidgetVariants(context, 1, trips)
        assertEquals(2, pickVariant(variants, 260f, 150f).rows)
        val small = commuteWidgetViews(context, 1, WidgetSpan.SMALL, trips, CommuteRowStyle.COMPACT, 0).apply(context, FrameLayout(context))
        assertEquals(commuteInText(15), small.findViewById<TextView>(R.id.widget_detail).text.toString())
    }
}
