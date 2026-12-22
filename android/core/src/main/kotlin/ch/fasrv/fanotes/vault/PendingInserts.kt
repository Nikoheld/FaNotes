package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.sha256Hex
import java.io.File

/** One file a save replaces: [before] is null when it is new. A [soft] file only mirrors the others. */
class NoteFileChange(val path: String, val before: ByteArray?, val after: ByteArray, val soft: Boolean = false)

/**
 * "Insert a note into this note", when the app is killed in the middle. An insertion first stores its pictures and is
 * then saved like any edit: the ink file, then the text file. Killed in between, the note would have pictures nobody
 * shows, or ink without its text. So a record goes to [dir] (the app's own storage of one vault, never synced, not
 * part of a note) before the first of these files, and goes after the last one. [repair] runs when the vault is opened,
 * before a note is read, packed or synced:
 *  - nothing of the note was written: it is as before, the new pictures that nothing else uses go
 *  - every file is what it was or what it was to become: the rest is written, the note is complete
 *  - a file is something else: somebody wrote it since (an edit, a sync). Nothing is touched.
 */
class PendingInserts(private val dir: File, store: VaultIo? = null) {
    private val io by lazy { store ?: DirectoryVault(dir.also { it.mkdirs() }.toPath()) }
    /** Notes whose next save carries an insertion, its undo or its redo, with the pictures stored for it. */
    private val expected = HashMap<String, Expected>()

    /**
     * One wait for a save; a later change of the note makes a new one, so an older save that ends cannot end it.
     * [wrote]: path and checksum of everything the tries of this save set out to write.
     */
    class Expected internal constructor(internal val pictures: List<String>, internal val wrote: MutableSet<Pair<String, String>>)

    private fun key(note: String) = sha1Hex(normalize(note))

    /** An insertion is about to store [pictures] for [note]; without any (an undo, a redo) only its next save counts. */
    @Synchronized
    fun expect(note: String, pictures: List<String> = emptyList()) {
        val path = normalize(note)
        val all = (expected[path]?.pictures.orEmpty() + pictures).distinct()
        if (pictures.isNotEmpty()) write(path, null, emptyList(), all)
        expected[path] = Expected(all, expected[path]?.wrote ?: HashSet())
    }

    @Synchronized
    fun expected(note: String): Expected? = expected[normalize(note)]

    /** The save of [note] replaces [files] now. [root]: the working copy they are in, null for the vault itself. */
    @Synchronized
    fun saving(note: String, root: File?, files: List<NoteFileChange>) {
        val path = normalize(note)
        val waiting = expected[path] ?: return
        write(path, root, files, waiting.pictures)
        for (file in files) if (!file.soft) waiting.wrote.add(file.path to sha256Hex(file.after))
    }

    /** [file] with the checksum [sha] is what an earlier, failed try of [note]'s save wrote, not somebody else's edit. */
    @Synchronized
    fun wrote(note: String, file: String, sha: String?): Boolean =
        sha != null && expected[normalize(note)]?.wrote?.contains(file to sha) == true

    /**
     * The note was saved whole, the edit went into a copy, or the insertion did not happen after all. [only]: what the
     * save waited for when it began; a change made since still waits for its own save.
     */
    @Synchronized
    fun settled(note: String, only: Expected? = null) {
        val path = normalize(note)
        val waiting = expected[path] ?: return
        if (only != null && only !== waiting) return
        expected.remove(path)
        drop(key(note))
    }

