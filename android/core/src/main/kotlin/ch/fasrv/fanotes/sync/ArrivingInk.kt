package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.canonicalSyncBytes
import ch.fasrv.fanotes.famd.identitySyncBytes
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonBool
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.vault.FamdSide
import ch.fasrv.fanotes.vault.PDF_SIDE_ROOT
import ch.fasrv.fanotes.vault.VaultEntry
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.famdHolds
import ch.fasrv.fanotes.vault.famdName
import ch.fasrv.fanotes.vault.famdHoldsSomething
import ch.fasrv.fanotes.vault.nameKey

private const val FAMD = ".famd"
private const val PDF = ".pdf"
private const val SIDE = "$PDF_SIDE_ROOT/"

/** How long another PDF of the same name is told from the one that handwriting lay beside. Later it is one that was saved again. */
private const val OLD_INK_MS = 7L * 24 * 60 * 60 * 1000

/** How long the delete of the PDF itself may take after that of its handwriting. */
internal const val INK_DELETE_WAIT_MS = 60_000L

/** The PDF ([pdf], its SHA-256) that handwriting with the content [content] lay beside. [own]: the PDF of another spelling was there as well. */
internal data class OldInk(val pdf: String, val content: String, val at: Long, val own: Boolean = false)

/** Handwriting that was sent again on top of a delete. [due]: the PDF's own delete was listed since. */
internal data class SentAgain(val content: String, val due: Boolean = false)

/** What the sync state keeps for [ArrivingInk]; the same fields as the desktop's (`oldInk`, `noteInk`, `heldInk`). Older builds ignore them. */
internal class InkMemory(
    val old: LinkedHashMap<String, OldInk> = linkedMapOf(),
    /** `X.famd` that was certainly the note's when the note went: its SHA-256. */
    val note: LinkedHashMap<String, String> = linkedMapOf(),
    val held: LinkedHashMap<String, SentAgain> = linkedMapOf(),
) {
    fun fields(): Array<Pair<String, JsonValue>> {
        fun <T> obj(from: Map<String, T>, one: (T) -> JsonValue) = JsonValue.Obj(from.mapValuesTo(LinkedHashMap()) { one(it.value) })
        fun of(vararg pairs: Pair<String, JsonValue>) = JsonValue.Obj(linkedMapOf(*pairs))
        return listOfNotNull(
            if (old.isEmpty()) null else "oldInk" to obj(old) { of("pdf" to jsonString(it.pdf), "content" to jsonString(it.content), "at" to jsonNumber(it.at.toDouble()), *(if (it.own) arrayOf("own" to jsonBool(true)) else emptyArray())) },
            if (note.isEmpty()) null else "noteInk" to obj(note) { jsonString(it) },
            if (held.isEmpty()) null else "heldInk" to obj(held) { of("content" to jsonString(it.content), *(if (it.due) arrayOf("due" to jsonBool(true)) else emptyArray())) },
        ).toTypedArray()
    }

    companion object {
        fun of(state: JsonValue.Obj): InkMemory = InkMemory().also { memory ->
            for ((ink, item) in state.obj("oldInk")?.fields.orEmpty()) {
                val one = item as? JsonValue.Obj ?: continue
                memory.old[ink] = OldInk(one.string("pdf") ?: continue, one.string("content") ?: continue, one.double("at")?.toLong() ?: continue, one.bool("own") == true)
            }
            for ((ink, item) in state.obj("noteInk")?.fields.orEmpty()) memory.note[ink] = (item as? JsonValue.Str)?.value ?: continue
            for ((ink, item) in state.obj("heldInk")?.fields.orEmpty()) {
                val one = item as? JsonValue.Obj ?: continue
                memory.held[ink] = SentAgain(one.string("content") ?: continue, one.bool("due") == true)
            }
        }
    }
}

/** The file as it is here now, as far as a delete is concerned. [content]: a hash without page statistics and times. */
internal class InkHere(val bytes: ByteArray, val content: String, val sha256: String, val changed: Boolean)

