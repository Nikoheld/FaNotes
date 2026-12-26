package ch.fasrv.fanotes.companion

import android.content.Context
import android.content.SharedPreferences
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SCHOOL_VAULT_DIR
import ch.fasrv.fanotes.schulnetz.parseConnectionRegistry
import ch.fasrv.fanotes.schulnetz.slotVaultPath
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.sync.MetaMergeTie
import ch.fasrv.fanotes.sync.mergeMetaJson
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File

/*
 * The lists of the first school connection stay where they always were, in `.fanotes/schulnetz/`, but they belong to
 * one school. A small synced file names it (`list-owner/<school>.json`). Another school connected first keeps its lists
 * in `schools/<school>/`, and the first one finds its own again when it comes back. A school whose address changed is
 * the same school once the user said so (`school-alias/<new>.json`).
 *
 * The owner's own folder under `schools/` is only a place to wait: entries made while nobody could tell yet whose the
 * original lists are. They are merged into the originals as soon as that is known, and the copy goes.
 *
 * One record file per school, so two devices that claim at the same time make two files instead of one that sync has to
 * merge: every device then takes the older claim.
 *
 * Kanti+ web has the same rules (fanotes-site/kanti-web/src/vault/listOwner.ts): change both together.
 */

internal const val LIST_OWNER_DIR = "${SCHOOL_VAULT_DIR}list-owner/"
internal const val LIST_ALIAS_DIR = "${SCHOOL_VAULT_DIR}school-alias/"
internal const val SCHOOL_LISTS_DIR = "${SCHOOL_VAULT_DIR}schools/"

/** The school the lists were made at, as far as this phone knows. It outlives the connection. */
internal const val LIST_SCHOOL_PREF = "first-lists-school"

/** The school of lists this phone moved aside before it signed in: what it knows again once a sync has finished. */
internal const val LIST_ASIDE_PREF = "first-lists-aside"

/** The FaNotes account [LIST_SCHOOL_PREF] was last used with: another account has lists of its own. */
internal const val LIST_ACCOUNT_PREF = "first-lists-account"

/** Per file, the content already merged away: one that is still there, or came back, is removed and not merged again. */
private const val LIST_MERGED_PREF = "first-lists-merged:"

internal val LIST_PATHS = listOf(
    CompanionGraph.HYPOTHETICAL_PATH, CompanionGraph.GRADE_BOOK_PATH, CompanionGraph.COLORS_PATH,
    CompanionGraph.HIDDEN_PATH, CompanionGraph.PLANNED_PATH,
)

/** One name for every way of writing a school's address (the rule of `sameSchool`), usable as a file name. */
internal fun schoolFolder(address: String): String = address.trim().lowercase()
    .replace(Regex("^https?://"), "").removePrefix("www.")
    .replace(Regex("/{2,}"), "/").replace(Regex("/index\\.php(?=/|$)"), "").trimEnd('/')
    // Cut first, then trimmed: the name of a name is the same name.
    .replace(Regex("[^a-z0-9.-]+"), "_").take(80).trim('.', '_')

private val SCHOOL_NAME = Regex("^[a-z0-9-][a-z0-9._-]{0,79}$")

/** The `<school>.json` files in [dir] with their content, null when it cannot be read. Conflict copies are none. */
private fun schoolFiles(root: File, dir: String): List<Pair<String, JsonValue.Obj?>> = File(root, dir).listFiles().orEmpty()
    .mapNotNull { file ->
        val school = file.name.removeSuffix(".json")
        if (school == file.name || !SCHOOL_NAME.matches(school)) return@mapNotNull null
        school to runCatching { parseJson(file.readText()) as? JsonValue.Obj }.getOrNull()
    }

