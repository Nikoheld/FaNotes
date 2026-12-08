package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertNotEquals

/** Toasts that the view model sets in German must have a catalog entry, or English users read German. */
class AndroidToastCatalogTest {
    private val toasts = listOf(
        "Die Ordnerfarben konnten nicht gelesen werden und bleiben unverändert.",
        "Die ältere Version konnte nicht wiederhergestellt werden.",
    )

    @Test
    fun englishFrenchAndItalianTranslateTheToasts() {
        for (language in listOf("en", "fr", "it")) {
            val catalog = loadCatalogResource(language)
            for (toast in toasts) assertNotEquals(toast, translateChrome(toast, language, catalog), "$language: $toast")
        }
    }
}
