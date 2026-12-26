package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.parseJson
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * A working copy whose session.json was cut off holds saved work no note and no list shows. At the start it becomes a recovery
 * copy, once; a working copy without edits makes none, and neither the folder nor the vault changes.
 */
class KeptWorkTest {
    private val now = "2026-12-20T10:00:00.000Z"
    private val text = "Chemie/Säuren.fanote"
    private val ink = "Bio/Zelle.fanote"
    private val pdf = "Skript.fanote"
    private val cuts = listOf(0.0, 0.02, 0.2, 0.35, 0.5, 0.65, 0.8, 0.95)

    private inner class App(val root: Path = vault(), val work: File = temp("work"), val kept: File = temp("kept")) {
        val problems = ArrayList<Throwable>()
        val io = DirectoryVault(root)
        val recovery = NoteRecovery(kept)
        val workspace = FanoteWorkspace(io, work, FanoteWorkspaceOptions(FanoteTestVault.generator, { "Tablet" }, { true }, recovery = { recovery }, onProblem = { _, error -> problems += error }))
        val store = NoteStore(io, deviceName = { "Tablet" }, fanote = workspace)
        fun session() = work.walkTopDown().single { it.name == "session.json" }
        fun restart() = App(root, work, kept).also { it.workspace.recover() }
        fun copies() = recovery.list()
    }

    private fun temp(name: String) = Files.createTempDirectory("kept-$name").toFile()
    private fun vault(): Path = FanoteTestVault.build().also { root ->
        check(FanoteMigration(DirectoryVault(root), temp("migration"), FanoteTestVault.generator, now = { 1_765_000_000_000L }).run().finished)
    }

    private fun cut(file: File, part: Double) = file.readBytes().let { file.writeBytes(it.copyOf((it.size * part).toInt())) }
    private fun files(app: App) = FanoteTestVault.snapshot(app.root).mapValues { it.value.toList() } to
        FanoteTestVault.snapshot(app.work.toPath()).filterKeys { !it.endsWith("/recovered") }.mapValues { it.value.toList() }

    private fun edit(app: App, path: String, what: String) {
        val note = app.store.readNote(path)
        when (what) {
            "text" -> app.store.save(note, note.document, note.markdown + "\nNachtrag\n", now, guardDisk = true)
            "ink" -> {
                val drawing = InkSession(note.document)
                drawing.beginStroke()
                drawing.addSample(StrokePoint(0.3, 0.3, 1.0, 0.5, 0.0, 0.0, "pen"))
                drawing.addSample(StrokePoint(0.4, 0.35, 9.0, 0.5, 0.0, 0.0, "pen"))
                drawing.endStroke(StrokeStyle(color = "#123456"), now)
                app.store.save(note, drawing.document, note.markdown, now, guardDisk = true)
            }
            "box" -> app.store.save(note, note.document, note.markdown, now, guardDisk = true, payloadPatch = {
                it.put("textFields", parseJson("""[{"id":"tf","x":0.1,"y":0.1,"width":0.3,"text":"Feld","updatedAt":5}]"""))
            })
        }
    }

    private fun holds(app: App, what: String): Boolean {
        val work = app.recovery.read(app.copies().single())
        return when (what) {
            "text" -> "Nachtrag" in work.markdown!!
            "ink" -> work.document.strokes.any { it.color == "#123456" }
            else -> work.payload!!.array("textFields")!!.items.size == 1
        }
    }

    @Test
    fun savedWorkBecomesOneCopyWhereverTheFileIsCut() {
        for ((path, what) in listOf(text to "text", ink to "text", ink to "ink", ink to "box", pdf to "ink", pdf to "box")) for (part in cuts) {
            val name = "$path $what cut at $part"
            val app = App()
            edit(app, path, what)
            cut(app.session(), part)
            val before = files(app)
            val next = app.restart()
            val copy = next.copies().singleOrNull() ?: throw AssertionError("$name: ${next.copies().size} copies, ${next.problems}")
            assertTrue(copy.complete, name)
            assertEquals(path, copy.path, name)
            assertTrue(holds(next, what), name)
            val mark = next.recovery.read(copy).mark
            if (path == pdf) assertEquals(hash(FanoteTestVault.pdfBytes), assertNotNull(mark, name).hash, name)
            if (part >= 0.95) assertEquals(openVaultFanote(app.io, path)!!.use { it.manifest.created }, assertNotNull(mark, name).created, name)
            assertEquals(1, next.restart().copies().size, "$name: a second start")
            assertEquals(before, files(app), "$name: the folder and the vault stay")
        }
    }

