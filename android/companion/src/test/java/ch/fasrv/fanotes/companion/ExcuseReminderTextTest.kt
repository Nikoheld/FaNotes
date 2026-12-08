package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.SchoolAbsence
import ch.fasrv.fanotes.schulnetz.excuseReminders
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.time.LocalDate

/** The excuse-deadline reminder is built in German by the core; the notification shows it in the app language. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class ExcuseReminderTextTest {
    private fun absence(until: String) = SchoolAbsence("a1", "2026-12-01", "2026-12-01", "08:00", "08:45", "Deutsch", "", false, false, "", excuseUntil = until)

    @Test fun reminderTitleAndDeadlineFollowTheAppLanguage() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        val today = LocalDate.of(2026, 12, 8)
        val changes = listOf("8.12.2026", "9.12.2026", "10.12.2026").flatMap { excuseReminders(listOf(absence(it)), today) }
        AppLanguage.choose("en")
        assertEquals(listOf("Excuse expiring", "Excuse expiring", "Excuse expiring"), changes.map { shownText(it.title) })
        assertEquals(
            listOf("Deutsch · Deadline today (8.12.2026)", "Deutsch · Deadline tomorrow (9.12.2026)", "Deutsch · Deadline in 2 days (10.12.2026)"),
            changes.map { shownText(it.body) },
        )
        AppLanguage.choose("de")
        assertEquals("Entschuldigung läuft ab", shownText(changes[0].title))
        assertEquals("Deutsch · Frist heute (8.12.2026)", shownText(changes[0].body))
        AppLanguage.choose("en")
    }
}
