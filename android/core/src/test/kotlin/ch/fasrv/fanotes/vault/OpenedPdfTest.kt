package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.attribute.FileTime
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The handwriting of a loose PDF note is only ever written beside the PDF the note was opened with ([OpenedPdf]). */
class OpenedPdfTest {
    private val now = "2026-12-01T08:00:00.000Z"
    private val own = "%PDF-1.7 the own sheet".toByteArray()
    private val other = "%PDF-1.7 another one!!".toByteArray() // As long as the own one: the size tells nothing.
    private val root: Path = Files.createTempDirectory("fanotes-opened-pdf")
    private var reads = 0
    /** Runs once, when the PDF was opened for reading and before its first byte is taken. */
    private var whileReading: (() -> Unit)? = null
    private val io = object : VaultIo by DirectoryVault(root) {
        private val inner = DirectoryVault(root)
        override fun openInput(path: String): java.io.InputStream? { if (path.endsWith(".pdf")) { reads++; whileReading?.let { whileReading = null; it() } }; return inner.openInput(path) }
    }
    private val store = NoteStore(io, deviceName = { "Test" })

    private fun put(name: String, bytes: ByteArray, atMs: Long) {
        Files.write(root.resolve(name), bytes)
        Files.setLastModifiedTime(root.resolve(name), FileTime.fromMillis(atMs))
    }

    private fun drawn(from: InkDocument, y: Double): InkDocument {
        val session = InkSession(from)
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#220000"), now)
        return session.document
    }

    private fun save(note: OpenNote, y: Double = 0.4) = store.save(note, drawn(note.document, y), note.markdown, now, guardDisk = true)

    private fun files() = Files.list(root).use { all -> all.map { it.fileName.toString() }.filter { !it.startsWith(".") }.sorted().toList() }

    /** `Scan.pdf`, opened, with one stroke saved when [ink]. */
    private fun scan(ink: Boolean): OpenNote {
        assertEquals(own.size, other.size)
        put("Scan.pdf", own, 1_000_000)
        if (ink) save(store.readNote("Scan.pdf"), 0.2)
        return store.readNote("Scan.pdf")
    }

    /** The sync renames the note, and another PDF gets its name. */
    private fun replaced() {
        for (ending in listOf("pdf", "famd")) root.resolve("Scan.$ending").let { if (Files.exists(it)) Files.move(it, root.resolve("Weg.$ending")) }
        put("Scan.pdf", other, 2_000_000)
    }

    private fun copyHasTheOwnPdf(note: OpenNote, strokes: Int) {
        val copy = assertFailsWith<NoteChangedOnDiskException> { save(note) }.conflictPath
        assertContentEquals(own, Files.readAllBytes(root.resolve(copy)))
        assertEquals(strokes, store.readNote(copy).document.strokes.size)
        assertContentEquals(other, Files.readAllBytes(root.resolve("Scan.pdf")))
        assertTrue("Scan.famd" !in files(), "nothing beside the other PDF: ${files()}")
    }

    @Test
    fun aRenamedNoteIsFoundByItsPdf() {
        val note = scan(ink = true)
        assertNotNull(note.pdf!!.remember(io, note.path))
        replaced()
        copyHasTheOwnPdf(note, strokes = 2)
    }

    @Test
    fun beforeThePdfWasReadItIsFoundByItsHandwriting() {
        val note = scan(ink = true)
        replaced()
        copyHasTheOwnPdf(note, strokes = 2)
    }

    /** Another PDF of the same size and time, before the opened one was read: the handwriting that moved along tells which it was. */
    @Test
    fun anotherPdfOfTheSameSizeAndTimeIsNotTakenForTheCopy() {
        val note = scan(ink = true)
        replaced()
        put("Scan.pdf", other, 1_000_000)
        copyHasTheOwnPdf(note, strokes = 2)
    }

