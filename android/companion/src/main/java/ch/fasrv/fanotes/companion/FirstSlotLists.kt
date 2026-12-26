package ch.fasrv.fanotes.companion

import android.content.Context
import android.content.SharedPreferences
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SCHOOL_VAULT_DIR
import ch.fasrv.fanotes.schulnetz.parseConnectionRegistry
import ch.fasrv.fanotes.schulnetz.slotVaultPath
import java.io.File

/*
 * The lists of the first school connection stay where they always were, in `.fanotes/schulnetz/`, but they belong to
 * one school. A small synced file names it (`list-owner/<school>.json`). Another school connected first keeps its lists
 * in `schools/<school>/`, and the first one finds its own again when it comes back. Nothing is moved or deleted.
 *
 * One file per school, so two devices that claim at the same time make two files instead of one that sync has to merge:
 * every device then takes the older claim.
 *
 * Kanti+ web has the same rule (fanotes-site/kanti-web/src/vault/listOwner.ts): change both together.
 */

internal const val LIST_OWNER_DIR = "${SCHOOL_VAULT_DIR}list-owner/"
internal const val SCHOOL_LISTS_DIR = "${SCHOOL_VAULT_DIR}schools/"

/** The school the lists were made at, as far as this phone knows. It outlives the connection. */
internal const val LIST_SCHOOL_PREF = "first-lists-school"

/** The FaNotes account [LIST_SCHOOL_PREF] was last used with: another account has lists of its own. */
internal const val LIST_ACCOUNT_PREF = "first-lists-account"

private val LIST_PATHS = setOf(
    CompanionGraph.HYPOTHETICAL_PATH, CompanionGraph.GRADE_BOOK_PATH, CompanionGraph.COLORS_PATH,
    CompanionGraph.HIDDEN_PATH, CompanionGraph.PLANNED_PATH,
)

/** One name for every way of writing a school's address (the rule of `sameSchool`), usable as a file name. */
internal fun schoolFolder(address: String): String = address.trim().lowercase()
    .replace(Regex("^https?://"), "").removePrefix("www.")
    .replace(Regex("/{2,}"), "/").replace(Regex("/index\\.php(?=/|$)"), "").trimEnd('/')
    .replace(Regex("[^a-z0-9.-]+"), "_").trim('.', '_').take(80)

/** The school in the first connection, or blank while there is none. */
internal fun firstSlotSchool(prefs: SharedPreferences): String {
    val base = prefs.getString("schulnetz-base", null)
        ?: parseConnectionRegistry(prefs.getString(CompanionGraph.CONNECTIONS_PREF, null))?.bySlot(PRIMARY_SLOT)?.baseUrl
    return base?.let(::schoolFolder).orEmpty()
}

/** The school the vault says the lists belong to, or null without a record. A damaged record still names its school. */
internal fun recordedListSchool(root: File): String? = File(root, LIST_OWNER_DIR).listFiles().orEmpty()
    .mapNotNull { file ->
        val school = file.name.removeSuffix(".json")
        // Anything else in there (a conflict copy, a part file) is no claim.
        if (school == file.name || school.isEmpty() || school != schoolFolder(school)) return@mapNotNull null
        val since = runCatching { (parseJson(file.readText()) as? JsonValue.Obj)?.double("since")?.toLong() }.getOrNull()
        school to (since?.takeIf { it > 0 } ?: Long.MAX_VALUE)
    }
    .minWithOrNull(compareBy<Pair<String, Long>>({ it.second }, { it.first }))?.first

internal fun listOwner(prefs: SharedPreferences, root: File): String? = recordedListSchool(root) ?: prefs.getString(LIST_SCHOOL_PREF, null)

/**
 * Where the list at [path] lies for [slot]. [unsettled]: signed in to FaNotes and never synced, so the record may still
 * be on its way. Without any knowledge the school then uses its own folder: nothing that may arrive is written over.
 */
internal fun schoolListPath(prefs: SharedPreferences, root: File, slot: String, path: String, unsettled: Boolean = false): String {
    if (slot != PRIMARY_SLOT || path !in LIST_PATHS) return slotVaultPath(slot, path)
    val school = firstSlotSchool(prefs)
    if (school.isEmpty()) return path
    val owner = listOwner(prefs, root)
    return if (owner == school || owner == null && !unsettled) path else "$SCHOOL_LISTS_DIR$school/${path.removePrefix(SCHOOL_VAULT_DIR)}"
}

/** The hidden lessons of [slot], for the parts that run without the app's graph (notifications, widgets). */
internal fun hiddenLessonsFile(context: Context, slot: String): File {
    val root = File(context.filesDir, "vault")
    val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    return File(root, schoolListPath(prefs, root, slot, CompanionGraph.HIDDEN_PATH))
}
