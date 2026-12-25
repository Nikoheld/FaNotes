package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson

/**
 * Desktop UI language. System follows the device: the first device language that
 * matches `de`, `fr` or `it` (or `en`) wins, anything else is English. The other
 * languages are the desktop catalogs (en.json, fr.json, it.json), looked up by the
 * exact German source.
 */

private val GERMAN_TAG = Regex("^de(?:[-_]|$)", RegexOption.IGNORE_CASE)
private val SHIPPED_TAG = Regex("^(de|en|fr|it)(?:[-_]|$)", RegexOption.IGNORE_CASE)

/** The languages the UI is translated into (German is the source). */
val UI_LANGUAGES = listOf("de", "en", "fr", "it")

fun resolveUiLanguage(preference: String?, deviceLanguages: List<String>): String {
    val chosen = preference?.trim()?.lowercase()
    if (chosen != null && chosen in UI_LANGUAGES) return chosen
    // German anywhere in the list wins (as it always did); otherwise the first shipped language, else English.
    if (deviceLanguages.any { GERMAN_TAG.containsMatchIn(it.trim()) }) return "de"
    for (tag in deviceLanguages) {
        val match = SHIPPED_TAG.find(tag.trim()) ?: continue
        return match.groupValues[1].lowercase()
    }
    return "en"
}

/** `Accept-Language` for the FaNotes server: the language the app shows. */
fun acceptLanguageHeader(preference: String?, deviceLanguages: List<String>): Map<String, String> =
    mapOf("Accept-Language" to resolveUiLanguage(preference, deviceLanguages))

/** Swiss spelling: UI text never shows "ß". */
fun swissSpelling(text: String): String = if (text.indexOf('ß') < 0) text else text.replace("ß", "ss")

/**
 * The catalog keyed by Swiss spelling too, so a source written with "ss" finds the desktop's "ß" key.
 * One index is kept for the catalog map in use.
 */
private class SwissIndex(val catalog: Map<String, String>) {
    val byNormalized: Map<String, String> = HashMap<String, String>().also { map ->
        for ((key, value) in catalog) if (key.indexOf('ß') >= 0) map.putIfAbsent(swissSpelling(key), value)
    }
}

@Volatile private var swissIndex: SwissIndex? = null

private fun swissLookup(catalog: Map<String, String>, source: String): String? {
    var index = swissIndex
    if (index == null || index.catalog !== catalog) {
        index = SwissIndex(catalog)
        swissIndex = index
    }
    return index.byNormalized[source]
}

/**
 * German keeps the source (in Swiss spelling); English is the desktop catalog, looked up by the exact
 * German source, or by its "ss" form for a key the desktop spells with "ß".
 */
fun translateChrome(source: String, language: String, catalog: Map<String, String>): String {
    if (language == "de") return swissSpelling(source)
    // fr / it: the catalog only (the pattern rules build English sentences).
    if (language != "en") return catalog[source] ?: swissLookup(catalog, source) ?: translateCatalogSentences(source, catalog) ?: swissSpelling(source)
    return catalog[source] ?: swissLookup(catalog, source) ?: translateFallback(source, catalog) ?: swissSpelling(source)
}

/** A message that joins several catalog sentences. */
private fun translateCatalogSentences(source: String, catalog: Map<String, String>): String? {
    val parts = swissSpelling(source).split(SENTENCE_BREAK)
    if (parts.size < 2) return null
    val out = ArrayList<String>(parts.size)
    for (part in parts) out += catalog[part] ?: swissLookup(catalog, part) ?: return null
    return out.joinToString(" ")
}

private val SENTENCE_BREAK = Regex("(?<=[^+][.!?]) ")

/** A sentence with variable parts, or a message that joins several catalog or pattern sentences. */
private fun translateFallback(source: String, catalog: Map<String, String>): String? {
    val swiss = swissSpelling(source)
    translateChromePattern(swiss)?.let { return it }
    val parts = swiss.split(SENTENCE_BREAK)
    if (parts.size < 2) return null
    val out = ArrayList<String>(parts.size)
    for (part in parts) out += catalog[part] ?: swissLookup(catalog, part) ?: translateChromePattern(part) ?: return null
    return out.joinToString(" ")
}

/**
 * A catalog sentence with variable parts: [template] is translated whole (German source with `{1}`, `{2}`
 * for the variable parts), then the values are put in unchanged. Works for every UI language, and a
 * value that itself contains `{1}` is never substituted twice.
 */
fun chromeFormat(template: String, vararg values: String, translate: (String) -> String): String =
    CHROME_SLOT.replace(translate(template)) { match -> values.getOrNull(match.groupValues[1].toInt() - 1) ?: match.value }

private val CHROME_SLOT = Regex("\\{(\\d)\\}")

/** Note bodies, file names, and other user text stay as written. */
fun presentNoteText(text: String): String = text

/**
 * The status-bar note language. An English note stays "English" even when the
 * UI catalog would translate a matching chrome string.
 */
fun statusBarLanguage(noteCode: String, uiLanguage: String, catalog: Map<String, String>, present: List<String> = emptyList()): String? {
    val label = statusLanguageLabel(noteCode, present) ?: return null
    if (noteCode == "en") return "English"
    if (uiLanguage != "en") return label
    return label
}

fun loadEnglishCatalog(json: String): Map<String, String> {
    val root = parseJson(json) as? JsonValue.Obj ?: return emptyMap()
    val catalog = LinkedHashMap<String, String>(root.fields.size)
    for ((key, value) in root.fields) {
        val text = (value as? JsonValue.Str)?.value ?: continue
        catalog[key] = text
    }
    return catalog
}

fun loadEnglishCatalogResource(loader: ClassLoader? = ChromeText::class.java.classLoader): Map<String, String> =
    loadCatalogResource("en", loader)

/** The German -> [language] catalog (en.json, fr.json, it.json); empty for German or an unknown language. */
fun loadCatalogResource(language: String, loader: ClassLoader? = ChromeText::class.java.classLoader): Map<String, String> {
    if (language == "de" || language !in UI_LANGUAGES) return emptyMap()
    val stream = loader?.getResourceAsStream("$language.json") ?: return emptyMap()
    return stream.bufferedReader(Charsets.UTF_8).use { loadEnglishCatalog(it.readText()) }
}

object ChromeText {
    @Volatile var language: String = "de"
    @Volatile var catalog: Map<String, String> = emptyMap()
    /** The language [catalog] was loaded for; a language switch needs a new catalog. */
    @Volatile var catalogLanguage: String = "en"

    fun ui(source: String): String = translateChrome(source, language, catalog)

    /** Locale for case mapping and formatting of the active UI language. */
    val locale: java.util.Locale get() = when (language) {
        "en" -> java.util.Locale.ENGLISH
        "fr" -> java.util.Locale.forLanguageTag("fr-CH")
        "it" -> java.util.Locale.forLanguageTag("it-CH")
        else -> java.util.Locale.GERMAN
    }
}
