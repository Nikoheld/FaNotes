package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertTrue

/** `Hausaufgaben.md` (or `Kalender.md`) beside `Hausaufgaben.fanote`: the apps show only the archive. */
class ManagedNoteTwinTest {
    private val made = "2026-12-01T10:00:00.000Z"
    private val removed = ArrayList<String>()
    private val hooks = object : MigrationSyncHooks {
        override fun legacyRemoved(legacy: String, archive: String) { removed += "$legacy > $archive" }
        override fun legacyRestored(legacy: String) { removed.removeAll { it.startsWith("$legacy > ") } }
    }

    private fun task(id: String, title: String = id, at: String = made) = HomeworkTask(id, title, createdAt = made, updatedAt = at)
    private fun tasks(vararg all: HomeworkTask) = serializeHomeworkMarkdown(HomeworkDocument(all.toList()))
    private fun event(id: String, title: String = id) = CalendarEvent(id, "school", title, "2026-05-04T10:00", "2026-05-04T11:00", allDay = false)
    private fun events(vararg all: CalendarEvent) = serializeCalendarMarkdown(emptyCalendar().copy(events = all.toList()))

    private fun vault(name: String, old: String, archive: String): Path = Files.createTempDirectory("twin").also { root ->
        DirectoryVault(root).write("$name.md", old.encodeToByteArray())
        DirectoryVault(root).write("$name.fanote", newMarkdownFanote(name, archive.encodeToByteArray(), FanoteTestVault.generator, made))
    }

    private fun run(root: Path, io: VaultIo = DirectoryVault(root), exclusive: (String, () -> Unit) -> Unit = { _, action -> action() }) =
        FanoteMigration(io, Files.createTempDirectory("twin-work").toFile(), FanoteTestVault.generator, hooks = hooks, busyWaitMs = 0, exclusive = exclusive).run()

    private fun notes(root: Path) = DirectoryVault(root).walkFiles().map { it.path }.filter { !it.startsWith(".") }.sorted()
    private fun text(root: Path, name: String) = readManagedNote(DirectoryVault(root), "$name.md")!!.decodeToString()
    private fun kept(root: Path) = Files.walk(root.resolve(FANOTE_LEGACY_BACKUP_DIR)).use { all -> all.filter { it.toString().endsWith(".md") }.map { Files.readString(it) }.toList() }

    @Test
    fun theArchiveTakesTheTasksOfTheOldFileInAndTheOldFileGoesToTheBackups() {
        val old = tasks(task("a"), task("both", "newer", "2026-12-03T10:00:00.000Z"))
        val here = vault("Hausaufgaben", old, tasks(task("b"), task("both")))
        val there = vault("Hausaufgaben", old, tasks(task("b"), task("both")))
        for (root in listOf(here, there)) {
            assertTrue(run(root).finished)
            assertEquals(listOf("Hausaufgaben.fanote"), notes(root))
            val all = parseHomeworkMarkdown(text(root, "Hausaufgaben")).tasks
            assertEquals(mapOf("a" to "a", "b" to "b", "both" to "newer"), all.associate { it.id to it.title })
            assertEquals(listOf(old), kept(root))
        }
        assertEquals(List(2) { "Hausaufgaben.md > Hausaufgaben.fanote" }, removed)
        // Two devices that do it at the same time have the same file: nothing to merge and no conflict copy.
        assertContentEquals(Files.readAllBytes(here.resolve("Hausaufgaben.fanote")), Files.readAllBytes(there.resolve("Hausaufgaben.fanote")))
        // Once more changes nothing.
        val before = Files.readAllBytes(here.resolve("Hausaufgaben.fanote"))
        run(here)
        assertContentEquals(before, Files.readAllBytes(here.resolve("Hausaufgaben.fanote")))
    }

    @Test
    fun theCalendarTakesItsEventsInAlsoOneThatDiffers() {
        val root = vault("Kalender", events(event("a"), event("both", "mine")), events(event("b"), event("both", "yours")))
        // Stopped after the archive was written, as often as it may be: the event that differs is there twice, not more.
        val inner = DirectoryVault(root)
        repeat(3) {
            run(root, object : VaultIo by inner {
                override fun delete(path: String) { if (path.endsWith(".md")) throw java.io.IOException("stopped") else inner.delete(path) }
            })
            assertEquals(listOf("Kalender.fanote", "Kalender.md"), notes(root))
        }
        assertEquals(emptyList(), removed)
        run(root)
        assertEquals(listOf("Kalender.fanote"), notes(root))
        val all = parseCalendarMarkdown(text(root, "Kalender")).events
        assertEquals(mapOf("b" to "b", "both" to "yours", "both-2" to "mine", "a" to "a"), all.associate { it.id to it.title })
        assertEquals(4, all.size)
    }

