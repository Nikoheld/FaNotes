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

    private fun strokes(ids: List<String>) = ids.joinToString(",") {
        """{"id":"$it","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}"""
    }

    /** Without [text]: drawn on the PDF, as the record of its page layout says (11.3 step 9). */
    private fun famd(text: String, stroke: String, box: String? = null, vararg more: String): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson(
            """{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"${if (text.isEmpty()) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""},
              "strokes":[${strokes(listOf(stroke) + more)}]}""",
        )
        if (box != null) payload.fields["textFields"] = parseJson("""[{"id":"$box","page":1,"x":0.5,"y":0.5,"width":0.3,"fontSize":16,"text":"box"}]""")
        return serializeFamd(text, payload).encodeToByteArray()
    }

    /** The side pages of X.pdf, as the desktop writes them. */
    private fun sidePages(vararg ids: String): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson(
            """{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","pdf":"X.pdf","updatedAt":"$now","ink":[{"page":1,"width":595,"height":842,
              "ink":{"version":1,"title":"t","paperStyle":"blank","sourceWidth":595,"sourceHeight":842,"createdAt":"$now","updatedAt":"$now","strokes":[${strokes(ids.toList())}]}}]}""",
        )
        return serializeFamd("", payload).encodeToByteArray()
    }

    private val side = ".fanotes/pdf-side/X.pdf.famd"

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
        Setup.TYPED_AND_PDF -> mapOf("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "sPdf", "bPdf"))
        Setup.DRAWN_AND_PDF -> mapOf("X.md" to drawn.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd(drawn, "sNote", "bNote"))
        Setup.DRAWN_ALONE -> mapOf("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "sNote", "bNote"))
        Setup.TYPED_ALONE -> mapOf("X.md" to typed.encodeToByteArray())
        Setup.PDF_ALONE -> mapOf("X.pdf" to pdf, "X.famd" to famd("", "sPdf", "bPdf"))
    }

    /** What is written after the kill and before the conversion goes on. */
    private enum class Writer {
        NOTHING, NOTE_STROKE, TYPED_TEXT, FAMD_BY_SYNC, FAMD_OF_THE_NOTE_OVER_IT, PDF_STROKE,

        /** Another device adds a stroke to the file it had; one that also erased what was there; and one that also drew on the side pages. */
        ONE_MORE_BY_SYNC, ERASED_AND_ONE_MORE_BY_SYNC, FAMD_AND_SIDE_PAGES_BY_SYNC,
    }

    /** Whose list and backup the next run finds: its own, that of an older version, or none (another device took over). */
    private enum class Left { BY_THIS_VERSION, BY_AN_OLDER_VERSION, BY_ANOTHER_DEVICE }

    private class Vault(val root: Path, val work: java.io.File) {
        val io = DirectoryVault(root)

        /** What the sync was told to delete on the server, and not told otherwise since. */
        val told = LinkedHashMap<String, String>()
        val hooks = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) { told[legacy] = archive }
            override fun legacyRestored(legacy: String) { told.remove(legacy) }
        }
    }

    private fun vault(files: Map<String, ByteArray>): Vault {
        val root = Files.createTempDirectory("resume")
        files.forEach { (name, bytes) -> Files.write(root.resolve(name).also { Files.createDirectories(it.parent) }, bytes) }
        return Vault(root, Files.createTempDirectory("resume-work").toFile())
    }

    private fun Vault.drop() {
        root.toFile().deleteRecursively()
        work.deleteRecursively()
    }

    private fun Vault.migration(io: VaultIo = this.io, inUse: (String) -> Boolean = { false }) =
        FanoteMigration(io, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0, hooks = hooks, inUse = inUse)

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
        /** What another device added to the .famd or the side pages, and whether the file was still there for it to meet. */
        val more: String? = null,
        val moreMet: Boolean = false,
        val sideMore: String? = null,
    )

    /** Whose the `.famd` of [setup] is. */
    private fun ownerOf(setup: Setup) = if (setup == Setup.TYPED_AND_PDF || setup == Setup.PDF_ALONE) FanoteKind.PDF else FanoteKind.MARKDOWN

    /** A stroke drawn in the app has no id in the file: it is known by its colour. */
    private fun Vault.draw(path: String, io: VaultIo = this.io): Set<String> {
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
        if (refused.message == PdfInkHeld.NAME_TAKEN.sentence) {
            // Beside a text note this app takes none; a device with an older one writes the file, without the record.
            val there = DirectoryVault(Files.createTempDirectory("resume-elsewhere"))
            there.write(path, io.read(path)!!)
            draw(path, there).also { io.write("X.famd", withoutLayoutRecord(there.read("X.famd")!!)) }
        } else {
            if ("has not reached this device" !in refused.message.orEmpty()) throw refused
            refusals += 1
            emptySet()
        }
    }

    private fun Vault.write(writer: Writer, setup: Setup): Written = when (writer) {
        Writer.NOTHING -> Written()
        Writer.ONE_MORE_BY_SYNC, Writer.ERASED_AND_ONE_MORE_BY_SYNC, Writer.FAMD_AND_SIDE_PAGES_BY_SYNC -> {
            val own = files(setup)["X.famd"]?.decodeToString()
            val met = io.exists("X.famd")
            if (own != null) {
                val of = if (ownerOf(setup) == FanoteKind.PDF) "Pdf" else "Note"
                val text = if (of == "Pdf") "" else drawn
                io.write("X.famd", if (writer == Writer.ERASED_AND_ONE_MORE_BY_SYNC) famd(text, "sMore") else famd(text, "s$of", "b$of", "sMore"))
            }
            // Side pages are changed where they are: what another device sends after they went is another matter.
            val sides = writer == Writer.FAMD_AND_SIDE_PAGES_BY_SYNC && io.exists(side)
            if (sides) io.write(side, sidePages("sSide", "sSideMore"))
            Written(replaced = true, more = "sMore".takeIf { own != null }, moreMet = met, sideMore = "sSideMore".takeIf { sides })
        }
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
    private fun check(vault: Vault, setup: Setup, writer: Writer, left: Left, after: List<Held>, written: Written, pdfThere: Boolean, failed: List<Pair<String, String>>, message: String) {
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
            assertTrue(visible.containsAll(before), "$message: left the vault ${before - visible}, now ${end.map { it.path to it.ids }}")
        }
        written.text?.let { wanted -> assertTrue(end.visible().any { wanted in it.text }, "$message: the typed text is gone") }
        // Nothing that is in the vault is still to be deleted on the server.
        for (file in vault.told.keys) assertFalse(vault.io.exists(file), "$message: $file is there and marked for deletion")
        // Where what was written is, not only where it must not be.
        fun kinds(id: String) = end.visible().filter { id in it.ids }.map { it.kind }
        // Drawn in the note into a file made on the PDF beside it: whose it is, is not certain (11.3 step 3), so all of the name waits as it is.
        val contradicts = vault.io.exists("X.md") && vault.io.exists("X.pdf") && famdOwner(vault.io, "X.famd") == FamdOwner(FamdSide.UNCLEAR, 3)
        for (id in written.noteIds) assertTrue(FanoteKind.MARKDOWN in kinds(id) || contradicts && end.any { it.path == "X.famd" && id in it.ids }, "$message: $id is not in a text note but in ${kinds(id)}")
        if (writer == Writer.PDF_STROKE) for (id in written.pdfIds) assertTrue(FanoteKind.PDF in kinds(id), "$message: $id is not in the PDF but in ${kinds(id)}")
        written.more?.let { id ->
            val owner = ownerOf(setup)
            val other = if (owner == FanoteKind.PDF) FanoteKind.MARKDOWN else FanoteKind.PDF
            assertTrue(kinds(id).isNotEmpty() && other !in kinds(id), "$message: $id is in ${kinds(id)}")
            // It is with the rest of its note, or it stays in the file it came in. Without a PDF of the name a file saved
            // for a converted note becomes a note of its own, as before.
            val ofItsOwn = !setup.hasPdf && FanoteKind.FAMD in kinds(id)
            assertTrue(owner in kinds(id) || null in kinds(id) || ofItsOwn || writer == Writer.ERASED_AND_ONE_MORE_BY_SYNC || !written.moreMet, "$message: $id is not with its $owner nor loose but in ${kinds(id)}")
        }
        // What stays loose beside a converted note is named by the run; of an unclear name (11.3) a note is.
        val unclear = failed.any { it.first in listOf("X.md", "X.pdf") && "not certain whose the handwriting is" in it.second }
        if (vault.io.exists("X.famd")) assertTrue(failed.any { it.first == "X.famd" } || unclear, "$message: X.famd stays and no run says so: $failed")
        written.sideMore?.let { id ->
            assertTrue(FanoteKind.MARKDOWN !in kinds(id), "$message: side pages in a text note")
            // Without the list nobody knows of them: they stay where they are.
            if (left != Left.BY_ANOTHER_DEVICE) assertTrue(FanoteKind.PDF in kinds(id), "$message: $id is not with the PDF but in ${kinds(id)}")
            else assertTrue(end.any { id in it.ids }, "$message: $id is gone")
        }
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

    /** Returns what the run after the one that finished reports: what stays loose is named by every run. */
    private fun Vault.finish(message: String): MigrationReport {
        var report = migration().run()
        repeat(2) { report = migration().run() }
        assertTrue(report.finished, "$message: ${report.failed}")
        return report
    }

    /** Every kill point of the whole conversion of [setup], with [writer] in between; returns how many points there were. */
    private fun everyKill(setup: Setup, writer: Writer, left: Left, twice: Boolean): Int {
        val given = files(setup) + if (writer == Writer.FAMD_AND_SIDE_PAGES_BY_SYNC && setup.hasPdf) mapOf(side to sidePages("sSide")) else emptyMap()
        var first = 1
        while (true) {
            var second = if (twice) 1 else 0
            var killedOnce = false
            var again = true
            while (again) {
                val vault = vault(given)
                try {
                    if (!vault.runUntil(first)) break
                    killedOnce = true
                    vault.leftBy(left)
                    val message = "$setup $writer $left kill after $first" + if (twice) " and $second" else ""
                    val pdfThere = vault.io.exists("X.pdf")
                    val written = vault.write(writer, setup)
                    val after = vault.held()
                    again = twice && vault.runUntil(second++)
                    val report = vault.finish(message)
                    check(vault, setup, writer, left, after, written, pdfThere, report.failed, message)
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
    @Test fun killedAtEveryStepThenOneMoreStrokeArrives() = sweep(Writer.ONE_MORE_BY_SYNC)
    @Test fun killedAtEveryStepThenAFileWithSomethingErasedArrives() = sweep(Writer.ERASED_AND_ONE_MORE_BY_SYNC)
    @Test fun killedAtEveryStepThenTheFamdAndTheSidePagesArriveChanged() = sweep(Writer.FAMD_AND_SIDE_PAGES_BY_SYNC)
    @Test fun killedTwiceAroundOneMoreStroke() = sweep(Writer.ONE_MORE_BY_SYNC, twice = true)
    @Test fun killedTwiceAroundChangedSidePages() = sweep(Writer.FAMD_AND_SIDE_PAGES_BY_SYNC, twice = true)

    // ---- what the review of this rule found (FANOTE_FORMAT.md 11.3) ------------------------------------------------------

    private fun Vault.killVerified(main: String) = try {
        migration().also { run -> run.checkpoint = { if (it.main == main && it.state == MigrationItemState.VERIFIED) throw Killed() } }.run()
        error("not killed at $main")
    } catch (_: Killed) {
    }

    private fun Vault.older() = leftBy(Left.BY_AN_OLDER_VERSION)
    private fun Vault.settle() = repeat(3) { migration().run() }
    private fun Vault.notes() = held().visible().filter { it.kind != null }
    private fun Vault.kindsWith(id: String) = notes().filter { id in it.ids }.map { it.kind }
    private fun Vault.filesShown() = io.walkFiles().map { it.path }.filterNot { it.startsWith(".") }.sorted()

    /** The file stays where it is with all it has, no archive takes any of it, and every run names it. */
    private fun Vault.assertStaysLoose(file: ByteArray, message: String) {
        repeat(3) {
            val report = migration().run()
            assertTrue(report.failed.any { it.first == "X.famd" }, "$message: not reported ${report.failed}")
        }
        assertContentEquals(file, io.read("X.famd"), "$message: ${filesShown()}")
        val new = ids(file.decodeToString()) - setOf("sPdf", "bPdf", "sNote", "bNote")
        for (note in notes()) assertTrue(note.ids.none { it in new }, "$message: ${note.path} holds $new")
        assertEquals(emptyMap(), told.filterKeys(io::exists), message)
    }

    /** The other device added a stroke, or erased what was there too. */
    @Test
    fun handwritingOfAConvertedNoteSavedLaterStaysLooseAndIsReported() {
        for (erased in listOf(false, true)) {
            val vault = vault(files(Setup.DRAWN_AND_PDF))
            vault.killBefore("X.famd")
            val later = if (erased) famd(drawn, "sMore") else famd(drawn, "sNote", "bNote", "sMore")
            vault.io.write("X.famd", later)
            vault.assertStaysLoose(later, "the note's, erased $erased")
            assertEquals(listOf(FanoteKind.MARKDOWN), vault.kindsWith("sNote"))
            assertEquals(2, vault.notes().size, "no twin: ${vault.filesShown()}")
            vault.drop()
        }
    }

    /** The PDF's, with and without the frame that says it was drawn on the pages: never the typed note's. */
    @Test
    fun handwritingOfAConvertedPdfSavedLaterNeverGoesToTheTypedNote() {
        for (frame in listOf(false, true)) for (erased in listOf(false, true)) {
            fun of(vararg ids: String): ByteArray {
                val bytes = famd("", ids.first(), null, *ids.drop(1).toTypedArray()).decodeToString()
                if (!frame) return bytes.encodeToByteArray()
                val parsed = parseFamd(bytes)
                parsed.payload!!.fields["pdfFrame"] = parseJson("2")
                return serializeFamd(parsed.markdown, parsed.payload!!).encodeToByteArray()
            }
            val vault = vault(mapOf("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to of("sPdf")))
            vault.killBefore("X.famd")
            val later = if (erased) of("sMore") else of("sPdf", "sMore")
            vault.io.write("X.famd", later)
            vault.assertStaysLoose(later, "frame $frame erased $erased")
            assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sPdf"))
            vault.drop()
        }
    }

    /** As after another device converted both: no list here, and the text is the only file beside the drawing. */
    @Test
    fun aDrawingBesideAConvertedPdfThatNoNoteClaimsStaysAlsoWithoutAList() {
        val source = vault(files(Setup.PDF_ALONE))
        source.migration().run()
        for (name in listOf("X.fanote", "X (PDF).fanote", "X (PDF 2).fanote", "X (2).fanote")) {
            val later = famd("", "sMore")
            val vault = vault(mapOf("X.md" to typed.encodeToByteArray(), name to source.io.read("X.fanote")!!, "X.famd" to later))
            vault.assertStaysLoose(later, name)
            assertEquals(listOf(FanoteKind.MARKDOWN, FanoteKind.PDF), vault.notes().map { it.kind!! }.sorted(), "${vault.filesShown()}")
            vault.drop()
        }
        source.drop()
    }

    @Test
    fun anArchiveThatIsOpenOrWasEditedTakesNothing() {
        val vault = vault(files(Setup.TYPED_AND_PDF))
        vault.killBefore("X.famd")
        vault.io.write("X.fanote", replaceFanoteEntries(vault.io.read("X.fanote")!!, mapOf(ENTRY_NOTE_FAMD to famd("", "sPdf", "bPdf", "sHere")), FanoteTestVault.generator, now)!!)
        val later = famd("", "sPdf", "bPdf", "sMore")
        vault.io.write("X.famd", later)
        vault.assertStaysLoose(later, "edited")
        assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sHere"), "the archive keeps what it got")
        vault.drop()

        val open = vault(files(Setup.TYPED_AND_PDF))
        open.killBefore("X.famd")
        open.io.write("X.famd", later)
        val archive = open.io.read("X.fanote")!!
        open.migration(inUse = { it == "X.fanote" }).run()
        assertContentEquals(archive, open.io.read("X.fanote"), "nothing is written into an open note")
        assertContentEquals(later, open.io.read("X.famd"))
        open.drop()
    }

    /** Side pages that hold all the archive has go into it; others stay loose, are reported and are shown as a page. */
    @Test
    fun sidePagesSavedAfterThePdfWentReachItsArchiveOrTheList() {
        for (holdsAll in listOf(true, false)) for (famdToo in listOf(true, false)) {
            val message = "holds all $holdsAll, famd too $famdToo"
            val vault = vault(mapOf("X.pdf" to pdf, "X.famd" to famd("", "sPdf"), side to sidePages("sSide")))
            vault.killBefore(side)
            assertFalse(vault.io.exists("X.pdf"))
            if (famdToo) vault.io.write("X.famd", famd("", "sPdf", null, "sMore"))
            val later = if (holdsAll) sidePages("sSide", "sSideNew") else sidePages("sSideNew")
            vault.io.write(side, later)
            vault.settle()
            assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sSide"), "$message ${vault.filesShown()}")
            if (holdsAll) {
                assertFalse(vault.io.exists(side), message)
                assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sSideNew"), "$message ${vault.filesShown()}")
            } else {
                assertContentEquals(later, vault.io.read(side), message)
                assertEquals(listOf<FanoteKind?>(FanoteKind.FAMD), vault.kindsWith("sSideNew"), "$message ${vault.filesShown()}")
                assertTrue(vault.migration().run().failed.any { it.first == side }, message)
            }
            assertEquals(emptyMap(), vault.told.filterKeys(vault.io::exists), message)
            vault.drop()
        }
    }

    /** The side pages of X.pdf, one stroke on each page named. */
    private fun sidePagesOn(vararg pages: Pair<Int, String>): ByteArray {
        val payload = emptyFamdPayload(now)
        val written = pages.joinToString(",") { (page, id) ->
            """{"page":$page,"width":595,"height":842,"ink":{"version":1,"title":"t","paperStyle":"blank","sourceWidth":595,"sourceHeight":842,"createdAt":"$now","updatedAt":"$now","strokes":[${strokes(listOf(id))}]}}"""
        }
        payload.fields["ink"] = parseJson("""{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","pdf":"X.pdf","updatedAt":"$now","ink":[$written]}""")
        return serializeFamd("", payload).encodeToByteArray()
    }

    private fun Vault.archiveSideIds(): Set<String> = openVaultFanote(io, "X.fanote")!!.use { ids(it.read(ENTRY_SIDE_PAGES).decodeToString()) }

    /** Killed after every change; where the PDF went, its side pages are changed and lack a page they had. */
    @Test
    fun sidePagesThatLackAPageNeverReplaceThePlannedOnesAfterThePdfWent() {
        val planned = sidePagesOn(1 to "sSide", 2 to "sSideTwo")
        val later = sidePagesOn(2 to "sSideTwo", 3 to "sSideNew")
        for (setup in listOf(Setup.PDF_ALONE, Setup.TYPED_AND_PDF)) for (famdToo in listOf(false, true)) {
            var cases = 0
            var kill = 1
            while (true) {
                val vault = vault(files(setup) + (side to planned))
                try {
                    if (!vault.runUntil(kill)) break
                    if (vault.io.exists("X.pdf") || !vault.io.exists("X.fanote")) continue
                    cases++
                    val message = "$setup famd too $famdToo kill after $kill"
                    if (famdToo) vault.io.write("X.famd", famd("", "sPdf", "bPdf", "sMore"))
                    vault.io.write(side, later)
                    repeat(3) { vault.migration().run() }
                    val report = vault.migration().run()
                    assertEquals(setOf("sSide", "sSideTwo"), vault.archiveSideIds(), message)
                    assertContentEquals(later, vault.io.read(side), message)
                    assertTrue(report.failed.any { it.first == side }, "$message: ${report.failed}")
                    assertEquals(emptyMap(), vault.told.filterKeys(vault.io::exists), message)
                } finally {
                    vault.drop()
                    kill += 1
                }
            }
            assertTrue(cases >= 2, "$setup: only $cases")
        }
    }

    /** Dies before the archive of the PDF is written, then the note's drawing takes the place of the PDF's. */
    private fun cutBeforeThePdfsArchive(): Vault {
        val vault = vault(files(Setup.TYPED_AND_PDF))
        val dying = object : VaultIo by vault.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return vault.io.createVerified(path, open, size, sha256)
            }
        }
        runCatching { vault.migration(dying).run() }
        vault.io.write("X.famd", famd(typed, "sOver"))
        return vault
    }

    private fun Vault.shownIds() = held().visible().flatMap { it.ids }.toSet()

    /** Writing [archive] fails for good; without one, every archive. */
    private fun Vault.refusing(archive: String? = "X.fanote"): VaultIo {
        val inner = io
        return object : VaultIo by inner {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                check(if (archive == null) !path.endsWith(".fanote") else path != archive) { "made-up refusal" }
                return inner.createVerified(path, open, size, sha256)
            }
        }
    }

    /**
     * The PDF's own drawing is in the backup only then, and the note's drawing stands in its place: it comes back under a
     * name of its own, the run says where, and the next plan of the PDF takes it in again.
     */
    @Test
    fun aNoteGivenUpBeforeItsArchiveGetsItsOwnDrawingBack() {
        val vault = cutBeforeThePdfsArchive()
        val report = vault.migration(vault.refusing(null)).run()
        assertTrue(report.failed.any { it.first == "X.pdf" }, "${report.failed}")
        val page = "X (Handschrift).famd"
        assertTrue(report.failed.any { it.first == page }, "${report.failed}")
        assertEquals(setOf("sPdf", "bPdf"), ids(vault.io.read(page)!!.decodeToString()))
        assertTrue(vault.shownIds().containsAll(setOf("sPdf", "bPdf", "sOver")), "${vault.filesShown()}")
        vault.settle()
        assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sPdf"), "${vault.filesShown()}")
        assertEquals(listOf(FanoteKind.MARKDOWN), vault.kindsWith("sOver"))
        assertFalse(vault.io.exists(page), "the copy goes once the archive has it: ${vault.filesShown()}")
        assertEquals(2, vault.notes().size, "${vault.filesShown()}")
        vault.drop()
    }

    /** Where it cannot be written now (a folder that is read-only, say), the run stays open and the next one does it. */
    @Test
    fun aRunThatCannotGiveADrawingBackStaysOpen() {
        val vault = cutBeforeThePdfsArchive()
        val inner = vault.refusing(null)
        val readOnly = object : VaultIo by inner {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                check("(Handschrift" !in path) { "made-up read-only folder" }
                return inner.createVerified(path, open, size, sha256)
            }
        }
        val report = vault.migration(readOnly).run()
        assertFalse(report.finished, "${report.failed}")
        assertFalse(vault.io.exists("X (Handschrift).famd"))
        val next = vault.migration(vault.refusing(null)).run()
        assertTrue(next.finished, "${next.failed}")
        assertEquals(setOf("sPdf", "bPdf"), ids(vault.io.read("X (Handschrift).famd")!!.decodeToString()), "${vault.filesShown()}")
        vault.drop()
    }

    /** The run that gives a drawing back can be cut off after any change it makes. */
    @Test
    fun killedAtEveryStepWhileADrawingIsGivenBack() {
        var points = 0
        while (true) {
            val vault = cutBeforeThePdfsArchive()
            val killed = try {
                vault.migration(Dying(vault.refusing(null), points + 1)).run()
                false
            } catch (_: Killed) {
                true
            }
            if (killed) vault.migration(vault.refusing(null)).run()
            val message = "kill after ${points + 1}"
            assertTrue(vault.shownIds().containsAll(setOf("sPdf", "bPdf", "sOver")), "$message: ${vault.filesShown()}")
            vault.settle()
            assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sPdf"), "$message: ${vault.filesShown()}")
            assertEquals(listOf(FanoteKind.MARKDOWN), vault.kindsWith("sOver"), "$message: ${vault.filesShown()}")
            assertEquals(emptyList(), vault.filesShown().filter { "(Handschrift" in it }, message)
            vault.drop()
            if (!killed) break
            points += 1
        }
        assertTrue(points >= 5, "only $points kill points")
    }

    /** A copy that was written in since is the user's: it stays, and the PDF still gets what it had. */
    @Test
    fun aGivenBackPageThatWasChangedStays() {
        val vault = cutBeforeThePdfsArchive()
        vault.migration(vault.refusing(null)).run()
        val changed = famd("", "sPdf", "bPdf", "sLater")
        vault.io.write("X (Handschrift).famd", changed)
        vault.settle()
        assertTrue(vault.shownIds().containsAll(setOf("sPdf", "bPdf", "sOver", "sLater")), "${vault.filesShown()}")
        assertTrue(vault.kindsWith("sPdf").contains(FanoteKind.PDF), "${vault.filesShown()}")
        vault.drop()
    }

    @Test
    fun convertingBackBeforeTheArchiveGivesANoteItsOwnDrawingBack() {
        val vault = cutBeforeThePdfsArchive()
        val report = vault.migration().revert()
        assertEquals(emptyList(), report.failed)
        val page = report.renamed.getValue("X.famd")
        assertEquals("X (Handschrift).famd", page)
        assertEquals(setOf("sPdf", "bPdf"), ids(vault.io.read(page)!!.decodeToString()))
        assertEquals(setOf("sOver"), ids(vault.io.read("X.famd")!!.decodeToString()))
        vault.settle()
        assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sPdf"), "${vault.filesShown()}")
        assertFalse(vault.io.exists(page), "${vault.filesShown()}")
        vault.drop()
    }

    /** The PDF was deleted before its archive was written, after the note drew: its drawing does not stay in the backup alone. */
    @Test
    fun aNoteWhoseMainFileIsGoneGetsItsOwnDrawingBack() {
        val vault = cutBeforeThePdfsArchive()
        vault.io.delete("X.pdf")
        val report = vault.migration().run()
        val page = "X (Handschrift).famd"
        assertTrue(report.failed.any { it.first == page }, "${report.failed} ${vault.filesShown()}")
        assertTrue(vault.shownIds().containsAll(setOf("sPdf", "bPdf", "sOver")), "${vault.filesShown()}")
        vault.settle()
        assertTrue(vault.shownIds().containsAll(setOf("sPdf", "bPdf", "sOver")), "${vault.filesShown()}")
        vault.drop()
    }

    /** The other note was converted and took its drawing along: the own place is free, and there it is known as the PDF's. */
    @Test
    fun aDrawingGoesBackToItsPlaceWhenThatIsFree() {
        val vault = cutBeforeThePdfsArchive()
        val report = vault.migration(vault.refusing()).run()
        assertEquals(listOf("X.pdf"), report.failed.map { it.first })
        assertEquals(setOf("sPdf", "bPdf"), ids(vault.io.read("X.famd")!!.decodeToString()))
        assertTrue(vault.shownIds().containsAll(setOf("sPdf", "bPdf", "sOver")), "${vault.filesShown()}")
        vault.settle()
        assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sPdf"), "${vault.filesShown()}")
        assertEquals(listOf(FanoteKind.MARKDOWN), vault.kindsWith("sOver"))
        assertEquals(2, vault.notes().size, "${vault.filesShown()}")
        vault.drop()
    }

    /** Planned again after its archive was written: the archive still has the drawing, also when the new plan gives up. */
    @Test
    fun aNotePlannedAgainAndGivenUpOrConvertedBackKeepsItsDrawingInSight() {
        for (back in listOf(false, true)) {
            val vault = vault(mapOf("X.md" to drawn.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "sPdf"), side to sidePages("sSide")))
            vault.killVerified("X.pdf")
            vault.io.write("X.famd", famd(drawn, "sNote"))
            vault.io.write(side, sidePages("sSide", "sSideNew"))
            val refusing = object : VaultIo by vault.io {
                override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
                    check(path != "X.fanote") { "made-up refusal" }
                    vault.io.writeVerified(path, open, size, sha256)
                }
            }
            val report = vault.migration(refusing).run()
            assertTrue(report.failed.any { it.first == "X.pdf" }, "${report.failed}")
            if (back) assertEquals(emptyList(), vault.migration().revert().failed)
            assertTrue(vault.shownIds().containsAll(setOf("sPdf", "sNote")), "back $back: ${vault.held().map { it.path to it.ids }}")
            vault.drop()
        }
    }

    /** A page made to show loose side pages is made once: one that was deleted does not come back. */
    @Test
    fun thePageOfLooseSidePagesIsMadeOnce() {
        val vault = vault(mapOf("X.pdf" to pdf, side to sidePages("sSide")))
        vault.migration().run()
        vault.io.write(side, sidePages("sSideNew"))
        assertTrue(vault.migration().run().failed.any { it.first == side })
        val page = vault.filesShown().single { it.endsWith(".famd") }
        assertTrue("Konflikt" in page, page)
        vault.io.delete(page)
        assertTrue(vault.migration().run().failed.any { it.first == side })
        assertEquals(listOf("X.fanote"), vault.filesShown())
        assertTrue(vault.io.exists(side))
        vault.drop()
    }

    /** The PDF is still there while the other note's drawing lies in its file: an edit of its side pages is one of any day. */
    @Test
    fun sidePagesSavedWhileTheNoteDrewReachTheArchive() {
        for (holdsAll in listOf(true, false)) {
            val vault = vault(mapOf("X.md" to drawn.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "sPdf"), side to sidePages("sSide")))
            vault.killVerified("X.pdf")
            vault.io.write("X.famd", famd(drawn, "sNote"))
            vault.io.write(side, if (holdsAll) sidePages("sSide", "sSideNew") else sidePages("sSideNew"))
            vault.settle()
            assertFalse(vault.io.exists(side), "${vault.filesShown()}")
            assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sPdf"), "${vault.filesShown()}")
            assertEquals(listOf(FanoteKind.MARKDOWN), vault.kindsWith("sNote"))
            assertEquals(listOf(FanoteKind.PDF), vault.kindsWith("sSideNew"), "${vault.filesShown()}")
            vault.drop()
        }
    }

    @Test
    fun aFileThatStaysInTheVaultIsNotLeftMarkedForDeletion() {
        val vault = vault(mapOf("X.pdf" to pdf, "X.famd" to famd("", "sPdf")))
        vault.killBefore("X.famd")
        assertTrue("X.famd" in vault.told)
        vault.io.write("X.famd", famd("", "sMore"))
        vault.migration().run()
        assertTrue(vault.io.exists("X.famd"))
        assertEquals(emptyMap(), vault.told.filterKeys(vault.io::exists))
        vault.drop()
    }

    @Test
    fun aPictureOnlyTheSidePagesShowStaysWithThePdfThatStays() {
        val id = FanoteTestVault.WORKSHEET_ID
        val picture = ".fanotes/worksheets/$id.png"
        val pages = sidePages("sSide").decodeToString().let { text ->
            val parsed = parseFamd(text)
            parsed.payload!!.fields["note"] = parseJson("\"$id\"")
            serializeFamd(parsed.markdown, parsed.payload!!).encodeToByteArray()
        }
        val vault = vault(mapOf("X.pdf" to pdf, "X.famd" to famd("", "sPdf"), side to pages, picture to byteArrayOf(1, 2, 3)))
        vault.killVerified("X.pdf")
        vault.older()
        vault.io.write("X.famd", famd("", "sNew"))
        vault.settle()
        for (path in vault.filesShown().filter { it.endsWith(".fanote") }) {
            openVaultFanote(vault.io, path)!!.use { archive -> assertTrue(archive.names.any { it.endsWith(".png") }, "$path has no picture: ${archive.names}") }
        }
        vault.drop()
    }

    @Test
    fun anOwnEditBeforeAnythingWentMakesOneNoteAlsoWithAnOlderList() {
        val vault = vault(files(Setup.DRAWN_ALONE))
        vault.killVerified("X.md")
        vault.older()
        vault.io.write("X.famd", famd(drawn, "sNote", "bNote", "sMore"))
        vault.settle()
        assertEquals(listOf("X.fanote"), vault.filesShown())
        assertEquals(setOf("sNote", "bNote", "sMore"), vault.notes().single().ids)
        assertEquals("X.fanote", noteAliases(vault.io)["X.md"])
        vault.drop()
    }

    @Test
    fun sidePagesBecomeAPageOfHandwritingThatOpens() {
        val vault = vault(mapOf("P.famd" to sidePagesAsHandwriting(sidePages("sSide", "sSideNew").decodeToString(), "X")!!.encodeToByteArray()))
        val note = NoteStore(vault.io).readNote("P.famd")
        assertEquals(2, note.document.strokes.size)
        assertEquals(595.0, note.document.sourceWidth)
        vault.drop()
    }

    /** "Holds everything" is meant for every kind of thing a file can have, not only for strokes. */
    @Test
    fun whatIsErasedOrChangedAnywhereIsNotHeld() {
        val payload = """{"version":1,"sourceWidth":900,"updatedAt":"$now","strokes":[${strokes(listOf("sOne", "sTwo"))}],"sections":[{"id":"a","collapsed":true}]}"""
        fun file(ink: String = payload, extra: String = "", text: String = "<!-- fanotes-worksheet:w -->\n"): String {
            val built = emptyFamdPayload(now)
            built.fields["ink"] = parseJson(ink)
            built.fields["textFields"] = parseJson("""[{"id":"b","text":"box","x":0.5}]""")
            if (extra.isNotEmpty()) built.fields["later"] = parseJson(extra)
            return serializeFamd(text, built)
        }
        val had = file(extra = "{\"kept\":1}")
        assertTrue(famdHoldsAll(had, had))
        assertTrue(famdHoldsAll(had, file(payload.replace("]}]", "]}]").replace("\"updatedAt\":\"$now\",\"strokes\"", "\"updatedAt\":\"2027-01-01T00:00:00.000Z\",\"strokes\""), "{\"kept\":1,\"new\":2}")))
        for (less in listOf(
            file(payload.replace("\"id\":\"sTwo\"", "\"id\":\"sOther\""), "{\"kept\":1}"),
            file(payload.replace(",\"sections\":[{\"id\":\"a\",\"collapsed\":true}]", ""), "{\"kept\":1}"),
            file(extra = "{\"kept\":2}"),
            file(),
            file(extra = "{\"kept\":1}", text = "\n"),
            file(extra = "{\"kept\":1}").replace("\"box\"", "\"other\""),
            had.dropLast(20),
        )) assertFalse(famdHoldsAll(had, less), less)
    }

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
                    val written = vault.write(writer, setup)
                    val after = vault.held()
                    val report = vault.finish(message)
                    check(vault, setup, writer, left, after, written, pdfThere, report.failed, message)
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

    /** The new drawing stays loose beside the converted PDF: the backup of the old one stays, and convert back keeps both. */
    @Test
    fun convertBackAfterADrawingStayedLooseKeepsBoth() {
        val vault = vault(files(Setup.PDF_ALONE))
        val old = files(Setup.PDF_ALONE).getValue("X.famd")
        vault.killBefore("X.famd")
        val new = famd("", "sNew")
        vault.io.write("X.famd", new)
        vault.finish("backup")
        assertContentEquals(new, vault.io.read("X.famd"))
        assertContentEquals(old, Files.readAllBytes(vault.backups("X.famd").single()))
        vault.migration().revert()
        val all = vault.io.walkFiles().map { it.path }.filter { it.endsWith(".famd") || it.endsWith(".fanote") }.filterNot { it.startsWith(FANOTE_LEGACY_BACKUP_DIR) }
        val found = vault.held().filter { it.path in all }.flatMap { it.ids }.toSet()
        assertEquals(setOf("sPdf", "bPdf", "sNew"), found, "$all")
        assertContentEquals(new, vault.io.read("X.famd"), "what stayed loose is not written over")
        vault.drop()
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
