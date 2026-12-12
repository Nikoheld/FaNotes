package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The notice for a grade that is entered but not released is built in German by the core; the phone shows it in the app language. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class UnreleasedGradeTextTest {
    @Test fun titleAndBodyFollowTheAppLanguage() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        val title = "Note eingetragen"
        val body = "Mathematik · Test 2: noch nicht freigegeben"
        AppLanguage.choose("en")
        assertEquals("Grade entered", shownText(title))
        assertEquals("Mathematik · Test 2: not released yet", shownText(body))
        AppLanguage.choose("de")
        assertEquals(title, shownText(title))
        assertEquals(body, shownText(body))
        AppLanguage.choose("en")
    }
}
