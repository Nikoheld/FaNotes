package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.sync.SYNC_ACCOUNT_CALLOUT
import ch.fasrv.fanotes.sync.SYNC_ACCOUNT_CALLOUT_BODY
import ch.fasrv.fanotes.sync.SYNC_ACCOUNT_LOGIN
import ch.fasrv.fanotes.sync.SYNC_ACCOUNT_LOGIN_NOTE
import ch.fasrv.fanotes.sync.SYNC_ACCOUNT_REGISTER_NOTE
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals

/** German chrome that used to reach English, French and Italian screens untranslated. */
class EnglishLeaksTest {
    private val catalogs = listOf("en", "fr", "it").associateWith { loadCatalogResource(it) }
    private fun ui(language: String): (String) -> String = { translateChrome(it, language, catalogs.getValue(language)) }

    @Test fun singleTrashConfirmationFollowsTheLanguage() {
        assertEquals("Move note “Vorlesung” to the trash?", vaultDeleteMessage(false, "Vorlesung", ui("en")))
        assertEquals("Move folder “Schule” to the trash?", vaultDeleteMessage(true, "Schule", ui("en")))
        assertEquals("Déplacer la note « Vorlesung » dans la corbeille ?", vaultDeleteMessage(false, "Vorlesung", ui("fr")))
        assertEquals("Spostare la cartella «Schule» nel cestino?", vaultDeleteMessage(true, "Schule", ui("it")))
    }

    @Test fun userNamesAreNeverTranslatedOrSubstitutedTwice() {
        assertEquals("Move folder “Bild {2}” to the trash?", vaultDeleteMessage(true, "Bild {2}", ui("en")))
    }

    @Test fun overviewStatsAndPageCounts() {
        assertEquals("3 folders · 12 notes", overviewStatsLine(3, 12, ui("en")))
        assertEquals("2 folders · 1 note", overviewStatsLine(2, 1, ui("en")))
        assertEquals("3 dossiers · 12 notes", overviewStatsLine(3, 12, ui("fr")))
        assertEquals("1 page", pdfPageCountLabel(1, ui("en")))
        assertEquals("3 pages", pdfPageCountLabel(3, ui("en")))
        assertEquals("3 pagine", pdfPageCountLabel(3, ui("it")))
        assertEquals("First 12 pages", chromeFormat("Erste {1} Seiten", "12", translate = ui("en")))
    }

    @Test fun calendarReminderAndConflictSentence() {
        assertEquals("Test starts now.", chromeFormat("{1} beginnt jetzt.", "Test", translate = ui("en")))
        assertEquals("Test starts in 5 min.", chromeFormat("{1} beginnt in {2} min.", "Test", "5", translate = ui("en")))
        assertEquals(
            "The server version kept the path. This tablet's version sits next to it as “a (copy).md”.",
            chromeFormat("Die Serverfassung hat den Pfad behalten. Die Fassung dieses Tablets liegt als „{1}“ daneben.", "a (copy).md", translate = ui("en")),
        )
    }

    @Test fun germanStaysGerman() {
        assertEquals("Notiz „X“ in den Papierkorb verschieben?", vaultDeleteMessage(false, "X"))
        assertEquals("2 Ordner · 5 Notizen", overviewStatsLine(2, 5))
    }

    @Test fun syncAccountAndMarkTextsHaveEnglishFrenchItalian() {
        for (language in listOf("en", "fr", "it")) {
            val translate = ui(language)
            for (text in listOf(SYNC_ACCOUNT_CALLOUT, SYNC_ACCOUNT_CALLOUT_BODY, SYNC_ACCOUNT_LOGIN, SYNC_ACCOUNT_LOGIN_NOTE, SYNC_ACCOUNT_REGISTER_NOTE, PDF_PASSWORD_NEEDS_ANDROID_15, SHEET_IMPORT_NEW_DETAIL, SHEET_IMPORT_ONENOTE_DETAIL, "Markiert", "Unterstrichen", "Hauptordner", "Keine Antwort", "Startet…", "Bild")) {
                assertNotEquals(text, translate(text), "$language: $text")
            }
        }
    }
}
