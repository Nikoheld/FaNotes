package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION
import ch.fasrv.fanotes.fanote.FanoteEntryData
import ch.fasrv.fanotes.fanote.FanoteEntryRecord
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteStreamInput
import ch.fasrv.fanotes.fanote.fanoteContentHash
import ch.fasrv.fanotes.fanote.isStoredByName
import ch.fasrv.fanotes.fanote.writeFanoteTo
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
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

enum class MigrationItemState { PLANNED, WRITTEN, VERIFIED, REMOVED, FAILED, REVERTED }

data class MigrationItem(
    /** Legacy file -> SHA-256 when planned; a change re-plans the note. */
    val legacy: Map<String, String>,
    val main: String,
    val kind: String,
    val target: String,
    val state: MigrationItemState,
    /** contentHash of the written archive (convert back tells unchanged from edited by it). */
    val contentHash: String? = null,
    /** Files that were moved into the archive and are removed afterwards (assets are copied and stay). */
    val moved: List<String> = emptyList(),
    val error: String? = null,
    /** "Convert back" writes the note under this other name, because its own is taken. Written before the first file. */
    val revertTo: String? = null,
)

private const val EARLIER_JOURNAL_NAME = "fanote-migration.json"

data class MigrationJournal(
    val id: String,
    val startedAt: String,
    val device: String,
    val items: List<MigrationItem>,
    val finishedAt: String? = null,
    val reverted: Boolean = false,
) {
    fun toJson(): String {
        val root = JsonValue.Obj()
        root.put("v", jsonNumber(1.0))
        root.put("id", jsonString(id))
        root.put("startedAt", jsonString(startedAt))
        root.put("device", jsonString(device))
        root.put("finishedAt", finishedAt?.let { jsonString(it) } ?: JsonValue.Null)
        root.put("reverted", JsonValue.Bool(reverted))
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
                )
            }
            return MigrationJournal(
                id = root.string("id")!!,
                startedAt = root.string("startedAt")!!,
                device = root.string("device").orEmpty(),
                items = items,
                finishedAt = root.string("finishedAt"),
                reverted = root.bool("reverted") ?: false,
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
    /** Test seam: called after each item state change; throwing simulates a kill at that point. */
    internal var checkpoint: (MigrationItem) -> Unit = {},
) {
    /**
     * The journal of the conversion to run: the unfinished one (a resume), else a new plan, written before any note
     * is touched. The leader reports its size to the server before the first archive is written.
     */
    fun prepare(): MigrationJournal {
        readJournal()?.takeIf { !it.reverted && it.finishedAt == null }?.let { return it }
        val items = plan()
        val journal = MigrationJournal(
            id = isoMillis(now()).replace(Regex("[^0-9]"), "").take(14) + "-" + java.util.UUID.randomUUID().toString().take(8),
            startedAt = isoMillis(now()),
            device = deviceName(),
            items = items,
        )
        // Nothing to convert: nothing is written (a converted vault is checked at every start).
        if (items.isEmpty()) return journal.copy(finishedAt = journal.startedAt)
        // A later run (stragglers) keeps the earlier journal beside its backup, so "convert back" still finds it.
        readJournal()?.takeIf { !it.reverted }?.let { earlier ->
            io.write(earlierJournalPath(earlier.id), earlier.toJson().encodeToByteArray())
        }
        writeJournal(journal)
        return journal
    }

    private fun earlierJournalPath(id: String) = "$FANOTE_LEGACY_BACKUP_DIR/$id/$EARLIER_JOURNAL_NAME"

    /** Journals of earlier runs that were not converted back, newest first. */
    private fun earlierJournals(currentId: String?): List<MigrationJournal> =
        runCatching { io.list(FANOTE_LEGACY_BACKUP_DIR) }.getOrDefault(emptyList())
            .filter { it.directory && it.path.substringAfterLast('/') != currentId }
            .mapNotNull { dir -> io.read("${dir.path}/$EARLIER_JOURNAL_NAME")?.decodeToString()?.let { runCatching { MigrationJournal.parse(it) }.getOrNull() } }
            .filter { !it.reverted }
            .sortedByDescending { it.startedAt }

    fun readJournal(): MigrationJournal? =
        io.read(FANOTE_MIGRATION_JOURNAL)?.decodeToString()?.let { runCatching { MigrationJournal.parse(it) }.getOrNull() }

    private fun writeJournal(journal: MigrationJournal) {
        io.write(FANOTE_MIGRATION_JOURNAL, journal.toJson().encodeToByteArray())
    }

    private fun sha(path: String): String? = io.openInput(path)?.use { streamSha256(it).first }

    /** Groups the vault's legacy files into families and picks a free `.fanote` name for each (11.3 step 2). */
    fun plan(): List<MigrationItem> {
        val excluded = excludedRoots().map { it.trim('/') }.filter { it.isNotEmpty() }
        val files = io.walkFiles().map { it.path }.filter(::isMigrationCandidate)
            .filter { path -> excluded.none { root -> path == root || path.startsWith("$root/") } }
        val taken = io.walkFiles().map { it.path.lowercase() }.toHashSet()
        val index = worksheetIndex(io)
        val byStem = LinkedHashMap<String, MutableList<String>>()
        for (file in files.sorted()) byStem.getOrPut(file.substringBeforeLast('.').lowercase()) { ArrayList() }.add(file)
        val items = ArrayList<MigrationItem>()
        val claimed = HashSet<String>()
        fun freeTarget(stemPath: String): String {
            var candidate = "$stemPath$FANOTE_EXTENSION"
            var number = 2
            while (candidate.lowercase() in taken || candidate.lowercase() in claimed) {
                candidate = "$stemPath ($number)$FANOTE_EXTENSION"
                number += 1
            }
            claimed.add(candidate.lowercase())
            return candidate
        }
        // Where the storage tells `Skript` from `skript`, both can hold notes: each keeps its own files.
        val groups = byStem.values.flatMap { all ->
            val exact = all.groupBy { it.substringBeforeLast('.') }
            if (exact.count { (_, files) -> files.any { !it.endsWith(FAMD_EXTENSION, true) } } > 1) exact.values else listOf(all)
        }
        for (group in groups) {
            val md = group.firstOrNull { it.endsWith(".md", true) }
            val markdown = group.firstOrNull { it.endsWith(".markdown", true) }
            val pdf = group.firstOrNull { it.endsWith(".pdf", true) }
            val famd = group.firstOrNull { it.endsWith(FAMD_EXTENSION, true) }
            val prose = listOfNotNull(md, markdown)
            val mains = ArrayList<Pair<String, Boolean>>()
            // The .famd belongs to the prose note whose text it mirrors, else to the PDF (11.3 collisions).
            val famdOwner: String? = when {
                famd == null -> null
                prose.isEmpty() && pdf == null -> famd
                pdf != null && prose.isNotEmpty() -> prose.firstOrNull { famdMirrors(io, it, famd) } ?: pdf
                else -> prose.firstOrNull() ?: pdf
            }
            // The note that owns the .famd keeps the plain name; the other one is numbered.
            for (main in (prose + listOfNotNull(pdf)).sortedBy { if (it == famdOwner) 0 else 1 }) mains.add(main to (main == famdOwner))
            if (famdOwner == famd && famd != null) mains.add(famd to true)
            for ((main, ownsFamd) in mains) {
                val family = legacyFamilyFor(io, main, index, famdOwner = ownsFamd)
                if (familyEntryProblem(family) != null) continue
                val legacy = LinkedHashMap<String, String>()
                for (file in family.files()) legacy[file] = sha(file) ?: continue
                items.add(
                    MigrationItem(
                        legacy = legacy,
                        main = main,
                        kind = family.kind.id,
                        target = freeTarget(main.substringBeforeLast('.')),
                        state = MigrationItemState.PLANNED,
                        moved = family.movedFiles(),
                    ),
                )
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

    /** Notes of the vault that still show a worksheet: worksheet file -> note paths (`"*"` = a note could not be read). */
    private fun legacyWorksheetReaders(index: Map<String, List<String>>): Map<String, Set<String>> {
        val readers = HashMap<String, MutableSet<String>>()
        fun add(file: String, note: String) { readers.getOrPut(file) { HashSet() }.add(note) }
        for (entry in io.walkFiles()) {
            val path = entry.path
            if (path.split('/').any { it.startsWith(".") }) continue
            if (path.split('/').dropLast(1).any { it.endsWith(".story", ignoreCase = true) }) continue
            if (extensionOf(path) !in NOTE_EXTENSIONS) continue
            val family = runCatching { legacyFamilyFor(io, path, index) }.getOrNull()
            val readable = family != null && listOfNotNull(family.markdown, family.famd).all { io.readHead(it, 1)?.bytes != null }
            if (!readable) {
                // Unreadable counts as showing everything: nothing is removed on a guess.
                for (files in index.values) for (file in files) add(file, path)
                continue
            }
            for (file in family!!.worksheets) add(file, path)
        }
        return readers
    }

    /** True when a legacy note that is not one of [own] (the converted family's files) shows worksheet [file]. */
    private fun shownOutside(readers: Map<String, Set<String>>?, file: String, own: Collection<String>): Boolean =
        readers != null && (readers[file]?.any { it !in own } ?: false)

    /**
     * Runs (or resumes) the conversion. Returns when every item is done, the lease was lost, or [shouldContinue] said
     * stop; the journal then says where to resume.
     */
    fun run(shouldContinue: () -> Boolean = { true }): MigrationReport {
        // A write cut off by a killed process is completed before the aliases are read and written again.
        io.settleInterruptedWrites()
        // Without the list of old names no note is converted: a later run could not tell which archive is whose.
        if (!aliasListReadable() && (readJournal()?.takeIf { !it.reverted && it.finishedAt == null }?.items ?: plan()).isNotEmpty()) {
            return MigrationReport(0, 0, emptyList(), finished = false, aliases = emptyMap(), aliasListUnreadable = true)
        }
        var journal = prepare()
        if (journal.items.isEmpty()) return MigrationReport(0, 0, emptyList(), finished = true, aliases = emptyMap())
        val items = journal.items.toMutableList()
        var sinceJournal = 0
        var sinceSync = 0
        var stopped = false
        var pending: List<Int> = items.indices.toList()
        var open = emptyList<Int>()
        var pass = 0
        while (true) {
            val skipped = ArrayList<Int>()
            for (index in pending) {
                if (!shouldContinue()) { stopped = true; break }
                var item = items[index]
                if (item.state == MigrationItemState.REMOVED || item.state == MigrationItemState.FAILED) continue
                if (inUse(item.main) || item.legacy.keys.any(inUse)) { skipped.add(index); continue }
                try {
                    item = convertItem(journal.id, item) { next -> items[index] = next; checkpoint(next) }
                } catch (error: MigrationKilled) {
                    throw error
                } catch (_: AliasListFailed) {
                    // The note stays as far as it got (archive written, old file there) and the next run goes on with it.
                    stopped = true
                    break
                } catch (error: Exception) {
                    item = item.copy(state = MigrationItemState.FAILED, error = error.message?.take(300))
                }
                items[index] = item
                sinceJournal += 1
                sinceSync += 1
                if (sinceJournal >= MIGRATION_JOURNAL_EVERY) {
                    journal = journal.copy(items = items.toList())
                    writeJournal(journal)
                    sinceJournal = 0
                }
                if (sinceSync >= MIGRATION_SYNC_EVERY) {
                    sinceSync = 0
                    journal = journal.copy(items = items.toList())
                    writeJournal(journal)
                    afterBatch()
                    val doneSoFar = items.count { it.state == MigrationItemState.REMOVED || it.state == MigrationItemState.FAILED }
                    if (lease != null && !lease.renew(doneSoFar, items.size)) { stopped = true; break }
                }
            }
            open = skipped
            if (stopped || open.isEmpty() || pass >= MIGRATION_BUSY_RETRIES) break
            pass += 1
            // Open notes get a few more chances (the editor may be closed meanwhile); the lease is kept on its own clock.
            if (!pauseWhile(busyWaitMs, shouldContinue)) { stopped = true; break }
            pending = open
        }
        var done = !stopped && items.all { it.state == MigrationItemState.REMOVED || it.state == MigrationItemState.FAILED }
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
            rewriteMetadata(items.filter { it.state == MigrationItemState.REMOVED }.associate { it.main to it.target })
        }
        journal = journal.copy(items = items.toList(), finishedAt = if (done) isoMillis(now()) else null)
        writeJournal(journal)
        return MigrationReport(
            converted = items.count { it.state == MigrationItemState.REMOVED },
            skipped = open.size,
            failed = items.filter { it.state == MigrationItemState.FAILED }.map { it.main to (it.error ?: "") },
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

    /** Moves one note through planned -> written -> verified -> removed; each step is safe to repeat. */
    private fun convertItem(migrationId: String, start: MigrationItem, update: (MigrationItem) -> Unit): MigrationItem {
        var item = start
        // Resumed just before the removal: since then the archive may have been renamed and another one put there.
        val resumed = start.state == MigrationItemState.VERIFIED
        if (item.state == MigrationItemState.PLANNED) {
            adoptExisting(item)?.let { adopted ->
                item = adopted
                update(item)
            }
        }
        if (item.state == MigrationItemState.PLANNED) {
            // Re-plan when a legacy file changed since the plan (an edit during the conversion window).
            val current = item.legacy.keys.associateWith { sha(it) }
            if (current.any { it.value == null && it.key in item.moved } || current.any { it.value != null && it.value != item.legacy[it.key] }) {
                if (!io.exists(item.main)) return item.copy(state = MigrationItemState.REMOVED)
                val family = legacyFamilyFor(io, item.main, worksheetIndex(io), famdOwner = item.legacy.keys.any { it.endsWith(FAMD_EXTENSION) })
                val legacy = LinkedHashMap<String, String>()
                for (file in family.files()) legacy[file] = sha(file) ?: continue
                // A worksheet that was kept (shown by several notes) stays kept.
                val keptBefore = item.legacy.keys.filter { it.startsWith(WORKSHEETS_DIR) && it !in item.moved }.toSet()
                item = item.copy(legacy = legacy, moved = family.movedFiles().filter { it !in keptBefore })
            }
            backup(migrationId, item)
            val (hash, _) = writeArchiveFor(item)
            item = item.copy(state = MigrationItemState.WRITTEN, contentHash = hash)
            update(item)
        }
        if (item.state == MigrationItemState.WRITTEN) {
            verify(item)
            item = item.copy(state = MigrationItemState.VERIFIED)
            update(item)
        }
        if (item.state == MigrationItemState.VERIFIED) {
            // Re-read the vault once a note with worksheet files is about to lose them: a note converted or edited since
            // the plan may change who still shows a file.
            val readers = if (item.moved.any { it.startsWith(WORKSHEETS_DIR) && io.exists(it) }) legacyWorksheetReaders(worksheetIndex(io)) else null
            val stillHeld by lazy { !resumed || runCatching { verify(item) }.isSuccess }
            for (file in item.moved) {
                if (!io.exists(file)) continue
                if (file.startsWith(WORKSHEETS_DIR) && shownOutside(readers, file, item.legacy.keys)) continue
                // Only a file still holding the converted bytes is removed; a newer edit stays (a straggler later).
                if (sha(file) == item.legacy[file]) {
                    // The old name points to its archive before the old file goes: no crash and no upload in between
                    // ever finds the file gone without knowing where the note went.
                    if (file == item.main) writeAliases(mapOf(file to item.target))
                    // The sync learns first: a removed legacy file is a delete of the conversion, never a file to bring back.
                    hooks.legacyRemoved(file, item.target)
                    io.delete(file)
                    // Whoever follows the file is told of the archive only while it is the one made from it.
                    if (stillHeld) hooks.legacyGone(file, item.target)
                }
            }
            item = item.copy(state = MigrationItemState.REMOVED)
            update(item)
        }
        return item
    }

    private fun backupPath(migrationId: String, file: String) = "$FANOTE_LEGACY_BACKUP_DIR/$migrationId/$file"

    /** Every legacy file that will be removed is copied to the backup first (and checked), 11.3 step 4. */
    private fun backup(migrationId: String, item: MigrationItem) {
        for (file in item.moved) {
            val hash = item.legacy[file] ?: continue
            val target = backupPath(migrationId, file)
            if (io.exists(target) && sha(target) == hash) continue
            val size = io.size(file)
            io.writeVerified(target, { io.openInput(file) ?: throw java.io.IOException("$file is gone") }, size, hash)
        }
    }

    /**
     * Resume after a kill: an archive at the target whose entries hold exactly the planned legacy bytes is this
     * conversion's own (or another leader's, which converts the same way), so it counts as written.
     */
    private fun adoptExisting(item: MigrationItem): MigrationItem? {
        if (!io.exists(item.target)) return null
        val family = familyOfItem(item)
        val archive = openVaultFanote(io, item.target) ?: return null
        archive.use {
            val names = family.entryMap()
            if (archive.names.filter { it != ENTRY_PREVIEW_PDF }.toSet() != names.keys) return null
            for ((name, path) in names) if (runCatching { archive.sha256Of(name) }.getOrNull() != item.legacy[path]) return null
            return item.copy(state = MigrationItemState.WRITTEN, contentHash = archive.actualContentHash())
        }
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

    private fun entriesOf(item: MigrationItem): Triple<LegacyFamily, LinkedHashMap<String, FanoteEntryData>, LinkedHashMap<String, String>> {
        val family = familyOfItem(item)
        val entries = LinkedHashMap<String, FanoteEntryData>()
        val hashes = LinkedHashMap<String, String>()
        for ((name, path) in family.entryMap()) {
            val size = io.size(path)
            val hash = item.legacy.getValue(path)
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
    private fun writeArchiveFor(item: MigrationItem): Pair<String, Long> {
        val (family, entries, hashes) = entriesOf(item)
        val times = family.files().map { io.mtime(it) }.filter { it > 0 }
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
            verifyArchiveFile(temp, manifest.contentHash)
            val sha = FileInputStream(temp).use { streamSha256(it).first }
            if (io.exists(item.target)) {
                // A rerun, or another device took over the lease: an archive with the same bytes is accepted as written.
                if (sha(item.target) == sha) return manifest.contentHash to size
                throw IllegalStateException("${item.target} already exists with other content")
            }
            io.writeVerified(item.target, { FileInputStream(temp) }, size, sha)
            return manifest.contentHash to size
        } finally {
            temp.delete()
        }
    }

    /** Opens the written archive and compares every entry with the legacy file it came from (11.3 step 5). */
    private fun verify(item: MigrationItem) {
        val family = familyOfItem(item)
        val hashes = family.entryMap().mapValues { item.legacy.getValue(it.value) }
        val archive = openVaultFanote(io, item.target) ?: throw IllegalStateException("${item.target} cannot be opened")
        archive.use {
            for ((name, path) in family.entryMap()) {
                if (archive.sha256Of(name) != hashes[name]) throw IllegalStateException("${item.target}: $name differs from $path")
            }
            if (item.contentHash != null && archive.actualContentHash() != item.contentHash) throw IllegalStateException("${item.target} changed")
        }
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
            if (first != null && (first == to || io.exists(first))) continue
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
     * checked, and a run that was killed goes on where it stopped.
     */
    fun revert(): RevertReport {
        io.settleInterruptedWrites()
        val current = readJournal()
        val journals = ArrayList<Pair<MigrationJournal, (MigrationJournal) -> Unit>>()
        if (current != null && !current.reverted) journals.add(current to ::writeJournal)
        for (earlier in earlierJournals(current?.id)) journals.add(earlier to { io.write(earlierJournalPath(it.id), it.toJson().encodeToByteArray()) })
        val names = RevertNames(journals.flatMap { it.first.items })
        var restored = 0
        var rewritten = 0
        val failed = ArrayList<Pair<String, String>>()
        val renamed = LinkedHashMap<String, String>()
        for ((journal, save) in journals) {
            val report = revertJournal(journal, names, save)
            restored += report.restored; rewritten += report.rewritten; failed += report.failed; renamed += report.renamed
        }
        return RevertReport(restored, rewritten, failed, renamed)
    }

    /** The names "convert back" must keep apart: those the notes had before, and those this run has written. */
    private class RevertNames(items: List<MigrationItem>) {
        /** Lower-case path -> the hashes the files of that name had when they were converted. */
        val before: Map<String, Set<String>> = items.flatMap { it.legacy.entries }.groupBy({ it.key.lowercase() }, { it.value }).mapValues { it.value.toSet() }
        val written = HashSet<String>()
    }

    /** One file "convert back" puts into the vault. [shared]: a picture or ink record other notes may show too. */
    private class Back(val path: String, val sha: String, val shared: Boolean, val open: () -> java.io.InputStream, val size: Long)

    private fun revertJournal(journal: MigrationJournal, names: RevertNames, save: (MigrationJournal) -> Unit): RevertReport {
        var restored = 0
        var rewritten = 0
        val failed = ArrayList<Pair<String, String>>()
        val renamed = LinkedHashMap<String, String>()
        val items = journal.items.toMutableList()
        val moves = LinkedHashMap<String, String>()
        // Unchanged notes first: they take their own names back. Those without an archive come last: a note a killed run
        // was in the middle of writing still has one, and has to go on under its name before others are claimed.
        val order = items.indices.map { it to revertState(journal.id, items[it]) }.sortedBy {
            when (it.second) {
                RevertState.UNCHANGED -> 0
                RevertState.GONE -> 2
                else -> 1
            }
        }
        for ((index, state) in order) {
            var item = items[index]
            if (state == RevertState.SKIP) continue
            try {
                val parked = "$FANOTE_LEGACY_BACKUP_DIR/${journal.id}/${item.target}"
                // A killed run had already moved the archive away: the note is in the vault.
                if (state == RevertState.GONE && (io.exists(parked) || item.revertTo?.let(io::exists) == true)) {
                    items[index] = item.copy(state = MigrationItemState.REVERTED)
                    moves[item.target] = item.revertTo ?: item.main
                    continue
                }
                val temps = ArrayList<File>()
                try {
                    val (main, files) = place(journal.id, item, state, names, temps)
                    if (main != item.main) {
                        item = item.copy(revertTo = main)
                        items[index] = item
                        save(journal.copy(items = items.toList()))
                        renamed[item.main] = main
                    }
                    val there = ArrayList<String>()
                    for (file in files) {
                        if (io.exists(file.path)) {
                            // A picture or ink record of the same id stays as it is; the archive is kept below.
                            if (sha(file.path) == file.sha) there.add(file.path)
                            continue
                        }
                        io.writeVerified(file.path, file.open, file.size, file.sha)
                        there.add(file.path)
                    }
                    for (file in files) {
                        if (!io.exists(file.path) || (!file.shared && sha(file.path) != file.sha)) {
                            throw IllegalStateException("${file.path} was not written correctly")
                        }
                    }
                    names.written.addAll(files.map { it.path })
                    there.forEach(hooks::legacyRestored)
                } finally {
                    temps.forEach { it.delete() }
                }
                if (state != RevertState.GONE) {
                    // Edited since, without a complete backup, or holding a picture the vault no longer has: the
                    // archive is kept in the backup, it is never just deleted.
                    if (state == RevertState.EDITED || item.legacy.keys.any { it !in item.moved && !io.exists(it) }) park(item.target, parked)
                    hooks.archiveRemoved(item.target)
                    io.delete(item.target)
                    if (state == RevertState.UNCHANGED) restored += 1 else rewritten += 1
                }
                items[index] = item.copy(state = MigrationItemState.REVERTED)
                moves[item.target] = item.revertTo ?: item.main
            } catch (error: MigrationKilled) {
                throw error
            } catch (error: Exception) {
                failed.add(item.main to (error.message ?: error.javaClass.simpleName))
            }
        }
        rewriteMetadata(moves)
        save(journal.copy(items = items, reverted = failed.isEmpty()))
        return RevertReport(restored, rewritten, failed, renamed)
    }

    private enum class RevertState { SKIP, GONE, UNCHANGED, EDITED }

    private fun revertState(migrationId: String, item: MigrationItem): RevertState {
        if (item.state == MigrationItemState.REVERTED) return RevertState.SKIP
        if (item.state == MigrationItemState.PLANNED || item.state == MigrationItemState.FAILED) {
            // The journal is written every few notes only: after a kill a note may be further than it says.
            val begun = item.moved.any { !io.exists(it) && io.exists(backupPath(migrationId, it)) }
            if (!begun) return RevertState.SKIP
        }
        if (!io.exists(item.target)) return RevertState.GONE
        val hash = item.contentHash ?: runCatching { adoptExisting(item)?.contentHash }.getOrNull()
        val unchanged = hash != null && runCatching { openVaultFanote(io, item.target)?.use { it.actualContentHash() } == hash }.getOrDefault(false)
        // The backup must hold every removed file exactly (or the file must still be in the vault as it was).
        val whole = item.moved.all { file -> sha(backupPath(migrationId, file)) == item.legacy[file] || (io.exists(file) && sha(file) == item.legacy[file]) }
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
                val from = listOf(backupPath(migrationId, file), file).firstOrNull { io.exists(it) && sha(it) == hash } ?: return@mapNotNull null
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
        val tried = listOfNotNull(item.revertTo?.substringBeforeLast('.'), oldStem) + (2..999).map { "$oldStem ($it)" }
        var stem = tried.firstOrNull { isFree(it, oldStem, files(it), names) }
            ?: throw IllegalStateException("No free name for ${item.main}")
        if (item.revertTo == null && stem != oldStem && isBack(files(oldStem), names)) stem = oldStem
        return "$stem$ending" to files(stem)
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
    private fun isFree(stem: String, oldStem: String, files: List<Back>, names: RevertNames): Boolean {
        val own = files.filterNot { it.shared }
        for (file in own) {
            // Written by this run for another note (where letters do not count, under either spelling).
            if (file.path in names.written || (io.exists(file.path) && names.written.any { it.equals(file.path, true) })) return false
            if (io.exists(file.path) && sha(file.path) != file.sha) return false
        }
        val paths = own.map { it.path.lowercase() }.toSet()
        val famd = "$stem$FAMD_EXTENSION"
        val others = listOf("$stem.md", "$stem.markdown", "$stem.pdf", famd).filter { it.lowercase() !in paths && io.exists(it) }
        if (!stem.equals(oldStem, true)) {
            // A numbered name is taken only as a whole, and never one that another note had.
            return others.isEmpty() && own.none { it.path.lowercase() in names.before }
        }
        fun asBefore(path: String) = sha(path) in names.before[path.lowercase()].orEmpty()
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

    /** The edited archive goes into the backup, beside (never over) one that is there already. */
    private fun park(archive: String, parked: String) {
        val hash = sha(archive) ?: throw java.io.IOException("$archive is gone")
        var target = parked
        var number = 2
        while (io.exists(target) && sha(target) != hash) target = "$parked.${number++}"
        if (!io.exists(target)) io.writeVerified(target, { io.openInput(archive)!! }, io.size(archive), hash)
    }

    /** "Im alten Format exportieren" for one archive: the fixed mapping of section 3, into the vault at [main]'s place. */
    fun writeLegacyFamily(archivePath: String, main: String): List<String> =
        convertBack(io, archivePath, io, main.substringBeforeLast('/', ""), main.substringAfterLast('/').substringBeforeLast('.'))
}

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
            if (target.startsWith(INK_ASSETS_DIR) && to.exists(target)) continue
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
