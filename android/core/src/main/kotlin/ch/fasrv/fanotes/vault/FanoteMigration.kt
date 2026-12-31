package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.inkHasMarks
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteEntryData
import ch.fasrv.fanotes.fanote.FanoteEntryRecord
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteStreamInput
import ch.fasrv.fanotes.fanote.fanoteContentHash
import ch.fasrv.fanotes.fanote.isStoredByName
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.openFanoteFile
import ch.fasrv.fanotes.fanote.writeFanoteTo
import ch.fasrv.fanotes.ink.pdfFrameMarker
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.sync.ManagedKind
import ch.fasrv.fanotes.sync.managedKindOfPath
import ch.fasrv.fanotes.sync.uniteManagedLists
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/*
 * Conversion of a vault's legacy notes into `.fanote` archives (FANOTE_FORMAT.md section 11) and back. Every step is
 * recorded in a local journal, so a killed conversion resumes where it stopped; every legacy file is backed up before
 * it is removed; the same vault converts to the same bytes again (idempotent); "convert back" restores the backup of
 * notes unchanged since, and writes the legacy family of notes edited since.
 */

const val FANOTE_MIGRATION_JOURNAL = ".fanotes/fanote-migration.json"
const val FANOTE_LEGACY_BACKUP_DIR = ".fanotes/legacy-backup"

/** Notes per journal write (11.3 step 3) and per sync batch (step 6). */
const val MIGRATION_JOURNAL_EVERY = 20
const val MIGRATION_SYNC_EVERY = 50
/** Passes after the first that try notes again which were open in an editor (desktop parity: BUSY_RETRIES). */
const val MIGRATION_BUSY_RETRIES = 3
/** A note saved more recently than this waits for a later pass (desktop parity: NOTE_BUSY_MS). */
const val MIGRATION_QUIET_MS = 15_000L
private val HIDDEN_COMMENT = Regex("""<!--\s*fanotes-[\s\S]*?-->""")
private val LINE_END = Regex("\r?\n")

/** What JavaScript's `\s` and `trim` take for a space: the desktop counts the same lines (Java's `\s` is ASCII only). */
private const val JS_SPACES = "\t\n\u000B\u000C\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF"
private val LIST_MARKER = Regex("^(?:[-*+]|\\d+[.)])(?:[$JS_SPACES]+|$)(?:\\[[ xX]](?:[$JS_SPACES]+|$))?")
private val LETTER_OR_NUMBER = Regex("[\\p{L}\\p{N}]")

/** The lines of [text] as they are compared: trimmed. */
private fun trimmedLines(text: String): List<String> = text.split(LINE_END).map { line -> line.trim { it in JS_SPACES } }

/**
 * The lines of [text] that say something about which note it is (rule 1): with a letter or a number, beside a list marker
 * and its box. Empty boxes, rules and bare markers are in every other note too.
 */
internal fun linesThatCount(text: String): List<String> = trimmedLines(text).filter { LETTER_OR_NUMBER.containsMatchIn(LIST_MARKER.replaceFirst(it, "")) }

/** How often one note is written again because it changed under the conversion, before it waits for a later pass. */
private const val MIGRATION_REWRITES = 4

enum class MigrationItemState { PLANNED, WRITTEN, VERIFIED, REMOVED, FAILED, REVERTED }

data class MigrationItem(
    /** Legacy file -> SHA-256 when planned; a change re-plans the note. */
    val legacy: Map<String, String>,
    val main: String,
    val kind: String,
    val target: String,
    val state: MigrationItemState,
    /**
     * contentHash of the written archive (convert back tells unchanged from edited by it). On a PLANNED note: the
     * archive at [target] this conversion wrote before the note changed again; it is replaced while it still is that.
     */
    val contentHash: String? = null,
    /** Files that were moved into the archive and are removed afterwards (assets are copied and stay). */
    val moved: List<String> = emptyList(),
    val error: String? = null,
    /** "Convert back" writes the note under this other name, because its own is taken. Written before the first file. */
    val revertTo: String? = null,
    /** Files of the note whose place holds other bytes by now: the planned ones are only at these backup paths. */
    val fromBackup: Map<String, String> = emptyMap(),
    /** Where such a file is in the vault again after the note was given up: at its place, or under a name of its own. */
    val back: Map<String, String> = emptyMap(),
    /** The name such a file is about to be written under, listed before it is there: after a kill that copy is known. */
    val giving: Map<String, String> = emptyMap(),
)

private const val EARLIER_JOURNAL_NAME = "fanote-migration.json"

/** The names for what cannot go back to its place, as the desktop gives them: handwriting and side pages. */
private const val OWN_PAGE = "Handschrift"
private const val OWN_SIDE = "andere Fassung"

/** The [MigrationItem.contentHash] of an archive somebody edited before the journal knew it: it is never this conversion's to replace. */
private const val EDITED_SINCE = "edited"

data class MigrationJournal(
    val id: String,
    val startedAt: String,
    val device: String,
    val items: List<MigrationItem>,
    val finishedAt: String? = null,
    val reverted: Boolean = false,
    /** Planned by a version that removes a note itself first and its `.famd` last; an older one took a PDF's `.famd` first. */
    val famdLast: Boolean = false,
) {
    fun toJson(): String {
        val root = JsonValue.Obj()
        root.put("v", jsonNumber(1.0))
        root.put("id", jsonString(id))
        root.put("startedAt", jsonString(startedAt))
        root.put("device", jsonString(device))
        root.put("finishedAt", finishedAt?.let { jsonString(it) } ?: JsonValue.Null)
        root.put("reverted", JsonValue.Bool(reverted))
        if (famdLast) root.put("famdLast", JsonValue.Bool(true))
        root.put("items", JsonValue.Arr(items.map { item ->
            JsonValue.Obj().apply {
                put("legacy", JsonValue.Obj(LinkedHashMap(item.legacy.toSortedMap().mapValues { jsonString(it.value) })))
                put("main", jsonString(item.main))
                put("kind", jsonString(item.kind))
                put("target", jsonString(item.target))
                put("state", jsonString(item.state.name.lowercase()))
                put("contentHash", item.contentHash?.let { jsonString(it) } ?: JsonValue.Null)
                put("moved", JsonValue.Arr(item.moved.map { jsonString(it) }.toMutableList()))
                put("error", item.error?.let { jsonString(it) } ?: JsonValue.Null)
                item.revertTo?.let { put("revertTo", jsonString(it)) }
                if (item.fromBackup.isNotEmpty()) put("fromBackup", JsonValue.Obj(LinkedHashMap(item.fromBackup.mapValues { jsonString(it.value) })))
                if (item.back.isNotEmpty()) put("back", JsonValue.Obj(LinkedHashMap(item.back.mapValues { jsonString(it.value) })))
                if (item.giving.isNotEmpty()) put("giving", JsonValue.Obj(LinkedHashMap(item.giving.mapValues { jsonString(it.value) })))
            }
        }.toMutableList()))
        return root.stringify()
    }

    companion object {
        fun parse(text: String): MigrationJournal {
            val root = parseJson(text) as JsonValue.Obj
            val items = root.array("items")?.items.orEmpty().map { raw ->
                val obj = raw as JsonValue.Obj
                MigrationItem(
                    legacy = obj.obj("legacy")?.fields?.mapValues { (it.value as JsonValue.Str).value }.orEmpty(),
                    main = obj.string("main")!!,
                    kind = obj.string("kind")!!,
                    target = obj.string("target")!!,
                    state = MigrationItemState.valueOf(obj.string("state")!!.uppercase()),
                    contentHash = obj.string("contentHash"),
                    moved = obj.array("moved")?.items.orEmpty().map { (it as JsonValue.Str).value },
                    error = obj.string("error"),
                    revertTo = obj.string("revertTo"),
                    fromBackup = obj.obj("fromBackup")?.fields?.mapValues { (it.value as JsonValue.Str).value }.orEmpty(),
                    back = obj.obj("back")?.fields?.mapValues { (it.value as JsonValue.Str).value }.orEmpty(),
                    giving = obj.obj("giving")?.fields?.mapValues { (it.value as JsonValue.Str).value }.orEmpty(),
                )
            }
            return MigrationJournal(
                id = root.string("id")!!,
                startedAt = root.string("startedAt")!!,
                device = root.string("device").orEmpty(),
                items = items,
                finishedAt = root.string("finishedAt"),
                reverted = root.bool("reverted") ?: false,
                famdLast = root.bool("famdLast") ?: false,
            )
        }
    }
}

/** The server lease of the leader device (11.2); null for a vault without a sync account. */
interface FanoteLease {
    /**
     * Reports [done] of [total] notes and renews the lease; false when it was lost (another device took over): the
     * conversion stops.
     */
    fun renew(done: Int, total: Int): Boolean
}

data class MigrationReport(
    val converted: Int,
    /** Notes left for a later run because they were open in an editor the whole time. */
    val skipped: Int,
    val failed: List<Pair<String, String>>,
    val finished: Boolean,
    val aliases: Map<String, String>,
    /** Nothing was converted because the list of old note names cannot be read; no later run gets further by itself. */
    val aliasListUnreadable: Boolean = false,
)

data class RevertReport(
    val restored: Int,
    val rewritten: Int,
    val failed: List<Pair<String, String>>,
    /** Notes that came back under another name, since theirs is taken: old main file -> where it is now. */
    val renamed: Map<String, String> = emptyMap(),
)

private val NOTE_EXTENSIONS = setOf(".md", ".markdown", ".famd", ".pdf")

/** The folder where the desktop keeps notes other FaNotes users shared (never synced, never converted in v1). */
const val SHARED_INBOX_FOLDER = "Mit mir geteilt"

/**
 * What a conversion or its undo did to the vault's files, for the sync (FANOTE-REVIEW-1 blocker 1): a removed legacy
 * file is a delete of the conversion (sent only once its archive is on the server), a removed archive is a delete
 * like the user's, a file written back is no longer one to delete. Called before the file is removed.
 */
interface MigrationSyncHooks {
    fun legacyRemoved(legacy: String, archive: String) {}
    /** After [legacyRemoved], once the file is really gone. */
    fun legacyGone(legacy: String, archive: String) {}
    fun archiveRemoved(archive: String) {}
    fun legacyRestored(legacy: String) {}
}

/** Paths never converted: app data folders, stories (their own format), dot folders, notes shared with this user. */
fun isMigrationCandidate(path: String): Boolean {
    val segments = path.split('/')
    if (segments.any { it.startsWith(".") }) return false
    // Shares stay legacy in v1 (lead decision of FANOTE-REVIEW-1).
    if (segments.size > 1 && segments.first() == SHARED_INBOX_FOLDER) return false
    if (segments.dropLast(1).any { it.endsWith(".story", ignoreCase = true) }) return false
    return extensionOf(path) in NOTE_EXTENSIONS
}

/**
 * Converts a vault. [workDir] is local app storage for temp archives (never in the vault). [lease] is renewed between
 * batches; [afterBatch] lets the app run a sync cycle every [MIGRATION_SYNC_EVERY] notes.
 */
