package ch.fasrv.fanotes.companion

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

/**
 * The three home screen icons are launcher aliases in the manifest. Their class names live in the code namespace
 * (ch.fasrv.fanotes.companion); only the package half of the component is the application id (ch.fasrv.kantiplus).
 */
internal object LauncherIcons {
    private const val STANDARD = "standard"
    private val aliases = mapOf(STANDARD to "LauncherDefault", "schule" to "LauncherSchule", "notiz" to "LauncherNotiz")

    fun choiceOf(id: String): String = if (id in aliases) id else STANDARD

    private fun component(context: Context, id: String) =
        ComponentName(context.packageName, "ch.fasrv.fanotes.companion.${aliases.getValue(id)}")

    private fun isEnabled(context: Context, id: String): Boolean =
        when (context.packageManager.getComponentEnabledSetting(component(context, id))) {
            PackageManager.COMPONENT_ENABLED_STATE_ENABLED -> true
            // Never switched: the manifest decides, and there only the standard alias is on.
            PackageManager.COMPONENT_ENABLED_STATE_DEFAULT -> id == STANDARD
            else -> false
        }

    /** The icon the launcher shows now. [preferred] wins when more than one alias is on. */
    fun shown(context: Context, preferred: String): String =
        listOf(choiceOf(preferred), "schule", "notiz", STANDARD).firstOrNull { runCatching { isEnabled(context, it) }.getOrDefault(false) } ?: STANDARD

    /** The chosen alias is switched on before the others go off, so there is always a launcher entry. */
    fun switchTo(context: Context, choice: String) {
        set(context, choiceOf(choice), PackageManager.COMPONENT_ENABLED_STATE_ENABLED)
        aliases.keys.filter { it != choiceOf(choice) }.forEach { set(context, it, PackageManager.COMPONENT_ENABLED_STATE_DISABLED) }
    }

    private fun set(context: Context, id: String, state: Int) =
        context.packageManager.setComponentEnabledSetting(component(context, id), state, PackageManager.DONT_KILL_APP)
}
