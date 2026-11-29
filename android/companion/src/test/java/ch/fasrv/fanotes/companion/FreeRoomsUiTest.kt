package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.SchoolVacation
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.parseRoomOccupancy
import java.time.LocalDateTime
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The free-room finder with a synthetic occupancy: a result list, the favourite star, opening a room, offline and holiday. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
class FreeRoomsUiTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Before fun english() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
    }

    private val occupancy = checkNotNull(parseRoomOccupancy("""{"uploadedAt":"2026-11-01T08:00:00.000Z","semester":"SJ 2026-27","rooms":[
        {"room":"T01","lessons":[{"day":1,"start":"07:45","end":"08:30","class":"G26A","subject":"deu","teacher":"TstAa"}]},
        {"room":"T02","lessons":[{"day":1,"start":"09:30","end":"10:15","class":"G26B","subject":"mat","teacher":"TstBb"}]}]}"""))

    // Monday 2026-11-16, 09:00: T01 is empty until the end of the day, T02 has a lesson from 09:30.
    private val monday = { LocalDateTime.of(2026, 11, 16, 9, 0) }

    private fun show(offline: Boolean = false, snapshot: SchulnetzSnapshot = SchulnetzSnapshot(), opened: MutableList<String> = mutableListOf(), favourites: MutableList<Set<String>> = mutableListOf()) {
        rule.setContent {
            CompanionTheme(null, false) {
                FreeRoomsContent({ RoomOccupancyLoad(occupancy, offline) }, emptySet(), emptySet(), { favourites += it }, {}, snapshot, { opened += it }, clock = monday)
            }
        }
    }

    @Test fun listsFreeRoomsWithFreeUntilAndTheLessonsAround() {
        show()
        rule.onNodeWithText("Free the whole time (2)").assertIsDisplayed()
        rule.onNodeWithText("T02").assertIsDisplayed()
        // T02 stays free until its lesson at 09:30.
        rule.onNodeWithText("free until 09:30").assertIsDisplayed()
        rule.onNodeWithText("after: mat · G26B (09:30–10:15)").assertIsDisplayed()
        rule.onNodeWithText("before: deu · G26A (07:45–08:30)").assertIsDisplayed()
    }

    @Test fun tappingARoomOpensItsWeekAndTheStarSavesAFavourite() {
        val opened = mutableListOf<String>()
        val favourites = mutableListOf<Set<String>>()
        show(opened = opened, favourites = favourites)
        rule.onNodeWithText("T02").performClick()
        assertEquals(listOf("T02"), opened)
        rule.onAllNodesWithContentDescription("Add to favourites")[0].performClick()
        assertEquals(1, favourites.size)
    }

    @Test fun offlineCopyIsLabelledAndHolidayHidesTheRooms() {
        val vacation = SchoolVacation("v", "Herbstferien", "2026-11-09", "2026-11-22")
        show(offline = true, snapshot = SchulnetzSnapshot(vacations = listOf(vacation)))
        rule.onNodeWithText("Offline: showing the occupancy saved on this device.").assertIsDisplayed()
        rule.onNodeWithText("No school (Herbstferien): the timetable does not apply on this day.").assertIsDisplayed()
        rule.onNodeWithText("T02").assertDoesNotExist()
    }
}
