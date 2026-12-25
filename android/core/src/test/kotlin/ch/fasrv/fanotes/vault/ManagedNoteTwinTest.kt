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
        val cases = listOf(vault("Hausaufgaben", "Meine Aufgaben von Hand\n", good), vault("Hausaufgaben", good.dropLast(12), good), vault("Hausaufgaben", tasks(task("a")), "Von Hand\n"))
        // Handwriting beside the old list has no place in the archive of the other.
        val drawn = vault("Hausaufgaben", tasks(task("a")), good).also { DirectoryVault(it).write("Hausaufgaben.famd", "{}".encodeToByteArray()) }
        for (root in cases + drawn) {
            val before = notes(root).associateWith { Files.readAllBytes(root.resolve(it)).toList() }
            run(root)
            assertEquals(before, notes(root).associateWith { Files.readAllBytes(root.resolve(it)).toList() })
        }
        assertEquals(emptyList(), removed)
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
}