    /** The note was duplicated: the same handwriting lies beside two PDFs. Only when these are the same it is certain which one it was. */
    @Test
    fun aDuplicatedNoteIsCertainOnlyWithTheSamePdf() {
        for (time in listOf(1_000_000L, 2_000_000L)) for (same in listOf(true, false)) {
            files().forEach { Files.delete(root.resolve(it)) }
            val note = scan(ink = true)
            replaced()
            put("Scan.pdf", other, time)
            Files.copy(root.resolve("Weg.famd"), root.resolve("Doppelt.famd"))
            // First by name, so it would be the one taken.
            put("Doppelt.pdf", if (same) own else "%PDF-1.7 a third sheet".toByteArray(), 1_000_000)
            val name = "time=$time same=$same"
            if (same) copyHasTheOwnPdf(note, strokes = 2)
            // Not certain: as without the duplicate's help, the PDF at the path when it looks untouched, else nothing is written.
            else if (time == 1_000_000L) assertContentEquals(other, Files.readAllBytes(root.resolve(assertFailsWith<NoteChangedOnDiskException>(name) { save(note) }.conflictPath)), name)
            else {
                val before = files()
                assertTrue(assertFailsWith<IllegalStateException>(name) { save(note) } !is NoteChangedOnDiskException, name)
                assertEquals(before, files(), name)
            }
        }
    }

    /** No handwriting anywhere yet: the `.famd` tells nothing, only the PDF does. */
    @Test
    fun theFirstStrokeDoesNotLandOnAnotherPdf() {
        val note = scan(ink = false)
        note.pdf!!.remember(io, note.path)
        replaced()
        copyHasTheOwnPdf(note, strokes = 1)
    }

    /** Not known which PDF it was, or it is nowhere: nothing is written, however often the save is tried. */
    @Test
    fun withoutTheOwnPdfNothingIsWritten() {
        for (known in listOf(false, true)) {
            val note = scan(ink = false)
            if (known) note.pdf!!.remember(io, note.path)
            put("Scan.pdf", other, 2_000_000)
            repeat(2) { assertTrue(assertFailsWith<IllegalStateException> { save(note) } !is NoteChangedOnDiskException, "known=$known") }
            assertEquals(listOf("Scan.pdf"), files(), "known=$known")
            assertContentEquals(other, Files.readAllBytes(root.resolve("Scan.pdf")))
        }
    }

    /** Only the PDF was replaced so far, the handwriting is still the note's own. */
    @Test
    fun aPdfReplacedWhileTheNoteIsOpenGetsNoFurtherStroke() {
        val note = scan(ink = true)
        val before = Files.readAllBytes(root.resolve("Scan.famd"))
        note.pdf!!.remember(io, note.path)
        put("Scan.pdf", other, 2_000_000)
        assertFailsWith<IllegalStateException> { save(note) }
        assertContentEquals(before, Files.readAllBytes(root.resolve("Scan.famd")))
        assertEquals(listOf("Scan.famd", "Scan.pdf"), files())
    }

    /** The user put a newer version of the sheet there while the note was closed. */
    @Test
    fun aPdfReplacedWhileTheNoteWasClosedIsTheNotesOwn() {
        scan(ink = true)
        put("Scan.pdf", other, 2_000_000)
        save(store.readNote("Scan.pdf"))
        assertEquals(listOf("Scan.famd", "Scan.pdf"), files())
        assertEquals(2, store.readNote("Scan.pdf").document.strokes.size)
    }

    /** A file written again with the same bytes, or on storage that keeps no times, is the same PDF. It is read once for that. */
    @Test
    fun theSamePdfWithAnotherTimeIsNoOther() {
        var note = scan(ink = true)
        note.pdf!!.remember(io, note.path)
        put("Scan.pdf", own, 3_000_000)
        reads = 0
        repeat(3) { note = save(note, 0.3 + it * 0.1) }
        assertEquals(1, reads)
        assertEquals(listOf("Scan.famd", "Scan.pdf"), files())
    }

    /** Only its time is new (a sync, a backup), and the PDF was not read yet: the handwriting beside it is still the note's own. */
    @Test
    fun aPdfTouchedBeforeItWasReadIsNoOther() {
        var note = scan(ink = true)
        put("Scan.pdf", own, 3_000_000)
        repeat(3) { note = save(note, 0.3 + it * 0.1) }
        assertEquals(listOf("Scan.famd", "Scan.pdf"), files())
        assertEquals(4, store.readNote("Scan.pdf").document.strokes.size)
        // Without handwriting nothing tells whose PDF it is.
        files().forEach { Files.delete(root.resolve(it)) }
        val first = scan(ink = false)
        put("Scan.pdf", own, 5_000_000)
        assertFailsWith<IllegalStateException> { save(first) }
    }

