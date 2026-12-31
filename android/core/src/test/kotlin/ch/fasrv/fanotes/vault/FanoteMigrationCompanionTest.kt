package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * A note left for later (open in an editor, or the app was closed) is converted from the files it has then, not from
 * the list the first start wrote down: ink, side pages, pictures and text made in between stay with their note, and no
 * original goes whose newest content is not in the archive.
 */
class FanoteMigrationCompanionTest {
    private class Vault(val root: Path = Files.createTempDirectory("fanote-companion")) {
        val io = DirectoryVault(root)
        val work = Files.createTempDirectory("fanote-work").toFile()
        val restored = ArrayList<String>()

        fun put(path: String, bytes: ByteArray) {
            Files.createDirectories(root.resolve(path).toAbsolutePath().parent)
            Files.write(root.resolve(path), bytes)
        }
        fun put(path: String, text: String) = put(path, text.encodeToByteArray())
        fun bytes(path: String): ByteArray = Files.readAllBytes(root.resolve(path))
        fun has(path: String) = Files.exists(root.resolve(path))
        fun archive(path: String) = openFanote(bytes(path))
        fun archives() = root.toFile().walkTopDown().filter { it.isFile && it.name.endsWith(".fanote") && "legacy-backup" !in it.path }.map { it.relativeTo(root.toFile()).path }.toSortedSet()

        fun start(open: Set<String> = emptySet(), quiet: Long = 15_000, now: () -> Long = { 1_765_000_000_000L }, removing: (String) -> Unit = {}, at: (MigrationItem) -> Unit = {}): MigrationReport = FanoteMigration(
            io, work, FanoteTestVault.generator, now = now, inUse = { it in open }, busyWaitMs = 0, quietMs = quiet, checkpoint = at,
            hooks = object : MigrationSyncHooks {
                override fun legacyRemoved(legacy: String, archive: String) = removing(legacy)
                override fun legacyRestored(legacy: String) { restored += legacy }
            },
        ).run()

        /** The first start: [note] is open and stays, everything else is converted. */
        fun firstStart(note: String) {
            put("Andere.md", "# Andere\n")
            val report = start(open = setOf(note))
            assertFalse(report.finished)
            assertTrue(has(note) && has("Andere.fanote"))
        }

        /** As another device with an older app does beside a text note of the name, where this one refuses (11.6). */
        fun drawElsewhere(pdf: String) {
            val there = Vault().apply { put(pdf, this@Vault.bytes(pdf)); draw(pdf) }
            val famd = pdf.removeSuffix(".pdf") + ".famd"
            assertFalse(has(famd))
            put(famd, withoutLayoutRecord(there.bytes(famd)))
        }

        /** Handwriting on a PDF through the app's own store. */
        fun draw(pdf: String, x: Double = 0.2) {
            val now = "2026-12-01T08:00:00.000Z"
            val store = NoteStore(io, deviceName = { "Test" })
            val note = store.readNote(pdf)
            val setup = preparePdfInkEdit(note.document, note.payload, List(2) { PdfRenderedPage(595.0, 842.0) })
            val session = InkSession(setup.document).apply { fixedSheet = true }
            session.beginStroke()
            session.addSample(StrokePoint(x, 0.2, 1.0, 0.5, 0.0, 0.0, "pen"))
            session.addSample(StrokePoint(x + 0.05, 0.22, 9.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(color = "#c62f4a"), now)
            store.save(note, session.document, note.markdown, now, guardDisk = true)
        }
    }

    private val side = ".fanotes/pdf-side/Skript.pdf.famd"

    private fun pdfVault(companion: Boolean = false) = Vault().apply {
        put("Skript.pdf", FanoteTestVault.pdfBytes)
        if (companion) draw("Skript.pdf")
        firstStart("Skript.pdf")
    }

    /** Two more starts: nothing is left over that becomes a note of its own. */
    private fun Vault.finish(vararg notes: String) {
        assertTrue(start().finished)
        start()
        assertEquals(sortedSetOf("Andere.fanote", *notes), archives())
    }

