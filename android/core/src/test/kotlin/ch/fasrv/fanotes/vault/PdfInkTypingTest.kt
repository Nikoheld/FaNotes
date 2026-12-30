package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.noteInkId
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Writing in a text note that lies beside an inked PDF of its name: typed text never gets into the PDF's `.famd`. Made-up data only. */
class PdfInkTypingTest {
    private val now = "2026-12-28T08:00:00.000Z"
    private val typed = "# Made-up text\n"
    private val pdfLine = "<!-- fanotes-ink:ink-p -->\n"
    private val named = "$typed<!-- fanotes-ink:ink-n -->\n"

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
        "pdfFrame" to famd(pdfLine, layout = true, frame = true),
        "pdfLayout" to famd(pdfLine, layout = true),
        "no record" to famd(pdfLine),
    )

    private fun vault(vararg files: Pair<String, ByteArray>) = DirectoryVault(Files.createTempDirectory("pdf-ink-typing"))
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

    /** Typed ten times, in the open note and opened again: the text is right, nothing waits for ink, and there is no copy. */
    @Test
    fun typingLeavesThePdfsFileAloneAndMakesNoCopy() {
        for ((record, before) in records) {
            val disk = shared(before)
            val told = ArrayList<String>()
            val store = NoteStore(disk, onSaved = { told += it })
            var open = store.readNote("X.md")
            repeat(10) {
                open = if (it % 2 == 0) store.type("$typed$it", open) else store.type("$typed$it")
                val again = store.readNote("X.md")
                assertEquals("$typed$it", again.markdown.trimEnd(), record)
                assertFalse(again.inkPending, record)
                assertNull(noteInkId(again.markdown), record)
                assertContentEquals(before, disk.read("X.famd"), record)
            }
            assertEquals(setOf("X.md"), told.toSet(), record)
            assertEquals(listOf("X.famd", "X.md", "X.pdf"), disk.names(), record)
        }
    }

    /** The note and the PDF's file are here before the PDF, and nothing announced it: the file is not the note's either. */
    @Test
    fun beforeThePdfArrivesItsFileIsNotTheNotes() {
        for (record in listOf("pdfFrame", "pdfLayout")) {
            val before = records.getValue(record)
            val disk = vault("X.md" to typed.encodeToByteArray(), "X.famd" to before)
            assertEquals(FamdSide.PDF, famdOwner(disk, "X.md").owner, record)
            val store = NoteStore(disk)
            repeat(3) { store.type("$typed$it") }
            assertContentEquals(before, disk.read("X.famd"), record)
            assertEquals(listOf("X.famd", "X.md"), disk.names(), record)
            store.draw()
            assertContentEquals(before, disk.read(disk.copies().single()), record)
        }
        // Typed text in the file, or a blank note: unclear, as with the PDF here. A claim: the note's, a text brought back alone.
        fun side(text: String, inFile: String) = famdOwner(vault("X.md" to text.encodeToByteArray(), "X.famd" to famd(inFile, layout = true)), "X.md").owner
        assertEquals(FamdSide.UNCLEAR, side(typed, "# Older words\n"))
        assertEquals(FamdSide.UNCLEAR, side("", pdfLine))
        assertEquals(FamdSide.NOTE, side("# Newer words\n<!-- fanotes-ink:ink-n -->\n", named))
        // Without a sign of a PDF the note keeps its file, as ever.
        val plain = vault("X.md" to typed.encodeToByteArray(), "X.famd" to records.getValue("no record"))
        NoteStore(plain).type("$typed more\n")
        assertTrue("more" in plain.read("X.famd")!!.decodeToString())
    }

    /** A note with an ink line of its own keeps it, also when the editor hands in the text without. */
    @Test
    fun theNotesOwnInkLineStays() {
        val before = records.getValue("pdfLayout")
        val disk = shared(before, named)
        val store = NoteStore(disk)
        for (text in listOf("# Other\n", "# Other\n<!-- fanotes-ink:ink-n -->\n")) {
            store.type(text)
            assertEquals("# Other\n<!-- fanotes-ink:ink-n -->\n", disk.read("X.md")!!.decodeToString())
            assertFalse(store.readNote("X.md").inkPending)
        }
        assertContentEquals(before, disk.read("X.famd"))
    }

    /** Strokes in the note are saved with those of the PDF, and what the PDF had stays as one copy, however often it goes on. */
    @Test
    fun drawingInTheNoteKeepsWhatThePdfHadOnce() {
        for ((record, before) in records) {
            val disk = shared(before)
            val store = NoteStore(disk)
            var open = store.type("$typed again")
            repeat(5) {
                open = store.draw(if (it % 2 == 0) store.readNote("X.md") else open)
                open = store.type("$typed$it", open)
            }
            assertEquals(1, disk.copies().size, record)
            assertContentEquals(before, disk.read(disk.copies().single()), record)
            val read = store.readNote("X.md")
            assertEquals(6, read.document.strokes.size, record)
            assertTrue("\"p1\"" in disk.read("X.famd")!!.decodeToString(), record)
            assertEquals("${typed}4", read.markdown.lines().take(2).joinToString("\n"), record)
        }
    }

    /** The desktop pastes a picture on a PDF as a line in the body of `X.famd`. With nothing else in it, the file is still kept once. */
    @Test
    fun aPictureAloneOnThePdfIsKeptToo() {
        val id = "0b9f1c1e-1111-4222-8333-444455556666"
        val line = "<!-- fanotes-worksheet:$id -->\n"
        for (record in records.keys) for (how in listOf("type", "draw", "box")) {
            val what = "$record, $how"
            val payload = emptyFamdPayload(now)
            val pin = if (record == "no record") "" else ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}"""
            payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"$pin,"strokes":[]}""")
            payload.fields["worksheets"] = parseJson("""["$id"]""")
            if (record == "pdfFrame") payload.fields["pdfFrame"] = parseJson("2")
            val before = serializeFamd(line, payload).encodeToByteArray()
            assertTrue(line in before.decodeToString(), what)
            val disk = shared(before)
            val store = NoteStore(disk)
            repeat(2) {
                when (how) {
                    "type" -> store.type("$typed$it")
                    "draw" -> store.draw()
                    else -> store.readNote("X.md").let { open ->
                        store.save(open, open.document, open.markdown, now, guardDisk = true, payloadPatch = { patched ->
                            patched.fields["textFields"] = parseJson("""[{"id":"box-1","page":1,"x":0.1,"y":0.${it + 4},"width":0.3,"text":"Kern","fontSize":16}]""")
                        })
                    }
                }
            }
            if (how == "type") {
                assertEquals(emptyList(), disk.copies(), what)
                assertContentEquals(before, disk.read("X.famd"), what)
            } else {
                assertEquals(1, disk.copies().size, what)
                assertContentEquals(before, disk.read(disk.copies().single()), what)
                val read = store.readNote("X.md")
                assertEquals(if (how == "draw") 2 else 1, if (how == "draw") read.document.strokes.size else read.payload.array("textFields")!!.items.size, what)
            }
        }
    }

    /** A box is no text: it goes into the file, after the copy. Boxes handed in unchanged with the next words are no change. */
    @Test
    fun aBoxInTheNoteIsSavedAfterTheCopy() {
        val before = records.getValue("no record")
        val disk = shared(before)
        val store = NoteStore(disk)
        store.readNote("X.md").let { open -> store.save(open, open.document, "$typed more\n", now, guardDisk = true, payloadPatch = { it.fields["textFields"] = parseJson("[]") }) }
        assertContentEquals(before, disk.read("X.famd"))
        val open = store.readNote("X.md")
        store.save(open, open.document, open.markdown, now, guardDisk = true, payloadPatch = {
            it.fields["textFields"] = parseJson("""[{"id":"box-1","page":1,"x":0.1,"y":0.4,"width":0.3,"text":"Kern","fontSize":16}]""")
        })
        assertEquals(1, store.readNote("X.md").payload.array("textFields")!!.items.size)
        assertContentEquals(before, disk.read(disk.copies().single()))
    }

    /** Somebody writes on the PDF, or in the text, while the note is open. */
    @Test
    fun onlyAChangedTextIsAConflictForWords() {
        val disk = shared(records.getValue("pdfLayout"))
        val store = NoteStore(disk)
        val open = store.readNote("X.md")
        val newer = famd("$pdfLine\n", layout = true, frame = true)
        disk.write("X.famd", newer)
        store.type("$typed more", open)
        assertEquals(emptyList(), disk.copies())
        val conflict = assertFailsWith<NoteChangedOnDiskException> { store.type("$typed here\n", open) }.conflictPath
        assertEquals(listOf(conflict), disk.copies(), "the words alone, without the PDF's handwriting")
        assertTrue(conflict.endsWith(".md"))
        assertContentEquals(newer, disk.read("X.famd"))
    }

    /** No answer from the file or the folder, or a damaged file, is never "the PDF has no ink". */
    @Test
    fun whatCannotBeReadIsNeverWrittenOver() {
        for ((record, before) in records) {
            fun silent(disk: DirectoryVault) = object : VaultIo by disk { override fun read(path: String) = if (path == "X.famd") null else disk.read(path) }
            for (openedBefore in listOf(true, false)) for (pdfHere in listOf(true, false)) {
                // Without the PDF, a note that was opened with the handwriting is a conflict, as ever (InkInsideTextTest).
                if (openedBefore && !pdfHere) continue
                val disk = if (pdfHere) shared(before) else vault("X.md" to typed.encodeToByteArray(), "X.famd" to before)
                val store = NoteStore(silent(disk))
                val open = (if (openedBefore) NoteStore(disk) else store).readNote("X.md")
                store.type("$typed more\n", open)
                assertEquals("$typed more", disk.read("X.md")!!.decodeToString().trimEnd(), record)
                runCatching { store.draw() }
                assertContentEquals(before, disk.read("X.famd"), "$record, opened before: $openedBefore, PDF: $pdfHere")
            }
            val unlisted = shared(before)
            val store = NoteStore(object : VaultIo by unlisted {
                override fun list(directory: String): List<VaultEntry> = if (directory.isEmpty()) throw java.io.IOException("no list") else unlisted.list(directory)
            })
            store.type("$typed more\n")
            assertContentEquals(before, unlisted.read("X.famd"), record)
            store.draw()
            assertContentEquals(before, unlisted.read(unlisted.copies().single()), record)

            val opened = shared(before)
            val open = NoteStore(opened).readNote("X.md")
            val cut = before.copyOf(before.size - 40)
            opened.write("X.famd", cut)
            NoteStore(opened).type("$typed more\n", open)
            assertContentEquals(cut, opened.read("X.famd"), record)
        }
    }

    /** Without the copy nothing is drawn into the file. */
    @Test
    fun aFullDiskLeavesBothFiles() {
        for ((record, before) in records) {
            val disk = shared(before)
            val full = object : VaultIo by disk {
                override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Unit = throw java.io.IOException("No space left")
            }
            assertFailsWith<java.io.IOException>(record) { NoteStore(full).draw() }
            assertContentEquals(before, disk.read("X.famd"), record)
            assertEquals(typed, disk.read("X.md")!!.decodeToString(), record)
        }
    }

    /**
     * A note whose file is its own saves text and ink together, with a PDF beside it and without, and looks at its own two files
     * only. Where the file says that it was made on a PDF, one look at the folder tells that there is none.
     */
    @Test
    fun aNoteOfItsOwnWritesBothFilesAsEver() {
        val pdf = "X.pdf" to FanoteTestVault.pdfBytes
        for ((files, layout) in listOf(emptyList<Pair<String, ByteArray>>() to false, listOf(pdf) to false, emptyList<Pair<String, ByteArray>>() to true)) {
            val own = famd(named, layout = layout)
            val disk = vault("X.md" to named.encodeToByteArray(), "X.famd" to own, *files.toTypedArray())
            val calls = ArrayList<String>()
            val counted = object : VaultIo by disk {
                fun saw(what: String, path: String) { if (!path.startsWith(".fanotes")) calls += "$what $path" }
                override fun read(path: String) = disk.read(path).also { saw("read", path) }
                override fun readHead(path: String, maxBytes: Int) = disk.readHead(path, maxBytes).also { saw("head", path) }
                override fun list(directory: String) = disk.list(directory).also { saw("list", directory) }
                override fun write(path: String, bytes: ByteArray) { saw("write", path); disk.write(path, bytes) }
            }
            val store = NoteStore(counted)
            val open = store.readNote("X.md")
            calls.clear()
            val saved = store.type("# Other\n<!-- fanotes-ink:ink-n -->\n", open)
            assertEquals(listOf("read X.famd", "read X.md", "list ", "write X.famd", "write X.md").filter { layout || it != "list " }, calls)
            store.draw(saved, "# Third\n<!-- fanotes-ink:ink-n -->\n")
            for (file in listOf("X.famd", "X.md")) assertEquals("# Third", disk.read(file)!!.decodeToString().lines().first())
            assertEquals(2, store.readNote("X.md").document.strokes.size)
            assertEquals(emptyList(), disk.copies())
        }
        // The first save of a plain note and its first stroke are as ever, too.
        val plain = vault("X.md" to typed.encodeToByteArray())
        val store = NoteStore(plain)
        store.draw(store.type("$typed more"))
        assertEquals(listOf("X.famd", "X.md"), plain.names())
        assertEquals(1, store.readNote("X.md").document.strokes.size)
    }

    // ---- the conversion of files that an older version typed into ------------------------------------------------------

    private fun convert(disk: VaultIo, at: (MigrationItem) -> Unit = {}) =
        FanoteMigration(disk, Files.createTempDirectory("pdf-ink-work").toFile(), FanoteTestVault.generator, busyWaitMs = 0, checkpoint = at).run()

    private fun bytes(disk: DirectoryVault) = disk.names().associateWith { disk.read(it)!!.toList() }

    @Test
    fun aClaimAgainstTheSignOfThePdfWaits() {
        for (text in listOf(named, "# Other words\n$pdfLine")) for (frame in listOf(true, false)) for (layout in listOf(true, false)) if (frame || layout) {
            val what = "$text frame=$frame layout=$layout"
            val disk = shared(famd(if (text == named) named else "$typed$pdfLine", layout, frame), text)
            val before = bytes(disk)
            disk.write("Z.md", "# Another\n".encodeToByteArray())
            repeat(2) {
                val report = convert(disk)
                assertTrue(report.finished, what)
                assertEquals(setOf("X.md", "X.pdf"), report.failed.map { it.first }.toSet(), what)
                assertEquals(before, bytes(disk).filterKeys { it.startsWith("X") }, what)
                assertTrue(disk.exists("Z.fanote"), "another name does not wait")
            }
        }
        // Without a PDF, or without a sign of one, the note has its file as before.
        for (disk in listOf(vault("X.md" to named.encodeToByteArray(), "X.famd" to famd(named, layout = true, frame = true)), shared(famd(named), named))) {
            assertTrue(convert(disk).failed.isEmpty())
            assertEquals(FanoteKind.MARKDOWN to true, openVaultFanote(disk, "X.fanote")!!.use { it.kind to ("note.famd" in it.names) })
        }
    }

    /** The claim arrives from a device with an older version after the plan: the same, and the next run says so again. */
    @Test
    fun aClaimThatArrivesDuringTheRunWaitsToo() {
        val disk = shared(records.getValue("pdfLayout"))
        disk.write("A.md", "# First\n".encodeToByteArray())
        val typedOver = famd(named, layout = true)
        var arrived = false
        convert(disk) { if (!arrived) { arrived = true; disk.write("X.md", named.encodeToByteArray()); disk.write("X.famd", typedOver) } }
        assertTrue(arrived)
        repeat(2) {
            assertEquals(listOf("A.fanote", "X.famd", "X.md", "X.pdf"), disk.names())
            assertContentEquals(typedOver, disk.read("X.famd"))
            assertEquals(setOf("X.md", "X.pdf"), convert(disk).failed.map { it.first }.toSet())
        }
    }
}
