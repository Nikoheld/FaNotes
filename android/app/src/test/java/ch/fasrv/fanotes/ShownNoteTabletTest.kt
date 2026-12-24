package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Delete, rename, move and duplicate act on the entry the list showed, or on the archive this device has just made from
 * it. An archive that only has the name (or stands in an old alias) can be another note: it is never touched.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ShownNoteTabletTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")
    private val release = CountDownLatch(1)
    private var conversion: Thread? = null

    private val again = "Der Eintrag ist nicht mehr so da, wie er angezeigt wurde. Die Liste ist neu geladen, bitte versuche es noch einmal."

    private val actions = listOf<Pair<String, (FaNotesViewModel) -> Unit>>(
        "delete" to { it.delete("Heft.md") },
        "rename" to { it.rename("Heft.md", "Neu") },
        "move" to { it.moveEntry("Heft.md", "Fach") },
        "duplicate" to { it.duplicateNote("Heft.md") },
        "delete several" to { it.deleteEntries(listOf("Heft.md")) },
        "move several" to { it.moveEntries(listOf("Heft.md"), "Fach") },
    )

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            idle()
            if (until()) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what, message ${message()}", until())
    }

    private lateinit var model: FaNotesViewModel
    private fun message() = if (::model.isInitialized) model.message.value else null

    private fun file(path: String) = File(graph.defaultRoot, path)
    private fun write(path: String, text: String) = file(path).apply { parentFile?.mkdirs() }.writeText(text)
    private fun archive(path: String, text: String): ByteArray =
        newMarkdownFanote(path.substringAfterLast('/').removeSuffix(".fanote"), text.toByteArray(), generator, "2026-11-02T08:00:00.000Z").also {
            file(path).apply { parentFile?.mkdirs() }.writeBytes(it)
        }

    private fun files() = graph.defaultRoot.walkTopDown().onEnter { !it.name.startsWith(".") }.filter { it.isFile }.map { it.relativeTo(graph.defaultRoot).path }.toSortedSet()
    private fun shown() = model.tree.value.map { it.path }.toSet()

    /** The list shows `Heft.md`; another note stays open. */
    private fun started() {
        write("Offen.md", "# Offen\n")
        write("Heft.md", "# Heft\n")
        file("Fach").mkdirs()
        graph.writeDesk(mapOf("last-open" to "Offen.md"))
        model = FaNotesViewModel(app)
        settle("the start") { model.open.value?.path == "Offen.md" && model.startupFinished && "Heft.md" in shown() }
        settle("quiet") { model.openJob?.isCompleted != false }
    }

    private fun refused(name: String, act: (FaNotesViewModel) -> Unit) {
        val before = files()
        model.message.value = null
        act(model)
        settle("$name answers") { model.message.value != null }
        assertEquals("$name changes no file", before, files())
        assertEquals(name, again, model.message.value)
        assertTrue("$name: nothing in the trash", graph.store.listTrash().isEmpty())
        assertNull(name, model.undoTrash.value)
        assertTrue("$name reloads the list", "Heft.md" !in shown() && "Heft.fanote" in shown())
        assertEquals("$name opens nothing", "Offen.md", model.open.value?.path)
    }

    @After fun end() { release.countDown() }

    @Test
    fun anIndependentArchiveOfTheSameNameIsNeverTouched() {
        started()
        // Another device deleted the shown note; a note of the same name that never was this one lies there.
        file("Heft.md").delete()
        val other = archive("Heft.fanote", "# Ein anderes Heft\n")
        for ((name, act) in actions) {
            refused(name, act)
            assertArrayEquals(name, other, file("Heft.fanote").readBytes())
        }
    }

    @Test
    fun anOldAliasDoesNotLeadToAnotherNote() {
        started()
        file("Heft.md").delete()
        val other = archive("Fach/Heft.fanote", "# Ein anderes Heft\n")
        archive("Heft.fanote", "# Noch eines\n")
        write(".fanotes/fanote-aliases.json", """{"v":1,"aliases":{"Heft.md":"Fach/Heft.fanote"}}""")
        for ((name, act) in actions) {
            refused(name, act)
            assertArrayEquals(name, other, file("Fach/Heft.fanote").readBytes())
        }
    }

    @Test
    fun severalPickedNotesStopAtTheOneThatIsGoneAndSaySo() {
        started()
        write("Anfang.md", "# Anfang\n")
        file("Heft.md").delete()
        archive("Heft.fanote", "# Ein anderes Heft\n")
        model.moveEntries(listOf("Anfang.md", "Heft.md"), "Fach")
        settle("the answer") { model.message.value == again }
        repeat(20) { idle(); Thread.sleep(5) }
        assertEquals(again, model.message.value)
        assertEquals(setOf("Fach/Anfang.md", "Heft.fanote", "Offen.md"), files())
        model.message.value = null
        model.deleteEntries(listOf("Fach/Anfang.md", "Heft.md"))
        settle("the answer") { model.message.value == again }
        repeat(20) { idle(); Thread.sleep(5) }
        assertEquals(again, model.message.value)
        assertEquals(setOf("Heft.fanote", "Offen.md"), files())
        assertEquals("Fach/Anfang.md", graph.store.listTrash().single().path)
    }

    @Test
    fun aFolderThatIsGoneIsRefused() {
        started()
        write("Alt/Blatt.md", "# Blatt\n")
        file("Alt").deleteRecursively()
        archive("Alt.fanote", "# Alt\n")
        val before = files()
        for (act in listOf<() -> Unit>({ model.delete("Alt") }, { model.rename("Alt", "Neu") }, { model.moveEntry("Alt", "Fach") })) {
            model.message.value = null
            act()
            settle("the answer") { model.message.value != null }
            assertEquals(again, model.message.value)
            assertEquals(before, files())
        }
    }

    private fun migration(hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) = FanoteMigration(
        graph.baseVault, File(app.noBackupFilesDir, "shown-test").apply { mkdirs() }, generator, hooks = hooks,
        inUse = { path -> path == "Offen.md" }, busyWaitMs = 0, gate = graph.noteGate,
    )

    private fun acted(name: String) {
        val after = when (name) {
            "delete", "delete several" -> setOf("Offen.md")
            "rename" -> setOf("Neu.fanote", "Offen.md")
            "duplicate" -> setOf("Heft Kopie.fanote", "Heft.fanote", "Offen.md")
            else -> setOf("Fach/Heft.fanote", "Offen.md")
        }
        settle("$name: ${files()}") { files() == after }
        if (name.startsWith("delete")) assertEquals("Heft.fanote", graph.store.listTrash().single().path)
        assertTrue("$name: ${model.message.value}", model.message.value != again)
    }

    /** What #2198 fixed: the action waits for the conversion and takes the archive, no second copy appears. */
    private fun duringTheConversion(name: String) {
        started()
        val stopped = CountDownLatch(1)
        val once = AtomicBoolean()
        val run = migration(object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                if (!once.compareAndSet(false, true)) return
                stopped.countDown()
                release.await(30, TimeUnit.SECONDS)
            }
        })
        val thread = Thread { run.run() }.apply { start() }
        conversion = thread
        assertTrue(stopped.await(20, TimeUnit.SECONDS))
        val before = files()
        actions.first { it.first == name }.second(model)
        repeat(40) { idle(); Thread.sleep(5) }
        assertEquals("nothing moves while the conversion holds the note", before, files())
        release.countDown()
        thread.join(20_000)
        acted(name)
    }

    @Test fun aDeleteDuringTheConversionTakesTheArchive() = duringTheConversion("delete")
    @Test fun aRenameDuringTheConversionTakesTheArchive() = duringTheConversion("rename")
    @Test fun aMoveDuringTheConversionTakesTheArchive() = duringTheConversion("move")
    @Test fun aDuplicateDuringTheConversionTakesTheArchive() = duringTheConversion("duplicate")

    /** The menu was open while the note was converted. */
    @Test
    fun aNoteConvertedSinceTheListWasReadIsStillFound() {
        started()
        migration().run()
        assertEquals(setOf("Heft.fanote", "Offen.md"), files())
        model.rename("Heft.md", "Neu")
        acted("rename")
    }

    @Test
    fun aNoteThatReplacedTheConvertedOneIsNotTouched() {
        started()
        migration().run()
        val other = archive("Heft.fanote", "# Ein anderes Heft\n")
        for ((name, act) in actions) {
            refused(name, act)
            assertArrayEquals(name, other, file("Heft.fanote").readBytes())
        }
    }

    @Test
    fun aDeletedNoteComesBackWhereItWas() {
        started()
        migration().run()
        model.delete("Heft.md")
        settle("the trash") { model.undoTrash.value != null }
        // Its old name is taken by another note meanwhile: undo brings back the deleted one and leaves that alone.
        write("Heft.md", "# Neues Heft\n")
        model.undoLastTrash()
        settle("the note") { model.open.value?.path?.startsWith("Heft") == true && model.open.value?.path != "Heft.md" }
        assertEquals("# Heft", model.markdown.value.trim())
        assertEquals("# Neues Heft\n", file("Heft.md").readText())
    }
}
