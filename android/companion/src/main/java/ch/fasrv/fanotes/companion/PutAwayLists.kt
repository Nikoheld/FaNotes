package ch.fasrv.fanotes.companion

import android.content.SharedPreferences
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.schulnetz.SCHOOL_VAULT_DIR
import ch.fasrv.fanotes.schulnetz.sameSchool
import ch.fasrv.fanotes.sync.canonicalMetaJson
import ch.fasrv.fanotes.sync.metaJsonLayout
import ch.fasrv.fanotes.sync.serializeMetaJson
import ch.fasrv.fanotes.sync.sha256Hex
import ch.fasrv.fanotes.vault.VaultIo
import java.io.File
import java.io.IOException
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/*
 * The lists of the first school connection (what-if grades, own grades, hidden lessons, planned absences) are the only
 * ones in use, whatever school is connected. After a change of school the user may put them away: into one dated copy,
 * which syncs like any file, and only then out of the lists, as an ordinary edit. The copy can be brought back.
 * Subject colours stay where they are.
 */

internal const val PUT_AWAY_DIR = "${SCHOOL_VAULT_DIR}put-away/"

/** One array of entries in a list file; [key] names an entry, null where the entry is a plain string. */
private class EntryList(val path: String, val field: String, val key: String?)

private val ENTRY_LISTS = listOf(
    EntryList(CompanionGraph.HYPOTHETICAL_PATH, "grades", "id"),
    EntryList(CompanionGraph.GRADE_BOOK_PATH, "own", "id"),
    EntryList(CompanionGraph.GRADE_BOOK_PATH, "collective", "id"),
    EntryList(CompanionGraph.GRADE_BOOK_PATH, "adjustments", "targetId"),
    EntryList(CompanionGraph.GRADE_BOOK_PATH, "archived", null),
    EntryList(CompanionGraph.HIDDEN_PATH, "items", "id"),
    EntryList(CompanionGraph.PLANNED_PATH, "items", "id"),
)

/** A list file that does not exist yet, as its writer would start it. */
private fun emptyList(path: String): String = when (path) {
    CompanionGraph.HYPOTHETICAL_PATH -> """{"version":1,"grades":[]}"""
    CompanionGraph.GRADE_BOOK_PATH -> """{"version":1,"own":[],"collective":[],"adjustments":[],"archived":[]}"""
    else -> """{"items":[]}"""
}

private fun fileName(path: String) = path.substringAfterLast('/')

private fun EntryList.idOf(item: JsonValue): String? = when (key) {
    null -> (item as? JsonValue.Str)?.value
    else -> (item as? JsonValue.Obj)?.string(key)
}

private fun EntryList.ref(id: String) = "${fileName(path)}/$field/$id"

private fun hashOf(item: JsonValue) = sha256Hex(canonicalMetaJson(item).encodeToByteArray())

private fun items(file: JsonValue.Obj, field: String): List<JsonValue> = (file.fields[field] as? JsonValue.Arr)?.items.orEmpty()

private class ListFile(val bytes: ByteArray, val value: JsonValue.Obj) {
    fun serialized(): ByteArray = serializeMetaJson(value, metaJsonLayout(bytes.decodeToString())).encodeToByteArray()
}

private fun parsed(bytes: ByteArray): JsonValue.Obj =
    runCatching { parseJson(bytes.decodeToString()) as? JsonValue.Obj }.getOrNull() ?: throw IOException("A list file cannot be read")

/** Null while there is none. Throws for one that cannot be read: nothing is done with half the lists. */
private fun readList(vault: VaultIo, path: String): ListFile? = vault.read(path)?.let { ListFile(it, parsed(it)) }

/** Every entry there is, by what names it, with a hash of its content. A file that cannot be read gives none. */
internal fun listEntries(vault: VaultIo): Map<String, String> = buildMap {
    for ((path, lists) in ENTRY_LISTS.groupBy { it.path }) {
        val file = runCatching { readList(vault, path) }.getOrNull() ?: continue
        for (list in lists) for (item in items(file.value, list.field)) list.idOf(item)?.let { put(list.ref(it), hashOf(item)) }
    }
}

/** The copy of the entries in [only] that are still as they were (all of them without [only]); null when there is none. */
internal fun copyOfLists(vault: VaultIo, only: Map<String, String>?, school: String, at: Instant): JsonValue.Obj? {
    val files = JsonValue.Obj()
    for ((path, lists) in ENTRY_LISTS.groupBy { it.path }) {
        val file = readList(vault, path) ?: continue
        val taken = JsonValue.Obj()
        for (list in lists) {
            val chosen = items(file.value, list.field).filter { item ->
                val id = list.idOf(item) ?: return@filter false
                only == null || only[list.ref(id)] == hashOf(item)
            }
            if (chosen.isNotEmpty()) taken.put(list.field, JsonValue.Arr(chosen.toMutableList()))
        }
        if (taken.fields.isNotEmpty()) files.put(fileName(path), taken)
    }
    if (files.fields.isEmpty()) return null
    return JsonValue.Obj().apply {
        put("version", JsonValue.Num("1", 1.0))
        put("school", JsonValue.Str(school))
        put("at", JsonValue.Str(at.toString()))
        put("lists", files)
    }
}

