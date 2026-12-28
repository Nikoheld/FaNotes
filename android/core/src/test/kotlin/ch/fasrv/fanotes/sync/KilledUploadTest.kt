package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.vault.NoteStore
import java.net.InetSocketAddress
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID
import okhttp3.RequestBody.Companion.toRequestBody
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.DynamicTest
import org.junit.jupiter.api.TestFactory
import org.junit.jupiter.api.TestInstance

/**
 * The app is killed while a note is being sent, before or after the server has it, and starts again. The real engine against the
 * real server code; made-up notes only. Nothing the user wrote is lost, nothing is there twice, and there is no conflict copy
 * where only one device wrote.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class KilledUploadTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val password = "korrektes Pferd Batterie Äpfel"
    private var worlds = 0
    private val generator = ch.fasrv.fanotes.fanote.FanoteGenerator("Kanti+", "2026.12.3", "android")

    @BeforeAll
    fun start() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cross-client sync test required but $missing")
        Assumptions.assumeTrue(missing == null, "cross-client sync test skipped: $missing")
        temp = Files.createTempDirectory("killed-upload")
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

    /** The server as device A sees it. [kill] runs once, when an upload of a file is about to reach the server or just did. */
    private class Proxy(private val target: String) : AutoCloseable {
        /** From the kill on nothing gets through and no answer comes back, until the app has started again. */
        @Volatile var dead = false
        /** Which request the kill waits for. */
        @Volatile var killOn: (method: String, path: String) -> Boolean = { method, path -> method == "PUT" && "/files/" in path }
        /** The server names a small size from which files go up in parts. */
        @Volatile var smallParts = false
        /** Something before the server refuses every body sent as one request, with its own page. */
        @Volatile var refuseWhole = false
        @Volatile var killBefore: (() -> Unit)? = null
        @Volatile var killAfter: (() -> Unit)? = null
        private val client = plainHttpTestClient()
        private val pool = java.util.concurrent.Executors.newCachedThreadPool()
        private val server = com.sun.net.httpserver.HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        val origin: String get() = "http://127.0.0.1:${server.address.port}"

        init {
            server.executor = pool
            server.createContext("/") { exchange ->
                try {
                    val sent = exchange.requestBody.readBytes()
                    if (dead) return@createContext
                    val upload = killOn(exchange.requestMethod, exchange.requestURI.path)
                    if (refuseWhole && exchange.requestMethod == "PUT" && "/files/" in exchange.requestURI.path) {
                        val page = "<html>413</html>".toByteArray()
                        exchange.responseHeaders.add("Content-Type", "text/html")
                        exchange.sendResponseHeaders(413, page.size.toLong())
                        exchange.responseBody.write(page)
                        return@createContext
                    }
                    if (upload) killBefore?.let { killBefore = null; dead = true; it(); return@createContext }
                    val request = okhttp3.Request.Builder().url(target + exchange.requestURI.toString())
                    for ((name, values) in exchange.requestHeaders) {
                        if (name.lowercase() in setOf("host", "content-length", "connection", "accept-encoding", "expect")) continue
                        for (value in values) request.addHeader(name, value)
                    }
                    val method = exchange.requestMethod
                    request.method(method, if (method in setOf("PUT", "POST", "PATCH") || sent.isNotEmpty()) sent.toRequestBody() else null)
                    client.newCall(request.build()).execute().use { response ->
                        var body = response.body?.bytes() ?: ByteArray(0)
                        if (smallParts && exchange.requestURI.path.endsWith("/limits")) body = body.decodeToString().replace(Regex("\"minBytes\"\\s*:\\s*\\d+"), "\"minBytes\":2000").toByteArray()
                        if (upload) killAfter?.let { check(response.isSuccessful) { "upload refused ${response.code}" }; killAfter = null; dead = true; it(); return@createContext }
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

    private inner class World {
        private val root: Path
        private val email: String
        val proxy: Proxy
        val a: AndroidDevice
        val b: AndroidDevice
        private val stateFile get() = root.resolve("a/sync-state/state.json").toFile()

        init {
            closeAll()
            if (worlds % 8 == 0) {
                driver?.close()
                driver = DesktopDriver.start()
            }
            root = Files.createDirectories(temp.resolve("world${++worlds}"))
            email = "killed$worlds.${System.nanoTime() % 1_000_000}@example.test"
            proxy = Proxy(driver!!.origin).also { opened += it }
            a = AndroidDevice(proxy.origin, "A", "android", root.resolve("a"), mergeBases = true).also { opened += it }
            a.register(email, password)
            b = AndroidDevice(driver!!.origin, "B", "android-phone", root.resolve("b"), mergeBases = true).also { opened += it }
            b.login(email, password)
        }

        /**
         * A cycle in which the app is killed: what it had written down at that moment is all the next start finds. With [lives] only
         * the connection breaks, and the app goes on.
         */
        fun killedSync(arrived: Boolean, lives: Boolean, confirmsEarlier: Boolean = false) {
            fun known() = ch.fasrv.fanotes.json.parseJson(stateFile.readText()).let { it as ch.fasrv.fanotes.json.JsonValue.Obj }.obj("files")!!.fields
                .mapValues { (_, file) -> (file as ch.fasrv.fanotes.json.JsonValue.Obj).let { it.string("sha256") to it.double("revision") } }
            val before = known()
            var written: AndroidDevice.Written? = null
            val kill = { written = a.written() }
            if (arrived) proxy.killAfter = kill else proxy.killBefore = kill
            runCatching { a.sync() }
            assertTrue(written != null, "the app was killed during its request")
            if (!lives) written!!.let { left -> a.restart(left.records) { left.state } }
            // What the state says of a file is proof that the server has it (Kanti+ empties lists on it): never of a mere attempt.
            if (!confirmsEarlier) assertEquals(before, known(), "the state knows only what the server confirmed")
            proxy.dead = false
        }

        fun exchange() {
            repeat(2) { a.sync(); b.sync() }
            a.sync()
        }
    }

    private fun store(device: AndroidDevice) = NoteStore(
        device.vault,
        changes = object : ch.fasrv.fanotes.vault.NoteChanges {
            override fun gone(paths: List<String>) = device.engine.goneHere(paths)
        },
    )

    private enum class Format { MD, FANOTE, TASKS }
    private enum class Then { NOTHING, TYPED_ON, TAKEN_BACK, TRASHED, RENAMED, OTHER_DEVICE }

    private fun path(format: Format) = when (format) { Format.MD -> "Notiz.md"; Format.FANOTE -> "Notiz.fanote"; Format.TASKS -> "Hausaufgaben.md" }

    /** The note with [words], all in one line, or the task list with one task each. */
    private fun content(format: Format, vararg words: String): ByteArray = when (format) {
        Format.MD -> "# Notiz\n\n${words.joinToString(" ")}\n".toByteArray()
        Format.FANOTE -> ch.fasrv.fanotes.vault.newMarkdownFanote("Notiz", "# Notiz\n\n${words.joinToString(" ")}\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z")
        Format.TASKS -> serializeHomeworkMarkdown(HomeworkDocument(words.map { HomeworkTask(it, "Aufgabe $it", createdAt = "2026-12-01T10:00:00Z", updatedAt = "2026-12-01T10:00:00Z") })).toByteArray()
    }

    private fun text(device: AndroidDevice, path: String): String = device.bytes(path)!!.let { bytes ->
        if (path.endsWith(".fanote")) java.util.zip.ZipInputStream(bytes.inputStream()).use { zip ->
            generateSequence { zip.nextEntry }.first { it.name == "note.md" }
            zip.readBytes().decodeToString()
        } else bytes.decodeToString()
    }

    private fun notes(device: AndroidDevice) = device.files().filterNot { it.startsWith(".") }

    @TestFactory
    fun nothingIsLostOrDoubled(): List<DynamicTest> = Format.entries.flatMap { format ->
        listOf(true, false).flatMap { known ->
            listOf(true to false, true to true, false to false).flatMap { (arrived, lives) ->
                Then.entries.map { then ->
                    val name = "${format.name.lowercase()} ${if (known) "changed" else "new"} ${if (arrived) "arrived" else "not arrived"} ${if (lives) "connection lost" else "killed"} ${then.name.lowercase()}"
                    DynamicTest.dynamicTest(name) { check(format, known, arrived, lives, then) }
                }
            }
        }
    }

    /** All words of the notes on [device], also of the copies. */
    private fun allText(device: AndroidDevice) = notes(device).joinToString("\n") { text(device, it) }

    private fun assertNothingLost(w: World, vararg words: String) {
        assertEquals(notes(w.a), notes(w.b), "the same files on both\n${w.a.log()}")
        for (device in listOf(w.a, w.b)) for (word in words) assertTrue(word in allText(device), "„$word“ on ${device.name}: ${allText(device)}")
    }

    /** What the server has is not what this device sent any more: the record settles nothing, and the other device's edit stays. */
    @TestFactory
    fun anEditOfAnotherDeviceAfterwardsIsNeverOurs(): List<DynamicTest> = listOf(Format.MD, Format.FANOTE).flatMap { format ->
        listOf(false, true).flatMap { lives ->
            listOf(Then.TRASHED, Then.RENAMED, Then.TYPED_ON, Then.TAKEN_BACK).map { then ->
                DynamicTest.dynamicTest("${format.name.lowercase()} ${if (lives) "connection lost" else "killed"} other device ${then.name.lowercase()}") {
                    val w = World()
                    if (format == Format.FANOTE) w.a.convertAccount()
                    val path = path(format)
                    w.a.put(path, content(format, "eins"))
                    w.exchange()
                    w.a.put(path, content(format, "eins", "zwei"))
                    w.killedSync(arrived = true, lives = lives)
                    w.b.sync()
                    w.b.put(path, content(format, "eins", "zwei", "vier"))
                    w.b.sync()
                    when (then) {
                        Then.TRASHED -> { store(w.a).trashEntry(path, UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow()); w.a.engine.notifyLocalChange() }
                        Then.RENAMED -> { store(w.a).rename(path, "Anders"); w.a.engine.notifyLocalChange() }
                        Then.TYPED_ON -> w.a.put(path, content(format, "eins", "zwei", "drei"))
                        else -> w.a.put(path, content(format, "eins", "fuenf"))
                    }
                    w.exchange()
                    assertNothingLost(w, "eins", "zwei", "vier")
                    if (then == Then.TYPED_ON) assertNothingLost(w, "drei")
                    if (then == Then.TAKEN_BACK) assertNothingLost(w, "fuenf")
                    if (then == Then.TRASHED) assertEquals(listOf(path), notes(w.a), "the edited note is back, once")
                }
            }
        }
    }

    @TestFactory
    fun twoUploadsInARow(): List<DynamicTest> = listOf(Format.MD, Format.FANOTE).flatMap { format ->
        listOf(false, true).flatMap { lives ->
            listOf(false, true).map { secondLost ->
                DynamicTest.dynamicTest("${format.name.lowercase()} ${if (lives) "connection lost" else "killed"} ${if (secondLost) "both answers lost" else "only the first answer lost"}") {
                    val w = World()
                    if (format == Format.FANOTE) w.a.convertAccount()
                    val path = path(format)
                    w.a.put(path, content(format, "eins"))
                    w.exchange()
                    w.a.put(path, content(format, "eins", "zwei"))
                    w.killedSync(arrived = true, lives = lives)
                    w.a.put(path, content(format, "eins", "zwei", "drei"))
                    if (secondLost) w.killedSync(arrived = true, lives = lives, confirmsEarlier = true) else w.a.sync()
                    w.a.put(path, content(format, "eins", "zwei", "drei", "vier"))
                    w.exchange()
                    assertEquals(listOf(path), notes(w.a), w.a.log())
                    assertNothingLost(w, "eins zwei drei vier")
                }
            }
        }
    }

    /** No record (an update from an older build), a damaged one, or no room to write one: as before, both versions are kept. */
    @TestFactory
    fun withoutARecordNothingIsLost(): List<DynamicTest> = listOf(Format.MD, Format.FANOTE).flatMap { format ->
        listOf("none, as under another vault id or after an older build", "damaged", "of a newer build", "disk full").map { record ->
            DynamicTest.dynamicTest("${format.name.lowercase()} record $record") {
                val w = World()
                if (format == Format.FANOTE) w.a.convertAccount()
                val path = path(format)
                w.a.put(path, content(format, "eins"))
                w.exchange()
                if (record == "disk full") w.a.recordsFail = java.io.IOException("No space left on device")
                w.a.put(path, content(format, "eins", "zwei"))
                w.killedSync(arrived = true, lives = false)
                when (record) {
                    "none, as under another vault id or after an older build" -> w.a.replaceRecords()
                    "damaged" -> w.a.replaceRecords("{\"v\":1,\"sent\":[{\"sha256")
                    "of a newer build" -> w.a.replaceRecords("{\"v\":2,\"sent\":{}}")
                }
                w.a.put(path, content(format, "eins", "zwei", "drei"))
                w.exchange()
                assertNothingLost(w, "eins zwei", "drei")
                // The upload itself does not depend on the record.
                w.a.put("Neu.md", "# Neu\n")
                w.exchange()
                assertTrue("Neu.md" in notes(w.b))
            }
        }
    }

    /** Our own deletion comes back with the next pull. The user has the note again by then: it stays, and goes up again. */
    @TestFactory
    fun aNoteTakenBackAfterItsDeletionStays(): List<DynamicTest> = Format.entries.flatMap { format ->
        listOf(false, true).flatMap { lives ->
            listOf(false, true).map { renamed ->
                DynamicTest.dynamicTest("${format.name.lowercase()} ${if (lives) "connection lost" else "killed"} ${if (renamed) "renamed back" else "out of the trash"}") {
                    val w = World()
                    if (format == Format.FANOTE) w.a.convertAccount()
                    val path = path(format)
                    w.a.put("Andere.md", "# Andere\n")
                    w.a.put(path, content(format, "eins", "zwei"))
                    w.exchange()
                    val trashed = UUID.randomUUID().toString()
                    val other = if (renamed) store(w.a).rename(path, "Anders") else { store(w.a).trashEntry(path, trashed, ch.fasrv.fanotes.famd.isoNow()); "" }
                    w.a.engine.notifyLocalChange()
                    w.proxy.killOn = { method, file -> method == "DELETE" && "/files/" in file }
                    // The upload of the new name is confirmed in the same cycle.
                    w.killedSync(arrived = true, lives = lives, confirmsEarlier = renamed)
                    if (renamed) assertEquals(path, store(w.a).rename(other, path.substringBeforeLast('.'))) else assertEquals(path, store(w.a).restoreTrash(trashed))
                    w.a.engine.notifyLocalChange()
                    w.exchange()
                    for (device in listOf(w.a, w.b)) {
                        assertEquals(listOf("Andere.md", path).sorted(), notes(device), "files on ${device.name}\n${w.a.log()}")
                        for (word in listOf("eins", "zwei")) assertTrue(word in text(device, path), text(device, path))
                    }
                }
            }
        }
    }

    /** The same for a file that goes up in parts, also when only a proxy before the server refused it as a whole. */
    @TestFactory
    fun aFileSentInParts(): List<DynamicTest> = listOf(Format.MD, Format.FANOTE).flatMap { format ->
        listOf(false, true).flatMap { refused ->
            listOf(Then.TYPED_ON, Then.TAKEN_BACK, Then.TRASHED, Then.RENAMED).map { then ->
                DynamicTest.dynamicTest("${format.name.lowercase()} ${if (refused) "refused as a whole" else "large"} ${then.name.lowercase()}") {
                    val w = World()
                    if (format == Format.FANOTE) w.a.convertAccount()
                    val path = path(format)
                    val long = (1..80).joinToString(" ") { sha256Hex("made up $it".toByteArray()) }
                    w.a.put(path, content(format, long, "eins"))
                    w.exchange()
                    if (refused) w.proxy.refuseWhole = true
                    else {
                        // The app asks for the server's sizes once per start.
                        w.proxy.smallParts = true
                        w.a.restart()
                    }
                    w.a.put(path, content(format, long, "eins", "zwei"))
                    w.proxy.killOn = { method, file -> method == "POST" && file.endsWith("/complete") }
                    w.killedSync(arrived = true, lives = false)
                    var at: String? = path
                    when (then) {
                        Then.TYPED_ON -> w.a.put(path, content(format, long, "eins", "zwei", "drei"))
                        Then.TAKEN_BACK -> w.a.put(path, content(format, long, "eins"))
                        Then.TRASHED -> { store(w.a).trashEntry(path, UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow()); w.a.engine.notifyLocalChange(); at = null }
                        else -> { at = store(w.a).rename(path, "Anders"); w.a.engine.notifyLocalChange() }
                    }
                    w.exchange()
                    for (device in listOf(w.a, w.b)) {
                        assertEquals(listOfNotNull(at), notes(device), "files on ${device.name}\n${w.a.log()}")
                        if (at != null) {
                            assertEquals(then != Then.TAKEN_BACK, "zwei" in text(device, at))
                            assertEquals(then == Then.TYPED_ON, "drei" in text(device, at))
                        }
                    }
                }
            }
        }
    }

    /** The version sent is the base once it is recognised: another device's edit elsewhere in the note is merged with ours. */
    @TestFactory
    fun theVersionSentIsTheBaseOfTheNextMerge(): List<DynamicTest> = listOf(Format.MD, Format.FANOTE).map { format ->
        DynamicTest.dynamicTest(format.name.lowercase()) {
            fun lines(first: String, last: String) = "# Notiz\n\n$first\n\nMitte\n\nnoch eine Zeile\n\n$last\n".toByteArray()
                .let { if (format == Format.MD) it else ch.fasrv.fanotes.vault.newMarkdownFanote("Notiz", it, generator, "2026-12-01T08:00:00.000Z") }
            val w = World()
            if (format == Format.FANOTE) w.a.convertAccount()
            val path = path(format)
            w.a.put(path, lines("oben", "unten"))
            w.exchange()
            w.a.put(path, lines("oben neu", "unten"))
            w.killedSync(arrived = true, lives = false)
            w.a.put(path, lines("oben neu", "unten eins"))
            // The next cycle recognises the version, and ends before the edit gets out.
            w.killedSync(arrived = false, lives = false, confirmsEarlier = true)
            w.b.sync()
            w.b.put(path, lines("oben neu zwei", "unten"))
            w.b.sync()
            w.exchange()
            for (device in listOf(w.a, w.b)) {
                assertEquals(listOf(path), notes(device), "files on ${device.name}\n${w.a.log()}")
                assertTrue("oben neu zwei" in text(device, path) && "unten eins" in text(device, path), text(device, path))
            }
        }
    }

    /** A record that cannot be read now decides nothing: that note waits, the others go on. */
    @TestFactory
    fun anUnreadableRecordDecidesNothing(): List<DynamicTest> = listOf(Then.TYPED_ON, Then.TRASHED).map { then ->
        DynamicTest.dynamicTest(then.name.lowercase()) {
            val w = World()
            w.a.put("Notiz.md", content(Format.MD, "eins"))
            w.exchange()
            w.a.put("Notiz.md", content(Format.MD, "eins", "zwei"))
            w.killedSync(arrived = true, lives = false)
            if (then == Then.TRASHED) { store(w.a).trashEntry("Notiz.md", UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow()); w.a.engine.notifyLocalChange() }
            else w.a.put("Notiz.md", content(Format.MD, "eins", "zwei", "drei"))
            w.a.put("Zweite.md", "# Zweite\n")
            w.a.recordsUnreadable = true
            repeat(2) { w.a.sync() }
            assertEquals(if (then == Then.TRASHED) listOf("Zweite.md") else listOf("Notiz.md", "Zweite.md"), notes(w.a), "nothing decided\n${w.a.log()}")
            w.b.sync()
            assertTrue("Zweite.md" in notes(w.b), "the other note went up")
            w.a.recordsUnreadable = false
            w.exchange()
            for (device in listOf(w.a, w.b)) {
                assertEquals(if (then == Then.TRASHED) listOf("Zweite.md") else listOf("Notiz.md", "Zweite.md"), notes(device), w.a.log())
                if (then != Then.TRASHED) assertTrue("eins zwei drei" in text(device, "Notiz.md"))
            }
        }
    }

    /** The sync state is new while the record is still there, and an older folder was put back: its text is no edit of what was sent. */
    @TestFactory
    fun aNewStateDoesNotKnowWhatAnOlderOneSent(): List<DynamicTest> = listOf(Format.MD, Format.FANOTE).map { format ->
        DynamicTest.dynamicTest(format.name.lowercase()) {
            val w = World()
            if (format == Format.FANOTE) w.a.convertAccount()
            val path = path(format)
            w.a.put(path, content(format, "eins"))
            w.exchange()
            w.a.put(path, content(format, "eins", "zwei"))
            w.killedSync(arrived = true, lives = false)
            w.a.restart { "" }
            w.a.put(path, content(format, "eins"))
            w.exchange()
            assertNothingLost(w, "zwei")
        }
    }

    /** A first sync of many notes writes a small record for each, not all of them again for every one. */
    @org.junit.jupiter.api.Test
    fun theRecordsOfAFirstSyncStaySmall() {
        val count = System.getenv("FANOTES_FIRST_SYNC_FILES")?.toInt() ?: 300
        val w = World()
        val before = w.a.recordBytes.get()
        var took = 0L
        (1..count).chunked(900).forEachIndexed { part, numbers ->
            // The server takes 1200 requests of an account a minute.
            if (part > 0) Thread.sleep(61_000)
            for (n in numbers) w.a.vault.write("Ordner ${n % 20}/Notiz $n.md", "# Notiz $n\n\nText\n".toByteArray())
            val began = System.nanoTime()
            w.a.sync()
            took += System.nanoTime() - began
        }
        val bytes = w.a.recordBytes.get() - before
        println("FIRST SYNC $count files ${took / 1_000_000} ms, small records $bytes bytes")
        assertTrue(bytes / count < 4_000, "$bytes bytes for $count files")
    }

    private fun check(format: Format, known: Boolean, arrived: Boolean, lives: Boolean, then: Then) {
        val w = World()
        if (format == Format.FANOTE) w.a.convertAccount()
        val path = path(format)
        w.a.put("Andere.md", "# Andere\n")
        if (known) w.a.put(path, content(format, "eins"))
        w.exchange()
        w.a.put(path, content(format, "eins", "zwei"))
        w.killedSync(arrived, lives)
        var words = listOf("eins", "zwei")
        var at: String? = path
        when (then) {
            Then.NOTHING -> Unit
            Then.TYPED_ON -> { words = words + "drei"; w.a.put(path, content(format, *words.toTypedArray())) }
            Then.TAKEN_BACK -> { words = listOf("eins"); w.a.put(path, content(format, "eins")) }
            Then.TRASHED -> { store(w.a).trashEntry(path, UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow()); w.a.engine.notifyLocalChange(); at = null }
            Then.RENAMED -> { at = store(w.a).rename(path, "Anders"); w.a.engine.notifyLocalChange() }
            Then.OTHER_DEVICE -> {
                w.b.sync()
                if (arrived) { words = words + "vier"; w.b.put(path, content(format, *words.toTypedArray())); w.b.sync() }
            }
        }
        w.exchange()
        for (device in listOf(w.a, w.b)) {
            // Another device went on from the version sent before this one learned that it had arrived. The server's list of versions
            // does not say whose they are, so this device's version is kept beside: a copy, and nothing in it is missing in the note.
            val copies = notes(device).filter { "(Konflikt " in it }
            if (then == Then.OTHER_DEVICE && arrived && format != Format.TASKS) {
                assertTrue(copies.size <= 1, "copies on ${device.name}: $copies")
                for (copy in copies) assertTrue(text(device, copy).trim().endsWith("eins zwei"), text(device, copy))
            } else assertEquals(emptyList<String>(), copies, "copies on ${device.name}\n${w.a.log()}")
            assertEquals(listOfNotNull("Andere.md", at).sorted(), notes(device) - copies.toSet(), "files on ${device.name}\n${w.a.log()}")
            if (at != null) {
                val text = text(device, at)
                if (format == Format.TASKS && then == Then.TAKEN_BACK) assertTrue("Aufgabe eins" in text)
                else for (word in listOf("eins", "zwei", "drei", "vier")) assertEquals(word in words, word in text, "„$word“ on ${device.name}: $text")
            }
        }
    }
}