/** What the engine lends [ArrivingInk]. */
internal interface InkAccess {
    val table: Map<String, LocalBase>
    val memory: InkMemory
    fun now(): Long
    /** The user took it away here. */
    fun takenHere(path: String): Boolean
    /** Open in an editor, or a write of it is not complete. */
    fun busy(path: String): Boolean
    suspend fun scan(): List<String>
    suspend fun read(path: String): ByteArray
    /** Null: not here. Throws when it is here and cannot be read. */
    suspend fun look(path: String): InkHere?
    fun metaOf(entry: SyncRemoteEntry): SyncFileMeta?
    /** False: something is there. */
    suspend fun writeNew(path: String, bytes: ByteArray): Boolean
    /** Takes the file away while it still is [sha256]. [keep]: into the trash of this device. False: it was changed since. */
    suspend fun takeAway(path: String, sha256: String, keep: Boolean): Boolean
    suspend fun save()
    fun log(text: String, word: String, path: String)
}

/**
 * Whose handwriting a delete of `X.famd` from another device takes (docs/FANOTE_FORMAT.md 11.6, "A delete of X.famd from another
 * device"), the same as `inkStaysWithPdf` and its helpers in the desktop's engine.ts. Older versions took the handwriting of
 * `X.pdf` along when they trashed, renamed or moved `X.md`, on every device.
 *
 * A pull tells it what was listed ([begin]) before the first file goes. The deletes of handwriting are decided last, when all
 * else of the pull is here ([last], [decide]); what was sent again before is looked at after them ([dropSentAgain]). [remember]
 * runs at each save of the state. Nothing is read for a pull that deletes no note, PDF or handwriting.
 */
internal class ArrivingInk(private val engine: InkAccess) {
    enum class Verdict { APPLY, WAIT, SEND_AGAIN, ASIDE }

    /** How long a delete waits for the one of the PDF. Tests shorten it. */
    @Volatile var waitMs = INK_DELETE_WAIT_MS

    private class PdfPair(val pdf: String, val content: String?)

    /** `X.famd` -> the PDF of its name at the last look, by its hash, and the handwriting that lay beside it. */
    private val pairs = HashMap<String, PdfPair>()
    /** The state [pairs] were learned from. */
    private var pairsOf: InkMemory? = null
    /** Handwriting whose PDF was changed or went away, until [lookAtPdfs] has read it from the disk. */
    private val parted = LinkedHashSet<String>()

    private var listed: List<SyncRemoteEntry> = emptyList()
    /** Files whose delete the running pull has listed, all of its pages and what earlier ones put off. */
    private var goes: Set<String> = emptySet()
    private class Live(val id: String, val revision: Long, val path: String, val sha256: String)
    private var live: Map<String, List<Live>>? = null
    /** Entry -> when its delete was first seen beside a PDF that stays. */
    private val seen = HashMap<String, Long>()

    private var disk: MutableSet<String>? = null
    private var names: Map<String, List<String>>? = null

    /** Conflict copies made since [begin]. */
    val copies = ArrayList<String>()

    private fun end(path: String): String = path.substringAfterLast('/').let { name -> name.lastIndexOf('.').let { if (it > 0) name.substring(it).lowercase() else "" } }
    private fun stem(path: String) = path.dropLast(end(path).length)
    /** Files of one name in one folder: neither capitals nor the two ways to write an umlaut tell them apart. */
    private fun key(path: String): String = path.substringBeforeLast('/', "").split('/').joinToString("/") { nameKey(it) } + "/" + nameKey(stem(path))

    private suspend fun here(path: String): Boolean = path in (disk ?: engine.scan().toMutableSet().also { disk = it })

    /** The files on this disk that share the name of [path] in its folder. */
    private suspend fun sameName(path: String): List<String> {
        here(path)
        val all = names ?: (engine.table.keys + disk!!).filter { end(it) in listOf(".md", ".markdown", PDF, FAMD) }.distinct().groupBy(::key).also { names = it }
        return all[key(path)].orEmpty().filter { it in disk!! }
    }