    @Test
    fun whatIsNotCertainStaysAsItIs() {
        val good = tasks(task("b"))
        // Handwriting beside the old list has no place in the archive of the other.
        val drawn = vault("Hausaufgaben", tasks(task("a")), good).also { DirectoryVault(it).write("Hausaufgaben.famd", "{}".encodeToByteArray()) }
        val damaged = vault("Hausaufgaben", tasks(task("a")), good).also { root ->
            Files.write(root.resolve("Hausaufgaben.fanote"), Files.readAllBytes(root.resolve("Hausaufgaben.fanote")).let { it.copyOf(it.size / 2) })
        }
        for (root in listOf(drawn, damaged)) {
            val before = notes(root).associateWith { Files.readAllBytes(root.resolve(it)).toList() }
            run(root)
            assertEquals(before, notes(root).associateWith { Files.readAllBytes(root.resolve(it)).toList() })
        }
        assertEquals(emptyList(), removed)
    }

    /** The merge refuses exactly these bytes: the old file becomes a note of its own, whole, and the list stays as it is. */
    @Test
    fun whatTheMergeRefusesBecomesANoteOfItsOwn() {
        val good = tasks(task("b"))
        for ((old, archive) in listOf("Meine Aufgaben von Hand\n" to good, good.dropLast(12) to good, tasks(task("a")) to "Von Hand\n")) {
            val root = vault("Hausaufgaben", old, archive)
            val before = Files.readAllBytes(root.resolve("Hausaufgaben.fanote"))
            run(root)
            assertEquals(listOf("Hausaufgaben (2).fanote", "Hausaufgaben.fanote"), notes(root))
            assertContentEquals(before, Files.readAllBytes(root.resolve("Hausaufgaben.fanote")))
            assertEquals(old, ch.fasrv.fanotes.fanote.openFanote(Files.readAllBytes(root.resolve("Hausaufgaben (2).fanote"))).read("note.md").decodeToString())
        }
    }

    @Test
    fun theOldFileStaysWhenTheArchiveCannotBeWrittenOrIsInUse() {
        val root = vault("Hausaufgaben", tasks(task("a")), tasks(task("b")))
        val before = Files.readAllBytes(root.resolve("Hausaufgaben.fanote"))
        val inner = DirectoryVault(root)
        run(root, object : VaultIo by inner {
            override fun write(path: String, bytes: ByteArray) { if (path.endsWith(".fanote")) throw java.io.IOException("full") else inner.write(path, bytes) }
        })
        // Says it wrote, and did not.
        run(root, object : VaultIo by inner {
            override fun write(path: String, bytes: ByteArray) { if (!path.endsWith(".fanote")) inner.write(path, bytes) }
        })
        run(root, exclusive = { _, _ -> throw IllegalStateException("unsaved changes") })
        assertEquals(listOf("Hausaufgaben.fanote", "Hausaufgaben.md"), notes(root))
        assertContentEquals(before, Files.readAllBytes(root.resolve("Hausaufgaben.fanote")))
        assertEquals(emptyList(), removed)
        run(root)
        assertEquals(listOf("Hausaufgaben.fanote"), notes(root))
    }

    /** The apps' lock: what the working copy holds is packed first, and a save meanwhile waits. */
    @Test
    fun theWorkingCopyIsPackedBeforeTheArchiveIsRead() {
        val root = vault("Hausaufgaben", tasks(task("a")), tasks(task("b")))
        val order = ArrayList<String>()
        run(root, exclusive = { path, action ->
            order += path
            writeManagedNote(DirectoryVault(root), "Hausaufgaben.md", tasks(task("b"), task("c")).encodeToByteArray(), FanoteTestVault.generator, "2026-12-04T10:00:00.000Z")
            action()
        })
        assertEquals(listOf("Hausaufgaben.fanote"), order)
        assertEquals(setOf("a", "b", "c"), parseHomeworkMarkdown(text(root, "Hausaufgaben")).tasks.map { it.id }.toSet())
    }

