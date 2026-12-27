package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify

/**
 * Putting a trash entry back, one note at a time.
 *
 * The files of one note (its text, `.famd`, PDF, side pages) always get one name. That name is the old one only when
 * nothing stands there that is not proven to be this entry's: the same ink id, or the same bytes. Otherwise the whole
 * note gets a free name, and the parts an interrupted restore had already put back move along. Nothing is overwritten,
 * and only a copy in the bundle is ever deleted, after the same bytes were found at its place.
 *
 * What an interrupted restore needs to know is written into the bundle before its first move, each time as a new file,
 * so a write that is cut off leaves the earlier record readable.
 */
private const val RESTORE_RECORD_PREFIX = ".trash-restore-"
private const val ASSET_DIR = ".fanotes/assets/"

internal fun isRestoreRecord(name: String) = name.startsWith(RESTORE_RECORD_PREFIX) && name.endsWith(".json")

/** The files of one note stem, on the desktop and here: any of them takes the name for all of them. */
private val FAMILY = listOf(".md", ".markdown", ".famd", ".pdf", ".fanote")
private const val SIDE_SUFFIX = ".pdf$FAMD_EXTENSION"

/** One file of the entry, under its original vault path, with what proves it is ours once it has left the bundle. */
private data class EntryFile(val file: String, val hash: String, val size: Long, val ink: String?)

private data class RestoreRecord(
    val roots: List<String> = emptyList(),
    val names: Map<String, List<String>> = emptyMap(),
    val files: List<EntryFile> = emptyList(),
)

/** Where a file belongs: the note it is part of ([unit], its name below the root) and what follows that name. */
private data class Place(val unit: String, val name: String, val suffix: String, val side: Boolean) {
    val note: Boolean get() = suffix.isNotEmpty()
}

/**
 * Moving a file into another folder under another name, where a provider can only move it under the name it has (the
 * Storage Access Framework). With that name taken over there it refuses, or stores another one, and renaming "the file
 * of that name" would then rename the one that was there before. So the new name is taken first: a kill in
 * between leaves the file in its own folder, never under the old name beside the files of another note.
 */
fun moveUnderName(
    name: String,
    newName: String,
    sourceHas: (String) -> Boolean,
    targetHas: (String) -> Boolean,
    renameInSource: (String) -> Boolean,
    move: () -> Unit,
    renameInTarget: (String, String) -> Boolean,
) {
    if (name == newName) return move()
    val taken = "An diesem Ort existiert bereits ein Eintrag mit diesem Namen."
    require(!targetHas(newName)) { taken }
    if (sourceHas(newName)) {
        require(!targetHas(name)) { taken }
        move()
        check(renameInTarget(name, newName)) { "Umbenennen ist fehlgeschlagen." }
        return
    }
    check(renameInSource(newName)) { "Umbenennen ist fehlgeschlagen." }
    try {
        move()
    } catch (failure: Throwable) {
        runCatching { renameInSource(name) }
        throw failure
    }
}

/** [complete]: every file the entry had when it was trashed was seen and is back. Only then may the bundle go. */
internal data class RestoreOutcome(val path: String, val leftBehind: Boolean, val complete: Boolean)

private fun join(parent: String, leaf: String) = if (parent.isEmpty()) leaf else "$parent/$leaf"

private fun noteSuffix(path: String): String {
    val leaf = path.substringAfterLast('/')
    val found = FAMILY.sortedByDescending { it.length }.firstOrNull { leaf.length > it.length && leaf.endsWith(it, ignoreCase = true) }
        ?: return ""
    return leaf.takeLast(found.length)
}

private fun carriesInk(path: String) = noteSuffix(path).lowercase().let { it == ".md" || it == ".markdown" || it == FAMD_EXTENSION }

