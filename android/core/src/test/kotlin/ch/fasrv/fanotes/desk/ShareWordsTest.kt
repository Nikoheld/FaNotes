package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertTrue

/** The words of a link's state and of an upload that sends nothing, in every language of the app. */
class ShareWordsTest {
    @Test
    fun everyLanguageHasThem() {
        val words = listOf(
            "Notiz", "Ordner", "Kopie", "live", "beendet", "live, wird nicht aktualisiert",
            "„{1}“ konnte nicht gelesen werden. Es wurde nichts gesendet.", "Es gibt nichts zu teilen.",
        )
        for (language in listOf("en", "fr", "it")) {
            val catalog = loadCatalogResource(language)
            for (word in words) assertTrue(!catalog[word].isNullOrBlank(), "$language: $word")
            assertTrue(translateChrome("live, wird nicht aktualisiert", language, catalog) != "live, wird nicht aktualisiert", language)
        }
    }
}