    /** The note was renamed and nothing took its place. Its editor stays open and saves again and again: one copy holds it all. */
    @Test
    fun aNoteThatIsGoneGetsOneCopyHoweverOftenItIsSaved() {
        for (ink in listOf(true, false)) for (known in listOf(true, false)) {
            files().forEach { Files.delete(root.resolve(it)) }
            val note = scan(ink)
            if (known) note.pdf!!.remember(io, note.path)
            for (ending in listOf("pdf", "famd")) root.resolve("Scan.$ending").let { if (Files.exists(it)) Files.move(it, root.resolve("Weg.$ending")) }
            val name = "ink=$ink known=$known"
            var page = note.document
            val copies = (1..3).mapNotNull { round ->
                page = drawn(page, 0.2 + round * 0.1)
                val error = assertFailsWith<IllegalStateException>(name) { store.save(note, page, note.markdown, now, guardDisk = true) }
                (error as? NoteChangedOnDiskException)?.conflictPath
            }
            // Neither its content nor its handwriting is known: nothing is written, the caller keeps the work in a recovery copy.
            if (!ink && !known) { assertEquals(0, copies.size, name); assertEquals(listOf("Weg.pdf"), files(), name); continue }
            assertEquals(1, copies.toSet().size, "$name: $copies")
            assertEquals(3, copies.size, name)
            assertTrue("Scan.famd" !in files(), "$name: ${files()}")
            assertContentEquals(own, Files.readAllBytes(root.resolve(copies.first())), name)
            assertEquals(if (ink) 4 else 3, store.readNote(copies.first()).document.strokes.size, name)
            // Somebody worked on in the copy: that stays, and the next save makes another one.
            save(store.readNote(copies.first()), 0.9)
            val held = Files.readAllBytes(root.resolve(copies.first().removeSuffix("pdf") + "famd"))
            val next = assertFailsWith<NoteChangedOnDiskException>(name) { store.save(note, page, note.markdown, now, guardDisk = true) }.conflictPath
            assertTrue(next != copies.first(), name)
            assertContentEquals(held, Files.readAllBytes(root.resolve(copies.first().removeSuffix("pdf") + "famd")), name)
        }
    }

    /** The PDF is deleted: no handwriting without a PDF, which no list would show. */
    @Test
    fun aDeletedPdfLeavesNoHandwritingAlone() {
        for (ink in listOf(true, false)) {
            files().forEach { Files.delete(root.resolve(it)) }
            val note = scan(ink)
            note.pdf!!.remember(io, note.path)
            Files.delete(root.resolve("Scan.pdf"))
            val before = files().associateWith { Files.readAllBytes(root.resolve(it)).toList() }
            repeat(2) { assertTrue(assertFailsWith<IllegalStateException> { save(note) } !is NoteChangedOnDiskException, "ink=$ink") }
            assertEquals(before, files().associateWith { Files.readAllBytes(root.resolve(it)).toList() }, "ink=$ink")
        }
    }

    /** Opening reads nothing of the PDF, and an undisturbed note is saved without reading it either. */
    @Test
    fun openingAndSavingReadNothingOfThePdf() {
        reads = 0
        save(save(scan(ink = true)), 0.6)
        assertEquals(0, reads)
    }

    @Test
    fun handwritingChangedElsewhereGivesACopyWithTheSamePdf() {
        val mine = scan(ink = true)
        save(store.readNote("Scan.pdf"), 0.6)
        val copy = assertFailsWith<NoteChangedOnDiskException> { save(mine) }.conflictPath
        assertContentEquals(own, Files.readAllBytes(root.resolve(copy)))
        assertEquals(2, store.readNote("Scan.pdf").document.strokes.size)
    }

