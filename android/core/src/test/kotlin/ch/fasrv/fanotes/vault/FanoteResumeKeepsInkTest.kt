package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.RandomAccessFile
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * A conversion that is killed goes on later, and meanwhile the notes are written in. Whatever step the kill came after,
 * no stroke, box or text is lost, and nothing drawn in a note ends up in the PDF of its name. Made-up data only.
 */
class FanoteResumeKeepsInkTest {
    private val now = "2026-12-28T08:00:00.000Z"

    /** An Error, so that nothing in the conversion takes it for a failure of one note. */
    private class Killed : Error()

    private var refusals = 0
    private val NOTE_STROKE_COLOR = "#c62f4a"
    private val PDF_STROKE_COLOR = "#2f6ac6"

    /** Dies right after the [killAfter]th change to the vault. */
    private class Dying(private val inner: VaultIo, private val killAfter: Int) : VaultIo by inner {
        var changes = 0
        private fun <T> done(result: T): T {
            if (++changes == killAfter) throw Killed()
            return result
        }
        override fun write(path: String, bytes: ByteArray) = done(inner.write(path, bytes))
        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = done(inner.writeVerified(path, open, size, sha256))
        override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = done(inner.createVerified(path, open, size, sha256))
        override fun delete(path: String) = done(inner.delete(path))
    }