class FanoteMigration(
    private val io: VaultIo,
    private val workDir: File,
    private val generator: FanoteGenerator,
    private val deviceName: () -> String = { "Android" },
    private val now: () -> Long = System::currentTimeMillis,
    private val renderPreview: ((VaultIo, String) -> ByteArray?)? = null,
    private val lease: FanoteLease? = null,
    private val afterBatch: () -> Unit = {},
    /** Tells the sync what the conversion removed and wrote back. */
    private val hooks: MigrationSyncHooks = object : MigrationSyncHooks {},
    /** Folders (vault paths) never converted, such as the roots of shares (lead decision: shares stay legacy in v1). */
    private val excludedRoots: () -> Collection<String> = { emptyList() },
    /**
     * Vault paths open in an editor right now. Such a note is left alone and tried again after [busyWaitMs] (up to
     * [MIGRATION_BUSY_RETRIES] times, then the next run): converted under the editor, its next save would find its
     * files gone and become a conflict copy.
     */
    private val inUse: (String) -> Boolean = { false },
    private val busyWaitMs: Long = 10_000,
    /** A note whose files changed less than this ago waits like one that is open (the apps pass [MIGRATION_QUIET_MS]). */
    private val quietMs: Long = 0,
    /** Shared with everything that opens, moves or changes notes: [inUse] is asked and the note taken in one step. */
    private val gate: NoteGate = NoteGate(),
    /**
     * Runs a read and rewrite of an existing archive (its path) so that no save of an app comes between. The apps close
     * its working copy first.
     */
    private val exclusive: (String, () -> Unit) -> Unit = { _, action -> action() },
    /** The app's ordinary rename (path, new name), for a note that has the name of a list (see [clearListName]). */
    private val rename: (String, String) -> Unit = { path, name -> NoteStore(io, deviceName = deviceName).rename(path, name) },
    /** Vault paths that are on their way here: the notes of their name wait (11.3 step 1). */
    private val awaited: () -> Collection<String> = { emptyList() },
    /** Test seam: called after each item state change; throwing simulates a kill at that point. */
    internal var checkpoint: (MigrationItem) -> Unit = {},
) {
    /**
     * The journal of the conversion to run: the unfinished one (a resume), else a new plan, written before any note
     * is touched. The leader reports its size to the server before the first archive is written.
     */
    fun prepare(): MigrationJournal {
        lost.clear()
        unclear.clear()
        // Before anything is read or planned: what would go into another document of the name moves on.
        val movedOn = leaveStrangers()
        earlierNotes = null
        return listForRun().also { unplanned.putAll(movedOn) }
    }

    private fun listForRun(): MigrationJournal {
        val last = journalForSure()?.takeIf { !it.reverted }
        if (last != null && last.finishedAt == null) return withoutUndone(last)
        if (last != null && last.items.any(::isBegun)) return goOn(last)
        val items = plan()
        val journal = MigrationJournal(
            id = isoMillis(now()).replace(Regex("[^0-9]"), "").take(14) + "-" + java.util.UUID.randomUUID().toString().take(8),
            startedAt = isoMillis(now()),
            device = deviceName(),
            items = items,
            famdLast = true,
        )
        // Nothing to convert: nothing is written (a converted vault is checked at every start).
        if (items.isEmpty()) return journal.copy(finishedAt = journal.startedAt)
        // A later run (stragglers) keeps the earlier journal beside its backup, so "convert back" still finds it.
        last?.let { earlier -> io.write(earlierJournalPath(earlier.id), earlier.toJson().encodeToByteArray()) }
        writeJournal(journal)
        return journal
    }

    /**
     * "Convert back" stopped at a note, and the list goes on: the notes it did put back have no archive any more. They are
     * planned anew, else their files would go because some other archive has taken their name.
     */
    private fun withoutUndone(last: MigrationJournal): MigrationJournal {
        val rest = last.items.filter { it.state != MigrationItemState.REVERTED }
        return if (rest.size == last.items.size) last else last.copy(items = rest + plan(rest)).also(::writeJournal)
    }

    /** Its archive is written (or being replaced) and its old files are not gone: only its own journal knows that. */
    private fun isBegun(item: MigrationItem) = when (item.state) {
        MigrationItemState.WRITTEN, MigrationItemState.VERIFIED -> true
        MigrationItemState.PLANNED -> item.contentHash != null || item.error != null
        else -> false
    }

    /**
     * A run that ended while a begun note gave no answer: it goes on with that note, and takes the notes made since with
     * it. One of those whose backup would replace the backup of a note converted before waits until the run is over.
     */
    private fun goOn(last: MigrationJournal): MigrationJournal {
        val begun = last.items.filter(::isBegun)
        // A note given up stays listed while what lies at its old place has still to move.
        val items = last.items.filter {
            it.state != MigrationItemState.REVERTED && (it.state != MigrationItemState.FAILED || strays(last.id, it).isNotEmpty())
        }.map { if (it.state == MigrationItemState.FAILED) it else it.copy(error = null) }
        val backedUp = HashMap<String, MutableSet<String>>()
        for (item in items.filter { it.state != MigrationItemState.FAILED }) for (file in item.moved) item.legacy[file]?.let { backedUp.getOrPut(file) { HashSet() }.add(it) }
        val (new, waiting) = plan(begun).partition { item -> item.moved.all { backedUp[it]?.contains(item.legacy[it]) != false } }
        for (item in waiting) unplanned[item.main] = "${item.main} waits for ${begun.first().main}"
        unplanned.keys.removeAll(items.filter { it.state != MigrationItemState.REMOVED }.map { it.main }.toSet())
        return last.copy(items = items + new, finishedAt = null).also(::writeJournal)
    }

    private fun earlierJournalPath(id: String) = "$FANOTE_LEGACY_BACKUP_DIR/$id/$EARLIER_JOURNAL_NAME"

    /**
     * Journals of earlier runs that were not converted back, newest first. One that cannot be read is told to [unread] (its
     * path and why), and the others count.
     */
    private fun earlierJournals(currentId: String?, unread: (String, String) -> Unit): List<MigrationJournal> {
        fun <T> orTell(path: String, read: () -> T?): T? = try {
            read()
        } catch (error: NoAnswer) {
            unread(path, error.message.orEmpty())
            null
        }
        val folders = orTell(FANOTE_LEGACY_BACKUP_DIR) { look(FANOTE_LEGACY_BACKUP_DIR) { io.list(FANOTE_LEGACY_BACKUP_DIR) } }.orEmpty()
        return folders.filter { it.directory && it.path.substringAfterLast('/') != currentId }.mapNotNull { dir ->
            val path = "${dir.path}/$EARLIER_JOURNAL_NAME"
            orTell(path) {
                val raw = look(path) { io.read(path) }
                if (raw == null && look(path) { io.list(dir.path) }.any { it.path == path }) throw NoAnswer(path)
                val journal = raw?.let { runCatching { MigrationJournal.parse(it.decodeToString()) }.getOrNull() }
                if (raw != null && journal == null) unread(path, "$path is damaged")
                journal
            }
        }.filter { !it.reverted }.sortedByDescending { it.startedAt }
    }

    fun readJournal(): MigrationJournal? =
        io.read(FANOTE_MIGRATION_JOURNAL)?.decodeToString()?.let { runCatching { MigrationJournal.parse(it) }.getOrNull() }

    /** [readJournal] for a run: a list that is there but gives no answer is never replaced by a new one. */
    private fun journalForSure(): MigrationJournal? {
        fun parsed(raw: ByteArray) = runCatching { MigrationJournal.parse(raw.decodeToString()) }.getOrNull()
        val raw = look(FANOTE_MIGRATION_JOURNAL) { io.read(FANOTE_MIGRATION_JOURNAL) }
        if (raw == null) {
            val listed = look(FANOTE_MIGRATION_JOURNAL) { io.list(FANOTE_MIGRATION_JOURNAL.substringBeforeLast('/')) }.any { it.path == FANOTE_MIGRATION_JOURNAL }
            if (listed || exists(FANOTE_MIGRATION_JOURNAL)) throw NoAnswer(FANOTE_MIGRATION_JOURNAL)
            return null
        }
        parsed(raw)?.let { return it }
        // Read twice the same: it is damaged, not half read. It is kept beside the backups.
        if (!raw.contentEquals(look(FANOTE_MIGRATION_JOURNAL) { io.read(FANOTE_MIGRATION_JOURNAL) })) throw NoAnswer(FANOTE_MIGRATION_JOURNAL)
        io.write("$FANOTE_LEGACY_BACKUP_DIR/unreadable-$EARLIER_JOURNAL_NAME", raw)
        return null
    }

    private fun writeJournal(journal: MigrationJournal) {
        io.write(FANOTE_MIGRATION_JOURNAL, journal.toJson().encodeToByteArray())
    }

    private fun sha(path: String): String? = io.openInput(path)?.use { streamSha256(it).first }

    /**
     * A look that fails says nothing, so nothing is decided from it: not that a file is gone, not whose handwriting this
     * is, not that a name is free (the rule of FANOTE_FORMAT.md 11.6). The note waits then ([NoAnswer]).
     */
    private fun <T> look(path: String, read: () -> T): T = try {
        read()
    } catch (error: Exception) {
        if (error is NoAnswer || error is MigrationKilled) throw error
        throw NoAnswer(path, error)
    }

    private fun exists(path: String): Boolean = look(path) { io.exists(path) }

    /** The journal the run works from: a vault that does not show it does not show what it holds. */
    private var ownJournal = FANOTE_MIGRATION_JOURNAL

    /**
     * Whether [path], which was there before, is really gone: its name and the list of its folder both lack it, in a vault
     * that still shows the journal of this run. When they do not agree, nobody knows.
     */
    private fun isGone(path: String): Boolean {
        if (exists(path)) return false
        if (look(path) { io.list(path.substringBeforeLast('/', "")) }.any { it.path == path } || !exists(ownJournal)) throw NoAnswer(path)
        return true
    }

    /** SHA-256 of a file; null only when it is really gone. */
    private fun hashOf(path: String): String? = look(path) { sha(path) } ?: if (isGone(path)) null else throw NoAnswer(path)

    /** What [read] finds in the archive at [path]; null when there is none, or none that can be opened. */
    private fun <T : Any> ofArchive(path: String, read: (ch.fasrv.fanotes.fanote.FanoteArchive) -> T): T? {
        runCatching { openVaultFanote(io, path)?.use(read) }.getOrNull()?.let { return it }
        // Only a file that was read to its end is a damaged archive: a copy of it says so, whatever the storage does.
        workDir.mkdirs()
        val copy = File(workDir, "migration-${java.util.UUID.randomUUID()}.tmp")
        try {
            val input = look(path) { io.openInput(path) } ?: if (isGone(path)) return null else throw NoAnswer(path)
            look(path) { input.use { from -> FileOutputStream(copy).use { from.copyTo(it) } } }
            return runCatching { openFanoteFile(copy).use(read) }.getOrNull()
        } finally {
            copy.delete()
        }
    }

    /**
     * The picture folder as it was listed last. It holds the pictures of every note, and a chosen folder (SAF) is slow
     * to list, so it is listed for the plan and then only for a note that shows pictures or was edited (see [current]).
     */
    private var pictures: Map<String, List<String>>? = null

    /** Counts the listings that found a file the one before did not have. */
    private var picturesArrived = 0

    /** Notes whose texts were read, with the [picturesArrived] of then and the files found: while all stay the same there is nothing new in them. */
    private val readWith = HashMap<String, Pair<Int, Set<String>>>()

    /** Notes that name a worksheet without a file. */
    private val withoutPicture = HashSet<String>()

    private fun knownPictures(): Map<String, List<String>> = pictures ?: listPictures()

    private fun listPictures(): Map<String, List<String>> {
        val before = pictures
        val now = look(WORKSHEETS_DIR) { worksheetIndex(io) }
        if (before != null && now.any { (id, files) -> before[id]?.containsAll(files) != true }) picturesArrived += 1
        pictures = now
        return now
    }

    private fun isListed(picture: String) = pictures?.get(picture.removePrefix(WORKSHEETS_DIR).substringBefore('.'))?.contains(picture) == true

    /** [file] is there, but the look before did not find it. The pictures are listed again for the next one. */
    private fun noAnswerFrom(file: String): Nothing {
        listPictures()
        throw NoAnswer(file)
    }

    private fun readFamily(main: String, index: Map<String, List<String>>, famdOwner: Boolean): LegacyFamily {
        val family = look(main) { legacyFamilyFor(io, main, index, famdOwner) }
        family.unread.firstOrNull { !isGone(it) }?.let { throw NoAnswer(it) }
        if (family.inkMissing) readWith.remove(main) else readWith[main] = picturesArrived to family.files().toSet()
        if (family.picturesMissing) withoutPicture.add(main) else withoutPicture.remove(main)
        return family
    }

    /** Notes the plan left out because the storage did not answer, and why: the run reports them. */
    private val unplanned = LinkedHashMap<String, String>()

    /** Notes of this run whose name became unclear (11.3) after the plan. */
    private val unclear = LinkedHashSet<String>()

    /** Files that are in neither the vault nor the backup any more -> what the run says about them. */
    private val lost = LinkedHashMap<String, String>()

    /** In doubt a stroke stays. One that is in no file any more cannot: the note goes on without it, and the run names it. */
    private fun reportLost(item: MigrationItem, file: String) {
        lost[file] = "$file as ${item.main} had it is in neither the vault nor the backup any more: the note goes on without it."
    }

    /** Loose text or handwriting the plan found byte for byte in the archive of its name: it goes, it is no second note. */
    private val alreadyHeld = ArrayList<MigrationItem>()

    /** `Hausaufgaben.md` or `Kalender.md` beside the archive of its name, where one list can take in the other. */
    private val besideArchive = ArrayList<MigrationItem>()

    /** Groups the vault's legacy files into families and picks a free `.fanote` name for each (11.3 step 2). */
    fun plan(): List<MigrationItem> = plan(emptyList())

    /** The plan without the files and names of the notes in [begun]. */
    private fun plan(begun: List<MigrationItem>): List<MigrationItem> {
        unplanned.clear()
        lists = null
        alreadyHeld.clear()
        besideArchive.clear()
        val excluded = excludedRoots().map { it.trim('/') }.filter { it.isNotEmpty() }
        var listed = io.walkFiles().mapTo(HashSet()) { it.path }
        var again = io.walkFiles().mapTo(HashSet()) { it.path }
        if (listed != again) { listed = again; again = io.walkFiles().mapTo(HashSet()) { it.path } }
        val files = listed.filter(::isMigrationCandidate)
            .filter { path -> excluded.none { root -> path == root || path.startsWith("$root/") } }
        val taken = (listed + again).mapTo(HashSet()) { it.lowercase() }
        // One listing can lack a file, and without the PDF beside it handwriting looks like that of the text. A name on
        // which two listings do not agree waits for the next run.
        val unsure = (listed - again + (again - listed)).mapTo(HashSet(), ::planKey)
        val index = listPictures()
        val byStem = LinkedHashMap<String, MutableList<String>>()
        for (file in files.sorted()) byStem.getOrPut(planKey(file)) { ArrayList() }.add(file)
        val coming = awaited().mapTo(HashSet(), ::planKey)
        val items = ArrayList<MigrationItem>()
        val claimed = begun.mapTo(HashSet()) { it.target.lowercase() }
        val stemsBegun = begun.associate { planKey(it.main) to it.main }
        // A file in the place of one that was converted already is a new note.
        val filesBegun = begun.filter { it.state != MigrationItemState.REMOVED }.flatMapTo(HashSet()) { it.legacy.keys }
        fun freeTarget(main: String, kind: FanoteKind): String {
            val stemPath = main.substringBeforeLast('.')
            if (isOtherAtListName(main)) {
                return labelledArchive(main, kind) { it.lowercase() in taken || it.lowercase() in claimed }.also { claimed.add(it.lowercase()) }
            }
            var candidate = "$stemPath$FANOTE_EXTENSION"
            var number = 2
            while (candidate.lowercase() in taken || candidate.lowercase() in claimed) {
                candidate = "$stemPath ($number)$FANOTE_EXTENSION"
                number += 1
            }
            claimed.add(candidate.lowercase())
            return candidate
        }
        // Where the storage tells `Skript` from `skript` and holds two of a kind, each keeps its own files.
        val groups = byStem.values.flatMap { all ->
            if (holdsTwoOfAKind(all)) all.groupBy { it.substringBeforeLast('.') }.values else listOf(all)
        }
        // What the notes take from the backup again. A copy of that is no page of its own while nobody changed it.
        val takenAgain = HashMap<String, MigrationItem>()
        val copies = HashSet<String>()
        val unknown = HashSet<String>()
        // Names whose old handwriting could not move just now -> the note that had it.
        val blocked = HashMap<String, String>()
        // Lists that gave no answer: handwriting of any name may be an earlier note's there.
        val silent = ArrayList<String>()
        for ((main, given) in givenBack(silent)) {
            try {
                if (main.lowercase() !in taken) {
                    if (strays(given.migrationId, given.item).isNotEmpty()) blocked[planKey(main)] = main
                    continue
                }
                val own = ownAgain(given)
                if (own == null) {
                    if (strays(given.migrationId, given.item).isNotEmpty()) blocked[planKey(main)] = main
                    reportStranger(given)
                    continue
                }
                takenAgain[main] = own
                for ((file, place) in own.back) if (place != file && hashOf(place) == own.legacy[file]) copies.add(place)
            } catch (_: NoAnswer) {
                // Not known now: the copy waits like its note.
                unknown.add(main)
                copies.addAll(given.item.back.values + given.item.giving.values)
            }
        }
        for (group in groups.map { group -> group.filterNot { it in copies } }.filter { it.isNotEmpty() }) {
            val md = group.firstOrNull { it.endsWith(".md", true) }
            val markdown = group.firstOrNull { it.endsWith(".markdown", true) }
            val pdf = group.firstOrNull { it.endsWith(".pdf", true) }
            val famd = group.firstOrNull { it.endsWith(FAMD_EXTENSION, true) }
            val prose = listOfNotNull(md, markdown)
            val name = planKey(group.first())
            val first = stemsBegun[name]
            if (first != null) {
                for (main in prose + listOfNotNull(pdf)) if (main !in filesBegun) unplanned[main] = "$main waits for $first"
                continue
            }
            if (name in unsure) { unplanned[group.first()] = "${group.first()} was not in every listing"; continue }
            if (silent.isNotEmpty() && (famd != null || pdf != null && exists(pdfSidePagesPath(pdf)))) {
                unplanned[group.first()] = "${group.first()} waits: ${silent.first()} cannot be read right now"
                continue
            }
            if (name in blocked) { unplanned[group.first()] = "${group.first()} waits: handwriting an earlier ${blocked[name]} had is still at its old place"; continue }
            val before = items.size
            try {
                val mains = ArrayList<Pair<String, Boolean>>()
                // Where a PDF and a text note share the name, 11.3 says whose the .famd is. In doubt nothing of the name is converted.
                val typed = taken.any { it.endsWith(FANOTE_EXTENSION) && planKey(it) == name }
                val mayShare = name in coming && (prose.isNotEmpty() || typed || pdf != null) || (prose.isNotEmpty() || typed) && (famd != null || pdf != null)
                val shared = if (mayShare) look(group.first()) { famdName(io, famd ?: pdf ?: prose.first(), awaited(), onlyAsked = true) } else null
                if (shared?.answer?.unreadable == true) throw NoAnswer(shared.famd ?: group.first())
                // This look must show the files the plan's listing showed: a file that one of the two lacks is not judged.
                if (mayShare && (if (shared == null) pdf != null && prose.isNotEmpty()
                        else (famd == null) != (shared.famd == null) || (pdf == null) != (shared.pdf == null) || prose.any { it !in shared.texts })
                ) throw NoAnswer(famd ?: group.first())
                // Spelled apart (capitals, the two ways to write an umlaut), the .famd is not found beside its note on every storage.
                val apart = shared != null && famd != null && (prose + listOfNotNull(pdf)).any { it.substringBeforeLast('.') != famd.substringBeforeLast('.') }
                // What is left of a converted note, or waits for one, is no question between the files here.
                val settled = famd != null && shared?.awaited != true && (staysLoose(prose, famd) || famdOwner(prose, pdf, famd) == famd)
                if (apart || shared?.waits == true && !settled) {
                    for (main in prose + listOfNotNull(pdf)) unplanned[main] = unclearName(main)
                    continue
                }
                val famdOwner = famd?.let { file ->
                    if (shared == null || settled) famdOwner(prose, pdf, file)
                    // A converted note of the name may have it: then it stays where it is.
                    else ruledOwner(shared)?.let { owner -> (prose + listOfNotNull(pdf)).firstOrNull { nameKey(it) == nameKey(owner) } }
                }
                if (famd != null && famdOwner == null) {
                    if (staysLoose(prose, famd)) unplanned[famd] = staysLooseBecause(famd)
                    else if (pdf == null && madeOnPdf(famd)) unplanned[famd] = "$famd was made on a PDF that is not here: it stays as it is until the PDF comes."
                }
                // The note that owns the .famd keeps the plain name; the other one is numbered.
                for (main in (prose + listOfNotNull(pdf)).sortedBy { if (it == famdOwner) 0 else 1 }) mains.add(main to (main == famdOwner))
                if (famdOwner == famd && famd != null) mains.add(famd to true)
                for ((main, ownsFamd) in mains) {
                    if (main in unknown) throw NoAnswer(main)
                    val own = takenAgain[main]
                    val family = readFamily(main, index, famdOwner = ownsFamd && own?.fromBackup?.keys.orEmpty().none { it.endsWith(FAMD_EXTENSION, true) && !it.startsWith(".fanotes/") })
                    if (familyEntryProblem(family) != null) continue
                    val legacy = LinkedHashMap<String, String>()
                    for (file in family.files()) legacy[file] = hashOf(file) ?: throw NoAnswer(file)
                    val held = heldAlready(family, legacy, taken)
                    if (held != null) { alreadyHeld.add(held); continue }
                    // The apps read only the archive of the name. A numbered copy of the list would never be seen again.
                    val twin = fanoteTwinOf(main)
                    if (managedKindOfPath(main) != null && exists(twin)) {
                        val item = MigrationItem(
                            legacy = legacy, main = main, kind = family.kind.id, target = twin,
                            state = MigrationItemState.PLANNED, moved = listOf(main),
                        )
                        // Handwriting or pictures beside it, or no answer about the archive: both files stay as they are.
                        if (legacy.keys == setOf(main) && united(item) != null) besideArchive.add(item)
                        if (legacy.keys != setOf(main) || !mergeRefused(item)) continue
                        // The merge refuses exactly these bytes: the old file becomes a note of its own, where it is seen.
                    }
                    var item = MigrationItem(
                        legacy = legacy,
                        main = main,
                        kind = family.kind.id,
                        target = freeTarget(main, family.kind),
                        state = MigrationItemState.PLANNED,
                        moved = family.movedFiles(),
                    )
                    if (own != null) item = item.copy(
                        legacy = LinkedHashMap(legacy).also { all -> own.fromBackup.keys.forEach { all[it] = own.legacy.getValue(it) } },
                        moved = (item.moved + own.fromBackup.keys).distinct(), fromBackup = own.fromBackup, back = own.back,
                    )
                    items.add(item)
                }
            } catch (error: NoAnswer) {
                // The notes of one name are decided together: they all wait for the next run.
                while (items.size > before) items.removeAt(items.lastIndex)
                unplanned[prose.firstOrNull() ?: pdf ?: group.first()] = error.message.orEmpty()
            }
        }
        // A worksheet picture that more than one note shows is copied into each archive and stays in the vault: moving
        // it into the first archive would leave the other notes without it.
        val shown = items.flatMap { item -> item.legacy.keys.filter { it.startsWith(WORKSHEETS_DIR) } }.groupingBy { it }.eachCount()
        // Worksheets are stored by id, so a note outside the plan (an excluded root, the shared inbox, a note whose
        // family has an unusable entry name) may show the same files: those stay in the vault too.
        val outside = if (items.any { item -> item.moved.any { it.startsWith(WORKSHEETS_DIR) } }) legacyWorksheetReaders(index) else null
        return items.map { item ->
            item.copy(moved = item.moved.filter { (shown[it] ?: 0) <= 1 && !shownOutside(outside, it, item.legacy.keys) })
        }
    }

    /** The name of a file without its ending: capitals and the two ways to write an umlaut make no other name (11.3). */
    private fun planKey(path: String) =
        java.text.Normalizer.normalize(path.substringBeforeLast('.'), java.text.Normalizer.Form.NFC).lowercase()

    private fun unclearName(main: String) =
        "$main: a PDF and a note share the name, and it is not certain whose the handwriting is"

    /** A PDF and a text note share the name of [item], or may: 11.3 asks whose the `.famd` is. */
    private fun sharesName(item: MigrationItem): Boolean {
        val stem = item.main.substringBeforeLast('.')
        if (awaited().any { planKey(it) == planKey(item.main) }) return true
        return if (item.main.endsWith(".pdf", true)) listOf(".md", ".markdown", FANOTE_EXTENSION).any { exists(stem + it) }
        else exists("$stem.pdf")
    }

    /**
     * 11.3 asked again for the name of [item], from the files as they are. Null where it does not ask, and once a file of
     * the name has gone for its archive: the folder no longer shows who had what, the list does.
     */
    private fun ruledNow(item: MigrationItem, others: List<MigrationItem>): FamdName? {
        fun own(file: String) = !file.startsWith(".fanotes/") && !file.startsWith(WORKSHEETS_DIR)
        val started = (others + item).filter { planKey(it.main) == planKey(item.main) }.any { namesake ->
            namesake.state == MigrationItemState.REMOVED || namesake.fromBackup.isNotEmpty() || namesake.moved.any { own(it) && isGone(it) }
        }
        if (started || !sharesName(item)) return null
        return look(item.main) { famdName(io, item.main.substringBeforeLast('.') + FAMD_EXTENSION, awaited(), onlyAsked = true) }
    }

    /** The loose file that has the `.famd` by [name]; null: a PDF that is not here, or a converted note. */
    private fun ruledOwner(name: FamdName): String? = if (name.answer.owner == FamdSide.PDF) name.pdf else name.answer.note

    /** The last item of a note that was given up or converted back with copies in the vault. [reverted]: converted back. */
    private class Given(val migrationId: String, val item: MigrationItem, val reverted: Boolean)

    private fun givenBack(silent: MutableList<String>? = null): Map<String, Given> {
        val journals = listOfNotNull(readJournal()) + earlierJournals(null) { path, why ->
            // A damaged one stays so and is only named; one that gives no answer can give it next time.
            unplanned[path] = why
            if (!why.endsWith("is damaged")) silent?.add(path)
        }
        return journals.sortedBy { it.startedAt }.flatMap { journal -> journal.items.map { journal to it } }
            .associate { (journal, item) -> item.main to Given(journal.id, item, journal.reverted || item.state == MigrationItemState.REVERTED) }
            .filterValues { (it.item.back.isNotEmpty() || it.item.giving.isNotEmpty()) && (it.reverted || it.item.state == MigrationItemState.FAILED) }
    }

    /**
     * What the next plan of a note takes from the backup again: its own files that are not at their place. Null: nothing,
     * and the copies are pages of their own. Nothing is taken unless the note is still the one they belong to (a PDF with
     * the planned bytes; a text with them, or one the handwriting of then repeats or names), never a file whose note got
     * newer handwriting of its own since, and after "convert back" only one whose copy still lies there unchanged.
     */
    private fun ownAgain(given: Given): MigrationItem? {
        val last = given.item
        val hashes = last.legacy
        val copies = (last.giving + last.back).filter { (file, place) -> hashOf(place) == hashes[file] }
        // What somebody deleted at its own place stays deleted.
        val deleted = last.back.filter { (file, place) -> place == file && !exists(file) }.keys
        for (file in last.fromBackup.keys) {
            if (file !in copies && file !in deleted && hashOf(file) != hashes[file] && plannedBytes(given.migrationId, last, file) == null) reportLost(last, file)
        }
        var again = last.fromBackup.filter { (file, from) -> file !in deleted && copies[file] != file && hashOf(from) == hashes[file] }
        if (given.reverted) again = again.filter { (file, _) -> copies[file]?.let { hashOf(it) == hashes[file] } == true }
        // What was put back at its old place stays listed there: another document can get the name yet.
        val stayed = copies.filter { (file, place) -> place == file }.keys
        if (again.isEmpty() && stayed.isEmpty() || !isStillThatNote(given.migrationId, last)) return null
        again = again.filterKeys { !hasNewerInk(last, it) }
        return last.copy(fromBackup = again, back = copies.filterKeys { it in again || it in stayed }, giving = emptyMap())
            .takeIf { again.isNotEmpty() || stayed.isNotEmpty() }
    }

    /**
     * Whether the main file of [item] is still the note it was planned as, not another one put under its name. A PDF: the
     * same bytes. A text may have been edited: the handwriting it had claims it (11.3), or at least half of the lines it
     * was planned with that say something ([linesThatCount]) are still there. In doubt, no.
     */
    private fun isStillThatNote(migrationId: String, item: MigrationItem): Boolean {
        val planned = item.legacy[item.main] ?: return false
        val now = hashOf(item.main) ?: return false
        if (now == planned) return true
        if (item.kind == FanoteKind.PDF.id) return false
        val famd = ownFamdOf(item)
        val had = famd?.let { file -> item.legacy[file]?.let { hash -> item.fromBackup[file]?.takeIf { hashOf(it) == hash } ?: backupOf(migrationId, file, hash) ?: file.takeIf { hashOf(it) == hash } } }
        if (had != null && claimsFile(item.main, had)) return true
        val before = linesThatCount(textOf(backupOf(migrationId, item.main, planned) ?: return false) ?: return false)
        val there = trimmedLines(textOf(item.main) ?: return false).toHashSet()
        return before.isNotEmpty() && before.count { it in there } * 2 >= before.size
    }

    /**
     * The files of [item] that were put back at their old place and lie there untouched while another document has the
     * name by now: they would go into that one (11.3, rule 4).
     */
    private fun strays(migrationId: String, item: MigrationItem): Set<String> {
        val there = (item.giving + item.back).filter { (file, place) -> place == file && hashOf(file) == item.legacy[file] }.keys
        if (there.isEmpty()) return emptySet()
        return if (if (exists(item.main)) isStillThatNote(migrationId, item) else !otherKindCame(item)) emptySet() else there
    }

    /** The note of [item] is gone and a document of the other kind has its name: a text that does not claim its ink, or a PDF alone. */
    private fun otherKindCame(item: MigrationItem): Boolean {
        val famd = ownFamdOf(item) ?: return false
        val texts = textsBeside(famd)
        return if (item.kind == FanoteKind.PDF.id) texts.isNotEmpty() && texts.none { claimsFile(it, famd) }
        else texts.isEmpty() && exists(famd.substringBeforeLast('.') + ".pdf")
    }

    /** [givenBack] as [ofAnEarlierNote] read it, once a run. */
    private var earlierNotes: Collection<Given>? = null

    /** Whether [file] was put back for an earlier note of the name and the document there now is another one. */
    private fun ofAnEarlierNote(file: String): Boolean =
        (earlierNotes ?: givenBack().values.also { earlierNotes = it }).any { file in strays(it.migrationId, it.item) }

    /** Moves the [strays] of notes that are not converted to names of their own. Returns new place -> what to report. */
    private fun leaveStrangers(): Map<String, String> {
        val moved = LinkedHashMap<String, String>()
        for (given in givenBack().values) {
            val item = given.item
            try {
                val there = strays(given.migrationId, item)
                if (there.isEmpty()) continue
                // The file itself is the source, whatever became of its backup: into the backup with it first.
                backup(given.migrationId, item, there.toList())
                val from = there.mapNotNull { file -> plannedBytes(given.migrationId, item, file)?.let { file to it } }.toMap()
                giveBack(given.migrationId, item.copy(fromBackup = item.fromBackup + from), { record(given.migrationId, it) }, stranger = !exists(item.main), only = from.keys) { _, place ->
                    moved[place] = strangerNotice(item, place)
                }
            } catch (error: Exception) {
                // Open, just saved, or not possible now: the plan lets the notes of the name wait, and the rest goes on.
                if (error is MigrationKilled) throw error
            } finally {
                gate.converted()
            }
        }
        return moved
    }

    /** Writes [next] into the list it came from, this run's or an earlier one. */
    private fun record(migrationId: String, next: MigrationItem) {
        val current = readJournal()?.takeIf { it.id == migrationId }
        val journal = current ?: io.read(earlierJournalPath(migrationId))?.let { MigrationJournal.parse(it.decodeToString()) } ?: return
        val index = journal.items.indexOfLast { it.main == next.main }
        if (index < 0) return
        val updated = journal.copy(items = journal.items.toMutableList().also { it[index] = next })
        if (current != null) writeJournal(updated) else io.write(earlierJournalPath(migrationId), updated.toJson().encodeToByteArray())
    }

    /** The copies of a note whose name has another document by now are pages of their own: the run says so while they lie there. */
    private fun reportStranger(given: Given) {
        val item = given.item
        val copies = (item.giving + item.back).filter { (file, place) -> place != file && hashOf(place) == item.legacy[file] }
        if (copies.isEmpty() || !exists(item.main) || isStillThatNote(given.migrationId, item)) return
        for (place in copies.values) unplanned[place] = strangerNotice(item, place)
    }

    private fun strangerNotice(item: MigrationItem, place: String) = "${item.main} is ${if (exists(item.main)) "" else "gone, and its name is that of "}another note now. Handwriting the earlier one had is $place."

    /**
     * Another document has the name of the note of [item] by now: the handwriting and side pages of the earlier one that are
     * not at their place (in the backup only, or removed by this conversion) become pages of their own, and [item] no longer
     * names them. [item] as it is else. [archivedBefore]: its archive was there before this turn, so what still lies at its place was not
     * removed yet and is the earlier note's too.
     */
    private fun withoutStrangers(migrationId: String, item: MigrationItem, archivedBefore: Boolean, record: (MigrationItem) -> Unit): MigrationItem {
        // A file that is gone while nothing was removed yet (PLANNED) was deleted by somebody: it does not come back.
        val away = item.legacy.keys.filter {
            it != item.main && it.endsWith(FAMD_EXTENSION, true) &&
                (it in item.fromBackup || item.back[it] == it || item.giving[it] == it || item.state != MigrationItemState.PLANNED && isGone(it))
        }
        val left = if (!archivedBefore) emptyList() else item.legacy.keys.filter { it != item.main && it !in away && it.endsWith(FAMD_EXTENSION, true) && hashOf(it) == item.legacy[it] }
        if (left.isNotEmpty()) return if (!exists(item.main) || isStillThatNote(migrationId, item)) item
        else withoutStrangers(migrationId, item.copy(back = item.back + left.associateWith { it }), archivedBefore = false, record)
        if (away.isEmpty() || !exists(item.main) || isStillThatNote(migrationId, item)) return item
        // One that lies at its old place with the planned bytes is its own source.
        backup(migrationId, item, away.filter { hashOf(it) == item.legacy[it] })
        val from = away.mapNotNull { file -> plannedBytes(migrationId, item, file)?.let { file to it } }.toMap()
        val given = giveBack(migrationId, item.copy(fromBackup = item.fromBackup + from), record, stranger = true, only = from.keys) { _, _ -> }
        val placed = from.keys.filter { liesInVault(given, it) }.toSet()
        for (file in placed) given.back.getValue(file).let { unplanned[it] = strangerNotice(item, it) }
        return given.copy(
            legacy = LinkedHashMap(item.legacy - placed), moved = item.moved - placed,
            fromBackup = item.fromBackup - placed, back = given.back - placed, giving = given.giving - placed,
        )
    }

    /** Whether the own place of [file] holds other handwriting of the note of [item] than the one it was planned with. */
    private fun hasNewerInk(item: MigrationItem, file: String): Boolean {
        val now = hashOf(file) ?: return false
        if (now == item.legacy[file]) return false
        // Side pages name their PDF by their path.
        if (file.startsWith(PDF_SIDE_DIR)) return true
        // A drawing with typed text is never the PDF's; beside a text it may be the text's, and in doubt it counts.
        return if (item.kind == FanoteKind.PDF.id) hasNoTypedText(file) && textsBeside(file).none { claimsFile(it, file) } && !ofConvertedText(file)
        else claimant(textsBeside(file), file)?.equals(item.main, true) ?: (claimsFile(item.main, file) || !hasNoTypedText(file))
    }

    /** Whether the copy the list names for [file] is really there, with the bytes the note was planned with. */
    private fun liesInVault(item: MigrationItem, file: String): Boolean = item.back[file]?.let { hashOf(it) == item.legacy[file] } == true

    /**
     * [item], not written yet, without what it would read from the backup although the note has newer handwriting of its own
     * by now. The older one gets a page of its own before the list forgets it, also when no copy was ever made.
     */
    private fun withNewerInk(migrationId: String, item: MigrationItem, record: (MigrationItem) -> Unit): MigrationItem {
        if (item.state != MigrationItemState.PLANNED || item.contentHash != null || !exists(item.main)) return item
        val newer = item.fromBackup.keys.filter { hasNewerInk(item, it) }.toSet()
        if (newer.isEmpty()) return item
        val given = giveBack(migrationId, item, record, only = newer) { _, place ->
            unplanned[place] = "${item.main} has newer handwriting. The earlier one is now $place."
        }
        // With no bytes of it left anywhere there is nothing to keep the note waiting for.
        val done = newer.filter { liesInVault(given, it) || archiveHolds(given, it) || plannedBytes(migrationId, given, it) == null }.toSet()
        val legacy = LinkedHashMap(given.legacy)
        for (file in done) legacy[file] = hashOf(file) ?: throw NoAnswer(file)
        return given.copy(legacy = legacy, fromBackup = given.fromBackup - done, back = given.back - done, giving = given.giving - done)
    }

    /** A PDF, a page or a `.markdown` note called like the calendar or the task list in the main folder. */
    private fun isOtherAtListName(main: String) = takesManagedPlace(main) && extensionOf(main) != ".md"

    /**
     * [family] as an item of the archive that holds all of it already: the one of its own name (FANOTE_FORMAT.md 11.4)
     * or a numbered copy an earlier run made of it, when the sync brings the same leftover once more. Not for a PDF: the same document put there again may be meant for new notes. Its pictures stay, others may show them.
     */
    private fun heldAlready(family: LegacyFamily, legacy: Map<String, String>, taken: Set<String>): MigrationItem? {
        if (family.kind == FanoteKind.PDF) return null
        val stem = family.main.substringBeforeLast('.')
        val archives = if (isOtherAtListName(family.main)) {
            val seen = HashSet<String>()
            generateSequence { labelledArchive(family.main, family.kind) { it in seen }.also(seen::add) }
        } else sequenceOf(fanoteTwinOf(family.main)) + generateSequence(2) { it + 1 }.map { "$stem ($it)$FANOTE_EXTENSION" }
        for (archive in archives.takeWhile { it.lowercase() in taken }) {
            if (!exists(archive)) continue
            val item = MigrationItem(
                legacy = LinkedHashMap(legacy), main = family.main, kind = family.kind.id, target = archive,
                state = MigrationItemState.PLANNED, moved = listOfNotNull(family.markdown, family.famd),
            )
            if (heldFiles(item).containsAll(item.moved + family.worksheets)) return item
        }
        return null
    }

    /**
     * The archive of [item] and its bytes with the list of the old file merged in, entry by entry and without a common
     * version, so nothing counts as deleted; the same bytes when it holds everything. Time and generator stay those of the
     * archive: two devices that do this at the same time write the same file. Null when the merge is not certain.
     */
    private fun united(item: MigrationItem): Pair<ByteArray, ByteArray>? {
        val kind = managedKindOfPath(item.main) ?: return null
        val old = look(item.main) { io.read(item.main) } ?: throw NoAnswer(item.main)
        val bytes = look(item.target) { io.read(item.target) } ?: throw NoAnswer(item.target)
        return runCatching {
            val archive = openFanote(bytes)
            if (archive.readOnly || archive.kind != FanoteKind.MARKDOWN) return null
            archive.verifyAll()
            val merged = uniteManagedLists(kind, old, archive.read(ENTRY_NOTE_MD)) ?: return null
            bytes to (replaceFanoteEntries(bytes, mapOf(ENTRY_NOTE_MD to merged), archive.manifest.generator, archive.manifest.modified) ?: bytes)
        }.getOrNull()
    }

    /** The archive of [item] is the list and whole, and still its entries and those of the old file cannot be united. */
    private fun mergeRefused(item: MigrationItem): Boolean {
        val kind = managedKindOfPath(item.main) ?: return false
        val old = look(item.main) { io.read(item.main) } ?: throw NoAnswer(item.main)
        return runCatching {
            val (_, archive) = listArchive(io, item.main) ?: return false
            archive.verifyAll()
            uniteManagedLists(kind, old, archive.read(ENTRY_NOTE_MD)) == null
        }.getOrDefault(false)
    }

    /**
     * Unites what [besideArchive] lists: the archive takes the entries of the old file in and is read back, and only
     * then does the old file go to the backups. Whatever goes wrong in between, the file stays for the next run.
     */
    private fun uniteWithArchives(migrationId: String) {
        for (item in besideArchive) {
            try {
                claim(item)
                waitUnlessSettled(item.legacy)
                exclusive(item.target) {
                    if (hashOf(item.main) != item.legacy[item.main]) throw NoteInUse()
                    val (before, after) = united(item) ?: throw NoteInUse()
                    if (before !== after) {
                        if (!before.contentEquals(io.read(item.target))) throw NoteInUse()
                        io.write(item.target, after)
                    }
                }
                // An earlier file of the name lies in the backups of this run: the next run has a place of its own.
                val kept = backupPath(migrationId, item.main)
                if (exists(kept) && hashOf(kept) != item.legacy[item.main]) throw NoteInUse()
                backup(migrationId, item)
                writeAliases(mapOf(item.main to item.target))
                hooks.legacyRemoved(item.main, item.target)
                // Read from the storage once more, right before the delete: the archive needs nothing of the old file.
                val problem = try {
                    val holdsAll = united(item)?.let { (before, after) -> before === after } == true
                    if (holdsAll && hashOf(item.main) == item.legacy[item.main]) deleteProblem(item.main) else NoAnswer(item.main)
                } catch (error: NoAnswer) {
                    error
                }
                if (problem != null) {
                    hooks.legacyRestored(item.main)
                    throw problem
                }
                shownBy.remove(item.main)
            } catch (error: Exception) {
                if (error is MigrationKilled) throw error
            } finally {
                gate.converted()
            }
        }
    }

    /**
     * Removes what [alreadyHeld] lists, each file with its backup first. No journal item: "convert back" writes the note
     * from its archive, and a second item for that archive would bring it back twice. What is open, was just written or
     * cannot be read stays for the next run.
     */
    private fun removeAlreadyHeld(migrationId: String) {
        for (item in alreadyHeld) {
            try {
                claim(item)
                waitUnlessSettled(item.legacy.filterKeys { it in item.moved })
                if (ownFamdOf(item) != null) ruledNow(item, emptyList())?.let { if (it.waits || ruledOwner(it)?.equals(item.main, true) != true) throw NoteInUse() }
                for (file in item.moved) {
                    if (hashOf(file) != item.legacy[file]) break
                    backup(migrationId, item, listOf(file))
                    if (file == item.main) writeAliases(mapOf(file to oldNameTarget(item)))
                    hooks.legacyRemoved(file, item.target)
                    // Looked at last, right before the delete: a save or a sync in between would be lost.
                    val problem = try {
                        if (file in heldFiles(item) && hashOf(file) == item.legacy[file]) deleteProblem(file) else NoAnswer(file)
                    } catch (error: NoAnswer) {
                        error
                    }
                    if (problem != null) {
                        hooks.legacyRestored(file)
                        throw problem
                    }
                    shownBy.remove(file)
                }
            } catch (error: Exception) {
                // Nothing is lost while the file stays, and the other notes must not wait for it.
                if (error is MigrationKilled) throw error
            } finally {
                gate.converted()
            }
        }
        alreadyHeld.clear()
    }

    /**
     * Where the old name of [item] leads. An older app wrote the text of a converted note a second time beside its
     * archive: the name stays with the archive then, or links and reminders would open the leftover. The same ink id
     * says that both are one note; without one they are two notes, and the name belongs to the file that had it.
     */
    private fun oldNameTarget(item: MigrationItem): String {
        val twin = fanoteTwinOf(item.main)
        val ending = extensionOf(item.main)
        if (item.target == twin || item.kind != FanoteKind.MARKDOWN.id || !exists(twin)) return item.target
        val id = textOf(item.main)?.let(::noteInkId) ?: return item.target
        val same = ofArchive(twin) { archive ->
            archive.kind == FanoteKind.MARKDOWN && (archive.manifest.legacyExtension ?: ".md") == ending &&
                noteInkId(archive.read(ENTRY_NOTE_MD).decodeToString()) == id
        }
        return if (same == true) twin else item.target
    }

    /** What a note showed, for as long as its files keep their size and time: every note with a picture asks for all the others. */
    private val shownBy = HashMap<String, Pair<List<Any?>, List<String>>>()

    /** Notes of the vault that still show a worksheet: worksheet file -> note paths (`"*"` = a note could not be read). */
    private fun legacyWorksheetReaders(index: Map<String, List<String>>): Map<String, Set<String>> {
        val readers = HashMap<String, MutableSet<String>>()
        fun add(file: String, note: String) { readers.getOrPut(file) { HashSet() }.add(note) }
        val files = look("") { io.walkFiles() }.associateBy { it.path }
        // A note seen before that this listing lacks still shows its pictures, unless it is really gone.
        val known = shownBy.iterator()
        while (known.hasNext()) {
            val (note, shown) = known.next()
            if (note in files) continue
            if (isGone(note)) known.remove() else for (file in shown.second) add(file, note)
        }
        for (path in files.keys) {
            if (path.split('/').any { it.startsWith(".") }) continue
            if (path.split('/').dropLast(1).any { it.endsWith(".story", ignoreCase = true) }) continue
            if (extensionOf(path) !in NOTE_EXTENSIONS) continue
            val famd = path.substringBeforeLast('.') + FAMD_EXTENSION
            val side = pdfSidePagesPath(path)
            val stamps = listOf(path, famd, side).map { file -> files[file]?.let { it.size to it.mtimeMs } } + picturesArrived
            val before = shownBy[path]
            if (before != null && before.first == stamps) {
                for (file in before.second) add(file, path)
                continue
            }
            val family = runCatching { legacyFamilyFor(io, path, index) }.getOrNull()
            val readable = family != null && family.unread.isEmpty() && (family.famd != null || famd !in files) &&
                (family.sidePages != null || side !in files || family.pdf == null)
            if (!readable) {
                // Unreadable counts as showing everything: nothing is removed on a guess.
                for (shown in index.values) for (file in shown) add(file, path)
                continue
            }
            for (file in family!!.worksheets) add(file, path)
            // Without a time a file can change unseen.
            if (stamps.none { it is Pair<*, *> && it.second == 0L }) shownBy[path] = stamps to family.worksheets
        }
        return readers
    }

    /** True when a legacy note that is not one of [own] (the converted family's files) shows worksheet [file]. */
    private fun shownOutside(readers: Map<String, Set<String>>?, file: String, own: Collection<String>): Boolean =
        readers != null && (readers[file]?.any { it !in own } ?: false)

    /**
     * The .famd belongs to the text that claims it ([claimant]), else to the PDF, else to the first text (11.3 collisions;
     * the desktop has the same rule in `companionOwnerOf`). Null: it was made on a PDF that is not here (copied before it) and
     * is no drawing of the text beside it, so it stays loose until its PDF comes (desktop: `waitsForPdf`).
     *
     * One that a converted note of the other kind holds byte for byte is what is left of that note (a run elsewhere stopped
     * between its two deletes): it is named as its own owner, and goes as already held.
     */
    private fun famdOwner(prose: List<String>, pdf: String?, famd: String): String? = when {
        staysLoose(prose, famd) -> null
        prose.isEmpty() -> pdf?.takeUnless { isLeftover(famd, ofPdf = false) } ?: famd.takeUnless { madeOnPdf(famd) && besideConvertedText(famd) }
        pdf == null && prose.size == 1 -> when {
            claimsFile(prose.first(), famd) -> prose.first()
            isLeftover(famd, ofPdf = true) -> famd
            else -> prose.first().takeUnless { madeOnPdf(famd) }
        }
        else -> claimant(prose, famd)
            ?: pdf?.takeUnless { isLeftover(famd, ofPdf = false) }
            ?: prose.first().takeUnless { madeOnPdf(famd) }
    }

    /**
     * Ink that is no other note's to take, so it stays where it is (FANOTE_FORMAT.md 11.3): beside a converted PDF, one
     * no note claims, and beside a PDF of the name, one a converted text note claims. What an archive holds byte for byte
     * is a leftover, not this. Without a PDF, ink saved for a converted note becomes a note of its own, as before.
     */
    private fun staysLoose(prose: List<String>, famd: String): Boolean =
        prose.none { claimsFile(it, famd) } &&
            (ofConvertedPdf(famd) || ofConvertedText(famd) && (exists(famd.substringBeforeLast('.') + ".pdf") || convertedPdf(famd))) &&
            !isLeftover(famd, ofPdf = true) && !isLeftover(famd, ofPdf = false)

    private fun staysLooseBecause(famd: String) =
        "$famd is handwriting of a note that is converted already, or of none that can be told: it stays as it is."

    /** The lists of this and of earlier runs, read once. */
    private var lists: List<MigrationJournal>? = null

    private fun convertedItems(main: String): List<MigrationItem> =
        (lists ?: (listOfNotNull(readJournal()?.takeUnless { it.reverted }) + earlierJournals(null) { _, _ -> }).also { lists = it })
            .flatMap { it.items }.filter { it.main.equals(main, true) && (isBegun(it) || it.state == MigrationItemState.REMOVED) }

    /** The archives a conversion gives the name of [file]: `X.fanote`, `X (PDF).fanote`, `X (2).fanote`, `X (PDF 2).fanote`. */
    private fun archivesBeside(file: String): List<String> {
        val stem = file.substringBeforeLast('.')
        fun numbered(label: String) = generateSequence(2) { it + 1 }.map { "$stem ($label$it)$FANOTE_EXTENSION" }.takeWhile(::exists)
        return (sequenceOf("$stem$FANOTE_EXTENSION", "$stem (PDF)$FANOTE_EXTENSION").filter(::exists) + numbered("") + numbered("PDF ")).toList()
    }

    /** Whether [famd] repeats the text of a converted text note of this name, or carries its ink line: then it is that note's. */
    private fun ofConvertedText(famd: String): Boolean {
        val stem = famd.substringBeforeLast('.')
        val listed = (convertedItems("$stem.md") + convertedItems("$stem.markdown")).map { it.target }.filter(::exists)
        val archives = (archivesBeside(famd) + listed).distinct()
        if (archives.isEmpty()) return false
        val text = textOf(famd) ?: return false
        return archives.any { path -> ofArchive(path) { it.kind == FanoteKind.MARKDOWN && claims(it.read(ENTRY_NOTE_MD).decodeToString(), text) } == true }
    }

    /** The PDF of the name of [file] is gone and went into an archive: by a list, or by an archive with a name a conversion gives. */
    private fun convertedPdf(file: String): Boolean {
        val pdf = file.substringBeforeLast('.') + ".pdf"
        // An archive that cannot be read may be the PDF's.
        return !exists(pdf) && (convertedItems(pdf).isNotEmpty() || archivesBeside(file).any { path -> ofArchive(path) { it.kind == FanoteKind.PDF } != false })
    }

    /** Whether [famd] has no typed text and the PDF of its name is converted. Whether a note claims it is asked apart. */
    private fun ofConvertedPdf(famd: String): Boolean = hasNoTypedText(famd) && convertedPdf(famd)

    private fun hasNoTypedText(famd: String): Boolean =
        textOf(famd)?.let { stripFamdPayload(it).replace(HIDDEN_COMMENT, "").isBlank() } == true

    /** The `.famd` text [famd] repeats the note's [prose], or carries its ink line. */
    private fun claims(prose: String, famd: String): Boolean {
        if (famdMirrors(prose, famd)) return true
        val ids = inkLines(prose).ifEmpty { return false }
        return inkLines(stripFamdPayload(famd)).any { it in ids } || runCatching { parseFamd(famd, unpackPoints = false).payload?.obj("ink")?.string("id") }.getOrNull() in ids
    }

    /** Of the [prose] texts of one name the one the `.famd` belongs to: the one it repeats, else the one that names its drawing. */
    private fun claimant(prose: List<String>, famd: String): String? =
        prose.firstOrNull { mirrors(it, famd) } ?: prose.firstOrNull { claimsFile(it, famd) }

    private fun claimsFile(prosePath: String, famdPath: String): Boolean {
        return claims(textOf(prosePath) ?: return false, textOf(famdPath) ?: return false)
    }

    /** Whether a converted note of this name, a PDF or else a text note, holds [famd] byte for byte. */
    private fun isLeftover(famd: String, ofPdf: Boolean): Boolean {
        val hash = hashOf(famd) ?: return false
        return archivesBeside(famd).any { path -> ofArchive(path) { (it.kind == FanoteKind.PDF) == ofPdf && ENTRY_NOTE_FAMD in it.names && it.sha256Of(ENTRY_NOTE_FAMD) == hash } == true }
    }

    private fun mirrors(prosePath: String, famdPath: String): Boolean {
        return famdMirrors(textOf(prosePath) ?: return false, textOf(famdPath) ?: return false)
    }

    /** The text of a file; null only when it is really gone. */
    private fun textOf(path: String): String? =
        look(path) { io.readHead(path, 32 * 1024 * 1024)?.bytes?.decodeToString() } ?: if (isGone(path)) null else throw NoAnswer(path)

    private fun madeOnPdf(famd: String): Boolean {
        val text = textOf(famd) ?: return false
        if ("\"pdfFrame\"" !in text && "\"pdfLayout\"" !in text) return false
        val payload = runCatching { parseFamd(text, unpackPoints = false).payload }.getOrNull() ?: return false
        return pdfFrameMarker(payload) != null || payload.obj("ink")?.get("pdfLayout") is JsonValue.Obj
    }

    /** The text beside this .famd was converted before, without it: it is no page of its own now either. */
    private fun besideConvertedText(famd: String): Boolean {
        val stem = famd.substringBeforeLast('.')
        val aliases = aliasesForSure()
        val ink = textOf(famd) ?: return false
        return listOfNotNull(aliases["$stem.md"], aliases["$stem.markdown"], stem + FANOTE_EXTENSION).distinct().any { path ->
            exists(path) && ofArchive(path) { archive ->
                archive.kind == FanoteKind.MARKDOWN && !famdMirrors(archive.read(ENTRY_NOTE_MD).decodeToString(), ink)
            } == true
        }
    }

    /**
     * Runs (or resumes) the conversion. Returns when every item is done, the lease was lost, or [shouldContinue] said
     * stop; the journal then says where to resume.
     */
    fun run(shouldContinue: () -> Boolean = { true }): MigrationReport {
        // A write cut off by a killed process is completed before the aliases are read and written again.
        io.settleInterruptedWrites()
        // Without the list of old names no note is converted: a later run could not tell which archive is whose.
        if (!aliasListReadable() && (journalForSure()?.takeIf { !it.reverted && it.finishedAt == null }?.items ?: plan()).isNotEmpty()) {
            return MigrationReport(0, 0, emptyList(), finished = false, aliases = emptyMap(), aliasListUnreadable = true)
        }
        for (list in ManagedKind.entries) {
            // An old list beside another note that has its archive's name: that note is renamed first. If not now, both stay.
            val twin = fanoteTwinOf(list.path)
            if (!exists(list.path) || !exists(twin) || inUse(twin)) continue
            try {
                clearListName(io, list.path) { path, name ->
                    gate.holding(path) { rename(path, name) }
                    hooks.archiveRemoved(path)
                }
            } catch (error: Exception) {
                if (error is kotlinx.coroutines.CancellationException) throw error
            }
        }
        var journal = prepare()
        olderList = !journal.famdLast
        removeAlreadyHeld(journal.id)
        uniteWithArchives(journal.id)
        if (journal.items.isEmpty()) {
            reportLooseSidePages(emptyList())
            unmarkKept()
            return MigrationReport(0, 0, unplanned.toList() + lost.toList(), finished = true, aliases = emptyMap())
        }
        val items = journal.items.toMutableList()
        // Notes a killed run wrote without saving that in the journal, all of them before the first one goes on: whose
        // .famd it is depends on it, also for a note of the same name that gets its turn earlier.
        val present = io.walkFiles().mapTo(HashSet()) { it.path }
        val unasked = items.indices.filterTo(LinkedHashSet()) { items[it].state == MigrationItemState.PLANNED && items[it].target in present }
        var sinceJournal = 0
        var sinceSync = 0
        var stopped = false
        var pending: List<Int> = items.indices.toList()
        var open = emptyList<Int>()
        var pass = 0
        // Notes that wait because a look at the storage failed, not because somebody works on them.
        val unanswered = HashMap<Int, NoAnswer>()
        // Notes deleted or renamed since the plan: nothing of them was converted. A new name is planned by the next run.
        val dropped = HashSet<Int>()
        fun kept() = items.filterIndexed { index, _ -> index !in dropped }
        fun save() { journal = journal.copy(items = kept()); writeJournal(journal); sinceJournal = 0 }
        fun stemOf(index: Int) = items[index].main.substringBeforeLast('.').lowercase()
        while (true) {
            val skipped = ArrayList<Int>()
            val asking = unasked.iterator()
            while (asking.hasNext()) {
                val index = asking.next()
                try {
                    adoptExisting(journal.id, items[index])?.let { items[index] = it }
                    asking.remove()
                } catch (error: NoAnswer) {
                    unanswered[index] = error
                }
            }
            // An archive that gives no answer may be that of a note a killed run wrote: the notes of its name wait.
            val silent = unasked.associate { stemOf(it) to unanswered[it] }
            for (index in pending) {
                if (!shouldContinue()) { stopped = true; break }
                var item = items[index]
                if (item.state == MigrationItemState.REMOVED || item.state == MigrationItemState.FAILED) continue
                val noAnswer = silent[stemOf(index)]
                if (noAnswer != null || namesOf(item).any(inUse)) {
                    if (noAnswer != null) unanswered[index] = noAnswer else unanswered.remove(index)
                    skipped.add(index)
                    continue
                }
                try {
                    val others = items.filterIndexed { other, _ -> other != index && other !in dropped }
                    val converted = try {
                        convertItem(journal.id, item, others, ::save) { next -> items[index] = next; checkpoint(next) }
                    } finally {
                        gate.converted()
                    }
                    if (converted == null) dropped.add(index) else item = converted
                } catch (error: MigrationKilled) {
                    throw error
                } catch (_: NoteInUse) {
                    unanswered.remove(index)
                    skipped.add(index)
                    continue
                } catch (_: NoteUnclear) {
                    // 11.3: nothing of the name is converted. Not tried again on a timer: a later run asks again.
                    unanswered.remove(index)
                    val waiting = items[index]
                    unclear.add(waiting.main)
                    if (isBegun(waiting)) items[index] = waiting.copy(error = unclearName(waiting.main))
                    else { dropped.add(index); unplanned[waiting.main] = unclearName(waiting.main) }
                    continue
                } catch (error: NoAnswer) {
                    unanswered[index] = error
                    skipped.add(index)
                    continue
                } catch (_: AliasListFailed) {
                    // The note stays as far as it got (archive written, old file there) and the next run goes on with it.
                    stopped = true
                    break
                } catch (error: Exception) {
                    // Saved while it was copied: no fault of the note, it waits like one that is open.
                    if (runCatching { changedSince(items[index]) }.getOrDefault(false)) { unanswered.remove(index); skipped.add(index); continue }
                    // Its archive is there already: it goes on from the journal, or the next plan gives it a second one.
                    if (items[index].let { it.state == MigrationItemState.VERIFIED || isBegun(it) && error !is IllegalStateException }) {
                        unanswered[index] = NoAnswer(items[index].main, error)
                        skipped.add(index)
                        continue
                    }
                    item = items[index].copy(state = MigrationItemState.FAILED, error = error.message?.take(300))
                }
                items[index] = item
                sinceJournal += 1
                sinceSync += 1
                if (sinceJournal >= MIGRATION_JOURNAL_EVERY) save()
                if (sinceSync >= MIGRATION_SYNC_EVERY) {
                    sinceSync = 0
                    save()
                    afterBatch()
                    val doneSoFar = kept().count { it.state == MigrationItemState.REMOVED || it.state == MigrationItemState.FAILED }
                    if (lease != null && !lease.renew(doneSoFar, items.size - dropped.size)) { stopped = true; break }
                }
            }
            open = skipped
            if (stopped || open.isEmpty() || pass >= MIGRATION_BUSY_RETRIES) break
            pass += 1
            // Open notes get a few more chances (the editor may be closed meanwhile); the lease is kept on its own clock.
            if (!pauseWhile(busyWaitMs, shouldContinue)) { stopped = true; break }
            pending = open
        }
        // Still no answer at the end: it is reported and does not hold up the other notes. One without an archive is planned
        // anew by the next run. One with an archive keeps its state, and the next run goes on with it (see [goOn]): the
        // plan would give it a second one.
        if (!stopped) open = open.filter { index ->
            val item = items[index]
            val error = unanswered[index] ?: return@filter true
            val begun = isBegun(item) || runCatching { io.exists(item.target) }.getOrDefault(true)
            items[index] = item.copy(state = if (begun) item.state else MigrationItemState.FAILED, error = error.message?.take(300).orEmpty())
            false
        }
        val left = kept()
        items.clear()
        items.addAll(left)
        dropped.clear()
        var done = !stopped && items.all { it.state == MigrationItemState.REMOVED || it.state == MigrationItemState.FAILED || it.error != null }
        // A note given up may have handwriting in the backup only: the last thing, and until it is done the run stays open.
        for ((index, item) in items.withIndex()) {
            if (item.state != MigrationItemState.FAILED) continue
            try {
                val others = items.filterIndexed { other, _ -> other != index }
                val record = { next: MigrationItem ->
                    items[index] = next
                    journal = journal.copy(items = items.toList())
                    writeJournal(journal)
                }
                items[index] = giveBack(journal.id, noteOwn(journal.id, item, others), record) { _, place ->
                    unplanned[place] = "${item.main} could not be converted. Handwriting it had is now $place."
                }
            } catch (error: Exception) {
                if (error is MigrationKilled) throw error
                unplanned[item.main] = error.message.orEmpty()
                done = false
            } finally {
                gate.converted()
            }
        }
        // Handwriting and side pages saved after their note was converted stay where they are, and the run says so.
        for (item in items.filter { it.state == MigrationItemState.REMOVED }) {
            val famd = item.main.substringBeforeLast('.') + FAMD_EXTENSION
            if (items.any { it.state != MigrationItemState.REMOVED && famd in it.legacy }) continue
            try {
                if (exists(famd) && staysLoose(textsBeside(famd), famd)) unplanned[famd] = staysLooseBecause(famd)
            } catch (error: NoAnswer) {
                unplanned[famd] = error.message.orEmpty()
            }
        }
        reportLooseSidePages(items)
        unmarkKept()
        val aliases = items.filter { it.state == MigrationItemState.REMOVED && it.target != it.main.substringBeforeLast('.') + FANOTE_EXTENSION }
            .associate { it.main to it.target }
        if (done) {
            done = try {
                writeAliases(missingAliases(items))
                true
            } catch (_: AliasListFailed) {
                false
            }
        }
        if (done) {
            val names = noteAliases(io)
            rewriteMetadata(items.filter { it.state == MigrationItemState.REMOVED }.associate { it.main to (names[it.main] ?: it.target) })
        }
        journal = journal.copy(items = items.toList(), finishedAt = if (done) isoMillis(now()) else null)
        writeJournal(journal)
        return MigrationReport(
            converted = items.count { it.state == MigrationItemState.REMOVED },
            skipped = open.size,
            failed = items.filter { it.state == MigrationItemState.FAILED || it.error != null }.map { it.main to (it.error ?: "") } + unplanned.toList() + lost.toList(),
            finished = done,
            aliases = aliases,
        )
    }

    /** Waits [ms] in short steps; false when [shouldContinue] says stop meanwhile. */
    private fun pauseWhile(ms: Long, shouldContinue: () -> Boolean): Boolean {
        val end = System.nanoTime() + ms * 1_000_000
        while (true) {
            if (!shouldContinue()) return false
            val left = (end - System.nanoTime()) / 1_000_000
            if (left <= 0) return true
            Thread.sleep(minOf(left, 250L))
        }
    }

    /** Every path an editor or a save may hold of the note of [item], also of files that were not there at the plan. */
    private fun namesOf(item: MigrationItem): Set<String> {
        val stem = item.main.substringBeforeLast('.')
        return NOTE_EXTENSIONS.mapTo(HashSet()) { stem + it } + pdfSidePagesPath(item.main) + item.main + item.target + item.legacy.keys + item.back.values + item.giving.values
    }

    /**
     * Takes the note for good, right before its archive is put in place or its old files go. The check before
     * [convertItem] is long ago by then (a note is packed in the meantime): one opened since waits for a later pass.
     */
    private fun claim(item: MigrationItem) {
        if (!gate.convert(namesOf(item), inUse)) throw NoteInUse()
    }

    /** True while the archive of [item] is not written and its files are no longer the ones it was planned with. */
    /** Not counting what the note reads from the backup: its place in the vault is another note's by now. */
    private fun changedSince(item: MigrationItem) = item.state == MigrationItemState.PLANNED && item.legacy.any { (file, hash) -> file !in item.fromBackup && hashOf(file) != hash }

    /** Files without a time (some providers do not tell it), as they were when their note was left for the next pass. */
    private val timeless = HashMap<String, String>()

    /**
     * Lets a note wait for a later pass when one of [files] (with their hashes) is open or was written moments ago.
     * Where the vault has no time for a file, the note waits once and goes on when the file is still the same then.
     */
    private fun waitUnlessSettled(files: Map<String, String>) {
        if (files.keys.any(inUse)) throw NoteInUse()
        if (quietMs <= 0) return
        var wait = false
        for ((file, hash) in files) {
            val time = look(file) { io.mtime(file) }
            if (if (time <= 0) timeless.put(file, hash) != hash else kotlin.math.abs(now() - time) < quietMs) wait = true
        }
        if (wait) throw NoteInUse()
    }

    /**
     * The note of [item] as its files are now, not as the plan found them: handwriting, side pages and pictures made
     * since belong to it. The `.famd` stays with the note it was planned with; one that came later gets its owner by
     * the rule of the plan (also the PDF or text that arrived after its `.famd`). Null when another note has it.
     *
     * The [last] look, before the files go, lists the picture folder again for a note that shows pictures. The texts are
     * only read again when a file of the note changed or a picture arrived.
     */
    private fun current(migrationId: String, item: MigrationItem, others: List<MigrationItem>, last: Boolean = false): MigrationItem? {
        val stem = item.main.substringBeforeLast('.')
        val famd = "$stem$FAMD_EXTENSION"
        fun present(vararg extensions: String) = extensions.mapNotNull { extension ->
            item.main.takeIf { it.endsWith(extension, true) } ?: (stem + extension).takeIf { !isGone(it) }
        }
        val hashes = HashMap<String, String?>()
        fun hash(file: String) = hashes.getOrPut(file) { hashOf(file) }
        val listed = last && (item.main in withoutPicture || item.legacy.keys.any { it.startsWith(WORKSHEETS_DIR) })
        if (listed) listPictures()
        val side = pdfSidePagesPath(item.main)
        val unchanged = item.legacy.all { (file, planned) -> hash(file) == planned } &&
            !(item.main.endsWith(".pdf", true) && side !in item.legacy && exists(side))
        val same = unchanged && readWith[item.main]?.let { (arrived, files) -> arrived == picturesArrived && files == item.legacy.keys } == true
        /** A PDF without an archive yet, planned with ink that a text claims: by an older version, or before the text named it. */
        fun isTextsInk(it: MigrationItem) = it.kind == FanoteKind.PDF.id && it.state == MigrationItemState.PLANNED && it.contentHash == null &&
            famd in it.legacy && famd !in it.fromBackup && present(".md", ".markdown").any { text -> claimsFile(text, famd) }
        val companion = if (item.main == famd) present(".md", ".markdown", ".pdf").isNotEmpty() else famd !in item.legacy && exists(famd) || isTextsInk(item)
        // Asked again right before the files of this note are written or go.
        val ruled = ruledNow(item, others)
        // A read that failed is tried again; only a clear look at the files leaves the name for a later run.
        if (ruled?.answer?.unreadable == true) throw NoAnswer(item.main)
        if (ruled?.waits == true) throw NoteUnclear()
        val asked = ruled?.takeIf { it.famd != null }
        val agrees = asked == null || (famd in item.legacy) == (ruledOwner(asked)?.equals(item.main, true) == true)
        if (same && !companion && agrees) return item
        /** Still the `.famd` of [it]: a converted note has none in the vault, and one made after its text went may be the PDF's. */
        fun holds(it: MigrationItem): Boolean = when {
            famd !in it.legacy || it.main == famd || it.state == MigrationItemState.REMOVED -> false
            newFamd(migrationId, it) != null || isTextsInk(it) -> false
            !isGone(it.main) -> true
            // A killed run may have written its archive already: that note says so itself, when it gets its turn.
            it.state == MigrationItemState.PLANNED -> if (it !== item && exists(it.target)) throw NoAnswer(it.target) else false
            else -> it.main.endsWith(".pdf", true) || present(".pdf").isEmpty() || hash(famd) == it.legacy[famd] || mirroredBefore(migrationId, it, famd)
        }
        /**
         * A PDF whose archive has no handwriting yet takes what is made while its conversion is not done (11.6: begun
         * while the import ran), also when a run that was killed has removed it already.
         */
        fun begunMeanwhile() = item.main.takeIf {
            item.kind == FanoteKind.PDF.id && item.contentHash != null && famd !in item.legacy &&
                present(".md", ".markdown").none { claimsFile(it, famd) } && !ofConvertedText(famd)
        }
        val owner = if (if (famd in item.legacy) isGone(famd) else !exists(famd)) null
        else if (asked != null) ruledOwner(asked)?.takeUnless(::isFanotePath)
        else {
            // A page on its way that an earlier note had: a document that arrived during the run is another one.
            (others + item).firstOrNull(::holds)?.main ?: begunMeanwhile() ?: famd.takeIf { item.main == famd && ofAnEarlierNote(famd) }
                ?: famdOwner(present(".md", ".markdown"), present(".pdf").firstOrNull(), famd)
        }
        // A text arrived beside handwriting that is not its own: that waits for its PDF now.
        if (owner == null && item.main == famd) return null
        val main = if (owner != null && item.main == famd) owner else item.main
        if (main != item.main && others.any { it.main == main }) return null
        if (same && main == item.main && owner != main && agrees) return item
        // What is new in the note can name a picture made since the last listing.
        val known = listed || unchanged && main == item.main && (owner != main || famd in item.legacy)
        val family = readFamily(main, if (known) knownPictures() else listPictures(), famdOwner = owner == main)
        familyEntryProblem(family)?.let { throw IllegalStateException(it) }
        val legacy = LinkedHashMap<String, String>()
        for (file in family.files()) legacy[file] = hash(file) ?: continue
        // What the note had is there, but this look at it did not find it.
        if (owner == main && family.famd == null) throw NoAnswer(famd)
        for (file in item.legacy.keys) {
            val missed = file == pdfSidePagesPath(main) || file.startsWith(WORKSHEETS_DIR) && !isListed(file)
            if (missed && file !in legacy && hash(file) != null) noAnswerFrom(file)
        }
        // A worksheet that was kept (shown by several notes) stays kept.
        val keptBefore = item.legacy.keys.filter { it.startsWith(WORKSHEETS_DIR) && it !in item.moved }.toSet()
        // What is read from the backup is no file of the vault (nothing puts it at its place), and what only that shows is
        // not found by looking at the vault: both stay as planned.
        val fromBackup = if (item.fromBackup.isEmpty()) emptyList() else item.legacy.keys.filter {
            it !in legacy && (it in item.fromBackup && isGone(it) && plannedBytes(migrationId, item, it) != null || it.startsWith(WORKSHEETS_DIR) && hash(it) == item.legacy[it])
        }
        for (file in fromBackup) legacy[file] = item.legacy.getValue(file)
        val moved = family.movedFiles().filter { it in legacy && it !in keptBefore } + fromBackup.filter { it in item.moved }
        return item.copy(main = main, kind = family.kind.id, legacy = legacy, moved = moved.distinct())
    }

    /**
     * A note written already whose files say something newer than its archive (an edit or a new file since): back to
     * PLANNED with everything it has now. Files a killed run removed already come back first, else the new file would
     * be converted without them. Null when the archive holds all there is.
     */
    private fun replan(migrationId: String, item: MigrationItem, others: List<MigrationItem>): MigrationItem? {
        newFamd(migrationId, item)?.let { return besideNewFamd(migrationId, item, others, it) }
        if (newSidePages(item) != null) return null
        val now = current(migrationId, item, others, last = true) ?: return null
        val newer = now.legacy.filter { (file, hash) -> item.legacy[file] != hash }
        // Handwriting that is not this note's any more (11.3): its archive is written again without it, and the file stays.
        val another = ownFamdOf(item)?.let { it !in now.legacy && exists(it) && ruledNow(item, others)?.famd != null } == true
        if (newer.isEmpty() && !another) return null
        waitUnlessSettled(newer)
        for (file in item.moved) if (isGone(file)) putBack(migrationId, item, file)
        return current(migrationId, item, others)?.takeIf { it.main in it.legacy }?.copy(state = MigrationItemState.PLANNED)
    }

    /**
     * The side pages of [item] when they were saved after its PDF went and do not hold everything the archive has, or the
     * archive is not the one made here any more: they stay loose (FANOTE_FORMAT.md 11.3), else null.
     */
    private fun newSidePages(item: MigrationItem): String? {
        if (item.kind != FanoteKind.PDF.id || item.state != MigrationItemState.WRITTEN && item.state != MigrationItemState.VERIFIED) return null
        val side = pdfSidePagesPath(item.main)
        val hash = hashOf(side) ?: return null
        if (hash == item.legacy[side] || !isGone(item.main)) return null
        return side.takeUnless { ownArchive(item) && holdsAll(item, side, ENTRY_SIDE_PAGES) }
    }

    /**
     * [item] planned again because another of its files changed, while its `.famd` path holds a file that is not its own:
     * the note keeps its handwriting, with the bytes it was planned with, and the new file stays loose
     * (FANOTE_FORMAT.md 11.3). Null when nothing else changed.
     */
    private fun besideNewFamd(migrationId: String, item: MigrationItem, others: List<MigrationItem>, famd: String): MigrationItem? {
        val now = if (exists(item.main)) {
            for (file in item.moved) if (isGone(file)) putBack(migrationId, item, file)
            current(migrationId, item, others, last = true)?.takeIf { it.main == item.main && it.main in it.legacy } ?: return null
        } else {
            // A PDF that went: its side pages can still be saved, and go into its archive when they hold all it has.
            if (item.kind != FanoteKind.PDF.id || !ownArchive(item)) return null
            val side = pdfSidePagesPath(item.main)
            val hash = hashOf(side) ?: return null
            if (hash == item.legacy[side] || !holdsAll(item, side, ENTRY_SIDE_PAGES)) return null
            item.copy(legacy = LinkedHashMap(item.legacy).also { it[side] = hash }, moved = (item.moved + side).distinct())
                .also { backup(migrationId, it, listOf(side)) }
        }
        val changed = now.legacy.filter { (file, hash) -> file != famd && item.legacy[file] != hash }
        if (changed.isEmpty()) return null
        waitUnlessSettled(changed)
        val legacy = LinkedHashMap(now.legacy).also { it[famd] = item.legacy.getValue(famd) }
        return now.copy(legacy = legacy, moved = (now.moved + famd).distinct(), state = MigrationItemState.PLANNED)
    }

    /** Set by [run]: the list was planned by a version that did not take the `.famd` last. */
    private var olderList = false

    /** The archives this run wrote itself. */
    private val writtenHere = HashSet<String>()

    /**
     * The `.famd` of [item] when the one in the vault is not the one the note was planned with but a new file, else null
     * (desktop `newHandwriting`). A run removes the note itself first and its `.famd` last, so without the note its own one
     * is gone or about to go, and what is there now was made since: by the other note of this name, or by the sync. It is
     * also new when it repeats the text of the other note. A list of an older version took the `.famd` of a PDF first, with
     * the PDF still there, so for a note whose archive such a run wrote any other bytes count as new.
     *
     * A new one must not get into the archive, which has the note's own (as the backup does), and the archive must not be
     * made again because of it: the handwriting in it would be in the vault no more. It stays where it is and is converted
     * as what it is.
     */
    private fun newFamd(migrationId: String, item: MigrationItem): String? {
        val famd = item.legacy.keys.firstOrNull { it.endsWith(FAMD_EXTENSION, true) && !it.startsWith(".fanotes/") && it != item.main } ?: return null
        val found = hashOf(famd)
        if (famd in item.fromBackup) return famd.takeIf { found != item.legacy[famd] }
        if (found == null || found == item.legacy[famd]) return null
        // Also a note planned again after its archive was written.
        val written = item.contentHash != null
        // An older run may have taken the .famd already. While all else is there, only a file that lost nothing is an edit.
        if (olderList && written && item.target !in writtenHere &&
            !(item.moved.none(::isGone) && isStillItsFamd(migrationId, item, famd) && ownArchive(item) && holdsAll(item, famd, ENTRY_NOTE_FAMD))
        ) return famd
        return famd.takeIf { isGone(item.main) || !isStillItsFamd(migrationId, item, famd) }
    }

    private fun textsBeside(famd: String): List<String> =
        listOf(".md", ".markdown").map { famd.substringBeforeLast('.') + it }.filter(::exists)

    /** Whether the changed [famd] beside the note of [item] is still its handwriting, and not that of the other one. */
    private fun isStillItsFamd(migrationId: String, item: MigrationItem, famd: String): Boolean {
        val texts = textsBeside(famd)
        if (item.main.endsWith(".pdf", true)) return hasNoTypedText(famd) && texts.none { claimsFile(it, famd) } && !ofConvertedText(famd)
        claimant(texts, famd)?.let { return it.equals(item.main, true) }
        if (mirroredBefore(migrationId, item, famd)) return true
        // Beside a PDF, or where one went, ink that does not repeat the text is not the text's.
        return !exists(famd.substringBeforeLast('.') + ".pdf") && !ofConvertedPdf(famd)
    }

    /** Whether [famd] repeats the text [item] had when its files were looked at, or carries its ink line. */
    private fun mirroredBefore(migrationId: String, item: MigrationItem, famd: String): Boolean {
        val hash = item.legacy[item.main] ?: return false
        return backupOf(migrationId, item.main, hash)?.let { claimsFile(it, famd) } == true
    }

    /**
     * A file of [item] stays in the vault when a new `.famd` beside it belongs with it, so that both become one note: the
     * PDF and its side pages with a drawing that no text claims (it was made on them), a text with the drawing that
     * repeats it. Only an older list leaves such a state.
     */
    private fun isStillNeeded(migrationId: String, item: MigrationItem, file: String): Boolean {
        val pdf = item.kind == FanoteKind.PDF.id
        if (file != item.main && !(pdf && file.startsWith(PDF_SIDE_DIR))) return false
        if (isGone(item.main)) return false
        val famd = newFamd(migrationId, item)?.takeIf(::exists) ?: return false
        return if (pdf) hasNoTypedText(famd) && textsBeside(famd).none { claimsFile(it, famd) } && !ofConvertedText(famd) else mirrors(file, famd)
    }

    /** The note itself goes first, its `.famd` last (desktop order): without the note, a `.famd` found there is a new one. */
    private fun removalOrder(item: MigrationItem): List<String> = item.moved.sortedBy {
        when {
            it == item.main -> 0
            it.endsWith(FAMD_EXTENSION, true) && !it.startsWith(".fanotes/") -> 2
            else -> 1
        }
    }

    /**
     * What the archive of [item] is written from besides the files in the vault, when a new `.famd` lies there: the planned
     * bytes of it and of the files that went, from the backup (desktop `loadBytes`).
     */
    private fun ownFromBackup(migrationId: String, item: MigrationItem): Map<String, String> {
        val famd = newFamd(migrationId, item) ?: return emptyMap()
        if (!exists(item.main) && item.contentHash == null) return emptyMap()
        val kept = item.legacy.filter { (file, hash) -> hashOf(file) != hash }.keys
        // The new .famd and files a run removed. Anything else that differs is an edit and is looked at again, but beside
        // a PDF that went: there the planned bytes count, and what was saved since stays loose.
        if (exists(item.main) && kept.any { it != famd && !isGone(it) }) return emptyMap()
        return kept.associateWith { plannedBytes(migrationId, item, it) ?: return emptyMap() }
    }

    /** Where the bytes [file] was planned with are: in the backup, else taken out of the archive written before into it. */
    private fun plannedBytes(migrationId: String, item: MigrationItem, file: String): String? {
        val hash = item.legacy[file] ?: return null
        item.fromBackup[file]?.takeIf { hashOf(it) == hash }?.let { return it }
        backupOf(migrationId, file, hash)?.let { return it }
        val name = familyOfItem(item).entryMap().entries.firstOrNull { it.value == file }?.key ?: return null
        workDir.mkdirs()
        val temp = File(workDir, "migration-${java.util.UUID.randomUUID()}.tmp")
        try {
            if (ofArchive(item.target) { archive -> name in archive.names && FileOutputStream(temp).use { archive.copyTo(name, it) } == hash } != true) return null
            val path = backupPaths(migrationId, file).first { !exists(it) }
            return path.takeIf { io.createVerified(it, { FileInputStream(temp) }, temp.length(), hash) }
        } finally {
            temp.delete()
        }
    }

    /** Whether [file] holds everything the [entry] of the archive of [item] has (also: the archive has no such entry). */
    private fun holdsAll(item: MigrationItem, file: String, entry: String): Boolean {
        val now = textOf(file) ?: return false
        return ofArchive(item.target) { entry !in it.names || famdHoldsAll(it.read(entry).decodeToString(), now) } == true
    }

    /** What stays in the vault is not to be deleted elsewhere, whatever a cut-off run had announced for its path. */
    private fun unmarkKept() {
        // Handwriting and side pages stay with the notes that wait, also those a run had announced before it was cut off.
        val beside = (unplanned.keys + unclear).filter { isMigrationCandidate(it) }.flatMap { listOf(it.substringBeforeLast('.') + FAMD_EXTENSION, pdfSidePagesPath(it)) }
        for (file in (unplanned.keys + unclear + beside).toSet()) if (runCatching { io.exists(file) }.getOrDefault(false)) hooks.legacyRestored(file)
    }

    /**
     * Side pages saved for a PDF after it was converted stay where they are (FANOTE_FORMAT.md 11.3). Android shows side
     * pages nowhere, so they also become a page of handwriting in the list, once, and the run reports them.
     */
    private fun reportLooseSidePages(items: List<MigrationItem>) {
        fun find(folder: String): List<String> = look(folder) { io.list(folder) }.flatMap { if (it.directory) find(it.path) else listOf(it.path) }
        try {
            for (side in find(PDF_SIDE_DIR.trimEnd('/')).filter { it.endsWith(".pdf$FAMD_EXTENSION", true) }) {
                val pdf = side.removePrefix(PDF_SIDE_DIR).removeSuffix(FAMD_EXTENSION)
                if (items.any { it.state != MigrationItemState.REMOVED && side in it.legacy } || !convertedPdf(pdf)) continue
                val hash = hashOf(side) ?: continue
                // The archive has exactly these.
                if (archivesBeside(pdf).any { path -> ofArchive(path) { ENTRY_SIDE_PAGES in it.names && it.sha256Of(ENTRY_SIDE_PAGES) == hash } == true }) continue
                unplanned[side] = "Side pages of $pdf were saved after it was converted: they are not in its archive and stay as they are." +
                    showSidePages(pdf, side, hash)?.let { " A copy to look at is the page $it." }.orEmpty()
            }
        } catch (error: NoAnswer) {
            unplanned[PDF_SIDE_DIR] = error.message.orEmpty()
        }
    }

    /** The page made from the side pages [side]; its path is remembered, so one that was renamed or deleted is not made again. */
    private fun showSidePages(pdf: String, side: String, hash: String): String? {
        val shown = "$FANOTE_LEGACY_BACKUP_DIR/shown-side-pages/$hash"
        look(shown) { io.read(shown) }?.let { return it.decodeToString() }
        val stem = pdf.substringBeforeLast('.')
        val page = sidePagesAsHandwriting(textOf(side) ?: return null, stem.substringAfterLast('/'))?.encodeToByteArray() ?: return null
        val sha = streamSha256(page.inputStream()).first
        val path = "$stem (Konflikt ${sha.take(8)})$FAMD_EXTENSION"
        if (!exists(path) && !io.createVerified(path, { page.inputStream() }, page.size.toLong(), sha)) return null
        io.write(shown, path.encodeToByteArray())
        return path
    }

    private fun ownFamdOf(item: MigrationItem): String? =
        item.legacy.keys.firstOrNull { it.endsWith(FAMD_EXTENSION, true) && !it.startsWith(".fanotes/") && it != item.main }

    /** The entry of an archive that holds [file] of a note. */
    private fun entryOf(file: String) = if (file.startsWith(PDF_SIDE_DIR)) ENTRY_SIDE_PAGES else ENTRY_NOTE_FAMD

    private fun archiveHolds(item: MigrationItem, file: String): Boolean =
        ofArchive(item.target) { entryOf(file) in it.names && it.sha256Of(entryOf(file)) == item.legacy[file] } == true

    /**
     * [item] with the handwriting and side pages it has only in the backup by now noted as such: its `.famd` place holds
     * another note's file, or that note took it, or its side pages were saved over after its PDF went.
     */
    private fun noteOwn(migrationId: String, item: MigrationItem, others: List<MigrationItem>): MigrationItem {
        val taken = ArrayList<String>()
        ownFamdOf(item)?.let { famd ->
            val gone = hashOf(famd) == null && others.any { other -> other.legacy[famd]?.let { it != item.legacy[famd] } == true }
            if (gone || newFamd(migrationId, item) != null) taken.add(famd)
        }
        val side = pdfSidePagesPath(item.main)
        if (side in item.legacy && isGone(item.main) && hashOf(side) != item.legacy[side]) taken.add(side)
        for (file in (taken + item.fromBackup.keys).distinct()) {
            if (hashOf(file) != item.legacy[file] && plannedBytes(migrationId, item, file) == null) reportLost(item, file)
        }
        val found = taken.filter { it !in item.fromBackup }.mapNotNull { file -> backupOf(migrationId, file, item.legacy.getValue(file))?.let { file to it } }
        return if (found.isEmpty()) item else item.copy(fromBackup = item.fromBackup + found)
    }

    /** Whether the handwriting [text] at the note's own place would be taken for the note's, and not for that of the other one. */
    private fun knownAsOwn(item: MigrationItem, text: String): Boolean {
        if (item.kind == FanoteKind.PDF.id) return stripFamdPayload(text).replace(HIDDEN_COMMENT, "").isBlank()
        if (claims(textOf(item.main) ?: "", text)) return true
        val pdf = item.main.substringBeforeLast('.') + ".pdf"
        return !exists(pdf) && !convertedPdf(pdf)
    }

    /** The names a file of [item] can get in the vault, the best one first. */
    private fun placesFor(item: MigrationItem, file: String, text: String, stranger: Boolean): Sequence<String> = sequence {
        val side = file.startsWith(PDF_SIDE_DIR)
        // Beside another document of the name it would be taken for that one's.
        if (!stranger && (side || knownAsOwn(item, text))) yield(file)
        val folder = item.main.substringBeforeLast('/', "").let { if (it.isEmpty()) "" else "$it/" }
        // Room for the label, also for the name of the archive it becomes.
        var stem = item.main.substringAfterLast('/').substringBeforeLast('.')
        while (stem.toByteArray().size > 200) stem = stem.substring(0, stem.offsetByCodePoints(stem.length, -1))
        for (number in 1..999) {
            val name = "$folder$stem (${if (side) OWN_SIDE else OWN_PAGE}${if (number == 1) "" else " $number"})"
            if (side) yield("$PDF_SIDE_DIR$name.pdf$FAMD_EXTENSION")
            else if ((NOTE_EXTENSIONS - FAMD_EXTENSION + FANOTE_EXTENSION).none { exists(name + it) }) yield(name + FAMD_EXTENSION)
        }
    }

    /**
     * A note that is not converted after all: what it has from the backup only goes back into the vault, to its place, or
     * under a name of its own when another file is there. Nothing is written over, and what an archive holds or what was
     * put there once is not put there again. [record] writes the list, with the name before the file is there; [placed] is
     * told every name that is not the file's own. With another document under the name of the note ([stranger]) no file
     * goes to its own place, and what the archive holds comes back too: that archive is written anew.
     */
    private fun giveBack(
        migrationId: String,
        item: MigrationItem,
        record: (MigrationItem) -> Unit,
        stranger: Boolean = false,
        only: Set<String>? = null,
        placed: (String, String) -> Unit,
    ): MigrationItem {
        unmarkCopies(item)
        var next = item
        val another by lazy { stranger || exists(item.main) && !isStillThatNote(migrationId, item) }
        fun settled(file: String, place: String, hash: String) {
            hooks.legacyRestored(place)
            next = next.copy(back = next.back + (file to place), giving = next.giving - file)
            record(next)
            if (place == file) return
            // Android shows side pages nowhere.
            val page = if (file.startsWith(PDF_SIDE_DIR)) showSidePages(item.main, place, hash) else null
            placed(file, page ?: place)
        }
        for ((file, from) in item.fromBackup) {
            if (only != null && file !in only) continue
            val hash = item.legacy[file] ?: continue
            // Put back at its old place, untouched since, and another document has the name by now: it moves on.
            val stray = (next.back[file] ?: next.giving[file]) == file && hashOf(file) == hash && another
            if (!stray) {
                // What was put back at its old place is left as it is there, and stays deleted when the user deletes it.
                if (next.back[file] == file) continue
                // A copy counts only while it is there: the list can name one that was taken away since.
                if (liesInVault(next, file) || !stranger && archiveHolds(item, file)) continue
                // A run that was killed had put it there: that copy is it.
                val begun = next.giving[file]
                if (begun != null && hashOf(begun) == hash) {
                    settled(file, begun, hash)
                    continue
                }
            }
            val backup = from.takeIf { hashOf(it) == hash } ?: plannedBytes(migrationId, item, file)
            if (backup == null) {
                reportLost(item, file)
                continue
            }
            val text = textOf(backup) ?: throw NoAnswer(backup)
            for (place in placesFor(next, file, text, another)) {
                val there = hashOf(place)
                if (there != null && there != hash) continue
                if (stray) {
                    // Not under an editor or a save. The list keeps the old place until it is cleared: a kill leaves both.
                    claim(item)
                    waitUnlessSettled(mapOf(file to hash))
                } else if (next.giving[file] != place) {
                    next = next.copy(giving = next.giving + (file to place))
                    record(next)
                }
                if (there == null && !io.createVerified(place, { io.openInput(backup) ?: throw NoAnswer(backup) }, io.size(backup), hash)) continue
                if (stray) clearOldPlace(file, hash, place)
                settled(file, place, hash)
                break
            }
        }
        return next
    }

    /** [file] lies at [place] now: its old place is cleared, with the hash read last before the delete, as everywhere. */
    private fun clearOldPlace(file: String, hash: String, place: String) {
        hooks.legacyRemoved(file, place)
        // Saved meanwhile: that stays, and counts for the document that has the name.
        if (hashOf(file) != hash) return hooks.legacyRestored(file)
        deleteProblem(file)?.let {
            hooks.legacyRestored(file)
            throw it
        }
    }

    /**
     * Writes a removed legacy file again: from the backup, else from the archive. A file somebody wrote there meanwhile
     * stays. What the note reads from the backup is never written here: its place was not the note's in this run, and a
     * run that is cut off would leave it beside whatever takes the name.
     */
    private fun putBack(migrationId: String, item: MigrationItem, file: String) {
        if (file in item.fromBackup) return
        val hash = item.legacy[file] ?: return
        val backup = backupOf(migrationId, file, hash)
        if (backup != null) {
            if (!io.createVerified(file, { io.openInput(backup) ?: throw NoAnswer(backup) }, io.size(backup), hash)) return
        } else {
            val name = familyOfItem(item).entryMap().entries.firstOrNull { it.value == file }?.key ?: return
            workDir.mkdirs()
            val temp = File(workDir, "migration-${java.util.UUID.randomUUID()}.tmp")
            try {
                val found = ofArchive(item.target) { archive -> name in archive.names && FileOutputStream(temp).use { archive.copyTo(name, it) } == hash }
                if (found != true || !io.createVerified(file, { FileInputStream(temp) }, temp.length(), hash)) return
            } finally {
                temp.delete()
            }
        }
        hooks.legacyRestored(file)
    }

    /** True when the archive at the target is the one this conversion wrote: nobody edited it since. */
    private fun ownArchive(item: MigrationItem): Boolean =
        item.contentHash != null && ofArchive(item.target) { it.actualContentHash() } == item.contentHash

    /** An archive edited since it was written is never replaced: the note that changed as well gets a name beside it. */
    private fun withFreeTarget(item: MigrationItem, others: List<MigrationItem>): MigrationItem {
        if (item.contentHash == null || isGone(item.target) || ownArchive(item)) return item
        val taken = others.mapTo(HashSet()) { it.target.lowercase() }
        val stem = item.main.substringBeforeLast('.')
        val target = generateSequence(2) { it + 1 }.map { "$stem ($it)$FANOTE_EXTENSION" }.first { it.lowercase() !in taken && isGone(it) }
        return item.copy(target = target, contentHash = null)
    }

    /**
     * Moves one note through planned -> written -> verified -> removed; each step is safe to repeat. The files are
     * looked at again right before the archive is written and right before they go: what changed meanwhile is written
     * first. [save] records a note that starts over at once, so a kill never leaves the journal behind its archive.
     * Null when there is no such note any more.
     */
    private fun convertItem(migrationId: String, start: MigrationItem, others: List<MigrationItem>, save: () -> Unit, update: (MigrationItem) -> Unit): MigrationItem? {
        var item = start
        // Resumed just before the removal: since then the archive may have been renamed and another one put there.
        var resumed = start.state == MigrationItemState.VERIFIED
        // Its archive was there before this turn: the document at its name can be another one by now.
        var archivedBefore = resumed || start.state == MigrationItemState.WRITTEN
        fun step(next: MigrationItem) { item = next; update(next) }
        fun startOver(next: MigrationItem) { resumed = false; archivedBefore = false; step(withFreeTarget(next, others)); save() }
        fun strangersOut() = withoutStrangers(migrationId, item, archivedBefore) { step(it); save() }.let { if (it != item) { step(it); save() } }
        repeat(MIGRATION_REWRITES) {
            // Before anything else: what is in the backup only by now is noted, so that it can come back.
            noteOwn(migrationId, item, others).let { if (it != item) { step(it); save() } }
            strangersOut()
            withNewerInk(migrationId, item) { step(it); save() }.let { if (it != item) { step(it); save() } }
            if (item.state == MigrationItemState.PLANNED) {
                // Other files changed beside a new .famd: they are taken in, the note's own handwriting with them.
                newFamd(migrationId, item)?.let { famd -> besideNewFamd(migrationId, item, others, famd)?.let { step(it); save() } }
                val kept = ownFromBackup(migrationId, item)
                val now = if (kept.isNotEmpty()) item else current(migrationId, item, others)?.takeIf { it.main in it.legacy }
                // Its files changed since a killed run wrote its archive: that is only known by the files of then.
                val before = if (now != item) adoptExisting(migrationId, item) else null
                if (now != null && before == null) {
                    // A note written before was settled when it started over; files put back for it are new on disk.
                    if (now.contentHash == null) waitUnlessSettled(now.legacy.filterKeys { it !in now.fromBackup || !isGone(it) })
                    // Saved before the archive is written: after a kill the archive is known by exactly these files.
                    if (now != item) { step(now); save() }
                }
                // Without its files the note is gone, unless a killed run had converted it: the archive says so.
                val adopted = before ?: adoptExisting(migrationId, item)
                if (adopted != null) {
                    // Another device may have written it: what goes here is in the backup here too.
                    backup(migrationId, item, item.moved.filter { hashOf(it) == item.legacy[it] })
                    if (adopted.state == MigrationItemState.VERIFIED) resumed = true
                    archivedBefore = true
                    step(adopted)
                } else {
                    if (now == null) {
                        // The note is gone: what it had from the backup only is in no file of the vault.
                        val given = giveBack(migrationId, item, { step(it); save() }) { _, place -> unplanned[place] = "${item.main} is gone. Handwriting it had is now $place." }
                        // Listed on while something lies at its old place: another document can get the name, and it moves then.
                        if (given.back.none { (file, place) -> file == place && exists(file) }) return null
                        step(given.copy(state = MigrationItemState.FAILED, error = "${item.main} is gone"))
                        return item
                    }
                    item = withFreeTarget(item, others)
                    backup(migrationId, item)
                    // Also when the note's text was saved since: what is not at its place is still read from the backup.
                    val from = kept + item.fromBackup.keys.filter { it in item.legacy && it !in kept && isGone(it) }
                        .mapNotNull { file -> plannedBytes(migrationId, item, file)?.let { file to it } }
                    val (hash, _) = writeArchiveFor(item, from)
                    // Written with the .famd from the backup, the one in the vault is as new to it as before.
                    if (from.isEmpty()) writtenHere.add(item.target) else writtenHere.remove(item.target)
                    step(item.copy(state = MigrationItemState.WRITTEN, contentHash = hash))
                }
            }
            if (item.state == MigrationItemState.WRITTEN) {
                try {
                    verify(item)
                } catch (error: IllegalStateException) {
                    // Saved while it was being packed: the archive holds neither version for sure.
                    startOver(replan(migrationId, item, others) ?: throw error)
                    return@repeat
                }
                step(item.copy(state = MigrationItemState.VERIFIED))
            }
            claim(item)
            // Before anything goes: a given-back copy that is open or was just saved makes the whole note wait.
            waitUnlessSettled(unchangedCopies(item))
            strangersOut()
            replan(migrationId, item, others)?.let { startOver(it); return@repeat }
            val stillHeld = !resumed || holdsNote(item)
            // An old file only goes while an archive holds it. Without one the old files are the note: it is written again.
            val held = if (stillHeld) null else heldFiles(item)
            val foreign = newFamd(migrationId, item)
            if (held != null && foreign == null && item.moved.any { !it.startsWith(WORKSHEETS_DIR) && it !in held && !isGone(it) }) {
                for (file in item.moved) if (isGone(file)) putBack(migrationId, item, file)
                startOver(item.copy(state = MigrationItemState.PLANNED))
                return@repeat
            }
            // Re-read the notes once a note with worksheet files is about to lose them: a note converted or edited since
            // the plan may change who still shows a file. The last look has just listed the pictures.
            val readers = if (item.moved.any { it.startsWith(WORKSHEETS_DIR) }) legacyWorksheetReaders(knownPictures()) else null
            var changed = false
            // Side pages saved while this run removes the PDF are a late save like any other; only after an earlier run
            // took the PDF do they stay loose when they do not hold all.
            val wentBefore = isGone(item.main)
            /** A `.famd` saved while the files go is the note's, as any late save, unless it is of the other note. */
            fun leftBeside(file: String) = file != item.main && file.endsWith(FAMD_EXTENSION, true) && !file.startsWith(".fanotes/") &&
                if (foreign != null) file == newFamd(migrationId, item) else !isStillItsFamd(migrationId, item, file)
            for (file in removalOrder(item)) {
                if (held != null && file !in held) continue
                if (file.startsWith(WORKSHEETS_DIR)) {
                    // A PDF or text that stays for its new .famd still shows its pictures.
                    if (isStillNeeded(migrationId, item, item.main)) continue
                    if (shownOutside(readers, file, item.legacy.keys - setOfNotNull(foreign))) continue
                    // Who shows a picture is only known of those in the list.
                    if (!isListed(file)) if (isGone(file)) continue else noAnswerFrom(file)
                }
                val hash = hashOf(file) ?: continue
                if (isStillNeeded(migrationId, item, file)) continue
                // Only a file still holding the converted bytes is removed; a newer edit is converted first.
                if (hash != item.legacy[file]) {
                    if (leftBeside(file) || wentBefore && file == newSidePages(item)) continue
                    // Beside a new .famd nothing is written anew: what else changed stays in the vault as well.
                    if (foreign != null) continue
                    // Made for the PDF of the same name since: that note takes it.
                    if (!item.main.endsWith(".pdf", true) && file.endsWith(FAMD_EXTENSION, true) && !file.startsWith(".fanotes/") && current(migrationId, item, others)?.legacy?.containsKey(file) == false) continue
                    changed = true
                    break
                }
                // The archive is not where it was: the file goes only with its backup.
                if (!stillHeld) backup(migrationId, item, listOf(file))
                // The old name points to its archive before the old file goes: no crash and no upload in between
                // ever finds the file gone without knowing where the note went.
                if (file == item.main) writeAliases(mapOf(file to oldNameTarget(item)))
                // From here on it is a file the conversion removes, no longer one that was put back.
                if (item.back[file] == file || item.giving[file] == file) {
                    step(item.copy(back = item.back - file, giving = item.giving - file))
                    save()
                }
                // The sync learns first: a removed legacy file is a delete of the conversion, never a file to bring back.
                hooks.legacyRemoved(file, item.target)
                // Both take time: the file goes only if its archive is still there and it is still the converted one. The
                // hash is the last call before the delete: a save in between would be lost.
                val there = file.startsWith(WORKSHEETS_DIR) || exists(item.target)
                val still = hashOf(file)
                if (still != null && still != hash) {
                    hooks.legacyRestored(file)
                    if (leftBeside(file)) continue
                    changed = true
                    break
                }
                val problem = if (there) deleteProblem(file) else NoAnswer(item.target)
                if (problem != null) {
                    hooks.legacyRestored(file)
                    throw problem
                }
                shownBy.remove(file)
                // Whoever follows the file is told of the archive only while it is the one made from it.
                if (stillHeld) {
                    if (!file.startsWith(".fanotes/")) archiveIdentity(io, item.target)?.let { gate.replaced(file, item.target, it) }
                    hooks.legacyGone(file, item.target)
                }
            }
            // Saved while the files went (no lock holds the sync or another app): the note comes back from the backup
            // and takes it in.
            // What went already comes back first, so that the note is planned with its own files (desktop `putBackRemoved`).
            if (changed) strangersOut()
            if (changed && foreign == null) for (file in item.moved) if (isGone(file)) putBack(migrationId, item, file)
            val late = listOfNotNull(item.main.substringBeforeLast('.') + FAMD_EXTENSION, pdfSidePagesPath(item.main).takeIf { item.main.endsWith(".pdf", true) })
            if (!changed && late.any(::exists)) replan(migrationId, item, others)?.let { startOver(it); return@repeat }
            if (!changed) {
                val done = dropCopies(item)
                // What stays in the vault is not to be deleted elsewhere, whatever a cut-off run had announced.
                // Not [isGone]: that lists the folder, and a note can have many pictures.
                for (file in item.moved) if (exists(file)) hooks.legacyRestored(file)
                step(done.copy(state = MigrationItemState.REMOVED))
                return item
            }
        }
        // It keeps changing: somebody is working on it.
        throw NoteInUse()
    }

    /** The given-back copies the archive of [item] has byte for byte and nobody changed: place -> hash. */
    private fun unchangedCopies(item: MigrationItem): Map<String, String> = (item.giving.entries + item.back.entries).mapNotNull { (file, place) ->
        val hash = item.legacy[file] ?: return@mapNotNull null
        (place to hash).takeIf { place != file && archiveHolds(item, file) && hashOf(place) == hash }
    }.toMap()

    /**
     * The unchanged copies go. The claim on the note is the lock of the app's loads and saves, and it is held from before
     * the last hash until after the delete. One that is open or was saved moments ago makes the note wait; one that was
     * changed stays as a page of its own. The list forgets them either way.
     */
    private fun dropCopies(item: MigrationItem): MigrationItem {
        for ((place, hash) in unchangedCopies(item)) {
            waitUnlessSettled(mapOf(place to hash))
            hooks.legacyRemoved(place, item.target)
            // The last call before the delete, as for every file: a save in between would be lost.
            if (hashOf(place) != hash) {
                hooks.legacyRestored(place)
                continue
            }
            deleteProblem(place)?.let {
                hooks.legacyRestored(place)
                throw it
            }
        }
        unmarkCopies(item)
        return item.copy(back = emptyMap(), giving = emptyMap())
    }

    /** A copy that is there stays: what a cut-off run had announced for its path is taken back. */
    private fun unmarkCopies(item: MigrationItem) {
        for (place in item.back.values + item.giving.values) if (exists(place)) hooks.legacyRestored(place)
    }

    /**
     * Deletes [file]; what went wrong when it is still there (a storage provider can refuse without a word). A picture
     * that stays is no note and does no harm, so it is not looked for: a note can have many.
     */
    private fun deleteProblem(file: String): NoAnswer? {
        val error = runCatching { io.delete(file) }.exceptionOrNull()
        if (error is MigrationKilled || error is Error) throw error
        if (error == null && file.startsWith(WORKSHEETS_DIR)) return null
        return if (exists(file)) NoAnswer(file, error, "deleted") else null
    }

    private fun backupPath(migrationId: String, file: String) = "$FANOTE_LEGACY_BACKUP_DIR/$migrationId/$file"

    /** The place of the backup of [file], then the places beside it for other bytes under that name (as the desktop names them). */
    private fun backupPaths(migrationId: String, file: String): Sequence<String> =
        sequenceOf(backupPath(migrationId, file)) + generateSequence(2) { it + 1 }.map { "$FANOTE_LEGACY_BACKUP_DIR/$migrationId/.alt-$it/$file" }

    /** The backup of [file] that holds [hash]; null when none does. */
    private fun backupOf(migrationId: String, file: String, hash: String): String? {
        for (path in backupPaths(migrationId, file)) {
            val there = hashOf(path) ?: return null
            if (there == hash) return path
        }
        return null
    }

    /**
     * Every legacy file that will be removed is copied to the backup first (and checked), 11.3 step 4. A backup is never
     * written over: other bytes under the same name get a place of their own. It is a copy, never a link to the file.
     */
    private fun backup(migrationId: String, item: MigrationItem, files: List<String> = item.moved) {
        for (file in files) {
            val hash = item.legacy[file] ?: continue
            val target = backupPaths(migrationId, file).first { !exists(it) || look(it) { sha(it) } == hash }
            if (exists(target)) continue
            val from = item.fromBackup[file]?.takeIf { hashOf(file) != hash } ?: file
            val size = look(from) { io.size(from) }
            if (!io.createVerified(target, { io.openInput(from) ?: throw NoAnswer(from) }, size, hash)) throw NoAnswer(target)
        }
    }

    /**
     * Resume after a kill: an archive at the target whose entries hold exactly the planned legacy bytes is this
     * conversion's own (or another leader's, which converts the same way), so it counts as written.
     * One that was edited since is known by the old name that points to it and the backup of the file that went.
     */
    private fun adoptExisting(migrationId: String, item: MigrationItem): MigrationItem? {
        if (!exists(item.target)) return null
        val names = familyOfItem(item).entryMap()
        val content = ofArchive(item.target) { archive ->
            val same = archive.names.filter { it != ENTRY_PREVIEW_PDF }.toSet() == names.keys && names.all { (name, path) -> archive.sha256Of(name) == item.legacy[path] }
            if (same) archive.actualContentHash() else ""
        }
        if (!content.isNullOrEmpty()) return item.copy(state = MigrationItemState.WRITTEN, contentHash = content)
        // The archive as this device wrote it is older than the plan, not edited since.
        val edited = content != null && !ownArchive(item) && isGone(item.main) && aliasesForSure()[item.main] == item.target &&
            item.legacy[item.main]?.let { backupOf(migrationId, item.main, it) } != null
        return if (edited) item.copy(state = MigrationItemState.VERIFIED, contentHash = EDITED_SINCE) else null
    }

    private fun familyOfItem(item: MigrationItem): LegacyFamily {
        val kind = FanoteKind.of(item.kind) ?: throw IllegalStateException("Unknown kind ${item.kind}")
        val files = item.legacy.keys
        return LegacyFamily(
            kind = kind,
            main = item.main,
            markdown = files.firstOrNull { (it.endsWith(".md", true) || it.endsWith(".markdown", true)) && !it.startsWith(".fanotes/") },
            famd = files.firstOrNull { it.endsWith(FAMD_EXTENSION, true) && !it.startsWith(".fanotes/") },
            pdf = files.firstOrNull { it.endsWith(".pdf", true) && !it.startsWith(".fanotes/") },
            sidePages = files.firstOrNull { it.startsWith(PDF_SIDE_DIR) },
            worksheets = files.filter { it.startsWith(WORKSHEETS_DIR) }.sorted(),
            assets = files.filter { it.startsWith(INK_ASSETS_DIR) }.sorted(),
        )
    }

    private fun entriesOf(item: MigrationItem, kept: Map<String, String> = emptyMap()): Triple<LegacyFamily, LinkedHashMap<String, FanoteEntryData>, LinkedHashMap<String, String>> {
        val family = familyOfItem(item)
        val entries = LinkedHashMap<String, FanoteEntryData>()
        val hashes = LinkedHashMap<String, String>()
        for ((name, file) in family.entryMap()) {
            val path = kept[file] ?: file
            val size = io.size(path)
            val hash = item.legacy.getValue(file)
            entries[name] = if (size <= 256 * 1024 && !isStoredByName(name)) {
                FanoteEntryData.Bytes(io.read(path) ?: throw java.io.IOException("$path is gone"))
            } else {
                FanoteEntryData.Stream(size, { io.openInput(path) ?: throw java.io.IOException("$path is gone") })
            }
            hashes[name] = hash
        }
        return Triple(family, entries, hashes)
    }

    /** `created` from the oldest, `modified` from the newest file of the family: a re-run writes the same bytes. */
    private fun writeArchiveFor(item: MigrationItem, kept: Map<String, String> = emptyMap()): Pair<String, Long> {
        val (family, entries, hashes) = entriesOf(item, kept)
        val times = family.files().map { io.mtime(kept[it] ?: it) }.filter { it > 0 }
        val created = isoMillis(times.minOrNull() ?: now())
        val modified = isoMillis(times.maxOrNull() ?: now())
        val preview: Pair<FanoteEntryData, FanotePreviewInput> = when {
            family.kind == FanoteKind.PDF -> {
                val pdf = entries.getValue(ENTRY_DOCUMENT_PDF)
                val bare = fanoteContentHash(mapOf(ENTRY_DOCUMENT_PDF to FanoteEntryRecord(hashes.getValue(ENTRY_DOCUMENT_PDF), pdf.size)))
                pdf to FanotePreviewInput.Source(bare)
            }
            else -> {
                val rendered = runCatching { renderPreview?.invoke(io, item.main) }.getOrNull()
                FanoteEntryData.Bytes(rendered ?: placeholderPreviewPdf()) to FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE)
            }
        }
        val input = FanoteStreamInput(
            kind = family.kind.id,
            title = item.target.substringAfterLast('/').removeSuffix(FANOTE_EXTENSION),
            created = created,
            modified = modified,
            generator = generator,
            entries = entries + (ENTRY_PREVIEW_PDF to preview.first),
            preview = preview.second,
            legacyExtension = family.legacyExtension,
        )
        workDir.mkdirs()
        val temp = File(workDir, "migration-${java.util.UUID.randomUUID()}.tmp")
        try {
            val (manifest, size) = FileOutputStream(temp).use { out ->
                val buffered = java.io.BufferedOutputStream(out, 256 * 1024)
                val result = writeFanoteTo(input, buffered)
                buffered.flush()
                out.fd.sync()
                result
            }
            // Saved since its files were looked at: after a kill nobody would know an archive with these files for ours.
            if (hashes.any { (name, hash) -> manifest.entries[name]?.sha256 != hash }) throw NoteInUse()
            verifyArchiveFile(temp, manifest.contentHash)
            val sha = FileInputStream(temp).use { streamSha256(it).first }
            claim(item)
            // Opened, changed or moved away and closed again while it was packed: no archive with the old content appears.
            if (item.legacy.any { (file, hash) -> hashOf(kept[file] ?: file) != hash }) throw NoteInUse()
            val there = exists(item.target)
            if (there) {
                // A rerun, or another device took over the lease: an archive with the same bytes is accepted as written.
                if (hashOf(item.target) == sha) return manifest.contentHash to size
                // Our own archive of this note from before its last change is replaced in place.
                if (!ownArchive(item)) throw IllegalStateException("${item.target} already exists with other content")
            }
            try {
                if (there) io.writeVerified(item.target, { FileInputStream(temp) }, size, sha)
                // An archive the look before did not see is never written over.
                else if (!io.createVerified(item.target, { FileInputStream(temp) }, size, sha)) throw NoAnswer(item.target)
            } catch (error: java.io.IOException) {
                // Written, but not read back: the next pass looks at it again.
                if (exists(item.target)) throw NoAnswer(item.target, error)
                throw error
            }
            return manifest.contentHash to size
        } finally {
            temp.delete()
        }
    }

    /** Opens the written archive and compares every entry with the legacy file it came from (11.3 step 5). */
    private fun verify(item: MigrationItem) {
        val names = familyOfItem(item).entryMap()
        val (found, content) = ofArchive(item.target) { archive -> names.keys.filter { it in archive.names }.associateWith(archive::sha256Of) to archive.actualContentHash() }
            ?: throw IllegalStateException("${item.target} cannot be opened")
        for ((name, path) in names) if (found[name] != item.legacy.getValue(path)) throw IllegalStateException("${item.target}: $name differs from $path")
        if (item.contentHash != null && content != item.contentHash) throw IllegalStateException("${item.target} changed")
    }

    /** Files of [item] the archive at its place holds byte for byte, right now. */
    private fun heldFiles(item: MigrationItem): Set<String> = ofArchive(item.target) { archive ->
        familyOfItem(item).entryMap().filter { (name, file) -> name in archive.names && archive.sha256Of(name) == item.legacy[file] }.values.toSet()
    }.orEmpty()

    private fun holdsNote(item: MigrationItem): Boolean = try {
        verify(item)
        true
    } catch (_: IllegalStateException) {
        false
    }

    /**
     * Converted notes without an alias: a run of an earlier version that stopped in between wrote none. Only an archive
     * that still holds exactly what was converted gets one; another note may have its name by now.
     */
    private fun missingAliases(items: List<MigrationItem>): Map<String, String> {
        val known = noteAliases(io)
        return items.filter { it.state == MigrationItemState.REMOVED && it.main !in known }
            .filter { item -> item.contentHash != null && openVaultFanote(io, item.target)?.use { it.actualContentHash() } == item.contentHash }
            .associate { it.main to it.target }
    }

    private fun aliasesForSure(): Map<String, String> {
        if (look(FANOTE_ALIASES_PATH) { io.read(FANOTE_ALIASES_PATH) } == null && exists(FANOTE_ALIASES_PATH)) throw NoAnswer(FANOTE_ALIASES_PATH)
        return noteAliases(io)
    }

    private fun aliasListReadable(): Boolean =
        runCatching { !io.exists(FANOTE_ALIASES_PATH) || io.read(FANOTE_ALIASES_PATH) != null }.getOrDefault(false)

    private class AliasListFailed(cause: Throwable) : java.io.IOException("$FANOTE_ALIASES_PATH could not be written", cause)

    private fun writeAliases(aliases: Map<String, String>) {
        if (aliases.isEmpty()) return
        try {
            mergeAliases(aliases)
        } catch (error: Exception) {
            throw AliasListFailed(error)
        }
    }

    /** A damaged list reads as an empty one; its text is kept beside the new one, as for the trash and history indexes. */
    private fun keepDamagedAliasList(raw: ByteArray) {
        val first = io.read(FANOTE_ALIASES_UNREADABLE_PATH)
        if (first?.contentEquals(raw) == true) return
        val keep = if (first == null && !io.exists(FANOTE_ALIASES_UNREADABLE_PATH)) FANOTE_ALIASES_UNREADABLE_PATH
        else FANOTE_ALIASES_UNREADABLE_PATH.removeSuffix(".json") + "-" + now() + ".json"
        io.write(keep, raw)
    }

    private fun mergeAliases(aliases: Map<String, String>) {
        val raw = io.read(FANOTE_ALIASES_PATH)
        // Writing over a list that cannot be read now would drop every alias in it.
        if (raw == null && io.exists(FANOTE_ALIASES_PATH)) throw java.io.IOException("$FANOTE_ALIASES_PATH cannot be read")
        val existing = raw?.decodeToString()?.let { runCatching { parseJson(it) as? JsonValue.Obj }.getOrNull() }
        if (raw != null && raw.isNotEmpty() && existing?.obj("aliases") == null) keepDamagedAliasList(raw)
        val map = LinkedHashMap<String, JsonValue>()
        existing?.obj("aliases")?.fields?.let { map.putAll(it) }
        val known = noteAliases(io)
        var changed = false
        for ((from, to) in aliases) {
            // Two notes claim one old name: it stays with the first while that note is there, or a link of the first
            // would lead to the second.
            val first = known[from]
            if (first != null && (first == to || !isGone(first))) continue
            map[from] = jsonString(to)
            changed = true
        }
        if (!changed) return
        val root = JsonValue.Obj()
        root.put("v", jsonNumber(1.0))
        root.put("aliases", JsonValue.Obj(LinkedHashMap(map.toSortedMap())))
        io.write(FANOTE_ALIASES_PATH, root.stringify().encodeToByteArray())
    }

    /** Synced metadata that names notes by path follows them (11.3 step 7); unreadable files are left alone. */
    private fun rewriteMetadata(moves: Map<String, String>) {
        if (moves.isEmpty()) return
        for (path in listOf(".fanotes/file-colors.json", ch.fasrv.fanotes.desk.SUBJECT_BOOKS_PATH)) {
            val text = io.read(path)?.decodeToString() ?: continue
            val root = runCatching { parseJson(text) }.getOrNull() ?: continue
            val (next, changed) = rewritePaths(root, moves)
            if (changed) io.write(path, next.stringify().encodeToByteArray())
        }
        rewriteCalendarNotePaths(moves)
    }

    /** `notePath` values in the calendar, which by now may itself be an archive (`Kalender.fanote`). */
    private fun rewriteCalendarNotePaths(moves: Map<String, String>) {
        val legacy = ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH
        val text = runCatching { readManagedNote(io, legacy) }.getOrNull()?.decodeToString() ?: return
        var next = text
        for ((from, to) in moves) {
            next = next.replace("\"notePath\":${jsonString(from).stringify()}", "\"notePath\":${jsonString(to).stringify()}")
        }
        if (next != text) writeManagedNote(io, legacy, next.encodeToByteArray(), generator, isoMillis(now()))
    }

    /**
     * Undoes the conversion ("Umwandlung rückgängig machen", 11.5): unchanged notes get their backup back, edited ones
     * are written as their legacy family from the current archive, and that archive goes into the backup. Nothing is
     * written over: a note whose name is taken (another note of the same name, a newer file) comes back whole under a
     * free name, with its own handwriting. An archive goes only when every file of its note is in the vault and
     * checked, and a run that was killed goes on where it stopped. As in the conversion, nothing is decided from a look
     * that fails: the note keeps its archive, is reported as failed, and the next "convert back" takes it.
     */
    fun revert(): RevertReport {
        io.settleInterruptedWrites()
        val current = journalForSure()
        val journals = ArrayList<Pair<MigrationJournal, (MigrationJournal) -> Unit>>()
        if (current != null && !current.reverted) journals.add(current to ::writeJournal)
        val failed = ArrayList<Pair<String, String>>()
        for (earlier in earlierJournals(current?.id) { path, why -> failed.add(path to why) }) journals.add(earlier to { io.write(earlierJournalPath(it.id), it.toJson().encodeToByteArray()) })
        val names = RevertNames(journals.flatMap { it.first.items })
        // A note a run gave up and a later one converted: the later list has it, and the earlier one writes nothing for it.
        val converted = journals.flatMap { (journal, _) -> journal.items.filter { it.contentHash != null }.map { it.main.lowercase() to journal.startedAt } }
        var restored = 0
        var rewritten = 0
        val renamed = LinkedHashMap<String, String>()
        for ((journal, save) in journals) {
            ownJournal = if (journal === current) FANOTE_MIGRATION_JOURNAL else earlierJournalPath(journal.id)
            val report = try {
                revertJournal(journal, names, save) { item ->
                    item.contentHash == null && (item.state == MigrationItemState.PLANNED || item.state == MigrationItemState.FAILED) &&
                        converted.any { (main, startedAt) -> main == item.main.lowercase() && startedAt > journal.startedAt }
                }
            } catch (error: Exception) {
                if (journal === current || error is MigrationKilled) throw error
                failed.add(ownJournal to (error.message ?: error.javaClass.simpleName))
                continue
            } finally {
                ownJournal = FANOTE_MIGRATION_JOURNAL
            }
            restored += report.restored; rewritten += report.rewritten; failed += report.failed; renamed += report.renamed
        }
        return RevertReport(restored, rewritten, failed, renamed)
    }

    /** The names "convert back" must keep apart: those the notes had before, and those this run has written. */
    private class RevertNames(items: List<MigrationItem>) {
        /** Lower-case path -> the hashes the files of that name had when they were converted. */
        val before: Map<String, Set<String>> = items.flatMap { it.legacy.entries }.groupBy({ it.key.lowercase() }, { it.value }).mapValues { it.value.toSet() }
        val written = HashSet<String>()

        /** The folders of the pictures and ink records as this run listed them, once: they hold those of every note. */
        val shared = HashMap<String, Set<String>>()
    }

    /** Whether the picture or ink record [path] is there. The listing may be old, so what is written is only ever created. */
    private fun sharedIsThere(path: String, names: RevertNames): Boolean {
        if (exists(path)) return true
        val folder = path.substringBeforeLast('/')
        val listed = names.shared.getOrPut(folder) { look(folder) { io.list(folder) }.mapTo(HashSet()) { it.path } }
        if (path in listed || !exists(ownJournal)) throw NoAnswer(path)
        return false
    }

    /** One file "convert back" puts into the vault. [shared]: a picture or ink record other notes may show too. */
    private class Back(val path: String, val sha: String, val shared: Boolean, val open: () -> java.io.InputStream, val size: Long)

    private fun revertJournal(journal: MigrationJournal, names: RevertNames, save: (MigrationJournal) -> Unit, superseded: (MigrationItem) -> Boolean): RevertReport {
        var restored = 0
        var rewritten = 0
        val failed = ArrayList<Pair<String, String>>()
        val renamed = LinkedHashMap<String, String>()
        val items = journal.items.toMutableList()
        val moves = LinkedHashMap<String, String>()
        // Unchanged notes first: they take their own names back. Those without an archive come last: a note a killed run
        // was in the middle of writing still has one, and has to go on under its name before others are claimed.
        val order = items.indices.map { it to if (superseded(items[it])) RevertState.SKIP else revertState(journal.id, items[it]) }.sortedBy {
            when (it.second) {
                RevertState.UNCHANGED -> 0
                RevertState.GONE -> 2
                else -> 1
            }
        }
        for ((index, state) in order) {
            var item = items[index]
            if (state == RevertState.SKIP) {
                // Never converted: what it was planned with and lost its place since comes back as a page, reported as renamed.
                if ((item.state == MigrationItemState.PLANNED || item.state == MigrationItemState.FAILED) && !superseded(item)) {
                    try {
                        val others = items.filterIndexed { other, _ -> other != index }
                        val record = { next: MigrationItem ->
                            items[index] = next
                            save(journal.copy(items = items.toList()))
                        }
                        items[index] = giveBack(journal.id, noteOwn(journal.id, item, others), record) { file, place -> renamed[file] = place }
                    } catch (error: Exception) {
                        if (error is MigrationKilled) throw error
                        failed.add(item.main to (error.message ?: error.javaClass.simpleName))
                    } finally {
                        gate.converted()
                    }
                }
                continue
            }
            try {
                // Its archive goes at the end: not under an editor, and nobody opens it until its old files are back.
                if (!gate.convert(namesOf(item) + listOfNotNull(item.revertTo), inUse)) throw NoteInUse()
                // It may have been edited, or replaced by the sync, while the notes before it were put back. What the storage
                // did not say it is asked again, and the note's failure then names the file.
                val seen = if (state == RevertState.GONE) null else hashOf(item.target)
                val now = if (state == RevertState.UNCHANGED || state == RevertState.UNKNOWN) stateOf(journal.id, item) else state
                if (now == RevertState.SKIP) continue
                val parked = "$FANOTE_LEGACY_BACKUP_DIR/${journal.id}/${item.target}"
                // A killed run had already moved the archive away: the note is in the vault.
                if (now == RevertState.GONE && (!isGone(parked) || item.revertTo?.let { !isGone(it) } == true)) {
                    items[index] = item.copy(state = MigrationItemState.REVERTED)
                    moves[item.target] = item.revertTo ?: item.main
                    continue
                }
                val temps = ArrayList<File>()
                // A picture whose id holds another one by now stays as it is; this note's own is in the archive.
                var otherPicture = false
                try {
                    val (main, files) = place(journal.id, item, now, names, temps)
                    if (main != item.main) {
                        item = item.copy(revertTo = main)
                        items[index] = item
                        save(journal.copy(items = items.toList()))
                        renamed[item.main] = main
                    }
                    val there = ArrayList<String>()
                    for (file in files) {
                        // [isFree] asks neither for the pictures and ink records nor for the folder of the side pages.
                        val isThere = when {
                            file.shared -> sharedIsThere(file.path, names)
                            file.path.startsWith(PDF_SIDE_DIR) -> !isGone(file.path)
                            else -> exists(file.path)
                        }
                        if (isThere) {
                            if (sha(file.path) == file.sha) there.add(file.path) else if (file.shared) otherPicture = true
                            continue
                        }
                        // Never over a file the looks did not show: the storage itself says whether the name is free.
                        if (!io.createVerified(file.path, file.open, file.size, file.sha)) throw NoAnswer(file.path)
                        there.add(file.path)
                    }
                    for (file in files) {
                        if (!io.exists(file.path) || (!file.shared && sha(file.path) != file.sha)) {
                            throw IllegalStateException("${file.path} was not written correctly")
                        }
                    }
                    names.written.addAll(files.map { it.path })
                    there.forEach(hooks::legacyRestored)
                    dropLeftover(item, files, names)
                } finally {
                    temps.forEach { it.delete() }
                }
                if (now != RevertState.GONE) {
                    // Edited since, without a complete backup, or with a picture the vault does not hold as it was: the
                    // archive is kept in the backup, it is never just deleted. (Kept once too often does no harm.)
                    otherPicture = otherPicture || item.legacy.any { (file, hash) -> file !in item.moved && look(file) { sha(file) } != hash }
                    if (now == RevertState.EDITED || otherPicture) park(item.target, parked)
                    // The sync learns first (a mark on a file that stays does nothing), which takes time: the hash is the last
                    // call before the delete.
                    hooks.archiveRemoved(item.target)
                    if (hashOf(item.target) != seen) throw IllegalStateException("${item.target} was changed meanwhile")
                    io.delete(item.target)
                    if (now == RevertState.UNCHANGED) restored += 1 else rewritten += 1
                }
                items[index] = item.copy(state = MigrationItemState.REVERTED)
                moves[item.target] = item.revertTo ?: item.main
            } catch (error: MigrationKilled) {
                throw error
            } catch (error: Exception) {
                failed.add(item.main to (error.message ?: error.javaClass.simpleName))
            } finally {
                gate.converted()
            }
        }
        rewriteMetadata(moves)
        save(journal.copy(items = items, reverted = failed.isEmpty()))
        return RevertReport(restored, rewritten, failed, renamed)
    }

    /** [UNKNOWN]: the storage did not say. */
    private enum class RevertState { SKIP, GONE, UNCHANGED, EDITED, UNKNOWN }

    private fun revertState(migrationId: String, item: MigrationItem): RevertState = try {
        stateOf(migrationId, item)
    } catch (_: NoAnswer) {
        RevertState.UNKNOWN
    }

    private fun stateOf(migrationId: String, item: MigrationItem): RevertState {
        // The journal is written every few notes only: after a kill a note may be further than it says.
        // With the backup of a file there, an archive at the target is this conversion's, also when the old files are (still
        // or again) beside it: left out, it would stay `.fanote` with what was written in it since, and nobody would say so.
        fun begun() = item.moved.any { !isGone(backupPath(migrationId, it)) && (isGone(it) || !isGone(item.target)) }
        return when (item.state) {
            MigrationItemState.REVERTED -> RevertState.SKIP
            MigrationItemState.PLANNED, MigrationItemState.FAILED -> if (begun()) archiveState(migrationId, item) else RevertState.SKIP
            else -> archiveState(migrationId, item)
        }
    }

    private fun archiveState(migrationId: String, item: MigrationItem): RevertState {
        if (isGone(item.target)) return RevertState.GONE
        val hash = item.contentHash ?: try {
            adoptExisting(migrationId, item)?.contentHash
        } catch (error: Exception) {
            if (error is NoAnswer) throw error
            null
        }
        val unchanged = hash != null && ofArchive(item.target) { it.actualContentHash() } == hash
        // The backup must hold every removed file exactly (or the file must still be in the vault as it was).
        val whole = item.moved.all { file -> item.legacy[file]?.let { backupOf(migrationId, file, it) } != null || hashOf(file) == item.legacy[file] }
        return if (unchanged && whole) RevertState.UNCHANGED else RevertState.EDITED
    }

    /** The files of [item] as they are to be written back, under its own name or, when that is taken, a free one. */
    private fun place(migrationId: String, item: MigrationItem, state: RevertState, names: RevertNames, temps: MutableList<File>): Pair<String, List<Back>> {
        val folder = item.main.substringBeforeLast('/', "")
        val oldStem = item.main.substringBeforeLast('.')
        val ending = item.main.substring(oldStem.length)
        fun shared(path: String) = path.startsWith(WORKSHEETS_DIR) || path.startsWith(INK_ASSETS_DIR)
        val files: (String) -> List<Back> = if (state == RevertState.EDITED) {
            val archive = openVaultFanote(io, item.target) ?: throw IllegalStateException("${item.target} cannot be read")
            val entries = archive.use {
                if (archive.readOnly) throw IllegalStateException(FANOTE_NEEDS_UPDATE_MESSAGE)
                archive.names.filter { legacyPathOf(it, folder, "x", archive.manifest.legacyExtension) != null }.map { name ->
                    workDir.mkdirs()
                    val temp = File(workDir, "back-${java.util.UUID.randomUUID()}.tmp")
                    temps.add(temp)
                    val sha = FileOutputStream(temp).use { archive.copyTo(name, it) }
                    Triple(name, sha, temp)
                } to archive.manifest.legacyExtension
            }
            fun(stem: String): List<Back> {
                return entries.first.map { (name, sha, temp) ->
                    val path = legacyPathOf(name, folder, stem.substringAfterLast('/'), entries.second)!!
                    Back(path, sha, shared(path), { FileInputStream(temp) }, temp.length())
                }
            }
        } else {
            val held = item.moved.mapNotNull { file ->
                val hash = item.legacy[file] ?: return@mapNotNull null
                val from = backupOf(migrationId, file, hash) ?: file.takeIf { hashOf(it) == hash }
                    // The archive goes afterwards, so every file must be found; without an archive, what there is comes back.
                    ?: if (state == RevertState.UNCHANGED) throw NoAnswer(file) else return@mapNotNull null
                Triple(file, hash, from)
            }
            fun(stem: String): List<Back> {
                return held.map { (file, hash, from) ->
                    val path = when {
                        shared(file) -> file
                        file.startsWith(PDF_SIDE_DIR) -> pdfSidePagesPath("$stem.pdf")
                        // The files of one note differ by their endings only, in whatever letters.
                        else -> stem + file.substring(oldStem.length)
                    }
                    Back(path, hash, shared(path), { io.openInput(from) ?: throw java.io.IOException("$from is gone") }, io.size(from))
                }
            }
        }
        // Handwriting at its place that holds all the note had is its own, continued since (the sync brought it): the note
        // comes back beside it, and the older one, which is in it, is not written.
        val kept = files(oldStem).let { all -> all.filter { goesOn(item, it, all) } }.mapTo(HashSet()) { it.path }
        val written = { stem: String -> files(stem).filterNot { it.path in kept } }
        val tried = listOfNotNull(item.revertTo?.substringBeforeLast('.'), oldStem) + (2..999).map { "$oldStem ($it)" }
        var stem = tried.firstOrNull { isFree(it, oldStem, written(it), names, kept) }
            ?: throw IllegalStateException("No free name for ${item.main}")
        if (item.revertTo == null && stem != oldStem && isBack(written(oldStem), names)) stem = oldStem
        if (stem == oldStem) kept.forEach(hooks::legacyRestored)
        return "$stem$ending" to written(stem)
    }

    /**
     * Whether the `.famd` at the place of [back] holds everything [back] has, strokes included, and more. For a PDF's own
     * also: no text of the name claims it. For a text's: no other text has the better claim (as [claimant] says), and beside
     * an `X.pdf` the note's text claims it, as it goes back and not as a file of its name in the vault says. Never side
     * pages: a PDF that keeps its name comes to lie beside a text of the name again, whose handwriting the next run would
     * have to tell from the PDF's.
     */
    private fun goesOn(item: MigrationItem, back: Back, all: List<Back>): Boolean {
        if (back.shared || !back.path.endsWith(FAMD_EXTENSION, true) || back.path.startsWith(PDF_SIDE_DIR)) return false
        val there = hashOf(back.path) ?: return false
        if (there == back.sha) return false
        val older = back.open().use { it.readBytes().decodeToString() }
        if (!inkHasMarks(runCatching { parseFamd(older).payload }.getOrNull())) return false
        if (!famdHoldsAll(older, textOf(back.path) ?: return false)) return false
        if (item.main.endsWith(".pdf", true)) return textsBeside(back.path).none { claimsFile(it, back.path) }
        val famd = textOf(back.path) ?: return false
        val prose = all.firstOrNull { it.path == item.main }?.open?.invoke()?.use { it.readBytes().decodeToString() } ?: return false
        val texts = (textsBeside(back.path).filterNot { it.equals(item.main, true) }.map { it to textOf(it).orEmpty() } + (item.main to prose))
            .sortedBy { (path, _) -> path.endsWith(".markdown", true) }
        val claimant = texts.firstOrNull { (_, text) -> famdMirrors(text, famd) } ?: texts.firstOrNull { (_, text) -> claims(text, famd) }
        return if (claimant == null) !exists(back.path.substringBeforeLast('.') + ".pdf") else claimant.first == item.main
    }

    /**
     * Whether a killed run wrote the note back already: every file of its own is there, under its own name in these very
     * letters and with this content, and no other note of this run has it. Other notes beside it can make the name look
     * taken then, and a second copy would be written.
     */
    private fun isBack(files: List<Back>, names: RevertNames): Boolean {
        val own = files.filterNot { it.shared }
        if (own.isEmpty() || own.any { it.path in names.written || !io.exists(it.path) || sha(it.path) != it.sha }) return false
        // Where letters do not count, a file of another spelling answers to the name too.
        val listed = io.walkFiles().mapTo(HashSet()) { it.path }
        return own.all { it.path in listed }
    }

    /**
     * Whether a note can be written under [stem] without a file of another one being in the way, and without it and
     * another note there reading each other's handwriting (notes of one name share the `.famd` of that name).
     */
    private fun isFree(stem: String, oldStem: String, files: List<Back>, names: RevertNames, kept: Set<String>): Boolean {
        val own = files.filterNot { it.shared }
        val listed = look(stem) { io.list(stem.substringBeforeLast('/', "")) }.mapTo(HashSet()) { it.path }
        fun there(path: String) = exists(path) || (path in listed && throw NoAnswer(path))
        for (file in own) {
            // Written by this run for another note (where letters do not count, under either spelling).
            if (file.path in names.written || (there(file.path) && names.written.any { it.equals(file.path, true) })) return false
            if (there(file.path) && hashOf(file.path) != file.sha) return false
        }
        val paths = own.map { it.path.lowercase() }.toSet()
        val famd = "$stem$FAMD_EXTENSION"
        val others = listOf("$stem.md", "$stem.markdown", "$stem.pdf", famd).filter { it !in kept && it.lowercase() !in paths && there(it) }
        if (!stem.equals(oldStem, true)) {
            // A numbered name is taken only as a whole, and never one that another note had.
            return others.isEmpty() && own.none { it.path.lowercase() in names.before }
        }
        fun asBefore(path: String) = hashOf(path) in names.before[path.lowercase()].orEmpty()
        val handwriting = own.firstOrNull { it.path.endsWith(FAMD_EXTENSION, true) }
        return if (handwriting == null) {
            // A `.famd` lies there that was not beside this note before.
            famd !in others || asBefore(famd)
        } else {
            // Its handwriting goes only beside notes that had it beside them before.
            val before = handwriting.sha in names.before[handwriting.path.lowercase()].orEmpty()
            others.all { other -> before && (other in names.written || asBefore(other)) }
        }
    }

    /**
     * "Convert back" gave a PDF another name, and the `.famd` a cut-off removal left at the old one is byte for byte the
     * one just written under the new name: it is what is left of that note and goes (11.3). Left there it would count for
     * the text of the name. One that a text claims stays, and one beside another PDF of the old name is that one's.
     */
    private fun dropLeftover(item: MigrationItem, written: List<Back>, names: RevertNames) {
        if (!item.main.endsWith(".pdf", true)) return
        val old = ownFamdOf(item) ?: return
        val new = written.firstOrNull { !it.shared && it.path.endsWith(FAMD_EXTENSION, true) && !it.path.startsWith(PDF_SIDE_DIR) } ?: return
        if (old.equals(new.path, true) || old in names.written || hashOf(old) != new.sha) return
        if (exists(item.main) || textsBeside(old).any { claimsFile(it, old) }) return
        hooks.legacyRestored(old)
        // The hash is the last call before the delete.
        if (hashOf(old) == new.sha) deleteProblem(old)?.let { throw it }
    }

    /** The edited archive goes into the backup, beside (never over) one that is there already. */
    private fun park(archive: String, parked: String) {
        val hash = sha(archive) ?: throw java.io.IOException("$archive is gone")
        var target = parked
        var number = 2
        while (true) {
            val there = hashOf(target)
            if (there == hash) return
            if (there == null) break
            target = "$parked.${number++}"
        }
        if (!io.createVerified(target, { io.openInput(archive) ?: throw NoAnswer(archive) }, io.size(archive), hash)) throw NoAnswer(target)
    }

    /** "Im alten Format exportieren" for one archive: the fixed mapping of section 3, into the vault at [main]'s place. */
    fun writeLegacyFamily(archivePath: String, main: String): List<String> =
        convertBack(io, archivePath, io, main.substringBeforeLast('/', ""), main.substringAfterLast('/').substringBeforeLast('.'))
}