    /** The note is opened again, worked on, and the file is cut off once more: the work of both times is there. */
    @Test
    fun everyWorkingCopyOfANoteKeepsItsOwnWork() {
        for (part in listOf(0.0, 0.2, 0.5, 0.95)) {
            val app = App()
            edit(app, ink, "text")
            cut(app.session(), part)
            val next = app.restart()
            val first = next.copies().single().file
            val bytes = first.readBytes()
            edit(next, ink, "ink")
            cut(next.work.walkTopDown().single { it.name == "session.json" && "-kept-" !in it.path }, part)
            val last = next.restart()
            assertEquals(2, last.copies().size, "cut at $part: ${last.problems}")
            assertTrue(bytes.contentEquals(first.readBytes()), "cut at $part: the first copy stays as it was")
            val works = last.copies().map { last.recovery.read(it) }
            assertEquals(1, works.count { "Nachtrag" in it.markdown!! }, "cut at $part")
            assertEquals(1, works.count { work -> work.document.strokes.any { it.color == "#123456" } }, "cut at $part")
            assertEquals(2, last.restart().copies().size, "cut at $part: a further start")
        }
    }

    @Test
    fun aWorkingCopyWithoutEditsMakesNone() {
        for (path in listOf(text, ink, pdf)) for (part in cuts) {
            val app = App()
            app.store.readNote(path)
            cut(app.session(), part)
            assertEquals(0, app.restart().copies().size, "$path cut at $part")
        }
    }

    /** The other device changed the note meanwhile: what the working copy was opened with still tells that nobody edited it. */
    @Test
    fun aNoteChangedElsewhereMakesNoCopyOfAWorkingCopyWithoutEdits() {
        val size = App().let { it.store.readNote(text); it.session().readText() }
        // From right behind the hash of all entries: in the list, inside a hash of it, and after it.
        val from = size.indexOf("\"baseHashes\"")
        assertTrue(from > 0)
        for (at in from..size.length - 2 step 7) {
            val app = App()
            app.store.readNote(text)
            app.root.resolve(text).toFile().writeBytes(newMarkdownFanote("Säuren", "# Säuren\n\nvon dort\n".toByteArray(), FanoteTestVault.generator, now))
            app.session().let { file -> file.writeText(file.readText().take(at)) }
            assertEquals(0, app.restart().copies().size, "cut at $at")
        }
    }

    /** Packed before the file was cut: the note holds it all, there is nothing to keep. */
    @Test
    fun workThatIsInTheNoteMakesNoCopy() {
        for (part in cuts) {
            val app = App()
            edit(app, text, "text")
            app.workspace.pack(text, force = true)
            cut(app.session(), part)
            assertEquals(0, app.restart().copies().size, "cut at $part")
        }
    }

    @Test
    fun aCopyTheUserDeletedDoesNotComeBack() {
        val app = App()
        edit(app, text, "text")
        cut(app.session(), 0.5)
        val next = app.restart()
        assertTrue(next.recovery.delete(next.copies().single()))
        assertEquals(0, next.restart().copies().size)
    }

    /** Opened before the next start: the folder moves aside, and its work is found there. */
    @Test
    fun aFolderThatMovedAsideIsFoundToo() {
        val app = App()
        edit(app, text, "text")
        cut(app.session(), 0.0)
        val opened = App(app.root, app.work, app.kept)
        opened.store.readNote(text)
        assertEquals(0, opened.copies().size)
        assertTrue(holds(opened.restart(), "text"))
    }

    /** Handwriting that cannot be read: no copy that looks whole, and everything stays. An empty text file is no work either. */
    @Test
    fun aDamagedWorkingCopyChangesNothing() {
        val app = App()
        edit(app, ink, "ink")
        cut(app.session(), 0.5)
        app.work.walkTopDown().single { it.name == "Zelle.famd" }.let { cut(it, 0.5) }
        val before = files(app)
        assertEquals(0, app.restart().copies().size)
        assertEquals(before, files(app))
        val empty = App()
        empty.store.readNote(text)
        cut(empty.session(), 0.0)
        empty.work.walkTopDown().single { it.name == "Säuren.md" }.let { it.writeBytes(ByteArray(it.length().toInt())) }
        assertEquals(0, empty.restart().copies().size)
    }

    /** Neither the note nor what it was opened with can be read: nothing is decided, the next start looks again. */
    @Test
    fun aNoteThatDoesNotAnswerDecidesNothing() {
        val app = App()
        edit(app, text, "text")
        cut(app.session(), 0.0)
        val file = app.root.resolve(text).toFile()
        val whole = file.readBytes()
        file.writeBytes(whole.copyOf(whole.size / 2))
        assertEquals(0, app.restart().copies().size)
        file.writeBytes(whole)
        assertTrue(holds(app.restart(), "text"))
    }

    /** A folder without a session.json was never opened. */
    @Test
    fun aHalfUnpackedFolderMakesNone() {
        val app = App()
        edit(app, text, "text")
        app.session().delete()
        assertNull(app.restart().copies().firstOrNull())
    }

    private fun hash(bytes: ByteArray) = bytes.inputStream().use { streamSha256(it).first }
}
