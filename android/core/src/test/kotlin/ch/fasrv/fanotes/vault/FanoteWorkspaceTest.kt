package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.NoteSyncKind
import ch.fasrv.fanotes.famd.fanoteIdentityBytes
import ch.fasrv.fanotes.famd.fanoteSyncKind
import ch.fasrv.fanotes.famd.noteSyncKind
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The working model on Android (FANOTE_FORMAT.md 7.2-7.5): a `.fanote` opens as an unpacked working copy, edits go
 * there, the archive is written at packs (deterministic, read back, never when nothing changed), the flag keeps
 * everything read-only when off, a killed app recovers its edits, and a note changed elsewhere is merged entry by entry
 * or kept as a conflict copy, never lost.
 */
class FanoteWorkspaceTest {
    private var clock = 1_765_000_000_000L
    private var flag = true

    private class Fixture(val root: Path, val io: DirectoryVault, val workspace: FanoteWorkspace, val store: NoteStore, val work: File)

    private fun fixture(root: Path = converted(), work: File = Files.createTempDirectory("fanote-work").toFile(), afterTemp: ((File) -> Unit)? = null, wrapIo: (DirectoryVault) -> VaultIo = { it }): Fixture {
        val io = DirectoryVault(root)
        val workspace = FanoteWorkspace(
            wrapIo(io), work,
            FanoteWorkspaceOptions(
                generator = FanoteTestVault.generator,
                deviceName = { "Tablet" },
                writable = { flag },
                now = { clock },
                afterTempWrite = afterTemp,
            ),
        )
        return Fixture(root, io, workspace, NoteStore(io, deviceName = { "Tablet" }, fanote = workspace), work)
    }

    private fun converted(): Path {
        val root = FanoteTestVault.build()
        val report = FanoteMigration(DirectoryVault(root), Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { 1_765_000_000_000L }).run()
        check(report.finished)
        return root
    }

    private fun bytes(f: Fixture, path: String) = Files.readAllBytes(f.root.resolve(path))

    @Test
    fun aNoteOpensEditsAndPacksIntoItsArchive() {
        val f = fixture()
        val before = bytes(f, "Chemie/Säuren.fanote")
        val note = f.store.readNote("Chemie/Säuren.fanote")
        assertEquals("Chemie/Säuren.fanote", note.path)
        assertEquals(NoteKind.MARKDOWN, note.kind)
        assertEquals("Säuren", note.title)
        assertTrue(note.markdown.contains("pH < 7"))
        val saved = f.store.save(note, note.document, note.markdown + "\nBasen: pH > 7", guardDisk = true)
        assertEquals("Chemie/Säuren.fanote", saved.path)
        // Nothing is written to the vault before the pack.
        assertContentEquals(before, bytes(f, "Chemie/Säuren.fanote"))
        clock += 20_000
        assertEquals(listOf("Chemie/Säuren.fanote"), f.workspace.duePacks())
        val packed = f.workspace.pack("Chemie/Säuren.fanote")
        assertIs<FanotePackResult.Written>(packed)
        val archive = openFanote(bytes(f, "Chemie/Säuren.fanote"))
        assertTrue(archive.readText(ENTRY_NOTE_MD).contains("Basen: pH > 7"))
        // The old preview stays and is marked stale; the desktop renders the new one.
        assertTrue(archive.manifest.preview!!.stale)
        assertContentEquals(openFanote(before).read(ENTRY_PREVIEW_PDF), archive.read(ENTRY_PREVIEW_PDF))
        assertEquals("android", archive.manifest.generator.platform)
        // A second pack with nothing new writes nothing.
        val stamp = Files.getLastModifiedTime(f.root.resolve("Chemie/Säuren.fanote"))
        assertEquals(FanotePackResult.Clean, f.workspace.pack("Chemie/Säuren.fanote", force = true))
        assertEquals(stamp, Files.getLastModifiedTime(f.root.resolve("Chemie/Säuren.fanote")))
        // Reading it again gives the edit.
        f.workspace.close("Chemie/Säuren.fanote")
        assertTrue(f.store.readNote("Chemie/Säuren.fanote").markdown.contains("Basen: pH > 7"))
    }

    @Test
    fun anEditOverAVersionFromElsewhereBecomesACopy() = editedInBothPlaces("Chemie/Säuren.fanote")

    /** Its save looks for a free name in the folder without a name: that failed, and the work stayed unsaved for good. */
    @Test
    fun anEditOverAVersionFromElsewhereBecomesACopyInTheTopFolderToo() = editedInBothPlaces("Oben.fanote")

    private fun editedInBothPlaces(path: String) {
        val f = fixture()
        f.io.write("Oben.fanote", newMarkdownFanote("Oben", "# Oben\n".toByteArray(), FanoteTestVault.generator, "2026-11-02T08:00:00.000Z"))
        val note = f.store.readNote(path)
        val other = fixture(root = f.root)
        val theirs = other.store.readNote(path)
        other.store.save(theirs, theirs.document, theirs.markdown + "\nvom anderen Gerät", guardDisk = true)
        clock += 20_000
        assertIs<FanotePackResult.Written>(other.workspace.pack(path))
        val copied = assertFailsWith<NoteChangedOnDiskException> { f.store.save(note, note.document, note.markdown + "\nmeine Worte", guardDisk = true) }
        val copy = openFanote(bytes(f, copied.conflictPath)).readText(ENTRY_NOTE_MD)
        assertTrue("meine Worte" in copy && "vom anderen Gerät" !in copy, copy)
        f.workspace.packAll()
        val kept = openFanote(bytes(f, path)).readText(ENTRY_NOTE_MD)
        assertTrue("vom anderen Gerät" in kept && "meine Worte" !in kept, kept)
        assertEquals(listOf(copied.conflictPath), f.io.list(path.substringBeforeLast('/', "")).map { it.path }.filter { "Konflikt" in it })
    }

