package ch.fasrv.fanotes.companion

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.res.Configuration
import android.content.res.Resources
import android.os.LocaleList
import androidx.annotation.PluralsRes
import androidx.annotation.StringRes
import androidx.appcompat.app.AppCompatDelegate
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.core.os.LocaleListCompat
import ch.fasrv.fanotes.schulnetz.formatMark
import ch.fasrv.fanotes.schulnetz.formatPluspunkte
import java.util.Locale

/**
 * Per-app language. The choice is stored beside the other app preferences.
 * ComponentActivity does not apply an AppCompat locale list on its own, so
 * [wrap] reads the stored tag and the settings screen recreates the activity.
 */
object AppLanguage {
    /** Languages with their own string resources (values-de, values-fr, values-it; English is the default). */
    private val SUPPORTED = setOf("de", "en", "fr", "it")
    private fun isChosen(tag: String) = tag in SUPPORTED
    private const val PREF = "kanti_language"
    private const val KEY = "tag"
    private lateinit var app: Context
    var currentTag by mutableStateOf("system")
        private set

    /** The stored tag, read from preferences once; [choose] keeps it current. */
    @Volatile private var knownTag: String? = null
    private val resourcesLock = Any()
    private var localizedTag = ""
    private var localizedBase: Configuration? = null
    private var localized: Resources? = null

    fun install(context: Context) {
        app = context.applicationContext
        val tag = storedTag(app)
        knownTag = tag
        currentTag = tag
        AppCompatDelegate.setApplicationLocales(localesFor(tag))
        applyDefaultLocale()
    }

    fun locale(): Locale {
        val tag = if (::app.isInitialized) tagOf(app) else currentTag
        if (isChosen(tag)) return Locale.forLanguageTag(tag)
        val system = Resources.getSystem().configuration.locales
        return if (system.isEmpty) Locale.getDefault() else system[0]
    }

    /** German school marks use a comma. English uses a decimal point. */
    fun formatLocale(): Locale =
        if (locale().language.equals("de", ignoreCase = true)) Locale.GERMAN else Locale.ENGLISH

    fun acceptLanguage(): String =
        locale().language.lowercase().takeIf { it in SUPPORTED } ?: "en"

    fun selectedTag(): String = currentTag

    fun choose(tag: String) {
        val next = if (isChosen(tag)) tag else "system"
        if (::app.isInitialized) app.getSharedPreferences(PREF, Context.MODE_PRIVATE).edit().putString(KEY, next).commit()
        knownTag = next
        synchronized(resourcesLock) { localized = null; localizedBase = null }
        currentTag = next
        AppCompatDelegate.setApplicationLocales(localesFor(next))
        applyDefaultLocale()
    }

    fun applyDefaultLocale() {
        val tag = if (::app.isInitialized) tagOf(app) else currentTag
        if (isChosen(tag)) Locale.setDefault(Locale.forLanguageTag(tag))
        else {
            val system = Resources.getSystem().configuration.locales
            if (!system.isEmpty) Locale.setDefault(system[0])
        }
    }

    fun wrap(base: Context): Context {
        val tag = tagOf(base)
        if (!isChosen(tag)) return base
        val config = Configuration(base.resources.configuration)
        config.setLocales(LocaleList.forLanguageTags(tag))
        return base.createConfigurationContext(config)
    }

    private fun storedTag(context: Context): String = when (context.getSharedPreferences(PREF, Context.MODE_PRIVATE).getString(KEY, "system")) {
        "de" -> "de"
        "en" -> "en"
        "fr" -> "fr"
        "it" -> "it"
        else -> "system"
    }

    private fun localesFor(tag: String): LocaleListCompat = when (tag) {
        "de", "en", "fr", "it" -> LocaleListCompat.forLanguageTags(tag)
        else -> LocaleListCompat.getEmptyLocaleList()
    }

    private fun tagOf(context: Context): String = knownTag ?: storedTag(context).also { knownTag = it }

    /**
     * Every [t] call lands here, many times per frame. The localized resources are built once per
     * tag and device configuration (rotation, dark mode, font size), not once per string.
     */
    private fun resources(): Resources {
        val tag = tagOf(app)
        val baseResources = app.resources
        if (!isChosen(tag)) return baseResources
        val base = baseResources.configuration
        synchronized(resourcesLock) {
            val hit = localized
            if (hit != null && localizedTag == tag && localizedBase == base) return hit
            val config = Configuration(base)
            config.setLocales(LocaleList.forLanguageTags(tag))
            val built = app.createConfigurationContext(config).resources
            localized = built
            localizedTag = tag
            localizedBase = Configuration(base)
            return built
        }
    }

    fun get(@StringRes id: Int, vararg args: Any): String {
        val resources = resources()
        return if (args.isEmpty()) resources.getString(id) else resources.getString(id, *args)
    }

    fun quantity(@PluralsRes id: Int, quantity: Int, vararg args: Any): String {
        val resources = resources()
        return if (args.isEmpty()) resources.getQuantityString(id, quantity) else resources.getQuantityString(id, quantity, *args)
    }
}

fun t(@StringRes id: Int, vararg args: Any): String = AppLanguage.get(id, *args)

fun tp(@PluralsRes id: Int, quantity: Int, vararg args: Any): String = AppLanguage.quantity(id, quantity, *args)

fun uiMark(value: Double?, decimals: Int = 2): String = localizedNumber(formatMark(value, decimals))

fun uiPlus(value: Double): String = localizedNumber(formatPluspunkte(value))

fun uiPoints(value: Double): String = localizedNumber(ch.fasrv.fanotes.schulnetz.pointsText(value))

internal fun localizedNumber(text: String): String {
    if (AppLanguage.formatLocale().language == "de") return text
    return text.replace(',', '.')
}

fun Context.hostActivity(): Activity? {
    var current: Context = this
    while (current is ContextWrapper) {
        if (current is Activity) return current
        current = current.baseContext
    }
    return null
}
