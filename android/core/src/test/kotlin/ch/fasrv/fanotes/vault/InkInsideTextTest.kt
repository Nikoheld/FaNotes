package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.famd.stripFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

private const val NOW = "2026-12-01T08:00:00.000Z"
private const val BOM = "\uFEFF"

/** An old `X.md` with a drawing in the text file itself and an `X.famd` with other ink beside it: no write of the text takes the drawing out. */
class InkInsideTextTest {
    private class FaultyVault(private val inner: VaultIo) : VaultIo by inner {
        var unreadable: String? = null
        var failsWrite: String? = null
        override fun read(path: String): ByteArray? = if (path == unreadable) null else inner.read(path)
        override fun write(path: String, bytes: ByteArray) {
            if (path == failsWrite) throw java.io.IOException("killed before $path")
            inner.write(path, bytes)
        }
    }

    private val io = FaultyVault(DirectoryVault(Files.createTempDirectory("ink-inside")))
    private val store = NoteStore(io, deviceName = { "Tab" })

    private fun drawn(document: InkDocument, at: Double): InkDocument {
        val session = InkSession(document)
        session.beginStroke()
        session.addSample(StrokePoint(at, 0.3, 1.0, 0.8, 1.0, 2.0, "pen"))
        session.addSample(StrokePoint(at + 0.1, 0.35, 20.0, 0.4, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#2457d6"), NOW)
        return session.document
    }

    private fun payload(vararg at: Double): JsonValue.Obj {
        val document = at.fold(newInkDocument("X", "dots", NOW)) { page, x -> drawn(page, x) }
        return emptyFamdPayload(NOW).also { it.put("ink", document.toJson()) }
    }

    private fun block(encoding: String, vararg at: Double) = serializeFamd("", payload(*at), encoding)
    private val v1 = block("v1", 0.1)
    private val v2 = block("v2", 0.1)
    private val statsOnly = serializeFamd("", emptyFamdPayload(NOW).also {
        it.put("pageStats", JsonValue.Obj().also { stats -> stats.put("opens", jsonNumber(3.0)) })
    }, "v2")
    private val legacyJson = """{"schema":"fanotes-famd-v1","updatedAt":"$NOW","ink":null,"worksheets":[]}""" + "\n"

    /** What reading cuts off the end of [file]. */
    private fun tailOf(file: String) = file.substring(stripFamdPayload(file).length)

    private fun put(md: String, path: String = "X.md", strokes: DoubleArray = doubleArrayOf(0.6)) {
        io.write(path, md.encodeToByteArray())
        io.write(path.substringBeforeLast('.') + ".famd", serializeFamd(stripFamdPayload(md.removePrefix(BOM)).replace("\r\n", "\n"), payload(*strokes), "v2").encodeToByteArray())
    }

    private fun text(path: String = "X.md") = io.read(path)!!.decodeToString()
    private fun inkOf(path: String = "X.famd") = parseFamd(text(path)).payload!!.obj("ink")!!.array("strokes")!!.items.size
    private fun count(file: String, part: String) = file.windowed(part.length).count { it == part }

    @Test
    fun typingDrawingTickingAndSavingTwiceLeaveTheBlock() {
        for (block in listOf(v1, v2)) {
            val file = "# X\n\n- [ ] Aufgabe\n\n$block"
            put(file)
            var note = store.readNote("X.md")
            assertEquals("# X\n\n- [ ] Aufgabe", note.markdown)
            note = store.save(note, note.document, note.markdown + "\n\nGetippt", guardDisk = true)
            assertTrue(text().endsWith("Getippt\n<!-- fanotes-ink:${note.inkId} -->" + tailOf(file)), text())
            note = store.save(note, drawn(note.document, 0.4), note.markdown, guardDisk = true)
            note = store.save(note, note.document, note.markdown.replace("[ ]", "[x]"), guardDisk = true)
            val saved = text()
            note = store.save(note, note.document, note.markdown, guardDisk = true)
            assertEquals(saved, text(), "nothing grows")
            assertTrue(saved.startsWith("# X\n\n- [x] Aufgabe\n\nGetippt\n"))
            assertTrue(saved.endsWith(tailOf(file)))
            assertEquals(1, count(saved, block.trim()))
            assertEquals(2, inkOf())
            // Shown: the text without the block, and the ink of X.famd.
            val read = store.readNote("X.md")
            assertFalse(read.markdown.contains("fanotes-famd"))
            assertEquals(note.markdown.trimEnd(), read.markdown)
            assertEquals(2, read.document.strokes.size)
            assertFalse(text("X.famd").substringBefore("<!-- fanotes-famd").contains("fanotes-famd"))
            assertEquals(read.diskStamp, note.diskStamp, "the note's own save is no change from outside")
            assertFalse(io.walkFiles().any { "Konflikt" in it.path })
        }
    }

    @Test
    fun everyKindOfBlockStaysByteForByte() {
        val newer = "<!-- fanotes-famd:v2 chars=40 crc=00000000 enc=9 -->\n{\"schema\":\"fanotes-famd-v9\",\"x\":1}\n"
        val kinds = linkedMapOf(
            "v1" to "# X\n\n$v1",
            "v2" to "# X\n\n$v2",
            "statistics" to "# X\n\n$statsOnly",
            "damaged" to "# X\n\n" + v2.replace("\"schema\"", "\"schemb\""),
            "cut off" to "# X\n\n" + v2.take(v2.length / 2),
            "cut in the header" to "# X\n\n<!-- fanotes-famd:v2 chars=12",
            "newer" to "# X\n\n$newer",
            "mid-line" to "# X\n\nText.$v2",
            "legacy JSON" to "# X\n\n$legacyJson",
            "legacy JSON and block" to "# X\n\n$legacyJson\n$v2",
            "two blocks" to "# X\n\n$v1\n$v2",
            "text after it" to "# X\n\n${v2}Von aussen angehängt\nZweite Zeile\n",
            "no last line break" to "# X\n\n${v2.trimEnd()}",
            "blank lines after it" to "# X\n\n\n\n$v2\n\n",
        )
        for ((kind, file) in kinds) {
            val tail = tailOf(file)
            assertTrue(tail.contains("fanotes-famd"), kind)
            put(file)
            var note = store.readNote("X.md")
            repeat(2) { round ->
                note = store.save(note, note.document, note.markdown + "\nZeile $round", guardDisk = true)
                assertTrue(text().endsWith(tail), "$kind, save $round: ${text()}")
                assertEquals(1, count(text(), tail.trim()), kind)
            }
        }
        // Two blocks: the first one, which reading shows as text, is still there once as well.
        put("# X\n\n$v1\n$v2")
        val note = store.readNote("X.md")
        store.save(note, note.document, note.markdown, guardDisk = true)
        assertEquals(1, count(text(), v1.trim()))
        assertEquals(1, count(text(), v2.trim()))
    }

    @Test
    fun bytesThatAreNoTextStayAsTheyAre() {
        val broken = byteArrayOf(0xC3.toByte(), 0x28, 0xE2.toByte(), 0x82.toByte())
        val cut = v2.encodeToByteArray().let { it.copyOf(it.size / 2) } + broken
        for (front in listOf("# X".encodeToByteArray(), "# X ".encodeToByteArray() + broken)) {
            put("# X\n")
            val tail = "\n\n".encodeToByteArray() + cut
            io.write("X.md", front + tail)
            val note = store.readNote("X.md")
            store.save(note, note.document, "Neu", guardDisk = true)
            val saved = io.read("X.md")!!
            assertContentEquals(tail, saved.copyOfRange(saved.size - tail.size, saved.size))
            assertTrue(saved.decodeToString().startsWith("Neu\n<!-- fanotes-ink:"))
        }
    }

    @Test
    fun lineBreaksAndAByteOrderMarkStay() {
        val file = "$BOM# X\r\nZeile\r\n\r\n$v2"
        put(file)
        var note = store.readNote("X.md")
        note = store.save(note, note.document, note.markdown + "\nNeu", guardDisk = true)
        assertEquals("$BOM# X\r\nZeile\r\nNeu\r\n<!-- fanotes-ink:${note.inkId} -->" + tailOf(file), text())
        // One line of text and the breaks of the block itself must not turn the file into LF.
        put("# X\r\n$v1\n")
        note = store.readNote("X.md")
        note = store.save(note, note.document, note.markdown + "\nNeu", guardDisk = true)
        assertEquals("# X\r\nNeu\r\n<!-- fanotes-ink:${note.inkId} -->\r\n$v1\n", text())
    }

    /** The block begins the file: typed text goes before it, on lines of its own. */
    @Test
    fun aFileThatIsOnlyTheBlockGetsItsTextInFront() {
        for (block in listOf(v1, v2, legacyJson)) for (front in listOf("", BOM)) {
            // Behind a byte order mark the old JSON was never a block: it is shown as text.
            if (block == legacyJson && front == BOM) continue
            put(front + block)
            var note = store.readNote("X.md")
            assertEquals("", note.markdown)
            repeat(2) {
                note = store.save(note, note.document, note.markdown.ifEmpty { "Getippt" }, guardDisk = true)
                assertTrue(text().startsWith("${front}Getippt\n") || it == 1, text())
                assertTrue(text().endsWith("\n$block"), text())
                assertEquals(1, count(text(), block.trim()))
                assertEquals(note.markdown.trimEnd(), store.readNote("X.md").markdown.removePrefix(BOM))
            }
        }
    }

    @Test
    fun aBlockInTheTextHandedOverIsNotWrittenTwice() {
        val file = "# X\n\n$v2"
        for (handed in listOf(file, "# X\n\n$v1", "# X\n\n" + block("v2", 0.2, 0.3))) {
            put(file)
            val note = store.readNote("X.md")
            store.save(note, note.document, handed, guardDisk = true)
            assertEquals(file, text())
            assertEquals("# X", store.readNote("X.md").markdown)
        }
    }

    @Test
    fun aBlockChangedOnDiskMeanwhileIsTheOneThatStays() {
        val newer = "# X\n\n" + block("v2", 0.1, 0.2)
        put("# X\n\n$v2")
        val note = store.readNote("X.md")
        io.write("X.md", newer.encodeToByteArray())
        val conflict = assertFailsWith<NoteChangedOnDiskException> { store.save(note, note.document, "# X\n\nHier", guardDisk = true) }
        assertEquals(newer, text())
        assertTrue(text(conflict.conflictPath).contains("Hier"))
        assertFalse(text(conflict.conflictPath).contains("fanotes-famd"))
        store.save(note, note.document, "# X\n\nHier")
        assertTrue(text().startsWith("# X\n\nHier\n"))
        assertTrue(text().endsWith(tailOf(newer)))
    }

    @Test
    fun handwritingThatCannotBeReadNowStillCounts() {
        val file = "# X\n\n$v2"
        put(file)
        val note = store.readNote("X.md")
        io.unreadable = "X.famd"
        assertFailsWith<NoteChangedOnDiskException> { store.save(note, note.document, "# X\n\nNeu", guardDisk = true) }
        assertEquals(file, text())
        store.save(note, note.document, "# X\n\nNeu")
        assertTrue(text().startsWith("# X\n\nNeu\n"))
        assertTrue(text().endsWith(tailOf(file)))
        // The text file itself cannot be read: what is in it is not known, so it is not replaced.
        put(file)
        io.unreadable = null
        val again = store.readNote("X.md")
        io.unreadable = "X.md"
        assertFailsWith<java.io.IOException> { store.save(again, again.document, "# X\n\nNeu") }
        io.unreadable = null
        assertEquals(file, text())
    }

    @Test
    fun withoutAnInkFileTheInkMovesIntoOneBeforeTheTextIsShortened() {
        val file = "# X\n\n$v2"
        io.write("X.md", file.encodeToByteArray())
        val note = store.readNote("X.md")
        assertEquals(1, note.document.strokes.size)
        io.failsWrite = "X.famd"
        assertFailsWith<java.io.IOException> { store.save(note, note.document, "# X\n\nNeu", guardDisk = true) }
        assertEquals(file, text())
        assertNull(io.read("X.famd"))
        // Killed between the two writes: both have the ink.
        io.failsWrite = "X.md"
        assertFailsWith<java.io.IOException> { store.save(note, note.document, "# X\n\nNeu", guardDisk = true) }
        io.failsWrite = null
        assertEquals(file, text())
        assertEquals(1, inkOf())
        val after = store.readNote("X.md")
        store.save(after, after.document, "# X\n\nDanach", guardDisk = true)
        assertTrue(text().startsWith("# X\n\nDanach\n"))
        assertTrue(text().endsWith(tailOf(file)))
        // Not killed: as before, the block goes once X.famd has it.
        io.delete("X.famd")
        io.write("X.md", file.encodeToByteArray())
        val whole = store.readNote("X.md")
        store.save(whole, whole.document, "# X\n\nNeu", guardDisk = true)
        assertEquals("# X\n\nNeu\n<!-- fanotes-ink:${whole.inkId} -->\n", text())
        assertEquals(1, inkOf())
    }

    @Test
    fun renamingMovingAndDuplicatingKeepTheBlock() {
        val file = "# X\n\n<!-- fanotes-ink:alt-1 -->\n\n$v2"
        put(file)
        io.mkdir("Ordner")
        val moved = store.moveEntry(store.rename("X.md", "Y"), "Ordner")
        assertEquals(file, text(moved))
        val copy = store.duplicateNote(moved)
        assertEquals(file, text(moved))
        assertTrue(text(copy).endsWith(tailOf(file)), text(copy))
        assertEquals(1, count(text(copy), v2.trim()))
        assertFalse(text(copy).contains("alt-1"))
        val note = store.readNote(copy)
        store.save(note, note.document, note.markdown + "\nNeu", guardDisk = true)
        assertTrue(text(copy).endsWith(tailOf(file)))
        assertEquals(1, inkOf(copy.replace(".md", ".famd")))
    }

    @Test
    fun choosingAVersionOfAConflictKeepsTheBlock() {
        val file = "# X\n\nDort\n\n$v2"
        val copy = "X (Konflikt Tab 2026-11-22 10-00).md"
        put(file)
        io.write(copy, "# X\n\nHier\n".encodeToByteArray())
        resolveConflictFiles(io, "X.md", copy, "local") {}
        assertEquals("# X\n\nHier" + tailOf(file), text())
        put(file)
        io.write(copy, "# X\n\nHier\n".encodeToByteArray())
        resolveConflictFiles(io, "X.md", copy, "both") {}
        assertEquals("# X\n\nDort\n\nHier" + tailOf(file), text())
        // The version from here has a drawing of its own in the file: one file cannot have both, so nothing is thrown away.
        val other = "# X\n\nHier\n\n" + block("v2", 0.2, 0.3)
        put(file)
        io.write(copy, other.encodeToByteArray())
        assertFailsWith<IllegalStateException> { resolveConflictFiles(io, "X.md", copy, "both") {} }
        assertEquals(file, text())
        assertEquals(other, text(copy))
        resolveConflictFiles(io, "X.md", copy, "local") {}
        assertEquals(other, text())
    }

    /** The app hands over the whole file with the list changed in it. */
    @Test
    fun aTaskTickedInTheTaskListKeepsTheBlock() {
        val task = HomeworkTask(id = "t1", title = "Lesen", createdAt = NOW, updatedAt = NOW)
        val file = serializeHomeworkMarkdown(HomeworkDocument(listOf(task))).trimEnd() + "\n\n$v2"
        for (archived in listOf(false, true)) {
            put(file, "Hausaufgaben.md")
            val list = parseHomeworkMarkdown(text("Hausaufgaben.md"))
            val next = serializeHomeworkMarkdown(list.copy(tasks = list.tasks.map { it.copy(done = true) }))
            if (archived) writeManagedNoteText(io, "Hausaufgaben.md", next, FanoteTestVault.generator, NOW, writable = true)
            else store.readNote("Hausaufgaben.md").let { store.save(it, it.document, next) }
            assertTrue(parseHomeworkMarkdown(text("Hausaufgaben.md")).tasks.single().done)
            assertTrue(text("Hausaufgaben.md").endsWith(tailOf(file)))
            assertEquals(1, count(text("Hausaufgaben.md"), v2.trim()))
        }
    }

    @Test
    fun theWorkingCopyOfAnArchiveKeepsItToo() {
        val file = "# X\n\n$v2"
        val written = writeFanote(FanoteWriteInput(
            kind = FanoteKind.MARKDOWN.id, title = "X", created = NOW, modified = NOW, generator = FanoteTestVault.generator,
            entries = mapOf(
                ENTRY_NOTE_MD to file.encodeToByteArray(),
                ENTRY_NOTE_FAMD to serializeFamd("# X", payload(0.6), "v2").encodeToByteArray(),
                ENTRY_PREVIEW_PDF to placeholderPreviewPdf(),
            ),
            preview = FanotePreviewInput.Source("0".repeat(64)),
        ))
        io.write("X.fanote", written.bytes)
        var clock = 1_765_000_000_000L
        val workspace = FanoteWorkspace(io, Files.createTempDirectory("ink-inside-work").toFile(),
            FanoteWorkspaceOptions(generator = FanoteTestVault.generator, deviceName = { "Tab" }, writable = { true }, now = { clock }))
        val archives = NoteStore(io, deviceName = { "Tab" }, fanote = workspace)
        var note = archives.readNote("X.fanote")
        repeat(2) { note = archives.save(note, drawn(note.document, 0.2 + it * 0.1), note.markdown + "\nNeu $it", guardDisk = true) }
        clock += 60_000
        workspace.pack("X.fanote", force = true)
        val archive = openFanote(io.read("X.fanote")!!)
        val md = archive.read(ENTRY_NOTE_MD).decodeToString()
        assertTrue(md.startsWith("# X\n") && md.contains("Neu 1"), md)
        assertTrue(md.endsWith(tailOf(file)), md)
        assertEquals(1, count(md, v2.trim()))
        assertEquals(3, parseFamd(archive.read(ENTRY_NOTE_FAMD).decodeToString()).payload!!.obj("ink")!!.array("strokes")!!.items.size)
    }

    @Test
    fun notesWithoutABlockAreWrittenAsBefore() {
        put("# X\r\nZeile\r\n")
        var note = store.readNote("X.md")
        note = store.save(note, note.document, note.markdown + "\nDie Zeile fanotes-famd: ist nur Text\n\n", guardDisk = true)
        assertEquals("# X\r\nZeile\r\nDie Zeile fanotes-famd: ist nur Text\r\n\r\n<!-- fanotes-ink:${note.inkId} -->\r\n", text())
        note = store.save(note, note.document, note.markdown, guardDisk = true)
        assertEquals("# X\r\nZeile\r\nDie Zeile fanotes-famd: ist nur Text\r\n\r\n<!-- fanotes-ink:${note.inkId} -->\r\n", text())
        io.write("Plain.md", "# P\n".encodeToByteArray())
        val plain = store.readNote("Plain.md")
        store.save(plain, plain.document, "# P\n\nNeu\n", guardDisk = true)
        assertEquals("# P\n\nNeu\n\n", text("Plain.md"))
    }
}