    @Test
    fun withTheFlagOffANoteOpensButIsNeverWritten() {
        flag = false
        val f = fixture()
        val before = bytes(f, "Bio/Zelle.fanote")
        val note = f.store.readNote("Bio/Zelle.fanote")
        assertTrue(note.document.strokes.isNotEmpty())
        val error = assertFailsWith<IllegalStateException> { f.store.save(note, note.document, note.markdown + "x", guardDisk = true) }
        assertEquals(FANOTE_READ_ONLY_MESSAGE, error.message)
        assertEquals(FanotePackResult.Clean, f.workspace.pack("Bio/Zelle.fanote", force = true))
        f.workspace.packAll()
        assertContentEquals(before, bytes(f, "Bio/Zelle.fanote"))
    }

    @Test
    fun aKilledAppRecoversItsEditsAtTheNextStart() {
        val work = Files.createTempDirectory("fanote-work").toFile()
        val first = fixture(work = work)
        val note = first.store.readNote("Bio/Zelle.fanote")
        first.store.save(note, note.document, note.markdown + "\nNachtrag", guardDisk = true)
        // The process dies here: no pack. A new workspace over the same directory recovers it.
        val second = fixture(root = first.root, work = work)
        val results = second.workspace.recover()
        assertIs<FanotePackResult.Written>(results["Bio/Zelle.fanote"])
        assertTrue(openFanote(bytes(second, "Bio/Zelle.fanote")).readText(ENTRY_NOTE_MD).contains("Nachtrag"))
        assertEquals(0, work.listFiles()!!.size, "a clean session is removed")
    }