/** The note is open or was saved moments ago: it waits for a later pass, or the next run. */
private class NoteInUse : RuntimeException("in use")

/** A PDF and a note share the name and whose the `.famd` is, is not certain (11.3): the files of the name stay. */
private class NoteUnclear : RuntimeException("unclear")

/** The storage did not say what is at [path] (a read or a listing failed, or two looks do not agree): the note waits. */
private class NoAnswer(path: String, cause: Throwable? = null, what: String = "read") : java.io.IOException("$path cannot be $what right now", cause)

/** Thrown by a test checkpoint to simulate the process being killed. */
class MigrationKilled : RuntimeException("killed")

/**
 * Writes the archive at [archivePath] of [from] as a legacy family into [to] at [folder]/[stem] (section 3: note.md ->
 * Name.md, note.famd -> Name.famd, document.pdf -> Name.pdf, side pages, pictures -> worksheets, assets only when
 * missing). Entries without a legacy place are skipped. Returns the written paths.
 */
fun convertBack(from: VaultIo, archivePath: String, to: VaultIo, folder: String, stem: String): List<String> {
    val archive = openVaultFanote(from, archivePath) ?: throw IllegalStateException("$archivePath cannot be read")
    val written = ArrayList<String>()
    archive.use {
        if (archive.readOnly) throw IllegalStateException(FANOTE_NEEDS_UPDATE_MESSAGE)
        for (name in archive.names) {
            val target = legacyPathOf(name, folder, stem, archive.manifest.legacyExtension) ?: continue
            // Pictures are shared by name: one that is there stays as it is, whatever an older archive holds.
            if ((target.startsWith(INK_ASSETS_DIR) || target.startsWith(WORKSHEETS_DIR)) && to.exists(target)) continue
            val temp = File.createTempFile("fanote-back", ".tmp")
            try {
                val sha = FileOutputStream(temp).use { archive.copyTo(name, it) }
                to.writeVerified(target, { FileInputStream(temp) }, temp.length(), sha)
                written.add(target)
            } finally {
                temp.delete()
            }
        }
    }
    return written
}

/** Replaces exact path strings (keys and values) of [moves] in a JSON tree. */
internal fun rewritePaths(value: JsonValue, moves: Map<String, String>): Pair<JsonValue, Boolean> {
    var changed = false
    fun walk(node: JsonValue): JsonValue = when (node) {
        is JsonValue.Str -> moves[node.value]?.let { changed = true; jsonString(it) } ?: node
        is JsonValue.Arr -> JsonValue.Arr(node.items.map(::walk).toMutableList())
        is JsonValue.Obj -> JsonValue.Obj(LinkedHashMap<String, JsonValue>().also { out ->
            for ((key, child) in node.fields) {
                val nextKey = moves[key]?.also { changed = true } ?: key
                out[nextKey] = walk(child)
            }
        })
        else -> node
    }
    return walk(value) to changed
}
