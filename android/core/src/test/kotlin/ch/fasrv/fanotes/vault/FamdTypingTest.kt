package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.documentHasMarks
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * Writing in a note that lies beside an inked PDF of its name (FANOTE_FORMAT.md 11.6, "Writing while unclear"): typed text
 * never gets into the PDF's `.famd`, and a stroke keeps what the PDF had as one copy. Synthetic data only.
 */
class FamdTypingTest {
    private val now = "2026-12-28T08:00:00.000Z"
    private val typed = "# Made-up text\n"
    private val pdfLine = "<!-- fanotes-ink:ink-p -->\n"

    private fun famd(text: String, layout: Boolean = false, frame: Boolean = false): ByteArray {
        val payload = emptyFamdPayload(now)
        val pin = if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""
        payload.fields["ink"] = parseJson(
            """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"$pin,
              "strokes":[{"id":"p1","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""",
        )
        if (frame) payload.fields["pdfFrame"] = parseJson("2")
        return serializeFamd(text, payload).encodeToByteArray()
    }

    /** What the PDF's file can say about itself. */
    private val records = linkedMapOf(
        "turned PDF (pdfFrame)" to famd(pdfLine, layout = true, frame = true),
        "upright PDF (pdfLayout)" to famd(pdfLine, layout = true),
        "no record" to famd(pdfLine),
    )

    private fun vault(vararg files: Pair<String, ByteArray>) = DirectoryVault(Files.createTempDirectory("famd-typing").also { it.toFile().deleteOnExit() })
        .also { disk -> for ((name, bytes) in files) disk.write(name, bytes) }

    private fun shared(famd: ByteArray, text: String = typed) = vault("X.md" to text.encodeToByteArray(), "X.pdf" to FanoteTestVault.pdfBytes, "X.famd" to famd)

    private fun DirectoryVault.names() = walkFiles().map { it.path }.filterNot { it.startsWith(".fanotes/") || it.endsWith(".keep") }.sorted()
    private fun DirectoryVault.copies() = names().filter { "(Konflikt " in it }
    private fun NoteStore.type(text: String, open: OpenNote = readNote("X.md")) = save(open, open.document, text, now, guardDisk = true)

    private fun NoteStore.draw(open: OpenNote = readNote("X.md"), text: String = open.markdown): OpenNote {
        val session = InkSession(open.document)
        session.beginStroke()
        session.addSample(StrokePoint(0.6, 0.6, 1.0, 0.8, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.7, 0.6, 20.0, 0.4, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), now)
        return save(open, session.document, text, now, guardDisk = true)
    }

    private var trashed = 0
    private val leaving = linkedMapOf<String, (NoteStore) -> Unit>(
        "trash" to { it.trashEntry("X.md", "t${++trashed}", now); Unit },
        "delete" to { it.delete("X.md") },
        "rename" to { it.rename("X.md", "Y"); Unit },
        "move" to { it.moveEntry("X.md", "Ziel"); Unit },
    )

    @Test
    fun typingLeavesThePdfsFileAloneAndTheNoteLeavesWithoutIt() {
        for ((record, before) in records) for ((name, leave) in leaving) {
            val what = "$record, $name"
            val disk = shared(before)
            disk.mkdir("Ziel")
            val told = ArrayList<String>()
            val store = NoteStore(disk, onSaved = { told += it })
            val answer = famdOwner(disk, "X.pdf")
            val saved = store.type("# Made-up text more")
            assertContentEquals(before, disk.read("X.famd"), what)
            assertEquals("# Made-up text more\n", disk.read("X.md")!!.decodeToString(), what)
            assertNull(noteInkId(saved.markdown), what)
            assertEquals(listOf("X.md"), told, what)
            assertEquals(listOf("X.famd", "X.md", "X.pdf"), disk.names(), what)
            assertEquals(answer, famdOwner(disk, "X.pdf"), what)
            leave(store)
            // At the PDF, or where it was unclear in the copy as well.
            val pdfs = answer.owner == FamdSide.PDF
            assertEquals(if (pdfs) emptyList() else listOf("X (Konflikt ${hash(before)}).famd"), disk.copies(), what)
            assertContentEquals(before, disk.read(if (pdfs) "X.famd" else disk.copies().single()), what)
        }
    }

    private fun hash(bytes: ByteArray) = streamSha256(bytes.inputStream()).first.take(8)

