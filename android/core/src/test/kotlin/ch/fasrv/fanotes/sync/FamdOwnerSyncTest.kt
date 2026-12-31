package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.famd.readFamdForEdit
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.vault.NoteChanges
import ch.fasrv.fanotes.vault.NoteStore
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.TestInstance
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * A loose PDF and a note of one name across devices (FANOTE_FORMAT.md 11.3, 11.6), with the real server, the real desktop
 * engine and two Android engines: what a rename or deletion leaves behind is left on the server too, and what it takes
 * along is gone there, so nothing comes back beside the other one. Made-up data.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class FamdOwnerSyncTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val counter = AtomicInteger()
    private val password = "korrektes Pferd Batterie Äpfel"
    private val pdfBytes = "%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()

    @BeforeAll
    fun startDriver() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cannot run: $missing")
        assumeTrue(missing == null, "skipped: $missing")
        temp = Files.createTempDirectory("fanotes-famd-owner-sync-")
        driver = DesktopDriver.start()
    }

    @AfterAll
    fun stopDriver() {
        opened.asReversed().forEach { runCatching { it.close() } }
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private fun unique(prefix: String) = "$prefix${counter.incrementAndGet()}${System.nanoTime() % 100_000}"

    private inner class World {
        val laptop = Desktop(driver!!, unique("Laptop"), "linux")
        private val username = unique("ada.").also { laptop.createAccount(it, password); laptop.setVaultSync(true) }
        val a = device("A", "android-phone")
        val b = device("B", "android")
        private fun device(name: String, platform: String) =
            AndroidDevice(driver!!.origin, unique(name), platform, temp.resolve(unique("d")), mergeBases = true).also { opened += it; it.login(username, password) }

        fun store(device: AndroidDevice) = NoteStore(device.vault, changes = object : NoteChanges {
            override fun going(paths: List<String>) { device.engine.goingFrom(paths) }
            override fun gone(paths: List<String>) { device.engine.goneHere(paths) }
            override fun stayed(paths: List<String>) { device.engine.stayedHere(paths) }
        }, awaited = { device.engine.awaitedPaths() })

        fun settle() { repeat(3) { a.sync(); b.sync(); laptop.sync() } }

        /** Every place a file can be: both Android vaults, the desktop's and what a new device would be given. */
        fun everywhere(): Map<String, List<String>> {
            val fresh = device("N", "android").also { it.sync(); it.sync() }
            return listOf("A" to a, "B" to b, "new device" to fresh).associate { (name, device) ->
                name to visible(device.vault.walkFiles().map { it.path })
            } + ("desktop" to visible(laptop.files()))
        }
    }

    private fun visible(files: List<String>) = files.filterNot { it.startsWith(".") || it.endsWith("/.keep") }.sorted()

    private fun World.assertEverywhere(expected: List<String>) {
        for ((name, files) in everywhere()) assertEquals(expected, files.map { it.replace(Regex("Konflikt [0-9a-f]{8}"), "Konflikt h") }, name)
    }

    /** One stroke over [path] the way the editors write it. */
    private fun World.draw(device: AndroidDevice, path: String) {
        val store = store(device)
        val open = store.readNote(path)
        val document = if (path.endsWith(".pdf")) preparePdfInkEdit(open.document, open.payload, listOf(PdfRenderedPage(595.0, 842.0))).document else open.document
        val session = InkSession(document)
        session.beginStroke()
        session.addSample(StrokePoint(0.2, 0.3, 1.0, 0.8, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.4, 0.3, 20.0, 0.4, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), ch.fasrv.fanotes.famd.isoNow())
        store.save(open, session.document, open.markdown, guardDisk = true)
        device.engine.notifyLocalChange()
    }

    private fun AndroidDevice.strokes(path: String) = bytes(path)?.let { readFamdForEdit(it, "t", null).document.strokes.size } ?: 0

    /** A note with handwriting, and then a PDF of its name from the desktop: the file is the note's (it claims it). */
    private fun noteThenPdf() = World().also {
        it.store(it.b).createMarkdown("", "Blatt")
        it.draw(it.b, "Blatt.md")
        it.settle()
        it.laptop.put("Blatt.pdf", pdfBytes)
        it.settle()
        assertEquals(1, it.a.strokes("Blatt.famd"))
    }

    /** An annotated PDF (its layout recorded, as Kanti+ does) and then a typed note of its name: the file is the PDF's. */
    private fun pdfThenNote() = World().also {
        it.store(it.a).importPdf("", "Blatt.pdf", pdfBytes)
        it.draw(it.a, "Blatt.pdf")
        it.settle()
        it.laptop.put("Blatt.md", "# Made-up text\n")
        it.settle()
        assertEquals(1, it.b.strokes("Blatt.famd"))
    }

    @Test
    fun deletingThePdfBesideTheNoteLeavesTheNotesFileEverywhere() {
        val w = noteThenPdf()
        w.store(w.a).delete("Blatt.pdf")
        w.settle()
        w.assertEverywhere(listOf("Blatt.famd", "Blatt.md"))
        assertEquals(1, w.a.strokes("Blatt.famd"))
    }

    @Test
    fun trashingThePdfBesideTheNoteLeavesTheNotesFileEverywhere() {
        val w = noteThenPdf()
        w.store(w.a).trashEntry("Blatt.pdf", "t1", ch.fasrv.fanotes.famd.isoNow())
        w.settle()
        w.assertEverywhere(listOf("Blatt.famd", "Blatt.md"))
        // Put back, it does not take the note's name's file: the name is taken, so it gets a number.
        assertEquals("Blatt 2.pdf", w.store(w.a).restoreTrash("t1"))
        assertEquals(1, w.a.strokes("Blatt.famd"))
    }

    @Test
    fun renamingThePdfBesideTheNoteTakesNoHandwriting() {
        val w = noteThenPdf()
        w.store(w.a).rename("Blatt.pdf", "Buch")
        w.a.engine.notifyLocalChange()
        w.settle()
        w.assertEverywhere(listOf("Blatt.famd", "Blatt.md", "Buch.pdf"))
        assertEquals(1, w.b.strokes("Blatt.famd"))
    }

    @Test
    fun renamingTheNoteBesideThePdfTakesItsHandwritingAndNoneComesBack() {
        val w = noteThenPdf()
        w.store(w.a).rename("Blatt.md", "Notiz")
        w.a.engine.notifyLocalChange()
        w.settle()
        w.assertEverywhere(listOf("Blatt.pdf", "Notiz.famd", "Notiz.md"))
        assertEquals(1, w.b.strokes("Notiz.famd"))
    }

    @Test
    fun trashingTheNoteBesideThePdfTakesItsHandwritingAndNoneComesBack() {
        val w = noteThenPdf()
        w.store(w.a).trashEntry("Blatt.md", "t1", ch.fasrv.fanotes.famd.isoNow())
        w.a.engine.notifyLocalChange()
        w.settle()
        w.assertEverywhere(listOf("Blatt.pdf"))
    }

    @Test
    fun trashingTheTypedNoteBesideTheAnnotatedPdfKeepsThePdfsFileEverywhere() {
        val w = pdfThenNote()
        w.store(w.a).trashEntry("Blatt.md", "t1", ch.fasrv.fanotes.famd.isoNow())
        w.a.engine.notifyLocalChange()
        w.settle()
        w.assertEverywhere(listOf("Blatt.famd", "Blatt.pdf"))
        assertEquals(1, w.b.strokes("Blatt.famd"))
    }

    @Test
    fun deletingTheAnnotatedPdfTakesItsFileEverywhere() {
        val w = pdfThenNote()
        w.store(w.a).delete("Blatt.pdf")
        w.a.engine.notifyLocalChange()
        w.settle()
        w.assertEverywhere(listOf("Blatt.md"))
    }

    /** The tablet records no layout: beside a typed note whose the file is, is not certain. */
    @Test
    fun whereItIsUnclearTheNoteTakesTheFileAndACopyOfItGoesUp() {
        val w = World()
        w.laptop.put("Blatt.pdf", pdfBytes)
        w.laptop.put("Blatt.md", "# Made-up text\n")
        w.laptop.put("Blatt.famd", ch.fasrv.fanotes.famd.serializeFamd("", tabletInk()))
        w.settle()
        val before = w.a.bytes("Blatt.famd")!!
        w.store(w.a).rename("Blatt.md", "Notiz")
        w.a.engine.notifyLocalChange()
        w.settle()
        // The devices that get the delete keep the file beside the PDF that stays (11.6), and send it again after a minute.
        for ((name, files) in w.everywhere()) assertEquals(
            listOf("Blatt (Konflikt h).famd", "Blatt.famd", "Blatt.pdf", "Notiz.famd", "Notiz.md").filter { it != "Blatt.famd" || name == "desktop" || name == "B" },
            files.map { it.replace(Regex("Konflikt [0-9a-f]{8}"), "Konflikt h") }, name,
        )
        val copy = w.b.vault.walkFiles().single { it.path.startsWith("Blatt (Konflikt") }.path
        assertTrue(before.contentEquals(w.b.bytes(copy)))
    }

    /**
     * A word typed in the note beside the inked PDF, on the one device, and then the note goes: the PDF's handwriting is still
     * on the other device, at the PDF or as the copy. For every sign the file can give of having been made on the PDF.
     */
    @Test
    fun aNoteTypedInAndRemovedTakesNoHandwritingOfThePdfAnywhere() {
        val line = "<!-- fanotes-ink:ink-p -->\n"
        fun ink(layout: Boolean, frame: Boolean) = tabletInk().also { payload ->
            if (layout) payload.obj("ink")!!.fields["pdfLayout"] = ch.fasrv.fanotes.json.parseJson("""{"column":760,"top":20,"gap":14,"border":1}""")
            if (frame) payload.fields["pdfFrame"] = ch.fasrv.fanotes.json.parseJson("2")
        }
        for ((layout, frame) in listOf(true to true, true to false, false to false)) for (leave in listOf("trash", "delete", "rename")) {
            val what = "layout $layout, frame $frame, $leave"
            val w = World()
            val before = ch.fasrv.fanotes.famd.serializeFamd(line, ink(layout, frame)).encodeToByteArray()
            w.a.vault.write("Blatt.pdf", pdfBytes)
            w.a.vault.write("Blatt.famd", before)
            w.a.vault.write("Blatt.md", "# Made-up text\n".encodeToByteArray())
            w.a.engine.notifyLocalChange()
            w.settle()
            val store = w.store(w.a)
            val open = store.readNote("Blatt.md")
            store.save(open, open.document, "# Made-up text more\n", guardDisk = true)
            w.a.engine.notifyLocalChange()
            w.settle()
            assertTrue(before.contentEquals(w.b.bytes("Blatt.famd")), what)
            when (leave) {
                "trash" -> store.trashEntry("Blatt.md", "t1", ch.fasrv.fanotes.famd.isoNow())
                "delete" -> store.delete("Blatt.md")
                else -> store.rename("Blatt.md", "Notiz")
            }
            w.a.engine.notifyLocalChange()
            w.settle()
            for (device in listOf(w.a, w.b)) {
                val kept = visible(device.vault.walkFiles().map { it.path }).filter { it == "Blatt.famd" || it.startsWith("Blatt (Konflikt ") }
                // Unclear without a layout: the note took it and left a copy, and the other device keeps the file as well (11.6).
                assertEquals(if (layout || device === w.a) 1 else 2, kept.size, what)
                for (file in kept) assertTrue(before.contentEquals(device.bytes(file)), what)
                if (layout) assertEquals("Blatt.famd", kept.single(), what)
                assertNull(device.bytes("Blatt.md"), what)
            }
        }
    }

    /** The PDF's handwriting and the note arrive, a word is typed and the note goes; only then the PDF arrives. On both devices it has its handwriting. */
    @Test
    fun aPdfThatArrivesLastFindsItsHandwritingEverywhere() {
        for (act in listOf("nothing", "trash", "rename", "move", "convert")) {
            val w = World()
            val ink = tabletInk().also { it.obj("ink")!!.fields["pdfLayout"] = ch.fasrv.fanotes.json.parseJson("""{"column":760,"top":20,"gap":14,"border":1}""") }
            w.laptop.put("Blatt.famd", ch.fasrv.fanotes.famd.serializeFamd("<!-- fanotes-ink:ink-p -->\n", ink))
            w.laptop.put("Blatt.md", "# Made-up text\n")
            w.settle()
            val store = w.store(w.a)
            val open = store.readNote("Blatt.md")
            store.save(open, open.document, "# Made-up text more", guardDisk = true)
            w.a.engine.notifyLocalChange()
            w.settle()
            val work = temp.resolve(unique("work")).toFile()
            when (act) {
                "trash" -> { store.trashEntry("Blatt.md", "t1", ch.fasrv.fanotes.famd.isoNow()); Unit }
                "rename" -> { store.rename("Blatt.md", "Notiz"); Unit }
                "move" -> { w.a.vault.mkdir("Ziel"); store.moveEntry("Blatt.md", "Ziel"); Unit }
                // Only what the run does with the files: its archive is not synced by an account that does not use the format.
                "convert" -> { ch.fasrv.fanotes.vault.FanoteMigration(w.a.vault, work, ch.fasrv.fanotes.fanote.FanoteGenerator("Test", "1", "android"), deviceName = { "T" }).run(); Unit }
            }
            w.a.engine.notifyLocalChange()
            w.settle()
            w.laptop.put("Blatt.pdf", pdfBytes)
            w.settle()
            for (device in listOf(w.a, w.b)) {
                assertNotNull(device.bytes("Blatt.pdf"), act)
                assertEquals(1, device.strokes("Blatt.famd"), act)
                assertEquals(1, w.store(device).readNote("Blatt.pdf").document.strokes.size, act)
                val others = visible(device.vault.walkFiles().map { it.path }).filter { it.endsWith(".famd") && it != "Blatt.famd" }
                assertEquals(emptyList(), others, act)
            }
        }
    }

    /** Drawn on in the note, the file is the note's too: trashed on one device, what the PDF had is still on the other. */
    @Test
    fun aNoteDrawnInAndTrashedLeavesThePdfsHandwritingOnBothDevices() {
        val w = pdfThenNote()
        val before = w.a.bytes("Blatt.famd")!!
        w.draw(w.a, "Blatt.md")
        w.draw(w.a, "Blatt.md")
        w.settle()
        assertEquals(3, w.b.strokes("Blatt.famd"))
        w.store(w.b).trashEntry("Blatt.md", "t1", ch.fasrv.fanotes.famd.isoNow())
        w.b.engine.notifyLocalChange()
        w.settle()
        for (device in listOf(w.a, w.b)) {
            val copies = visible(device.vault.walkFiles().map { it.path }).filter { it.startsWith("Blatt (Konflikt ") }
            // The sync writes the same drawing in its own bytes on the other device, so it is compared by what it holds.
            fun page(bytes: ByteArray) = readFamdForEdit(bytes, "t", null).let { it.markdown.trim() to it.document.strokes.map { stroke -> stroke.x(0) to stroke.pointCount } }
            assertEquals(1, copies.count { page(device.bytes(it)!!) == page(before) }, "$copies")
            assertNull(device.bytes("Blatt.md"))
        }
    }

    private fun tabletInk() = ch.fasrv.fanotes.famd.emptyFamdPayload("2026-12-28T08:00:00.000Z").also { payload ->
        payload.fields["ink"] = ch.fasrv.fanotes.json.parseJson(
            """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":900,"sourceHeight":1200,"createdAt":"2026-12-28T08:00:00.000Z","updatedAt":"2026-12-28T08:00:00.000Z","strokes":[{"id":"s1","tool":"pen","color":"#111111","size":3,"createdAt":"2026-12-28T08:00:00.000Z","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""",
        )
    }

    /**
     * A device with an older release beside a new one. Its rename and deletion of the PDF still take `X.famd` along, also the
     * note's: the sync cannot tell that from the user's wish. What is left of the handwriting is then in the older device's
     * trash (unless it deleted for good), in the note's drawing record, and in the trash of a device that gets the deletion.
     */
    @Test
    fun anOlderReleaseDeletingThePdfStillTakesTheNotesFileAndTheNoteShowsItsRecord() {
        val w = noteThenPdf()
        val record = w.a.vault.walkFiles().map { it.path }.single { it.startsWith(".fanotes/assets/") && it.endsWith(".json") }
        // What the releases before this do: the PDF and the .famd of its name, both told as gone.
        w.b.vault.delete("Blatt.pdf")
        w.b.vault.delete("Blatt.famd")
        w.b.engine.goneHere(listOf("Blatt.pdf", "Blatt.famd"))
        w.b.engine.notifyLocalChange()
        w.settle()
        assertNull(w.a.bytes("Blatt.famd"))
        assertEquals(listOf("Blatt.famd"), w.store(w.a).listTrash().map { it.path }, "a deletion that arrives by sync never ends handwriting for good")
        assertNotNull(w.a.bytes(record), "the drawing record stays")
        assertEquals(1, w.store(w.a).readNote("Blatt.md").document.strokes.size, "the note still shows its drawing, from the record")
    }

    /** Its rename of the note leaves the `.famd` on the server (it did not call it gone), so it comes back beside the PDF. */
    @Test
    fun anOlderReleaseRenamingTheNoteStillLeavesTheFileBesideThePdf() {
        val w = noteThenPdf()
        w.b.vault.move("Blatt.md", "Notiz.md")
        w.b.vault.move("Blatt.famd", "Notiz.famd")
        w.b.engine.goneHere(listOf("Blatt.md"))
        w.b.engine.notifyLocalChange()
        w.settle()
        w.assertEverywhere(listOf("Blatt.famd", "Blatt.pdf", "Notiz.famd", "Notiz.md"))
    }

    private fun AndroidDevice.awaited() = engine.awaitedPaths().toSet()
    /** What `Blatt.pdf` shows when it is opened now: its strokes and why it shows none. */
    private fun World.opened(device: AndroidDevice) = store(device).readNote("Blatt.pdf").let { it.document.strokes.size to it.inkHeld }

    /** Runs [action] once, at the first fetch at which [now] holds. */
    private fun AndroidDevice.whenFetching(now: () -> Boolean, action: () -> Unit) {
        duringDownload = { if (now()) action() else whenFetching(now, action) }
    }

    /** A has a PDF without handwriting, B a note with handwriting under the same name, whose text the server lists after the `.famd`. */
    private fun noteOnItsWayToThePdf() = World().also {
        it.a.put("Blatt.pdf", pdfBytes)
        it.a.sync()
        it.store(it.b).createMarkdown("", "Blatt")
        it.draw(it.b, "Blatt.md")
        it.b.sync()
        it.b.put("Blatt.md", it.b.bytes("Blatt.md")!! + "\nMore made-up words\n".toByteArray())
        it.b.sync()
    }

    /** 11.6: the names a sync has listed count from before its first write, so the PDF neither shows nor takes the note's handwriting. */
    @Test
    fun aPdfOpenedBetweenTwoFilesOfOneSyncShowsAndTakesNothingOfTheNote() {
        val w = noteOnItsWayToThePdf()
        var seen: Pair<Int, ch.fasrv.fanotes.vault.PdfInkHeld?>? = null
        var refused = false
        w.a.whenFetching({ w.a.bytes("Blatt.famd") != null && w.a.bytes("Blatt.md") == null }) {
            seen = w.opened(w.a)
            assertTrue("Blatt.md" in w.a.awaited() && "Blatt.famd" !in w.a.awaited(), w.a.awaited().toString())
            refused = runCatching { w.draw(w.a, "Blatt.pdf") }.isFailure
        }
        w.a.sync()
        assertEquals(0 to ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING, seen)
        assertTrue(refused, "no stroke is taken")
        assertEquals(emptySet(), w.a.awaited())
        w.settle()
        for (device in listOf(w.a, w.b)) {
            assertEquals(1, device.strokes("Blatt.famd"))
            assertEquals(1, w.store(device).readNote("Blatt.md").document.strokes.size)
        }
        assertEquals(ch.fasrv.fanotes.vault.FamdSide.NOTE, ch.fasrv.fanotes.vault.famdOwner(w.a.vault, "Blatt.pdf").owner)
    }

    /** The sync does not know the PDF: copied into the folder without a word, before the sync or in the middle of it. */
    @Test
    fun aPdfTheSyncDoesNotKnowWaitsForTheNoteToo() {
        for (when_ in listOf("before the sync", "in the middle of it")) {
            val w = World()
            w.store(w.b).createMarkdown("", "Blatt")
            w.draw(w.b, "Blatt.md")
            w.b.sync()
            w.b.put("Blatt.md", w.b.bytes("Blatt.md")!! + "\nMore made-up words\n".toByteArray())
            w.b.sync()
            if (when_ == "before the sync") w.a.vault.write("Blatt.pdf", pdfBytes)
            var seen: Pair<Int, ch.fasrv.fanotes.vault.PdfInkHeld?>? = null
            w.a.whenFetching({ w.a.bytes("Blatt.famd") != null && w.a.bytes("Blatt.md") == null }) {
                w.a.vault.write("Blatt.pdf", pdfBytes)
                seen = w.opened(w.a)
            }
            w.a.sync()
            assertEquals(0 to ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING, seen, when_)
            w.settle()
            for (device in listOf(w.a, w.b)) assertEquals(1, w.store(device).readNote("Blatt.md").document.strokes.size, when_)
        }
    }

    /** Known limit (11.6): the app ends in the middle of a pull. The note counts again once the next sync has listed it. */
    @Test
    fun afterARestartInTheMiddleOfAPullTheNextSyncListsTheNoteAgain() {
        val w = noteOnItsWayToThePdf()
        w.a.whenFetching({ w.a.bytes("Blatt.famd") != null && w.a.bytes("Blatt.md") == null }) { w.a.endAfter = 0 }
        w.a.trySync()
        w.a.endAfter = Int.MAX_VALUE
        w.a.restart()
        assertNull(w.a.bytes("Blatt.md"))
        assertEquals(emptySet(), w.a.awaited())
        var seen: Pair<Int, ch.fasrv.fanotes.vault.PdfInkHeld?>? = null
        w.a.whenFetching({ w.a.bytes("Blatt.md") == null }) { seen = w.opened(w.a) }
        w.a.sync()
        assertEquals(0 to ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING, seen)
        w.settle()
        assertEquals(1, w.store(w.a).readNote("Blatt.md").document.strokes.size)
    }

    /** A long sync: a PDF whose own files are all here does not wait for the others. */
    @Test
    fun aNameLeavesTheListWithItsLastFileNotWithTheWholeSync() {
        val w = World()
        w.store(w.b).importPdf("", "Blatt.pdf", pdfBytes)
        w.draw(w.b, "Blatt.pdf")
        w.b.sync()
        w.b.put("Blatt.md", "# Made-up text\n".toByteArray())
        w.b.sync()
        for (i in 1..4) { w.b.put("Later $i.md", "# Later $i\n".toByteArray()); w.b.sync() }
        val seen = mutableListOf<Pair<Int, ch.fasrv.fanotes.vault.PdfInkHeld?>>()
        w.a.whenFetching({ w.a.bytes("Blatt.pdf") != null && w.a.bytes("Blatt.famd") != null && w.a.bytes("Blatt.md") == null }) {
            seen += w.opened(w.a)
            w.a.whenFetching({ w.a.bytes("Blatt.md") != null }) {
                seen += w.opened(w.a)
                assertTrue(w.a.awaited().isNotEmpty() && w.a.awaited().all { it.startsWith("Later") }, w.a.awaited().toString())
            }
        }
        w.a.sync()
        assertEquals(listOf(0 to ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING, 1 to null), seen)
    }

    /** A new text of the note comes while the PDF is open with its own handwriting: it stays, takes strokes, and is asked as before afterwards. */
    @Test
    fun aNewTextOfTheNoteDoesNotCloseAnOpenPdf() {
        val w = pdfThenNote()
        w.laptop.put("Blatt.md", "# Other made-up text\n")
        w.laptop.sync()
        val open = w.store(w.a).readNote("Blatt.pdf")
        assertNull(open.inkHeld)
        var ran = false
        w.a.whenFetching({ "Blatt.md" in w.a.awaited() }) {
            assertNull(ch.fasrv.fanotes.vault.pdfInkHeld(w.a.vault, "Blatt.pdf"), "an open page is asked by the files that are here")
            val ink = InkSession(open.document)
            ink.beginStroke()
            for (i in 0..3) ink.addSample(StrokePoint(0.2 + i * 0.05, 0.6, i * 9.0, 0.5, 0.0, 0.0, "pen"))
            ink.endStroke(StrokeStyle(), ch.fasrv.fanotes.famd.isoNow())
            w.store(w.a).save(open, ink.document, open.markdown, guardDisk = true)
            ran = true
        }
        w.a.engine.notifyLocalChange()
        w.a.sync()
        assertTrue(ran)
        assertEquals(2 to null, w.opened(w.a))
        w.settle()
        assertEquals(2, w.b.strokes("Blatt.famd"))
        w.assertEverywhere(listOf("Blatt.famd", "Blatt.md", "Blatt.pdf"))
    }

    /** The list ends with its sync, however that ends; a file that was only put off counts until then. */
    @Test
    fun whatASyncHasListedIsForgottenAtItsEndHoweverItEnds() {
        for (how in listOf("an error", "sign-out", "the note is open")) {
            val w = noteOnItsWayToThePdf()
            for (i in 1..3) { w.b.put("Later $i.md", "# Later $i\n".toByteArray()); w.b.sync() }
            var during = emptySet<String>()
            val out = arrayOfNulls<Thread>(1)
            if (how == "the note is open") w.a.busy = setOf("Blatt.md")
            w.a.whenFetching({ if (how == "the note is open") w.a.bytes("Later 1.md") != null else w.a.bytes("Blatt.famd") != null }) {
                during = w.a.awaited()
                if (how == "an error") throw java.io.IOException("offline")
                if (how == "sign-out") out[0] = kotlin.concurrent.thread { kotlinx.coroutines.runBlocking { w.a.engine.logout() } }.also { Thread.sleep(300) }
            }
            w.a.trySync()
            out[0]?.join()
            assertTrue("Blatt.md" in during, "$how: $during")
            assertEquals(emptySet(), w.a.awaited(), how)
        }
    }

    /**
     * A note that can never be stored here (damaged on the server) keeps its name waiting, also after a restart. The way out is the
     * PDF's own name: the PDF takes strokes again, what was in the `.famd` stays there and in one named copy, on every device.
     */
    @Test
    fun aNoteThatNeverArrivesLeavesThePdfAWayOut() {
        val w = World()
        w.store(w.a).importPdf("", "Blatt.pdf", pdfBytes)
        w.draw(w.a, "Blatt.pdf")
        w.settle()
        w.b.put("Blatt.md", "# Made-up text\n".toByteArray())
        w.b.sync()
        w.a.damaged = true
        repeat(3) { w.a.trySync() }
        assertNull(w.a.bytes("Blatt.md"))
        assertEquals(setOf("Blatt.md"), w.a.awaited())
        assertEquals(0 to ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING, w.opened(w.a))
        w.a.restart()
        assertEquals(0 to ch.fasrv.fanotes.vault.PdfInkHeld.ARRIVING, w.opened(w.a))
        val before = w.a.bytes("Blatt.famd")!!
        val store = w.store(w.a)
        val next = store.rename("Blatt.pdf", store.pdfOwnTitle("Blatt.pdf"))
        assertEquals("Blatt (PDF).pdf", next)
        val copy = store.takeKeptCopies().single()
        assertTrue(before.contentEquals(w.a.bytes("Blatt.famd")!!) && before.contentEquals(w.a.bytes(copy)!!))
        assertNull(store.readNote(next).inkHeld)
        w.draw(w.a, next)
        w.a.trySync()
        w.a.damaged = false
        w.settle()
        for (device in listOf(w.a, w.b)) {
            assertEquals(listOf(1, 1, 1), listOf("Blatt.famd", copy, "Blatt (PDF).famd").map { device.strokes(it) })
            assertNotNull(device.bytes("Blatt.md"))
            assertNull(device.bytes("Blatt.pdf"))
        }
    }
}
