package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.docSources
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PDF_INK_LAYOUT_KEY
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import java.nio.file.Path
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * A PDF shows and takes only handwriting that is its own (FANOTE_FORMAT.md 11.6): opened, listed, searched, and saved while the
 * answer changes. Synthetic data only.
 */
class PdfShowsItsInkTest {
    private val data = famdOwnerCases()
    private val roots = ArrayList<Path>()
    private val pdf = FanoteTestVault.pdfBytes
    private val otherPdf = pdf + "% another\n".toByteArray()
    private val typed = "# Zellen\n\nGetippt.\n".toByteArray()

    @AfterTest
    fun clean() = roots.forEach { it.toFile().deleteRecursively() }

    private fun folder(vararg files: Pair<String, ByteArray>): Path = Files.createTempDirectory("pdf-shows").also { root ->
        roots.add(root)
        for ((name, bytes) in files) Files.write(root.resolve(name).also { Files.createDirectories(it.parent) }, bytes)
    }
    private fun ink(layout: Boolean = false, text: String = "<!-- fanotes-ink:ink-pdf -->\\n") =
        caseFamdText(data, parseJson("""{"text": "$text", "holds": ["ink"]${if (layout) ", \"pdfLayout\": true" else ""}}""") as JsonValue.Obj).toByteArray()