    @Test
    fun inkDrawnBetweenTheStartsStaysWithItsPdf() {
        val v = pdfVault()
        v.draw("Skript.pdf")
        val famd = v.bytes("Skript.famd")
        v.finish("Skript.fanote")
        val note = v.archive("Skript.fanote")
        assertContentEquals(famd, note.read(ENTRY_NOTE_FAMD))
        assertContentEquals(FanoteTestVault.pdfBytes, note.read(ENTRY_DOCUMENT_PDF))
        assertTrue(note.names.any { it.startsWith("assets/") })
        assertFalse(v.has("Skript.famd") || v.has("Skript.pdf"))
        val journal = v.root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().walkTopDown().filter { it.name == "Skript.famd" }.single()
        assertContentEquals(famd, journal.readBytes(), "the new companion is backed up")
    }

    @Test
    fun sidePagesMadeBetweenTheStartsStayWithTheirPdf() {
        val v = pdfVault()
        v.put(side, "<!-- side -->\n")
        v.finish("Skript.fanote")
        assertEquals("<!-- side -->\n", v.archive("Skript.fanote").readText(ENTRY_SIDE_PAGES))
        assertFalse(v.has(side))
    }

    @Test
    fun textInkAndAPictureMadeBetweenTheStartsStayWithTheirNote() {
        val v = Vault().apply { put("Blatt.md", "# Blatt\n"); firstStart("Blatt.md") }
        val id = FanoteTestVault.WORKSHEET_ID
        val text = "# Blatt\n\nNeu\n\n<!-- fanotes-worksheet:$id -->\n"
        v.put("Blatt.md", text)
        v.put("Blatt.famd", text)
        v.put(".fanotes/worksheets/$id.png", byteArrayOf(1, 2, 3))
        v.put(".fanotes/worksheets/$id.json", "{}")
        v.finish("Blatt.fanote")
        val note = v.archive("Blatt.fanote")
        assertEquals(text, note.readText(ENTRY_NOTE_MD))
        assertTrue(note.has(ENTRY_NOTE_FAMD))
        assertContentEquals(byteArrayOf(1, 2, 3), note.read("pictures/$id.png"))
    }

    @Test
    fun aCompanionChangedDeletedOrRenamedBetweenTheStarts() {
        val changed = pdfVault(companion = true)
        changed.draw("Skript.pdf", 0.6)
        val famd = changed.bytes("Skript.famd")
        changed.finish("Skript.fanote")
        assertContentEquals(famd, changed.archive("Skript.fanote").read(ENTRY_NOTE_FAMD))

        val deleted = pdfVault(companion = true)
        Files.delete(deleted.root.resolve("Skript.famd"))
        deleted.finish("Skript.fanote")
        assertFalse(deleted.archive("Skript.fanote").has(ENTRY_NOTE_FAMD))

        // Renamed away by hand: it names another note now, as it would have at the first start.
        val renamed = pdfVault(companion = true)
        val moved = renamed.bytes("Skript.famd")
        Files.move(renamed.root.resolve("Skript.famd"), renamed.root.resolve("Anderswo.famd"))
        renamed.start(); renamed.finish("Skript.fanote", "Anderswo.fanote")
        assertContentEquals(moved, renamed.archive("Anderswo.fanote").read(ENTRY_NOTE_FAMD))

        // The whole note renamed, with its companion.
        val both = pdfVault(companion = true)
        for (kind in listOf("pdf", "famd")) Files.move(both.root.resolve("Skript.$kind"), both.root.resolve("Neu.$kind"))
        both.start(); both.finish("Neu.fanote")
        assertEquals(setOf(ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD), both.archive("Neu.fanote").names.filter { it in setOf(ENTRY_DOCUMENT_PDF, ENTRY_NOTE_FAMD) }.toSet())
    }

    @Test
    fun thePdfThatArrivesFromSyncAfterItsInkJoinsIt() {
        // The companion came first and was planned as a page of its own; its PDF came between the starts.
        val v = Vault().apply { put("Quelle.pdf", FanoteTestVault.pdfBytes); draw("Quelle.pdf") }
        Files.delete(v.root.resolve("Quelle.pdf"))
        v.firstStart("Quelle.famd")
        v.put("Quelle.pdf", FanoteTestVault.pdfBytes)
        v.finish("Quelle.fanote")
        val note = v.archive("Quelle.fanote")
        assertEquals("pdf", note.manifest.kind)
        assertTrue(note.has(ENTRY_NOTE_FAMD))
    }