    /** Everything is listed and nothing has gone yet. */
    suspend fun begin(entries: List<SyncRemoteEntry>, pathOf: Map<String, String>) {
        listed = entries
        live = null
        copies.clear()
        goes = entries.filter { it.deleted }.mapNotNullTo(HashSet()) { pathOf[it.id] }
        look()
        lookAtPdfs()
        lookAtInk()
    }

    /** What the pull brings is here, also a copy or the new name of the same handwriting. */
    suspend fun last() {
        look()
        lookAtPdfs()
    }

    private fun look() { disk = null; names = null }

    /**
     * Handwriting belongs to the content it was made on, not to the name: where the PDF of the name went away or another one took its
     * place, [InkMemory.old] tells which one the handwriting lay beside. Asked at each save of the state and without a wait before it,
     * so that no saved state knows the new PDF, or none, and not the old one: an app that ends at any moment decides the same later.
     */
    fun remember() {
        val memory = engine.memory
        val files = engine.table
        val learning = pairsOf !== memory
        if (learning) { pairs.clear(); parted.clear(); pairsOf = memory }
        val pdfs = HashMap<String, String>()
        for ((path, base) in files) if (base.sha256.isNotEmpty() && path.endsWith(PDF, ignoreCase = true)) pdfs[path.dropLast(PDF.length) + FAMD] = base.sha256
        // One whose PDF is gone waits for its own delete, however long that takes.
        memory.old.entries.removeAll { (ink, old) -> engine.now() - old.at > OLD_INK_MS && (ink !in files || ink in pdfs) }
        // Sent again and not confirmed yet: the table has no hash of it, the note of the sending has.
        fun content(ink: String) = files[ink]?.let { base -> base.contentSha256.ifEmpty { base.sha256 } }.orEmpty().ifEmpty { memory.held[ink]?.content.orEmpty() }.ifEmpty { if (ink in files) null else pairs[ink]?.content }
        for ((ink, before) in pairs) {
            if (if (ink in pdfs) pdfs[ink] == before.pdf else ink !in files) continue
            // Changed here and deleted elsewhere, and the app started again since: its content is read from the disk ([lookAtPdfs]).
            // Until then the entry has none, which is the content of no file, and the state still says which PDF it was.
            val was = content(ink) ?: if (ink in files) "" else continue
            // Of several PDFs one after the other, the first is the one it was made on. An entry with other content is of a time before the
            // handwriting was changed (its PDF was only saved again then) and says nothing about it now. Strokes that are not sent
            // yet are only on the disk, also where the entry is from before them.
            if (memory.old[ink]?.content == was) { parted += ink; continue }
            val own = ink !in pdfs && key(ink).let { name -> pairs.keys.any { it != ink && it in pdfs && key(it) == name } }
            memory.old[ink] = OldInk(before.pdf, was, engine.now(), own)
            parted += ink
        }
        pairs.keys.removeAll { it !in pdfs && it !in files }
        for ((ink, pdf) in pdfs) content(ink).let { now -> if (pairs[ink]?.let { it.pdf == pdf && it.content == now } != true) pairs[ink] = PdfPair(pdf, now) }
        if (learning) for ((ink, old) in memory.old) if (old.content.isEmpty()) parted += ink
        memory.note.keys.removeAll { it !in files }
    }

    /** The same, and strokes that are not sent yet were drawn on the PDF before this one as well. */
    private suspend fun lookAtPdfs() {
        remember()
        val unread = ArrayList<String>()
        for (ink in parted.toList()) {
            parted -= ink
            val old = engine.memory.old[ink] ?: continue
            if (ink !in engine.table) continue
            val local = tried { engine.look(ink) }
            // Its content is not known at all: it is read as soon as that is possible.
            if (local == null) { if (old.content.isEmpty()) unread += ink; continue }
            engine.memory.old[ink] = old.copy(content = local.content)
        }
        parted += unread
    }

