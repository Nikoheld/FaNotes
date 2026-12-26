package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.famd.noteSyncKind
import ch.fasrv.fanotes.vault.NoteStore
import java.io.File
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assumptions
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.TestInstance

/**
 * A task or calendar list that was trashed or renamed, and what the app writes at its place afterwards, with the real
 * engine against the real server code (Kanti+'s matrix). Made-up data only. One row per case goes to
 * `build/vanished-lists.tsv`.
 *
 * An entry written afterwards is always in the list the app shows, on every device, and in no conflict copy. The old
 * entries are there too when the server's list came back: it was large (the size guard) or another device had added to it.
 * A small list that was trashed stays in the trash: that was the user's own deletion.
 *
 * CI runs the cases that need this. `FANOTES_LISTS_ALL=1` runs the whole matrix, `FANOTES_LISTS_ONLY` (a regular
 * expression on the case name) a part of it.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class VanishedListsTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val password = "korrektes Pferd Batterie Äpfel"
    private val results = File("build/vanished-lists.tsv")
    private var worlds = 0
    private val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("Kanti+", "2026.12.3", "android")

    @BeforeAll
    fun start() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cross-client sync test required but $missing")
        Assumptions.assumeTrue(missing == null, "cross-client sync test skipped: $missing")
        temp = Files.createTempDirectory("vanished-lists")
        results.parentFile.mkdirs()
    }

    @AfterAll
    fun stop() {
        closeAll()
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private fun closeAll() {
        opened.asReversed().forEach { runCatching { it.close() } }
        opened.clear()
    }

    // <app-calls> the only part that differs between builds: what the library screen does (CompanionModel.renameNote / trashNote)
    private fun store(device: AndroidDevice) = NoteStore(
        device.vault,
        changes = object : ch.fasrv.fanotes.vault.NoteChanges {
            override fun gone(paths: List<String>) = device.engine.goneHere(paths)
        },
    )

    private fun appRename(device: AndroidDevice, path: String, title: String) {
        store(device).rename(path, title)
        device.engine.notifyLocalChange()
    }

    private fun appTrash(device: AndroidDevice, path: String) {
        store(device).trashEntry(path, UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow())
        device.engine.notifyLocalChange()
    }
    // </app-calls>

    // ── The server as device A sees it: every file request is written down ──

    private class Proxy(private val target: String) : AutoCloseable {
        val seen: MutableList<String> = java.util.Collections.synchronizedList(ArrayList())
        /** A deletion of a file gets no answer, so the cycle breaks off after its uploads. */
        @Volatile var dropDeletes = false
        /** An upload reaches the server, but its answer does not come back. */
        @Volatile var dropAnswers = false
        /** Run once: before the next upload of a file reaches the server, and after it answered the next download of one. */
        @Volatile var beforePut: (() -> Unit)? = null
        @Volatile var afterGet: (() -> Unit)? = null
        private val client = plainHttpTestClient()
        private val pool = java.util.concurrent.Executors.newCachedThreadPool()
        private val server = com.sun.net.httpserver.HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val origin: String get() = "http://127.0.0.1:${server.address.port}"

        init {
            server.executor = pool
            server.createContext("/") { exchange ->
                try {
                    val method = exchange.requestMethod
                    val sent = exchange.requestBody.readBytes()
                    if (method == "DELETE" && dropDeletes) return@createContext
                    if (method == "PUT" && "/files/" in exchange.requestURI.path) beforePut?.let { beforePut = null; it() }
                    val request = okhttp3.Request.Builder().url(target + exchange.requestURI.toString())
                    for ((name, values) in exchange.requestHeaders) {
                        if (name.lowercase() in setOf("host", "content-length", "connection", "accept-encoding", "expect")) continue
                        for (value in values) request.addHeader(name, value)
                    }
                    request.method(method, if (method in setOf("PUT", "POST", "PATCH") || sent.isNotEmpty()) sent.toRequestBody() else null)
                    client.newCall(request.build()).execute().use { response ->
                        val body = response.body?.bytes() ?: ByteArray(0)
                        val path = exchange.requestURI.path
                        if (method == "GET" && "/files/" in path) afterGet?.let { afterGet = null; it() }
                        if (dropAnswers && method != "GET" && "/files/" in path) return@createContext
                        if (method != "GET" && "/files/" in path) {
                            val flags = listOfNotNull(
                                "blank".takeIf { exchange.requestHeaders.getFirst("X-FaNotes-Blank") == "1" },
                                "clear".takeIf { exchange.requestHeaders.getFirst("X-FaNotes-Clear") == "1" },
                                if (response.code == 409) Regex("\"reason\"\\s*:\\s*\"(\\w+)\"").find(body.decodeToString())?.groupValues?.get(1) ?: "conflict" else null,
                            )
                            seen += "$method ${path.substringAfter("/files/").substringBefore('/')} ${response.code}" + flags.joinToString("") { " $it" }
                        }
                        for ((name, value) in response.headers) {
                            if (name.lowercase() !in setOf("content-length", "transfer-encoding", "connection")) exchange.responseHeaders.add(name, value)
                        }
                        val none = body.isEmpty() || response.code == 204 || response.code == 304
                        exchange.sendResponseHeaders(response.code, if (none) -1 else body.size.toLong())
                        if (!none) exchange.responseBody.write(body)
                    }
                } finally {
                    exchange.close()
                }
            }
            server.start()
        }

        override fun close() {
            server.stop(0)
            pool.shutdownNow()
        }
    }

    // ── The two lists ──

    private enum class Kind(val legacy: String, val title: String) { TASKS("Hausaufgaben.md", "Hausaufgaben"), CALENDAR("Kalender.md", "Kalender") }

    /**
     * LOOSE: the account's list is a `.md`. ARCHIVE: it is a `.fanote` and an archive stands at the same path again.
     * ARCHIVE_APP: it is a `.fanote` and the app writes the way it does when the archive is gone: a loose `.md`.
     */
    private enum class Format { LOOSE, ARCHIVE, ARCHIVE_APP }
    private enum class Action { TRASH, RENAME }
    private enum class Written { EMPTY, BLANK, ONE }

    private fun list(kind: Kind, ids: List<String>, long: Boolean): String = when (kind) {
        Kind.TASKS -> serializeHomeworkMarkdown(HomeworkDocument(ids.map { task(it, long) }))
        Kind.CALENDAR -> serializeCalendarMarkdown(emptyCalendar().copy(events = ids.map { event(it, long) }))
    }

    /** Text that does not compress away: the guards measure the stored (for a `.fanote`, packed) size. */
    private fun padding(id: String, long: Boolean) = if (long) " " + noise(id) + noise("$id again") else ""
    private fun noise(seed: String) = sha256Hex(seed.toByteArray())
    private fun task(id: String, long: Boolean) = HomeworkTask(id, "Task $id${padding(id, long)}", createdAt = "2026-12-01T10:00:00Z", updatedAt = "2026-12-01T10:00:00Z")
    private fun event(id: String, long: Boolean) = CalendarEvent(id, "school", "Event $id${padding(id, long)}", "2026-12-28", "2026-12-28", allDay = true)

    /** The list text with [id] added, the way the app's save does it. */
    private fun added(kind: Kind, text: String?, id: String): String = when (kind) {
        Kind.TASKS -> (text?.let(::parseHomeworkMarkdown) ?: HomeworkDocument(emptyList())).let { current ->
            val now = ch.fasrv.fanotes.desk.homeworkStamp(current, id)
            serializeHomeworkMarkdown(current.copy(tasks = current.tasks + HomeworkTask(id, "Task $id", createdAt = now, updatedAt = now)))
        }
        Kind.CALENDAR -> (text?.let(::parseCalendarMarkdown) ?: emptyCalendar()).let { serializeCalendarMarkdown(it.copy(events = it.events + event(id, false))) }
    }

    /** The list text without [id], the way the app's delete does it (a task leaves a tombstone). */
    private fun without(kind: Kind, text: String, id: String): String = when (kind) {
        Kind.TASKS -> serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.deleteHomeworkTask(parseHomeworkMarkdown(text), id)!!)
        Kind.CALENDAR -> parseCalendarMarkdown(text).let { current -> serializeCalendarMarkdown(current.copy(events = current.events.filterNot { it.id == id })) }
    }

    private fun shownText(device: AndroidDevice, kind: Kind): String? = ch.fasrv.fanotes.vault.readManagedNoteText(device.vault, kind.legacy)
    private fun appWrite(device: AndroidDevice, kind: Kind, text: String) {
        ch.fasrv.fanotes.vault.writeManagedNoteText(device.vault, kind.legacy, text, generator, ch.fasrv.fanotes.famd.isoNow(), true)
        device.engine.notifyLocalChange()
    }

    private fun archive(kind: Kind, text: String, created: String) = ch.fasrv.fanotes.vault.newMarkdownFanote(kind.title, text.toByteArray(), generator, created)
    private fun twin(kind: Kind) = ch.fasrv.fanotes.vault.fanoteTwinOf(kind.legacy)

    // ── A world of two devices and a fresh one ──

    private inner class World {
        private val root: Path
        val email: String
        val proxy: Proxy
        val a: AndroidDevice
        val b: AndroidDevice

        init {
            closeAll()
            if (worlds % 8 == 0) {
                driver?.close()
                driver = DesktopDriver.start()
            }
            root = Files.createDirectories(temp.resolve("world${++worlds}"))
            email = "lists$worlds.${System.nanoTime() % 1_000_000}@example.test"
            proxy = Proxy(driver!!.origin).also { opened += it }
            a = device(proxy.origin, "A", root.resolve("a"))
            a.register(email, password)
            b = device(driver!!.origin, "B", root.resolve("b"))
            b.login(email, password)
        }

        private fun device(origin: String, name: String, at: Path) = AndroidDevice(origin, name, "android-phone", at, mergeBases = true).also { opened += it }

        fun share() {
            a.sync()
            b.sync()
            a.sync()
        }

        /** Two syncs of each; what a cycle ended with goes to [failures] instead of ending the case. */
        fun exchange(failures: MutableList<String>) {
            for (device in listOf(a, b, a, b)) runCatching { device.sync() }.onFailure { failures += "${device.name}: ${it.message?.lineSequence()?.first()?.take(160)}" }
        }

        fun fresh(): AndroidDevice = device(driver!!.origin, "C", root.resolve("c${System.nanoTime()}")).also { it.login(email, password); it.sync() }

        /** Server file id to path, from what device A keeps. */
        fun ids(): Map<String, String> {
            runBlockingSession(a)
            val state = ch.fasrv.fanotes.json.parseJson(root.resolve("a/sync-state/state.json").toFile().readText()) as ch.fasrv.fanotes.json.JsonValue.Obj
            val files = state.obj("files") ?: return emptyMap()
            return files.fields.keys.associate { path -> (files.obj(path)!!.string("id") ?: "?") to path }
        }
    }

    private fun runBlockingSession(device: AndroidDevice) = kotlinx.coroutines.runBlocking { device.engine.currentSession() }

    /** Every file of [device], hidden ones too, with those of [ids] it holds. */
    private fun holders(device: AndroidDevice, ids: List<String>): Map<String, List<String>> = device.files().mapNotNull { path ->
        val bytes = device.bytes(path) ?: return@mapNotNull null
        val text = if (bytes.size > 2 && bytes[0] == 'P'.code.toByte() && bytes[1] == 'K'.code.toByte()) {
            runCatching { ch.fasrv.fanotes.fanote.openFanote(bytes).use { it.read("note.md").decodeToString() } }.getOrDefault("")
        } else bytes.decodeToString()
        // Inside a `.fanote` history or a trash record the text may be escaped: the id itself stays readable.
        val held = ids.filter { Regex(Regex.escape(it) + "(?![0-9])").containsMatchIn(text) }
        if (held.isEmpty()) null else path to held
    }.toMap()

    private fun entries(kind: Kind, text: String?): Set<String> = when {
        text == null -> emptySet()
        kind == Kind.TASKS -> parseHomeworkMarkdown(text).tasks.mapTo(HashSet()) { it.id }
        else -> parseCalendarMarkdown(text).events.mapTo(HashSet()) { it.id }
    }

    /** The apps' next round of the conversion, on each device where the sync says it is due. */
    private fun World.round() {
        for (device in listOf(a, b)) device.convertsSoon(temp.resolve("work$worlds-${device.name}").toFile())
    }

    private fun report(row: String) = results.appendText(row + "\n")

    /** Where the entries of [known] are on [device] that its list does not show, worst place first. */
    private fun judge(device: AndroidDevice, kind: Kind, known: List<String>, fresh: String?): Pair<String, String> {
        val shown = entries(kind, shownText(device, kind))
        val holders = holders(device, known + listOfNotNull(fresh))
        val missing = known.filter { it !in shown }
        fun inFile(id: String, match: (String) -> Boolean) = holders.any { (path, held) -> id in held && match(path) }
        val place = when {
            missing.isEmpty() -> "LIST"
            missing.all { id -> inFile(id) { !it.startsWith(".fanotes/") && "Konflikt" !in it && it.startsWith("Alt") } } -> "RENAMED"
            missing.all { id -> inFile(id) { !it.startsWith(".fanotes/") } } -> "BESIDE"
            missing.all { id -> inFile(id) { true } } -> "HIDDEN"
            else -> "GONE"
        }
        val newOk = fresh == null || fresh in shown
        val detail = "shows ${known.count { it in shown }}/${known.size}" + (if (fresh != null) " new=${if (newOk) "yes" else "NO"}" else "") +
            holders.entries.joinToString("") { (path, held) -> "; ${path.replace(Regex("[0-9a-f]{8}-[0-9a-f-]{27}"), "*")}:${held.count { it in known }}" + (if (fresh != null && fresh in held) "+new" else "") }
        return (if (newOk) place else "$place,NEW-MISSING") to detail
    }

    // ── The matrix ──

    private data class Case(val kind: Kind, val format: Format, val action: Action, val long: Boolean, val written: Written, val restart: Boolean, val elsewhere: Boolean) {
        /** Large, or added to on another device; one restart, and an empty list, of each. */
        val usual = when (written) {
            Written.ONE -> if (restart) elsewhere && action == Action.TRASH && long else long || elsewhere
            else -> long && !restart && elsewhere && action == Action.TRASH
        }
        val name = "${kind.name.lowercase()} ${format.name.lowercase()} ${action.name.lowercase()} ${if (long) "large" else "small"} ${written.name.lowercase()}" +
            (if (restart) " restart" else "") + (if (elsewhere) " elsewhere" else "")
    }

    private fun run(case: Case) {
        val w = World()
        val kind = case.kind
        if (case.format != Format.LOOSE) w.a.convertAccount()
        val path = if (case.format == Format.LOOSE) kind.legacy else twin(kind)
        val old = (1..if (case.long) 300 else 4).map { "old-$it" }
        val full = list(kind, old, case.long)
        w.a.put(path, if (case.format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
        w.share()
        val stored = w.a.bytes(path)!!.size
        val known = old.toMutableList()
        if (case.elsewhere) {
            appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
            w.b.sync()
            known += "other-1"
        }
        val idsBefore = w.ids()
        if (case.action == Action.TRASH) appTrash(w.a, path) else appRename(w.a, path, "Alt")
        val fresh = if (case.written == Written.ONE) "new-1" else null
        val text = when (case.written) {
            Written.EMPTY -> list(kind, emptyList(), false)
            Written.BLANK -> ""
            Written.ONE -> added(kind, null, "new-1")
        }
        if (case.format == Format.ARCHIVE) {
            w.a.put(path, archive(kind, text, ch.fasrv.fanotes.famd.isoNow()))
        } else {
            appWrite(w.a, kind, text)
        }
        val writtenPath = if (case.format == Format.ARCHIVE) path else kind.legacy
        val judged = noteSyncKind(writtenPath, w.a.bytes(writtenPath)!!)
        runBlockingSession(w.a)
        if (case.restart) w.a.restart()
        val failures = ArrayList<String>()
        w.proxy.seen.clear()
        w.exchange(failures)
        if (case.format != Format.LOOSE) w.round()
        w.exchange(failures)
        val ids = idsBefore + w.ids()
        val server = w.proxy.seen.joinToString(", ") { line -> line.split(' ').let { p -> (listOf(p[0], ids[p[1]] ?: "?") + p.drop(2)).joinToString(" ") } }
        val log = w.a.engine.state.value.log.filter { it.level != "info" }.joinToString(" | ") { it.text.take(140) }
        val conflicts = "A=${w.a.engine.state.value.conflicts.size} B=${w.b.engine.state.value.conflicts.size}"
        val devices = listOf(w.a, w.b, w.fresh()).map { it.name to judge(it, kind, known, fresh) }
        val places = devices.joinToString(" ") { "${it.first}=${it.second.first}" }
        report(listOf(case.name, judged.name, places, devices.joinToString("\t") { "${it.first}: ${it.second.second}" }, "server: $server", "conflicts $conflicts", "log: $log", "failed: ${failures.joinToString(" | ")}", "old list file $stored bytes").joinToString("\t"))
        val comesBack = case.elsewhere || (case.long && case.format != Format.ARCHIVE_APP)
        val allowed = when {
            comesBack -> setOf("LIST")
            // Small, and nobody else added: the old entries are where the user put them.
            else -> setOf("LIST", "RENAMED", "HIDDEN", "GONE")
        }
        val bad = devices.filter { it.second.first !in allowed }
        assertEquals(emptyList<String>(), bad.map { "${it.first}=${it.second.first} (${it.second.second})" }, "${case.name}: the entries of the account's list; server: $server")
        for (device in listOf(w.a, w.b)) {
            val lists = device.files().filter { !it.startsWith(".fanotes/") && it.startsWith(kind.title) }
            assertEquals(listOf(if (case.format == Format.LOOSE) kind.legacy else twin(kind)), lists.takeIf { comesBack } ?: listOf(if (case.format == Format.LOOSE) kind.legacy else twin(kind)), "${case.name}: one list on ${device.name}")
            assertEquals(emptyList<String>(), device.files().filter { "Konflikt" in it }, "${case.name}: no conflict copy on ${device.name}")
        }
        assertEquals(emptyList<String>(), failures, case.name)
    }

    private fun matrix(kind: Kind, format: Format): List<DynamicTest> {
        val only = System.getenv("FANOTES_LISTS_ONLY")?.let(::Regex)
        val all = System.getenv("FANOTES_LISTS_ALL") == "1"
        val cases = Action.entries.flatMap { action ->
            listOf(false, true).flatMap { long ->
                Written.entries.flatMap { written ->
                    listOf(false, true).flatMap { restart -> listOf(false, true).map { Case(kind, format, action, long, written, restart, it) } }
                }
            }
        }.filter { if (only != null) only.containsMatchIn(it.name) else all || it.usual }
        return cases.map { DynamicTest.dynamicTest(it.name) { run(it) } }
    }

    @TestFactory fun tasksLoose() = matrix(Kind.TASKS, Format.LOOSE)
    @TestFactory fun tasksArchive() = matrix(Kind.TASKS, Format.ARCHIVE)
    @TestFactory fun tasksArchiveApp() = matrix(Kind.TASKS, Format.ARCHIVE_APP)
    @TestFactory fun calendarLoose() = matrix(Kind.CALENDAR, Format.LOOSE)
    @TestFactory fun calendarArchive() = matrix(Kind.CALENDAR, Format.ARCHIVE)
    @TestFactory fun calendarArchiveApp() = matrix(Kind.CALENDAR, Format.ARCHIVE_APP)

    // ── Both devices offline: A trashes a small list and starts a new one, B adds to the old one ──

    /**
     * Agreed with the desktop. A first: B then holds a change to a list whose rows are gone. A calendar without its old events is
     * a deletion of them, so only the two new events are left; a task needs a mark of its own to go, so every task stays.
     * B first: the list had grown elsewhere before it was trashed, so everything is there. Never a conflict copy.
     *
     * A calendar archive that A replaced by a loose file is deleted on the server as a file, and B's change to it wins over that
     * deletion like for every note: its old events come back too.
     */
    @TestFactory
    fun trashedHereAndAddedToThere(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        Format.entries.flatMap { format ->
            listOf(true, false).map { trashFirst ->
                val name = "offline ${kind.name.lowercase()} ${format.name.lowercase()} ${if (trashFirst) "trash" else "addition"} first"
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                    val old = (1..4).map { "old-$it" }
                    val full = list(kind, old, false)
                    w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    w.share()
                    appTrash(w.a, path)
                    val text = added(kind, null, "new-1")
                    if (format == Format.ARCHIVE) w.a.put(path, archive(kind, text, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, text)
                    appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                    val failures = ArrayList<String>()
                    for (device in if (trashFirst) listOf(w.a, w.b) else listOf(w.b, w.a)) runCatching { device.sync() }.onFailure { failures += "${device.name}: ${it.message?.take(160)}" }
                    w.exchange(failures)
                    if (format != Format.LOOSE) w.round()
                    w.exchange(failures)
                    val expected = ((if (kind == Kind.CALENDAR && trashFirst && format != Format.ARCHIVE_APP) emptyList() else old) + "new-1" + "other-1").toSortedSet()
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    val copies = listOf(w.a, w.b).flatMap { device -> device.files().filter { "Konflikt" in it }.map { "${device.name}: $it" } }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tcopies: $copies\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(shown.map { it.first to expected }, shown, name)
                    assertEquals(emptyList<String>(), copies, name)
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /**
     * The mixed case with a desktop on one side: the calendar's archive is trashed, a loose list is written, that device syncs
     * first, and the other one had added to the archive. Whatever becomes of the old events, both end with the same files and
     * another two syncs of each change nothing.
     */
    @TestFactory
    fun aDesktopAndAnAndroidDeviceSettleOnOneList(): List<DynamicTest> = listOf(true, false).map { desktopTrashes ->
        val name = "mixed calendar, ${if (desktopTrashes) "desktop" else "android"} trashes first"
        DynamicTest.dynamicTest(name) {
            val w = World()
            val kind = Kind.CALENDAR
            w.a.convertAccount()
            val desk = Desktop(driver!!, "Laptop$worlds", mergeBases = true)
            desk.login(w.email, password)
            check(desk.setFanote(true)) { "the driver has no .fanote switch" }
            val path = twin(kind)
            val old = (1..4).map { "old-$it" }
            val full = list(kind, old, false)
            w.a.put(path, archive(kind, full, "2026-12-01T08:00:00.000Z"))
            w.a.sync(); desk.sync(); w.a.sync()
            assertEquals(true, w.a.bytes(path)!!.contentEquals(desk.bytes(path)), "$name: both start with the same archive")
            val anew = added(kind, null, "new-1")
            val grown = added(kind, full, "other-1")
            fun grownArchive(bytes: ByteArray) = ch.fasrv.fanotes.vault.replaceFanoteEntries(bytes, mapOf("note.md" to grown.toByteArray()), generator, ch.fasrv.fanotes.famd.isoNow())!!
            if (desktopTrashes) {
                desk.remove(path); desk.put(kind.legacy, anew)
                w.a.put(path, grownArchive(w.a.bytes(path)!!))
                desk.sync(); w.a.sync()
            } else {
                appTrash(w.a, path); appWrite(w.a, kind, anew)
                desk.put(path, grownArchive(desk.bytes(path)!!))
                w.a.sync(); desk.sync()
            }
            fun exchange() = repeat(2) { w.a.sync(); desk.sync() }
            exchange()
            w.a.convertsSoon(temp.resolve("work$worlds-mixed").toFile())
            exchange()
            fun lists(files: List<String>, read: (String) -> ByteArray?) = files.filter { !it.startsWith(".fanotes/") }.sorted().associateWith { sha256Hex(read(it)!!) }
            val here = lists(w.a.files(), w.a::bytes)
            val there = lists(desk.files(), desk::bytes)
            val shown = entries(kind, shownText(w.a, kind)).toSortedSet()
            report("$name\tA=$shown\tfiles: ${here.keys} | ${there.keys}")
            assertEquals(here, there, name)
            assertEquals(setOf(path), here.keys, name)
            assertEquals(true, shown.containsAll(listOf("new-1", "other-1")), "$name: $shown")
            exchange()
            assertEquals(here, lists(w.a.files(), w.a::bytes), "$name: still the same on Android")
            assertEquals(here, lists(desk.files(), desk::bytes), "$name: still the same on the desktop")
        }
    }

    // ── Control: one entry deleted in the list itself is a deletion on every device ──

    @TestFactory
    fun controlOneEntryDeleted(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf(false, true).map { elsewhere ->
                val name = "control ${kind.name.lowercase()} ${format.name.lowercase()}" + (if (elsewhere) " elsewhere" else "")
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val old = (1..4).map { "old-$it" }
                    val full = list(kind, old, false)
                    if (format == Format.LOOSE) w.a.put(kind.legacy, full.toByteArray()) else w.a.put(twin(kind), archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    w.share()
                    if (elsewhere) {
                        appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                        w.b.sync()
                    }
                    appWrite(w.a, kind, without(kind, shownText(w.a, kind)!!, "old-2"))
                    val failures = ArrayList<String>()
                    w.exchange(failures)
                    w.exchange(failures)
                    val expected = (old - "old-2" + listOfNotNull("other-1".takeIf { elsewhere })).toSortedSet()
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                    for ((device, there) in shown) assertEquals(expected, there, "$name on $device")
                }
            }
        }
    }

    // ── The same list put back, and a sync that breaks off ──

    /**
     * A list the user renamed and renamed back, or took out of the trash, is the one both devices had and not a new one: what was
     * deleted from it on either side stays deleted (a case of Kanti+). The mark of the rename or trash is still open then.
     */
    @TestFactory
    fun aListPutBackKeepsTheDeletions(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf("renamed", "trashed", "left alone").flatMap { how ->
                listOf(false, true).flatMap { restart ->
                    listOf(false, true).map { long -> putBack("put back ${kind.name.lowercase()} ${format.name.lowercase()} $how${if (long) " large" else ""}${if (restart) " restart" else ""}", kind, format, how, restart, long) }
                }
            }
        }
    }

    private fun putBack(name: String, kind: Kind, format: Format, how: String, restart: Boolean, long: Boolean): DynamicTest = DynamicTest.dynamicTest(name) {
        val w = World()
        if (format != Format.LOOSE) w.a.convertAccount()
        val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
        val old = (1..if (long) 40 else 4).map { "old-$it" }
        val full = list(kind, old, long)
        w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
        w.share()
        appWrite(w.b, kind, added(kind, without(kind, shownText(w.b, kind)!!, "old-3"), "other-1"))
        w.b.sync()
        when (how) {
            "renamed" -> { appRename(w.a, path, "Alt"); appRename(w.a, path.replace(kind.title, "Alt"), kind.title) }
            "trashed" -> {
                val id = UUID.randomUUID().toString()
                store(w.a).trashEntry(path, id, ch.fasrv.fanotes.famd.isoNow())
                store(w.a).restoreTrash(id)
                w.a.engine.notifyLocalChange()
            }
        }
        assertEquals(true, w.a.bytes(path) != null, "$name: the list is back")
        appWrite(w.a, kind, without(kind, shownText(w.a, kind)!!, "old-2"))
        if (restart) { runBlockingSession(w.a); w.a.restart() }
        val failures = ArrayList<String>()
        w.exchange(failures)
        val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
        report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second.size}" }}\tfailed: ${failures.joinToString(" | ")}")
        val expected = (old - "old-2" - "old-3" + "other-1").toSortedSet()
        assertEquals(shown.map { it.first to expected }, shown, name)
        assertEquals(emptyList<String>(), listOf(w.a, w.b).flatMap { it.files() }.filter { "Konflikt" in it }, name)
        assertEquals(emptyList<String>(), failures, name)
    }

    /** The new list is up, then the connection goes: the mark of the trash stays open. A deletion on the other device holds all the same. */
    @TestFactory
    fun aDeletionElsewhereAfterABrokenOffSyncHolds(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf(false, true).map { restart ->
                val name = "broken off ${kind.name.lowercase()} ${format.name.lowercase()}${if (restart) " restart" else ""}"
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                    val full = list(kind, (1..4).map { "old-$it" }, false)
                    w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    // Its deletion comes after the lists are up.
                    w.a.put("Notiz.md", "# Notiz\n\nText\n".toByteArray())
                    w.share()
                    appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                    w.b.sync()
                    appTrash(w.a, path)
                    val anew = added(kind, null, "new-1")
                    if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                    appTrash(w.a, "Notiz.md")
                    w.proxy.dropDeletes = true
                    val broken = runCatching { w.a.sync() }
                    w.proxy.dropDeletes = false
                    val failures = ArrayList<String>()
                    w.b.sync()
                    assertEquals(true, "new-1" in entries(kind, shownText(w.b, kind)), "$name: the new list was up; ${broken.exceptionOrNull()?.message}")
                    appWrite(w.b, kind, without(kind, shownText(w.b, kind)!!, "old-2"))
                    w.b.sync()
                    appWrite(w.a, kind, added(kind, shownText(w.a, kind), "new-2"))
                    if (restart) { runBlockingSession(w.a); w.a.restart() }
                    w.exchange(failures)
                    val expected = sortedSetOf("old-1", "old-3", "old-4", "other-1", "new-1", "new-2")
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(shown.map { it.first to expected }, shown, name)
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /**
     * The new list is on the server, and then the connection goes or the app ends before it knows: the mark of the trash has done
     * its work. What the user takes out of the new list afterwards stays away, even when nothing of it is left.
     */
    @TestFactory
    fun aNewListOnTheServerIsTheCommonOne(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf(false, true).map { unanswered ->
                val name = "sent ${kind.name.lowercase()} ${format.name.lowercase()}${if (unanswered) " without an answer" else ""}"
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                    val full = list(kind, listOf("old-1", "old-2"), false)
                    w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    for (note in listOf("Notiz.md", "Zettel.md")) w.a.put(note, "# Notiz\n\nText\n".toByteArray())
                    w.share()
                    appTrash(w.a, path)
                    val anew = added(kind, null, "new-1")
                    if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                    appTrash(w.a, "Notiz.md")
                    if (unanswered) {
                        w.proxy.dropAnswers = true
                        runCatching { w.a.sync() }
                        w.proxy.dropAnswers = false
                        runBlockingSession(w.a); w.a.restart()
                    }
                    w.proxy.dropDeletes = true
                    runCatching { w.a.sync() }
                    w.proxy.dropDeletes = false
                    w.b.sync()
                    assertEquals(setOf("new-1"), entries(kind, shownText(w.b, kind)), "$name: the new list is up")
                    appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                    w.b.sync()
                    appWrite(w.a, kind, added(kind, without(kind, shownText(w.a, kind)!!, "new-1"), "new-2"))
                    val failures = ArrayList<String>()
                    w.exchange(failures)
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(shown.map { it.first to sortedSetOf("new-2", "other-1") }, shown, name)
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /**
     * The user takes the list away while the sync works on that very list (cases of Kanti+): it stays away. Also when it is the second
     * time, with the mark of the first one still open, and the sync could take the one for the other.
     */
    @TestFactory
    fun aListTakenAwayDuringItsOwnSyncStaysAway(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            Action.entries.flatMap { action ->
                listOf("upload", "upload of a new list", "upload of a new list joined with the old one").map { during ->
                    val name = "taken away ${kind.name.lowercase()} ${format.name.lowercase()} ${action.name.lowercase()} during the $during"
                    DynamicTest.dynamicTest(name) {
                        val w = World()
                        if (format != Format.LOOSE) w.a.convertAccount()
                        val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                        val full = list(kind, (1..4).map { "old-$it" }, false)
                        w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                        w.share()
                        if ("joined" in during) { appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1")); w.b.sync() }
                        if (during == "upload") appWrite(w.a, kind, added(kind, shownText(w.a, kind), "new-1"))
                        else {
                            appTrash(w.a, path)
                            val anew = added(kind, null, "new-1")
                            if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                        }
                        w.proxy.beforePut = {
                            if (action == Action.TRASH) appTrash(w.a, path) else appRename(w.a, path, "Alt")
                            // Long enough for the engine to hear of it before the answer comes.
                            Thread.sleep(500)
                        }
                        val failures = ArrayList<String>()
                        runCatching { w.a.sync() }.onFailure { failures += it.message.orEmpty() }
                        assertEquals(null, w.proxy.beforePut, "$name: there was an upload")
                        runBlockingSession(w.a); w.a.restart()
                        w.exchange(failures)
                        report("$name\tA=${w.a.files().filter { !it.startsWith(".") }} B=${w.b.files().filter { !it.startsWith(".") }}\tfailed: ${failures.joinToString(" | ")}")
                        for (device in listOf(w.a, w.b, w.fresh())) assertEquals(null, device.bytes(path), "$name: on ${device.name}")
                        if (action == Action.RENAME) assertEquals(true, w.a.bytes(path.replace(kind.title, "Alt")) != null, "$name: the renamed one is there")
                        assertEquals(emptyList<String>(), failures, name)
                    }
                }
            }
        }
    }

    /**
     * The user trashes the list again right after one of the sync's looks at the folder, each of them in turn up to the last: it stays
     * away. The mark of the first trash is still open then, or was just settled.
     */
    @TestFactory
    fun aListTrashedAgainAfterALookStaysAway(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf("written anew", "put back").map { first ->
                val name = "trashed again ${kind.name.lowercase()} ${format.name.lowercase()} $first"
                DynamicTest.dynamicTest(name) {
                    var at = 1
                    while (true) {
                        val w = World()
                        if (format != Format.LOOSE) w.a.convertAccount()
                        val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                        val full = list(kind, listOf("old-1", "old-2"), false)
                        w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                        w.share()
                        val old = w.a.bytes(path)!!
                        appTrash(w.a, path)
                        val anew = added(kind, null, "new-1")
                        if (first == "put back") w.a.put(path, old)
                        else if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                        var looks = 0
                        w.a.afterScan = { if (++looks == at) appTrash(w.a, path) }
                        val failures = ArrayList<String>()
                        runCatching { w.a.sync() }.onFailure { failures += it.message.orEmpty() }
                        w.a.afterScan = null
                        if (looks < at) {
                            report("$name\tlooks in one sync: $looks")
                            assertEquals(true, looks >= 2, "$name: $looks looks")
                            break
                        }
                        w.exchange(failures)
                        for (device in listOf(w.a, w.b, w.fresh())) assertEquals(null, device.bytes(path), "$name after look $at: on ${device.name}")
                        assertEquals(emptyList<String>(), failures, "$name after look $at")
                        at++
                    }
                }
            }
        }
    }

    /**
     * An ordinary note, trashed and written anew. While the new one is on its way up the user trashes it too and writes a short one:
     * that is the note now. Without the second mark the short one would pass for a file that lost its content, and be put aside.
     */
    @Test
    fun aNoteTrashedAgainDuringTheUploadOfTheNewOneStaysAway() {
        val w = World()
        fun long(word: String) = (1..300).joinToString("\n") { "$word line $it of the note" } + "\n"
        w.a.put("Heft.md", long("old"))
        w.share()
        appTrash(w.a, "Heft.md")
        w.a.put("Heft.md", long("new"))
        w.proxy.beforePut = {
            appTrash(w.a, "Heft.md")
            w.a.put("Heft.md", "short\n")
            // Long enough for the engine to hear of it before the answer comes.
            Thread.sleep(500)
        }
        val failures = ArrayList<String>()
        runCatching { w.a.sync() }.onFailure { failures += it.message.orEmpty() }
        assertEquals(null, w.proxy.beforePut, "there was an upload")
        w.exchange(failures)
        for (device in listOf(w.a, w.b, w.fresh())) {
            assertEquals(listOf("Heft.md"), device.files().filter { !it.startsWith(".") }, device.name)
            assertEquals("short\n", device.bytes("Heft.md")!!.decodeToString(), device.name)
        }
        assertEquals(emptyList<String>(), failures)
    }

    /**
     * A new list is on its way up when the user takes it away too and writes another one. The other device adds to the one it got: all
     * three stay, because neither new list is a deletion in the one before.
     */
    @TestFactory
    fun aSecondNewListDuringTheUploadIsNewAsWell(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            Action.entries.map { action ->
                val name = "second new list ${kind.name.lowercase()} ${format.name.lowercase()} ${action.name.lowercase()}"
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                    val full = list(kind, listOf("old-1", "old-2"), false)
                    w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    w.share()
                    fun write(id: String) {
                        val anew = added(kind, null, id)
                        if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                    }
                    appTrash(w.a, path)
                    write("new-1")
                    w.proxy.beforePut = {
                        if (action == Action.TRASH) appTrash(w.a, path) else appRename(w.a, path, "Alt")
                        write("new-2")
                        Thread.sleep(500)
                    }
                    val failures = ArrayList<String>()
                    runCatching { w.a.sync() }.onFailure { failures += it.message.orEmpty() }
                    w.b.sync()
                    assertEquals(setOf("new-1"), entries(kind, shownText(w.b, kind)), "$name: the first new list went up")
                    appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                    w.b.sync()
                    w.exchange(failures)
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(shown.map { it.first to sortedSetOf("new-1", "new-2", "other-1") }, shown, name)
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /**
     * A list written anew without an entry, and a save into it while the account's version downloads: that write is put off, and at
     * the next one it is still a new list, so the old entries stay (a case of Kanti+).
     */
    @TestFactory
    fun aSaveDuringTheDownloadKeepsTheOldEntries(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf(false, true).map { one ->
                val name = "save during the download ${kind.name.lowercase()} ${format.name.lowercase()}${if (one) " with an entry" else " empty"}"
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                    val full = list(kind, listOf("old-1", "old-2"), false)
                    w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    w.share()
                    appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                    w.b.sync()
                    appTrash(w.a, path)
                    val anew = if (one) added(kind, null, "new-0") else list(kind, emptyList(), false)
                    if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                    w.proxy.afterGet = { appWrite(w.a, kind, added(kind, shownText(w.a, kind), "new-1")) }
                    val failures = ArrayList<String>()
                    w.exchange(failures)
                    assertEquals(null, w.proxy.afterGet, "$name: there was a download")
                    val expected = (listOf("old-1", "old-2", "other-1", "new-1") + if (one) listOf("new-0") else emptyList()).toSortedSet()
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(shown.map { it.first to expected }, shown, name)
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /** The new list was open during a sync, so it was not looked at: at the next one it is still a new list. */
    @TestFactory
    fun aNewListThatWasBusyIsStillNew(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).map { format ->
            val name = "busy ${kind.name.lowercase()} ${format.name.lowercase()}"
            DynamicTest.dynamicTest(name) {
                val w = World()
                if (format != Format.LOOSE) w.a.convertAccount()
                val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                val full = list(kind, listOf("old-1", "old-2"), false)
                w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                w.share()
                appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                w.b.sync()
                appTrash(w.a, path)
                val anew = added(kind, null, "new-1")
                if (format == Format.ARCHIVE) w.a.put(path, archive(kind, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, kind, anew)
                w.a.busy = setOf(path)
                w.a.sync()
                w.a.busy = emptySet()
                runBlockingSession(w.a); w.a.restart()
                val failures = ArrayList<String>()
                w.exchange(failures)
                val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                assertEquals(shown.map { it.first to sortedSetOf("old-1", "old-2", "other-1", "new-1") }, shown, name)
                assertEquals(emptyList<String>(), failures, name)
            }
        }
    }

    /**
     * A list just at the size guard's edges, nearly all of it deleted in it. The server counts the encrypted sizes, 28 bytes more:
     * what it takes goes up, what it refuses stays beside the full list as one copy, and after that nothing is sent any more
     * (a case of Kanti+).
     */
    @TestFactory
    fun aListAtTheSizeGuardsEdgeSettles(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(4067, 4068, 4095, 4096).flatMap { before ->
            listOf(996, 997, 1024).map { after ->
                val name = "edge ${kind.name.lowercase()} $before to $after"
                DynamicTest.dynamicTest(name) {
                    fun text(first: Int, others: Int): String {
                        val pads = mapOf("t1" to first, "t2" to others - 2 * (others / 3), "t3" to others / 3, "t4" to others / 3)
                        return if (kind == Kind.TASKS) serializeHomeworkMarkdown(HomeworkDocument(pads.map { (id, pad) -> task(id, false).copy(notes = "x".repeat(pad)) }))
                        else serializeCalendarMarkdown(emptyCalendar().copy(events = pads.map { (id, pad) -> event(id, false).copy(notes = "x".repeat(pad)) }))
                    }
                    fun shortened(text: String) = listOf("t2", "t3", "t4").fold(text) { left, id -> without(kind, left, id) }
                    val first = 1 + after - shortened(text(1, 3)).toByteArray().size
                    val full = text(first, 3 + before - text(first, 3).toByteArray().size)
                    val short = shortened(full)
                    assertEquals(before to after, full.toByteArray().size to short.toByteArray().size, "$name: the sizes")
                    val refused = before + 28 >= 4096 && (after + 28 <= 1024 || (after + 28) * 4 < before + 28)
                    val w = World()
                    w.a.put(kind.legacy, full.toByteArray())
                    w.share()
                    appWrite(w.a, kind, short)
                    assertEquals(after, w.a.bytes(kind.legacy)!!.size, "$name: written as it is")
                    val failures = ArrayList<String>()
                    val rounds = (1..4).map { w.proxy.seen.clear(); val loads = w.a.downloads.get(); w.a.sync(); w.proxy.seen.toList() to w.a.downloads.get() - loads }
                    w.exchange(failures)
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                    val copies = w.a.files().filter { "Konflikt" in it }
                    report("$name\trounds: $rounds\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tcopies ${copies.size}\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(emptyList<String>() to 0, rounds.last(), "$name: it settles")
                    assertEquals(shown.map { it.first to if (refused) sortedSetOf("t1", "t2", "t3", "t4") else sortedSetOf("t1") }, shown, name)
                    assertEquals(if (refused) 1 else 0, copies.size, "$name: $copies")
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /**
     * The app puts the event of a due task, and that of an exam, into every calendar under the same id. A new calendar that
     * holds one is a new one all the same: changed on the other device, the trashed calendar comes back with its other events.
     */
    @TestFactory
    fun aNewCalendarWithTheSameTaskOrExamIsNew(): List<DynamicTest> = Format.entries.flatMap { format ->
        listOf("task added", "task ticked", "exam").flatMap { what ->
            listOf(false, true).map { long ->
                val name = "comes back by itself ${format.name.lowercase()} $what${if (long) " large" else ""}"
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val path = if (format == Format.LOOSE) Kind.CALENDAR.legacy else twin(Kind.CALENDAR)
                    val old = (1..if (long) 40 else 3).map { "old-$it" }
                    val due = HomeworkTask("t1", "Task", dueDate = "2026-12-29", createdAt = "2026-12-01T10:00:00Z", updatedAt = "2026-12-01T10:00:00Z")
                    val exam = event("schulnetz-77", false)
                    fun filled(calendar: CalendarDocument, tasks: List<HomeworkTask>) =
                        if (what == "exam") calendar.copy(events = calendar.events + exam) else ch.fasrv.fanotes.desk.applyHomeworkToCalendar(calendar, HomeworkDocument(tasks))
                    val full = serializeCalendarMarkdown(filled(parseCalendarMarkdown(list(Kind.CALENDAR, old, long)), listOf(due)))
                    w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(Kind.CALENDAR, full, "2026-12-01T08:00:00.000Z"))
                    w.share()
                    appWrite(w.b, Kind.CALENDAR, added(Kind.CALENDAR, shownText(w.b, Kind.CALENDAR), "other-1"))
                    w.b.sync()
                    appTrash(w.a, path)
                    val tasks = if (what == "task ticked") listOf(due.copy(done = true)) else listOf(due, due.copy(id = "t2"))
                    val anew = serializeCalendarMarkdown(filled(emptyCalendar(), tasks))
                    if (format == Format.ARCHIVE) w.a.put(path, archive(Kind.CALENDAR, anew, ch.fasrv.fanotes.famd.isoNow())) else appWrite(w.a, Kind.CALENDAR, anew)
                    val failures = ArrayList<String>()
                    w.exchange(failures)
                    if (format == Format.ARCHIVE_APP) { w.round(); w.exchange(failures) }
                    val byItself = when (what) { "exam" -> listOf("schulnetz-77"); "task ticked" -> listOf("hw:t1"); else -> listOf("hw:t1", "hw:t2") }
                    val expected = (old + byItself + "other-1").toSortedSet()
                    val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(Kind.CALENDAR, shownText(it, Kind.CALENDAR)).toSortedSet() }
                    report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second.size}" }}\tfailed: ${failures.joinToString(" | ")}")
                    assertEquals(shown.map { it.first to expected }, shown, name)
                    assertEquals(emptyList<String>(), failures, name)
                }
            }
        }
    }

    /** Nothing trashed or renamed: a list cleared in place and filled with one new entry is no new list, its old entries stay deleted. */
    @TestFactory
    fun aListClearedInPlaceStaysCleared(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).map { format ->
            val name = "cleared in place ${kind.name.lowercase()} ${format.name.lowercase()}"
            DynamicTest.dynamicTest(name) {
                val w = World()
                if (format != Format.LOOSE) w.a.convertAccount()
                val path = if (format == Format.LOOSE) kind.legacy else twin(kind)
                val old = listOf("old-1", "old-2", "old-3")
                val full = list(kind, old, false)
                w.a.put(path, if (format == Format.LOOSE) full.toByteArray() else archive(kind, full, "2026-12-01T08:00:00.000Z"))
                w.share()
                appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                w.b.sync()
                appWrite(w.a, kind, added(kind, old.fold(shownText(w.a, kind)!!) { text, id -> without(kind, text, id) }, "new-1"))
                val failures = ArrayList<String>()
                w.exchange(failures)
                val shown = listOf(w.a, w.b, w.fresh()).map { it.name to entries(kind, shownText(it, kind)).toSortedSet() }
                report("$name\t${shown.joinToString(" ") { "${it.first}=${it.second}" }}\tfailed: ${failures.joinToString(" | ")}")
                assertEquals(shown.map { it.first to sortedSetOf("new-1", "other-1") }, shown, name)
                assertEquals(emptyList<String>(), failures, name)
            }
        }
    }

    // ── Control: most entries of a large list deleted in the list itself ──

    /**
     * A list that lost most of its size at once is not told from a damaged one, so the entries come back, as before, and what
     * the user left stays beside it as a copy. Every device shows the same list.
     */
    @TestFactory
    fun controlMostEntriesDeleted(): List<DynamicTest> = Kind.entries.flatMap { kind ->
        listOf(Format.LOOSE, Format.ARCHIVE).flatMap { format ->
            listOf(false, true).map { elsewhere ->
                val name = "control most ${kind.name.lowercase()} ${format.name.lowercase()}" + (if (elsewhere) " elsewhere" else "")
                DynamicTest.dynamicTest(name) {
                    val w = World()
                    if (format != Format.LOOSE) w.a.convertAccount()
                    val old = (1..300).map { "old-$it" }
                    val full = list(kind, old, true)
                    if (format == Format.LOOSE) w.a.put(kind.legacy, full.toByteArray()) else w.a.put(twin(kind), archive(kind, full, "2026-12-01T08:00:00.000Z"))
                    w.share()
                    if (elsewhere) {
                        appWrite(w.b, kind, added(kind, shownText(w.b, kind), "other-1"))
                        w.b.sync()
                    }
                    val gone = old.drop(10)
                    appWrite(w.a, kind, gone.fold(shownText(w.a, kind)!!) { text, id -> without(kind, text, id) })
                    val failures = ArrayList<String>()
                    w.exchange(failures)
                    w.exchange(failures)
                    val other = listOfNotNull("other-1".takeIf { elsewhere })
                    val expected = (old + other).toSet()
                    report("$name\t${listOf(w.a, w.b).joinToString(" ") { "${it.name}=${entries(kind, shownText(it, kind)).size}" }}\tfailed: ${failures.joinToString(" | ")}")
                    for (device in listOf(w.a, w.b, w.fresh())) assertEquals(expected, entries(kind, shownText(device, kind)), "$name on ${device.name}")
                    val copies = w.a.files().filter { "Konflikt" in it }
                    assertEquals(1, copies.size, "$name: $copies")
                }
            }
        }
    }
}