    @Test
    fun aCompanionOfTheTextNoteIsNotGivenToThePdfOfTheSameName() {
        val v = Vault().apply { put("Mix.md", "# Mix Text\n"); put("Mix.pdf", FanoteTestVault.pdfBytes); put("Andere.md", "# Andere\n") }
        assertFalse(v.start(open = setOf("Mix.md", "Mix.pdf")).finished)
        v.put("Mix.famd", "# Mix Text\n")
        v.finish("Mix.fanote", "Mix (2).fanote")
        val notes = listOf("Mix.fanote", "Mix (2).fanote").map(v::archive).associateBy { it.manifest.kind }
        assertTrue(notes.getValue("markdown").has(ENTRY_NOTE_FAMD))
        assertFalse(notes.getValue("pdf").has(ENTRY_NOTE_FAMD))
    }

    private val clock = 1_765_000_000_000L
    private val mixInk = "# Mix\n"

    /** A text and a PDF of one name; the handwriting is that of the text. */
    private fun mixVault(famd: String? = mixInk) = Vault().apply {
        put("Mix.md", "# Mix\n"); put("Mix.pdf", FanoteTestVault.pdfBytes); famd?.let { put("Mix.famd", it) }
        put("Andere.md", "# Andere\n")
    }

    /** One text and one PDF note, each with [text] and [pdf] as its handwriting. */
    private fun Vault.expectMix(text: String?, pdf: ByteArray?, message: String) {
        assertTrue(start().finished, message)
        start()
        assertEquals(sortedSetOf("Andere.fanote", "Mix.fanote", "Mix (2).fanote"), archives(), message)
        val notes = listOf("Mix.fanote", "Mix (2).fanote").map(::archive).associateBy { it.manifest.kind }
        assertEquals("# Mix\n", notes.getValue("markdown").readText(ENTRY_NOTE_MD), message)
        assertEquals(text, notes.getValue("markdown").let { if (it.has(ENTRY_NOTE_FAMD)) it.readText(ENTRY_NOTE_FAMD) else null }, message)
        assertEquals(pdf?.decodeToString(), notes.getValue("pdf").let { if (it.has(ENTRY_NOTE_FAMD)) it.readText(ENTRY_NOTE_FAMD) else null }, message)
    }

    @Test
    fun inkForThePdfAfterTheTextOfItsNameWasConvertedIsThePdfs() {
        val v = mixVault()
        // The PDF was saved a moment ago and waits; the text goes with its .famd.
        assertTrue(v.root.resolve("Mix.pdf").toFile().setLastModified(clock))
        assertFalse(v.start(now = { clock }).finished)
        assertTrue(v.has("Mix.fanote") && v.has("Mix.pdf") && !v.has("Mix.md") && !v.has("Mix.famd"))
        // By the next start that moment is over.
        assertTrue(v.root.resolve("Mix.pdf").toFile().setLastModified(clock - 60_000))
        v.drawElsewhere("Mix.pdf")
        v.expectMix(mixInk, v.bytes("Mix.famd"), "waiting PDF")
    }

    @Test
    fun aKillWhileTheFilesOfANoteGoNeverGivesItsInkToTheOtherNote() {
        // The .famd was changed after the first start wrote its list, so the list does not match the archive.
        for (changed in listOf(false, true)) for (openNext in listOf(false, true)) for (file in listOf("Mix.md", "Mix.famd", "Mix.pdf")) {
            val message = "changed=$changed open=$openNext killed at $file"
            val v = mixVault()
            v.start(open = setOf("Mix.md", "Mix.pdf"))
            val ink = if (changed) "$mixInk\n" else mixInk
            v.put("Mix.famd", ink)
            runCatching { v.start(removing = { if (it == file) throw MigrationKilled() }) }
            assertTrue(v.has("Mix.fanote"), message)
            // The converted note is open at the next start: the PDF gets its turn first.
            if (openNext) v.start(open = setOf("Mix.fanote"))
            v.expectMix(ink, null, message)
        }
    }