private fun copiedList(copy: JsonValue.Obj, list: EntryList): List<JsonValue> =
    ((copy.fields["lists"] as? JsonValue.Obj)?.fields?.get(fileName(list.path)) as? JsonValue.Obj)?.let { items(it, list.field) }.orEmpty()

/**
 * Takes the entries of [copy] out of the lists, those that are still exactly as in the copy. When a file cannot be
 * written, the ones already written get their old content back.
 */
internal fun removeCopied(vault: VaultIo, copy: JsonValue.Obj) {
    val changes = ENTRY_LISTS.groupBy { it.path }.mapNotNull { (path, lists) ->
        val file = readList(vault, path) ?: return@mapNotNull null
        var changed = false
        for (list in lists) {
            val gone = copiedList(copy, list).mapNotNullTo(HashSet()) { item -> list.idOf(item)?.let { it to hashOf(item) } }
            val array = file.value.fields[list.field] as? JsonValue.Arr ?: continue
            if (array.items.removeAll { item -> list.idOf(item)?.let { (it to hashOf(item)) in gone } == true }) changed = true
        }
        if (changed) path to file else null
    }
    writeAll(vault, changes)
}

/** Adds what [copy] holds and the lists do not: an entry that is there now stays as it is. True when something came back. */
internal fun bringBackCopy(vault: VaultIo, copy: JsonValue.Obj): Boolean {
    val changes = ENTRY_LISTS.groupBy { it.path }.mapNotNull { (path, lists) ->
        if (lists.all { copiedList(copy, it).isEmpty() }) return@mapNotNull null
        val file = readList(vault, path) ?: emptyList(path).encodeToByteArray().let { ListFile(it, parsed(it)) }
        var changed = false
        for (list in lists) {
            val array = when (val field = file.value.fields[list.field]) {
                null -> JsonValue.Arr().also { file.value.put(list.field, it) }
                is JsonValue.Arr -> field
                else -> throw IOException("A list file cannot be read")
            }
            val there = array.items.mapNotNullTo(HashSet()) { list.idOf(it) }
            for (item in copiedList(copy, list)) {
                val id = list.idOf(item) ?: continue
                if (there.add(id)) { array.items += item; changed = true }
            }
        }
        if (changed) path to file else null
    }
    writeAll(vault, changes)
    return changes.isNotEmpty()
}

private fun writeAll(vault: VaultIo, changes: List<Pair<String, ListFile>>) {
    val before = changes.associate { (path) -> path to vault.read(path) }
    val written = mutableListOf<String>()
    try {
        for ((path, file) in changes) {
            written += path
            vault.write(path, file.serialized())
        }
    } catch (error: Exception) {
        for (path in written) runCatching { before[path]?.let { vault.write(path, it) } ?: vault.delete(path) }
        throw error
    }
}

internal data class PutAwayCopy(val path: String, val school: String, val at: String)

/** The copies there are, the newest first. */
internal fun putAwayCopies(root: File): List<PutAwayCopy> = File(root, PUT_AWAY_DIR).listFiles().orEmpty()
    .filter { it.isFile && it.name.endsWith(".json") && !it.name.startsWith(".") }
    .mapNotNull { file ->
        val value = runCatching { parseJson(file.readText()) as? JsonValue.Obj }.getOrNull() ?: return@mapNotNull null
        if (value.fields["lists"] !is JsonValue.Obj) return@mapNotNull null
        PutAwayCopy(PUT_AWAY_DIR + file.name, value.string("school").orEmpty(), value.string("at").orEmpty())
    }
    .sortedByDescending { it.at }

/** A school's address as part of a file name or a preference key. */
internal fun schoolName(address: String): String = address.trim().lowercase()
    .replace(Regex("^https?://"), "").removePrefix("www.")
    .replace(Regex("/{2,}"), "/").replace(Regex("/index\\.php(?=/|$)"), "")
    .replace(Regex("[^a-z0-9.-]+"), "_").take(60).trim('.', '_')