    /** An older app or another device wrote the old file again after the conversion: its state is the newer one, and it is one list still. */
    @Test
    fun anOldFileNewerThanTheArchiveIsUnitedWithItWithoutACopy() {
        val root = Files.createTempDirectory("twin")
        val io = DirectoryVault(root)
        io.write("Hausaufgaben.md", tasks(task("a"), task("b")).encodeToByteArray())
        assertTrue(run(root).finished)
        assertEquals(listOf("Hausaufgaben.fanote"), notes(root))
        io.write("Hausaufgaben.md", tasks(task("a"), task("b", "changed", "2026-12-24T10:00:00.000Z"), task("c", at = "2026-12-24T10:01:00.000Z")).encodeToByteArray())
        run(root)
        assertEquals(listOf("Hausaufgaben.fanote"), notes(root))
        assertEquals(mapOf("a" to "a", "b" to "changed", "c" to "c"), parseHomeworkMarkdown(text(root, "Hausaufgaben")).tasks.associate { it.id to it.title })
    }

    private val pdf = "%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n".encodeToByteArray()

    /** The apps read `Kalender.fanote` as the calendar: another note of the name gets the label of its kind, before and after the list is there. */
    @Test
    fun onlyTheListGetsTheArchiveNameOfTheCalendarOrTheTasks() {
        for (name in listOf("Kalender", "Hausaufgaben")) {
            val list = if (name == "Kalender") events(event("a")) else tasks(task("a"))
            val root = Files.createTempDirectory("twin")
            val io = DirectoryVault(root)
            io.write("$name.pdf", pdf)
            io.write("Schule/$name.pdf", pdf)
            run(root)
            assertEquals(listOf("$name (PDF).fanote", "Schule/$name.fanote"), notes(root))
            assertEquals(null, readManagedNote(io, "$name.md"))
            io.write("$name.md", list.encodeToByteArray())
            io.write("$name.markdown", "Andere Notiz\n".encodeToByteArray())
            io.write("$name.pdf", pdf)
            run(root)
            assertEquals(setOf("$name (Markdown).fanote", "$name (PDF 2).fanote", "$name (PDF).fanote", "$name.fanote", "Schule/$name.fanote"), notes(root).toSet())
            assertEquals(list, text(root, name))
        }
        val root = Files.createTempDirectory("twin")
        DirectoryVault(root).write("kalender.pdf", pdf)
        run(root)
        assertEquals(listOf("kalender (PDF).fanote"), notes(root))
    }

    /** A vault where it happened already: reading shows no list and changes nothing, a write into the PDF is refused, and it moves aside first. */
    @Test
    fun anotherNoteInThePlaceOfTheListMovesAsideBeforeTheListIsSaved() {
        val root = Files.createTempDirectory("twin")
        val io = DirectoryVault(root)
        val archive = newPdfFanote("Kalender", pdf, FanoteTestVault.generator, made)
        io.write("Kalender.fanote", archive)
        assertEquals(null, readManagedNote(io, "Kalender.md"))
        assertFailsWith<ManagedNameTakenException> { writeManagedNote(io, "Kalender.md", events(event("a")).encodeToByteArray(), FanoteTestVault.generator, made, createArchive = true) }
        assertEquals(listOf("Kalender.fanote"), notes(root))
        assertContentEquals(archive, io.read("Kalender.fanote"))
        // The rename fails: nothing is saved, nowhere, and the message names the note.
        val error = assertFailsWith<ManagedNameTakenException> { clearListName(io, "Kalender.md") { _, _ -> throw java.io.IOException("in use") } }
        assertEquals(CALENDAR_NAME_TAKEN, error.message)
        assertFailsWith<ManagedNameTakenException> { clearListName(io, "Kalender.md") { _, _ -> } }
        assertEquals(listOf("Kalender.fanote"), notes(root))
        val store = NoteStore(io, deviceName = { "Test" })
        clearListName(io, "Kalender.md") { path, name -> store.rename(path, name) }
        assertEquals("Kalender.fanote", writeManagedNote(io, "Kalender.md", events(event("a")).encodeToByteArray(), FanoteTestVault.generator, made, createArchive = true))
        assertEquals(listOf("Kalender (PDF).fanote", "Kalender.fanote"), notes(root))
        assertContentEquals(archive, io.read("Kalender (PDF).fanote"))
        assertEquals(events(event("a")), text(root, "Kalender"))
        // The list itself is never moved.
        clearListName(io, "Kalender.md") { _, _ -> throw AssertionError("the list is no other note") }
    }