    private fun write(note: String, root: File?, files: List<NoteFileChange>, pictures: List<String>) {
        val key = key(note)
        val torn = files.isNotEmpty() && tornBy(key, files)
        val record = JsonValue.Obj()
        record.put("v", jsonNumber(1.0))
        record.put("note", jsonString(note))
        if (torn) record.put("torn", jsonString("yes"))
        root?.let { record.put("root", jsonString(it.absolutePath)) }
        record.put("pictures", JsonValue.Arr(pictures.mapTo(mutableListOf()) { jsonString(it) }))
        // Copies under new names: a disk that fills up here leaves the last record with its own copies whole.
        val round = java.util.UUID.randomUUID().toString().take(8)
        record.put("files", JsonValue.Arr(files.mapIndexedTo(mutableListOf()) { index, file ->
            val copy = "$key.$index-$round"
            io.write(copy, file.after)
            JsonValue.Obj().also { entry ->
                entry.put("path", jsonString(file.path))
                entry.put("copy", jsonString(copy))
                file.before?.let { entry.put("before", jsonString(sha256Hex(it))) }
                entry.put("after", jsonString(sha256Hex(file.after)))
                if (file.soft) entry.put("soft", jsonString("yes"))
            }
        }))
        // Last: a record that is there has every copy it names.
        io.write("$key.json", record.stringify().encodeToByteArray())
        val named = files.indices.map { "$key.$it-$round" }.toSet() + "$key.json"
        for (old in dir.list().orEmpty()) if (old.startsWith("$key.") && old !in named) runCatching { io.delete(old) }
    }

    /** The last try of this save failed between its files: what is on the disk now is not what the note was before. */
    private fun tornBy(key: String, files: List<NoteFileChange>): Boolean {
        val last = runCatching { parseJson(io.read("$key.json")!!.decodeToString()) as JsonValue.Obj }.getOrNull() ?: return false
        if (last.string("torn") != null) return true
        return last.array("files")?.items.orEmpty().any { item ->
            val file = item as? JsonValue.Obj ?: return@any false
            val now = files.firstOrNull { it.path == file.string("path") && !it.soft }?.before?.let(::sha256Hex) ?: return@any false
            now == file.string("after") && now != file.string("before")
        }
    }

    private fun drop(key: String) {
        // The record first: copies without one mean nothing, a record without its copies could complete nothing.
        val names = dir.list().orEmpty().filter { it.startsWith("$key.") }.sortedBy { it != "$key.json" }
        for (name in names) runCatching { io.delete(name) }
    }

    enum class Repaired { BEFORE, COMPLETED, NEWER, UNREADABLE, FAILED }

    /**
     * Settles every insertion a killed app left in [vault]. Never throws: what cannot be settled now waits for the next
     * start. [kept] says that an edit of the note lies in the app's recovery copies; its pictures then stay.
     */
    @Synchronized
    fun repair(vault: VaultIo, kept: (String) -> Boolean = { false }): Map<String, Repaired> {
        val results = LinkedHashMap<String, Repaired>()
        val names = dir.list().orEmpty()
        // A file that was cut off in its own write is completed or put back first.
        if (names.any { it.endsWith(".json") }) runCatching { vault.settleInterruptedWrites() }
        for (name in names.filter { it.endsWith(".json") }.sorted()) {
            val key = name.removeSuffix(".json")
            var note = key
            try {
                val record = runCatching { parseJson(io.read(name)!!.decodeToString()) as JsonValue.Obj }.getOrNull()
                note = record?.string("note") ?: key
                if (note in expected) continue
                results[note] = if (record == null) Repaired.UNREADABLE else settle(key, note, record, vault, kept)
                drop(key)
            } catch (_: Exception) {
                results[note] = Repaired.FAILED
            }
        }
        for (name in names) if (!name.endsWith(".json") && !File(dir, "${name.substringBefore('.')}.json").exists()) runCatching { io.delete(name) }
        return results
    }

    private class State(val path: String, val was: Boolean, val done: Boolean, val soft: Boolean, val copy: String, val after: String)

