package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextReplacement
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.CalendarDef
import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** A new event goes into the calendar used last while it is shown, else the first one shown. Synthetic data only. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class NewEventCalendarTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel

    /** Which form is up: none, a new one (counted, so each is a fresh form) or an existing event's. */
    private var form by mutableStateOf(0)
    private var existing: CalendarEvent? = null

    @Before fun setUp() {
        AppLanguage.install(app); AppLanguage.choose("en"); fixture = ReaderFixture(app)
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    @After fun release() = apps.release()

    private fun calendars(vararg hidden: String) = listOf("personal" to "Private", "school" to "Classes", "work" to "Job")
        .map { (id, name) -> CalendarDef(id, name, "#3d8bfd", visible = id !in hidden) }

    private fun arrives(hidden: List<String>, events: List<CalendarEvent> = emptyList()) =
        fixture.writeBytes("Kalender.md", serializeCalendarMarkdown(CalendarDocument(calendars(*hidden.toTypedArray()), events)).toByteArray())

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun until(done: () -> Boolean): Boolean {
        val start = System.currentTimeMillis()
        while (System.currentTimeMillis() - start < 10_000) {
            idle(); rule.waitForIdle()
            if (done()) return true
            Thread.sleep(10)
        }
        return false
    }

    private fun settle() = repeat(20) { idle(); rule.waitForIdle(); Thread.sleep(10) }

    private fun start(hidden: List<String>, events: List<CalendarEvent> = emptyList()) {
        arrives(hidden, events)
        model = apps.add(fixture.model())
        model.graph.mensaStoreOverride = MensaStore(File(app.filesDir, "mensa.json"), fetch = { null })
        assertTrue(until { !model.loading && model.calendar.calendars.size == 3 })
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false) {
                if (form != 0) androidx.compose.runtime.key(form) { EventForm(model, existing) { form = 0 } }
            }
        }
    }

    private var forms = 0
    private fun open(event: CalendarEvent? = null) { existing = event; form = ++forms; settle() }

    private fun title(field: String, typed: String) {
        rule.onNode(hasSetTextAction() and hasText(field, substring = false)).performScrollTo().performTextReplacement(typed)
        settle()
    }

    private fun choose(calendar: String) { rule.onNodeWithText(calendar).performScrollTo().performClick(); settle() }

    private fun save() {
        rule.onNodeWithText(t(R.string.save_event)).performClick()
        assertTrue("not saved", until { form == 0 })
        assertTrue(until { model.formSaves.isEmpty() })
    }

    /** Saves a new event without touching the calendar unless [calendar] is given; returns the calendar it landed in. */
    private fun newEvent(name: String, calendar: String? = null): String {
        open()
        title(t(R.string.event_title), name)
        calendar?.let(::choose)
        save()
        return stored(name).calendarId
    }

    private fun stored(name: String) = model.graph.calendar().events.single { it.title == name }

    private fun hide(vararg hidden: String) {
        val events = model.graph.calendar().events
        arrives(hidden.toList(), events)
        model.reload()
        assertTrue(until { model.calendar.calendars.filterNot { it.visible }.map { it.id }.toSet() == hidden.toSet() })
    }

    @Test fun aHiddenFirstCalendarIsPassedOver() {
        start(hidden = listOf("personal"))
        assertEquals("school", newEvent("One"))
    }

    @Test fun theCalendarUsedLastIsTakenWhileItIsShown() {
        start(hidden = emptyList())
        assertEquals("personal", newEvent("One"))
        assertEquals("work", newEvent("Two", "Job"))
        assertEquals("work", newEvent("Three"))
        hide("work")
        assertEquals("personal", newEvent("Four"))
    }

    @Test fun withEveryCalendarHiddenItIsTheFirst() {
        start(hidden = listOf("personal", "school", "work"))
        assertEquals("personal", newEvent("One"))
    }

    @Test fun anAppStartedAgainStillKnowsTheCalendar() {
        start(hidden = emptyList())
        newEvent("One", "Job")
        model = apps.add(fixture.model())
        model.graph.mensaStoreOverride = MensaStore(File(app.filesDir, "mensa.json"), fetch = { null })
        assertTrue(until { !model.loading && model.calendar.calendars.size == 3 })
        assertEquals("work", newEvent("Two"))
    }

    @Test fun editingKeepsTheCalendarAndDoesNotChangeTheOneUsedLast() {
        val there = CalendarEvent("e1", "school", "Study group", "2026-12-20", "2026-12-20", allDay = true)
        start(hidden = emptyList(), events = listOf(there))
        assertEquals("work", newEvent("One", "Job"))
        open(stored("Study group"))
        title("Study group", "Study group 2")
        save()
        assertEquals("school", stored("Study group 2").calendarId)
        assertEquals("work", newEvent("Two"))
    }

    @Test fun anEventWhoseCalendarIsGoneGoesIntoOneThatIsShown() {
        start(hidden = listOf("personal"))
        model.graph.saveCalendarEvent(CalendarEvent("gone-1", "deleted", "Orphan", "2026-12-20", "2026-12-20", allDay = true))
        assertEquals("school", stored("Orphan").calendarId)
    }
}