    @Test
    fun inkForThePdfAfterAKillThatLostTheEndOfTheTextIsThePdfs() {
        for (changed in listOf(false, true)) {
            val v = mixVault()
            v.start(open = setOf("Mix.md", "Mix.pdf"))
            val ink = if (changed) "$mixInk\n" else mixInk
            v.put("Mix.famd", ink)
            // Every file of the text is gone, the list does not say so yet.
            runCatching { v.start(at = { if (it.main == "Mix.md" && it.state == MigrationItemState.REMOVED) throw MigrationKilled() }) }
            assertFalse(v.has("Mix.md") || v.has("Mix.famd"))
            v.drawElsewhere("Mix.pdf")
            v.expectMix(ink, v.bytes("Mix.famd"), "changed=$changed")
        }
    }

    /**
     * The same table as in check-fanote-convert.mjs (desktop): both must give the .famd to the same note. Where 11.3 is
     * unclear (null) nothing of the name is converted; before, the PDF got it.
     */
    @Test
    fun whoGetsTheFamdOfSeveralNotesOfOneName() {
        val md = mapOf("Mix.md" to "# Eins\n".encodeToByteArray())
        val markdown = mapOf("Mix.markdown" to "# Zwei\n".encodeToByteArray())
        val pdf = mapOf("Mix.pdf" to FanoteTestVault.pdfBytes)
        val rows = listOf(
            Triple(md + markdown + pdf, "# Eins\n", ".md"), Triple(md + markdown + pdf, "# Zwei\n", ".markdown"),
            Triple(md + markdown + pdf, "# Drei\n", null), Triple(md + markdown + pdf, "", null),
            Triple(md + markdown, "# Zwei\n", ".markdown"), Triple(md + markdown, "", ".md"),
            Triple(mapOf("Mix.md" to ByteArray(0)) + pdf, "", null),
        )
        for ((files, text, owner) in rows) for (late in listOf(false, true)) {
            val message = "${files.keys} \"$text\" ${if (late) "later" else "at once"}"
            val v = Vault()
            for ((path, bytes) in files) v.put(path, bytes)
            val famd = ch.fasrv.fanotes.famd.serializeFamd(text, ch.fasrv.fanotes.json.JsonValue.Obj(linkedMapOf()))
            if (late) assertFalse(v.start(open = files.keys).finished)
            v.put("Mix.famd", famd)
            assertTrue(v.start().finished, message)
            v.start()
            if (owner == null) {
                assertEquals(sortedSetOf<String>(), v.archives(), message)
                assertTrue((files.keys + "Mix.famd").all(v::has), message)
                assertEquals(famd, v.bytes("Mix.famd").decodeToString(), message)
                continue
            }
            val owners = v.archives().map(v::archive).filter { it.has(ENTRY_NOTE_FAMD) }
            assertEquals(listOf(owner), owners.map { if (it.manifest.kind == "pdf") ".pdf" else it.manifest.legacyExtension ?: ".md" }, message)
        }
    }

    @Test
    fun inkSavedWhileItsNoteIsConvertedGoesIntoTheArchive() {
        // At each step of the conversion: after the archive was written, and after it was checked.
        for (state in listOf(MigrationItemState.WRITTEN, MigrationItemState.VERIFIED)) for (companion in listOf(false, true)) {
            val v = pdfVault(companion)
            var drawn = false
            assertTrue(v.start(at = { item -> if (item.main == "Skript.pdf" && item.state == state && !drawn) { drawn = true; v.draw("Skript.pdf", 0.7) } }).finished)
            assertTrue(drawn)
            v.start()
            assertEquals(sortedSetOf("Andere.fanote", "Skript.fanote"), v.archives(), "$state $companion")
            // With ink there before, the backup of its first bytes stays beside that of the new ones.
            val backups = v.root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().walkTopDown().filter { it.name == "Skript.famd" }.toList()
            assertEquals(if (companion) 2 else 1, backups.size, "$state $companion")
            val archived = v.archive("Skript.fanote").read(ENTRY_NOTE_FAMD)
            assertEquals(1, backups.count { it.readBytes().contentEquals(archived) }, "$state $companion")
        }
    }

