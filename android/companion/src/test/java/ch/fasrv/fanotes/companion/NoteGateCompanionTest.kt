package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.FanoteMigration
import ch.fasrv.fanotes.vault.MigrationSyncHooks
import ch.fasrv.fanotes.vault.VaultNode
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
    fun aRenameDuringTheConversionTakesTheArchive() = moving({ model, node -> model.renameNote(node, "Organelle") }, listOf("Organelle.fanote"))

    @Test
    fun aMoveDuringTheConversionTakesTheArchive() {
        fixture.write("Bio/.keep", "")
        moving({ model, node -> model.moveNote(node, "Bio") }, listOf("Bio"))
        assertTrue(File(fixture.vault, "Bio/Zelle.fanote").isFile)
        assertEquals(listOf(".keep", "Zelle.fanote"), File(fixture.vault, "Bio").list()!!.sorted())
    }

    @Test
    fun aDeleteDuringTheConversionTakesTheArchive() {
        moving({ model, node -> model.trashNote(node) }, emptyList())
        assertEquals("Zelle.fanote", CompanionGraph(fixture.app).store.listTrash().single().path)
    }

    private fun moving(act: (CompanionModel, VaultNode) -> Unit, after: List<String>) {
        note("Zelle")
        val model = fixture.model()
        val node = node(model, "Zelle.md")
        convertAndStop(model.graph)
        val before = files()
        act(model, node)
        linger()
        assertEquals("nothing moves while the conversion holds the note", before, files())
        finishConversion()
        settle("done") { model.message != null }
        assertEquals(after, files())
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
