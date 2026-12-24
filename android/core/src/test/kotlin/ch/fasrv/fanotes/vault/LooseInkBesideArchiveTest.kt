package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * An old desktop (2026.12.2-beta.4) wrote new strokes of a converted note to a loose `Heft.famd` beside `Heft.fanote`.
 * Such a file reaches the tablet by an update or the sync. The archive keeps its name and every stroke; a loose file
 * that says something else is a note of its own beside it, once.
 */
class LooseInkBesideArchiveTest {
    private val now = "2026-12-01T08:00:00.000Z"
    private val inkId = "0f9a1c2e-1111-4222-8333-944455556666"
    private val root: Path = Files.createTempDirectory("fanote-loose")
    private val io = DirectoryVault(root)
    private var clock = 1_765_000_000_000L
    private val workspace = FanoteWorkspace(
        io, Files.createTempDirectory("fanote-work").toFile(),
        FanoteWorkspaceOptions(generator = FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, now = { clock }),
    )
    private val store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace)

    private fun with(document: InkDocument, from: Int, count: Int): InkDocument {
        val session = InkSession(document)
        for (index in from until from + count) {
            val x = 0.05 + (index % 40) * 0.02
            val y = 0.05 + (index / 40) * 0.03
            session.beginStroke()
            session.addSample(StrokePoint(x, y, 1.0, 0.5, 0.0, 0.0, "pen"))
            session.addSample(StrokePoint(x + 0.01, y + 0.01, 9.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(color = "#2457d6"), now)
        }
        return session.document
    }

    /** Writes `<stem>.md` and `<stem>.famd` as an old app did. */
    private fun oldNote(stem: String, document: InkDocument, id: String = inkId) {
        val plain = NoteStore(io, deviceName = { "Old" })
        plain.save(OpenNote("$stem.md", NoteKind.MARKDOWN, stem, "# Heft\n", document, emptyFamdPayload(now), emptyList(), id), document, "# Heft\n", now)
    }

    private fun migration(open: String? = null) =
        FanoteMigration(io, Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { clock }, busyWaitMs = 0, inUse = { it == open })
    private fun convert(open: String? = null): MigrationReport = migration(open).run()

    private fun strokes(path: String) = store.readNote(path).document.strokes.size
    private fun notes() = root.toFile().walkTopDown().filter { it.isFile && !it.relativeTo(root.toFile()).path.startsWith(".") }
        .map { it.relativeTo(root.toFile()).path }.toSortedSet().toList()

    private fun archiveOf(document: InkDocument): ByteArray {
        oldNote("Heft", document)
        assertTrue(convert().finished)
        assertEquals(listOf("Heft.fanote"), notes())
        clock += 60_000
        return Files.readAllBytes(root.resolve("Heft.fanote"))
    }

    /** A loose file as the old desktop left it: made in another place, moved beside the archive. */
    private fun loose(document: InkDocument, text: Boolean = false, id: String = inkId) {
        oldNote("tmp", document, id)
        Files.move(root.resolve("tmp.famd"), root.resolve("Heft.famd"))
        if (text) Files.move(root.resolve("tmp.md"), root.resolve("Heft.md")) else Files.delete(root.resolve("tmp.md"))
    }

    private fun startsAgain(expected: List<String>) = repeat(3) {
        clock += 60_000
        assertEquals(0, convert().converted)
        assertEquals(expected, notes())
    }

    private val written = with(newInkDocument("Heft", "dots", now), 0, 400)

    @Test
    fun aStrokeOnAFreshlyConvertedNoteGoesIntoItsArchive() {
        oldNote("Heft", written)
        val before = store.readNote("Heft.md")
        assertTrue(convert().finished)
        // The editor may still ask for the old name.
        for ((round, path) in listOf("Heft.md", "Heft.famd", "Heft.fanote").withIndex()) {
            val note = store.readNote(path)
            assertEquals("Heft.fanote", note.path)
            assertEquals(400 + round, note.document.strokes.size)
            store.save(note, with(note.document, 400 + round, 1), note.markdown, now, guardDisk = true)
            clock += 60_000
            workspace.pack("Heft.fanote")
            workspace.close("Heft.fanote")
            assertEquals(listOf("Heft.fanote"), notes())
            assertEquals(401 + round, strokes("Heft.fanote"))
        }
        // A note read before the conversion and saved after it: whole, in a copy.
        runCatching { store.save(before, with(before.document, 400, 1), before.markdown, now, guardDisk = true) }
        assertEquals(403, strokes("Heft.fanote"))
        for (file in notes().filter { it.endsWith(".md") }) assertEquals(401, NoteStore(io).readNote(file).document.strokes.size, file)
    }

    @Test
    fun aLooseFileWithOnlyTheNewestStrokeNeverTakesTheArchivesPlace() {
        val archive = archiveOf(written)
        loose(with(newInkDocument("Heft", "dots", now), 400, 1))
        assertTrue(convert().finished)
        assertEquals(listOf("Heft (2).fanote", "Heft.fanote"), notes())
        assertContentEquals(archive, Files.readAllBytes(root.resolve("Heft.fanote")))
        assertEquals(1, strokes("Heft (2).fanote"))
        assertEquals(400, strokes("Heft.md"))
        startsAgain(listOf("Heft (2).fanote", "Heft.fanote"))
    }

    @Test
    fun aLooseFileWithEveryStrokeAndOneMoreLosesNothing() {
        val archive = archiveOf(written)
        loose(with(written, 400, 1))
        assertTrue(convert().finished)
        assertContentEquals(archive, Files.readAllBytes(root.resolve("Heft.fanote")))
        assertEquals(401, strokes("Heft (2).fanote"))
        startsAgain(listOf("Heft (2).fanote", "Heft.fanote"))
    }

    @Test
    fun theOldNameStaysWithTheArchiveWhenTextAndInkArrive() {
        archiveOf(written)
        // An older version and the desktop wrote no line for a note that kept its name.
        Files.deleteIfExists(root.resolve(FANOTE_ALIASES_PATH))
        loose(with(newInkDocument("Heft", "dots", now), 400, 1), text = true)
        assertTrue(convert().finished)
        assertEquals(400, strokes("Heft.fanote"))
        assertEquals(1, strokes("Heft (2).fanote"))
        assertEquals("Heft.fanote", store.readNote("Heft.md").path)
    }

    @Test
    fun aLooseFileTheArchiveHoldsAlreadyIsNoSecondNote() {
        archiveOf(written)
        Files.write(root.resolve("Heft.famd"), openFanote(Files.readAllBytes(root.resolve("Heft.fanote"))).read(ENTRY_NOTE_FAMD))
        assertTrue(convert().finished)
        assertEquals(listOf("Heft.fanote"), notes())
        assertFalse(io.exists("Heft.famd"))
    }

    /** The handwriting inside the archive, put beside it once more. */
    private fun sameInkAgain(): ByteArray =
        openFanote(Files.readAllBytes(root.resolve("Heft.fanote"))).read(ENTRY_NOTE_FAMD).also { Files.write(root.resolve("Heft.famd"), it) }

    @Test
    fun theOldNameGoesWithAnotherNoteThatHadIt() {
        archiveOf(written)
        Files.deleteIfExists(root.resolve(FANOTE_ALIASES_PATH))
        loose(with(newInkDocument("Heft", "dots", now), 400, 1), text = true, id = "1f9a1c2e-1111-4222-8333-944455556666")
        assertTrue(convert().finished)
        assertEquals("Heft (2).fanote", store.readNote("Heft.md").path)
        assertEquals(400, strokes("Heft.fanote"))
    }

    @Test
    fun aRemovedLeftoverIsInTheBackupAndConvertBackGivesOneNote() {
        val archive = archiveOf(written)
        val ink = sameInkAgain()
        assertTrue(convert().finished)
        assertContentEquals(archive, Files.readAllBytes(root.resolve("Heft.fanote")))
        // The first conversion backed its own files up, this run the leftover.
        val backups = root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().walkTopDown().filter { it.name == "Heft.famd" }.toList()
        assertEquals(2, backups.size)
        for (backup in backups) assertContentEquals(ink, backup.readBytes())
        startsAgain(listOf("Heft.fanote"))
        assertTrue(migration().revert().failed.isEmpty())
        assertEquals(listOf("Heft.famd", "Heft.md"), notes())
        assertContentEquals(ink, Files.readAllBytes(root.resolve("Heft.famd")))
    }

    @Test
    fun anOpenLeftoverStaysUntilItIsClosed() {
        archiveOf(written)
        sameInkAgain()
        convert(open = "Heft.famd")
        assertEquals(listOf("Heft.famd", "Heft.fanote"), notes())
        convert()
        assertEquals(listOf("Heft.fanote"), notes())
    }

    @Test
    fun theSamePdfPutThereAgainIsANoteOfItsOwn() {
        Files.write(root.resolve("Skript.pdf"), FanoteTestVault.pdfBytes)
        assertTrue(convert().finished)
        Files.write(root.resolve("Skript.pdf"), FanoteTestVault.pdfBytes)
        assertTrue(convert().finished)
        assertEquals(listOf("Skript (2).fanote", "Skript.fanote"), notes())
    }

    @Test
    fun theSameLeftoverArrivingAgainMakesOneCopyOnly() {
        archiveOf(written)
        loose(with(newInkDocument("Heft", "dots", now), 400, 1))
        val leftover = Files.readAllBytes(root.resolve("Heft.famd"))
        repeat(3) {
            Files.write(root.resolve("Heft.famd"), leftover)
            assertTrue(convert().finished)
            assertEquals(listOf("Heft (2).fanote", "Heft.fanote"), notes())
            clock += 60_000
        }
        assertEquals(400, strokes("Heft.fanote"))
        assertEquals(1, strokes("Heft (2).fanote"))
        // Another stroke since: that is not in any archive yet.
        loose(with(newInkDocument("Heft", "dots", now), 400, 2))
        assertTrue(convert().finished)
        assertEquals(listOf("Heft (2).fanote", "Heft (3).fanote", "Heft.fanote"), notes())
        assertEquals(2, strokes("Heft (3).fanote"))
    }

    /**
     * The desktop's cases for a loose `.famd` beside an archive (`planCompanion`). The tablet joins nothing: whatever the
     * loose file says, the archive stays as it is, and the loose file is whole in a copy, a second look adds nothing.
     */
    @Test
    fun noCaseOfTheDesktopChangesTheArchiveHere() {
        val fixture = java.io.File("../../fanotes/scripts/fixtures/fanote-companion-cases.json")
        val data = ch.fasrv.fanotes.json.parseJson(fixture.readText()) as ch.fasrv.fanotes.json.JsonValue.Obj
        val markdown = data.string("markdown")!!
        val cases = data.array("cases")!!.items.map { it as ch.fasrv.fanotes.json.JsonValue.Obj }
        assertEquals(20, cases.size)
        for ((index, case) in cases.withIndex()) {
            val stem = "Fall$index"
            fun put(ending: String, text: String) = Files.write(root.resolve(stem + ending), text.encodeToByteArray())
            put(".md", markdown)
            put(".famd", ch.fasrv.fanotes.famd.serializeFamd(markdown, case.obj("held")!!))
            assertTrue(convert().finished)
            val archive = Files.readAllBytes(root.resolve("$stem.fanote"))
            val loose = ch.fasrv.fanotes.famd.serializeFamd(case.string("looseText") ?: markdown, case.obj("loose")!!).encodeToByteArray()
            repeat(2) {
                Files.write(root.resolve("$stem.famd"), loose)
                assertTrue(convert().finished)
                assertEquals(listOf("$stem (2).fanote", "$stem.fanote"), notes().filter { it.startsWith("$stem.") || it.startsWith("$stem ") }, case.string("name"))
                assertContentEquals(archive, Files.readAllBytes(root.resolve("$stem.fanote")), case.string("name"))
                assertContentEquals(loose, openFanote(Files.readAllBytes(root.resolve("$stem (2).fanote"))).read(ENTRY_NOTE_FAMD), case.string("name"))
            }
        }
    }
}