    /** Before the first file goes: what the whole list says about handwriting whose delete comes in another pull than that of its note or PDF. */
    private suspend fun lookAtInk() {
        val memory = engine.memory
        var learned = false
        for (gone in goes) {
            val kind = end(gone)
            if (kind !in listOf(".md", ".markdown", PDF)) continue
            for (ink in sameName(gone).filter { end(it) == FAMD }) {
                val held = memory.held[ink]
                if (kind == PDF && held == null) continue
                val local = tried { engine.look(ink) } ?: continue
                val pdf = pdfBeside(ink) ?: continue
                val owner = ownerOf(ink, local.bytes, pdf)
                if (kind != PDF) {
                    if (owner == FamdSide.NOTE && memory.note[ink] != local.sha256) { memory.note[ink] = local.sha256; learned = true }
                } else if (gone == pdf && owner == FamdSide.PDF && !held!!.due && held.content == local.content) {
                    memory.held[ink] = held.copy(due = true)
                    learned = true
                }
            }
        }
        // With the note or the PDF gone nobody could say it again, should the app end during this pull.
        if (learned) engine.save()
    }

    /** The PDF that `X.famd` may belong to: on this disk, or listed and not written yet. */
    private suspend fun pdfBeside(ink: String): String? =
        sameName(ink).firstOrNull { end(it) == PDF } ?: listedOf(ink, PDF).firstOrNull { it.path !in engine.table && it.path !in goes }?.path

    /** Whose `X.famd` is, by the rule of the app and the files that are here now. */
    private suspend fun ownerOf(ink: String, bytes: ByteArray, pdf: String?): FamdSide {
        val few = LinkedHashMap<String, ByteArray>()
        for (note in sameName(ink).filter { end(it) == ".md" || end(it) == ".markdown" }) few[note] = tried { engine.read(note) } ?: return FamdSide.UNCLEAR
        if (pdf == null && few.isEmpty()) return FamdSide.UNCLEAR
        few[ink] = bytes
        val present = pdf != null && here(pdf)
        if (present) few[pdf!!] = ByteArray(0)
        val answer = famdName(FewFiles(few), ink, if (present || pdf == null) emptyList() else listOf(pdf))!!.answer
        return answer.noteSide
    }

    /** What the pull lists under this name, by its path. */
    private fun listedOf(ink: String, kind: String): List<Live> {
        val all = live ?: listed.mapNotNull { entry ->
            val meta = if (entry.deleted) null else engine.metaOf(entry)
            if (meta == null || end(meta.path) !in listOf(PDF, FAMD, FANOTE_EXTENSION)) null else Live(entry.id, entry.revision, meta.path, meta.sha256)
        }.groupBy { if (end(it.path) == FANOTE_EXTENSION) FANOTE_EXTENSION else key(it.path) }.also { live = it }
        return if (kind == FANOTE_EXTENSION) all[FANOTE_EXTENSION].orEmpty() else all[key(ink)].orEmpty().filter { end(it.path) == kind }
    }

    /** Of these, what is not here yet. */
    private fun coming(ink: String, kind: String): List<Live> {
        val same = listedOf(ink, kind)
        if (same.isEmpty()) return same
        return same.filter { one -> (engine.table[one.path]?.takeIf { it.id == one.id }?.revision ?: -1) < one.revision }
    }

    private enum class Archive { NONE, INKED, BARE, COMING }

    /** The archives that may hold a loose note: `X.fanote` and the numbered `X (...).fanote` of its stem. */
    private fun archivesOf(ink: String): List<String> {
        val stem = stem(ink)
        fun replaces(path: String) = path == stem + FANOTE_EXTENSION || path.startsWith("$stem (") && path.endsWith(FANOTE_EXTENSION) && '/' !in path.substring(stem.length)
        return (engine.table.keys.filter(::replaces) + listedOf(ink, FANOTE_EXTENSION).map { it.path }.filter(::replaces)).distinct()
    }

