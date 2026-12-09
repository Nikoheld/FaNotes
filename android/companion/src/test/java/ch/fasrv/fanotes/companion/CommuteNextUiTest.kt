package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.view.View
import android.widget.FrameLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsEnabled
import androidx.compose.ui.test.assertIsSelected
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.commute.*
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** Both ways from now (mode "next"): the editor default and the two-direction board, card, detail and widget. Synthetic data. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class CommuteNextUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Before fun language() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        AppLanguage.choose("en")
    }

    private val now = CommuteSamples.NOW // 06:50
    private val route = CommuteSamples.route(mode = ScheduleMode.NEXT)

    private fun back(dep: String, id: String = "b-$dep", status: TripStatus = TripStatus.OK) = CommuteSamples.trip(dep, status = status, id = id)

    /** Outbound: one left at 06:40, then 07:05 and 07:35 (and 08:05). Back: 07:15 cancelled, 07:45, 08:15. */
    private fun bothWaysBoard(withBack: Boolean = true, stale: Boolean = false) = CommuteSamples.board(
        CommuteSamples.trip("06:40"), CommuteSamples.trip("07:05"), CommuteSamples.trip("07:35"), CommuteSamples.trip("08:05"),
        target = TripTarget(kind = "now", at = CommuteSamples.at("06:50")),
    ).copy(back = if (!withBack) null else RouteBoard(route.id, TripTarget(kind = "now"), listOf(back("07:15", status = TripStatus.CANCELLED), back("07:45"), back("08:15")), stale = stale, updatedAt = CommuteSamples.at("06:40")))

    private fun show(content: @androidx.compose.runtime.Composable () -> Unit) {
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
    }

    private fun gone(text: String) = assertTrue("$text must not show", rule.onAllNodes(hasText(text)).fetchSemanticsNodes().isEmpty())

    // ── Editor ───────────────────────────────────────────────────────────────

    private class Harness(start: Route) {
        var route by mutableStateOf(start)
        var saved = 0
    }

    private fun showEditor(h: Harness) = show {
        CommuteEditor(route = h.route, isNew = true, defaultThreshold = 3, saving = false, searchStops = { emptyList() },
            onChange = { h.route = it }, onSave = { h.saved++ }, onDelete = null)
    }

    @Test fun aNewRouteStartsBothWaysAndNeedsOnlyItsStops() {
        val h = Harness(newCommuteRoute("abcdef012345"))
        showEditor(h)
        rule.onNodeWithText(t(R.string.commute_mode_next)).performScrollTo().assertIsSelected()
        rule.onNodeWithText(t(R.string.commute_mode_next_body)).performScrollTo().assertIsDisplayed()
        // No schedule questions, no fixed connection, no alert settings.
        gone(t(R.string.commute_pin_title))
        gone(t(R.string.commute_alerts_for_route))
        gone(t(R.string.commute_threshold_route))
        assertTrue(rule.onAllNodes(androidx.compose.ui.test.hasContentDescription(t(R.string.commute_weekdays))).fetchSemanticsNodes().isEmpty())
        h.route = h.route.copy(from = CommuteSamples.home, to = CommuteSamples.school)
        rule.waitForIdle()
        rule.onNodeWithText(t(R.string.save)).performScrollTo().assertIsEnabled().performClick()
        assertEquals(1, h.saved)
        assertEquals(ScheduleMode.NEXT, h.route.schedule.mode)
    }

    @Test fun anotherModeBringsItsControlsBack() {
        val h = Harness(newCommuteRoute("abcdef012345").copy(from = CommuteSamples.home, to = CommuteSamples.school))
        showEditor(h)
        rule.onNodeWithText(t(R.string.commute_mode_none)).performScrollTo().performClick()
        assertEquals(ScheduleMode.NONE, h.route.schedule.mode)
        rule.onNodeWithText(t(R.string.commute_mode_none_body)).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText(t(R.string.commute_pin_title)).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText(t(R.string.commute_alerts_for_route)).performScrollTo().assertIsDisplayed()
    }

    @Test fun theModelStartsANewRouteBothWaysAndKeepsAnExistingMode() {
        val model = ReaderFixture().model()
        model.onboardingCommute = true // stay on the page: only the draft matters here
        model.editCommuteRoute(null)
        assertEquals(ScheduleMode.NEXT, model.commuteDraft?.schedule?.mode)
        assertTrue(model.commuteDraftNew)
        val existing = CommuteSamples.route(id = "0123456789ab", mode = ScheduleMode.TIMES)
        model.commute = CommuteUi(loaded = true, routes = listOf(existing))
        model.editCommuteRoute(existing.id)
        assertEquals(ScheduleMode.TIMES, model.commuteDraft?.schedule?.mode)
        assertFalse(model.commuteDraftNew)
    }

    // ── Heute card ───────────────────────────────────────────────────────────

    @Test fun theCardShowsTheNextTripAndTheOneAfterInBothDirections() {
        val opened = mutableListOf<String>()
        show {
            Column(Modifier.verticalScroll(rememberScrollState())) {
                CommuteCard(CommuteSamples.ui(bothWaysBoard(), listOf(route)), now, true, { opened += "route:$it" }, {}, onOpenTrip = { r, trip -> opened += "trip:$r:${trip.id}" })
            }
        }
        rule.onNodeWithText(t(R.string.commute_direction_to, "Schulstadt")).assertIsDisplayed()
        rule.onNodeWithText(t(R.string.commute_direction_back, "Testdorf, Dorfplatz")).assertIsDisplayed()
        // Outbound: 06:40 has left; 07:05 in full, then 07:35.
        rule.onNodeWithText("07:05").assertIsDisplayed()
        rule.onNodeWithText(t(R.string.commute_then, "07:35")).assertIsDisplayed()
        gone("06:40")
        // Back: the cancelled 07:15 stays in place, then the next two that run.
        rule.onNodeWithText("07:15").assertIsDisplayed()
        rule.onAllNodes(hasText(t(R.string.commute_trip_cancelled))).onFirst().performScrollTo().assertIsDisplayed()
        assertEquals("only the way back has a cancelled next trip", 1, rule.onAllNodes(hasText(t(R.string.commute_trip_cancelled))).fetchSemanticsNodes().size)
        rule.onNodeWithText(t(R.string.commute_then, "07:45 · 08:15")).assertIsDisplayed()
        // The countdowns: 15 min to the next outbound trip, 55 min to the next one back that runs.
        rule.onNodeWithText(commuteInText(15)).assertIsDisplayed()
        rule.onNodeWithText(commuteInText(55)).assertIsDisplayed()
        // A tap opens the route with both lists, not one trip.
        rule.onNodeWithText("Schule").performClick()
        assertEquals(listOf("route:${route.id}"), opened)
    }

    @Test fun withoutAWayBackFromAnOlderServerOnlyTheOutboundSideShows() {
        show { Column { CommuteCard(CommuteSamples.ui(bothWaysBoard(withBack = false), listOf(route)), now, true, {}, {}) } }
        rule.onNodeWithText(t(R.string.commute_direction_to, "Schulstadt")).assertIsDisplayed()
        gone(t(R.string.commute_direction_back, "Testdorf, Dorfplatz"))
    }

    @Test fun aStaleWayBackSaysSince() {
        show { Column(Modifier.verticalScroll(rememberScrollState())) { CommuteCard(CommuteSamples.ui(bothWaysBoard(stale = true), listOf(route)), now, true, {}, {}) } }
        rule.onNodeWithText(t(R.string.commute_stale_since, "06:40")).performScrollTo().assertIsDisplayed()
    }

    // ── Route detail ─────────────────────────────────────────────────────────

    @Test fun theDetailListsTwoSectionsWhoseTripsOpenTheirDetail() {
        val opened = mutableListOf<String>()
        show {
            CompositionLocalProvider(LocalOpenCommuteTrip provides { opened += it.id }) {
                LazyColumn {
                    commuteDetailItems(route, bothWaysBoard(), emptyList(), Provider("search.ch"), now, false, false, {}, {}, {})
                }
            }
        }
        rule.onNodeWithText(t(R.string.commute_schedule_next_summary)).assertIsDisplayed()
        rule.onNodeWithText(t(R.string.commute_direction_to, "Schulstadt")).assertIsDisplayed()
        rule.onNodeWithText("07:35").performScrollTo().assertIsDisplayed()
        gone("08:05") // two per direction
        gone(t(R.string.commute_earlier))
        gone(t(R.string.commute_later))
        rule.onNodeWithText(t(R.string.commute_direction_back, "Testdorf, Dorfplatz")).performScrollTo().assertIsDisplayed()
        rule.onAllNodes(hasText(t(R.string.commute_trip_cancelled))).onFirst().performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("07:45").performScrollTo().performClick()
        assertEquals(listOf("b-07:45"), opened)
    }

    @Test fun aDirectionWithoutTripsSaysSo() {
        val board = bothWaysBoard().let { it.copy(back = it.back!!.copy(trips = emptyList())) }
        show { LazyColumn { commuteDetailItems(route, board, emptyList(), Provider(), now, false, false, {}, {}, {}) } }
        rule.onNodeWithText(t(R.string.commute_direction_back, "Testdorf, Dorfplatz")).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText(t(R.string.commute_no_connection)).performScrollTo().assertIsDisplayed()
    }

    // ── Widget ───────────────────────────────────────────────────────────────

    private fun View.text(id: Int) = findViewById<TextView>(id).text.toString()

    @Test fun theWidgetShowsBothDirectionsWhenThereIsRoomAndTheOutboundOneOtherwise() {
        val context = ApplicationProvider.getApplicationContext<Context>()
        val ui = CommuteSamples.ui(bothWaysBoard(), listOf(route))
        val board = ui.relevant(now)!!
        val content = commuteContent(ui, route, board, now) as CommuteWidgetContent.Trips
        assertEquals(listOf("07:05"), content.rowsFor(1).map { it.departClock })
        assertEquals(listOf("07:05", "07:15"), content.rowsFor(2).map { it.departClock })
        assertEquals(listOf("07:05", "07:35", "07:15", "07:45"), content.rowsFor(4).map { it.departClock })
        assertNull("the header opens the route", content.shown)
        // A row says where it goes.
        val row = content.rowsFor(2)[1]
        val view = commuteRowViews(context, row, true, route.id).apply(context, FrameLayout(context))
        assertEquals(t(R.string.commute_row_toward, "Testdorf, Dorfplatz"), view.text(R.id.row_platform))
        assertEquals(t(R.string.commute_cancelled), view.text(R.id.row_status))
        val out = commuteRowViews(context, content.rowsFor(1)[0], false, route.id).apply(context, FrameLayout(context))
        // The sample bus has no platform: only the direction.
        assertEquals(t(R.string.commute_row_toward, "Schulstadt"), out.text(R.id.row_platform))
        // Drawn: four rows in the large layout, one in a one-row layout.
        val large = commuteWidgetViews(context, 1, ch.fasrv.fanotes.schulnetz.WidgetSpan.LARGE, content, CommuteRowStyle.FULL, 4).apply(context, FrameLayout(context))
        // Large: the four trips grouped under a heading per direction ("To Schulstadt", "Back to Testdorf").
        val list = large.findViewById<android.view.ViewGroup>(R.id.widget_rows)
        assertEquals(6, list.childCount)
        assertEquals(t(R.string.commute_widget_to, "Schulstadt"), (list.getChildAt(0) as TextView).text.toString())
        assertEquals(t(R.string.commute_widget_back_to, "Testdorf"), (list.getChildAt(3) as TextView).text.toString())
        val small = commuteWidgetViews(context, 1, ch.fasrv.fanotes.schulnetz.WidgetSpan.SMALL, content, CommuteRowStyle.COMPACT, 0).apply(context, FrameLayout(context))
        assertEquals("07:05", small.text(R.id.widget_dep))
    }

    @Test fun theWidgetFallsBackToThePlainListWithoutAWayBack() {
        val ui = CommuteSamples.ui(bothWaysBoard(withBack = false), listOf(route))
        val content = commuteContent(ui, route, ui.relevant(now), now) as CommuteWidgetContent.Trips
        assertNull(content.sides)
        assertTrue(content.rows.none { it.toward.isNotBlank() })
    }
}