    /** The note's text and ink line in the PDF's file, as every version before this one left them. */
    @Test
    fun aNoteThatTookThePdfsFileBeforeLeavesACopy() {
        for (frame in listOf(true, false)) for ((name, leave) in leaving) {
            val text = "$typed<!-- fanotes-ink:ink-n -->\n"
            val before = famd(text, layout = true, frame = frame)
            val disk = shared(before, text)
            disk.mkdir("Ziel")
            assertEquals(FamdOwner(FamdSide.UNCLEAR, 3), famdOwner(disk, "X.pdf"))
            leave(NoteStore(disk))
            assertContentEquals(before, disk.read("X (Konflikt ${hash(before)}).famd"), "$frame $name")
        }
    }

    @Test
    fun typingTenTimesMakesNoCopy() {
        for ((record, before) in records) {
            val disk = shared(before)
            val store = NoteStore(disk)
            var open = store.readNote("X.md")
            repeat(10) { open = if (it % 2 == 0) store.type("$typed$it", open) else store.type("$typed$it") }
            assertContentEquals(before, disk.read("X.famd"), record)
            assertEquals(emptyList(), disk.copies(), record)
            assertEquals("$typed${9}\n", disk.read("X.md")!!.decodeToString(), record)
        }
    }

    /** Strokes in the note are saved, what the PDF had stays as one copy, however often the note is written on, typed in and opened again. */
    @Test
    fun drawingInTheNoteKeepsWhatThePdfHadOnce() {
        for ((record, before) in records) {
            val disk = shared(before)
            val store = NoteStore(disk)
            var open = store.type("$typed again")
            repeat(10) {
                open = store.draw(if (it % 3 == 0) store.readNote("X.md") else open)
                open = store.type("$typed$it", open)
            }
            assertEquals(listOf("X (Konflikt ${hash(before)}).famd"), disk.copies(), record)
            assertContentEquals(before, disk.read(disk.copies().single()), record)
            val read = store.readNote("X.md")
            assertEquals(11, read.document.strokes.size, record)
            assertEquals("${typed}9", read.markdown.lines().take(2).joinToString("\n"), record)
        }
    }

    /** A box is no text: it goes into the file, after the copy. */
    @Test
    fun aBoxInTheNoteIsSavedAfterTheCopy() {
        val before = records.getValue("no record")
        val disk = shared(before)
        val store = NoteStore(disk)
        val open = store.readNote("X.md")
        store.save(open, open.document, open.markdown, now, guardDisk = true, payloadPatch = {
            it.fields["textFields"] = parseJson("""[{"id":"box-1","page":1,"x":0.1,"y":0.4,"width":0.3,"text":"Kern","fontSize":16}]""")
        })
        assertEquals(1, store.readNote("X.md").payload.array("textFields")!!.items.size)
        assertContentEquals(before, disk.read(disk.copies().single()))
        // Handed in unchanged with the next words, the boxes are no change of the file.
        val now2 = disk.read("X.famd")!!
        disk.write("X.md", typed.encodeToByteArray())
        disk.write("X.famd", before)
        val again = store.readNote("X.md")
        store.save(again, again.document, "$typed more\n", now, guardDisk = true, payloadPatch = { it.fields["textFields"] = parseJson("[]") })
        assertContentEquals(before, disk.read("X.famd"))
        assertTrue(!now2.contentEquals(before))
    }

    @Test
    fun withoutTheCopyNothingIsDrawnIntoTheFile() {
        for ((record, before) in records) {
            val disk = shared(before)
            val full = object : VaultIo by disk {
                override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Unit = throw java.io.IOException("No space left")
            }
            assertFailsWith<java.io.IOException>(record) { NoteStore(full).draw() }
            assertContentEquals(before, disk.read("X.famd"), record)
            assertEquals(typed, disk.read("X.md")!!.decodeToString(), record)
            assertEquals(emptyList(), disk.copies(), record)
        }
    }

    /** Somebody writes on the PDF while the note is open: no conflict for words, and one for a stroke on the page of before. */
    @Test
    fun thePdfWrittenOnMeanwhileIsNoConflictForWords() {
        val disk = shared(records.getValue("upright PDF (pdfLayout)"))
        val store = NoteStore(disk)
        val open = store.readNote("X.md")
        val newer = famd("$pdfLine\n", layout = true, frame = true)
        disk.write("X.famd", newer)
        val saved = store.type("$typed more", open)
        assertContentEquals(newer, disk.read("X.famd"))
        assertEquals(emptyList(), disk.copies())
        val conflict = assertFailsWith<NoteChangedOnDiskException> { store.draw(saved) }.conflictPath
        assertContentEquals(newer, disk.read("X.famd"))
        assertTrue(disk.exists(conflict))
    }

