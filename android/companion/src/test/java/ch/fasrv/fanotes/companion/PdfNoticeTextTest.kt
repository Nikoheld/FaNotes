package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.vault.PDF_MISSING
import ch.fasrv.fanotes.vault.PDF_OTHER
import ch.fasrv.fanotes.vault.PDF_UNCHECKED
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** Why the work on a PDF note could not be saved is written in German by the core; the reader sees it in the app language. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PdfNoticeTextTest {
    @Test fun theNoticesFollowTheAppLanguage() {
        AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())
        val notices = listOf(PDF_MISSING, PDF_UNCHECKED, PDF_OTHER)
        val shown = mapOf(
            "en" to listOf("The PDF of this note is missing.", "FaNotes could not check whether this is still the same PDF.", "There is another PDF under this name now."),
            "fr" to listOf("Le PDF de cette note manque.", "FaNotes n’a pas pu vérifier s’il s’agit toujours du même PDF.", "Un autre PDF porte maintenant ce nom."),
            "it" to listOf("Manca il PDF di questa nota.", "FaNotes non ha potuto verificare se il PDF è ancora lo stesso.", "Ora c’è un altro PDF con questo nome."),
            "de" to notices,
        )
        try {
            for ((language, expected) in shown) { AppLanguage.choose(language); assertEquals(expected, notices.map { shownText(it) }) }
        } finally { AppLanguage.choose("en") }
    }
}
