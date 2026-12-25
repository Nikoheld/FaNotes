package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH
import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HOMEWORK_NOTE_PATH
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.NoteMarkdownLoad
import ch.fasrv.fanotes.desk.deleteHomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.loadCalendarMarkdown
import ch.fasrv.fanotes.desk.loadHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.fanoteTwinOf
import ch.fasrv.fanotes.vault.readManagedNoteText
import ch.fasrv.fanotes.vault.writeManagedNote
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.TestInstance
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger

/**
 * Tasks and calendar events changed on two or three devices before they have synced (bug report FN-02).
 * Real [SyncEngine], real sync server (through [DesktopDriver]), made-up data only. The files are written by the
 * serializers the apps use, as `.md` and as `.fanote`. Every device keeps merge bases, as CompanionGraph.host() does
 * (the [AndroidDevice] of the harness does not, which would turn every calendar clash into a conflict copy).
 *
 * Expected results follow the agreed merge rule (CALENDAR_MERGE_RULE.md, 25 Dec 2026): events by id against the last
 * common version B; L is the device that syncs second, R the server's file. Tasks keep their rule (newer
 * `updatedAt`, tombstones) with the same refusals and the same empty-side rule. The number in a test's name is the
 * case of the rule's table (`r2` = step 2 of "Events, by id").
 *
 * Every case appends one line to `core/build/planner-two-devices.tsv`: what each device holds at the end, whether the
 * file parses, and the conflict copies. Needs node and `fanotes/node_modules`, like [CrossClientSyncTest].
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class PlannerTwoDeviceSyncTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val counter = AtomicInteger()
    private val password = "korrektes Pferd Batterie Äpfel"
    private val generator = FanoteGenerator("Kanti+", "2026.12.3", "android")
    private val results = File("build/planner-two-devices.tsv")

    @BeforeAll
    fun start() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("planner two-device test cannot run: $missing")
        assumeTrue(missing == null, "planner two-device test skipped: $missing")
        temp = Files.createTempDirectory("fanotes-planner-")
        results.parentFile.mkdirs()
    }

    @AfterAll
    fun stop() {
        opened.asReversed().forEach { runCatching { it.close() } }
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private var worlds = 0

    /** The server limits sign-ups; a new one every few cases keeps every case on an account of its own. */
    private fun server(): DesktopDriver {
        opened.asReversed().forEach { runCatching { it.close() } }
        opened.clear()
        if (worlds++ % 8 == 0) {
            driver?.close()
            driver = DesktopDriver.start()
        }
        return driver!!
    }

    // ── The two kinds of entry, read and written the way the apps do it ──

    enum class Kind(val path: String) { TASK(HOMEWORK_NOTE_PATH), EVENT(CALENDAR_NOTE_PATH) }

    private val stampBase = "2026-12-01T10:00:00.000Z"

    /** id -> the fields the cases look at. null: the file does not parse (what the app shows as "could not be read"). */
    private fun Kind.entries(text: String?): Map<String, Map<String, String>>? {
        if (text == null) return emptyMap()
        return when (this) {
            Kind.TASK -> (loadHomeworkMarkdown(text) as? NoteMarkdownLoad.Ready)?.document?.tasks
                ?.associate { it.id to mapOf("title" to it.title, "notes" to it.notes, "dueDate" to it.dueDate.orEmpty()) }
            Kind.EVENT -> (loadCalendarMarkdown(text) as? NoteMarkdownLoad.Ready)?.document?.events?.associate {
                it.id to mapOf(
                    "title" to it.title, "location" to it.location, "notes" to it.notes, "start" to it.start,
                    "calendarId" to it.calendarId, "skipped" to it.exceptionDates.joinToString(" "),
                )
            }
        }
    }

    private fun task(id: String, stamp: String, title: String = "Aufgabe $id") =
        HomeworkTask(id, title, subject = "Mathe", dueDate = "2026-12-20", createdAt = stamp, updatedAt = stamp)

    private fun event(id: String, title: String = "Termin $id") =
        CalendarEvent(id, "school", title, "2026-12-20T10:00", "2026-12-20T11:00", allDay = false)

    private fun Kind.withAdded(text: String?, id: String, stamp: String, title: String?): String = when (this) {
        Kind.TASK -> {
            val doc = homeworkOf(text)
            serializeHomeworkMarkdown(doc.copy(tasks = doc.tasks + task(id, stamp, title ?: "Aufgabe $id")))
        }
        Kind.EVENT -> {
            val doc = calendarOf(text)
            serializeCalendarMarkdown(doc.copy(events = doc.events + event(id, title ?: "Termin $id")))
        }
    }

    private fun Kind.withEdited(text: String, id: String, stamp: String, title: String?, detail: String?): String = when (this) {
        Kind.TASK -> {
            val doc = homeworkOf(text)
            serializeHomeworkMarkdown(doc.copy(tasks = doc.tasks.map { if (it.id == id) it.copy(title = title ?: it.title, notes = detail ?: it.notes, updatedAt = stamp) else it }))
        }
        Kind.EVENT -> {
            val doc = calendarOf(text)
            serializeCalendarMarkdown(doc.copy(events = doc.events.map { if (it.id == id) it.copy(title = title ?: it.title, location = detail ?: it.location) else it }))
        }
    }

    private fun Kind.withDeleted(text: String, id: String, stamp: String): String = when (this) {
        Kind.TASK -> serializeHomeworkMarkdown(deleteHomeworkTask(homeworkOf(text), id, java.time.Instant.parse(stamp))!!)
        Kind.EVENT -> calendarOf(text).let { serializeCalendarMarkdown(it.copy(events = it.events.filterNot { event -> event.id == id })) }
    }

    private fun Kind.empty(): String = when (this) {
        Kind.TASK -> serializeHomeworkMarkdown(HomeworkDocument(emptyList()))
        Kind.EVENT -> serializeCalendarMarkdown(emptyCalendar())
    }

    private fun homeworkOf(text: String?) = if (text == null) HomeworkDocument(emptyList())
    else (loadHomeworkMarkdown(text) as NoteMarkdownLoad.Ready).document

    private fun calendarOf(text: String?): CalendarDocument = if (text == null) emptyCalendar()
    else (loadCalendarMarkdown(text) as NoteMarkdownLoad.Ready).document

    // ── A device ──

    private inner class Device(val name: String, val kind: Kind, val fanote: Boolean) : AutoCloseable {
        private val root: Path = Files.createDirectories(temp.resolve("$name-${counter.incrementAndGet()}"))
        private val stateDir: File = Files.createDirectories(root.resolve("sync-state")).toFile()
        val vault = DirectoryVault(Files.createDirectories(root.resolve("vault")))
        @Volatile private var secrets: String? = null
        val api = SyncApi(
            OkHttpSyncTransport(plainHttpTestClient(), defaultHeaders = { mapOf("Accept-Language" to "de-CH") }),
            driver!!.origin,
            clientHeader = { syncClientHeader("kantiplus", "2026.12.3", "android", listOf(FANOTE_CAPABILITY)) },
        )
        val engine = SyncEngine(api, SyncEngineOptions(platform = "android-phone", deviceName = { name }, automatic = { false }))

        init {
            engine.attach(object : SyncHost {
                override suspend fun vaultId(): String = "vault-$name-${root.fileName}"
                override suspend fun scan(): List<SyncScanEntry> = vault.walkFiles().map { SyncScanEntry(it.path, it.size, it.mtimeMs) }
                override suspend fun read(path: String): ByteArray = vault.read(path) ?: throw NoSuchElementException(path)
                override suspend fun write(path: String, bytes: ByteArray, mtimeMs: Long): SyncScanEntry {
                    vault.write(path, bytes)
                    return SyncScanEntry(path, bytes.size.toLong(), vault.mtime(path).takeIf { it > 0 } ?: mtimeMs)
                }
                override suspend fun remove(path: String) { vault.delete(path) }
                override suspend fun trash(path: String) {
                    ch.fasrv.fanotes.vault.trashVaultFile(vault, path, "sync-${java.util.UUID.randomUUID()}", ch.fasrv.fanotes.famd.isoNow())
                }
                override suspend fun readState(vaultId: String): String? = File(stateDir, "state.json").takeIf { it.isFile }?.readText()
                override suspend fun writeState(vaultId: String, json: String?) {
                    File(stateDir, "state.json").let { if (json == null) it.delete() else it.writeText(json) }
                }
                override suspend fun readMergeBase(slot: String): String? = File(stateDir, "base-$slot").takeIf { it.isFile }?.readText()
                override suspend fun writeMergeBase(slot: String, json: String?) {
                    File(stateDir, "base-$slot").let { if (json == null) it.delete() else it.writeText(json) }
                }
                override suspend fun readSecrets(): String? = secrets
                override suspend fun writeSecrets(json: String?) { secrets = json }
            })
            runBlocking { engine.start() }
            opened += this
        }

        private suspend fun settle() {
            withTimeout(120_000) { while (engine.state.value.status == SyncStatus.SYNCING || (engine.state.value.lastSyncAt == null && engine.state.value.error == null && engine.state.value.status != SyncStatus.IDLE)) delay(10) }
            delay(50)
            withTimeout(120_000) { while (engine.state.value.status == SyncStatus.SYNCING) delay(10) }
        }

        fun register(email: String) = runBlocking { engine.register(email, password); settle() }
        fun login(email: String) = runBlocking { engine.login(email, password); settle() }

        fun convertAccount() = runBlocking {
            val session = engine.currentSession()!!
            check(api.fanoteStep(session, "claim") is FanoteStepResult.Ok)
            api.fanoteProgress(session, 0, 1)
            api.fanoteProgress(session, 1, 1)
            check(api.fanoteStep(session, "done") is FanoteStepResult.Ok)
            engine.recheckFanoteState()
        }

        fun sync() = runBlocking {
            withTimeout(180_000) { engine.syncNow("manual") }
            check(engine.state.value.status == SyncStatus.IDLE) { "$name sync ended ${engine.state.value.status}: ${engine.state.value.error}" }
        }

        /** Stored merge bases of notes: the slots are SHA-256 names; the host keeps the key-setting floor of a sign-in beside them. */
        fun mergeBases(): Int = stateDir.listFiles().orEmpty().count { Regex("base-[0-9a-f]{64}").matches(it.name) }
        /** Forgets every merge base, as when the app's private state was lost or never kept one. */
        fun dropMergeBases() = stateDir.listFiles().orEmpty().filter { it.name.startsWith("base-") }.forEach { it.delete() }

        val filePath get() = if (fanote) fanoteTwinOf(kind.path) else kind.path
        fun text(): String? = readManagedNoteText(vault, kind.path)

        fun save(text: String) {
            writeManagedNote(vault, kind.path, text.encodeToByteArray(), generator, ch.fasrv.fanotes.famd.isoNow(), createArchive = fanote)
            check(vault.exists(filePath)) { "$filePath was not written" }
            engine.notifyLocalChange()
        }

        fun add(id: String, stamp: String = "2026-12-02T10:00:00.000Z", title: String? = null) = save(kind.withAdded(text(), id, stamp, title))
        fun edit(id: String, stamp: String = "2026-12-03T10:00:00.000Z", title: String? = null, detail: String? = null) = save(kind.withEdited(text()!!, id, stamp, title, detail))
        fun delete(id: String, stamp: String = "2026-12-03T10:00:00.000Z") = save(kind.withDeleted(text()!!, id, stamp))

        fun entries(): Map<String, Map<String, String>>? = kind.entries(text())

        /** Changes the calendar document with the app's serializer. */
        fun calendar(change: (CalendarDocument) -> CalendarDocument) = save(serializeCalendarMarkdown(change(calendarOf(text()))))
        fun change(id: String, edit: (CalendarEvent) -> CalendarEvent) = calendar { doc -> doc.copy(events = doc.events.map { if (it.id == id) edit(it) else it }) }
        /** Changes the file's text directly: what another app version, or a text editor, can leave behind. */
        fun raw(change: (String) -> String) {
            val before = text()!!
            val after = change(before)
            check(after != before) { "the raw change did nothing" }
            save(after)
        }

        /** Conflict copies of the managed note, each with what it holds. */
        fun copies(): List<Map<String, Map<String, String>>?> = vault.walkFiles().map { it.path }
            .filter { it.startsWith(kind.path.substringBeforeLast('.') + " (") }.sorted()
            .map { path ->
                val bytes = vault.read(path)!!
                kind.entries(if (fanote) openFanote(bytes).read(ENTRY_NOTE_MD).decodeToString() else bytes.decodeToString())
            }

        override fun close() = engine.close()
    }

    // ── The cases ──

    private inner class World(val kind: Kind, val fanote: Boolean) {
        init { server() }

        val email = "planner${counter.incrementAndGet()}.${System.nanoTime() % 1_000_000}@example.test"
        val a = Device("A", kind, fanote).also {
            it.register(email)
            if (fanote) it.convertAccount()
        }
        val b = another("B")

        fun another(name: String) = Device(name, kind, fanote).also { it.login(email) }

        /** [ids] exist on A and B (and the server), and both hold the merge base. */
        fun shared(vararg ids: String) {
            var text = kind.empty()
            for (id in ids) text = kind.withAdded(text, id, stampBase, null)
            a.save(text)
            a.sync()
            b.sync()
        }

        /** [first] syncs, [second] syncs (and merges), [first] takes the merge. */
        fun exchange(first: Device = a, second: Device = b) {
            first.sync()
            second.sync()
            first.sync()
            second.sync()
        }
    }

    private class Expect(
        /** The ids the main file holds on every device: exactly these. null: not checked. */
        val ids: Set<String>?,
        /** id -> field -> value in the main file. */
        val fields: Map<String, Map<String, String>> = emptyMap(),
        /** The order of the ids in the file (events only: the rule fixes it). */
        val order: List<String>? = null,
        /** Titles that must survive somewhere: in the main file or in a conflict copy. */
        val recoverable: Set<String> = emptySet(),
        /** Conflict copies each device holds. */
        val copies: Int = 0,
        val calendars: Set<String>? = null,
        val raw: List<String> = emptyList(),
    )

    private fun describe(map: Map<String, Map<String, String>>?): String = map?.entries?.joinToString(",") { (id, fields) ->
        val interesting = fields.filter { (name, value) ->
            value.isNotEmpty() && value != "Aufgabe $id" && value != "Termin $id" &&
                !(name == "dueDate" && value == "2026-12-20") && !(name == "start" && value == "2026-12-20T10:00") && !(name == "calendarId" && value == "school")
        }
        id + if (interesting.isEmpty()) "" else interesting.entries.joinToString(";", "[", "]") { "${it.key}=${it.value.replace("\n", "\\n")}" }
    } ?: "UNREADABLE"

    private fun verdict(case: String, world: World, devices: List<Device>, expect: Expect) {
        val problems = mutableListOf<String>()
        for (device in devices) {
            val entries = device.entries()
            val copies = device.copies()
            if (entries == null) {
                problems += "${device.name}: the file does not parse"
                continue
            }
            expect.ids?.let { ids ->
                (ids - entries.keys).takeIf { it.isNotEmpty() }?.let { problems += "${device.name}: missing $it" }
                (entries.keys - ids).takeIf { it.isNotEmpty() }?.let { problems += "${device.name}: unexpected $it" }
            }
            for ((id, wanted) in expect.fields) for ((name, value) in wanted) {
                val got = entries[id]?.get(name)
                if (got != null && got != value) problems += "${device.name}: $name of $id is '$got', not '$value'"
            }
            if (world.kind == Kind.EVENT) expect.order?.let { if (entries.keys.toList() != it) problems += "${device.name}: order ${entries.keys.toList()}" }
            val anywhere = (listOf(entries) + copies.filterNotNull()).flatMap { it.values }.mapNotNull { it["title"] }.toSet()
            (expect.recoverable - anywhere).takeIf { it.isNotEmpty() }?.let { problems += "${device.name}: gone without a copy $it" }
            if (copies.size != expect.copies) problems += "${device.name}: ${copies.size} conflict copy(ies), not ${expect.copies}"
            expect.calendars?.let { wanted ->
                val got = calendarOf(device.text()).calendars.map { it.id }.toSet()
                if (got != wanted) problems += "${device.name}: calendars $got, not $wanted"
            }
            for (part in expect.raw) if (device.text()?.contains(part) != true) problems += "${device.name}: the file lost $part"
        }
        val line = listOf(
            case, world.kind.name, if (world.fanote) "fanote" else "md",
            devices.joinToString("  ") { "${it.name}={${describe(it.entries())}}" },
            "copies: " + devices.joinToString("  ") { d -> "${d.name}=" + d.copies().joinToString("+", "[", "]") { "{${describe(it)}}" } },
            if (problems.isEmpty()) "PASS" else "FAIL " + problems.joinToString("; "),
        ).joinToString("\t")
        synchronized(results) { results.appendText(line + "\n") }
        if (problems.isNotEmpty()) throw AssertionError(line)
    }

    private fun matrix(case: String, kinds: List<Kind> = Kind.entries, run: World.() -> Pair<List<Device>, Expect>): List<DynamicTest> =
        kinds.flatMap { kind ->
            listOf(false, true).map { fanote ->
                DynamicTest.dynamicTest("$case · ${kind.name.lowercase()} · ${if (fanote) "fanote" else "md"}") {
                    val world = World(kind, fanote)
                    val (devices, expect) = world.run()
                    verdict(case, world, devices, expect)
                }
            }
        }

    private fun events(case: String, run: World.() -> Pair<List<Device>, Expect>) = matrix(case, listOf(Kind.EVENT), run)

    private fun title(value: String) = mapOf("title" to value)
    private val later = "2026-12-04T10:00:00.000Z"

    @TestFactory
    fun case01BothAddToASharedList() = matrix("01-both-add") {
        shared("c")
        a.add("a")
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("c", "a", "b"), order = listOf("c", "a", "b"))
    }

    @TestFactory
    fun r1BothAddToAnEmptyList() = matrix("r1-both-add-empty-list") {
        shared()
        a.add("a")
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("a", "b"))
    }

    @TestFactory
    fun r1BothAddWithTheSameTitleStartAndTimestamp() = matrix("r1-both-add-same-time") {
        shared("c")
        a.add("a", title = "Gleich")
        b.add("b", title = "Gleich")
        exchange()
        listOf(a, b) to Expect(setOf("c", "a", "b"))
    }

    /** Neither device has synced the file before: each made its own. */
    @TestFactory
    fun case07BothCreateTheFileWithoutACommonVersion() = matrix("07-no-common-version-new-file") {
        a.add("a")
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("a", "b"), order = listOf("a", "b"))
    }

    /** A shared list, but the second device has lost its merge base: nothing may count as deleted. */
    @TestFactory
    fun case07BothAddAfterTheMergeBaseWasLost() = matrix("07-no-common-version-base-lost") {
        shared("c")
        a.add("a")
        b.add("b")
        b.dropMergeBases()
        exchange()
        listOf(a, b) to Expect(setOf("c", "a", "b"), order = listOf("c", "a", "b"))
    }

    @TestFactory
    fun r3TheFirstSyncerEditsTheSecondAdds() = matrix("r3-edit-then-add") {
        shared("c")
        a.edit("c", title = "Geändert")
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("c", "b"), mapOf("c" to title("Geändert")))
    }

    @TestFactory
    fun r3TheFirstSyncerAddsTheSecondEdits() = matrix("r3-add-then-edit") {
        shared("c")
        a.add("a")
        b.edit("c", title = "Geändert")
        exchange()
        listOf(a, b) to Expect(setOf("c", "a"), mapOf("c" to title("Geändert")))
    }

    @TestFactory
    fun case02TheFirstSyncerDeletesTheSecondAdds() = matrix("02-delete-then-add") {
        shared("c", "k")
        a.delete("c")
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("k", "b"))
    }

    @TestFactory
    fun case02TheFirstSyncerAddsTheSecondDeletes() = matrix("02-add-then-delete") {
        shared("c", "k")
        a.add("a")
        b.delete("c")
        exchange()
        listOf(a, b) to Expect(setOf("k", "a"))
    }

    /** Delete against edit: the changed entry is kept. (Tasks: the edit is also newer than the tombstone.) */
    @TestFactory
    fun case03TheFirstSyncerDeletesTheSecondEdits() = matrix("03-delete-then-edit") {
        shared("c", "k")
        a.delete("c", "2026-12-03T10:00:00.000Z")
        b.edit("c", later, title = "Geändert")
        exchange()
        listOf(a, b) to Expect(setOf("c", "k"), mapOf("c" to title("Geändert")))
    }

    @TestFactory
    fun case03TheFirstSyncerEditsTheSecondDeletes() = matrix("03-edit-then-delete") {
        shared("c", "k")
        a.edit("c", later, title = "Geändert")
        b.delete("c", "2026-12-03T10:00:00.000Z")
        exchange()
        listOf(a, b) to Expect(setOf("c", "k"), mapOf("c" to title("Geändert")))
    }

    /** Events: both groups land in one entry. Tasks: the newer `updatedAt` wins the whole task (the rule stays). */
    @TestFactory
    fun case04BothEditOneEntryInDifferentFields() = matrix("04-edit-title-and-place") {
        shared("c")
        a.edit("c", "2026-12-03T10:00:00.000Z", title = "Titel von A")
        b.edit("c", later, detail = "Ort von B")
        exchange()
        listOf(a, b) to if (kind == Kind.TASK) Expect(setOf("c"), mapOf("c" to mapOf("title" to "Aufgabe c", "notes" to "Ort von B")))
        else Expect(setOf("c"), mapOf("c" to mapOf("title" to "Titel von A", "location" to "Ort von B")))
    }

    /** The table's case 4 as written: title on one side, the time on the other. */
    @TestFactory
    fun case04TitleOnOneSideTimeOnTheOther() = events("04-edit-title-and-time") {
        shared("c")
        a.change("c") { it.copy(start = "2026-12-20T11:00", end = "2026-12-20T12:00") }
        b.edit("c", title = "Test Mathe")
        exchange()
        listOf(a, b) to Expect(setOf("c"), mapOf("c" to mapOf("title" to "Test Mathe", "start" to "2026-12-20T11:00")))
    }

    /** R keeps the id, L is added as `c-2`. Tasks: newer wins. */
    @TestFactory
    fun case05BothChangeTheTitle() = matrix("05-edit-same-title") {
        shared("c")
        a.edit("c", "2026-12-03T10:00:00.000Z", title = "Titel von A")
        b.edit("c", later, title = "Titel von B")
        exchange()
        listOf(a, b) to if (kind == Kind.TASK) Expect(setOf("c"), mapOf("c" to title("Titel von B")))
        else Expect(setOf("c", "c-2"), mapOf("c" to title("Titel von A"), "c-2" to title("Titel von B")), order = listOf("c", "c-2"))
    }

    @TestFactory
    fun case05BothMoveTheSameEvent() = events("05-move-both") {
        shared("c")
        a.change("c") { it.copy(start = "2026-12-20T12:00", end = "2026-12-20T13:00") }
        b.change("c") { it.copy(start = "2026-12-20T11:00", end = "2026-12-20T12:00") }
        exchange()
        listOf(a, b) to Expect(setOf("c", "c-2"), mapOf("c" to mapOf("start" to "2026-12-20T12:00"), "c-2" to mapOf("start" to "2026-12-20T11:00")))
    }

    @TestFactory
    fun case06EachSkipsAnotherDayOfASeries() = events("06-skipped-days") {
        a.calendar { it.copy(events = listOf(event("c").copy(start = "2027-04-24T10:00", end = "2027-04-24T11:00", recurrence = "weekly", exceptionDates = listOf("2027-05-01")))) }
        a.sync()
        b.sync()
        a.change("c") { it.copy(exceptionDates = it.exceptionDates + "2027-05-15") }
        b.change("c") { it.copy(exceptionDates = it.exceptionDates + "2027-05-08") }
        exchange()
        listOf(a, b) to Expect(setOf("c"), mapOf("c" to mapOf("skipped" to "2027-05-01 2027-05-08 2027-05-15")))
    }

    @TestFactory
    fun case08NoCommonVersionSameIdChangedDifferently() = matrix("08-base-lost-same-id") {
        shared("c")
        a.edit("c", "2026-12-03T10:00:00.000Z", title = "Titel von A")
        b.edit("c", later, title = "Titel von B")
        b.dropMergeBases()
        exchange()
        listOf(a, b) to if (kind == Kind.TASK) Expect(setOf("c"), mapOf("c" to title("Titel von B")))
        else Expect(setOf("c", "c-2"), mapOf("c" to title("Titel von A"), "c-2" to title("Titel von B")))
    }

    /** One device deletes a calendar with its event; the other adds an event to it: the calendar stays for that one. */
    @TestFactory
    fun case09DeletedCalendarThatGotANewEvent() = events("09-calendar-deleted") {
        a.calendar { it.copy(calendars = it.calendars + ch.fasrv.fanotes.desk.CalendarDef("club", "Verein", "#aa5500"), events = listOf(event("c").copy(calendarId = "club"))) }
        a.sync()
        b.sync()
        a.calendar { it.copy(events = it.events + event("z").copy(calendarId = "club")) }
        b.calendar { doc -> doc.copy(calendars = doc.calendars.filterNot { it.id == "club" }, events = emptyList()) }
        exchange()
        listOf(a, b) to Expect(setOf("z"), calendars = setOf("personal", "school", "work", "club"))
    }

    /** `hw:` events come from tasks: merged per group, and on a real clash R wins without a second event. */
    @TestFactory
    fun case10TaskEventMarkedDoneAndMoved() = events("10-hw-done-and-day") {
        shared("hw:1")
        a.change("hw:1") { it.copy(start = "2026-12-22T10:00", end = "2026-12-22T11:00") }
        b.edit("hw:1", title = "✓ Aufgabe")
        exchange()
        listOf(a, b) to Expect(setOf("hw:1"), mapOf("hw:1" to mapOf("title" to "✓ Aufgabe", "start" to "2026-12-22T10:00")))
    }

    @TestFactory
    fun case10TaskEventMovedOnBoth() = events("10-hw-both-moved") {
        shared("hw:1")
        a.change("hw:1") { it.copy(start = "2026-12-22T10:00", end = "2026-12-22T11:00") }
        b.change("hw:1") { it.copy(start = "2026-12-23T10:00", end = "2026-12-23T11:00") }
        exchange()
        listOf(a, b) to Expect(setOf("hw:1"), mapOf("hw:1" to mapOf("start" to "2026-12-22T10:00")))
    }

    /** A file that was emptied or cut off to its heading is never a deletion of its entries. */
    @TestFactory
    fun case11OneSideIsOnlyTheHeading() = matrix("11-empty-side") {
        shared("x", "y")
        a.add("b")
        b.save(if (kind == Kind.TASK) "# Hausaufgaben\n" else "# Kalender\n")
        exchange()
        listOf(a, b) to Expect(setOf("x", "y", "b"), order = listOf("x", "y", "b"))
    }

    /** Kanti+ "Add to my calendar" on two devices gives the same id `schulnetz-<exam>` on both (CompanionGraph.importExam). */
    private fun exam(room: String, notes: String = "") = CalendarEvent("schulnetz-1", "school", "Prüfung", "2026-12-20T10:00", "2026-12-20T11:00", allDay = false, location = room, notes = notes)
    private fun Device.importExam(room: String, notes: String = "") = if (kind == Kind.EVENT) calendar { it.copy(events = it.events + exam(room, notes)) } else error("events only")

    @TestFactory
    fun rbBothImportTheSameExam() = events("rb-same-exam") {
        shared("c")
        a.importExam("12")
        b.importExam("12")
        exchange()
        listOf(a, b) to Expect(setOf("c", "schulnetz-1"))
    }

    @TestFactory
    fun case12SameExamOtherRoomNoCommonVersion() = events("12-exam-room-new-file") {
        a.importExam("14")
        b.importExam("12")
        exchange()
        listOf(a, b) to Expect(setOf("schulnetz-1"), mapOf("schulnetz-1" to mapOf("location" to "14")))
    }

    /** As case 12, but the file has a common version and only the exam is new on both: read as "no B" for that entry. */
    @TestFactory
    fun case12SameExamOtherRoomInASharedCalendar() = events("12-exam-room-shared-file") {
        shared("c")
        a.importExam("14")
        b.importExam("12")
        exchange()
        listOf(a, b) to Expect(setOf("c", "schulnetz-1"), mapOf("schulnetz-1" to mapOf("location" to "14")))
    }

    @TestFactory
    fun case13SameExamNotesOnOneSide() = events("13-exam-notes") {
        a.importExam("14")
        b.importExam("14", "Formelblatt")
        exchange()
        listOf(a, b) to Expect(setOf("schulnetz-1"), mapOf("schulnetz-1" to mapOf("notes" to "Formelblatt")))
    }

    /** `f` stands for a field a newer version wrote; an older app's save drops it, which is not a change of it. */
    @TestFactory
    fun case14AFieldThisVersionDoesNotKnow() = events("14-unknown-field") {
        fun String.withF() = replace("\"id\":\"c\",", "\"id\":\"c\",\"f\":1,")
        a.save(Kind.EVENT.withAdded(null, "c", stampBase, null).withF())
        a.sync()
        b.sync()
        a.add("a")
        a.raw { it.withF() }
        b.edit("c", title = "Neuer Titel")
        exchange()
        listOf(a, b) to Expect(setOf("c", "a"), mapOf("c" to title("Neuer Titel")), raw = listOf("\"f\":1"))
    }

    /** An entry without an id in the server's file: nothing is merged, the ordinary conflict copy keeps this device's. */
    @TestFactory
    fun case15AnEntryWithoutAnIdRefusesTheMerge() = matrix("15-refuse-missing-id") {
        shared("c")
        a.add("x")
        a.raw { it.replace("\"id\":\"x\",", "") }
        b.add("b")
        exchange()
        val mine = if (kind == Kind.TASK) "Aufgabe b" else "Termin b"
        // Only the syncing device holds the copy before it is uploaded; after the exchange both do.
        listOf(a, b) to Expect(null, recoverable = setOf(mine), copies = 1)
    }

    /** Text outside the marker block, changed on one side only: that text stays, and both entries. */
    @TestFactory
    fun rdTextOutsideTheBlockSurvivesTheMerge() = matrix("rd-text-outside") {
        shared("c")
        a.add("a")
        a.raw { it + "Eigene Zeile\n" }
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("c", "a", "b"), raw = listOf("Eigene Zeile"))
    }

    /** A new device that already made an entry before it signs in. */
    @TestFactory
    fun r1ADeviceWithItsOwnFileSignsInForTheFirstTime() = matrix("r1-first-sign-in") {
        shared("c")
        a.add("a")
        a.sync()
        val late = Device("C", kind, fanote)
        late.add("l")
        late.login(email)
        late.sync()
        a.sync()
        b.sync()
        listOf(a, b, late) to Expect(setOf("c", "a", "l"))
    }

    /** Three devices, two rounds, and a last save: an entry that was lost on the way cannot come back unseen. */
    @TestFactory
    fun r1ThreeDevicesAddInTwoRounds() = matrix("r1-three-devices-two-rounds") {
        shared("c")
        val third = another("C")
        third.sync()
        val all = listOf(a, b, third)
        a.add("a1")
        b.add("b1")
        third.add("c1")
        all.forEach { it.sync() }
        all.forEach { it.sync() }
        a.add("a2")
        b.add("b2")
        third.add("c2")
        all.reversed().forEach { it.sync() }
        all.reversed().forEach { it.sync() }
        // A later save of the whole list (what the next edit does) must still carry everything.
        if (b.entries() != null) b.add("z")
        b.sync()
        all.forEach { it.sync() }
        all to Expect(setOf("c", "a1", "b1", "c1", "a2", "b2", "c2", "z"))
    }

    /** `Kalender.md` counts as a text note for the sync, so both devices hold a common version of it to merge against. */
    @org.junit.jupiter.api.Test
    fun aSharedKalenderMdHasAMergeBaseOnBothDevices() {
        val world = World(Kind.EVENT, false)
        world.shared("c")
        kotlin.test.assertEquals(1, world.a.mergeBases(), "A")
        kotlin.test.assertEquals(1, world.b.mergeBases(), "B")
    }

    /** What any save of an app does with a field it does not know (rule c): read, then written back. */
    @org.junit.jupiter.api.Test
    fun rcASaveKeepsUnknownFieldsOfEventsAndCalendars() {
        val text = Kind.EVENT.withAdded(null, "c", stampBase, null)
            .replace("\"id\":\"c\",", "\"id\":\"c\",\"futureEvent\":1,")
            .replace("\"id\":\"school\",", "\"id\":\"school\",\"futureCalendar\":2,")
        val saved = serializeCalendarMarkdown(calendarOf(text))
        kotlin.test.assertTrue(saved.contains("\"futureEvent\":1"), "the event's unknown field is gone")
        kotlin.test.assertTrue(saved.contains("\"futureCalendar\":2"), "the calendar's unknown field is gone")
    }

    /**
     * The same clash with both files in the desktop's layout (`JSON.stringify(x, null, 2)`, one field per line), the
     * layout a line merge can melt two added entries into one with. Kanti+ and the tablet write one line per entry.
     */
    private fun desktopLayout(text: String): String {
        val start = text.indexOf('{', text.indexOf("<!-- fanotes-"))
        val end = text.lastIndexOf("-->")
        fun print(value: JsonValue, indent: String): String = when (value) {
            is JsonValue.Obj -> if (value.fields.isEmpty()) "{}" else value.fields.entries.joinToString(",\n", "{\n", "\n$indent}") { (key, v) -> "$indent  ${jsonString(key).stringify()}: ${print(v, "$indent  ")}" }
            is JsonValue.Arr -> if (value.items.isEmpty()) "[]" else value.items.joinToString(",\n", "[\n", "\n$indent]") { "$indent  ${print(it, "$indent  ")}" }
            else -> value.stringify()
        }
        return text.substring(0, start) + print(parseJson(text.substring(start, end).trim()), "") + "\n" + text.substring(end)
    }

    private fun desktopLayoutCase(case: String, vararg shared: String) = matrix(case) {
        fun Device.addLikeTheDesktop(id: String) = save(desktopLayout(kind.withAdded(text(), id, "2026-12-02T10:00:00.000Z", null)))
        var text = kind.empty()
        for (id in shared) text = kind.withAdded(text, id, stampBase, null)
        a.save(desktopLayout(text))
        a.sync()
        b.sync()
        a.addLikeTheDesktop("a")
        b.addLikeTheDesktop("b")
        exchange()
        // `raw`: whether B's title is still anywhere in the file once the app no longer shows it.
        listOf(a, b) to Expect(setOf(*shared, "a", "b"), raw = listOf(if (kind == Kind.TASK) "Aufgabe b" else "Termin b"))
    }

    @TestFactory
    fun desktopLayoutBothAddToASharedList() = desktopLayoutCase("desktop-layout-01-both-add", "c")

    @TestFactory
    fun desktopLayoutBothAddToAnEmptyList() = desktopLayoutCase("desktop-layout-r1-empty-list")

    /**
     * A desktop and a phone, the phone syncs second: the file and A's entry in the desktop's layout, B's entry saved
     * by the Kotlin serializer as Kanti+ saves it.
     */
    @TestFactory
    fun desktopLayoutOnTheServerAndKantiPlusSyncsSecond() = matrix("desktop-then-kanti-01-both-add") {
        a.save(desktopLayout(kind.withAdded(null, "c", stampBase, null)))
        a.sync()
        b.sync()
        a.save(desktopLayout(kind.withAdded(a.text(), "a", "2026-12-02T10:00:00.000Z", null)))
        b.add("b")
        exchange()
        listOf(a, b) to Expect(setOf("c", "a", "b"))
    }

    // ── The desktop syncs second: what a Kanti+ user gets when the desktop's merge runs (recorded, never fails) ──

    // It checks nothing, so it only runs when asked for: FANOTES_RECORD_DESKTOP_SECOND=1.
    @TestFactory
    fun theDesktopSyncsSecond(): List<DynamicTest> = if (System.getenv("FANOTES_RECORD_DESKTOP_SECOND") != "1") emptyList() else Kind.entries.flatMap { kind ->
        listOf(false, true).flatMap { fanote ->
            listOf("both-add" to false, "empty-list" to false, "both-add" to true, "empty-list" to true).map { (list, layout) ->
                val emptyList = list == "empty-list"
                val case = "desktop-second-$list" + if (layout) "-desktop-layout" else ""
                fun asDesktop(text: String) = if (layout) desktopLayout(text) else text
                DynamicTest.dynamicTest("$case · ${kind.name.lowercase()} · ${if (fanote) "fanote" else "md"}") {
                    val world = World(kind, fanote)
                    val phone = world.a
                    var text = kind.empty()
                    if (!emptyList) text = kind.withAdded(text, "c", stampBase, null)
                    phone.save(asDesktop(text))
                    phone.sync()
                    val laptop = Desktop(driver!!, "Laptop${counter.incrementAndGet()}", mergeBases = true)
                    laptop.login(world.email, password)
                    laptop.setVaultSync(true)
                    if (fanote) laptop.setFanote(true)
                    laptop.sync()
                    fun desktopText() = laptop.bytes(phone.filePath)!!.let { if (fanote) openFanote(it).read(ENTRY_NOTE_MD).decodeToString() else it.decodeToString() }
                    val next = asDesktop(kind.withAdded(desktopText(), "d", "2026-12-02T10:00:00.000Z", null))
                    laptop.put(
                        phone.filePath,
                        if (fanote) ch.fasrv.fanotes.vault.replaceFanoteEntries(laptop.bytes(phone.filePath)!!, mapOf(ENTRY_NOTE_MD to next.encodeToByteArray()), generator, ch.fasrv.fanotes.famd.isoNow())!!
                        else next.encodeToByteArray(),
                    )
                    phone.add("p")
                    phone.sync()
                    laptop.sync()
                    phone.sync()
                    laptop.sync()
                    val copyPaths = laptop.files().filter { it.startsWith(kind.path.substringBeforeLast('.') + " (") }
                    fun shown(device: String, text: String?) = "$device={${describe(kind.entries(text))}}"
                    synchronized(results) {
                        results.appendText(
                            listOf(
                                case, kind.name, if (fanote) "fanote" else "md",
                                shown("phone", phone.text()) + "  " + shown("desktop", desktopText()),
                                "copies on desktop: ${copyPaths.size}",
                                "RECORDED",
                            ).joinToString("\t") + "\n",
                        )
                    }
                }
            }
        }
    }
}
