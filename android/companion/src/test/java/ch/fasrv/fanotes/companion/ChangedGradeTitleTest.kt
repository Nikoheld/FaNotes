package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A notice of a changed mark says so in the app's language, hidden or not, alone or grouped. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class ChangedGradeTitleTest {
    private val titles = listOf(
        "Notenänderung",
        "Notenänderung in Mathematik – tippen zum Aufdecken",
        "2 Notenänderungen",
        "2 Notenänderungen – tippen zum Aufdecken",
        "2 neue oder geänderte Noten",
        "2 neue Noten",
    )

    private fun shownIn(language: String): List<String> {
        AppLanguage.choose(language)
        return titles.map { shownText(it) }
    }

    @Test fun theTitleFollowsTheAppLanguage() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        assertEquals(
            listOf("Grade change", "Grade change in Mathematik – tap to reveal", "2 grade changes", "2 grade changes – tap to reveal", "2 new or changed grades", "2 new grades"),
            shownIn("en"),
        )
        assertEquals(
            listOf("Modification de note", "Modification de note en Mathematik – touche pour l’afficher", "2 modifications de notes", "2 modifications de notes – touche pour les afficher", "2 notes nouvelles ou modifiées", "2 nouvelles notes"),
            shownIn("fr"),
        )
        assertEquals(
            listOf("Modifica del voto", "Modifica del voto in Mathematik – tocca per scoprirlo", "2 voti modificati", "2 voti modificati – tocca per scoprirli", "2 voti nuovi o modificati", "2 nuovi voti"),
            shownIn("it"),
        )
        assertEquals(titles, shownIn("de"))
        // The server words the feed in English for an English app; in another language the phone still finds its own.
        AppLanguage.choose("de")
        assertEquals("2 Notenänderungen", shownText("2 grade changes"))
        assertEquals("Notenänderung", shownText("Grade change"))
        AppLanguage.choose("en")
    }
}