/** A new name each time: a second copy of the same day, or one made on another device, never takes another's place. */
internal fun newCopyPath(school: String, at: Instant): String {
    val random = ByteArray(4).also { java.security.SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
    val time = DateTimeFormatter.ofPattern("yyyy-MM-dd-HHmmss").withZone(ZoneOffset.UTC).format(at)
    return "$PUT_AWAY_DIR${schoolName(school).ifEmpty { "school" }}-$time-$random.json"
}

/**
 * What this phone knows about its lists, on the phone only: the school they belong to (with the FaNotes account it was
 * noted under, blank without one), the entries it saw while it was connected there, and a question not yet answered.
 * It outlives the connection and "Delete my Kanti+ data". For another account nothing of it counts.
 */
internal class ListsMemory(private val prefs: SharedPreferences) {
    val school: String? get() = prefs.getString(SCHOOL, null)
    val account: String get() = prefs.getString(ACCOUNT, "").orEmpty()

    /** The account's link named another school than this phone's: what arrives since may be that school's. */
    val elsewhere: Boolean get() = prefs.getBoolean(ELSEWHERE, false)

    fun noteElsewhere() {
        prefs.edit().putBoolean(ELSEWHERE, true).commit()
    }

    /** The school connected since, about which the user has not said yet. */
    val asking: String? get() = prefs.getString(ASKING, null)

    fun seen(): Map<String, String> {
        val stored = prefs.getString(SEEN, null) ?: return emptyMap()
        val value = runCatching { parseJson(stored) as? JsonValue.Obj }.getOrNull() ?: return emptyMap()
        return value.fields.mapNotNull { (ref, hash) -> (hash as? JsonValue.Str)?.let { ref to it.value } }.toMap()
    }

    /** The lists are [school]'s now; [seen] as they are there. Ends an open question. */
    fun belongTo(school: String, account: String, seen: Map<String, String>) {
        val value = JsonValue.Obj()
        seen.forEach { (ref, hash) -> value.put(ref, JsonValue.Str(hash)) }
        prefs.edit().putString(SCHOOL, school).putString(ACCOUNT, account).putString(SEEN, value.stringify()).remove(ASKING).remove(ELSEWHERE).commit()
    }

    /**
     * The user connected [address] in the first slot. Without an old school to ask about, or for another account, the
     * lists are this school's from here on; another school than the noted one leaves a question.
     */
    fun connected(address: String, account: String) {
        val old = school
        when {
            old == null || this.account != account -> belongTo(address, account, emptyMap())
            // Signed in here at the lists' school: noting goes on.
            sameSchool(old, address) -> prefs.edit().remove(ASKING).remove(ELSEWHERE).commit()
            else -> prefs.edit().putString(ASKING, address).commit()
        }
    }

    fun forgetQuestion() {
        prefs.edit().remove(ASKING).commit()
    }

    /** The further slot whose lists "Delete my Kanti+ data" left for [school] and [account], if any. */
    fun keptSlot(account: String, school: String): String? = prefs.getString(keptKey(account, school), null)

    /** The places noted for [school], whatever the account. */
    fun keptSlots(school: String): List<String> = prefs.all.mapNotNull { (key, value) ->
        (value as? String)?.takeIf { key.startsWith(KEPT) && key.substringAfterLast(':') == schoolName(school) }
    }

    fun keepSlot(account: String, school: String, slot: String) {
        prefs.edit().putString(keptKey(account, school), slot).putString(ADDRESS + schoolName(school), school).commit()
    }

    fun forgetKept(slot: String) {
        val edit = prefs.edit()
        prefs.all.forEach { (key, value) -> if (key.startsWith(KEPT) && value == slot) edit.remove(key) }
        edit.commit()
    }

    /**
     * What was noted without an account becomes [account]'s, where [there] finds the slot's files. An older place of the
     * account for the same school gives way only once [replacing] has seen to its lists.
     */
    fun claimKept(account: String, there: (String) -> Boolean, replacing: (slot: String, school: String) -> Boolean) {
        val unclaimed = "$KEPT:"
        for ((key, value) in prefs.all) {
            if (!key.startsWith(unclaimed) || value !is String || !there(value)) continue
            val name = key.removePrefix(unclaimed)
            val claimed = "$KEPT$account:$name"
            val older = prefs.getString(claimed, null)
            if (older != null && older != value && there(older) && !replacing(older, prefs.getString(ADDRESS + name, null) ?: name)) continue
            prefs.edit().remove(key).putString(claimed, value).commit()
        }
    }

    private fun keptKey(account: String, school: String) = "$KEPT$account:${schoolName(school)}"

    private companion object {
        const val SCHOOL = "lists-school"
        const val ACCOUNT = "lists-account"
        const val SEEN = "lists-seen"
        const val ASKING = "lists-asking"
        const val ELSEWHERE = "lists-elsewhere"
        const val KEPT = "lists-kept-slot:"
        const val ADDRESS = "lists-kept-school:"
    }
}