    @Test
    fun aDamagedArchiveIsAnErrorAndNothingIsMoved() {
        val root = Files.createTempDirectory("twin")
        val io = DirectoryVault(root)
        val whole = newPdfFanote("Kalender", pdf, FanoteTestVault.generator, made)
        io.write("Kalender.fanote", whole.copyOf(whole.size / 2))
        assertEquals(ch.fasrv.fanotes.desk.UNREADABLE_MANAGED_NOTE_TEXT, readManagedNoteText(io, "Kalender.md"))
        assertTrue(runCatching { clearListName(io, "Kalender.md") { _, _ -> throw AssertionError("moved") } }.exceptionOrNull() is Exception)
        io.write("Kalender.md", events(event("a")).encodeToByteArray())
        run(root)
        assertEquals(listOf("Kalender.fanote", "Kalender.md"), notes(root))
    }

    /** The old list beside a PDF that has its archive's name: the PDF is renamed, the list moves in. Open in an editor, both stay. */
    @Test
    fun theConversionMovesTheOtherNoteAsideFirst() {
        val root = Files.createTempDirectory("twin")
        val io = DirectoryVault(root)
        val archive = newPdfFanote("Kalender", pdf, FanoteTestVault.generator, made)
        io.write("Kalender.fanote", archive)
        io.write("Kalender.md", events(event("a")).encodeToByteArray())
        assertEquals(events(event("a")), text(root, "Kalender"))
        fun convert(open: Boolean) = FanoteMigration(io, Files.createTempDirectory("twin-work").toFile(), FanoteTestVault.generator, hooks = hooks, busyWaitMs = 0, inUse = { open && it == "Kalender.fanote" }).run()
        convert(open = true)
        assertEquals(listOf("Kalender.fanote", "Kalender.md"), notes(root))
        convert(open = false)
        assertEquals(listOf("Kalender (PDF).fanote", "Kalender.fanote"), notes(root))
        assertContentEquals(archive, io.read("Kalender (PDF).fanote"))
        assertEquals(events(event("a")), text(root, "Kalender"))
    }

    @Test
    fun importRenameAndMoveGiveTheLabelOfTheKind() {
        val root = Files.createTempDirectory("twin")
        val io = DirectoryVault(root)
        val store = NoteStore(io, deviceName = { "Test" }, newArchiveGenerator = { FanoteTestVault.generator })
        val other = newPdfFanote("Kalender", pdf, FanoteTestVault.generator, made)
        val list = newMarkdownFanote("Kalender", events(event("a")).encodeToByteArray(), FanoteTestVault.generator, made)
        assertEquals("Kalender (PDF).fanote", store.importUniquePdf("", "Kalender.pdf", pdf))
        assertEquals("Kalender (PDF 2).fanote", store.importUniquePdf("", "Kalender.pdf", pdf))
        assertEquals("Schule/Kalender.fanote", store.importUniquePdf("Schule", "Kalender.pdf", pdf))
        assertEquals("Kalender (PDF 3).fanote", store.importFanote("", "Kalender.fanote", other, asArchive = true))
        assertEquals("Kalender (PDF 4).fanote", store.importFile("", "Kalender.fanote", other.inputStream(), 1_000_000))
        assertEquals("Kalender (PDF 5).fanote", store.moveEntry("Schule/Kalender.fanote", ""))
        assertEquals("Kalender (PDF 5).fanote", store.rename("Kalender (PDF 5).fanote", "Kalender"))
        io.write("Alt.fanote", other)
        assertEquals("Kalender (PDF 6).fanote", store.rename("Alt.fanote", "Kalender"))
        assertTrue(!io.exists("Kalender.fanote"))
        // The list itself may have its name, and nothing is ever put over it.
        assertEquals("Kalender.fanote", store.importFile("", "Kalender.fanote", list.inputStream(), 1_000_000))
        store.importFile("", "Kalender.fanote", list.inputStream(), 1_000_000)
        store.importUniquePdf("", "Kalender.pdf", pdf)
        assertContentEquals(list, io.read("Kalender.fanote"))
        // Where notes are still old files, a PDF keeps its name until it is converted.
        val old = NoteStore(DirectoryVault(Files.createTempDirectory("twin")), deviceName = { "Test" })
        assertEquals("Kalender.pdf", old.importUniquePdf("", "Kalender.pdf", pdf))
    }
}