    /**
     * Whether the PDF of this name was converted with its handwriting: an archive of a PDF has some. BARE: the device that converted
     * it had lost the handwriting before (an older version trashed the note with it). COMING: an archive cannot be looked at yet.
     */
    private suspend fun archiveOf(ink: String): Archive {
        var found = Archive.NONE
        for (path in archivesOf(ink)) {
            val holds = tried {
                if (path !in engine.table) null
                else openFanote(engine.read(path)).use { archive ->
                    if (archive.kind != FanoteKind.PDF) return@use false to false
                    true to (ENTRY_NOTE_FAMD in archive.names && famdHoldsSomething(archive.read(ENTRY_NOTE_FAMD)))
                }
            }
            when {
                holds == null -> found = Archive.COMING
                !holds.first -> Unit
                holds.second -> return Archive.INKED
                found == Archive.NONE -> found = Archive.BARE
            }
        }
        return found
    }

    /** Whether the PDF of the name is no longer the one this handwriting lay beside. */
    private suspend fun pdfReplaced(ink: String, content: String): Boolean {
        val old = engine.memory.old[ink] ?: return false
        if (old.content != content) return false
        val pdfs = sameName(ink).filter { end(it) == PDF }
        val pdf = pdfs.firstOrNull { stem(it) == stem(ink) } ?: pdfs.firstOrNull() ?: return false
        // A document of its own in the other spelling took nobody's place.
        if (old.own && stem(pdf) != stem(ink)) return false
        val sha256 = engine.table[pdf]?.sha256?.ifEmpty { null } ?: tried { sha256Hex(engine.read(pdf)) }
        return sha256 != null && sha256 != old.pdf
    }

    private enum class Respelled { SAME, OTHER, OWN }

    /**
     * The PDF of just this spelling is gone, and there is one in another spelling (`Plan` for `plan`, or the other Unicode form).
     * SAME: it was renamed only so. OTHER: another PDF. OWN: a document of its own that was here before. Null: none of it.
     */
    private suspend fun respelled(ink: String): Respelled? {
        val files = engine.table
        val stem = stem(ink)
        val pdfs = sameName(ink).filter { end(it) == PDF && it in files && it !in goes }
        if (pdfs.any { stem(it) == stem }) return null
        val hashes = pdfs.map { files.getValue(it).sha256 } + listedOf(ink, PDF).filter { stem(it.path) != stem }.map { it.sha256 }
        if (hashes.isEmpty()) return null
        val old = engine.memory.old[ink]
        // Not known any more, after a restart: the handwriting itself is compared then.
        val was = pairs[ink]?.pdf ?: old?.pdf
        if (was == null || was in hashes) return Respelled.SAME
        // Its own PDF is still to go: asked again with the next pull.
        if (files.keys.any { end(it) == PDF && stem(it) == stem }) return null
        return if (old?.own == true) Respelled.OWN else Respelled.OTHER
    }

    private suspend fun spellings(ink: String) = sameName(ink).filter { it != ink && end(it) == FAMD && it in engine.table }

    /** Whether the file of the other spelling, where it went along with its PDF, has all that this one has. Null: no other spelling, or not here yet ([comes]). */
    private suspend fun respelledHolds(ink: String, local: InkHere): Boolean? {
        val other = spellings(ink).firstOrNull() ?: return null
        val there = tried { engine.look(other) } ?: return null
        return there.content == local.content || famdHolds(there.bytes, local.bytes)
    }

    /** On a disk that takes both spellings for one name, both are one file: it is listed once. */
    private suspend fun isOneFile(ink: String): Boolean {
        sameName(ink)
        val others = names!![key(ink)].orEmpty().filter { it != ink && end(it) == FAMD && it in engine.table }
        if (others.isEmpty()) return false
        return others.any { !here(ink) || !here(it) }
    }

