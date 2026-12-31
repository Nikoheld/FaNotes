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
            ch.fasrv.fanotes.share.SHARE_INK_LEFT_OUT, ch.fasrv.fanotes.share.SHARE_FOLDER_INK_LEFT_OUT,
            ch.fasrv.fanotes.vault.SHARE_PDF_ALONE, ch.fasrv.fanotes.vault.KEPT_COPY_NOTICE,
            ch.fasrv.fanotes.share.SHARE_INK_CUT, ch.fasrv.fanotes.share.SHARE_TEXT_CUT,
            ch.fasrv.fanotes.share.SHARE_FOLDER_INK_CUT, ch.fasrv.fanotes.share.SHARE_FOLDER_TEXT_CUT,
            ch.fasrv.fanotes.vault.FANOTE_DAMAGED_COPY_MESSAGE,
            ch.fasrv.fanotes.share.SHARE_RESUME, ch.fasrv.fanotes.share.SHARE_STANDS_STILL, ch.fasrv.fanotes.share.SHARE_STANDS_STILL_LARGE, ch.fasrv.fanotes.share.SHARE_TOO_LARGE, ch.fasrv.fanotes.share.SHARE_THERE_NOW,
            ch.fasrv.fanotes.share.SHARE_THERE_NOW_ONE, ch.fasrv.fanotes.share.SHARE_THERE_NOW_MANY,
            ch.fasrv.fanotes.share.SHARE_FIRST_LINE, ch.fasrv.fanotes.share.SHARE_NO_TYPED_TEXT,
            ch.fasrv.fanotes.share.SHARE_QUESTION, ch.fasrv.fanotes.share.SHARE_YES, ch.fasrv.fanotes.share.SHARE_NOTHING_THERE,
            ch.fasrv.fanotes.share.SHARE_CHANGED_THERE, "Abbrechen", "Die Freigabe ist fehlgeschlagen.",
            "Noch nicht alle Notizen verwenden das neue Format. Die Umwandlung wird später fortgesetzt.",
            "Die Umwandlung kann nicht beginnen: Die Liste der alten Notiznamen (.fanotes/fanote-aliases.json) lässt sich nicht lesen. Die Notizen bleiben im alten Format.",
        )
        for (language in listOf("en", "fr", "it")) {
            val catalog = loadCatalogResource(language)
            for (word in words) assertTrue(!catalog[word].isNullOrBlank(), "$language: $word")
            assertTrue(translateChrome("live, wird nicht aktualisiert", language, catalog) != "live, wird nicht aktualisiert", language)
        }
    }
}