    /** The words were changed elsewhere: they become a copy, without the PDF's handwriting. */
    @Test
    fun aConflictOfWordsTakesNoHandwritingAlong() {
        val before = records.getValue("no record")
        val disk = shared(before)
        val store = NoteStore(disk)
        val open = store.readNote("X.md")
        disk.write("X.md", "$typed elsewhere\n".encodeToByteArray())
        val conflict = assertFailsWith<NoteChangedOnDiskException> { store.type("$typed here\n", open) }.conflictPath
        assertEquals(listOf(conflict), disk.copies())
        assertTrue(conflict.endsWith(".md"))
        assertEquals("$typed elsewhere\n", disk.read("X.md")!!.decodeToString())
        assertContentEquals(before, disk.read("X.famd"))
    }

    /** A note with an ink line of its own keeps it, also when the editor hands in the text without. */
    @Test
    fun theNotesOwnInkLineStays() {
        val disk = shared(records.getValue("upright PDF (pdfLayout)"), "$typed<!-- fanotes-ink:ink-n -->\n")
        val store = NoteStore(disk)
        for (text in listOf("# Other\n", "# Other\n<!-- fanotes-ink:ink-n -->\n")) {
            store.type(text)
            assertEquals("ink-n", noteInkId(disk.read("X.md")!!.decodeToString()))
        }
        assertEquals(FamdSide.PDF, famdOwner(disk, "X.pdf").owner)
    }

    /** No answer from the folder, or a PDF that is still coming: that is never "there is no PDF". */
    @Test
    fun aFolderThatCannotBeListedAndAPdfOnItsWayCountAsUnclear() {
        val before = records.getValue("no record")
        val deaf = shared(before)
        val unlisted = object : VaultIo by deaf {
            override fun list(directory: String): List<VaultEntry> = if (directory.isEmpty()) throw java.io.IOException("no list") else deaf.list(directory)
        }
        val coming = vault("X.md" to typed.encodeToByteArray(), "X.famd" to before)
        for ((disk, store) in listOf(deaf to NoteStore(unlisted), coming to NoteStore(coming, awaited = { listOf("X.pdf") }))) {
            store.type("$typed more\n")
            assertContentEquals(before, disk.read("X.famd"))
            store.draw()
            assertContentEquals(before, disk.read(disk.copies().single()))
            assertTrue(documentHasMarks(store.readNote("X.md").document))
        }
        // The claim of a file made on a PDF holds only where nothing of the name is on its way.
        val text = "$typed<!-- fanotes-ink:ink-n -->\n"
        val claimed = vault("X.md" to text.encodeToByteArray(), "X.famd" to famd(text, frame = true))
        assertEquals(FamdOwner(FamdSide.NOTE, 3, "X.md"), famdOwner(claimed, "X.md"))
        for (path in listOf("X.pdf", "X.md", "X.famd")) assertEquals(FamdOwner(FamdSide.UNCLEAR, 1), famdOwner(claimed, "X.md", listOf(path)), path)
        val asked = NoteStore(claimed, awaited = { listOf("X.pdf") })
        asked.rename("X.md", "Y")
        assertEquals(1, claimed.copies().size)
    }

