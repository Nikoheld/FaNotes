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
    private fun oldNote(stem: String, document: InkDocument) {
        val plain = NoteStore(io, deviceName = { "Old" })
        plain.save(OpenNote("$stem.md", NoteKind.MARKDOWN, stem, "# Heft\n", document, emptyFamdPayload(now), emptyList(), inkId), document, "# Heft\n", now)
    }

    private fun convert(): MigrationReport =
        FanoteMigration(io, Files.createTempDirectory("mig").toFile(), FanoteTestVault.generator, now = { clock }, busyWaitMs = 0).run()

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
    private fun loose(document: InkDocument, text: Boolean = false) {
        oldNote("tmp", document)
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
}