    /** The same handwriting is certainly kept in another file here: under the new name of its PDF, in an archive, or as a copy. */
    private suspend fun elsewhere(ink: String, content: String, anyArchive: Boolean = false): Boolean {
        // The side pages of a PDF lie in a folder of their own, also under its new name.
        val side = ink.startsWith(SIDE)
        for ((path, base) in engine.table) {
            if (path == ink || base.contentSha256.ifEmpty { base.sha256 } != content || end(path) != FAMD || path.startsWith(if (side) SIDE else ".fanotes/") != side) continue
            if (engine.takenHere(path) || path in goes) continue
            if (tried { engine.look(path) }?.content == content) return true
        }
        for (path in archivesOf(ink)) {
            if (path !in engine.table || path in goes || engine.takenHere(path)) continue
            val same = tried {
                openFanote(engine.read(path)).use { archive ->
                    (anyArchive || archive.kind == FanoteKind.PDF) && ENTRY_NOTE_FAMD in archive.names &&
                        identitySyncBytes(ENTRY_NOTE_FAMD, archive.read(ENTRY_NOTE_FAMD))?.let(::sha256Hex) == content
                }
            }
            if (same == true) return true
        }
        return false
    }

    /** What happens with the delete [entry] of the handwriting at [ink]. Everything else of the pull is here. */
    suspend fun decide(entry: SyncRemoteEntry, ink: String, local: InkHere): Verdict {
        val memory = engine.memory
        if (engine.takenHere(ink)) return Verdict.APPLY
        // Its PDF was renamed only in the spelling: this one goes where the other has all of it.
        val respelled = if (local.changed) null else respelled(ink)
        if (respelled == Respelled.SAME) {
            when (respelledHolds(ink, local)) {
                true -> return Verdict.APPLY
                false -> return Verdict.ASIDE
                null -> if (spellings(ink).isNotEmpty() || coming(ink, FAMD).any { it.path != ink }) return Verdict.WAIT
            }
        }
        if (coming(ink, PDF).isNotEmpty()) return Verdict.WAIT
        if (pdfReplaced(ink, local.content) || respelled == Respelled.OTHER) return if (memory.note[ink] == local.sha256) Verdict.APPLY else Verdict.ASIDE
        // Changed here, so it stays: the engine sends it again, as after any delete.
        if (local.changed) return Verdict.APPLY
        // Sent back from here once, deleted again, and kept as a copy: another device knows that it was not made on this PDF.
        if (memory.held[ink]?.content == local.content && elsewhere(ink, local.content)) return Verdict.APPLY
        val pdf = pdfBeside(ink)
        if (pdf != null && engine.takenHere(pdf)) return Verdict.APPLY
        val archive = archiveOf(ink)
        // Renamed, trashed or converted elsewhere: both deletes are in the list, whichever comes first.
        val pdfGoes = pdf == null || pdf in goes || respelled == Respelled.OWN
        if (pdfGoes && (archive == Archive.NONE || archive == Archive.INKED)) return Verdict.APPLY
        if (memory.note[ink] == local.sha256 || ownerOf(ink, local.bytes, pdf) == FamdSide.NOTE) return Verdict.APPLY
        if (archive == Archive.COMING) return Verdict.WAIT
        // Converted without it: nothing else has the handwriting.
        if (pdfGoes) return if (famdHoldsSomething(local.bytes)) Verdict.SEND_AGAIN else Verdict.APPLY
        val since = seen.getOrPut(entry.id) { engine.now() }
        // The archive of the PDF has the handwriting already: sent back, the old file would stand beside it everywhere.
        if (archive == Archive.INKED || engine.now() - since < waitMs) return Verdict.WAIT
        seen -= entry.id
        return Verdict.SEND_AGAIN
    }

    /**
     * Handwriting that has to leave its name: one conflict copy, unless there is nothing in it or it is kept elsewhere. Without the
     * page statistics of this device and named by its hash, so that every device makes the same file.
     */
    suspend fun setAside(ink: String, local: InkHere) {
        if (!famdHoldsSomething(local.bytes) || elsewhere(ink, local.content)) return
        val bytes = canonicalSyncBytes(ink, local.bytes)
        val hash = sha256Hex(bytes)
        for (name in listOf(hash.take(8), hash)) {
            val copy = "${stem(ink)} (Konflikt $name)$FAMD"
            engine.writeNew(copy, bytes)
            if (sha256Hex(engine.read(copy)) != hash) continue
            copies += copy
            engine.log("“$ink” belongs to another PDF than the one that has this name now. The handwriting is beside it as “$copy”.", "ink-aside", ink)
            return
        }
        throw java.io.IOException("The conflict copy of the handwriting could not be kept.")
    }

