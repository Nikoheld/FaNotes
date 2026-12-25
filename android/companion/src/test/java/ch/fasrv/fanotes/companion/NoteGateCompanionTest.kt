package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.VaultNode
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.readManagedNote
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A note opened, moved or changed while the `.fanote` conversion replaces its files waits and takes the archive. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class NoteGateCompanionTest {
    private val fixture = ReaderFixture()
    private val release = CountDownLatch(1)
    private var conversion: Thread? = null

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        assertTrue("timed out: $what", done())
    }

    /** Gives a waiting action every chance to go on although it must not. */
    private fun linger() = repeat(40) { idle(); Thread.sleep(5) }

    private fun files() = fixture.vault.list().orEmpty().filter { it != ".fanotes" }.sorted()
    private fun note(name: String) = fixture.writeInkNote(name, "# $name\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1))))

    private fun migration(graph: CompanionGraph, hooks: MigrationSyncHooks = object : MigrationSyncHooks {}) = FanoteMigration(
        graph.baseVault, File(fixture.app.noBackupFilesDir, "gate-test").apply { mkdirs() }, graph.fanoteGenerator(),
        hooks = hooks, busyWaitMs = 0, gate = graph.noteGate,
        inUse = { path -> graph.busy.heldByOtherThan(CompanionGraph.PLANNER_HOLD_OWNER, path) },
    )

    /** Converts the vault on another thread and stops it while it holds its first note, before an old file goes. */
    private fun convertAndStop(graph: CompanionGraph) {
        val stopped = CountDownLatch(1)
        val once = AtomicBoolean()
        val run = migration(graph, object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                if (!once.compareAndSet(false, true)) return
                stopped.countDown()
                release.await(30, TimeUnit.SECONDS)
            }
        })
        conversion = Thread { run.run() }.apply { start() }
        assertTrue("the conversion reached the old files", stopped.await(20, TimeUnit.SECONDS))
    }

    private fun finishConversion() {
        release.countDown()
        conversion!!.join(20_000)
        assertTrue("the conversion ended", !conversion!!.isAlive)
    }

    /** The model's messages are translated; this test runs without the app that sets that up. */
    @Before fun language() = AppLanguage.install(fixture.app)

    @After fun end() { release.countDown() }

    private fun node(model: CompanionModel, path: String): VaultNode = model.graph.store.tree().first { it.path == path }

    @Test
    fun aNoteOpenedWhileItIsConvertedShowsUnderItsNewName() {
        note("Zelle")
        val model = fixture.model()
        convertAndStop(model.graph)
        model.openNote("Zelle.md")
        val editor = model.editor!!
        linger()
        assertTrue("the editor waits", editor.loading)
        assertNull(editor.note)

        finishConversion()
        settle("opened") { !editor.loading }
        assertNull(editor.error)
        assertEquals("Zelle.fanote", editor.path)
        assertEquals("Zelle.fanote", editor.note!!.path)
        assertEquals(1, editor.document!!.strokes.size)
        assertTrue("Zelle.fanote" in model.graph.busy)

        val session = editor.session!!
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.3 + i * 0.01, 0.4, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#202333"), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
        val closed = model.closeEditor()!!
        settle("closed") { closed.isCompleted }
        model.graph.packFanotes()
        assertEquals(listOf("Zelle.fanote"), files())
        assertEquals(2, fixture.open(fixture.model(), "Zelle.fanote").document!!.strokes.size)
    }

    @Test
    fun aRenameDuringTheConversionChangesNothingUntilTriedAgain() = duringConversion(rename) {
        assertEquals(listOf("Bio", "Organelle.fanote"), files())
    }

    @Test
    fun aMoveDuringTheConversionChangesNothingUntilTriedAgain() = duringConversion(move) {
        assertEquals(listOf("Bio"), files())
        assertEquals(listOf(".keep", "Zelle.fanote"), File(fixture.vault, "Bio").list()!!.sorted())
    }

    @Test
    fun aDuplicateDuringTheConversionChangesNothingUntilTriedAgain() = duringConversion(duplicate) {
        assertEquals(3, files().size)
        assertTrue("Zelle.fanote" in files())
    }

    @Test
    fun aDeleteDuringTheConversionChangesNothingUntilTriedAgain() = duringConversion(delete) {
        assertEquals(listOf("Bio"), files())
        assertEquals("Zelle.fanote", CompanionGraph(fixture.app).store.listTrash().single().path)
    }

    private val rename: (CompanionModel, VaultNode) -> Unit = { model, node -> model.renameNote(node, "Organelle") }
    private val move: (CompanionModel, VaultNode) -> Unit = { model, node -> model.moveNote(node, "Bio") }
    private val duplicate: (CompanionModel, VaultNode) -> Unit = { model, node -> model.duplicateNote(node) }
    private val delete: (CompanionModel, VaultNode) -> Unit = { model, node -> model.trashNote(node) }

    /** [act] on the row the user still sees waits for the conversion and then only says so; on the new row it works. */
    private fun duringConversion(act: (CompanionModel, VaultNode) -> Unit, afterSecondTry: () -> Unit) {
        fixture.write("Bio/.keep", "")
        note("Zelle")
        val model = fixture.model()
        val row = node(model, "Zelle.md")
        convertAndStop(model.graph)
        val before = files()
        act(model, row)
        linger()
        assertEquals("nothing moves while the conversion holds the note", before, files())
        finishConversion()
        settle("refused") { model.message != null && model.notes.any { it.path == "Zelle.fanote" } }
        assertEquals(t(R.string.note_changed_meanwhile), model.message)
        assertEquals(listOf("Bio", "Zelle.fanote"), files())
        assertTrue(model.graph.store.listTrash().isEmpty())

        model.message = null
        act(model, model.notes.single { it.path == "Zelle.fanote" })
        settle("done") { model.message != null }
        afterSecondTry()
    }

    @Test
    fun renameLeavesAnotherNoteOfTheNameAlone() = gone(rename, alias = false)

    @Test
    fun renameLeavesAnAliasedArchiveAlone() = gone(rename, alias = true)

    @Test
    fun moveLeavesAnotherNoteOfTheNameAlone() = gone(move, alias = false)

    @Test
    fun moveLeavesAnAliasedArchiveAlone() = gone(move, alias = true)

    @Test
    fun duplicateLeavesAnotherNoteOfTheNameAlone() = gone(duplicate, alias = false)

    @Test
    fun duplicateLeavesAnAliasedArchiveAlone() = gone(duplicate, alias = true)

    @Test
    fun deleteLeavesAnotherNoteOfTheNameAlone() = gone(delete, alias = false)

    @Test
    fun deleteLeavesAnAliasedArchiveAlone() = gone(delete, alias = true)

    /** The list still shows `Heft.md`, which another device has deleted; `Heft.fanote` is not what the user saw. */
    private fun gone(act: (CompanionModel, VaultNode) -> Unit, alias: Boolean) {
        fixture.write("Bio/.keep", "")
        note("Heft")
        val model = fixture.model()
        val row = node(model, "Heft.md")
        assertTrue(File(fixture.vault, "Heft.md").delete())
        File(fixture.vault, "Heft.famd").delete()
        val other = newMarkdownFanote("Heft", "# Ein anderes Heft\n".toByteArray(), model.graph.fanoteGenerator(), "2026-12-01T10:00:00.000Z")
        fixture.writeBytes("Heft.fanote", other)
        if (alias) fixture.write(".fanotes/fanote-aliases.json", """{"aliases":{"Heft.md":"Heft.fanote"}}""")

        act(model, row)
        settle("answered") { model.message != null }
        assertEquals(listOf("Bio", "Heft.fanote"), files())
        assertArrayEquals(other, File(fixture.vault, "Heft.fanote").readBytes())
        assertEquals(listOf(".keep"), File(fixture.vault, "Bio").list()!!.toList())
        assertTrue(model.graph.store.listTrash().isEmpty())
        assertEquals(t(R.string.note_changed_meanwhile), model.message)
        settle("list read again") { model.notes.any { it.path == "Heft.fanote" } && model.notes.none { it.path == "Heft.md" } }
    }

    @Test
    fun aTaskTickedDuringTheConversionLandsInTheArchive() {
        val task = HomeworkTask("t1", "Mathe", updatedAt = "2026-12-01T08:00:00.000Z")
        fixture.write("Hausaufgaben.md", serializeHomeworkMarkdown(HomeworkDocument(listOf(task))))
        val model = fixture.model()
        convertAndStop(model.graph)
        val tick = Thread { model.graph.setHomeworkDone("t1", true) }.apply { start() }
        tick.join(300)
        assertTrue("the tick waits", tick.isAlive)
        finishConversion()
        tick.join(20_000)
        assertEquals(listOf("Hausaufgaben.fanote"), files())
        assertTrue(parseHomeworkMarkdown(readManagedNote(model.graph.baseVault, "Hausaufgaben.md")!!.decodeToString()).tasks.single().done)
    }

    @Test
    fun aRestoreWaitsForTheConversionAndNeverTakesTheNameOfAnotherNote() {
        note("Zelle")
        fixture.write("Alt.md", "# Alt\n")
        val model = fixture.model()
        model.graph.store.trashEntry("Alt.md", "00000000-0000-4000-8000-000000000001", "2026-12-01T10:00:00.000Z")
        fixture.write("Alt.md", "# Neu\n")
        val entry = model.graph.store.listTrash().single().id
        convertAndStop(model.graph)
        val before = files()
        model.restoreNote(entry)
        linger()
        assertEquals("nothing is put back while the conversion holds a note", before, files())

        finishConversion()
        settle("restored") { model.message != null }
        assertEquals(t(R.string.note_restored), model.message)
        assertTrue(model.graph.store.listTrash().isEmpty())
        val texts = files().filter { it.startsWith("Alt") }.map { readManagedNote(model.graph.baseVault, it)!!.decodeToString().trim() }
        assertEquals("both notes are there", listOf("# Alt", "# Neu"), texts.sorted())
    }

    @Test
    fun calendarWritesDuringTheConversionLandInTheArchive() {
        val kept = CalendarEvent("keep", "personal", "Bleibt", "2026-12-28", "2026-12-28")
        val gone = CalendarEvent("gone", "personal", "Geht", "2026-12-29", "2026-12-29")
        fixture.write("Kalender.md", serializeCalendarMarkdown(emptyCalendar().copy(events = listOf(kept, gone))))
        val model = fixture.model()
        convertAndStop(model.graph)
        // One after the other, as the model runs its writes.
        val writes = Thread {
            model.graph.saveCalendarEvent(CalendarEvent("new", "personal", "Neu", "2026-12-30", "2026-12-30"))
            model.graph.deleteCalendarEvent("gone")
        }.apply { start() }
        writes.join(300)
        assertTrue("the writes wait", writes.isAlive)
        finishConversion()
        writes.join(20_000)
        assertEquals(listOf("Kalender.fanote"), files())
        val events = parseCalendarMarkdown(readManagedNote(model.graph.baseVault, "Kalender.md")!!.decodeToString()).events
        assertEquals(listOf("keep", "new"), events.map { it.id }.sorted())
    }

    /** The app's own conversion shares the gate: a note somebody holds stays as it is until released. */
    @Test
    fun theRolloutLeavesAHeldNoteAlone() {
        note("Zelle")
        val model = fixture.model()
        model.graph.fanoteQuietMs = 0
        model.graph.fanoteBusyWaitMs = 0
        val hold = model.graph.noteGate.hold(setOf("Zelle.md"))
        hold.take()
        kotlinx.coroutines.runBlocking(Dispatchers.IO) { model.graph.runFanoteRollout() }
        assertEquals(listOf("Zelle.famd", "Zelle.md"), files())
        hold.release()
        kotlinx.coroutines.runBlocking(Dispatchers.IO) { model.graph.runFanoteRollout() }
        assertEquals(listOf("Zelle.fanote"), files())
    }

    @Test
    fun aLoadThatFailsReleasesItsHold() {
        note("Zelle")
        val model = fixture.model()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        val editor = NoteEditorController(model.graph, scope, "Zelle.md", beforeParse = { error("synthetic") })
        settle("failed") { !editor.loading }
        assertNotNull(editor.error)
        migration(model.graph).run()
        assertEquals(listOf("Zelle.fanote"), files())
        scope.cancel()
    }

    @Test
    fun aLoadThatIsCancelledReleasesItsHold() {
        note("Zelle")
        val model = fixture.model()
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
        val reading = CountDownLatch(1)
        val go = CountDownLatch(1)
        val editor = NoteEditorController(model.graph, scope, "Zelle.md", beforeParse = { reading.countDown(); go.await(30, TimeUnit.SECONDS) })
        settle("reading") { reading.count == 0L }
        scope.cancel()
        go.countDown()
        settle("ended") { scope.coroutineContext[Job]!!.children.none() && !editor.loading }
        assertNull(editor.note)
        migration(model.graph).run()
        assertEquals(listOf("Zelle.fanote"), files())
    }
}