    /** [layout]: drawn on the PDF, as the record of its page layout says (11.3); without it the file beside both is unclear. */
    private fun famd(text: String, stroke: String, box: String? = null, layout: Boolean = false): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson(
            """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"${if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""},
              "strokes":[{"id":"$stroke","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}""",
        )
        if (box != null) payload.fields["textFields"] = parseJson("""[{"id":"$box","page":1,"x":0.5,"y":0.5,"width":0.3,"fontSize":16,"text":"box"}]""")
        return serializeFamd(text, payload).encodeToByteArray()
    }

    private val typed = "# Made-up text\n"
    private val drawn = "# Made-up text\n<!-- fanotes-ink:ink-n -->\n"
    private val pdf = FanoteTestVault.pdfBytes

    private enum class Setup(val hasPdf: Boolean) {
        /** A typed note and an annotated PDF of its name: the drawing is the PDF's. */
        TYPED_AND_PDF(true),
        /** A note with its own drawing, and a PDF of its name. */
        DRAWN_AND_PDF(true),
        DRAWN_ALONE(false),
        TYPED_ALONE(false),
        PDF_ALONE(true),
    }

    private fun files(setup: Setup): Map<String, ByteArray> = when (setup) {
        Setup.TYPED_AND_PDF -> mapOf("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "sPdf", "bPdf", layout = true))
        Setup.DRAWN_AND_PDF -> mapOf("X.md" to drawn.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd(drawn, "sNote", "bNote"))
        Setup.DRAWN_ALONE -> mapOf("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "sNote", "bNote"))
        Setup.TYPED_ALONE -> mapOf("X.md" to typed.encodeToByteArray())
        Setup.PDF_ALONE -> mapOf("X.pdf" to pdf, "X.famd" to famd("", "sPdf", "bPdf", layout = true))
    }

    /** What is written after the kill and before the conversion goes on. */
    private enum class Writer { NOTHING, NOTE_STROKE, TYPED_TEXT, FAMD_BY_SYNC, FAMD_OF_THE_NOTE_OVER_IT, PDF_STROKE }

    /** Whose list and backup the next run finds: its own, that of an older version, or none (another device took over). */
    private enum class Left { BY_THIS_VERSION, BY_AN_OLDER_VERSION, BY_ANOTHER_DEVICE }

    private class Vault(val root: Path, val work: java.io.File) {
        val io = DirectoryVault(root)
    }

    private fun vault(files: Map<String, ByteArray>): Vault {
        val root = Files.createTempDirectory("resume")
        files.forEach { (name, bytes) -> Files.write(root.resolve(name), bytes) }
        return Vault(root, Files.createTempDirectory("resume-work").toFile())
    }

    private fun Vault.drop() {
        root.toFile().deleteRecursively()
        work.deleteRecursively()
    }

    private fun Vault.migration(io: VaultIo = this.io) = FanoteMigration(io, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0)

    /** Runs the conversion until it dies after [killAfter] changes; false when it got to its end first. */
    private fun Vault.runUntil(killAfter: Int): Boolean = try {
        migration(Dying(io, killAfter)).run()
        false
    } catch (_: Killed) {
        true
    }

    private fun Vault.leftBy(left: Left) {
        val journal = root.resolve(FANOTE_MIGRATION_JOURNAL)
        if (left == Left.BY_AN_OLDER_VERSION && Files.exists(journal)) {
            Files.writeString(journal, Files.readString(journal).replace(",\"famdLast\":true", ""))
            assertFalse("famdLast" in Files.readString(journal))
        }
        // Neither the list nor the backup is synced.
        if (left == Left.BY_ANOTHER_DEVICE) {
            Files.deleteIfExists(journal)
            root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().deleteRecursively()
        }
    }

    /** [replaced]: a file was written over another one of its name, as a sync does: the old bytes are no longer in the vault. */
    private class Written(
        val noteIds: Set<String> = emptySet(),
        val pdfIds: Set<String> = emptySet(),
        val text: String? = null,
        val replaced: Boolean = false,
        /** The app wrote the text into the .famd, which makes the drawing there the note's (11.6). */
        val claimed: Boolean = false,
    )

    /** A stroke drawn in the app has no id in the file: it is known by its colour. */
    private fun Vault.draw(path: String): Set<String> {
        val color = if (path.endsWith(".pdf")) PDF_STROKE_COLOR else NOTE_STROKE_COLOR
        val store = NoteStore(io, deviceName = { "T" })
        val note = store.readNote(path)
        val document = if (path.endsWith(".pdf")) preparePdfInkEdit(note.document, note.payload, listOf(PdfRenderedPage(595.0, 842.0))).document else note.document
        val session = InkSession(document).apply { if (path.endsWith(".pdf")) fixedSheet = true }
        session.beginStroke()
        session.addSample(StrokePoint(0.4, 0.4, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.45, 0.42, 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = color), now)
        store.save(note, session.document, note.markdown, now, guardDisk = true)
        return setOf(color)
    }

    /** A stroke as the app draws it; nothing while the app takes the note's handwriting for not yet arrived. */
    private fun Vault.drawIfLetIn(path: String): Set<String> = try {
        draw(path)
    } catch (refused: IllegalStateException) {
        if ("has not reached this device" !in refused.message.orEmpty()) throw refused
        refusals += 1
        emptySet()
    }

    private fun Vault.write(writer: Writer): Written = when (writer) {
        Writer.NOTHING -> Written()
        // The app writes into the note while it is there; afterwards a device with an older app sends one of the name.
        Writer.NOTE_STROKE -> if (io.exists("X.md")) Written(noteIds = drawIfLetIn("X.md")) else {
            val text = "# Again\n<!-- fanotes-ink:ink-new -->\n"
            io.write("X.md", text.encodeToByteArray())
            io.write("X.famd", famd(text, "sNew"))
            Written(noteIds = setOf("sNew"), replaced = true)
        }
        Writer.TYPED_TEXT -> {
            val before = io.read("X.famd")?.decodeToString()
            if (io.exists("X.md")) {
                val store = NoteStore(io, deviceName = { "T" })
                val note = store.readNote("X.md")
                try {
                    store.save(note, note.document, note.markdown + "TYPED-LATER\n", now, guardDisk = true)
                } catch (refused: IllegalStateException) {
                    if ("has not reached this device" !in refused.message.orEmpty()) throw refused
                    // Then another program adds the text.
                    refusals += 1
                    io.write("X.md", io.read("X.md")!! + "TYPED-LATER\n".encodeToByteArray())
                }
            } else io.write("X.md", "TYPED-LATER\n".encodeToByteArray())
            Written(text = "TYPED-LATER", claimed = io.read("X.famd")?.decodeToString() != before)
        }
        Writer.FAMD_BY_SYNC -> {
            io.write("X.famd", famd("<!-- fanotes-ink:ink-sync -->\n", "sSync", "bSync"))
            Written(replaced = true)
        }
        // An app that takes the file for the note's own.
        Writer.FAMD_OF_THE_NOTE_OVER_IT -> if (io.exists("X.md") && io.exists("X.famd")) {
            val text = io.read("X.md")!!.decodeToString()
            io.write("X.famd", famd(text, "sOver"))
            Written(noteIds = setOf("sOver"), replaced = true)
        } else Written()
        Writer.PDF_STROKE -> if (io.exists("X.pdf")) Written(pdfIds = drawIfLetIn("X.pdf")) else Written()
    }

    /** The ids of the made-up strokes and boxes in a `.famd`, and the colours of those drawn in the app. */
    private fun ids(text: String): Set<String> {
        val found = HashSet<String>()
        fun walk(node: JsonValue) {
            when (node) {
                is JsonValue.Obj -> for ((key, value) in node.fields) {
                    if (value is JsonValue.Str && (key == "id" && value.value.first() in "sb" || value.value == NOTE_STROKE_COLOR || value.value == PDF_STROKE_COLOR)) found.add(value.value)
                    walk(value)
                }
                is JsonValue.Arr -> node.items.forEach(::walk)
                else -> {}
            }
        }
        runCatching { parseFamd(text).payload }.getOrNull()?.let(::walk)
        return found
    }

    /** One file of the vault or the backup: its drawn and placed things, its text, and what kind of note it is. */
    private class Held(val path: String, val ids: Set<String>, val text: String, val kind: FanoteKind?)

    private fun Vault.held(): List<Held> = io.walkFiles().map { it.path }.filterNot { "/.removing/" in it || it == FANOTE_MIGRATION_JOURNAL }.mapNotNull { path ->
        when {
            path.endsWith(".fanote") -> openVaultFanote(io, path)!!.use { archive ->
                val parts = listOf(ENTRY_NOTE_MD, ENTRY_NOTE_FAMD, ENTRY_SIDE_PAGES).filter { it in archive.names }.map { archive.read(it).decodeToString() }
                Held(path, parts.flatMap { ids(it) }.toSet(), parts.joinToString("\n"), archive.kind)
            }
            path.endsWith(".md") || path.endsWith(".famd") -> io.read(path)!!.decodeToString().let { Held(path, ids(it), it, null) }
            else -> null
        }
    }

    private fun List<Held>.visible() = filterNot { it.path.startsWith(".fanotes/") }

    /** [pdfThere]: the PDF's own files were there when [written] was written. */
    private fun check(vault: Vault, setup: Setup, writer: Writer, left: Left, after: List<Held>, written: Written, pdfThere: Boolean, message: String) {
        val end = vault.held()
        val visible = end.visible().flatMap { it.ids }.toSet()
        val anywhere = end.flatMap { it.ids }.toSet()
        val missing = after.flatMap { it.ids }.toSet() - anywhere
        assertTrue(missing.isEmpty(), "$message: lost $missing")
        // What lay in a file of the vault after the writing, and what was written, is still in the vault itself.
        val loose = after.visible().filter { it.kind == null }.flatMap { it.ids }.toSet() + written.noteIds + written.pdfIds
        assertTrue(visible.containsAll(loose), "$message: only in the backup ${loose - visible}")
        // Only a file written over another one takes something out of the vault (into the backup).
        if (!written.replaced) {
            val before = after.visible().flatMap { it.ids }.toSet()
            assertTrue(visible.containsAll(before), "$message: left the vault ${before - visible}")
        }
        written.text?.let { wanted -> assertTrue(end.visible().any { wanted in it.text }, "$message: the typed text is gone") }
        if (setup != Setup.PDF_ALONE) assertTrue(end.any { "Made-up text" in it.text }, "$message: the first text is gone")
        if (!setup.hasPdf) return
        val ofTheNote = written.noteIds + setOf("sNote", "bNote")
        val pdfs = end.visible().filter { it.kind == FanoteKind.PDF }
        for (note in pdfs) assertTrue(note.ids.none { it in ofTheNote }, "$message: ${note.path} holds the note's ${note.ids.intersect(ofTheNote)}")
        val others = end.visible().filter { it.kind == FanoteKind.MARKDOWN }
        for (note in others) assertTrue(note.ids.none { it in written.pdfIds }, "$message: ${note.path} holds the PDF's ${note.ids.intersect(written.pdfIds)}")
        // The PDF's first drawing: with the PDF, when an archive or the backup had it before the writing. It is in no other
        // note, unless the app itself wrote it into the note's file.
        if (setup == Setup.DRAWN_AND_PDF) return
        if (writer != Writer.NOTE_STROKE && !written.claimed) for (note in others) assertTrue("sPdf" !in note.ids, "$message: ${note.path} holds the PDF's first drawing")
        val kept = after.any { "sPdf" in it.ids && (it.kind == FanoteKind.PDF || left != Left.BY_ANOTHER_DEVICE && it.path.startsWith(FANOTE_LEGACY_BACKUP_DIR)) }
        val besideItsPdf = vault.io.exists("X.pdf") && vault.io.exists("X.famd") && "sPdf" in ids(vault.io.read("X.famd")!!.decodeToString())
        // Another drawing written over the PDF's while the PDF is there is an edit of it, as on any day.
        if (kept && !(written.replaced && pdfThere)) assertTrue(besideItsPdf || pdfs.any { "sPdf" in it.ids }, "$message: the PDF's drawing is not with the PDF")
    }

    private fun Vault.finish(message: String) {
        var report = migration().run()
        repeat(2) { report = migration().run() }
        assertTrue(report.finished, "$message: ${report.failed}")
    }

    /** Every kill point of the whole conversion of [setup], with [writer] in between; returns how many points there were. */
    private fun everyKill(setup: Setup, writer: Writer, left: Left, twice: Boolean): Int {
        var first = 1
        while (true) {
            var second = if (twice) 1 else 0
            var killedOnce = false
            var again = true
            while (again) {
                val vault = vault(files(setup))
                try {
                    if (!vault.runUntil(first)) break
                    killedOnce = true
                    vault.leftBy(left)
                    val message = "$setup $writer $left kill after $first" + if (twice) " and $second" else ""
                    val pdfThere = vault.io.exists("X.pdf")
                    val written = vault.write(writer)
                    val after = vault.held()
                    again = twice && vault.runUntil(second++)
                    vault.finish(message)
                    check(vault, setup, writer, left, after, written, pdfThere, message)
                } finally {
                    vault.drop()
                }
            }
            if (!killedOnce) return first - 1
            first += 1
        }
    }

    private fun sweep(writer: Writer, twice: Boolean = false) {
        for (setup in Setup.entries) for (left in Left.entries) {
            // Beside a note with its own drawing, today's app writes a stroke on the PDF into the note's file.
            if (writer == Writer.PDF_STROKE && setup == Setup.DRAWN_AND_PDF) continue
            val points = everyKill(setup, writer, left, twice)
            assertTrue(points >= 5, "$setup: only $points kill points")
        }
    }

    @Test fun killedAtEveryStepWithNothingInBetween() = sweep(Writer.NOTHING)
    @Test fun killedAtEveryStepThenAStrokeInTheNote() = sweep(Writer.NOTE_STROKE)
    @Test fun killedAtEveryStepThenNewTypedText() = sweep(Writer.TYPED_TEXT)
    @Test fun killedAtEveryStepThenANewFamdArrivesBySync() = sweep(Writer.FAMD_BY_SYNC)
    @Test fun killedAtEveryStepThenTheNotesFamdIsWrittenOverIt() = sweep(Writer.FAMD_OF_THE_NOTE_OVER_IT)
    @Test fun killedAtEveryStepThenAStrokeOnThePdf() = sweep(Writer.PDF_STROKE)
    @Test fun killedTwice() = sweep(Writer.NOTHING, twice = true)
    @Test fun killedTwiceAroundAStrokeInTheNote() = sweep(Writer.NOTE_STROKE, twice = true)
    @Test fun killedTwiceAroundANewFamdBySync() = sweep(Writer.FAMD_BY_SYNC, twice = true)

    /**
     * What an older version leaves: it took a PDF's `.famd` first, then the PDF; this one and the desktop take the note
     * first. Killed after the archive was checked, then the first [gone] files removed in either order.
     */
    @Test
    fun theHalfWayStatesOfBothOrdersAreResumedSafely() {
        var states = 0
        for (setup in Setup.entries) for (writer in Writer.entries) for (famdFirst in listOf(false, true)) for (left in Left.entries) {
            if (writer == Writer.PDF_STROKE && setup == Setup.DRAWN_AND_PDF) continue
            // Only an older version takes the .famd first, and its list does not say famdLast.
            if (famdFirst && left != Left.BY_AN_OLDER_VERSION) continue
            for (gone in 0..2) {
                val vault = vault(files(setup))
                try {
                    var moved = emptyList<String>()
                    var main = ""
                    val migration = vault.migration()
                    migration.checkpoint = { if (it.state == MigrationItemState.VERIFIED) { moved = it.moved; main = it.main; throw Killed() } }
                    runCatching { migration.run() }.exceptionOrNull().let { assertTrue(it is Killed, "$setup: $it") }
                    val order = moved.sortedBy { (if (it.endsWith(".famd")) 0 else 1) * if (famdFirst) 1 else -1 }
                    if (gone > order.size) continue
                    order.take(gone).forEach(vault.io::delete)
                    states++
                    vault.leftBy(left)
                    val message = "$setup $writer $left famdFirst=$famdFirst gone=${order.take(gone)} of $main"
                    val pdfThere = vault.io.exists("X.pdf")
                    val written = vault.write(writer)
                    val after = vault.held()
                    vault.finish(message)
                    check(vault, setup, writer, left, after, written, pdfThere, message)
                } finally {
                    vault.drop()
                }
            }
        }
        assertTrue(states > 150, "$states")
        println("half-way states: $states, saves the app refused: $refusals")
    }

    /** The note itself goes first and its `.famd` last, as on the desktop. */
    @Test
    fun theFamdGoesLast() {
        for (setup in listOf(Setup.TYPED_AND_PDF, Setup.DRAWN_AND_PDF, Setup.DRAWN_ALONE, Setup.PDF_ALONE)) {
            val vault = vault(files(setup))
            val gone = ArrayList<String>()
            val watching = object : VaultIo by vault.io { override fun delete(path: String) { gone += path; vault.io.delete(path) } }
            assertTrue(vault.migration(watching).run().finished)
            assertEquals("X.famd", gone.last { it.startsWith("X.") && gone.indexOf(it) <= gone.indexOf("X.famd") }, "$setup $gone")
            val owner = if (setup == Setup.TYPED_AND_PDF || setup == Setup.PDF_ALONE) "X.pdf" else "X.md"
            assertTrue(gone.indexOf(owner) < gone.indexOf("X.famd"), "$setup $gone")
            vault.drop()
        }
    }

    /** The desktop left this, or another device without the list: the PDF went, its drawing not yet. */
    @Test
    fun aDrawingThatAConvertedPdfHoldsIsNotGivenToTheTextOfItsName() {
        val vault = vault(files(Setup.TYPED_AND_PDF))
        vault.killBefore("X.famd")
        assertFalse(vault.io.exists("X.pdf"))
        vault.leftBy(Left.BY_ANOTHER_DEVICE)
        vault.finish("leftover")
        assertEquals(listOf("X.fanote" to setOf("sPdf", "bPdf")), vault.held().filter { "sPdf" in it.ids && !it.path.startsWith(".fanotes/") }.map { it.path to it.ids })
        assertFalse(vault.io.exists("X.famd"))
    }

    /** A note's drawing that is left the same way does not go to the PDF of its name. */
    @Test
    fun aDrawingThatAConvertedTextNoteHoldsIsNotGivenToThePdfOfItsName() {
        val vault = vault(files(Setup.DRAWN_AND_PDF))
        vault.killBefore("X.famd")
        assertFalse(vault.io.exists("X.md"))
        vault.leftBy(Left.BY_ANOTHER_DEVICE)
        vault.finish("leftover")
        assertTrue(vault.held().filter { it.kind == FanoteKind.PDF }.single().ids.isEmpty())
        assertFalse(vault.io.exists("X.famd"))
    }

    /** Written over after the backup and before the archive: the archive gets the PDF's own from the backup. */
    @Test
    fun thePdfKeepsItsDrawingFromTheBackupWhenItsFileIsWrittenOverBeforeTheArchive() {
        val vault = vault(files(Setup.TYPED_AND_PDF))
        val dying = object : VaultIo by vault.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return vault.io.createVerified(path, open, size, sha256)
            }
        }
        runCatching { vault.migration(dying).run() }
        vault.io.write("X.famd", famd(typed, "sOver"))
        vault.finish("over")
        assertEquals(setOf("sPdf", "bPdf"), vault.held().single { it.kind == FanoteKind.PDF }.ids)
        assertEquals(setOf("sOver"), vault.held().single { it.kind == FanoteKind.MARKDOWN }.ids)
    }

    @Test
    fun convertBackAfterwardsGivesBothNotesTheirDrawing() {
        val vault = vault(files(Setup.TYPED_AND_PDF))
        vault.killBefore("X.famd")
        vault.io.write("X.famd", famd(typed, "sOver"))
        vault.finish("revert")
        assertEquals(emptyList(), vault.migration().revert().failed)
        val famds = vault.io.walkFiles().map { it.path }.filter { it.endsWith(".famd") && !it.startsWith(".fanotes/") }
        for (path in famds) {
            val found = ids(vault.io.read(path)!!.decodeToString())
            val own = if ("sPdf" in found) ".pdf" else ".md"
            assertTrue(vault.io.exists(path.removeSuffix(".famd") + own), "$path beside its $own")
        }
        assertEquals(setOf("sPdf", "bPdf", "sOver"), famds.flatMap { ids(vault.io.read(it)!!.decodeToString()) }.toSet())
    }

    /** Dies right before [file] is deleted. */
    private fun Vault.killBefore(file: String) {
        val dying = object : VaultIo by io { override fun delete(path: String) { if (path == file) throw Killed(); io.delete(path) } }
        try {
            migration(dying).run()
            error("not killed before $file")
        } catch (_: Killed) {
        }
    }

    private fun Vault.archiveIds(path: String) = held().single { it.path == path }.ids

    /** The review's case: killed between the two deletes, then the note writes a drawing of its own. */
    @Test
    fun theNotesNewDrawingDoesNotGoIntoThePdfsArchive() {
        val vault = vault(files(Setup.TYPED_AND_PDF))
        vault.killBefore("X.famd")
        vault.io.write("X.md", drawn.encodeToByteArray())
        vault.io.write("X.famd", famd(drawn, "sNew"))
        vault.finish("note")
        assertEquals(setOf("sPdf", "bPdf"), vault.held().single { it.kind == FanoteKind.PDF }.ids)
        assertEquals(setOf("sNew"), vault.held().single { it.kind == FanoteKind.MARKDOWN }.ids)
    }

    /** An older version took the `.famd` first: the PDF is still there when a new drawing is made on it. */
    @Test
    fun aNewDrawingOnThePdfAfterAnOlderVersionTookTheOldOneKeepsBoth() {
        val vault = vault(files(Setup.PDF_ALONE))
        vault.killBefore("X.pdf")
        vault.leftBy(Left.BY_AN_OLDER_VERSION)
        vault.io.write("X.famd", famd("", "sNew"))
        vault.finish("pdf")
        assertEquals(setOf("sPdf", "bPdf"), vault.held().single { it.path == "X.fanote" }.ids)
        // The second note is the PDF with the new drawing, not a drawing without its page.
        assertEquals(setOf("sNew"), vault.held().single { it.path == "X (2).fanote" }.ids)
        assertEquals(FanoteKind.PDF, vault.held().single { it.path == "X (2).fanote" }.kind)
    }

    private fun Vault.backups(name: String) = root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().walkTopDown().filter { it.name == name }.map { it.toPath() }.toList()

    @Test
    fun aBackupIsNeverWrittenOverAndConvertBackFindsBothNotes() {
        val vault = vault(files(Setup.PDF_ALONE))
        val old = files(Setup.PDF_ALONE).getValue("X.famd")
        vault.killBefore("X.famd")
        val new = famd("", "sNew")
        vault.io.write("X.famd", new)
        vault.finish("backup")
        val kept = vault.backups("X.famd").map { Files.readAllBytes(it).decodeToString() }.toSet()
        assertEquals(setOf(old.decodeToString(), new.decodeToString()), kept)
        val report = vault.migration().revert()
        assertEquals(emptyList(), report.failed)
        val famds = vault.io.walkFiles().map { it.path }.filter { it.endsWith(".famd") && !it.startsWith(".fanotes/") }
        assertEquals(setOf("sPdf", "bPdf", "sNew"), famds.flatMap { ids(vault.io.read(it)!!.decodeToString()) }.toSet())
    }

    /** A note edited before its old files went is written anew: the earlier bytes keep their own backup. */
    @Test
    fun otherBytesUnderTheSameNameGetASecondName() {
        val vault = vault(files(Setup.TYPED_ALONE))
        var edited = false
        val migration = vault.migration()
        migration.checkpoint = { if (!edited && it.state == MigrationItemState.WRITTEN) { edited = true; vault.io.write("X.md", "# Made-up text\nmore\n".encodeToByteArray()) } }
        assertTrue(migration.run().finished)
        val backups = vault.backups("X.md")
        assertEquals(2, backups.size)
        assertEquals(setOf(typed, "# Made-up text\nmore\n"), backups.map(Files::readString).toSet())
        assertTrue(backups.any { "/.alt-2/" in it.toString() })
    }

    @Test
    fun aLaterWriteIntoTheOriginalLeavesTheBackupAlone() {
        val vault = vault(files(Setup.DRAWN_ALONE))
        vault.killBefore("X.md")
        val original = vault.root.resolve("X.famd")
        val backup = vault.backups("X.famd").single()
        val before = Files.readAllBytes(backup)
        assertFalse(Files.isSameFile(original, backup))
        // Into the same file, as a program that does not replace it would: a link would change the backup with it.
        RandomAccessFile(original.toFile(), "rw").use { it.write("other bytes".encodeToByteArray()) }
        assertContentEquals(before, Files.readAllBytes(backup))
    }

    /** The importer writes a note back into the vault: it takes no name whose side pages lie there, and no picture's. */
    @Test
    fun anImportedNoteWritesOverNoSidePagesAndNoPicture() {
        val id = FanoteTestVault.WORKSHEET_ID
        val source = vault(mapOf("X.pdf" to pdf))
        Files.createDirectories(source.root.resolve(".fanotes/pdf-side"))
        Files.createDirectories(source.root.resolve(".fanotes/worksheets"))
        Files.writeString(source.root.resolve(".fanotes/pdf-side/X.pdf.famd"), "<!-- imported side -->\n")
        source.migration().run()
        val archive = source.io.read("X.fanote")!!
        val target = vault(emptyMap())
        Files.createDirectories(target.root.resolve(".fanotes/pdf-side"))
        Files.writeString(target.root.resolve(".fanotes/pdf-side/X.pdf.famd"), "<!-- left here -->\n")
        val path = NoteStore(target.io).importFanote("", "X.fanote", archive, asArchive = false)
        assertEquals("X 2.pdf", path)
        assertEquals("<!-- left here -->\n", target.io.read(".fanotes/pdf-side/X.pdf.famd")!!.decodeToString())
        assertEquals("<!-- imported side -->\n", target.io.read(".fanotes/pdf-side/X 2.pdf.famd")!!.decodeToString())

        val pictured = vault(mapOf("W.md" to "# W\n\n<!-- fanotes-worksheet:$id -->\n".encodeToByteArray()))
        Files.createDirectories(pictured.root.resolve(".fanotes/worksheets"))
        Files.write(pictured.root.resolve(".fanotes/worksheets/$id.png"), byteArrayOf(1, 2, 3))
        Files.writeString(pictured.root.resolve(".fanotes/worksheets/$id.json"), "{}")
        pictured.migration().run()
        val withPicture = pictured.io.read("W.fanote")!!
        Files.createDirectories(target.root.resolve(".fanotes/worksheets"))
        Files.write(target.root.resolve(".fanotes/worksheets/$id.png"), byteArrayOf(9))
        NoteStore(target.io).importFanote("", "W.fanote", withPicture, asArchive = false)
        assertContentEquals(byteArrayOf(9), target.io.read(".fanotes/worksheets/$id.png"))
        source.drop(); target.drop(); pictured.drop()
    }
}