    /** The note and the PDF's handwriting are here, the PDF is not, and nothing says that it comes. Whatever is done with the note, the PDF finds its handwriting. */
    @Test
    fun handwritingThatArrivedBeforeItsPdfWaitsForIt() {
        val convert = "convert" to { store: NoteStore -> store.tree(); Unit }
        for ((record, before) in records.filterKeys { it != "no record" }) for ((name, act) in leaving + convert) for (word in listOf(false, true)) {
            val what = "$record, $name, typed $word"
            val disk = vault("X.md" to typed.encodeToByteArray(), "X.famd" to before)
            disk.mkdir("Ziel")
            val store = NoteStore(disk)
            assertEquals(FamdSide.PDF, famdOwner(disk, "X.md").owner, what)
            if (word) store.type("# Made-up text more")
            assertContentEquals(before, disk.read("X.famd"), what)
            assertNull(shareFilesOf(disk, "X.md").files[ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD], what)
            if (name == "convert") {
                val work = Files.createTempDirectory("famd-typing-work").toFile()
                fun run() = FanoteMigration(disk, work, FanoteTestVault.generator, deviceName = { "Test" }).run()
                // Every run names it, also once the note is an archive.
                repeat(2) { run().let { report -> assertTrue(report.finished && report.failed.any { it.first == "X.famd" }, "$what $report") } }
                assertContentEquals(before, disk.read("X.famd"), what)
                assertTrue(disk.exists("X.fanote") && !disk.exists("X.md"), "$what ${disk.names()}")
                disk.write("X.pdf", FanoteTestVault.pdfBytes)
                run()
                val pdf = disk.names().filter { it.endsWith(".fanote") }.single { openVaultFanote(disk, it)!!.use { archive -> archive.kind == ch.fasrv.fanotes.fanote.FanoteKind.PDF } }
                assertContentEquals(before, openVaultFanote(disk, pdf)!!.use { it.read(ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD) }, what)
                work.deleteRecursively()
                continue
            }
            act(store)
            disk.write("X.pdf", FanoteTestVault.pdfBytes)
            assertContentEquals(before, disk.read("X.famd"), what)
            assertEquals(emptyList(), disk.copies(), what)
            assertEquals(1, store.readNote("X.pdf").document.strokes.size, what)
        }
    }

    /** With typed text nobody claims, or beside a blank note, it is unclear before the PDF is here as well: a copy stays for it. */
    @Test
    fun unclearHandwritingBeforeItsPdfLeavesACopy() {
        for ((text, before) in listOf(typed to famd("# Older\n", layout = true), "" to famd(pdfLine, layout = true))) for ((name, leave) in leaving) {
            val disk = vault("X.md" to text.encodeToByteArray(), "X.famd" to before)
            disk.mkdir("Ziel")
            assertEquals(FamdSide.UNCLEAR, famdOwner(disk, "X.md").owner)
            leave(NoteStore(disk))
            assertContentEquals(before, disk.read(disk.copies().single()), name)
        }
    }

    /** The question of whose the file is does not change what a note of its own does. */
    @Test
    fun aNoteOfItsOwnWritesBothFilesAsEver() {
        val text = "$typed<!-- fanotes-ink:ink-n -->\n"
        for (files in listOf(emptyList(), listOf("X.pdf" to FanoteTestVault.pdfBytes))) {
            val disk = vault("X.md" to text.encodeToByteArray(), "X.famd" to famd(text), *files.toTypedArray())
            val store = NoteStore(disk)
            store.type("# Other\n<!-- fanotes-ink:ink-n -->\n")
            store.draw()
            assertEquals("# Other", disk.read("X.famd")!!.decodeToString().lines().first())
            assertEquals(emptyList(), disk.copies())
            assertEquals(2, store.readNote("X.md").document.strokes.size)
        }
    }

    /** Of two text notes the one that claims the file takes it, also while its claim proves nothing. */
    @Test
    fun ofTwoTextsTheClaimantTakesTheUnclearFile() {
        val text = "# Two\n<!-- fanotes-ink:ink-n -->\n"
        val file = famd(text, layout = true)
        fun disk() = shared(file).also { it.write("X.markdown", text.encodeToByteArray()) }
        val first = disk()
        NoteStore(first).rename("X.md", "Y")
        assertEquals(listOf("X.famd", "X.markdown", "X.pdf", "Y.md"), first.names())
        val second = disk()
        NoteStore(second).rename("X.markdown", "Y")
        assertEquals(listOf("X (Konflikt ${hash(file)}).famd", "X.md", "X.pdf", "Y.famd", "Y.markdown"), second.names())
    }

    /** The action fails after the copy and is tried again: one copy. */
    @Test
    fun anActionTriedAgainMakesNoSecondCopy() {
        val before = records.getValue("no record")
        for ((name, leave) in leaving) {
            val disk = shared(before)
            disk.mkdir("Ziel")
            val stuck = object : VaultIo by disk {
                override fun move(from: String, to: String): Unit = throw java.io.IOException("locked")
                override fun delete(path: String): Unit = throw java.io.IOException("locked")
            }
            repeat(3) { assertFailsWith<java.io.IOException>(name) { leave(NoteStore(stuck)) } }
            assertContentEquals(before, disk.read("X.famd"), name)
            assertNotNull(disk.read("X.md"), name)
            assertEquals(1, disk.copies().size, name)
            leave(NoteStore(disk))
            assertEquals(1, disk.copies().size, name)
        }
    }
}