    private fun settle(key: String, note: String, record: JsonValue.Obj, vault: VaultIo, kept: (String) -> Boolean): Repaired {
        val tree = record.string("root")?.let(::File)
        // A working copy that is gone was packed and closed, or belongs to somebody else now.
        if (tree != null && !tree.isDirectory) return Repaired.NEWER
        val target = if (tree != null) DirectoryVault(tree.toPath()) else vault
        val files = record.array("files")?.items.orEmpty().mapIndexed { index, item ->
            val file = item as JsonValue.Obj
            val path = file.string("path")!!
            if (target.hasUnfinishedWrite(path)) throw java.io.IOException("$path is not whole yet")
            val now = target.read(path)?.let(::sha256Hex)
            State(path, now == file.string("before"), now == file.string("after"), file.string("soft") != null, file.string("copy") ?: "$key.$index", file.string("after")!!)
        }
        val deciding = files.filter { !it.soft }
        if (deciding.any { !it.was && !it.done }) return Repaired.NEWER
        if (record.string("torn") == null && deciding.none { it.done && !it.was }) {
            // A note that is not here any more was renamed, and the pictures may be shown under its new name.
            if (!(vault.exists(note) || vault.exists(ch.fasrv.fanotes.famd.companionPath(note, ".famd"))) || kept(note)) return Repaired.BEFORE
            deleteUnused(vault, note, record.array("pictures")?.items.orEmpty().mapNotNull { (it as? JsonValue.Str)?.value })
            return Repaired.BEFORE
        }
        val missing = files.filter { !it.done && it.was }.map { it to io.read(it.copy) }
        if (missing.any { (file, bytes) -> bytes == null || sha256Hex(bytes) != file.after }) return Repaired.UNREADABLE
        for ((file, bytes) in missing) target.write(file.path, bytes!!)
        return Repaired.COMPLETED
    }

    /**
     * Of the pictures an insertion stored, those that certainly nobody shows. A sheet picture has a name of its own, so
     * only a note that names it can use it (a conflict copy does). Linked pictures are named by their content and
     * shared: a whole one stays, another note here or on another device may show it.
     *
     * Nothing of [note] was written, so only what was saved from the app's memory can name a sheet picture: a conflict
     * copy, which lies beside the note. That one folder is listed, not the whole vault (this runs before the note list
     * is shown). Whatever cannot be read may name a picture: then every one stays.
     */
    private fun deleteUnused(vault: VaultIo, note: String, pictures: List<String>) {
        val (linked, sheets) = pictures.filter(vault::exists).partition(::isLinkedPicture)
        for (path in linked) if (!wholeLinkedPicture(vault, path)) vault.delete(path)
        if (sheets.isEmpty()) return
        val byId = sheets.groupBy { it.substringAfterLast('/').substringBefore('.') }
        val unused = byId.keys.toHashSet()
        try {
            val stem = note.substringAfterLast('/').substringBeforeLast('.')
            val beside = vault.list(note.substringBeforeLast('/', "")).filter { !it.directory }
                .map { it to it.path.substringAfterLast('/').substringBeforeLast('.') }
            // The note is here (checked before): a listing without it is not to be trusted.
            if (beside.none { (_, base) -> base == stem }) return
            for ((file, base) in beside) {
                if (unused.isEmpty()) return
                // `<name> (Konflikt <device> <time>)`, a long name shortened (conflictCopyPath).
                val cut = base.indexOf(" (Konflikt")
                if (base != stem && !(cut > 0 && stem.startsWith(base.substring(0, cut)))) continue
                val name = file.path.lowercase()
                val texts = if (isFanotePath(name)) {
                    (openVaultFanote(vault, file.path) ?: return).use { archive ->
                        archive.names.filter { it.endsWith(".md") || it.endsWith(".famd") }.map(archive::readText) + archive.names.joinToString("\n")
                    }
                } else if (name.endsWith(".md") || name.endsWith(".famd")) {
                    listOf((vault.read(file.path) ?: return).decodeToString())
                } else continue
                unused.removeAll { id -> texts.any { id in it } }
            }
        } catch (_: Exception) {
            return
        } catch (_: OutOfMemoryError) {
            return
        }
        for (id in unused) byId.getValue(id).forEach(vault::delete)
    }
}