/** The one name of a school that was given several: follows the aliases; in a circle the lowest name counts. */
internal fun canonicalSchool(root: File, school: String): String {
    val aliases = schoolFiles(root, LIST_ALIAS_DIR)
        .mapNotNull { (name, content) -> content?.string("same")?.takeIf(SCHOOL_NAME::matches)?.let { name to it } }.toMap()
    val seen = mutableListOf(school)
    while (true) {
        val next = aliases[seen.last()] ?: return seen.last()
        val before = seen.indexOf(next)
        if (before >= 0) return seen.subList(before, seen.size).min()
        seen += next
    }
}

/** The school in the first connection, or blank while there is none. */
internal fun firstSlotSchool(prefs: SharedPreferences): String {
    val base = prefs.getString("schulnetz-base", null)
        ?: parseConnectionRegistry(prefs.getString(CompanionGraph.CONNECTIONS_PREF, null))?.bySlot(PRIMARY_SLOT)?.baseUrl
    return base?.let(::schoolFolder).orEmpty()
}

/** The school the vault says the lists belong to, or null without a record. A damaged record still names its school. */
internal fun recordedListSchool(root: File): String? = schoolFiles(root, LIST_OWNER_DIR)
    .map { (school, content) -> school to (content?.double("since")?.toLong()?.takeIf { it > 0 } ?: Long.MAX_VALUE) }
    .minWithOrNull(compareBy<Pair<String, Long>>({ it.second }, { it.first }))?.first
    ?.let { canonicalSchool(root, it) }

internal fun listOwner(prefs: SharedPreferences, root: File): String? =
    recordedListSchool(root) ?: prefs.getString(LIST_SCHOOL_PREF, null)?.let { canonicalSchool(root, it) }

private fun copyPath(school: String, path: String) = "$SCHOOL_LISTS_DIR$school/${path.removePrefix(SCHOOL_VAULT_DIR)}"

/**
 * Where the list at [path] lies for [slot]. [unsettled]: it is not known yet whether this device has all there is (see
 * the graph). Without any knowledge the school then uses its own folder: nothing that may arrive is written over.
 */
internal fun schoolListPath(prefs: SharedPreferences, root: File, slot: String, path: String, unsettled: Boolean = false): String {
    if (slot != PRIMARY_SLOT || path !in LIST_PATHS) return slotVaultPath(slot, path)
    val connected = firstSlotSchool(prefs)
    if (connected.isEmpty()) return path
    val school = canonicalSchool(root, connected)
    val owner = listOwner(prefs, root)
    val copy = copyPath(school, path)
    return when {
        // Its own original may still be on its way: writing one now would stand against it.
        owner == school -> if (unsettled && !File(root, path).isFile) copy else path
        owner == null && !unsettled -> path
        else -> copy
    }
}

/**
 * Moves the list at [from] into the one at [to] with the merge the sync uses; [from] wins where both changed an entry.
 * [from] goes only after [to] was read back, with [remove]. Files that cannot be merged both stay. Returns whether
 * [from] is gone.
 */
private fun mergeList(vault: VaultIo, prefs: SharedPreferences, from: String, to: String, remove: (String) -> Unit): Boolean {
    val source = vault.read(from) ?: return false
    val done = sha256Hex(source)
    if (prefs.getString(LIST_MERGED_PREF + from, null) != done) {
        val target = vault.read(to)
        val merged = if (target == null) source else mergeMetaJson(null, target, source, MetaMergeTie(0, 1, "", ""), to) ?: return false
        vault.write(to, merged)
        if (vault.read(to)?.contentEquals(merged) != true) return false
        prefs.edit().putString(LIST_MERGED_PREF + from, done).commit()
    }
    remove(from)
    return true
}

/**
 * Brings the copies under `schools/` to where their school's lists are now: the owner's into the originals, one of an
 * old address into the folder of the new one. While [unsettled] the originals only take what they can be merged with,
 * and only for a known owner. Safe to run again, and on two devices: the merge finds every entry once. [remove] tells
 * the sync too: a file that is only missing comes back.
 */