internal class TrashRestore(
    private val io: VaultIo,
    private val item: TrashItem,
    private val proof: TrashProof,
    private val changes: NoteChanges = NoteChanges.NONE,
) {
    private val bundle = trashBundle(item.id)
    private val root0 = if (item.folder) item.path else ""

    fun run(): RestoreOutcome {
        val all = io.walkFiles()
        val inBundle = all.filter { it.path.startsWith("$bundle/") }.map { it.path.removePrefix("$bundle/") }
            .filter { it != TRASH_META && !isRestoreRecord(it) }.sorted()
        val (recordNumber, loaded) = readRecord()
        val record = loaded ?: RestoreRecord(files = describe(inBundle))
        // What the record calls a file and where the bundle holds it (a move cut off half way may have renamed it).
        val source = LinkedHashMap<String, String>()
        for (file in inBundle) if (record.files.any { it.file == file }) source[file] = file
        val renamed = inBundle.filter { it !in source }
        fun twin(file: String, fits: (EntryFile) -> Boolean) =
            record.files.firstOrNull { it.file !in source && parentOf(it.file) == parentOf(file) && fits(it) && matches("$bundle/$file", it) }
        // Two notes may hold the same bytes, and an empty file those of any other: the name it was to get says whose it is.
        for (file in renamed) twin(file) { file in sentAs(record, it.file) }?.let { source[it.file] = file }
        for (file in renamed) if (file !in source.values) source[twin(file) { it.size > 0 }?.file ?: file] = file
        val files = (record.files + describe(source.keys.filter { key -> record.files.none { it.file == key } })).distinctBy { it.file }
        if (files.isEmpty()) {
            if (!item.folder) throw IllegalArgumentException("Der Papierkorb-Eintrag ist leer.")
        }

        val places = files.associate { it.file to placeOf(it.file) }
        val units = files.filter { places.getValue(it.file) != null }.groupBy { places.getValue(it.file)!!.unit }
        val ink = units.mapValues { (_, parts) -> parts.mapNotNull { it.ink }.toSet() + if (item.folder) emptySet() else proof.ink }

        fun destination(file: EntryFile, root: String, name: String): String {
            val place = places.getValue(file.file) ?: return file.file
            val rest = join(root, name + place.suffix)
            return if (place.side) "$PDF_SIDE_ROOT/$rest" else rest
        }
        fun natural(unit: String) = places.getValue(units.getValue(unit).first().file)!!.name
        fun namesOf(unit: String) = (listOf(natural(unit)) + record.names[unit].orEmpty()).distinct()

        /** The parts no longer in the bundle that are found, proven ours, at one of the names they were ever sent to. */
        fun standing(roots: List<String>, unit: String): Map<EntryFile, String> {
            val found = LinkedHashMap<EntryFile, String>()
            for (part in units.getValue(unit)) {
                if (part.file in source) continue
                val path = roots.asReversed().asSequence()
                    .flatMap { root -> namesOf(unit).asReversed().asSequence().map { destination(part, root, it) } }
                    .firstOrNull { io.exists(it) && (matches(it, part) || inkAt(it) in ink.getValue(unit)) }
                if (path != null) found[part] = path
            }
            return found
        }

        val root = if (!item.folder) "" else chooseRoot(record, all, units.keys.toList(), ::standing)
        val roots = if (!item.folder) listOf("") else (listOf(root0) + record.roots + root).distinct()
        val chosen = LinkedHashMap<String, String>()
        val standingOf = units.keys.associateWith { standing(roots, it) }
        val claimed = HashSet<String>()
        // What stands in the folders this goes back to. `Blatt` is taken by `blatt` too (see [nameKey]).
        val beside = HashMap<String, Map<String, List<String>>>()
        fun otherSpelling(target: String, own: Set<String>): Boolean = beside.getOrPut(parentOf(target)) {
            io.list(parentOf(target)).map { it.path.trim('/') }.groupBy(::nameKey)
        }[nameKey(target)].orEmpty().any { it != target && it !in own }
        for ((unit, parts) in units) claimed += parts.filter { it.file in source }.map { destination(it, root, namesOf(unit).last()) }

        // Nothing can stand in a folder that is not there yet (every look at the storage costs a listing on Android).
        val empty = item.folder && !io.exists(root) && !io.exists("$PDF_SIDE_ROOT/$root")
        for ((unit, parts) in units) {
            val pending = parts.filter { it.file in source }
            val current = record.names[unit]?.lastOrNull() ?: natural(unit)
            // Nothing of this note is left in the bundle: it stays where it is.
            if (pending.isEmpty()) continue
            claimed -= pending.map { destination(it, root, current) }.toSet()
            val standingPaths = standingOf.getValue(unit).values.toSet()
            val note = places.getValue(pending.first().file)!!.note

            fun verdict(name: String): Verdict {
                var newer = false
                for (part in pending) {
                    val target = destination(part, root, name)
                    if (target in claimed || otherSpelling(target, standingPaths)) return Verdict.TAKEN
                    if (!io.exists(target)) continue
                    // The same bytes are our own move cut off half way, so only on a later try. Two empty files are equal
                    // and prove nothing about a note.
                    if (loaded != null && (part.size > 0 || !note) && matches(target, part)) continue
                    if (inkAt(target) in ink.getValue(unit)) newer = true else return Verdict.TAKEN
                }
                if (note) {
                    val stem = join(root, name)
                    val others = FAMILY.map { stem + it } +
                        if (parts.any { it.file.endsWith(".pdf", ignoreCase = true) }) listOf("$PDF_SIDE_ROOT/$stem$SIDE_SUFFIX") else emptyList()
                    for (other in others) {
                        if (pending.any { destination(it, root, name) == other }) continue
                        if (otherSpelling(other, standingPaths)) return Verdict.TAKEN
                        if (other in standingPaths || !io.exists(other)) continue
                        if (inkAt(other) !in ink.getValue(unit)) return Verdict.TAKEN
                    }
                }
                return if (newer) Verdict.NEWER_SELF else Verdict.FREE
            }

            val atCurrent = if (empty) Verdict.FREE else verdict(current)
            val stays = atCurrent == Verdict.FREE ||
                // A newer state of this very note is there, beside parts already restored: the older copy stays in the trash.
                atCurrent == Verdict.NEWER_SELF && standingOf.getValue(unit).any { (part, path) -> path == destination(part, root, current) }
            val name = if (stays) current else (2..10_000).asSequence().map { numbered(natural(unit), note, it) }
                .firstOrNull { verdict(it) == Verdict.FREE }
                ?: throw IllegalArgumentException("Es konnte kein eindeutiger Name erzeugt werden.")
            chosen[unit] = name
            claimed += pending.map { destination(it, root, name) }
        }

        val next = RestoreRecord(
            roots = if (item.folder) (record.roots.filter { it != root } + root) else emptyList(),
            names = units.keys.mapNotNull { unit ->
                val before = record.names[unit].orEmpty()
                val name = chosen[unit] ?: before.lastOrNull() ?: return@mapNotNull null
                unit to before.filter { it != name } + name
            }.toMap(),
            files = files,
        )
        if (next != loaded) writeRecord(recordNumber + 1, next)

        if (item.folder) io.mkdir(root)
        var leftBehind = false
        // Where each file is to be found now. A storage may move nothing and report no error, so that is looked up at the end.
        val at = HashMap<String, String>()
        fun parentDirs(path: String) {
            val parent = parentOf(path)
            if (parent.isNotEmpty()) io.mkdir(parent)
        }
        fun moveIn(file: String, target: String) {
            val from = "$bundle/${source.getValue(file)}"
            if (!io.exists(target)) {
                parentDirs(target)
                io.move(from, target)
                at[file] = target
                return
            }
            // Something is there already: the same bytes mean it is restored; anything else stays in the trash.
            val part = files.first { it.file == file }
            if (places.getValue(file) == null) {
                // An ink asset stayed in the vault. Written since, it is the newer one: with all strokes of the copy it stands
                // for it. The copy goes with the bundle.
                if (matches(target, part) || inkRecordHoldsAll(io, target, from)) at[file] = target else leftBehind = true
                return
            }
            if (matches(target, part) && matches(from, part)) {
                io.delete(from)
                at[file] = target
            } else leftBehind = true
        }
        // Ink assets keep their path, whatever the note is called.
        for (part in files) if (places.getValue(part.file) == null && part.file in source) moveIn(part.file, part.file)
        for (found in standingOf.values) for ((part, path) in found) at[part.file] = path
        for ((unit, parts) in units) {
            val name = chosen[unit] ?: continue
            // First what an earlier try had put under another name, so the note is never in two places.
            for ((part, path) in standingOf.getValue(unit)) {
                val target = destination(part, root, name)
                if (path == target || io.exists(target)) continue
                parentDirs(target)
                // Already back among the user's files, so this is a rename. What comes out of the bundle was forgotten when it
                // was trashed, and is found like any new note.
                changes.leaving(listOf(path)) {
                    changes.moving(path, target) { io.move(path, target) }
                    changes.gone(listOf(path))
                }
                at[part.file] = target
            }
            for (part in parts) if (part.file in source) moveIn(part.file, destination(part, root, name))
        }

        val main = files.firstOrNull { it.file == item.path }
        val path = when {
            item.folder -> root
            main != null -> destination(main, "", chosen[places.getValue(main.file)!!.unit] ?: record.names[places.getValue(main.file)!!.unit]?.lastOrNull() ?: places.getValue(main.file)!!.name)
            else -> item.path
        }
        // A folder that cannot be read may answer as an empty one, so the files are counted, not the ones left over. An
        // empty folder has none to count.
        for (part in files) if (places.getValue(part.file) == null) at.putIfAbsent(part.file, part.file)
        // Not in the bundle (the trash was cut off before its copy): it never left the vault.
        for (file in proof.files.orEmpty()) if (file.startsWith(ASSET_DIR) && file != item.path) at.putIfAbsent(file, file)
        val seen = at.filterValues { io.exists(it) }.keys
        val complete = !proof.files.isNullOrEmpty() && seen.containsAll(proof.files) && files.all { it.file in seen }
        return RestoreOutcome(path, leftBehind, complete)
    }

    private enum class Verdict { FREE, NEWER_SELF, TAKEN }

    private fun chooseRoot(
        record: RestoreRecord,
        all: List<VaultEntry>,
        units: List<String>,
        standing: (List<String>, String) -> Map<*, String>,
    ): String {
        // Where parts of the folder already stand, the rest goes too.
        (listOf(root0) + record.roots).asReversed().firstOrNull { root -> units.any { standing(listOf(root), it).isNotEmpty() } }
            ?.let { return it }
        val current = record.roots.lastOrNull() ?: root0
        if (!io.exists(current)) return current
        // A folder with nothing but empty files in it (what this restore may have left) holds no note to mix with.
        val parent = parentOf(current)
        val directory = io.list(parent).any { it.directory && it.path.trim('/') == current }
        if (directory && record.roots.isNotEmpty() && all.none { it.path.startsWith("$current/") && it.size > 0 }) return current
        return restoredVaultPath(item.path, true) { io.exists(it) }
    }

    /** The paths in the bundle that [file] has when its move into the vault was cut off after the new name was given. */
    private fun sentAs(record: RestoreRecord, file: String): List<String> {
        val place = placeOf(file) ?: return emptyList()
        return record.names[place.unit].orEmpty().map { join(parentOf(file), (it + place.suffix).substringAfterLast('/')) }
    }

    /** Null for an ink asset, which is never renamed. */
    private fun placeOf(file: String): Place? {
        if (file.startsWith(ASSET_DIR) && file != item.path) return null
        val side = file.startsWith("$PDF_SIDE_ROOT/")
        val path = if (side) file.removePrefix("$PDF_SIDE_ROOT/") else file
        val rel = if (item.folder) {
            if (!path.startsWith("${item.path}/")) return null
            path.removePrefix("${item.path}/")
        } else path
        val suffix = if (side && rel.length > SIDE_SUFFIX.length && rel.endsWith(SIDE_SUFFIX, ignoreCase = true)) rel.takeLast(SIDE_SUFFIX.length)
        else if (side) "" else noteSuffix(rel)
        val name = rel.dropLast(suffix.length)
        return Place(if (suffix.isEmpty()) "file:$rel" else name, name, suffix, side)
    }

    private fun numbered(name: String, note: Boolean, index: Int): String {
        if (note) return "$name $index"
        val dot = name.lastIndexOf('.')
        return if (dot > name.lastIndexOf('/') + 1) "${name.substring(0, dot)} $index${name.substring(dot)}" else "$name $index"
    }

    /** What the bundle holds, plus the parts a killed trash never moved (proven by their ink id or bytes). */
    private fun describe(inBundle: List<String>): List<EntryFile> {
        if (inBundle.isEmpty()) return emptyList()
        val found = inBundle.map { entryFile("$bundle/$it", it) }
        val sides = proof.side.filter { (file, hash) -> file !in inBundle && io.exists(file) && hashOf(file)?.first == hash }.keys
        val ids = found.mapNotNull { it.ink }.toSet() + proof.ink
        val companions = if (item.folder || ids.isEmpty()) emptyList() else found.map { it.file }
            .filter { !it.startsWith(".fanotes/") && noteSuffix(it).isNotEmpty() }
            .flatMap { file -> FAMILY.map { file.dropLast(noteSuffix(file).length) + it } }
            .distinct()
            .filter { it !in inBundle && io.exists(it) && inkAt(it) in ids }
        return found + (sides + companions).map { entryFile(it, it) }
    }

    private fun entryFile(at: String, file: String): EntryFile {
        val (hash, size) = hashOf(at) ?: throw java.io.IOException("Der Papierkorb-Eintrag konnte nicht gelesen werden.")
        return EntryFile(file, hash, size, inkAt(at, file))
    }

    private fun hashOf(path: String): Pair<String, Long>? = io.openInput(path)?.use { streamSha256(it) }

    private fun matches(path: String, part: EntryFile): Boolean = hashOf(path)?.first == part.hash

    private fun inkAt(path: String, named: String = path): String? =
        if (carriesInk(named)) io.read(path)?.decodeToString()?.let(::noteInkId) else null

    private fun parentOf(path: String) = path.substringBeforeLast('/', "")

    /** The newest record that can be read, and the highest number in use. A failed read stops the restore. */
    private fun readRecord(): Pair<Int, RestoreRecord?> {
        val numbers = io.list(bundle).map { it.path.substringAfterLast('/') }.filter(::isRestoreRecord)
            .mapNotNull { it.removePrefix(RESTORE_RECORD_PREFIX).removeSuffix(".json").toIntOrNull() }.sortedDescending()
        for (number in numbers) {
            val raw = io.read("$bundle/$RESTORE_RECORD_PREFIX$number.json")?.decodeToString() ?: continue
            val obj = runCatching { parseJson(raw) as? JsonValue.Obj }.getOrNull() ?: continue
            return numbers.first() to parseRecord(obj)
        }
        return (numbers.firstOrNull() ?: 0) to null
    }

    private fun parseRecord(obj: JsonValue.Obj): RestoreRecord {
        fun strings(value: JsonValue?) = (value as? JsonValue.Arr)?.items.orEmpty().mapNotNull { (it as? JsonValue.Str)?.value }
        fun objects(key: String) = obj.array(key)?.items.orEmpty().filterIsInstance<JsonValue.Obj>()
        return RestoreRecord(
            roots = strings(obj["roots"]),
            names = objects("names").mapNotNull { entry -> entry.string("unit")?.let { it to strings(entry["names"]) } }.toMap(),
            files = objects("files").mapNotNull { entry ->
                val file = entry.string("file") ?: return@mapNotNull null
                val hash = entry.string("hash") ?: return@mapNotNull null
                EntryFile(file, hash, entry.string("size")?.toLongOrNull() ?: 0L, entry.string("ink"))
            },
        )
    }

    private fun writeRecord(number: Int, record: RestoreRecord) {
        fun strings(values: List<String>) = JsonValue.Arr(values.map { jsonString(it) as JsonValue }.toMutableList())
        val obj = JsonValue.Obj()
        obj.put("roots", strings(record.roots))
        obj.put("names", JsonValue.Arr(record.names.map { (unit, names) ->
            JsonValue.Obj().put("unit", jsonString(unit)).put("names", strings(names)) as JsonValue
        }.toMutableList()))
        obj.put("files", JsonValue.Arr(record.files.map { part ->
            JsonValue.Obj().put("file", jsonString(part.file)).put("hash", jsonString(part.hash))
                .put("size", jsonString(part.size.toString())).put("ink", part.ink?.let(::jsonString)) as JsonValue
        }.toMutableList()))
        io.write("$bundle/$RESTORE_RECORD_PREFIX$number.json", obj.stringify().encodeToByteArray())
    }
}