    private fun InkDocument.withLine(y: Double): InkDocument = InkSession(this).also { session ->
        session.beginStroke()
        for (i in 0..20) session.addSample(StrokePoint(0.1 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#112233"), "2026-12-30T00:00:00.000Z")
    }.document
    /** As the apps hand it over: with the layout its pages were shown on. */
    private fun InkDocument.withRecord() = copy(extras = (extras.deepCopy() as JsonValue.Obj).also { it.fields[PDF_INK_LAYOUT_KEY] = data.obj("payload")!!.obj("pdfLayout")!!.deepCopy() })
    private fun strokes(store: NoteStore, path: String) = store.readNote(path).document.strokes.size
    private fun copiesIn(root: Path) = root.toFile().list()!!.filter { "(Konflikt" in it }.sorted()

    /** What it shows and says in every shared case is what the computer app says there. */
    @Test
    fun everySharedCaseShowsWhatTheComputerShows() {
        var hidden = 0
        var shown = 0
        for (entry in data.array("cases")!!.items.map { it as JsonValue.Obj }) CaseVault(data, entry).use { case ->
            val path = entry.string("pdf") ?: return@use
            val name = entry.string("name")!!
            val expect = entry.obj("expect")!!
            val says = when (expect.string("pdfSays")) { "maybe-hidden" -> PdfInkHeld.MAYBE_HIDDEN; "name-taken" -> PdfInkHeld.NAME_TAKEN; else -> null }
            assertEquals(says, famdName(case.io, path, case.awaited)!!.heldFromPdf(), name)
            val store = NoteStore(case.io, awaited = { case.awaited })
            val drawn = "ink" in entry.obj("famd")?.array("holds")?.items.orEmpty().map { (it as JsonValue.Str).value }
            if (says == null) {
                // Damaged handwriting of a PDF on its own says so itself, as ever.
                val note = runCatching { store.readNote(path) }.getOrElse { assertTrue(entry.obj("famd")!!.bool("damaged") == true, name); return@use }
                assertNull(note.inkHeld, name)
                assertEquals(if (drawn) 1 else 0, note.document.strokes.size, name)
                shown++
                return@use
            }
            val note = store.readNote(path)
            // Late files: the page waits, it does not say what may not be true a moment later.
            val here = if (case.awaited.isEmpty()) says else pdfInkHeld(case.io, path) ?: PdfInkHeld.ARRIVING
            assertEquals(here, note.inkHeld, name)
            assertEquals(here == PdfInkHeld.ARRIVING, note.inkPending, name)
            assertEquals(0, note.document.strokes.size, name)
            assertNull(note.payload.array("textFields")?.items?.firstOrNull(), name)
            val before = case.root.toFile().listFiles()!!.filter { it.isFile }.associate { it.name to it.readBytes().toList() }
            assertFailsWith<IllegalStateException>(name) { store.save(note, note.document.withLine(0.5), "", guardDisk = true) }
            assertEquals(before, case.root.toFile().listFiles()!!.filter { it.isFile }.associate { it.name to it.readBytes().toList() }, "$name: nothing written")
            hidden++
        }
        assertTrue(hidden > 15 && shown > 5, "$hidden hidden, $shown shown")
    }

    /** The PDF goes, another one gets its name: what stayed with the note is not shown on it. */
    @Test
    fun anotherPdfOfTheNameDoesNotShowWhatStayedWithTheNote() {
        val leave = mapOf<String, (NoteStore, VaultIo) -> Unit>(
            "trash" to { store, _ -> store.trashEntry("X.pdf", "t1", "2026-12-30T00:00:00.000Z") },
            "delete" to { store, _ -> store.delete("X.pdf") },
            "rename" to { store, _ -> store.rename("X.pdf", "Y") },
            "move" to { store, io -> io.mkdir("Fach"); store.moveEntry("X.pdf", "Fach") },
        )
        for ((how, change) in leave) {
            val root = folder("X.md" to typed, "X.pdf" to pdf, "X.famd" to ink())
            val io = DirectoryVault(root)
            val store = NoteStore(io)
            assertEquals(0, strokes(store, "X.pdf"), how)
            change(store, io)
            assertTrue(io.exists("X.famd"), how)
            io.write("X.pdf", otherPdf)
            assertEquals(0, strokes(store, "X.pdf"), how)
            assertEquals(1, strokes(store, "X.md"), "$how: the note keeps it")
        }
    }

    /** The web app writes the line of the drawing only, the strokes are in the record it names: the same answer holds for those. */
    @Test
    fun strokesInTheRecordOfTheWebAppFollowTheSameAnswer() {
        val drawn = parseFamd(ink().decodeToString()).payload!!.obj("ink")!!.stringify().toByteArray()
        val lineOnly = ch.fasrv.fanotes.famd.serializeFamd("<!-- fanotes-ink:ink-web -->\n", ch.fasrv.fanotes.famd.emptyFamdPayload("2026-12-28T08:00:00.000Z")).toByteArray()
        val root = folder("X.pdf" to pdf, "X.famd" to lineOnly, ".fanotes/assets/ink-web.json" to drawn)
        val store = NoteStore(DirectoryVault(root))
        assertEquals(1, strokes(store, "X.pdf"), "the PDF on its own")
        Files.write(root.resolve("X.md"), typed)
        val note = store.readNote("X.pdf")
        assertEquals(PdfInkHeld.MAYBE_HIDDEN, note.inkHeld)
        assertEquals(0, note.document.strokes.size)
        assertEquals("", note.markdown.trim())
    }

    @Test
    fun aPdfOnItsOwnAndOneWithARecordAreAsEver() {
        // An old file without any record, beside a PDF on its own, and one with a record beside a typed note.
        for (files in listOf(
            arrayOf("X.pdf" to pdf, "X.famd" to ink()),
            arrayOf("X.pdf" to pdf, "X.famd" to ink(layout = true)),
            arrayOf("X.pdf" to pdf, "X.md" to typed, "X.famd" to ink(layout = true)),
            arrayOf("X.pdf" to pdf),
        )) {
            val what = files.map { it.first }.toString()
            val root = folder(*files)
            val store = NoteStore(DirectoryVault(root))
            val note = store.readNote("X.pdf")
            assertNull(note.inkHeld, what)
            val had = if (files.any { it.first == "X.famd" }) 1 else 0
            assertEquals(had, note.document.strokes.size, what)
            store.save(note, note.document.withLine(0.5), "", guardDisk = true)
            assertEquals(had + 1, strokes(store, "X.pdf"), what)
            assertEquals(emptyList(), copiesIn(root), what)
        }
    }

    /** Opening a PDF without a note of its name lists its folder and reads nothing more than before; a list row not even that. */
    @Test
    fun aPdfOnItsOwnCostsNoExtraRead() {
        val disk = DirectoryVault(folder("X.pdf" to pdf, "X.famd" to ink(), "Y.pdf" to pdf, "Andere.md" to typed))
        val did = ArrayList<String>()
        val io = object : VaultIo by disk {
            override fun read(path: String) = disk.read(path).also { did += "read $path" }
            override fun readHead(path: String, maxBytes: Int) = disk.readHead(path, maxBytes).also { did += "head $path" }
            override fun openInput(path: String) = disk.openInput(path).also { did += "open $path" }
            override fun list(directory: String) = disk.list(directory).also { did += "list" }
        }
        NoteStore(io).readNote("X.pdf")
        assertEquals(listOf("list", "read X.famd"), did.filter { "head" !in it })
        did.clear()
        NoteStore(io).peekNote("Y.pdf")
        assertEquals(emptyList(), did.filter { it == "list" })
    }

    private class Open(val root: Path, val store: NoteStore, val note: OpenNote)
    private fun opened(famd: ByteArray? = ink(), awaited: () -> Collection<String> = { emptyList() }, wrap: (VaultIo) -> VaultIo = { it }): Open {
        val root = folder(*listOfNotNull("X.pdf" to pdf, famd?.let { "X.famd" to it }).toTypedArray())
        val io = wrap(DirectoryVault(root))
        val store = NoteStore(io, awaited = awaited)
        val note = store.readNote("X.pdf")
        note.pdf!!.remember(io, "X.pdf")
        return Open(root, store, note)
    }

    /** A note of the name comes while somebody writes: the file is not the PDF's any more, and all strokes go into one copy. */
    @Test
    fun strokesOfAnOpenPageGoIntoOneCopyWhenANoteTakesTheName() {
        for (famd in listOf(null, ink())) {
            val open = opened(famd)
            val had = open.note.document.strokes.size
            Files.write(open.root.resolve("X.md"), typed)
            val one = open.note.document.withLine(0.5)
            val copy = assertFailsWith<NoteChangedOnDiskException> { open.store.save(open.note, one, "", guardDisk = true) }.conflictPath
            assertEquals(famd?.toList(), open.root.resolve("X.famd").takeIf { Files.exists(it) }?.let(Files::readAllBytes)?.toList(), "the file of the name stays")
            assertEquals(had + 1, strokes(open.store, copy))
            assertContentEquals(pdf, Files.readAllBytes(open.root.resolve(copy)))
            // A stroke made while the copy was written: the same copy, with all of them.
            assertEquals(copy, assertFailsWith<NoteChangedOnDiskException> { open.store.save(open.note, one.withLine(0.7), "", guardDisk = true) }.conflictPath)
            assertEquals(had + 2, strokes(open.store, copy))
            assertEquals(2, copiesIn(open.root).size, "one PDF and its handwriting: ${copiesIn(open.root)}")
            // The page is read again and takes nothing more.
            val again = open.store.readNote("X.pdf")
            assertEquals(if (famd == null) PdfInkHeld.NAME_TAKEN else PdfInkHeld.MAYBE_HIDDEN, again.inkHeld)
            assertFailsWith<IllegalStateException> { open.store.save(again, again.document.withLine(0.3), "", guardDisk = true) }
            assertEquals(2, copiesIn(open.root).size)
        }
    }

    /** Full disk: no half copy stays, and the next save that works makes the only one. */
    @Test
    fun aCopyThatCannotBeWrittenLeavesNothingAndIsSaid() {
        var full = false
        var short = false
        val open = opened(wrap = { disk ->
            object : VaultIo by disk {
                override fun write(path: String, bytes: ByteArray) {
                    if (path.endsWith(".famd") && full) throw java.io.IOException("No space left on device")
                    disk.write(path, if (path.endsWith(".famd") && short) bytes.copyOf(bytes.size / 2) else bytes)
                }
            }
        })
        Files.write(open.root.resolve("X.md"), typed)
        val document = open.note.document.withLine(0.5)
        full = true
        assertFailsWith<java.io.IOException> { open.store.save(open.note, document, "", guardDisk = true) }
        full = false; short = true
        assertFailsWith<java.io.IOException> { open.store.save(open.note, document, "", guardDisk = true) }
        assertEquals(emptyList(), copiesIn(open.root))
        short = false
        val copy = assertFailsWith<NoteChangedOnDiskException> { open.store.save(open.note, document, "", guardDisk = true) }.conflictPath
        assertEquals(2, strokes(open.store, copy))
        assertEquals(2, copiesIn(open.root).size)
    }

    /** A note that is only announced stops no writing; the save leaves the record, and the ink stays the PDF's when the note is here. */
    @Test
    fun aSaveWhileTheNoteIsAnnouncedLeavesTheProof() {
        var coming = emptyList<String>()
        val open = opened(awaited = { coming })
        coming = listOf("X.md")
        open.store.save(open.note, open.note.document.withLine(0.5).withRecord(), "", guardDisk = true)
        assertEquals(emptyList(), copiesIn(open.root))
        // Opened just now, the page waits; it does not say that a note has the name.
        assertEquals(PdfInkHeld.ARRIVING, open.store.readNote("X.pdf").inkHeld)
        assertTrue(ifFileUnchanged(DirectoryVault(open.root), null, "X.md", null) { Files.write(open.root.resolve("X.md"), typed) } != null)
        coming = emptyList()
        assertEquals(2, strokes(open.store, "X.pdf"))
        assertEquals(FamdSide.PDF, famdOwner(DirectoryVault(open.root), "X.pdf").owner)
        assertNull(shareFilesOf(DirectoryVault(open.root), "X.md").files[ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD])
    }

    /** The question and the write are one step: the sync puts no `X.md` in between. */
    @Test
    fun noFileOfTheNameArrivesBetweenTheQuestionAndTheWrite() {
        val asked = CountDownLatch(1)
        var wroteInk = false
        var inkFirst: Boolean? = null
        var listed = 0
        lateinit var sync: Thread
        lateinit var root: Path
        var saving = false
        val open = opened(wrap = { disk ->
            object : VaultIo by disk {
                override fun list(directory: String) = disk.list(directory).also {
                    // After the last look at the folder the sync wants to put the note there.
                    if (saving && ++listed == 1) {
                        sync = thread {
                            asked.countDown()
                            ifFileUnchanged(disk, null, "X.md", null) { inkFirst = wroteInk; disk.write("X.md", typed) }
                        }
                        asked.await()
                        Thread.sleep(150)
                    }
                }
                override fun write(path: String, bytes: ByteArray) { disk.write(path, bytes); if (path == "X.famd") wroteInk = true }
            }
        })
        root = open.root
        saving = true
        open.store.save(open.note, open.note.document.withLine(0.5).withRecord(), "", guardDisk = true)
        sync.join(TimeUnit.SECONDS.toMillis(10))
        assertEquals(true, inkFirst)
        assertTrue(Files.exists(root.resolve("X.md")))
        assertEquals(2, strokes(open.store, "X.pdf"))
    }

    /** Another device's `X.famd` came while somebody writes: the copy that was made before this rule, and the arrived file stays. */
    @Test
    fun anArrivedFamdIsNotWrittenOver() {
        for (note in listOf(false, true)) {
            val open = opened()
            val arrived = ink(layout = true, text = "<!-- fanotes-ink:ink-far -->\\n")
            Files.write(open.root.resolve("X.famd"), arrived)
            if (note) Files.write(open.root.resolve("X.md"), typed)
            val copy = assertFailsWith<NoteChangedOnDiskException> { open.store.save(open.note, open.note.document.withLine(0.5), "", guardDisk = true) }.conflictPath
            assertContentEquals(arrived, Files.readAllBytes(open.root.resolve("X.famd")))
            assertEquals(2, strokes(open.store, copy))
            assertEquals(2, copiesIn(open.root).size)
        }
    }

    /** Another PDF stands there now: the strokes go with the one they were drawn on, or nowhere in the vault. */
    @Test
    fun strokesNeverLandOnAnotherPdf() {
        val open = opened()
        Files.write(open.root.resolve("X.pdf"), otherPdf)
        Files.write(open.root.resolve("X.md"), typed)
        val before = Files.readAllBytes(open.root.resolve("X.famd"))
        assertFailsWith<IllegalStateException> { open.store.save(open.note, open.note.document.withLine(0.5), "", guardDisk = true) }
        assertContentEquals(before, Files.readAllBytes(open.root.resolve("X.famd")))
        assertEquals(emptyList(), copiesIn(open.root))
        Files.write(open.root.resolve("Neu.pdf"), pdf)
        val copy = assertFailsWith<NoteChangedOnDiskException> { open.store.save(open.note, open.note.document.withLine(0.5), "", guardDisk = true) }.conflictPath
        assertContentEquals(pdf, Files.readAllBytes(open.root.resolve(copy)))
    }

    /** The note goes, or the record comes: the ink is the PDF's again. */
    @Test
    fun theInkComesBackWhenTheAnswerChanges() {
        val root = folder("X.md" to typed, "X.pdf" to pdf, "X.famd" to ink())
        val store = NoteStore(DirectoryVault(root))
        assertEquals(PdfInkHeld.MAYBE_HIDDEN, store.readNote("X.pdf").inkHeld)
        Files.write(root.resolve("X.famd"), ink(layout = true))
        assertEquals(1, strokes(store, "X.pdf"))
        Files.write(root.resolve("X.famd"), ink())
        assertEquals(0, strokes(store, "X.pdf"))
        Files.delete(root.resolve("X.md"))
        assertEquals(1, strokes(store, "X.pdf"))
    }

    /** "Give the PDF its own name": the names the computer app tries, and nothing of the note goes along. */
    @Test
    fun theButtonsNameIsFreeAndLeavesTheInkWithTheNote() {
        val root = folder("Fach/X.md" to typed, "Fach/X.pdf" to pdf, "Fach/X.famd" to ink(), "Fach/x (pdf).famd" to ink())
        val store = NoteStore(DirectoryVault(root), awaited = { listOf("Fach/X (PDF 2).md") })
        assertEquals("X (PDF 3)", store.pdfOwnTitle("Fach/X.pdf"))
        val next = store.rename("Fach/X.pdf", store.pdfOwnTitle("Fach/X.pdf"))
        assertEquals("Fach/X (PDF 3).pdf", next)
        assertNull(store.readNote(next).inkHeld)
        assertEquals(0, strokes(store, next))
        assertEquals(1, strokes(store, "Fach/X.md"))
        assertEquals(1, copiesIn(root.resolve("Fach")).size, "what may be the PDF's is kept as a copy")
    }

    /** Work that waits in a recovery copy of the PDF becomes a new note beside it, never the note's handwriting. */
    @Test
    fun aRecoveryCopyOfThePdfDoesNotTouchTheNotesFile() {
        val root = folder("X.md" to typed, "X.pdf" to pdf, "X.famd" to ink())
        val io = DirectoryVault(root)
        val store = NoteStore(io)
        val before = Files.readAllBytes(root.resolve("X.famd"))
        val document = store.readNote("X.md").document.withLine(0.5)
        val recovery = NoteRecovery(folder().toFile())
        val mark = NoteMark.of(store.readNote("X.pdf"), OpenedPdf.at(io, "X.pdf")!!.remember(io, "X.pdf"))
        recovery.write("X.pdf", "", document, "2026-12-30T00:00:00.000Z", null, recovery.newFile("X.pdf"), mark) { }
        val restored = restoreRecoveredWork(store, io, recovery.read(recovery.list().single()), "(wiederhergestellt)", "Unbekannt")
        assertEquals(2, strokes(store, restored.path))
        assertTrue(restored.path.endsWith(".pdf"), restored.path)
        assertContentEquals(before, Files.readAllBytes(root.resolve("X.famd")))
        assertEquals(0, strokes(store, "X.pdf"))
    }

    /** A text note that is only on its way counts like one that is here, in every place that asks whose the handwriting is. */
    @Test
    fun aNoteThatIsOnlyPendingCountsEverywhere() {
        val coming = listOf("X.md")
        fun disk(vararg more: Pair<String, ByteArray>) = folder("X.pdf" to pdf, "X.famd" to ink(), *more).let { it to NoteStore(DirectoryVault(it), awaited = { coming }) }
        val before = ink()
        val (root, store) = disk()
        val io = DirectoryVault(root)
        fun untouched(root: Path, what: String) = assertContentEquals(before, Files.readAllBytes(root.resolve("X.famd")), what)
        // Shown, in the list, searched.
        assertEquals(PdfInkHeld.ARRIVING, store.readNote("X.pdf").inkHeld)
        assertEquals(0, store.peekNote("X.pdf").document.strokes.size)
        fun indexed(awaited: List<String>) = docSources(io.walkFiles(), awaited) { pdfInkHeld(io, it, awaited) != null }.single { it.path == "X.pdf" }
        assertNull(indexed(coming).famdPath)
        assertEquals("X.famd", indexed(emptyList()).famdPath)
        // Written into.
        val note = store.readNote("X.pdf")
        assertTrue(runCatching { store.save(note, note.document.withLine(0.5), "", guardDisk = true) }.isFailure)
        untouched(root, "save")
        // Shared: taken before the sync listed the note, and after.
        val early = shareFilesOf(io, "X.pdf")
        assertTrue(ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD in early.files && stillTaken(io, "X.pdf", early))
        assertFalse(stillTaken(io, "X.pdf", early, coming))
        assertFalse(ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD in shareFilesOf(io, "X.pdf", coming).files)
        // Converted: nothing of the name is, until the note is here.
        val work = Files.createTempDirectory("pdf-shows-work").also { roots.add(it) }
        fun planned(awaited: List<String>) = FanoteMigration(io, work.toFile(), FanoteTestVault.generator, deviceName = { "Test" }, awaited = { awaited }).plan().map { it.main }
        assertEquals(emptyList(), planned(coming))
        assertEquals(listOf("X.pdf"), planned(emptyList()))
        // Renamed, moved, deleted, put into the trash (a PDF is never duplicated): the handwriting stays where it is.
        Files.createDirectories(root.resolve("Fach"))
        val acts = mapOf<String, (NoteStore) -> Unit>(
            "rename" to { it.rename("X.pdf", "Y") }, "move" to { it.moveEntry("X.pdf", "Fach") }, "delete" to { it.delete("X.pdf") },
            "trash" to { it.trashEntry("X.pdf", "made-up", "2026-12-31T00:00:00.000Z") },
        )
        for ((what, act) in acts) {
            val (place, notes) = disk("Fach/Z.md" to typed)
            act(notes)
            untouched(place, what)
            val others = DirectoryVault(place).walkFiles().map { it.path }.filter { it.endsWith(".famd") && it != "X.famd" && !it.startsWith(".") }
            assertEquals(if (what == "rename" || what == "move") 1 else 0, others.size, "$what: $others")
            assertTrue(others.all { "(Konflikt" in it }, "$what: $others")
        }
    }

    /** The search finds the handwriting under the note, not under the PDF that does not show it; nobody is asked about other PDFs. */
    @Test
    fun theIndexFollowsThePage() {
        val root = folder("X.md" to typed, "X.pdf" to pdf, "X.famd" to ink(), "Y.pdf" to pdf, "Y.famd" to ink())
        val io = DirectoryVault(root)
        val asked = ArrayList<String>()
        fun sources() = docSources(io.walkFiles()) { asked += it; pdfInkHeld(io, it) != null }.associateBy { it.path }
        val held = sources()
        assertEquals(listOf("X.pdf"), asked)
        assertNull(held.getValue("X.pdf").famdPath)
        assertEquals("X.famd", held.getValue("X.md").famdPath)
        assertNotNull(held.getValue("Y.pdf").famdPath)
        Files.write(root.resolve("X.famd"), ink(layout = true))
        val own = sources()
        assertEquals("X.famd", own.getValue("X.pdf").famdPath)
        assertFalse(own.getValue("X.pdf").signature == held.getValue("X.pdf").signature, "read again")
    }

    /**
     * Why a save beside a guessed column does not say `pdfFrame` instead of a layout: 11.3 counts a file with the marker and one
     * without it as two places for the strokes, so the archive of the PDF would not take the newer handwriting any more.
     */
    @Test
    fun aFrameThatOnlyOneDeviceWroteIsADifference() {
        fun famd(ids: List<String>, frame: Boolean) = ch.fasrv.fanotes.famd.serializeFamd("", ch.fasrv.fanotes.famd.emptyFamdPayload("2026-12-28T08:00:00.000Z").also { payload ->
            payload.fields["ink"] = ch.fasrv.fanotes.json.parseJson("{\"version\":1,\"id\":\"p\",\"sourceWidth\":900,\"sourceHeight\":1200,\"strokes\":[" +
                ids.joinToString(",") { "{\"id\":\"$it\",\"tool\":\"pen\",\"color\":\"#111111\",\"size\":3,\"points\":[{\"x\":0.1,\"y\":0.2,\"t\":0,\"p\":0.5}]}" } + "]}")
            if (frame) payload.fields["pdfFrame"] = ch.fasrv.fanotes.json.parseJson("1")
        })
        assertTrue(famdHoldsAll(famd(listOf("a"), false), famd(listOf("a", "b"), false)))
        assertFalse(famdHoldsAll(famd(listOf("a"), false), famd(listOf("a", "b"), true)))
    }
}