    /**
     * Takes [ink] off its name. A delete from elsewhere never ends handwriting for good on this device: what is not certainly kept in
     * another file here goes to the trash. False: it was changed since the look, so it is to be decided again.
     */
    suspend fun takeAway(ink: String, local: InkHere): Boolean {
        if (isOneFile(ink)) return true
        val keep = famdHoldsSomething(local.bytes) && copies.none { it.startsWith("${stem(ink)} (Konflikt ") } && !elsewhere(ink, local.content, anyArchive = true)
        if (!engine.takeAway(ink, local.sha256, keep)) return false
        disk?.remove(ink)
        return true
    }

    /**
     * An `X.famd` that was sent again because its PDF stayed, and the delete of the PDF came after all: the other device was
     * interrupted between the two. It goes too, here and on the server, unless it was changed since. [removed] hears of each.
     */
    suspend fun dropSentAgain(removed: suspend (String) -> Unit) {
        for (ink in engine.memory.held.keys.toList()) {
            try {
                if (drop(ink)) removed(ink)
            } catch (_: LocalVaultIoFailure) {
                putOff(ink)
            } catch (_: java.io.IOException) {
                putOff(ink)
            }
        }
    }

    /** [ink] cannot be read or taken away now: tried again with the next sync, and everything else goes on. Said once. */
    fun putOff(ink: String) {
        if (told.add(ink)) engine.log("“$ink” could not be taken away now. It is tried again later.", "ink-waits", ink)
    }

    private val told = HashSet<String>()

    private suspend fun drop(ink: String): Boolean {
        val held = engine.memory.held
        val (content, due) = held[ink] ?: return false
        val local = if (ink in engine.table) tried({ return false }) { engine.look(ink) } else null
        if (local == null || local.content != content) { held -= ink; return false }
        if (coming(ink, PDF).isNotEmpty()) return false
        val holds = if (respelled(ink) == Respelled.SAME) respelledHolds(ink, local) else null
        // Another PDF took the name after the handwriting was sent back: it does not stay on that one.
        val replaced = holds == null && (pdfReplaced(ink, content) || respelled(ink) == Respelled.OTHER)
        if (!due && !replaced && holds == null) return false
        if (engine.busy(ink)) return false
        // The PDF was brought back: the handwriting stays with it.
        if (!replaced && holds == null && pdfBeside(ink) != null) { held[ink] = SentAgain(content); return false }
        if (replaced || holds == false) setAside(ink, local)
        when (if (replaced || holds != null) Archive.NONE else archiveOf(ink)) {
            Archive.COMING -> return false
            Archive.BARE -> { held -= ink; return false }
            else -> Unit
        }
        if (!takeAway(ink, local)) return false
        held -= ink
        return true
    }

    private inline fun <T> tried(orElse: () -> T? = { null }, block: () -> T?): T? = try {
        block()
    } catch (error: kotlinx.coroutines.CancellationException) {
        throw error
    } catch (_: Exception) {
        orElse()
    }
}

/** The files of one name as a folder of their own, for a question that only reads. */
private class FewFiles(private val files: Map<String, ByteArray>) : VaultIo {
    private val entries get() = files.map { VaultEntry(it.key, false, it.value.size.toLong(), 0L) }
    override fun read(path: String) = files[path]
    override fun exists(path: String) = path in files
    override fun size(path: String) = files[path]?.size?.toLong() ?: 0L
    override fun mtime(path: String) = 0L
    override fun list(directory: String) = entries
    override fun walkFiles() = entries
    override fun write(path: String, bytes: ByteArray) = throw UnsupportedOperationException()
    override fun delete(path: String) = throw UnsupportedOperationException()
    override fun move(from: String, to: String) = throw UnsupportedOperationException()
    override fun mkdir(path: String) = throw UnsupportedOperationException()
}