    /** The recovery copy names the PDF of the opening, also when another one is there by now. That survives the end of the app. */
    @Test
    fun theRecoveryCopyNamesTheOpenedPdf() {
        val note = scan(ink = false)
        val hash = note.pdf!!.remember(io, note.path)
        put("Scan.pdf", other, 2_000_000)
        assertEquals(hash, notePdfHash(io, note))
        assertEquals(hash, NoteMark.of(note).hash)
        val recovery = NoteRecovery(Files.createTempDirectory("fanotes-recovery").toFile())
        recovery.write(note.path, "", drawn(note.document, 0.4), now, mark = NoteMark.of(note))
        val work = recovery.read(recovery.list().single())
        assertEquals(hash, work.mark?.hash)
        // Its own PDF is back under another name: the work goes there, not to the one at the old path.
        put("Weg.pdf", own, 4_000_000)
        val restored = restoreRecoveredWork(store, io, work, "(restored)", "Untitled")
        assertContentEquals(own, Files.readAllBytes(root.resolve(restored.path)))
    }

    /** The editor goes on with the note a save returns: it still knows its PDF. */
    @Test
    fun theSavedNoteCarriesTheSamePdf() {
        val note = scan(ink = false)
        val saved = save(note)
        assertTrue(saved.pdf === note.pdf)
        saved.pdf!!.remember(io, saved.path)
        replaced()
        copyHasTheOwnPdf(saved, strokes = 2)
    }

    /** The PDF is still being read when the user's stroke is saved. */
    @Test
    fun aSaveDoesNotWaitForTheHash() {
        val note = scan(ink = true)
        val reading = java.util.concurrent.CountDownLatch(1)
        val done = java.util.concurrent.CountDownLatch(1)
        whileReading = { reading.countDown(); done.await() }
        val hashing = kotlin.concurrent.thread { note.pdf!!.remember(io, note.path) }
        reading.await()
        val saving = java.util.concurrent.CompletableFuture.supplyAsync { runCatching { save(note) } }
        try {
            assertEquals(2, saving.get(20, java.util.concurrent.TimeUnit.SECONDS).getOrThrow().document.strokes.size)
            // Other handwriting and the same bytes at another time: not known yet, so it is refused, but at once.
            put("Scan.pdf", own, 3_000_000)
            val refused = java.util.concurrent.CompletableFuture.supplyAsync { runCatching { save(note) } }
            assertTrue(refused.get(20, java.util.concurrent.TimeUnit.SECONDS).isFailure)
        } finally { done.countDown(); hashing.join() }
    }

    @Test
    fun aPdfReplacedBeforeItWasReadIsNotTakenForTheOpenedOne() {
        val note = scan(ink = false)
        put("Scan.pdf", other, 2_000_000)
        assertNull(note.pdf!!.remember(io, note.path))
        assertNull(notePdfHash(io, note))
        assertNull(NoteMark.of(note).hash)
    }

    /** A sync right after the opening, a large PDF on slow storage: the bytes read are the other one's. */
    @Test
    fun aPdfReplacedWhileItIsReadIsNotTakenForTheOpenedOne() {
        val note = scan(ink = false)
        whileReading = { put("Scan.pdf", other, 2_000_000) }
        assertNull(note.pdf!!.remember(io, note.path))
        assertNull(whileReading, "it was replaced in between")
        assertNull(NoteMark.of(note).hash)
        assertFailsWith<IllegalStateException> { save(note) }
        assertEquals(listOf("Scan.pdf"), files())
    }

    private fun refusal(note: OpenNote) = assertFailsWith<IllegalStateException> { save(note) }.message

    @Test
    fun withoutAFileTheNoticeSaysMissing() {
        val note = scan(ink = false)
        assertNotNull(note.pdf!!.remember(io, note.path))
        Files.delete(root.resolve("Scan.pdf"))
        assertEquals(PDF_MISSING, refusal(note))
    }

    @Test
    fun anotherPdfUnderTheNameIsNotCalledMissing() {
        val note = scan(ink = false)
        assertNotNull(note.pdf!!.remember(io, note.path))
        put("Scan.pdf", other, 2_000_000)
        assertEquals(PDF_OTHER, refusal(note))
    }

    /** Never compared with what was opened: of the same size it may be the same one, of another size it is not. */
    @Test
    fun whatCouldNotBeComparedIsNotCalledMissing() {
        val note = scan(ink = false)
        put("Scan.pdf", other, 2_000_000)
        assertNull(note.pdf!!.hash)
        assertEquals(PDF_UNCHECKED, refusal(note))
        put("Scan.pdf", other + 1, 3_000_000)
        assertEquals(PDF_OTHER, refusal(note))
    }
}
