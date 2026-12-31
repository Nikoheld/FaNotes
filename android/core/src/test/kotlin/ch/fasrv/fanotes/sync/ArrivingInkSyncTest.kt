package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.canonicalSyncBytes
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.vault.NoteStore
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * A delete of `X.famd` that arrives from another device (FANOTE_FORMAT.md 11.6, points 1 to 13), with the real server. B is the
 * device that deletes, the way the versions before this did it: the handwriting of the PDF goes along with the note. A receives.
 * Made-up data.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class ArrivingInkSyncTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val counter = AtomicInteger()
    private val password = "korrektes Pferd Batterie Äpfel"
    private fun pdf(what: String = "one") = "%PDF-1.7\n% $what\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()

    @BeforeAll
    fun startDriver() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cannot run: $missing")
        assumeTrue(missing == null, "skipped: $missing")
        temp = Files.createTempDirectory("fanotes-arriving-ink-")
        driver = DesktopDriver.start().also { opened += it }
    }

    @AfterAll
    fun stopDriver() {
        opened.asReversed().forEach { runCatching { it.close() } }
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private fun unique(prefix: String) = "$prefix${counter.incrementAndGet()}${System.nanoTime() % 100_000}"

    private var worlds = 0

    private inner class World(vararg files: Pair<String, ByteArray>) {
        // One server takes only so many new accounts.
        private val server = if (++worlds % 40 == 0) DesktopDriver.start().also { opened += it; driver = it } else driver!!
        val laptop = Desktop(server, unique("Laptop"), "linux")
        private val username = unique("ada.").also { laptop.createAccount(it, password); laptop.setVaultSync(true) }
        val a = device("A")
        val b = device("B")
        fun device(name: String) =
            AndroidDevice(server.origin, unique(name), "android", temp.resolve(unique("d")), mergeBases = true).also { opened += it; it.login(username, password) }

        init {
            for ((path, bytes) in files) b.put(path, bytes)
            settle()
        }

        fun settle() { repeat(3) { b.sync(); a.sync() } }

        /** What an older version did on B: these files are gone there, all told to its sync. */
        fun gone(vararg paths: String) {
            for (path in paths) b.vault.delete(path)
            b.engine.goneHere(paths.toList())
            b.engine.notifyLocalChange()
        }

        /** What a new device is given: the account's state. */
        fun server(): AndroidDevice = device("N").also { it.sync(); it.sync() }
    }

    private fun ink(vararg strokes: String, words: String = "", id: String = "ink-p", layout: Boolean = true) = serializeFamd("$words<!-- fanotes-ink:$id -->\n", emptyFamdPayload("2026-12-28T08:00:00.000Z").also { payload ->
        val list = strokes.joinToString(",") { """{"id":"$it","tool":"pen","color":"#111111","size":3,"createdAt":"2026-12-28T08:00:00.000Z","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5},{"x":0.4,"y":0.3,"t":9,"p":0.5}]}""" }
        payload.fields["ink"] = parseJson("""{"version":1,"id":"$id","title":"t","paperStyle":"blank","sourceWidth":900,"sourceHeight":1200,"createdAt":"2026-12-28T08:00:00.000Z","updatedAt":"2026-12-28T08:00:00.000Z",${if (layout) """"pdfLayout":{"column":760,"top":20,"gap":14,"border":1},""" else ""}"strokes":[$list]}""")
    }).encodeToByteArray()

    /** The note's own: it names the drawing, and nothing says it was made on a PDF. */
    private fun noteInk() = ink("n1", id = "ink-n", layout = false)

    private fun strokes(bytes: ByteArray?): List<String>? =
        bytes?.let { parseFamd(it.decodeToString()).payload!!.obj("ink")!!.array("strokes")!!.items.map { one -> (one as JsonValue.Obj).string("id")!! } }
    private fun AndroidDevice.strokes(path: String) = strokes(bytes(path))
    private fun AndroidDevice.visible() = files().filterNot { it.startsWith(".") }.map { it.replace(Regex("Konflikt [0-9a-f]{8}"), "Konflikt h") }
    private fun AndroidDevice.copy() = files().single { "(Konflikt " in it }
    private fun AndroidDevice.trashed() = files().filter { it.startsWith(".fanotes/trash/") && it.endsWith(".famd") }.map { strokes(it) }

    private val note = "# Made-up text\n".encodeToByteArray()
    private fun pdfAndNote() = World("X.pdf" to pdf(), "X.famd" to ink("s1"), "X.md" to note)

    /** Points 2 and 3. */
    @Test
    fun handwritingOfAPdfThatStaysStaysAndGoesBackToTheServer() {
        val w = pdfAndNote()
        w.gone("X.md", "X.famd")
        w.b.sync()
        w.a.sync()
        assertEquals(listOf("X.famd", "X.pdf"), w.a.visible())
        assertEquals(listOf("X.pdf"), w.server().visible(), "not sent back before the minute is over")
        w.a.inkWaitMs = 0
        w.a.sync()
        w.settle()
        for (device in listOf(w.a, w.b, w.server())) {
            assertEquals(listOf("X.famd", "X.pdf"), device.visible())
            assertEquals(listOf("s1"), device.strokes("X.famd"))
        }
    }

    /** Point 3: all signs are missing, the note may have drawn it. In doubt it stays too. */
    @Test
    fun unclearHandwritingStays() {
        val w = World("X.pdf" to pdf(), "X.famd" to ink("s1", layout = false), "X.md" to note)
        w.a.inkWaitMs = 0
        w.gone("X.md", "X.famd")
        w.settle()
        for (device in listOf(w.a, w.b, w.server())) assertEquals(listOf("X.famd", "X.pdf"), device.visible())
    }

    /** What is certainly the note's goes at once, and this device can still bring it back. */
    @Test
    fun handwritingOfTheNoteGoesWithItIntoTheTrash() {
        val w = World("X.pdf" to pdf(), "X.famd" to noteInk(), "X.md" to "$NOTE_LINE\n".encodeToByteArray())
        w.gone("X.md", "X.famd")
        w.b.sync()
        w.a.sync()
        assertEquals(listOf("X.pdf"), w.a.visible())
        assertEquals(listOf(listOf("n1")), w.a.trashed())
        w.settle()
        assertEquals(listOf("X.pdf"), w.server().visible())
    }

    /** The note went in one pull and its handwriting in the next: it was the note's while the note was here. */
    @Test
    fun handwritingOfTheNoteGoesAlsoInALaterPull() {
        for (restart in listOf(false, true)) {
            val w = World("X.pdf" to pdf(), "X.famd" to noteInk(), "X.md" to "$NOTE_LINE\n".encodeToByteArray())
            w.gone("X.md")
            w.b.sync()
            w.a.sync()
            if (restart) w.a.restart()
            w.gone("X.famd")
            w.b.sync()
            w.a.sync()
            assertEquals(listOf("X.pdf"), w.a.visible(), "restart $restart")
        }
    }

    /** Point 1: the PDF goes too, whichever delete is listed first. */
    @Test
    fun whereThePdfGoesTooTheHandwritingGoes() {
        for (order in listOf(listOf("X.famd", "X.pdf"), listOf("X.pdf", "X.famd"))) {
            val w = pdfAndNote()
            for (path in order) { w.gone(path); w.b.sync() }
            w.a.sync()
            assertEquals(listOf("X.md"), w.a.visible(), "$order")
            assertEquals(listOf(listOf("s1")), w.a.trashed(), "$order")
            w.settle()
            assertEquals(listOf("X.md"), w.server().visible(), "$order")
        }
    }

    /** Renamed elsewhere: the same handwriting is here under the new name, so the trash gets none. */
    @Test
    fun aRenameElsewhereLeavesNothingInTheTrash() {
        val w = pdfAndNote()
        w.b.vault.move("X.pdf", "Y.pdf")
        w.b.vault.move("X.famd", "Y.famd")
        w.b.engine.goneHere(listOf("X.pdf", "X.famd"))
        w.b.engine.notifyLocalChange()
        w.settle()
        assertEquals(listOf("X.md", "Y.famd", "Y.pdf"), w.a.visible())
        assertEquals(0, w.a.trashed().size)
    }

    /** Point 4: the delete of the PDF comes after the handwriting was sent back. */
    @Test
    fun theLateDeleteOfThePdfTakesTheHandwritingThatWasSentBack() {
        for (changed in listOf(false, true)) for (restart in listOf(false, true)) {
            val what = "changed $changed, restart $restart"
            val w = pdfAndNote()
            w.a.inkWaitMs = 0
            w.gone("X.md", "X.famd")
            w.b.sync()
            w.a.sync()
            assertEquals(listOf("s1"), w.a.strokes("X.famd"), what)
            if (restart) w.a.restart()
            if (changed) { w.a.put("X.famd", ink("s1", "s2")); w.a.sync() }
            // B never got it back: it was interrupted between its two deletes.
            w.gone("X.pdf")
            w.b.sync()
            w.a.sync()
            w.a.sync()
            assertEquals(if (changed) listOf("X.famd") else emptyList(), w.a.visible(), what)
            assertEquals(if (changed) listOf("X.famd") else emptyList(), w.server().visible(), what)
            if (!changed) assertEquals(listOf(listOf("s1")), w.a.trashed(), what)
        }
    }

    /** Points 5 and 6: drawn on here since, with its page open. The strokes are sent at once. */
    @Test
    fun strokesOfAnOpenPageAreNotHeldBack() {
        for (drawn in listOf(false, true)) {
            val w = pdfAndNote()
            w.a.inkWaitMs = 0
            if (drawn) w.a.put("X.famd", ink("s1", "s2"))
            w.gone("X.md", "X.famd")
            w.b.sync()
            w.a.busy = setOf("X.famd", "X.pdf")
            w.a.sync()
            assertEquals(if (drawn) listOf("s1", "s2") else listOf("s1"), w.a.strokes("X.famd"), "drawn $drawn")
            w.a.busy = emptySet()
            w.settle()
            assertEquals(if (drawn) listOf("s1", "s2") else listOf("s1"), w.server().strokes("X.famd"), "drawn $drawn")
        }
    }

    /** An open page holds back a delete that would take its file. */
    @Test
    fun anOpenPageKeepsItsFileUntilItIsClosed() {
        val w = pdfAndNote()
        w.gone("X.pdf", "X.famd")
        w.b.sync()
        w.a.busy = setOf("X.famd")
        w.a.sync()
        assertEquals(listOf("s1"), w.a.strokes("X.famd"))
        w.a.busy = emptySet()
        w.a.sync()
        assertEquals(listOf("X.md"), w.a.visible())
    }

    /** Points 7, 8 and 11: another PDF has the name. When the change of the PDF comes, and an end of the app between, make no difference. */
    @Test
    fun handwritingNeverStaysOnAnotherPdf() {
        for (story in listOf("together", "within the minute", "after it was sent again", "without a PDF between")) for (unsent in listOf(false, true)) for (restart in listOf(false, true)) {
            val what = "$story, unsent $unsent, restart $restart"
            val w = pdfAndNote()
            val had = if (unsent) listOf("s1", "s2") else listOf("s1")
            fun other() { w.b.put("X.pdf", pdf("another")); w.b.sync() }
            fun receive() { w.a.sync(); if (restart) w.a.restart() }
            if (unsent) { w.a.vault.write("X.famd", ink("s1", "s2")) }
            when (story) {
                "together" -> { w.gone("X.md", "X.famd", "X.pdf"); w.b.sync(); other() }
                "within the minute" -> { w.gone("X.md", "X.famd"); w.b.sync(); if (!unsent) receive(); other() }
                "after it was sent again" -> { w.a.inkWaitMs = 0; w.gone("X.md", "X.famd"); w.b.sync(); receive(); other() }
                else -> { w.gone("X.pdf"); w.b.sync(); if (!unsent) receive(); w.gone("X.md", "X.famd"); other() }
            }
            receive()
            w.a.sync()
            if (story == "after it was sent again" && unsent) {
                // The strokes went up before the other PDF came, as a change after the delete: nobody deleted those.
                continue
            }
            assertNull(w.a.bytes("X.famd"), what)
            assertEquals(had, w.a.strokes(w.a.copy()), what)
            w.settle()
            for (device in listOf(w.a, w.b, w.server())) {
                assertEquals(listOf("X (Konflikt h).famd", "X.pdf"), device.visible(), what)
                assertEquals(had, device.strokes(device.copy()), what)
            }
        }
    }

    /** Point 7: this device put the other PDF there itself, and the app ended right after its change was sent. */
    @Test
    fun aPdfReplacedHereIsAnotherOneAlsoAfterARestart() {
        val w = pdfAndNote()
        w.a.put("X.pdf", pdf("another"))
        w.a.sync()
        w.a.restart()
        w.gone("X.md", "X.famd")
        w.b.sync()
        w.a.sync()
        assertNull(w.a.bytes("X.famd"))
        assertEquals(listOf("s1"), w.a.strokes(w.a.copy()))
        w.settle()
        assertEquals(listOf("X (Konflikt h).famd", "X.pdf"), w.server().visible())
    }

    /**
     * An older desktop wrote the note's words into a file without a record of a PDF, so it counts as the note's: where its delete arrives with the
     * note's, the PDF shows none, and the strokes are in the trash of each Android device that had them.
     */
    @Test
    fun handwritingWithTheNotesWordsIsInTheTrashOfThisDevice() {
        // The whole text of the note in the place of the drawing's line.
        val mirror = ink("s1", words = "# Made-up text\n", layout = false).decodeToString().replace("<!-- fanotes-ink:ink-p -->\n", "").encodeToByteArray()
        val w = World("X.pdf" to pdf(), "X.famd" to mirror, "X.md" to note)
        w.gone("X.md", "X.famd")
        w.b.sync()
        w.a.sync()
        assertEquals(listOf("X.pdf"), w.a.visible())
        assertEquals(listOf(listOf("s1")), w.a.trashed())
        val entry = NoteStore(w.a.vault).listTrash().single { it.path == "X.famd" }
        NoteStore(w.a.vault).restoreTrash(entry.id)
        assertEquals(listOf("s1"), w.a.files().filter { it.endsWith(".famd") && !it.startsWith(".") }.flatMap { w.a.strokes(it)!! })
    }

    /** The desktop keeps the same bytes under the same name. */
    @Test
    fun theCopyIsTheDesktopsCopy() {
        val w = pdfAndNote()
        w.laptop.sync()
        w.gone("X.md", "X.famd", "X.pdf")
        w.b.sync()
        w.b.put("X.pdf", pdf("another"))
        w.b.sync()
        w.a.trySync()
        w.laptop.sync()
        val copy = w.a.copy()
        assertContentEquals(w.a.bytes(copy), assertNotNull(w.laptop.bytes(copy)))
        w.settle()
        w.laptop.sync()
        assertEquals(1, w.laptop.files().count { "(Konflikt " in it })
    }

    /** Point 9. */
    @Test
    fun aPdfThatWasOnlySavedAgainKeepsItsHandwriting() {
        val w = pdfAndNote()
        w.b.put("X.pdf", pdf("saved again"))
        w.settle()
        assertEquals(listOf("X.famd", "X.md", "X.pdf"), w.a.visible())
        assertEquals(listOf("s1"), w.a.strokes("X.famd"))
    }

    /** Point 10. */
    @Test
    fun newHandwritingLeavesTheWaitingOneBesideIt() {
        for (more in listOf(false, true)) {
            val w = pdfAndNote()
            w.gone("X.md", "X.famd")
            w.b.sync()
            w.a.sync()
            w.b.put("X.famd", if (more) ink("s1", "s2") else ink("t1"))
            w.b.sync()
            w.a.sync()
            assertEquals(if (more) listOf("s1", "s2") else listOf("t1"), w.a.strokes("X.famd"))
            assertEquals(if (more) emptyList() else listOf(listOf("s1")), w.a.files().filter { "(Konflikt " in it }.map { w.a.strokes(it) })
        }
    }

    /** Point 10, whatever the waiting file is made of: the cases of check-sync-famd-owner.mjs. No copy where the other file has all of it. */
    @Test
    fun waitingHandwritingOfAnyKindIsKept() {
        fun payload(vararg fields: Pair<String, String>) = emptyFamdPayload("2026-12-28T08:00:00.000Z").also { for ((field, json) in fields) it.fields[field] = parseJson(json) }
        fun famd(text: String, vararg fields: Pair<String, String>) = serializeFamd(text, payload(*fields)).encodeToByteArray()
        fun turned(value: JsonValue): JsonValue = when (value) {
            is JsonValue.Obj -> JsonValue.Obj(value.fields.entries.reversed().associateTo(LinkedHashMap()) { it.key to turned(it.value) })
            is JsonValue.Arr -> JsonValue.Arr(value.items.mapTo(ArrayList()) { turned(it) })
            else -> value
        }
        fun link(from: String) = "noteLinks" to """[{"id":"l1","sourcePath":"$from","targetPath":"Other.md","page":1,"x":0.2,"y":0.3,"style":"arrow"}]"""
        val box = "textFields" to """[{"id":"b1","page":1,"x":0.1,"y":0.1,"width":0.3,"fontSize":16,"text":"box","updatedAt":5}]"""
        val line = "<!-- fanotes-ink:ink-w -->\n"
        val sheet = "<!-- fanotes-worksheet:sheet-1 -->\n"
        val mark = "<!-- fanotes-pdf-marks-v1\n[{\"id\":\"m1\",\"page\":1,\"quote\":\"core\",\"kind\":\"highlight\"}]\n-->\n"
        val drawn = "ink" to parseFamd(ink("t1").decodeToString()).payload!!.obj("ink")!!.stringify()
        val newer = famd("", box).decodeToString().replace(Regex("fanotes-famd(:|-)v[12]"), "fanotes-famd$1v3").encodeToByteArray()
        // The file that waits, whether a copy is wanted, and the other file (else new strokes alone).
        val cases = mapOf(
            "a stroke" to Triple(ink("s1"), true, null),
            "the web app's line alone" to Triple(line.toByteArray(), true, null),
            "its line and an empty page" to Triple(famd(line), true, null),
            "a worksheet" to Triple(famd(sheet), true, null),
            "a link" to Triple(famd("", link("X.pdf")), true, null),
            "a highlight" to Triple(famd(mark), true, null),
            "a text box" to Triple(famd("", box), true, null),
            "a newer file" to Triple(newer, true, null),
            "nothing" to Triple(famd(""), false, null),
            "all of it, written otherwise" to Triple(famd(line + sheet + mark, link("X.pdf"), box), false, famd("<!--fanotes-ink:ink-w-->\n$mark\n$sheet", drawn, link("Y.pdf"), box)),
            "fields in another order" to Triple(ink("s1"), false, serializeFamd("", turned(parseFamd(ink("s1", "s2").decodeToString()).payload!!) as JsonValue.Obj).encodeToByteArray()),
            "a drawing without its line" to Triple(ink("s1"), false, serializeFamd("More words", parseFamd(ink("s1", "s2").decodeToString()).payload!!).encodeToByteArray()),
        )
        for ((what, case) in cases) {
            val (waiting, wanted, next) = case
            val w = World("X.pdf" to pdf(), "X.famd" to waiting, "X.md" to note)
            w.gone("X.md", "X.famd")
            w.b.sync()
            w.a.sync()
            assertTrue(w.a.bytes("X.famd").contentEquals(waiting), what)
            val other = next ?: ink("t1")
            w.b.put("X.famd", other)
            w.b.sync()
            w.a.sync()
            assertTrue(w.a.bytes("X.famd").contentEquals(other), what)
            val copies = w.a.files().filter { "(Konflikt " in it }
            assertEquals(if (wanted) 1 else 0, copies.size, what)
            if (wanted) assertTrue(w.a.bytes(copies.single()).contentEquals(canonicalSyncBytes("X.famd", waiting)), what)
        }
    }

    /** Points 7 and 11: sent again, and the app ends before the server has it. Then another PDF comes. */
    @Test
    fun anEndBeforeTheSendingIsConfirmedLeavesNothingOnAnotherPdf() {
        var end = 1
        while (true) {
            val w = pdfAndNote()
            w.a.inkWaitMs = 0
            w.gone("X.md", "X.famd")
            w.b.sync()
            w.a.endAfter = end
            w.a.trySync()
            val ended = w.a.endAfter <= 0
            w.b.put("X.pdf", pdf("another"))
            w.b.sync()
            w.a.restart()
            w.settle()
            assertEquals(null, w.a.strokes("X.famd"), "ended after $end")
            assertEquals(listOf("s1"), w.a.strokes(w.a.copy()), "ended after $end")
            if (!ended) break
            end += 1
        }
        assertTrue(end > 3, "$end")
    }

    /** The same while nothing this device sends arrives, with or without a new start between: the record with no hash stays. */
    @Test
    fun handwritingThatCouldNotBeSentLeavesNothingOnAnotherPdf() {
        for (restart in listOf(false, true)) for (changed in listOf(false, true)) {
            val what = "restart $restart, changed $changed"
            val w = pdfAndNote()
            w.a.inkWaitMs = 0
            w.a.onlyReads = true
            // Changed here before the delete was heard of: no content is remembered for it, and an empty hash says none.
            if (changed) w.a.put("X.famd", ink("s1", "s2"))
            val had = if (changed) listOf("s1", "s2") else listOf("s1")
            w.gone("X.md", "X.famd")
            w.b.sync()
            fun pull() { w.a.trySync(); if (restart) w.a.restart() }
            repeat(3) { pull() }
            assertEquals(had, w.a.strokes("X.famd"), what)
            w.b.put("X.pdf", pdf("another"))
            w.b.sync()
            repeat(2) { pull() }
            if (changed) {
                // An edit stays, as after any delete, until it is deleted once more.
                assertEquals(had, w.a.strokes("X.famd"), what)
                val old = (parseJson(w.a.written().state) as JsonValue.Obj).obj("oldInk")?.obj("X.famd")
                assertEquals(sha256Hex(pdf()), old?.string("pdf"), what)
                assertTrue(old?.string("content").orEmpty().isNotEmpty(), what)
            } else {
                assertEquals(null, w.a.strokes("X.famd"), what)
                assertEquals(had, w.a.strokes(w.a.copy()), what)
            }
            w.a.onlyReads = false
            w.settle()
            assertEquals(w.a.visible(), w.b.visible(), what)
        }
    }

    /** The state that is saved right when the other PDF is known says what the handwriting was, before anything is read from the disk. */
    @Test
    fun theHeldContentIsKnownWithoutALook() {
        val files = hashMapOf("X.pdf" to LocalBase("p", 1, "one", 1, 0), "X.famd" to LocalBase("i", 2, "", 1, 0))
        fun saved(held: Boolean) = InkMemory().also { if (held) it.held["X.famd"] = SentAgain("drawn") }
        for ((held, content) in listOf(true to "drawn", false to "")) {
            files["X.pdf"] = LocalBase("p", 1, "one", 1, 0)
            val known = saved(held)
            val ink = ArrivingInk(object : InkAccess {
                override val table get() = files
                override val memory get() = known
                override fun now() = 1L
                override fun takenHere(path: String) = false
                override fun busy(path: String) = false
                override suspend fun scan() = error("no look at the disk")
                override suspend fun read(path: String) = error("no look at the disk")
                override suspend fun look(path: String) = error("no look at the disk")
                override fun metaOf(entry: SyncRemoteEntry) = null
                override suspend fun writeNew(path: String, bytes: ByteArray) = false
                override suspend fun takeAway(path: String, sha256: String, keep: Boolean) = false
                override suspend fun save() = Unit
                override fun log(text: String, word: String, path: String) = Unit
            })
            ink.remember()
            files["X.pdf"] = LocalBase("p", 3, "another", 1, 0)
            ink.remember()
            assertEquals(OldInk("one", content, 1L), known.old["X.famd"])
        }
    }

    /** An entry is there already, because the PDF was only saved again: it says nothing about handwriting that was changed since. */
    @Test
    fun anOlderEntryDoesNotHideThePdfOfLaterStrokes() {
        for (synced in listOf(false, true)) for (earlier in listOf(false, true)) for (fails in listOf(false, true)) for (restart in listOf(false, true)) {
            val what = "content of the last sync known $synced, earlier entry $earlier, the look fails once $fails, restart $restart"
            val files = hashMapOf("X.pdf" to LocalBase("p", 2, "two", 1, 0), "X.famd" to LocalBase("i", 2, "", 1, 0))
            val known = InkMemory()
            if (earlier) known.old["X.famd"] = OldInk("one", "older", 1L)
            var broken = fails
            val drawn = InkHere("<!-- fanotes-ink:i -->".toByteArray(), "now", "raw", false)
            fun start() = ArrivingInk(object : InkAccess {
                override val table get() = files
                override val memory get() = known
                override fun now() = 1L
                override fun takenHere(path: String) = false
                override fun busy(path: String) = false
                override suspend fun scan() = listOf("X.pdf", "X.famd")
                override suspend fun read(path: String) = drawn.bytes
                override suspend fun look(path: String) = if (broken) throw java.io.IOException("not now") else drawn
                override fun metaOf(entry: SyncRemoteEntry) = null
                override suspend fun writeNew(path: String, bytes: ByteArray) = false
                override suspend fun takeAway(path: String, sha256: String, keep: Boolean) = false
                override suspend fun save() = Unit
                override fun log(text: String, word: String, path: String) = Unit
            })
            var ink = start()
            // Known from before it was changed here: that is not what it holds now.
            if (synced) { files["X.famd"] = LocalBase("i", 1, "synced", 1, 0); ink.remember(); files["X.famd"] = LocalBase("i", 2, "", 1, 0) }
            ink.remember()
            files["X.pdf"] = LocalBase("p", 3, "three", 1, 0)
            ink.remember()
            assertEquals(OldInk("two", "", 1L), known.old["X.famd"], what)
            kotlinx.coroutines.runBlocking {
                ink.last()
                broken = false
                if (restart) ink = start()
                ink.last()
                files["X.famd"] = LocalBase("i", 4, "now", 1, 0)
                assertEquals(OldInk("two", "now", 1L), known.old["X.famd"], what)
                assertEquals(ArrivingInk.Verdict.ASIDE, ink.decide(SyncRemoteEntry("i", 5, true, 0, null, null, null, null), "X.famd", drawn), what)
            }
        }
    }

    /** The same with the server: changed here, deleted elsewhere, not sent, another PDF, and deleted once more. */
    @Test
    fun strokesThatCouldNotBeSentDoNotStayOnAnotherPdfAfterOneMoreDelete() {
        // [late]: this device hears of the delete and of the other PDF at once.
        for (late in listOf(false, true)) for (unsent in listOf(false, true)) for (earlier in listOf(false, true)) for (restart in listOf(false, true)) for (end in 0..2) {
            val what = "late $late, changed here $unsent, saved again before $earlier, restart $restart, ended after $end"
            val w = pdfAndNote()
            w.a.inkWaitMs = 0
            if (earlier) { w.b.put("X.pdf", pdf("two")); w.settle() }
            w.a.onlyReads = true
            val had = if (unsent) listOf("s1", "s2") else listOf("s1")
            if (unsent) w.a.put("X.famd", ink("s1", "s2"))
            w.gone("X.md", "X.famd")
            w.b.sync()
            if (late && restart) w.a.restart()
            if (!late) repeat(3) { w.a.trySync(); if (restart) w.a.restart() }
            w.b.put("X.pdf", pdf("another"))
            w.b.sync()
            if (end > 0) w.a.endAfter = end
            w.a.trySync()
            if (end > 0 || restart) w.a.restart()
            repeat(2) { w.a.trySync() }
            w.a.onlyReads = false
            w.settle()
            if (w.b.bytes("X.famd") != null) { w.gone("X.famd"); w.b.sync(); w.settle() }
            assertEquals(listOf("X (Konflikt h).famd", "X.pdf"), w.a.visible(), what)
            assertEquals(had, w.a.strokes(w.a.copy()), what)
            assertEquals(w.a.visible(), w.b.visible(), what)
        }
    }

    /** Point 10 for handwriting that was drawn on while its delete waits: it is kept whole. Without a waiting delete it is an ordinary merge. */
    @Test
    fun handwritingDrawnOnWhileItsDeleteWaitsIsKeptWhole() {
        for (all in listOf(false, true)) {
            val w = pdfAndNote()
            w.gone("X.md", "X.famd")
            w.b.sync()
            w.a.sync()
            w.b.put("X.famd", if (all) ink("s1", "s5", "t1") else ink("t1"))
            w.b.sync()
            w.a.put("X.famd", ink("s1", "s5"))
            if (!all) {
                // Point 13 here too: without room only this file waits.
                w.b.put("Other.md", note)
                w.b.sync()
                w.a.full = { "(Konflikt " in it }
                w.a.sync()
                assertEquals(listOf("s1", "s5"), w.a.strokes("X.famd"))
                assertTrue("Other.md" in w.a.visible())
                w.a.full = { false }
            }
            w.settle()
            for (device in listOf(w.a, w.b)) {
                assertEquals(if (all) listOf("s1", "s5", "t1") else listOf("t1"), device.strokes("X.famd"))
                assertEquals(if (all) emptyList() else listOf(listOf("s1", "s5")), device.files().filter { "(Konflikt " in it }.map { device.strokes(it) })
            }
        }
        // Another device only sent the same back: nothing was drawn anew there, so the strokes of this one stay on the page.
        val same = pdfAndNote()
        same.gone("X.md", "X.famd")
        same.b.sync()
        same.a.sync()
        same.b.put("X.famd", ink("s1"))
        same.b.sync()
        same.a.put("X.famd", ink("s1", "s5"))
        same.settle()
        assertEquals(listOf("s1", "s5"), same.a.strokes("X.famd"))
        assertEquals(listOf("X.famd", "X.pdf"), same.b.visible())
        val w = pdfAndNote()
        w.b.put("X.famd", ink("s1", "t1"))
        w.b.sync()
        w.a.put("X.famd", ink("s1", "s5"))
        w.settle()
        assertEquals(setOf("s1", "s5", "t1"), w.a.strokes("X.famd")!!.toSet())
        assertEquals(listOf("X.famd", "X.md", "X.pdf"), w.a.visible())
    }

    /** Point 14: an archive that goes with the same pull keeps nothing, also while it is open and goes later. */
    @Test
    fun anArchiveThatGoesTooIsNoPlaceForTheHandwriting() {
        val folder = Files.createDirectories(temp.resolve(unique("archive")))
        val made = ch.fasrv.fanotes.vault.DirectoryVault(folder).also { it.write("X.pdf", pdf()); it.write("X.famd", ink("s1")) }
        ch.fasrv.fanotes.vault.FanoteMigration(made, Files.createDirectories(temp.resolve(unique("work"))).toFile(), ch.fasrv.fanotes.fanote.FanoteGenerator("FaNotes", "2026.12.2", "android"), busyWaitMs = 0).run()
        for (open in listOf(false, true)) {
            val w = pdfAndNote()
            w.b.convertAccount()
            kotlinx.coroutines.runBlocking { w.a.engine.recheckFanoteState() }
            w.b.put("X.fanote", made.read("X.fanote")!!)
            w.settle()
            assertTrue(w.a.bytes("X.fanote") != null && w.a.strokes("X.famd") == listOf("s1"))
            if (open) w.a.busy = setOf("X.fanote")
            w.gone("X.pdf", "X.famd", "X.fanote")
            w.b.sync()
            w.a.sync()
            w.a.busy = emptySet()
            w.settle()
            assertEquals(listOf("X.md"), w.a.visible(), "open $open")
            assertEquals(listOf(listOf("s1")), w.a.trashed(), "open $open")
        }
    }

    /** The side pages of a PDF renamed elsewhere are here under its new name; of a deleted one they go into the trash. */
    @Test
    fun sidePagesOfARenamedPdfLeaveNothingInTheTrash() {
        fun side(name: String) = ".fanotes/pdf-side/$name.pdf.famd"
        for (renamed in listOf(true, false)) {
            val w = World("X.pdf" to pdf(), side("X") to ink("q1", layout = false))
            if (renamed) for ((from, to) in listOf("X.pdf" to "Y.pdf", side("X") to side("Y"))) w.b.vault.move(from, to)
            if (renamed) w.b.engine.goneHere(listOf("X.pdf", side("X"))) else w.gone("X.pdf", side("X"))
            w.b.engine.notifyLocalChange()
            w.settle()
            assertEquals(null, w.a.bytes(side("X")))
            assertEquals(if (renamed) listOf("q1") else null, w.a.strokes(side("Y")))
            assertEquals(if (renamed) emptyList() else listOf(listOf("q1")), w.a.trashed(), "renamed $renamed")
        }
    }

    /** Point 13 at the place of point 10: without room for the copy only this file waits, untouched. */
    @Test
    fun noRoomForTheCopyHoldsBackOnlyThatFile() {
        val w = pdfAndNote()
        w.gone("X.md", "X.famd")
        w.b.sync()
        w.a.sync()
        w.b.put("X.famd", ink("t1"))
        w.b.put("Other.md", note)
        w.b.sync()
        w.a.full = { "(Konflikt " in it }
        w.a.put("Mine.md", note)
        for (restart in listOf(false, true)) {
            if (restart) w.a.restart()
            w.a.sync()
            w.b.sync()
            assertEquals(listOf("Mine.md", "Other.md", "X.famd", "X.pdf"), w.a.visible())
            assertEquals(listOf("s1"), w.a.strokes("X.famd"))
            assertTrue("Mine.md" in w.b.visible())
        }
        w.a.full = { false }
        w.settle()
        assertEquals(listOf("t1"), w.a.strokes("X.famd"))
        assertEquals(listOf("s1"), w.a.strokes(w.a.copy()))
    }

    /** Point 12, on a disk that tells the two spellings apart. */
    @Test
    fun aPdfRenamedOnlyInItsCapitalsTakesItsHandwritingAlong() {
        val w = World("plan.pdf" to pdf(), "plan.famd" to ink("s1"))
        w.a.inkWaitMs = 0
        w.b.vault.move("plan.pdf", "Plan.pdf")
        w.b.vault.move("plan.famd", "Plan.famd")
        w.b.engine.goneHere(listOf("plan.pdf", "plan.famd"))
        w.b.engine.notifyLocalChange()
        w.settle()
        for (device in listOf(w.a, w.server())) assertEquals(listOf("Plan.famd", "Plan.pdf"), device.visible())
        assertEquals(listOf("s1"), w.a.strokes("Plan.famd"))
    }

    /** Point 13. */
    @Test
    fun oneFileThatCannotBeTakenAwayHoldsBackNothingElse() {
        val w = World("X.pdf" to pdf(), "X.famd" to ink("s1"), "Z.md" to note)
        w.a.stuck = setOf("X.famd")
        w.a.put("Mine.md", "# From A\n")
        w.gone("X.pdf", "X.famd", "Z.md")
        w.b.put("New.md", "# From B\n")
        w.b.sync()
        w.a.sync()
        assertEquals(listOf("Mine.md", "New.md", "X.famd"), w.a.visible())
        assertEquals(listOf("Mine.md", "New.md"), w.server().visible())
        w.a.stuck = emptySet()
        w.a.sync()
        assertEquals(listOf("Mine.md", "New.md"), w.a.visible())
    }

    /** A pull of other files looks at no PDF and at no handwriting. */
    @Test
    fun otherFilesCostNothingMore() {
        val w = World("X.pdf" to pdf(), "X.famd" to ink("s1"), "Z.md" to note, "Old.md" to note)
        w.b.put("Z.md", "# Changed\n")
        w.gone("Old.md")
        w.b.put("New.pdf", pdf("new"))
        w.b.sync()
        w.a.reads.clear()
        w.a.sync()
        assertEquals(emptyList(), w.a.reads.filter { it.startsWith("X.") })
    }

    /** The app ends after any one step of the pull and starts again: the same files, and no stroke is lost or on another PDF. */
    @Test
    fun anEndAtAnyStepDecidesTheSame() {
        val stories = mapOf<String, (World) -> Unit>(
            "stays" to { w -> w.gone("X.md", "X.famd"); w.b.sync() },
            "goes" to { w -> w.gone("X.pdf", "X.famd"); w.b.sync() },
            "another" to { w -> w.gone("X.md", "X.famd", "X.pdf"); w.b.sync(); w.b.put("X.pdf", pdf("another")); w.b.sync() },
        )
        for ((story, act) in stories) {
            var end = 0
            var expected: List<String>? = null
            while (true) {
                val w = pdfAndNote()
                w.a.inkWaitMs = 0
                act(w)
                if (end > 0) w.a.endAfter = end
                val before = w.a.changes
                w.a.trySync()
                val ended = end > 0 && w.a.endAfter <= 0
                val steps = w.a.changes - before
                w.a.restart()
                w.settle()
                val what = "$story, ended after $end of $steps"
                if (expected == null) expected = w.a.visible() else assertEquals(expected, w.a.visible(), what)
                assertEquals(expected, w.server().visible(), what)
                when (story) {
                    "stays" -> assertEquals(listOf("s1"), w.a.strokes("X.famd"), what)
                    "goes" -> assertTrue(listOf("s1") in w.a.trashed(), what)
                    else -> assertEquals(listOf("s1"), w.a.strokes(w.a.copy()), what)
                }
                if (end > 0 && !ended) break
                end += 1
            }
            assertEquals(when (story) { "stays" -> listOf("X.famd", "X.pdf"); "goes" -> listOf("X.md"); else -> listOf("X (Konflikt h).famd", "X.pdf") }, expected, story)
            assertTrue(end > 2, "$story: $end")
        }
    }

    private companion object { const val NOTE_LINE = "<!-- fanotes-ink:ink-n -->" }
}