    @Test
    fun aKilledConversionFindsInkMadeBeforeTheNextStart() {
        for (state in listOf(MigrationItemState.WRITTEN, MigrationItemState.VERIFIED)) {
            val v = pdfVault()
            runCatching { v.start(at = { if (it.main == "Skript.pdf" && it.state == state) throw MigrationKilled() }) }
            v.draw("Skript.pdf")
            val famd = v.bytes("Skript.famd")
            v.finish("Skript.fanote")
            assertContentEquals(famd, v.archive("Skript.fanote").read(ENTRY_NOTE_FAMD), "$state")
        }
    }

    @Test
    fun aPdfAlreadyRemovedByAKilledRunComesBackForItsNewInk() {
        val v = pdfVault()
        runCatching { v.start(at = { if (it.main == "Skript.pdf" && it.state == MigrationItemState.VERIFIED) throw MigrationKilled() }) }
        // The kill came after the PDF was deleted, before the journal said so.
        val ink = Vault().apply { put("Skript.pdf", FanoteTestVault.pdfBytes); draw("Skript.pdf") }.bytes("Skript.famd")
        Files.delete(v.root.resolve("Skript.pdf"))
        v.put("Skript.famd", ink)
        v.finish("Skript.fanote")
        val note = v.archive("Skript.fanote")
        assertContentEquals(FanoteTestVault.pdfBytes, note.read(ENTRY_DOCUMENT_PDF))
        assertContentEquals(ink, note.read(ENTRY_NOTE_FAMD))
        assertEquals(listOf("Skript.pdf"), v.restored, "the sync is told that the file is back")
    }

    @Test
    fun anArchiveEditedMeanwhileIsNeverReplaced() {
        val v = pdfVault()
        runCatching { v.start(at = { if (it.main == "Skript.pdf" && it.state == MigrationItemState.VERIFIED) throw MigrationKilled() }) }
        val workspace = FanoteWorkspace(v.io, Files.createTempDirectory("fanote-ws").toFile(), FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }))
        workspace.editing("Skript.fanote") { session -> session.treeIo.write(side, "edited".encodeToByteArray()); workspace.markEdited(session) }
        workspace.close("Skript.fanote")
        v.draw("Skript.pdf")
        val ink = v.bytes("Skript.famd")
        v.start(); v.start()
        assertEquals("edited", v.archive("Skript.fanote").readText(ENTRY_SIDE_PAGES))
        val kept = v.archives().filter { it != "Andere.fanote" }.map(v::archive)
        assertTrue(kept.any { it.has(ENTRY_NOTE_FAMD) && it.read(ENTRY_NOTE_FAMD).contentEquals(ink) } || v.bytes("Skript.famd").contentEquals(ink))
    }

    @Test
    fun aNoteEditedMomentsAgoWaits() {
        val v = pdfVault()
        v.draw("Skript.pdf")
        val saved = Files.getLastModifiedTime(v.root.resolve("Skript.famd")).toMillis()
        val report = v.start(now = { saved + 2_000 })
        assertFalse(report.finished)
        assertEquals(1, report.skipped)
        assertTrue(v.has("Skript.pdf") && v.has("Skript.famd"))
        assertTrue(v.start(now = { saved + 60_000 }).finished)
        assertTrue(v.archive("Skript.fanote").has(ENTRY_NOTE_FAMD))
    }

    @Test
    fun aNoteThatVanishedLeavesNoAliasOrMetadataBehind() {
        val v = Vault().apply { put("Weg.md", "# Weg\n"); put("Weg.fanote", "x"); put(".fanotes/file-colors.json", """{"Weg.md":"red"}""") }
        v.firstStart("Weg.md")
        Files.delete(v.root.resolve("Weg.md"))
        assertTrue(v.start().finished)
        assertNull(noteAliases(v.io)["Weg.md"])
        assertTrue(assertNotNull(v.io.read(".fanotes/file-colors.json")).decodeToString().contains("Weg.md"))
    }
}