internal fun foldSchoolLists(vault: VaultIo, prefs: SharedPreferences, root: File, unsettled: Boolean, remove: (String) -> Unit = vault::delete): Boolean {
    val folders = File(root, SCHOOL_LISTS_DIR).list().orEmpty().filter(SCHOOL_NAME::matches).sorted()
    if (folders.isEmpty()) return false
    val owner = listOwner(prefs, root)
        ?: if (unsettled) null else firstSlotSchool(prefs).takeIf { it.isNotEmpty() }?.let { canonicalSchool(root, it) }
    var changed = false
    for (folder in folders) {
        val school = canonicalSchool(root, folder)
        for (path in LIST_PATHS) {
            val from = copyPath(folder, path)
            if (!vault.exists(from)) continue
            val to = when {
                school == owner -> path.takeIf { !unsettled || vault.exists(path) }
                school != folder -> copyPath(school, path)
                else -> null
            } ?: continue
            if (mergeList(vault, prefs, from, to, remove)) changed = true
        }
    }
    return changed
}

/**
 * Before this phone signs in to a FaNotes account: the lists it made without one go into their school's folder, so that
 * the account's lists do not mix with them. [foldSchoolLists] brings them back when the account's turn out to be the same
 * school's, or it has none.
 */
internal fun setListsAside(vault: VaultIo, prefs: SharedPreferences, root: File): Boolean {
    val school = listOwner(prefs, root) ?: firstSlotSchool(prefs).takeIf { it.isNotEmpty() }?.let { canonicalSchool(root, it) } ?: return false
    var moved = false
    for (path in LIST_PATHS) {
        val copy = copyPath(school, path)
        // A new copy, also if its content is that of one merged away before.
        if (vault.exists(path)) prefs.edit().remove(LIST_MERGED_PREF + copy).commit()
        // Only missing here, not deleted: the account's own list of this name comes down.
        if (mergeList(vault, prefs, path, copy, vault::delete)) moved = true
        prefs.edit().remove(LIST_MERGED_PREF + path).commit()
    }
    if (moved) prefs.edit().remove(LIST_SCHOOL_PREF).putString(LIST_ASIDE_PREF, school).commit()
    return moved
}

/** The lists a further slot [slot] kept for [school], which is connected first now: they go to where those are kept. */
internal fun adoptKeptLists(vault: VaultIo, prefs: SharedPreferences, slot: String, school: String, remove: (String) -> Unit): Boolean {
    var moved = false
    for (path in LIST_PATHS) if (mergeList(vault, prefs, slotVaultPath(slot, path), copyPath(school, path), remove)) moved = true
    return moved
}

/** Whether there is any list of [school]: an address change is only worth asking about then. */
internal fun schoolHasLists(prefs: SharedPreferences, root: File, school: String): Boolean {
    val canonical = canonicalSchool(root, school)
    val owner = listOwner(prefs, root)
    return LIST_PATHS.any { path -> File(root, copyPath(canonical, path)).isFile || (owner == null || owner == canonical) && File(root, path).isFile }
}

/** The user's word that the school at [address] is the one at [before]: its lists come along, on every device. */
internal fun writeSchoolAlias(vault: VaultIo, root: File, before: String, address: String) {
    val from = schoolFolder(address)
    val to = canonicalSchool(root, schoolFolder(before))
    if (from.isEmpty() || to.isEmpty() || canonicalSchool(root, from) == to) return
    vault.write("$LIST_ALIAS_DIR$from.json", "{\"version\":1,\"same\":\"$to\"}".encodeToByteArray())
}

/** The hidden lessons of [slot], for the parts that run without the app's graph (notifications, widgets). */
internal fun hiddenLessonsFile(context: Context, slot: String): File {
    val root = File(context.filesDir, "vault")
    val prefs = context.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    return File(root, schoolListPath(prefs, root, slot, CompanionGraph.HIDDEN_PATH))
}
