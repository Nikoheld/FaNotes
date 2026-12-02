package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** QA B-27 / B-28: settings search and reminder texts follow the app language. */
class QaI18nTest {
    private val catalog = mapOf(
        "Erinnerungen" to "Reminders",
        "Bedienung" to "Accessibility",
        "Morgen fällig" to "Due tomorrow",
        "1 Treffer" to "1 match",
    )

    @Test
    fun settingsSearchFindsTheEnglishLabelItShows() {
        val english = { text: String -> translateChrome(text, "en", catalog) }
        assertTrue(searchSettings("remind").isEmpty(), "German haystack alone never knew the English word")
        assertTrue(searchSettings("remind", translate = english).any { it.label == "Erinnerungen" })
        assertTrue(searchSettings("Reminders", translate = english).any { it.label == "Erinnerungen" })
        assertTrue(searchSettings("Erinnerung", translate = english).any { it.label == "Erinnerungen" })
    }

    @Test
    fun searchCountAndReminderTextsTranslate() {
        assertEquals("6 matches", translateChrome("6 Treffer", "en", catalog))
        assertEquals("1 match", translateChrome("1 Treffer", "en", catalog))
        assertEquals("Starts at 10:00", translateChrome("Beginnt um 10:00", "en", catalog))
        assertEquals("Starts at 10:00 · Aula", translateChrome("Beginnt um 10:00 · Aula", "en", catalog))
        assertEquals("Due today at 07:00", translateChrome("Fällig heute um 07:00", "en", catalog))
        assertEquals("Due tomorrow", translateChrome("Morgen fällig", "en", catalog))
        assertEquals("Beginnt um 10:00", translateChrome("Beginnt um 10:00", "de", catalog))
    }
}