    @Test
    fun anUnreadableSessionIsKeptAndReported() {
        val work = Files.createTempDirectory("fanote-work").toFile()
        File(work, "broken").mkdirs()
        File(work, "broken/session.json").writeText("{ not json")
        val problems = ArrayList<String>()
        val io = DirectoryVault(converted())
        val workspace = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, writable = { true }, onProblem = { p, _ -> problems.add(p) }))
        workspace.recover()
        assertEquals(listOf("broken"), problems)
        assertTrue(File(work, "broken/session.json").exists())
    }

    @Test
    fun entriesChangedOnDifferentSidesAreMerged() {
        val f = fixture()
        // This device: the side pages of the PDF note, written where the editor writes them (through the overlay).
        val overlay = FanoteOverlayIo(f.io) { f.workspace }
        val note = f.store.readNote("Skript.fanote")
        assertEquals(NoteKind.PDF, note.kind)
        val sidePath = ".fanotes/pdf-side/Skript.fanote.famd"
        assertTrue(overlay.exists(sidePath))
        val side = overlay.read(sidePath)!!
        overlay.write(sidePath, side + "\n".toByteArray())
        // Another device: the note's own companion, synced into the vault meanwhile.
        val remote = replaceFanoteEntries(bytes(f, "Skript.fanote"), mapOf(ENTRY_NOTE_FAMD to (openFanote(bytes(f, "Skript.fanote")).read(ENTRY_NOTE_FAMD) + " ".toByteArray())), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-02T09:00:00.000Z")!!
        f.io.write("Skript.fanote", remote)
        val result = f.workspace.pack("Skript.fanote")
        assertIs<FanotePackResult.Merged>(result)
        val merged = openFanote(bytes(f, "Skript.fanote"))
        assertContentEquals(side + "\n".toByteArray(), merged.read(ENTRY_SIDE_PAGES))
        assertContentEquals(openFanote(remote).read(ENTRY_NOTE_FAMD), merged.read(ENTRY_NOTE_FAMD))
        assertContentEquals(FanoteTestVault.pdfBytes, merged.read(ENTRY_DOCUMENT_PDF))
    }

    /** A storage that says "not there" of a file its folder still lists, or one with an unfinished write. */
    @Test
    fun oneWrongNotThereLeavesNoCopyAndTheEditsLandInTheNote() {
        var lies = 0
        var unfinished = false
        val f = fixture(wrapIo = { inner ->
            object : VaultIo by inner {
                override fun exists(path: String) = if (path == "Bio/Zelle.fanote" && lies > 0) { lies--; false } else inner.exists(path)
                override fun hasUnfinishedWrite(path: String) = unfinished
            }
        })
        fun copies() = f.io.walkFiles().map { it.path }.filter { "(Konflikt " in it }
        val note = f.store.readNote("Bio/Zelle.fanote")
        f.store.save(note, note.document, note.markdown + "\nNachtrag", guardDisk = true)
        lies = 1
        assertFailsWith<java.io.IOException> { f.workspace.pack("Bio/Zelle.fanote") }
        assertEquals(emptyList(), copies())
        assertIs<FanotePackResult.Written>(f.workspace.pack("Bio/Zelle.fanote"))
        assertTrue(openFanote(bytes(f, "Bio/Zelle.fanote")).readText(ENTRY_NOTE_MD).contains("Nachtrag"))
        assertEquals(emptyList(), copies())
        // Gone, but a write of it is not finished: still no answer.
        val again = f.store.readNote("Bio/Zelle.fanote")
        f.store.save(again, again.document, again.markdown + "\nnoch einer", guardDisk = true)
        f.io.delete("Bio/Zelle.fanote")
        unfinished = true
        assertFailsWith<java.io.IOException> { f.workspace.pack("Bio/Zelle.fanote") }
        assertEquals(emptyList(), copies())
        // Really gone: one copy, with everything.
        unfinished = false
        val copy = assertIs<FanotePackResult.Conflict>(f.workspace.pack("Bio/Zelle.fanote")).copyPath
        assertEquals(listOf(copy), copies())
        assertTrue(openFanote(bytes(f, copy)).readText(ENTRY_NOTE_MD).contains("noch einer"))
        f.workspace.packAll()
        assertEquals(listOf(copy), copies())
    }

    /** A conflict copy says so in itself, a new value each time; the note's own file never does. */
    @Test
    fun aConflictCopyCarriesWrittenBack() {
        val f = fixture()
        fun mark(path: String) = openFanote(bytes(f, path)).manifest.unknownKeys[FANOTE_WRITTEN_BACK]
        fun copyOf(path: String): String {
            val note = f.store.readNote(path)
            f.store.save(note, note.document, note.markdown + "\nNachtrag", guardDisk = true)
            f.io.delete(path)
            return assertIs<FanotePackResult.Conflict>(f.workspace.pack(path)).copyPath
        }
        val first = copyOf("Bio/Zelle.fanote")
        val second = copyOf("Chemie/Säuren.fanote")
        assertFalse(f.io.exists("Bio/Zelle.fanote"))
        assertTrue(Regex("\"[0-9a-f]{16}\"").matches(mark(first)!!.stringify()))
        assertNotEquals(mark(first), mark(second))
        // It stays with the copy when the copy is edited.
        val note = f.store.readNote(first)
        f.store.save(note, note.document, note.markdown + "\nnoch einer", guardDisk = true)
        val before = mark(first)
        assertIs<FanotePackResult.Written>(f.workspace.pack(first))
        assertEquals(before, mark(first))
    }

    private fun pdfArchive(mark: String, created: String) = writeFanote(
        FanoteWriteInput(
            kind = FanoteKind.PDF.id, title = "Neu", created = created, modified = created, generator = FanoteTestVault.generator,
            entries = mapOf(ENTRY_DOCUMENT_PDF to (placeholderPreviewPdf() + "\n%$mark\n".toByteArray()), ENTRY_PREVIEW_PDF to placeholderPreviewPdf()),
            preview = FanotePreviewInput.Source(UNRENDERED_PREVIEW_SOURCE),
        ),
    ).bytes

    /** Another note, made later, took the file while this device had an edit in an entry of its own: both stay, whole. */
    @Test
    fun aLaterNoteOfTheSameNameIsNeverMergedWithTheWorkingCopy() {
        val f = fixture()
        f.io.write("Neu.fanote", pdfArchive("first", "2026-03-02T08:00:00.000Z"))
        f.store.readNote("Neu.fanote")
        val side = "synthetic side page\n".toByteArray()
        FanoteOverlayIo(f.io) { f.workspace }.write(".fanotes/pdf-side/Neu.fanote.famd", side)
        val another = pdfArchive("another", "2026-05-02T08:00:00.000Z")
        f.io.write("Neu.fanote", another)
        val copy = assertIs<FanotePackResult.Conflict>(f.workspace.pack("Neu.fanote")).copyPath
        assertContentEquals(another, bytes(f, "Neu.fanote"))
        val kept = openFanote(bytes(f, copy))
        assertContentEquals(side, kept.read(ENTRY_SIDE_PAGES))
        assertTrue(kept.read(ENTRY_DOCUMENT_PDF).decodeToString().contains("%first"))
        assertEquals("2026-03-02T08:00:00.000Z", kept.manifest.created)
        assertTrue(FANOTE_WRITTEN_BACK in kept.manifest.unknownKeys)
    }

    /** The two lists stay one note whatever their date says. */
    @Test
    fun aListWithAnotherDateIsStillMerged() = listOf("2026-05-02T08:00:00.000Z", "2026-01-02T08:00:00.000Z").forEach { date ->
        val f = fixture()
        val path = fanoteTwinOf(ch.fasrv.fanotes.desk.CALENDAR_NOTE_PATH)
        f.io.write(path, pdfArchive("first", "2026-03-02T08:00:00.000Z"))
        f.workspace.editing(path) { session ->
            java.io.File(session.dir, "extra").mkdirs()
            java.io.File(session.dir, "extra/x.txt").writeText("mine")
            f.workspace.markEdited(session)
        }
        f.io.write(path, pdfArchive("first", date))
        assertIs<FanotePackResult.Merged>(f.workspace.pack(path), date)
    }

    /** The same note, changed elsewhere, or one whose date nobody can read: an edit in an entry of its own goes into the file, which keeps its date. */
    @Test
    fun aMergeKeepsTheDateOfTheFileOnDisk() = listOf("2026-03-02T08:00:00.000Z", "unbekannt").forEach { date ->
        val f = fixture()
        f.io.write("Neu.fanote", pdfArchive("first", "2026-03-02T08:00:00.000Z"))
        f.store.readNote("Neu.fanote")
        val side = "synthetic side page\n".toByteArray()
        FanoteOverlayIo(f.io) { f.workspace }.write(".fanotes/pdf-side/Neu.fanote.famd", side)
        f.io.write("Neu.fanote", pdfArchive("another", date))
        assertIs<FanotePackResult.Merged>(f.workspace.pack("Neu.fanote"), date)
        val merged = openFanote(bytes(f, "Neu.fanote"))
        assertContentEquals(side, merged.read(ENTRY_SIDE_PAGES))
        assertTrue(merged.read(ENTRY_DOCUMENT_PDF).decodeToString().contains("%another"))
        assertEquals(date, merged.manifest.created)
    }

    /** The archive is replaced after it was hashed but before the working copy is extracted: the pack must still see a newer remote. */
    @Test
    fun anArchiveReplacedWhileTheWorkingCopyUnpacksIsMergedNotOverwritten() {
        var replace: (() -> Unit)? = null
        val f = fixture(wrapIo = { inner ->
            object : VaultIo by inner {
                override fun openInput(path: String): java.io.InputStream? {
                    val stream = inner.openInput(path) ?: return null
                    return object : java.io.FilterInputStream(stream) {
                        override fun close() {
                            super.close()
                            replace?.also { replace = null }?.invoke()
                        }
                    }
                }
            }
        })
        val original = bytes(f, "Skript.fanote")
        val remote = replaceFanoteEntries(original, mapOf(ENTRY_NOTE_FAMD to (openFanote(original).read(ENTRY_NOTE_FAMD) + " ".toByteArray())), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-02T09:00:00.000Z")!!
        replace = {
            val file = f.root.resolve("Skript.fanote")
            Files.write(file, remote)
            file.toFile().setLastModified(file.toFile().lastModified() + 60_000)
        }
        val overlay = FanoteOverlayIo(f.io) { f.workspace }
        f.store.readNote("Skript.fanote")
        val sidePath = ".fanotes/pdf-side/Skript.fanote.famd"
        val side = overlay.read(sidePath)!!
        overlay.write(sidePath, side + "\n".toByteArray())
        assertNull(replace, "the archive was replaced during the unpack")
        val result = f.workspace.pack("Skript.fanote")
        assertTrue(result is FanotePackResult.Merged || result is FanotePackResult.Conflict, result.toString())
        if (result is FanotePackResult.Merged) {
            assertContentEquals(openFanote(remote).read(ENTRY_NOTE_FAMD), openFanote(bytes(f, "Skript.fanote")).read(ENTRY_NOTE_FAMD))
        }
    }

    @Test
    fun theSameEntryChangedOnBothSidesKeepsBothVersions() {
        val f = fixture()
        val note = f.store.readNote("Chemie/Säuren.fanote")
        f.store.save(note, note.document, note.markdown + "\nlokal", guardDisk = true)
        val remote = replaceFanoteEntries(bytes(f, "Chemie/Säuren.fanote"), mapOf(ENTRY_NOTE_MD to "# Säuren\n\nentfernt\n".toByteArray()), FanoteTestVault.generator, "2026-12-02T09:00:00.000Z")!!
        f.io.write("Chemie/Säuren.fanote", remote)
        val result = f.workspace.pack("Chemie/Säuren.fanote")
        val copy = assertIs<FanotePackResult.Conflict>(result).copyPath
        assertTrue(copy.startsWith("Chemie/Säuren (Konflikt Tablet "), copy)
        assertTrue(copy.endsWith(".fanote"))
        assertContentEquals(remote, bytes(f, "Chemie/Säuren.fanote"))
        assertTrue(openFanote(bytes(f, copy)).readText(ENTRY_NOTE_MD).contains("lokal"))
    }

    @Test
    fun aNoteDeletedElsewhereWhileEditedHereBecomesAConflictCopy() {
        val f = fixture()
        val note = f.store.readNote("Bio/Blatt.fanote")
        f.store.save(note, note.document, note.markdown + "\nnoch da", guardDisk = true)
        Files.delete(f.root.resolve("Bio/Blatt.fanote"))
        val copy = assertIs<FanotePackResult.Conflict>(f.workspace.pack("Bio/Blatt.fanote")).copyPath
        val archive = openFanote(bytes(f, copy))
        assertTrue(archive.readText(ENTRY_NOTE_MD).contains("noch da"))
        assertTrue("pictures/${FanoteTestVault.WORKSHEET_ID}.png" in archive.names)
    }

    @Test
    fun aBrokenWriteNeverReplacesTheNote() {
        val root = converted()
        val f = fixture(root = root, afterTemp = { temp -> java.io.RandomAccessFile(temp, "rw").use { it.seek(temp.length() / 2); it.write(0x55) } })
        val before = bytes(f, "Chemie/Säuren.fanote")
        val note = f.store.readNote("Chemie/Säuren.fanote")
        f.store.save(note, note.document, note.markdown + "\nX", guardDisk = true)
        assertFailsWith<Exception> { f.workspace.pack("Chemie/Säuren.fanote") }
        assertContentEquals(before, bytes(f, "Chemie/Säuren.fanote"))
        assertTrue(f.workspace.hasChanges("Chemie/Säuren.fanote"), "the edit stays in the working copy")
    }

    @Test
    fun thePdfRendererGetsTheExtractedDocumentAndInkSavesIntoTheArchive() {
        val f = fixture()
        val note = f.store.readNote("Skript.fanote")
        val session = f.workspace.open("Skript.fanote")
        assertContentEquals(FanoteTestVault.pdfBytes, session.treeFile(session.pdfTreePath).readBytes())
        val strokes = note.document.strokes.size
        assertTrue(strokes > 0)
        f.store.save(note, note.document, note.markdown + "Notiz", guardDisk = true)
        assertIs<FanotePackResult.Written>(f.workspace.close("Skript.fanote"))
        assertNull(f.workspace.sessionIfOpen("Skript.fanote"))
        val reread = f.store.readNote("Skript.fanote")
        assertEquals(strokes, reread.document.strokes.size)
        assertContentEquals(FanoteTestVault.pdfBytes, openFanote(bytes(f, "Skript.fanote")).read(ENTRY_DOCUMENT_PDF))
    }

    @Test
    fun aWorksheetStoredInTheVaultIsPulledIntoTheArchive() {
        val f = fixture()
        val stored = f.store.storeImageWorksheet("Bild.png", byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 9, 9), "image/png")
        val note = f.store.readNote("Chemie/Säuren.fanote")
        f.store.save(note, note.document, note.markdown + "\n<!-- fanotes-worksheet:${stored.id} -->\n", guardDisk = true)
        assertIs<FanotePackResult.Written>(f.workspace.pack("Chemie/Säuren.fanote"))
        val archive = openFanote(bytes(f, "Chemie/Säuren.fanote"))
        assertTrue(archive.names.any { it.startsWith("pictures/${stored.id}.") && !it.endsWith(".json") }, archive.names.toString())
    }

    /** A story archive (desktop `Name.story/` folder, FANOTE_FORMAT.md 3.1) is known, syncs and opens read-only. */
    @Test
    fun aStoryArchiveIsKnownSyncsAndOpensReadOnly() {
        val f = fixture()
        val preview = placeholderPreviewPdf()
        val story = writeFanote(
            FanoteWriteInput(
                "story", "Roman", "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z", FanoteGenerator("FaNotes", "2026.12.3", "linux"),
                mapOf("story.json" to "{}".toByteArray(), "scenes/a.md" to "Szene\n".toByteArray(), ENTRY_PREVIEW_PDF to preview),
                FanotePreviewInput.Current,
            ),
        ).bytes
        f.io.write("Roman.fanote", story)
        assertEquals(FanoteKind.STORY, openFanote(story).kind)
        assertFalse(openFanote(story).readOnly)
        assertEquals(NoteSyncKind.PRESENT, fanoteSyncKind(story))
        assertNotNull(fanoteIdentityBytes(story))
        assertNull(readFanoteNoteSnapshot(f.io, "Roman.fanote"))
        val note = f.store.readNote("Roman.fanote")
        assertEquals(NoteKind.PDF, note.kind)
        assertTrue(f.workspace.open("Roman.fanote").readOnly)
        assertEquals(FanotePackResult.ReadOnly, f.workspace.pack("Roman.fanote", force = true))
        assertContentEquals(story, bytes(f, "Roman.fanote"))
    }

    // --- FANOTE-REVIEW-1 ------------------------------------------------------------------------------------------

    /** Blocker 7: an edit that lands while the archive is written stays an edit; it is never taken as packed. */
    @Test
    fun anEditMadeWhileThePackWritesIsNotLost() {
        var edit: (() -> Unit)? = null
        val f = fixture(afterTemp = { edit?.invoke(); edit = null })
        val path = "Chemie/Säuren.fanote"
        val note = f.store.readNote(path)
        f.store.save(note, note.document, note.markdown + "\nerste", guardDisk = true)
        val session = f.workspace.sessionIfOpen(path)!!
        val file = session.treeFile(session.mainTreePath)
        edit = { file.writeText(file.readText() + "\nwährend des Packens\n") }
        assertIs<FanotePackResult.Written>(f.workspace.pack(path))
        assertFalse(openFanote(bytes(f, path)).readText(ENTRY_NOTE_MD).contains("während des Packens"), "not in this pack")
        assertTrue(session.dirty, "the edit made during the pack is still to be packed")
        // Leaving the note packs it; the working copy goes only once everything is in the archive.
        assertIs<FanotePackResult.Written>(f.workspace.close(path))
        val text = openFanote(bytes(f, path)).readText(ENTRY_NOTE_MD)
        assertTrue(text.contains("erste") && text.contains("während des Packens"), text)
        assertNull(f.workspace.sessionIfOpen(path))
    }

    /** Blocker 7: a working copy with edits whose dirty mark is missing is never thrown away when the note changed. */
    @Test
    fun openingANoteChangedElsewhereKeepsEditsEvenWithoutTheirMark() {
        val f = fixture()
        val path = "Chemie/Säuren.fanote"
        f.store.readNote(path)
        val session = f.workspace.sessionIfOpen(path)!!
        val file = session.treeFile(session.mainTreePath)
        file.writeText(file.readText() + "\nunmarkiert\n")
        val remote = replaceFanoteEntries(bytes(f, path), mapOf(ENTRY_NOTE_MD to "# Säuren\n\nanderswo\n".toByteArray()), FanoteTestVault.generator, "2026-12-02T09:00:00.000Z")!!
        f.io.write(path, remote)
        f.workspace.open(path)
        val copies = Files.list(f.root.resolve("Chemie")).map { it.fileName.toString() }.filter { it.startsWith("Säuren (Konflikt") }.toList()
        assertEquals(1, copies.size, copies.toString())
        assertTrue(openFanote(bytes(f, "Chemie/${copies.single()}")).readText(ENTRY_NOTE_MD).contains("unmarkiert"))
        assertContentEquals(remote, bytes(f, path))
    }

    /** A save into a working copy that was packed and removed fails instead of landing where nobody packs it. */
    @Test
    fun aWriteIntoAClosedWorkingCopyFails() {
        val f = fixture()
        val path = "Chemie/Säuren.fanote"
        f.store.readNote(path)
        val session = f.workspace.sessionIfOpen(path)!!
        f.workspace.close(path)
        val error = assertFailsWith<IllegalStateException> { session.treeIo.write(session.mainTreePath, "verloren".toByteArray()) }
        assertEquals(FANOTE_SESSION_CLOSED_MESSAGE, error.message)
        assertFalse(session.dir.exists())
    }

    /** High: text boxes and highlights of a worksheet the archive already holds are saved into the archive. */
    @Test
    fun worksheetRecordsAreSavedIntoTheArchiveAfterTheFirstPack() {
        val f = fixture()
        val overlay = FanoteOverlayIo(f.io) { f.workspace }
        val stored = f.store.storeImageWorksheet("Bild.png", byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 9, 9), "image/png")
        val path = "Chemie/Säuren.fanote"
        val note = f.store.readNote(path)
        f.store.save(note, note.document, note.markdown + "\n<!-- fanotes-worksheet:${stored.id} -->\n", guardDisk = true)
        assertIs<FanotePackResult.Written>(f.workspace.pack(path))
        val record = ".fanotes/worksheets/${stored.id}.json"
        assertTrue(f.io.exists(record), "the vault keeps its copy for other notes")
        val withBoxes = """{"schemaVersion":1,"kind":"image","id":"${stored.id}","textBoxes":[{"text":"Mitochondrium"}]}""".toByteArray()
        overlay.write(record, withBoxes)
        assertContentEquals(withBoxes, overlay.read(record), "the editor reads back what it saved")
        assertIs<FanotePackResult.Written>(f.workspace.pack(path))
        assertContentEquals(withBoxes, openFanote(bytes(f, path)).read("pictures/${stored.id}.json"))
        assertContentEquals(withBoxes, bytes(f, record), "legacy notes showing it see the same")
    }

    /** High: edits of a note whose archive cannot be read any more become a conflict copy, never stuck. */
    @Test
    fun editsOfANoteWhoseArchiveBecameUnreadableAreKeptAsACopy() {
        val f = fixture()
        val path = "Chemie/Säuren.fanote"
        val note = f.store.readNote(path)
        f.store.save(note, note.document, note.markdown + "\ngerettet", guardDisk = true)
        f.io.write(path, "kein Archiv".toByteArray())
        val copy = assertIs<FanotePackResult.Conflict>(f.workspace.pack(path)).copyPath
        assertTrue(openFanote(bytes(f, copy)).readText(ENTRY_NOTE_MD).contains("gerettet"))
        assertContentEquals("kein Archiv".toByteArray(), bytes(f, path), "the unreadable file is left alone")
        assertNull(f.workspace.sessionIfOpen(path))
    }

    /** Medium: edits made while the flag was on still reach the archive after it was switched off. */
    @Test
    fun editsMadeBeforeTheFlagWentOffAreStillPacked() {
        val f = fixture()
        val path = "Chemie/Säuren.fanote"
        val note = f.store.readNote(path)
        f.store.save(note, note.document, note.markdown + "\nvor dem Ausschalten", guardDisk = true)
        flag = false
        assertIs<FanotePackResult.Written>(f.workspace.pack(path))
        assertTrue(openFanote(bytes(f, path)).readText(ENTRY_NOTE_MD).contains("vor dem Ausschalten"))
        // Nothing new can be edited without the flag.
        val reread = f.store.readNote(path)
        assertFailsWith<IllegalStateException> { f.store.save(reread, reread.document, reread.markdown + "neu", guardDisk = true) }
    }

    /** Medium: a working copy whose session.json cannot be read is moved aside when the note opens, never deleted. */
    @Test
    fun aWorkingCopyThatCannotBeReopenedIsKeptAside() {
        val work = Files.createTempDirectory("fanote-work").toFile()
        val first = fixture(work = work)
        val path = "Chemie/Säuren.fanote"
        val note = first.store.readNote(path)
        first.store.save(note, note.document, note.markdown + "\nim Arbeitsordner", guardDisk = true)
        val dir = first.workspace.sessionIfOpen(path)!!.dir
        File(dir, "session.json").writeText("{ kaputt")
        val second = fixture(root = first.root, work = work)
        assertTrue(second.store.readNote(path).markdown.contains("pH < 7"))
        val kept = work.walkTopDown().filter { it.isFile && it.readText().contains("im Arbeitsordner") && !it.startsWith(dir) }.toList()
        assertTrue(kept.isNotEmpty(), work.walkTopDown().toList().toString())
    }

    @Test
    fun renameAndTrashPackFirstAndMoveTheOneFile() {
        val f = fixture()
        val note = f.store.readNote("Chemie/Säuren.fanote")
        f.store.save(note, note.document, note.markdown + "\nvor dem Umbenennen", guardDisk = true)
        val renamed = f.store.rename("Chemie/Säuren.fanote", "Säuren und Basen")
        assertEquals("Chemie/Säuren und Basen.fanote", renamed)
        assertTrue(openFanote(bytes(f, renamed)).readText(ENTRY_NOTE_MD).contains("vor dem Umbenennen"))
        val tree = f.store.tree()
        val chemie = tree.first { it.name == "Chemie" }
        assertTrue(chemie.children.any { it.path == renamed && it.kind == NoteKind.MARKDOWN })
        assertEquals(NoteKind.PDF, tree.first { it.path == "Skript.fanote" }.kind)
        f.store.trashEntry(renamed, "t1", "2026-12-02T10:00:00.000Z")
        assertFalse(Files.exists(f.root.resolve(renamed)))
        assertEquals(renamed, f.store.restoreTrash("t1"))
        val copy = f.store.duplicateNote(renamed, "2026-12-03T10:00:00.000Z")
        // The same content, as a note of its own: a link of the first never takes the copy for it.
        val original = openFanote(bytes(f, renamed))
        val duplicate = openFanote(bytes(f, copy))
        assertEquals(original.manifest.contentHash, duplicate.manifest.contentHash)
        assertEquals("2026-12-03T10:00:00.000Z", duplicate.manifest.created)
        assertEquals(original.manifest.modified, duplicate.manifest.modified)
    }

    @Test
    fun homeworkAndCalendarAreReadAndWrittenInsideTheirArchives() {
        val f = fixture()
        assertEquals("Hausaufgaben.fanote", managedNotePath(f.io, "Hausaufgaben.md"))
        assertEquals("# Hausaufgaben\n", readManagedNote(f.io, "Hausaufgaben.md")!!.decodeToString())
        val written = writeManagedNote(f.io, "Hausaufgaben.md", "# Hausaufgaben\n\n- [ ] Mathe\n".toByteArray(), FanoteTestVault.generator, "2026-12-02T10:00:00.000Z")
        assertEquals("Hausaufgaben.fanote", written)
        assertEquals("# Hausaufgaben\n\n- [ ] Mathe\n", readManagedNote(f.io, "Hausaufgaben.md")!!.decodeToString())
        assertFalse(Files.exists(f.root.resolve("Hausaufgaben.md")))
        // A legacy vault keeps its legacy file.
        val legacy = DirectoryVault(Files.createTempDirectory("legacy"))
        assertEquals("Hausaufgaben.md", writeManagedNote(legacy, "Hausaufgaben.md", "x".toByteArray(), FanoteTestVault.generator, "2026-12-02T10:00:00.000Z"))
        assertEquals("x", readManagedNote(legacy, "Hausaufgaben.md")!!.decodeToString())
    }

    /**
     * Re-review M2: the task screen writes `note.md` of a converted note while the editor saves the same note. The
     * close of the working copy and the read-modify-write of the archive are one locked step: the editor's save waits
     * and lands on the new archive (no conflict copy, nothing overwritten).
     */
    @Test
    fun aManagedWriteClosesAndWritesTheArchiveInOneLockedStep() {
        val f = fixture()
        val path = "Hausaufgaben.fanote"
        val note = f.store.readNote(path)
        f.store.save(note, note.document, "# Hausaufgaben\n\n- [ ] Bio\n", guardDisk = true)
        val editorSaved = java.util.concurrent.CountDownLatch(1)
        var editor: Thread? = null
        val io = object : VaultIo by f.io {
            override fun read(path: String): ByteArray? {
                if (path == "Hausaufgaben.fanote" && editor == null) {
                    // The editor saves while the task screen reads the archive it is about to change.
                    editor = Thread {
                        val open = f.store.readNote(path)
                        f.store.save(open, open.document, open.markdown.trimEnd() + "\n- [ ] Chemie\n", guardDisk = true)
                        editorSaved.countDown()
                    }.also { it.start() }
                    editorSaved.await(500, java.util.concurrent.TimeUnit.MILLISECONDS)
                }
                return f.io.read(path)
            }
        }
        val written = writeManagedNoteClosing(f.workspace, io, "Hausaufgaben.md", "# Hausaufgaben\n\n- [x] Bio\n- [ ] Mathe\n", FanoteTestVault.generator, "2026-12-02T10:00:00.000Z", writable = true)
        assertEquals(path, written)
        editor!!.join(10_000)
        assertEquals(0L, editorSaved.count, "the editor's save went through")
        clock += 20_000
        assertIs<FanotePackResult.Written>(f.workspace.close(path))
        val text = openFanote(bytes(f, path)).readText(ENTRY_NOTE_MD)
        assertEquals(listOf("# Hausaufgaben", "- [x] Bio", "- [ ] Mathe", "- [ ] Chemie"), text.lines().filter { it.isNotBlank() }, "the save landed on the task screen's write")
        val copies = Files.list(f.root).use { files -> files.map { it.fileName.toString() }.filter { it.startsWith("Hausaufgaben") }.toList() }
        assertEquals(listOf(path), copies, "no conflict copy")
    }

    /** Desktop re-review 2: a `.fanote` received into `Mit mir geteilt/` is stored legacy even with archives allowed. */
    @Test
    fun aFanoteImportedIntoTheSharedInboxStaysLegacy() {
        val f = fixture()
        val bytes = newMarkdownFanote("Geteilt", "# Geteilt\n\nvon Ada\n".toByteArray(), FanoteTestVault.generator, "2026-12-02T10:00:00.000Z")
        val shared = f.store.importFanote("$SHARED_INBOX_FOLDER/Ada", "Geteilt.fanote", bytes, asArchive = true)
        assertFalse(isFanotePath(shared), shared)
        assertTrue(Files.exists(f.root.resolve(shared)))
        assertTrue(Files.readString(f.root.resolve(shared)).contains("von Ada"))
        // Elsewhere the same import stays an archive.
        val own = f.store.importFanote("Bio", "Geteilt.fanote", bytes, asArchive = true)
        assertTrue(isFanotePath(own), own)
    }

    @Test
    fun syncGuardsJudgeArchivesByTheirContent() {
        val generator = FanoteTestVault.generator
        fun archive(entries: Map<String, ByteArray>, kind: String = "markdown", preview: ByteArray = placeholderPreviewPdf(), source: String = UNRENDERED_PREVIEW_SOURCE) =
            writeFanote(FanoteWriteInput(kind, "T", "2026-12-01T00:00:00.000Z", "2026-12-01T00:00:00.000Z", generator, entries + (ENTRY_PREVIEW_PDF to preview), FanotePreviewInput.Source(source))).bytes
        val present = archive(mapOf(ENTRY_NOTE_MD to "# Text\n".toByteArray()))
        val blank = archive(mapOf(ENTRY_NOTE_MD to ByteArray(0)))
        val pdf = archive(mapOf(ENTRY_DOCUMENT_PDF to FanoteTestVault.pdfBytes, ENTRY_NOTE_FAMD to ByteArray(0)), kind = "pdf")
        assertEquals(NoteSyncKind.PRESENT, noteSyncKind("a.fanote", present))
        assertEquals(NoteSyncKind.BLANK, noteSyncKind("a.fanote", blank))
        assertEquals(NoteSyncKind.PRESENT, fanoteSyncKind(pdf))
        assertEquals(NoteSyncKind.UNREADABLE, noteSyncKind("a.fanote", "PK\u0003\u0004 not really".toByteArray()))
        val damaged = present.copyOf().also { it[it.size / 2] = (it[it.size / 2].toInt() xor 0x40).toByte() }
        assertEquals(NoteSyncKind.UNREADABLE, noteSyncKind("a.fanote", damaged))
        // A new preview alone is not a new note: the identity is the content hash.
        val otherPreview = archive(mapOf(ENTRY_NOTE_MD to "# Text\n".toByteArray()), preview = FanoteTestVault.pdfBytes)
        assertNotEquals(present.toList(), otherPreview.toList())
        assertContentEquals(fanoteIdentityBytes(present), fanoteIdentityBytes(otherPreview))
        assertNull(fanoteIdentityBytes(damaged))
        // Opening and closing a note rewrites its page statistics and timestamps: that is no edit, on any device.
        fun famdWith(markdown: String, opens: Int, updatedAt: String): ByteArray {
            val payload = ch.fasrv.fanotes.famd.emptyFamdPayload(updatedAt)
            payload.put("pageStats", ch.fasrv.fanotes.json.jsonObject("version" to ch.fasrv.fanotes.json.JsonValue.Num("1", 1.0), "openCount" to ch.fasrv.fanotes.json.JsonValue.Num(opens.toString(), opens.toDouble())))
            return ch.fasrv.fanotes.famd.serializeFamd(markdown, payload).toByteArray()
        }
        val visitedOnce = archive(mapOf(ENTRY_NOTE_FAMD to famdWith("# Skizze\n", 1, "2026-12-07T08:00:00.000Z")), kind = "famd")
        val visitedTwice = archive(mapOf(ENTRY_NOTE_FAMD to famdWith("# Skizze\n", 2, "2026-12-07T09:30:00.000Z")), kind = "famd")
        val edited = archive(mapOf(ENTRY_NOTE_FAMD to famdWith("# Skizze\n\nneu\n", 2, "2026-12-07T09:30:00.000Z")), kind = "famd")
        assertNotEquals(visitedOnce.toList(), visitedTwice.toList())
        assertContentEquals(fanoteIdentityBytes(visitedOnce), fanoteIdentityBytes(visitedTwice))
        assertNotEquals(fanoteIdentityBytes(visitedOnce)!!.toList(), fanoteIdentityBytes(edited)!!.toList())
    }

    @Test
    fun peekingAtNotesNeverUnpacksThemAndOldPathsFindTheirArchive() {
        val f = fixture()
        val peeked = f.store.peekNote("Bio/Zelle.fanote")
        assertTrue(f.workspace.openPaths().isEmpty(), "previews, tags and search open no working copy")
        assertEquals(NoteKind.PDF, f.store.peekNote("Skript.fanote").kind)
        val read = f.store.readNote("Bio/Zelle.fanote")
        assertEquals("Bio/Zelle.fanote", peeked.path)
        assertEquals(read.markdown, peeked.markdown)
        assertEquals(read.document.strokes.size, peeked.document.strokes.size)
        // A link or reminder from before the conversion opens the archive (and the numbered one by its alias).
        assertEquals("Bio/Zelle.fanote", convertedPathOf(f.io, "Bio/Zelle.md"))
        assertEquals("Mix (2).fanote", convertedPathOf(f.io, "Mix.md"))
        assertEquals("Chemie/Säuren.fanote", f.store.readNote("Chemie/Säuren.md").path)
        assertNull(convertedPathOf(f.io, "Nirgends.md"))
    }

    @Test
    fun statisticsAndSearchReadTheEntriesWithoutThePdf() {
        val f = fixture()
        val parts = assertNotNull(readFanoteParts(f.io, "Skript.fanote"))
        assertEquals(FanoteKind.PDF, parts.kind)
        assertNotNull(parts.famd)
        assertEquals(FanoteTestVault.pdfBytes.size.toLong(), parts.pdfSize)
        assertNotNull(parts.pdfRange)
        assertTrue(fanoteNoteText(f.io, "Chemie/Säuren.fanote")!!.contains("pH < 7"))
        val entry = f.io.list("").first { it.path == "Skript.fanote" }
        assertEquals(FanoteKind.PDF, fanoteKindOf(f.io, entry))
        val sources = ch.fasrv.fanotes.desk.docSources(f.io.walkFiles())
        assertTrue(sources.any { it.path == "Skript.fanote" && it.fanote })
    }
    /**
     * Measurement (printed, see the PR): opening a PDF note with a 50 MB PDF as a working copy (hash of the archive,
     * streamed extraction, the editor's read of the companion) and packing an edit. Heap growth stays small.
     */
    @Test
    fun aFiftyMegabytePdfNoteOpensAndPacksWithoutAMemorySpike() {
        val root = Files.createTempDirectory("fanote-50mb")
        val chunk = ByteArray(1024 * 1024) { (it * 131 % 251).toByte() }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }
        java.io.FileOutputStream(root.resolve("Gross.pdf").toFile()).use { out -> repeat(50) { out.write(chunk) } }
        Files.writeString(root.resolve("Gross.famd"), "Notiz\n")
        val conversion = FanoteMigration(DirectoryVault(root), Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator).run()
        check(conversion.finished) { conversion.failed.toString() }
        val f = fixture(root = root)
        val runtime = Runtime.getRuntime()
        System.gc()
        val before = runtime.totalMemory() - runtime.freeMemory()
        val openStart = System.nanoTime()
        val note = f.store.readNote("Gross.fanote")
        val openMs = (System.nanoTime() - openStart) / 1_000_000
        val afterOpen = runtime.totalMemory() - runtime.freeMemory()
        assertEquals(NoteKind.PDF, note.kind)
        f.store.save(note, note.document, note.markdown + "neu", guardDisk = true)
        val packStart = System.nanoTime()
        assertIs<FanotePackResult.Written>(f.workspace.pack("Gross.fanote"))
        val packMs = (System.nanoTime() - packStart) / 1_000_000
        val afterPack = runtime.totalMemory() - runtime.freeMemory()
        val growth = maxOf(afterOpen, afterPack) - before
        println("FANOTE-MEASURE 50MB pdf note working copy: open=${openMs} ms, pack=${packMs} ms, heap growth=${growth / 1024} KiB, archive=${Files.size(root.resolve("Gross.fanote"))} B")
        assertTrue(growth < 32L * 1024 * 1024, "heap grew by $growth bytes")
        root.toFile().deleteRecursively()
    }

    /** "Frühere Versionen" of a converted note: listed under the path the store names, kept before a restore, moved along. */
    @Test
    fun theHistoryOfAnArchiveIsFoundKeptAndMoved() {
        val f = fixture()
        val path = "Chemie/Säuren.fanote"
        val note = f.store.readNote(path)
        f.store.keepInHistory(note)
        val listed = listNoteHistory(f.io, f.store.historyPath(note))
        assertEquals(1, listed.size)
        assertEquals(note.markdown.trimEnd(), readNoteHistory(f.io, f.store.historyPath(note), listed.single().id).content.trimEnd())
        val saved = f.store.save(note, note.document, note.markdown + "\nneu\n", "2026-12-25T10:00:00.000Z")
        f.store.keepInHistory(saved)
        assertEquals(2, listNoteHistory(f.io, f.store.historyPath(saved)).size)
        f.workspace.pack(path)
        val moved = f.store.rename(path, "Laugen")
        assertEquals(2, listNoteHistory(f.io, f.store.historyPath(f.store.readNote(moved))).size)
    }
}
