package ch.fasrv.fanotes

import android.os.Looper
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldForm
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.desk.writeNoteTextFields
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultEntry
import ch.fasrv.fanotes.vault.VaultIo
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.cancel
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** WorkManager has no startup initializer under Robolectric; the app's own start needs it. */
open class TestFaNotesApplication : FaNotesApplication() {
    // A test runs the `.fanote` conversion itself: a round of the app's own clock would race with it.
    override val convertsAtStart: Boolean get() = false

    private val handlerBefore = Thread.getDefaultUncaughtExceptionHandler()
    private var ownHandler: Thread.UncaughtExceptionHandler? = null

    override fun onCreate() {
        // One WorkManager per test JVM: Robolectric makes a new application per test, WorkManager stays.
        runCatching { androidx.work.WorkManager.initialize(this, androidx.work.Configuration.Builder().setExecutor { it.run() }.build()) }
        super.onCreate()
        ownHandler = Thread.getDefaultUncaughtExceptionHandler()
    }

    /**
     * Robolectric calls it after each test. An app ends with its process, but here all tests of a shard share one: the handler for
     * uncaught errors holds the one before it, and the work that packs open notes never ends. Either kept the application of every
     * test, with its catalog and certificates, until the memory was full.
     */
    override fun onTerminate() {
        graph.scope.cancel()
        graph.engine.close()
        // A handler somebody else has set since stays.
        if (Thread.getDefaultUncaughtExceptionHandler() === ownHandler) Thread.setDefaultUncaughtExceptionHandler(handlerBefore)
        super.onTerminate()
    }
}

/** A vault whose reads and writes of one path can be held, to land an edit while the editor reads or writes. */
class GatedVault(private val inner: VaultIo) : VaultIo by inner {
    @Volatile var holdRead: String? = null
    @Volatile var holdWrite: String? = null
    @Volatile var failWrites: (String) -> Boolean = { false }
    val entered = CountDownLatch(1)
    val release = CountDownLatch(1)
    /** Held reads and writes that went on after the release. */
    @Volatile var finished = 0

    override fun read(path: String): ByteArray? {
        if (path != holdRead) return inner.read(path)
        hold()
        return try { inner.read(path) } finally { finished += 1 }
    }

    override fun write(path: String, bytes: ByteArray) {
        if (failWrites(path)) throw java.io.IOException("No space left on device")
        if (path != holdWrite) return inner.write(path, bytes)
        hold()
        try { inner.write(path, bytes) } finally { finished += 1 }
    }

    private fun hold() {
        entered.countDown()
        release.await(10, TimeUnit.SECONDS)
    }
}

class UnreachableVault : VaultIo {
    private fun gone(): Nothing = throw java.io.IOException("Der Ordner konnte nicht gelesen werden.")
    override fun read(path: String): ByteArray? = gone()
    override fun write(path: String, bytes: ByteArray) = gone()
    override fun delete(path: String) = gone()
    override fun move(from: String, to: String) = gone()
    override fun exists(path: String): Boolean = gone()
    override fun mtime(path: String): Long = gone()
    override fun size(path: String): Long = gone()
    override fun list(directory: String): List<VaultEntry> = gone()
    override fun walkFiles(): List<VaultEntry> = gone()
    override fun mkdir(path: String) = gone()
}

/** Holds every dispatched block until [release]: a start that reads the vault waits right there, for as long as a test needs. */
class HeldDispatcher : kotlinx.coroutines.CoroutineDispatcher() {
    private val held = java.util.concurrent.ConcurrentLinkedQueue<Runnable>()
    @Volatile private var released = false
    val waiting: Int get() = held.size

    override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) {
        if (released) Dispatchers.IO.dispatch(context, block) else held.add(block)
    }

    fun release() {
        released = true
        while (true) Dispatchers.IO.dispatch(kotlin.coroutines.EmptyCoroutineContext, held.poll() ?: break)
    }
}

/** The view model against a real (temporary) vault: startup, saving, the split pane and the task screen. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ViewModelStartupTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val crashes = java.util.Collections.synchronizedList(ArrayList<Throwable>())
    private var previousHandler: Thread.UncaughtExceptionHandler? = null

    @Before
    fun catchCrashes() {
        previousHandler = Thread.getDefaultUncaughtExceptionHandler()
        // WorkManager outlives the per-test application, and its constraint trackers then fail on the stale context of
        // an earlier test; that is test noise, not the app.
        val capture = Thread.UncaughtExceptionHandler { _, error ->
            if (error.stackTrace.none { it.className.startsWith("androidx.work.") }) crashes += error
        }
        Thread.setDefaultUncaughtExceptionHandler(capture)
        Thread.currentThread().uncaughtExceptionHandler = capture
    }

    @After
    fun restore() {
        FaNotesViewModel.vaultIo = Dispatchers.IO
        Thread.setDefaultUncaughtExceptionHandler(previousHandler)
        Thread.currentThread().uncaughtExceptionHandler = null
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun advance(ms: Long) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private var lastModel: FaNotesViewModel? = null
    private fun diagnose() = lastModel?.let { "message=${it.message.value} open=${it.open.value?.path} unsaved=${it.unsaved.value} files=${graph.defaultRoot.list()?.toList()}" }.orEmpty()

    private fun settle(what: String, timeoutMs: Long = 8_000, until: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            idle()
            if (until()) return
            Thread.sleep(10)
        }
        idle()
        assertTrue("timed out waiting for $what; crashes: $crashes; ${diagnose()}", until())
    }

    private fun file(path: String) = java.io.File(graph.defaultRoot, path)

    private fun write(path: String, text: String) {
        file(path).parentFile?.mkdirs()
        file(path).writeText(text)
    }

    private fun gate(): GatedVault {
        val gated = GatedVault(DirectoryVault(graph.defaultRoot.toPath()))
        graph.vault = gated
        graph.store = NoteStore(gated, graph::noteSaved)
        return gated
    }

    private fun started(expectOpen: String? = null): FaNotesViewModel {
        val model = FaNotesViewModel(app)
        lastModel = model
        settle("tree") { model.tree.value.isNotEmpty() }
        if (expectOpen != null) settle("open $expectOpen") { model.open.value?.path == expectOpen }
        // The start goes on after the note is shown (tag index, sync engine); a test that gates the vault starts after it,
        // or the rest of the start lands in the middle of the test.
        settle("start finished") { model.startupFinished && model.openJob?.isCompleted != false }
        return model
    }

    /**
     * Waits until the gated read or write is held. The main looper keeps running meanwhile: a save or an open can hop back
     * to the main thread before it reaches the vault, and a blocked test thread would hold it there.
     */
    private fun awaitHeld(gated: GatedVault) = settle("held vault access") { gated.entered.count == 0L }

    /** Waits until the held access went on after the release and its coroutine was resumed on the main thread. */
    private fun awaitReleased(gated: GatedVault) {
        settle("released vault access") { gated.finished > 0 }
        val end = System.currentTimeMillis() + 300
        while (System.currentTimeMillis() < end) {
            idle()
            Thread.sleep(10)
        }
        idle()
    }

    /**
     * The user's first tap wins over the start. The start reads the tree (held here) and only then restores the tabs
     * of the last session; the note the user tapped meanwhile is still being read (held too). Before, the restore
     * opened the remembered tab and the user's note was dropped. Now the user's note opens, and the remembered tab
     * only comes back beside it.
     */
    @Test
    fun aNoteTheUserOpensDuringTheStartIsNotReplacedByTheRestoredTab() {
        write("Alt.md", "# Alt\n")
        write("Neu.md", "# Neu\n")
        graph.writeWorkspace(graph.vaultId, ch.fasrv.fanotes.desk.workspaceMemoryJson(ch.fasrv.fanotes.desk.WorkspaceMemory(tabs = listOf("Alt.md"), pinned = emptyList(), active = "Alt.md", split = null)))
        val held = HeldDispatcher()
        FaNotesViewModel.vaultIo = held
        val gated = gate()
        gated.holdRead = "Neu.md"
        val model = FaNotesViewModel(app)
        settle("start waits for the tree") { held.waiting > 0 }
        model.openPath("Neu.md")
        awaitHeld(gated)
        held.release()
        // The start has read the tree and restored the remembered tabs while the user's note is still being read.
        settle("tabs restored") { "Alt.md" in model.openTabs.value }
        gated.release.countDown()
        settle("start finished") { model.startupFinished && model.openJob?.isCompleted == true }
        assertEquals("Neu.md", model.open.value?.path)
        assertEquals(listOf("Alt.md", "Neu.md"), model.openTabs.value)
        val remembered = ch.fasrv.fanotes.desk.parseWorkspaceMemory(graph.readWorkspace(graph.vaultId)!!)
        assertEquals("Neu.md", remembered?.active)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    /** Without a tap the start still brings the last session back (the yielding above changes nothing else). */
    @Test
    fun withoutATapTheStartOpensTheRestoredTab() {
        write("Alt.md", "# Alt\n")
        write("Neu.md", "# Neu\n")
        graph.writeWorkspace(graph.vaultId, ch.fasrv.fanotes.desk.workspaceMemoryJson(ch.fasrv.fanotes.desk.WorkspaceMemory(tabs = listOf("Alt.md"), pinned = emptyList(), active = "Alt.md", split = null)))
        val model = started(expectOpen = "Alt.md")
        assertEquals(listOf("Alt.md"), model.openTabs.value)
    }

    @Test
    fun startupNeverRunsInsideTheConstructor() {
        // A-1: a vault read that is done before the launching thread suspends let the start reach fields that were
        // still null. An immediate dispatcher makes every read that fast.
        write(".fanotes/folder-colors.json", """{"colors":{"Mathe":"#12aa34"}}""")
        write("Mathe/Algebra.md", "# Algebra\n")
        FaNotesViewModel.vaultIo = Dispatchers.Unconfined
        val model = FaNotesViewModel(app)
        settle("tree") { model.tree.value.isNotEmpty() }
        assertEquals(mapOf("Mathe" to "#12aa34"), model.folderColors.value)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun corruptVaultMetadataDoesNotCrashTheStart() {
        // B-1: a truncated, synced metadata file ended every start.
        write("Mathe/Algebra.md", "# Algebra\n")
        write(".fanotes/folder-colors.json", """{"colors":{"Mathe":"#12""")
        write(".fanotes/subject-books.json", """[{"subjectPath":"Ma""")
        write(".fanotes/worksheets/sheet.json", """{"textBoxes":[{"id":""")
        val model = started(expectOpen = "Mathe/Algebra.md")
        settle("book pane") { true }
        model.turnBook(1)
        idle()
        assertTrue(crashes.toString(), crashes.isEmpty())
        assertEquals(emptyMap<String, String>(), model.folderColors.value)
        // Writers leave an unreadable file alone instead of replacing it.
        model.attachSubjectBook("Mathe", "Mathe/Buch.pdf")
        settle("refusal notice") { model.message.value?.contains("subject-books.json") == true }
        assertEquals("""[{"subjectPath":"Ma""", file(".fanotes/subject-books.json").readText())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun unreachableVaultFolderDoesNotCrashTheStart() {
        // B-4: a chosen folder that went away (SD card, provider offline) threw out of the start.
        val gone = UnreachableVault()
        graph.vault = gone
        graph.store = NoteStore(gone, graph::noteSaved)
        val model = FaNotesViewModel(app)
        settle("notice") { model.message.value?.contains("nicht erreichbar") == true }
        model.refreshTree()
        idle()
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun typingDuringASyncReloadIsKept() {
        // A-10: the reload of a note that sync wrote replaced what was typed while the file was read.
        write("N.md", "# N\n\nold\n")
        val model = started(expectOpen = "N.md")
        val gated = gate()
        gated.holdRead = "N.md"
        model.openPath("N.md", force = true, replacesChangedFile = true)
        awaitHeld(gated)
        model.updateMarkdown("# N\n\nold typed\n")
        gated.holdRead = null
        gated.release.countDown()
        awaitReleased(gated)
        assertEquals("# N\n\nold typed\n", model.markdown.value)
        advance(2_000)
        settle("saved") { file("N.md").readText().contains("old typed") }
    }

    @Test
    fun inkAndTextEnteredWhileTheNextNoteLoadsAreSaved() {
        // A-9: an edit that arrived while the next note was read was dropped when that note was shown.
        write("A.md", "# A\n\nfirst\n")
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        val gated = gate()
        gated.holdRead = "B.md"
        model.openPath("B.md")
        awaitHeld(gated)
        model.updateMarkdown("# A\n\nfirst late\n")
        gated.holdRead = null
        gated.release.countDown()
        settle("B open") { model.open.value?.path == "B.md" }
        settle("A saved with the late edit") { file("A.md").readText().contains("first late") }
    }

    @Test
    fun aSaveCancelledByTypingStillRecordsWhatItWrote() {
        // A-11: a newer keystroke cancelled the save in flight; the write went on, but the editor never learned what it
        // left on disk, so the next save took its own file for a change from elsewhere.
        write("N.md", "# N\n")
        val model = started(expectOpen = "N.md")
        val gated = gate()
        gated.holdWrite = "N.md"
        model.updateMarkdown("# N\n\none\n")
        advance(1_500)
        awaitHeld(gated)
        model.updateMarkdown("# N\n\none two\n")
        gated.holdWrite = null
        gated.release.countDown()
        settle("first write") { file("N.md").readText().contains("one") }
        advance(2_000)
        settle("second write") { file("N.md").readText().contains("one two") }
        val copies = graph.defaultRoot.listFiles().orEmpty().map { it.name }.filter { it.contains("Konflikt") }
        assertEquals(emptyList<String>(), copies)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    private fun textBox(id: String, text: String, form: NoteTextFieldForm? = null) =
        NoteTextField(id = id, page = 1, x = 0.1, y = 0.2, width = 0.4, text = text, fontSize = 16, updatedAt = System.currentTimeMillis() - 60_000, form = form)

    private fun boxesOnDisk(path: String) =
        parseNoteTextFields(NoteStore(DirectoryVault(graph.defaultRoot.toPath())).readNote(path).payload.array("textFields"))

    private fun conflictCopies() = graph.defaultRoot.listFiles().orEmpty().map { it.name }.filter { it.contains("Konflikt") }

    /** The open note N.md with one saved text box; its next write to N.famd is held. */
    private fun modelWithASavedBox(text: String): Pair<FaNotesViewModel, GatedVault> {
        write("N.md", "# N\n")
        val model = started(expectOpen = "N.md")
        val gated = gate()
        model.storePlacedTextField(textBox("a", text))
        advance(1_500)
        settle("box saved") { !model.unsaved.value && boxesOnDisk("N.md").map { it.text } == listOf(text) }
        gated.holdWrite = "N.famd"
        return model to gated
    }

    private fun finishSaves(model: FaNotesViewModel, gated: GatedVault) {
        gated.holdWrite = null
        gated.release.countDown()
        awaitReleased(gated)
        advance(2_000)
        settle("saved") { !model.unsaved.value }
        assertEquals(emptyList<String>(), conflictCopies())
    }

    @Test
    fun aTextBoxDeletedWhileASaveRunsStaysDeleted() {
        val (model, gated) = modelWithASavedBox("bleibt")
        model.storePlacedTextField(textBox("b", "kurz"))
        advance(1_500)
        awaitHeld(gated)
        model.removeNoteTextField("b")
        finishSaves(model, gated)
        assertEquals(listOf("bleibt"), boxesOnDisk("N.md").map { it.text })
        assertEquals(listOf("bleibt"), model.noteTextFields.value.map { it.text })
    }

    @Test
    fun aTextTakenBackInABoxWhileASaveRunsStaysTakenBack() {
        val (model, gated) = modelWithASavedBox("mitte")
        model.updateNoteTextFieldText("a", "falsch mitte")
        advance(1_500)
        awaitHeld(gated)
        model.updateNoteTextFieldText("a", "mitte richtig")
        finishSaves(model, gated)
        assertEquals(listOf("mitte richtig"), boxesOnDisk("N.md").map { it.text })
        assertEquals(listOf("mitte richtig"), model.noteTextFields.value.map { it.text })
    }

    @Test
    fun aBoxMovedAndTypedInHereKeepsWhatTheDesktopChangedInIt() {
        val form = NoteTextFieldForm("line", 0.1, 0.2, 0.3, 0.02, 11.5, baseline = 0.215)
        write("N.md", "# N\n")
        val model = started(expectOpen = "N.md")
        model.storePlacedTextField(textBox("a", "eins zwei", form))
        advance(1_500)
        settle("box saved") { !model.unsaved.value && boxesOnDisk("N.md").size == 1 }
        // The desktop types at the start and makes the box bold; the tablet still shows the old box.
        val desktop = NoteStore(DirectoryVault(graph.defaultRoot.toPath()))
        val there = desktop.readNote("N.md")
        val theirs = boxesOnDisk("N.md").map { it.copy(text = "DESKTOP eins zwei", bold = true, updatedAt = System.currentTimeMillis()) }
        desktop.save(there.copy(payload = writeNoteTextFields(there.payload, theirs)), there.document, there.markdown)
        model.updateNoteTextFieldText("a", "eins zwei TABLET")
        model.moveNoteTextField("a", NoteLinkPoint(1, 0.3, 0.5), 1.5)
        advance(1_500)
        settle("merged") { !model.unsaved.value && boxesOnDisk("N.md").single().text.contains("DESKTOP") }
        val box = boxesOnDisk("N.md").single()
        assertEquals("DESKTOP eins zwei TABLET", box.text)
        assertEquals(listOf<Any?>(0.3, 0.5, 1.5, true), listOf(box.x, box.y, box.aspect, box.bold))
        assertEquals("the fit to a form field moved along", 0.3, box.form!!.x, 1e-9)
        assertEquals(box, model.noteTextFields.value.single())
        assertEquals(emptyList<String>(), conflictCopies())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aChangeFromElsewhereGoesToAConflictCopyNotOverTheFile() {
        // A-38: the editor wrote over a file another app or a synced folder had changed.
        write("N.md", "# N\n")
        val model = started(expectOpen = "N.md")
        write("N.md", "# N\n\nfrom the desktop\n")
        model.updateMarkdown("# N\n\nfrom the tablet\n")
        advance(1_500)
        settle("conflict copy") { graph.defaultRoot.listFiles().orEmpty().any { it.name.contains("Konflikt") } }
        assertEquals("# N\n\nfrom the desktop\n", file("N.md").readText())
        val copy = graph.defaultRoot.listFiles().orEmpty().first { it.name.contains("Konflikt") }
        assertTrue(copy.readText().contains("from the tablet"))
    }

    @Test
    fun splitSaveErrorIsReportedNotACrash() {
        // A-12: a failing split save (full storage, folder gone) was uncaught and ended the app.
        write("A.md", "# A\n")
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadSplit("B.md")
        settle("split") { model.splitMarkdown.value.startsWith("# B") }
        val gated = gate()
        gated.failWrites = { it.startsWith("B") }
        model.updateSplitMarkdown("# B\n\nmore\n")
        advance(1_500)
        settle("notice") { model.message.value != null }
        assertTrue(crashes.toString(), crashes.isEmpty())
        assertTrue(model.splitUnsaved.value)
        // The pending edit is flushed on pause, too.
        gated.failWrites = { false }
        model.saveInBackground()
        settle("flushed") { file("B.md").readText().contains("more") }
    }

    @Test
    fun aDamagedFolderColorFileIsNotReplacedByTheNextColorChange() {
        write("A.md", "# A\n")
        write(ch.fasrv.fanotes.desk.FOLDER_COLORS_PATH, "{\"colors\":{\"Math\":\"#ff")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.setFolderColor("Math", ch.fasrv.fanotes.desk.FOLDER_COLOR_CHOICES.first())
        settle("notice") { model.message.value?.contains("Ordnerfarben") == true }
        assertEquals("{\"colors\":{\"Math\":\"#ff", file(ch.fasrv.fanotes.desk.FOLDER_COLORS_PATH).readText())
    }

    @Test
    fun aFolderColorChangeIsSavedAndKeepsTheOthers() {
        write("A.md", "# A\n")
        write(ch.fasrv.fanotes.desk.FOLDER_COLORS_PATH, "{\"colors\":{\"Old\":\"#aabbcc\"}}")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.setFolderColor("Math", ch.fasrv.fanotes.desk.FOLDER_COLOR_CHOICES.first())
        settle("saved") { file(ch.fasrv.fanotes.desk.FOLDER_COLORS_PATH).readText().contains("Math") }
        assertTrue(file(ch.fasrv.fanotes.desk.FOLDER_COLORS_PATH).readText().contains("Old"))
    }

    private fun glyph(id: String) = ch.fasrv.fanotes.ink.GlyphSample(
        id, "a", id, "s", listOf(0.0, 0.0, 1.0, 1.0), 10.0, 10.0,
        listOf(
            ch.fasrv.fanotes.ink.GlyphInk(
                listOf(
                    ch.fasrv.fanotes.ink.StrokePoint(0.1, 0.1, 0.0, 0.5, 0.0, 0.0, "pen"),
                    ch.fasrv.fanotes.ink.StrokePoint(0.5, 0.5, 10.0, 0.5, 0.0, 0.0, "pen"),
                ),
                2.0,
                true,
            ),
        ),
    )
    private val glyphFile get() = java.io.File(app.filesDir, "glyph-samples.json")

    @Test
    fun aDamagedGlyphLibraryIsSetAsideAndNotOverwrittenByTheNextSave() {
        glyphFile.writeText("{\"samples\":[{\"id\":")
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        settle("notice") { model.message.value?.contains("beiseitegelegt") == true }
        val aside = app.filesDir.listFiles().orEmpty().first { it.name.startsWith("glyph-samples.damaged-") }
        assertEquals("{\"samples\":[{\"id\":", aside.readText())
        model.viewModelScope.launch { model.editGlyphLibrary { it + glyph("new") } }
        settle("saved") { glyphFile.isFile && glyphFile.readText().contains("new") }
        assertEquals("{\"samples\":[{\"id\":", aside.readText())
    }

    @Test
    fun glyphEditsKeepTheStoredSamplesAndQuickEditsAllLand() {
        glyphFile.writeText(ch.fasrv.fanotes.ink.encodeGlyphLibrary(listOf(glyph("stored"))))
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = FaNotesViewModel(app)
        // Edits queued before the stored library is loaded wait for it.
        model.viewModelScope.launch { model.editGlyphLibrary { it + glyph("one") } }
        model.viewModelScope.launch { model.editGlyphLibrary { it + glyph("two") } }
        settle("all saved") { glyphFile.readText().let { it.contains("stored") && it.contains("one") && it.contains("two") } }
        assertEquals(listOf("stored", "one", "two"), model.glyphSamples.value.map { it.id })
    }

    @Test
    fun anEditMadeJustBeforeBackgroundingIsOnDiskWithoutWaitingForTheAutosave() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.updateMarkdown("# A\n\nlast words before Home\n")
        // No autosave delay has passed: onPause and onStop save right away.
        model.saveInBackground()
        settle("saved on pause") { file("A.md").readText().contains("last words before Home") }
    }

    @Test
    fun saveInBackgroundReturnsAJobThatEndsWithTheNoteOnDiskAndNoWriteLeft() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.updateMarkdown("# A\n\nsaved before onStop returns\n")
        val job = model.saveInBackground()
        // onStop's wait: bounded, and it does not need the main thread the save continues on.
        assertTrue(model.awaitDiskWrites(2_000))
        assertTrue(file("A.md").readText().contains("saved before onStop returns"))
        settle("job done") { job.isCompleted }
        assertTrue(model.awaitDiskWrites(0))
    }

    @Test
    fun aStrokeCommittedAfterOnPauseIsSavedWithoutWaitingForTheAutosave() {
        // The system cancels a pen stroke as the window goes away: it is committed after onPause already saved.
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.saveInBackground()
        idle()
        model.updateMarkdown("# A\n\ncommitted after pause\n")
        // The main looper's clock stands still here: an autosave delay would never end, only an immediate save lands.
        settle("saved while in the background") { file("A.md").readText().contains("committed after pause") }
        // The file is on disk once the IO write ends, before that save returns on the main thread. An edit made before
        // it returns is written by the same save at once (a newer revision is saved again before saveNow returns), so
        // the foreground edit below waits for the end of this save.
        settle("background save finished") { !model.unsaved.value }
        // Back in the foreground the autosave delay applies again.
        model.appResumed()
        model.updateMarkdown("# A\n\nforeground edit\n")
        idle()
        // An immediate save would have begun its disk write on the main thread already: let any such write end first.
        model.awaitDiskWrites(5_000)
        assertFalse(file("A.md").readText().contains("foreground edit"))
        assertTrue(model.unsaved.value)
        // Once the autosave delay has passed (virtual time of the main looper), the edit is written.
        advance(ch.fasrv.fanotes.desk.editorMetrics(model.deskSettings.value).autosaveMs)
        settle("autosaved in the foreground") { file("A.md").readText().contains("foreground edit") }
    }

    /** The on-screen keyboard sends the activity no event: the changed text itself makes the background reading give way. */
    @Test
    fun typingInANoteStopsTheReadingInTheBackground() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        graph.quiet.shown(true)
        advance(100)
        val reading = java.util.concurrent.atomic.AtomicBoolean()
        val stopped = java.util.concurrent.atomic.AtomicBoolean()
        val job = model.viewModelScope.launch(Dispatchers.Default) {
            graph.quiet.whileQuiet(0) {
                reading.set(true)
                try { kotlinx.coroutines.awaitCancellation() } finally { stopped.set(true) }
            }
        }
        settle("a page is being read") { reading.get() }
        assertFalse(stopped.get())
        model.updateMarkdown("# A\n\nH")
        settle("the reading gives way") { stopped.get() }
        job.cancel()
    }

    @Test
    fun anInkOnlyEditSurvivesResolvingAConflictOfTheOpenNote() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        val stroke = ch.fasrv.fanotes.ink.InkStroke(listOf(
            ch.fasrv.fanotes.ink.StrokePoint(10.0, 10.0, 0.0, .5, 0.0, 0.0, "pen"),
            ch.fasrv.fanotes.ink.StrokePoint(60.0, 40.0, 20.0, .5, 0.0, 0.0, "pen")), 3.0, true, "#202333")
        model.session.updateDocument(model.session.document.copy(strokes = listOf(stroke)))
        model.noteChanged()
        write("A (Konflikt).md", "# A\n\nfrom the other device\n")
        model.resolveConflict(ch.fasrv.fanotes.sync.SyncConflict("A.md", "A (Konflikt).md", "2026-12-08T00:00:00Z"), "remote")
        settle("conflict resolved") { !file("A (Konflikt).md").exists() && model.message.value?.startsWith("Konflikt gelöst") == true }
        settle("reloaded") { model.open.value?.path == "A.md" }
        idle()
        advance(3_000)
        idle()
        val onDisk = file("A.famd").takeIf { it.exists() }?.readText().orEmpty()
        assertTrue("the ink-only edit is neither open nor on disk; session=${model.session.document.strokes.size} disk=${onDisk.length}",
            model.session.document.strokes.size == 1 || onDisk.contains("\"strokes\":[{"))
    }

    @Test
    fun aTextAndInkEditSurvivesResolvingAConflictOfTheOpenNote() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        val stroke = ch.fasrv.fanotes.ink.InkStroke(listOf(
            ch.fasrv.fanotes.ink.StrokePoint(10.0, 10.0, 0.0, .5, 0.0, 0.0, "pen"),
            ch.fasrv.fanotes.ink.StrokePoint(60.0, 40.0, 20.0, .5, 0.0, 0.0, "pen")), 3.0, true, "#a1b2c3")
        model.updateMarkdown("# A\n\nmy local words\n")
        model.session.updateDocument(model.session.document.copy(strokes = listOf(stroke)))
        model.noteChanged()
        write("A (Konflikt).md", "# A\n\nfrom the other device\n")
        model.resolveConflict(ch.fasrv.fanotes.sync.SyncConflict("A.md", "A (Konflikt).md", "2026-12-08T00:00:00Z"), "remote")
        settle("conflict resolved") { !file("A (Konflikt).md").exists() && model.message.value?.startsWith("Konflikt gelöst") == true }
        settle("reloaded") { model.open.value?.path == "A.md" }
        idle()
        advance(3_000)
        idle()
        val files = graph.defaultRoot.walkTopDown().filter { it.isFile && (it.extension == "famd" || it.extension == "md") }
            // The directory order is the file system's: it changes with the names (they hold the minute), so it is fixed here.
            .sortedBy { it.relativeTo(graph.defaultRoot).path }.toList()
        val text = files.joinToString("\n") { it.readText() }
        assertTrue("the local words are lost: ${files.map { it.name }}", text.contains("my local words"))
        assertTrue("the local stroke is neither open nor on disk: ${files.map { it.name }}",
            model.session.document.strokes.any { it.color == "#a1b2c3" } || text.contains("#a1b2c3"))
        // The copy is the complete local version: its own text and its own ink.
        // Not the history snapshot of it (.fanotes/history/...md): that holds the same words and never has a sidecar.
        val copy = files.firstOrNull { it.extension == "md" && !it.relativeTo(graph.defaultRoot).path.startsWith(".fanotes") && it.readText().contains("my local words") }
        assertTrue("no conflict copy with the local text", copy != null)
        assertTrue("the copy has no ink of its own", java.io.File(copy!!.parentFile, copy.nameWithoutExtension + ".famd").takeIf { it.exists() }?.readText()?.contains("#a1b2c3") == true)
    }

    private val choir = ch.fasrv.fanotes.desk.CalendarEvent("e", "", "Chor", "2026-12-10T09:00", "2026-12-10T10:00", allDay = false, extra = mapOf("color" to "\"red\""))
    private fun calendarText(event: ch.fasrv.fanotes.desk.CalendarEvent) = ch.fasrv.fanotes.desk.emptyCalendar().let {
        ch.fasrv.fanotes.desk.serializeCalendarMarkdown(it.copy(events = listOf(event.copy(calendarId = it.calendars.first().id))))
    }
    private fun storedEvents() = ch.fasrv.fanotes.desk.parseCalendarMarkdown(file("Kalender.md").readText()).events

    private fun calendarOpen(): FaNotesViewModel {
        write("A.md", "# A\n")
        write("Kalender.md", calendarText(choir))
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadCalendar()
        settle("calendar loaded") { model.calendar.value.events.isNotEmpty() }
        return model
    }

    /** The open editor wrote every field as it was when it opened, over what a sync had brought meanwhile. */
    @Test
    fun anEventSyncedWhileItsEditorIsOpenKeepsWhatIsNew() {
        val model = calendarOpen()
        val draft = draftFor(model.calendar.value.events.single(), java.time.LocalDate.parse("2026-12-10"))
        val synced = choir.copy(location = "Aula", notes = "Noten mitnehmen", start = "2026-12-10T11:00", end = "2026-12-10T12:00", extra = mapOf("color" to "\"blue\"", "seat" to "4"))
        write("Kalender.md", calendarText(synced))
        model.loadCalendar()
        settle("calendar reloaded") { model.calendar.value.events.single().location == "Aula" }
        val edited = draft.copy(title = "Probe")
        model.saveCalendarOccurrence(edited.key, edited.opened!!, edited.toEvent())
        settle("saved") { storedEvents().single().title == "Probe" }
        assertEquals(synced.copy(title = "Probe", calendarId = storedEvents().single().calendarId), storedEvents().single())
    }

    @Test
    fun unchangedCalendarDragsStaySilentAndDoNotWrite() {
        val model = calendarOpen()
        val writes = java.util.concurrent.atomic.AtomicInteger()
        gate().failWrites = { if (it == "Kalender.md") writes.incrementAndGet(); false }
        val key = "e@2026-12-10"
        model.moveCalendarOccurrence(key, java.time.LocalDateTime.parse(choir.start))
        assertEquals(null, model.message.value)
        model.resizeCalendarOccurrence(key, java.time.LocalDateTime.parse(choir.end))
        assertEquals(null, model.message.value)
        // A real move queues behind both gestures and is the only write.
        model.moveCalendarOccurrence(key, java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("move saved") { storedEvents().single().start == "2026-12-10T14:00" }
        assertEquals(1, writes.get())
    }

    @Test
    fun aReloadDuringATaskShiftKeepsBothDaysOfTwoShifts() {
        val task = ch.fasrv.fanotes.desk.HomeworkTask("t", "Lesen", dueDate = "2026-12-10",
            createdAt = "2026-12-01T10:00:00.000Z", updatedAt = "2026-12-01T10:00:00.000Z")
        val tasks = ch.fasrv.fanotes.desk.HomeworkDocument(listOf(task))
        val calendar = ch.fasrv.fanotes.desk.applyHomeworkToCalendar(ch.fasrv.fanotes.desk.emptyCalendar(), tasks)
        write("A.md", "# A\n")
        write("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(tasks))
        write("Kalender.md", ch.fasrv.fanotes.desk.serializeCalendarMarkdown(calendar))
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadCalendar()
        settle("task in calendar") { model.calendar.value.events.singleOrNull()?.id == "hw:t" }
        val read = gate().apply { holdRead = "Kalender.md" }
        model.loadCalendar()
        awaitHeld(read)
        val write = gate().apply { holdWrite = "Hausaufgaben.md" }
        try {
            model.shiftCalendarEvent("hw:t", 1)
            read.release.countDown()
            awaitHeld(write)
            model.shiftCalendarEvent("hw:t", 1)
        } finally {
            read.release.countDown()
            write.release.countDown()
        }
        settle("both shifts saved") { storedEvents().single { it.id == "hw:t" }.start == "2026-12-12" }
        assertEquals("2026-12-12", ch.fasrv.fanotes.desk.parseHomeworkMarkdown(file("Hausaufgaben.md").readText()).tasks.single().dueDate)
    }

    @Test
    fun aReloadDuringAMoveKeepsTheMoveForTheNextResize() {
        val model = calendarOpen()
        val read = gate().apply { holdRead = "Kalender.md" }
        model.loadCalendar()
        settle("reload reading") { read.entered.count == 0L }
        val write = gate().apply { holdWrite = "Kalender.md" }
        try {
            model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
            read.release.countDown()
            settle("move writing") { write.entered.count == 0L }
            model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        } finally {
            read.release.countDown()
            write.release.countDown()
        }
        settle("resize saved") { storedEvents().any { it.end == "2026-12-10T18:30" } }
        assertEquals("2026-12-10T14:00", storedEvents().single().start)
    }

    @Test
    fun aResizeThatNoLongerFitsAfterAReloadIsReported() {
        val model = calendarOpen()
        write("Kalender.md", calendarText(choir.copy(start = "2026-12-10T14:00", end = "2026-12-10T15:00")))
        model.loadCalendar()
        val latest = storedEvents()
        settle("move loaded") { model.calendar.value.events == latest }
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T10:30"))
        assertTrue(model.message.value.orEmpty().contains("Termin konnte nicht geändert werden"))
        assertEquals(latest, model.calendar.value.events)
    }

    @Test
    fun aMoveOrSkipOfAnEventRemovedByAReloadIsReported() {
        val model = calendarOpen()
        write("Kalender.md", calendarText(choir.copy(id = "other")))
        model.loadCalendar()
        val latest = storedEvents()
        settle("replacement loaded") { model.calendar.value.events == latest }
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        assertTrue(model.message.value.orEmpty().contains("Termin konnte nicht geändert werden"))
        model.message.value = null
        model.skipCalendarOccurrence("e", "2026-12-10")
        assertTrue(model.message.value.orEmpty().contains("Termin konnte nicht geändert werden"))
        assertEquals(latest, model.calendar.value.events)
    }

    /** Moving, resizing, skipping and duplicating from a view that has not seen the newer file yet: its changes stay. */
    @Test
    fun aViewOlderThanTheFileOverwritesNothingInIt() {
        val day = java.time.LocalDate.parse("2026-12-10")
        val actions = mapOf<String, (FaNotesViewModel) -> Unit>(
            "move" to { it.moveCalendarOccurrence("e@$day", java.time.LocalDateTime.parse("2026-12-10T14:00")) },
            "resize" to { it.resizeCalendarOccurrence("e@$day", java.time.LocalDateTime.parse("2026-12-10T10:30")) },
            "duplicate" to { it.duplicateCalendarEvent("e") },
            "shift" to { it.shiftCalendarEvent("e", 1) },
            "skip" to { it.skipCalendarOccurrence("e", "2026-12-17") },
        )
        val model = calendarOpen()
        for ((name, action) in actions) {
            // A previous load can still show the same times while the preceding save finishes.
            val shown = choir.copy(title = "Chor $name", recurrence = if (name == "skip") "weekly" else choir.recurrence)
            write("Kalender.md", calendarText(shown))
            val expected = storedEvents()
            model.loadCalendar()
            settle("$name: loaded") { model.calendar.value.events == expected }
            write("Kalender.md", calendarText(shown.copy(notes = "newer", extra = mapOf("color" to "\"blue\""))))
            val before = storedEvents()
            action(model)
            settle("$name: saved") { storedEvents() != before }
            val event = storedEvents().single { it.id == "e" }
            assertEquals(name, "newer" to "\"blue\"", event.notes to event.extra["color"])
            if (name == "skip") assertEquals(listOf("2026-12-17"), event.exceptionDates)
        }
    }

    /** A sync writes right after the screen's own save, before the app looked at the file again: its event stays. */
    @Test
    fun anEventSyncedRightAfterASaveIsNotWrittenOverByTheNextOne() {
        val model = calendarOpen()
        val real = graph.vault
        var synced = false
        val vault = object : VaultIo by real {
            override fun write(path: String, bytes: ByteArray) {
                real.write(path, bytes)
                if (path != "Kalender.md" || synced) return
                synced = true
                val saved = ch.fasrv.fanotes.desk.parseCalendarMarkdown(bytes.decodeToString())
                val other = saved.events.single().copy(id = "other", title = "Vom Laptop")
                real.write(path, ch.fasrv.fanotes.desk.serializeCalendarMarkdown(saved.copy(events = saved.events + other)).encodeToByteArray())
            }
        }
        graph.vault = vault
        graph.store = NoteStore(vault, graph::noteSaved)
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        // At once, from a screen that has not seen the other event.
        settle("both saved") { storedEvents().size == 2 }
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        settle("the next save") { storedEvents().firstOrNull { it.id == "e" }?.end == "2026-12-10T18:30" }
        assertEquals(setOf("e", "other"), storedEvents().map { it.id }.toSet())
        assertEquals("2026-12-10T14:00", storedEvents().single { it.id == "e" }.start)
        settle("the screen shows both") { model.calendar.value.events.size == 2 }
    }

    /** Two quick edits of one event, the first merged with what a sync brought: the second is no foreign change against the first. */
    @Test
    fun twoQuickEditsAroundASyncStayOneEvent() {
        val model = calendarOpen()
        write("Kalender.md", calendarText(choir.copy(notes = "Vom Laptop")))
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        settle("both edits saved") { storedEvents().any { it.end == "2026-12-10T18:30" } }
        assertEquals(listOf(Triple("2026-12-10T14:00", "2026-12-10T18:30", "Vom Laptop")), storedEvents().map { Triple(it.start, it.end, it.notes) })
        settle("the screen shows them") { model.calendar.value.events.map { it.end } == listOf("2026-12-10T18:30") }
        assertEquals(emptyList<String>(), conflictCopies())
    }

    /** The first of two quick edits is saved and merged, the second finds a full disk: it is on the screen all the same. */
    @Test
    fun theSecondOfTwoQuickEditsStaysOnTheScreenWhenItsWriteFails() {
        val model = calendarOpen()
        val gated = gate()
        val writes = java.util.concurrent.atomic.AtomicInteger()
        gated.failWrites = { it == "Kalender.md" && writes.incrementAndGet() > 1 }
        write("Kalender.md", calendarText(choir.copy(notes = "Vom Laptop")))
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        settle("kept in the app's storage") { keptEdits().size == 1 }
        assertEquals("2026-12-10T14:00", storedEvents().single().start)
        settle("on the screen") { model.calendar.value.events.singleOrNull()?.let { it.end == "2026-12-10T18:30" && it.notes == "Vom Laptop" } == true }
        model.shiftCalendarEvent("e", 1)
        gated.failWrites = { false }
        model.loadCalendar()
        settle("all saved") { storedEvents().singleOrNull()?.let { it.start == "2026-12-11T14:00" && it.end == "2026-12-11T18:30" && it.notes == "Vom Laptop" } == true }
        settle("nothing waits any more") { keptEdits().isEmpty() }
    }

    /** The same for the task list. */
    @Test
    fun aTaskSyncedRightAfterASaveIsNotWrittenOverByTheNextOne() {
        fun stored() = ch.fasrv.fanotes.desk.parseHomeworkMarkdown(file("Hausaufgaben.md").readText()).tasks
        write("A.md", "# A\n")
        write("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.HomeworkDocument(listOf(
            ch.fasrv.fanotes.desk.HomeworkTask("t", "Lesen", createdAt = "2026-12-01T10:00:00.000Z", updatedAt = "2026-12-01T10:00:00.000Z"),
        ))))
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadHomework()
        settle("tasks") { model.homework.value.tasks.size == 1 }
        val real = graph.vault
        var synced = false
        val vault = object : VaultIo by real {
            override fun write(path: String, bytes: ByteArray) {
                real.write(path, bytes)
                if (path != "Hausaufgaben.md" || synced) return
                synced = true
                val saved = ch.fasrv.fanotes.desk.parseHomeworkMarkdown(bytes.decodeToString())
                val other = saved.tasks.single().copy(id = "other", title = "Vom Laptop")
                real.write(path, ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(saved.copy(tasks = saved.tasks + other)).encodeToByteArray())
            }
        }
        graph.vault = vault
        graph.store = NoteStore(vault, graph::noteSaved)
        model.toggleHomework("t")
        settle("both saved") { stored().size == 2 }
        model.toggleHomework("t")
        settle("the next save") { stored().firstOrNull { it.id == "t" }?.done == false }
        assertEquals(setOf("t", "other"), stored().map { it.id }.toSet())
        settle("the screen shows both") { model.homework.value.tasks.size == 2 }
    }

    /** Another device's event lands [times] times right after the app read the calendar, before it writes. */
    private fun syncAfterReads(times: Int): java.util.concurrent.atomic.AtomicInteger {
        val real = graph.vault
        val left = java.util.concurrent.atomic.AtomicInteger(times)
        val vault = object : VaultIo by real {
            override fun read(path: String): ByteArray? {
                val bytes = real.read(path)
                if (path != "Kalender.md" || bytes == null || left.getAndUpdate { (it - 1).coerceAtLeast(0) } == 0) return bytes
                val now = ch.fasrv.fanotes.desk.parseCalendarMarkdown(bytes.decodeToString())
                val other = now.events.first().copy(id = "other-${left.get()}", title = "Vom Laptop")
                real.write(path, ch.fasrv.fanotes.desk.serializeCalendarMarkdown(now.copy(events = now.events + other)).encodeToByteArray())
                return bytes
            }
        }
        graph.vault = vault
        graph.store = NoteStore(vault, graph::noteSaved)
        return left
    }

    /** A sync writes between the app's look at the file and its own write: both events are in the file afterwards. */
    @Test
    fun anEventSyncedJustBeforeTheWriteIsNotWrittenOver() {
        val model = calendarOpen()
        val left = syncAfterReads(1)
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("saved") { storedEvents().singleOrNull { it.id == "e" }?.start == "2026-12-10T14:00" }
        assertEquals(0, left.get())
        assertEquals(setOf("e", "other-0"), storedEvents().map { it.id }.toSet())
        settle("the screen shows both") { model.calendar.value.events.size == 2 }
    }

    /** The file changes at every try: the edit stays on the screen as unsaved, through a reload too, and is saved later. */
    @Test
    fun anEditThatFindsNoQuietMomentStaysOnTheScreenAndIsSavedLater() {
        val model = calendarOpen()
        val left = syncAfterReads(1_000)
        model.message.value = null
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("told") { model.message.value?.contains("noch nicht gespeichert") == true }
        assertEquals("2026-12-10T14:00", model.calendar.value.events.single { it.id == "e" }.start)
        assertEquals("nothing is written over the other side", choir.start, storedEvents().single { it.id == "e" }.start)
        val reads = left.get()
        model.loadCalendar()
        settle("reload tried") { left.get() < reads }
        idle()
        assertEquals("a reload keeps the edit", "2026-12-10T14:00", model.calendar.value.events.single { it.id == "e" }.start)
        left.set(0)
        val others = storedEvents().count { it.title == "Vom Laptop" }
        assertTrue(others > 0)
        advance(10_000)
        settle("saved later") { storedEvents().single { it.id == "e" }.start == "2026-12-10T14:00" }
        assertTrue(storedEvents().count { it.title == "Vom Laptop" } >= others)
    }

    private fun keptEdits() = java.io.File(app.filesDir, "list-edits").walkTopDown().filter { it.isFile }.toList()

    /** The app is ended before the edit found a quiet moment: the next start brings it into the file. */
    @Test
    fun anEditThatWaitedWhenTheAppEndedIsMergedAtTheNextStart() {
        val model = calendarOpen()
        val left = syncAfterReads(1_000)
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("kept in the app's storage") { keptEdits().size == 1 }
        // Ended: nothing of this screen runs on.
        model.viewModelScope.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        idle()
        left.set(0)
        val others = storedEvents().count { it.title == "Vom Laptop" }
        assertEquals("not in the file yet", choir.start, storedEvents().single { it.id == "e" }.start)
        started(expectOpen = "A.md")
        settle("merged at the start") { storedEvents().single { it.id == "e" }.start == "2026-12-10T14:00" }
        assertTrue(others > 0 && storedEvents().count { it.title == "Vom Laptop" } >= others)
        settle("nothing waits any more") { keptEdits().isEmpty() }
        assertEquals(emptyList<String>(), conflictCopies())
    }

    /** What waited cannot be merged: it lies beside the list as a copy, and the list stays as it is. */
    @Test
    fun aWaitingEditThatCannotBeMergedBecomesACopy() {
        write("A.md", "# A\n")
        write("Kalender.md", calendarText(choir))
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val broken = calendarText(choir.copy(title = "Meine Probe")).replaceFirst("{", "{{")
        graph.listEdits.keep(graph.vaultId, "Kalender.md", null, broken)
        started(expectOpen = "A.md")
        settle("the copy") { conflictCopies().size == 1 && keptEdits().isEmpty() }
        assertEquals(broken, file(conflictCopies().single()).readText())
        assertEquals(calendarText(choir), file("Kalender.md").readText())
    }

    /** The write itself fails: the edit is kept in the app's storage, no reload takes it off the screen, and it is saved later. */
    @Test
    fun anEditWhoseWriteFailsIsKeptAndSavedLater() {
        val model = calendarOpen()
        val gated = gate()
        gated.failWrites = { it.startsWith("Kalender") }
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("kept in the app's storage") { keptEdits().size == 1 }
        assertTrue("told: ${model.message.value}", model.message.value != null)
        model.loadCalendar()
        advance(3_000)
        settle("reload over") { model.calendar.value.events.isNotEmpty() }
        assertEquals("a reload keeps the edit", "2026-12-10T14:00", model.calendar.value.events.single().start)
        assertEquals(choir.start, storedEvents().single().start)
        gated.failWrites = { false }
        model.loadCalendar()
        settle("saved later") { storedEvents().single().start == "2026-12-10T14:00" && keptEdits().isEmpty() }
    }

    /** A full disk: not even the app's storage takes the edit. It stays on the screen, and the notice says so. */
    @Test
    fun anEditThatCannotBeStoredAnywhereStaysOnTheScreen() {
        val model = calendarOpen()
        val gated = gate()
        gated.failWrites = { it.startsWith("Kalender") }
        val storage = java.io.File(app.filesDir, "list-edits")
        storage.deleteRecursively()
        storage.writeText("no folder can be made here")
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("told") { model.message.value?.contains("nur auf dem Bildschirm") == true }
        // Another device's change arrives: the reload must not replace the edit.
        write("Kalender.md", calendarText(choir.copy(notes = "Vom Laptop")))
        repeat(3) { model.loadCalendar(); advance(20_000) }
        settle("reloads over") { model.calendar.value.events.isNotEmpty() }
        assertEquals("2026-12-10T14:00", model.calendar.value.events.single().start)
        // A later edit counts on top of it.
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        storage.delete()
        gated.failWrites = { false }
        model.loadCalendar()
        settle("both edits saved") { storedEvents().single().let { it.start == "2026-12-10T14:00" && it.end == "2026-12-10T18:30" } }
        assertEquals("the other device's change is there too", "Vom Laptop", storedEvents().single().notes)
        settle("nothing waits any more") { keptEdits().isEmpty() }
    }

    private val lab = choir.copy(id = "b", title = "Labor")

    /** Another folder with a calendar of its own. */
    private fun folderB(): java.io.File {
        val other = java.nio.file.Files.createTempDirectory("other-folder").toFile()
        java.io.File(other, "B.md").writeText("# B\n")
        java.io.File(other, "Kalender.md").writeText(calendarText(lab))
        return other
    }

    private fun FaNotesViewModel.changeFolder(root: java.io.File) {
        val swap: () -> Unit = { graph.useDirectory(root) }
        FaNotesViewModel::class.java.getDeclaredMethod("switchVaultTo", String::class.java, kotlin.jvm.functions.Function0::class.java)
            .apply { isAccessible = true }.invoke(this, "Ordner", swap)
    }

    private fun FaNotesViewModel.changedTo(root: java.io.File) = settle("folder ${root.name} open") { graph.vaultId == ch.fasrv.fanotes.vault.directoryVaultId(root.absolutePath) }

    /** The folder is changed while a save runs and a later one waits for its turn: both end in the folder they were made in. */
    @Test
    fun anEditGoesToTheFolderItWasMadeInThoughAnotherOneIsOpenedMeanwhile() {
        val model = calendarOpen()
        val other = folderB()
        val before = java.io.File(other, "Kalender.md").readText()
        val gated = gate()
        gated.holdWrite = "Kalender.md"
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        awaitHeld(gated)
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        model.addHomework("Lesen", "Deutsch", "2026-12-11", "homework")
        model.changeFolder(other)
        repeat(20) { idle(); Thread.sleep(10) }
        assertTrue("the change waits for the saves", graph.vaultId != ch.fasrv.fanotes.vault.directoryVaultId(other.absolutePath))
        // Made while the change already waits: it has to wait for this one too.
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T19:30"))
        gated.release.countDown()
        model.changedTo(other)
        assertEquals("in its file before the change", "2026-12-10T19:30", storedEvents().single { it.id == "e" }.end)
        assertEquals(emptyList<java.io.File>(), keptEdits())
        settle("the other folder's calendar is shown") { model.calendar.value.events.map { it.title } == listOf("Labor") }
        repeat(3) { advance(10_000); Thread.sleep(50) }
        assertEquals("the other folder's calendar", before, java.io.File(other, "Kalender.md").readText())
        assertEquals("no list came with the edit", emptyList<String>(), other.list()!!.filter { it.startsWith("Hausaufgaben") })
        assertEquals(emptyList<ch.fasrv.fanotes.desk.HomeworkTask>(), model.homework.value.tasks)
        assertEquals("2026-12-10T14:00" to "2026-12-10T19:30", storedEvents().single { it.id == "e" }.let { it.start to it.end })
        assertTrue(file("Hausaufgaben.md").readText().contains("Lesen"))
        // An edit made there now is not merged with the first folder's list.
        model.moveCalendarOccurrence("b@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T15:00"))
        settle("saved there") { java.io.File(other, "Kalender.md").readText().contains("2026-12-10T15:00") }
        assertEquals(listOf("Labor"), ch.fasrv.fanotes.desk.parseCalendarMarkdown(java.io.File(other, "Kalender.md").readText()).events.map { it.title })
        model.usePrivateVault()
        model.changedTo(graph.defaultRoot)
        settle("back in the first folder") { model.calendar.value.events.any { it.id == "e" && it.end == "2026-12-10T19:30" } }
    }

    /** An edit that waits stays with its folder, and is saved when that one is open again. */
    @Test
    fun anEditThatWaitsIsSavedWhenItsFolderIsOpenAgain() {
        val model = calendarOpen()
        val other = folderB()
        val before = java.io.File(other, "Kalender.md").readText()
        val gated = gate()
        gated.failWrites = { it.startsWith("Kalender") }
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("kept in the app's storage") { keptEdits().size == 1 }
        model.changeFolder(other)
        model.changedTo(other)
        settle("the other folder's calendar is shown") { model.calendar.value.events.map { it.title } == listOf("Labor") }
        repeat(3) { advance(20_000); Thread.sleep(50) }
        assertEquals("the other folder's calendar", before, java.io.File(other, "Kalender.md").readText())
        assertEquals(listOf("Labor"), model.calendar.value.events.map { it.title })
        assertEquals("it still waits", 1, keptEdits().size)
        assertEquals(choir.start, storedEvents().single().start)
        model.usePrivateVault()
        settle("saved in its folder") { storedEvents().single().start == "2026-12-10T14:00" && keptEdits().isEmpty() }
    }

    /** No storage takes the edit: the folder is not changed, or the edit would be gone with the screen. */
    @Test
    fun theFolderStaysOpenWhileAnEditIsOnlyOnTheScreen() {
        val model = calendarOpen()
        val other = folderB()
        val otherBefore = java.io.File(other, "Kalender.md").readText()
        val gated = gate()
        gated.failWrites = { it.startsWith("Kalender") }
        val storage = java.io.File(app.filesDir, "list-edits")
        storage.deleteRecursively()
        storage.writeText("no folder can be made here")
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("told") { model.message.value?.contains("nur auf dem Bildschirm") == true }
        model.changeFolder(other)
        settle("refused") { model.message.value?.startsWith("Der Vault wurde nicht gewechselt") == true }
        assertEquals("2026-12-10T14:00", model.calendar.value.events.single().start)
        storage.delete()
        gated.failWrites = { false }
        model.changeFolder(other)
        model.changedTo(other)
        // A try of the refused change may still have been on its way when the storage was free again and the folder was not: then
        // the edit is in the app's storage, and goes into its folder when that is open again. Nowhere else, and never in neither.
        if (storedEvents().single().start != "2026-12-10T14:00") {
            assertTrue("in the file or in the app's storage", "2026-12-10T14:00" in keptEdits().single().readText())
        }
        assertEquals("the other folder has its own calendar", otherBefore, java.io.File(other, "Kalender.md").readText())
        model.usePrivateVault()
        settle("saved in its folder") { storedEvents().single().start == "2026-12-10T14:00" && keptEdits().isEmpty() }
        assertEquals(otherBefore, java.io.File(other, "Kalender.md").readText())
    }

    /** The app's storage takes the edit only after the change of folder was refused: it waits there, also over a new start. */
    @Test
    fun anEditKeptAfterTheRefusedChangeWaitsForItsFolder() {
        val model = calendarOpen()
        val other = folderB()
        val otherBefore = java.io.File(other, "Kalender.md").readText()
        gate().failWrites = { it.startsWith("Kalender") }
        val storage = java.io.File(app.filesDir, "list-edits")
        storage.deleteRecursively()
        storage.writeText("no folder can be made here")
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("told") { model.message.value?.contains("nur auf dem Bildschirm") == true }
        model.changeFolder(other)
        settle("refused") { model.message.value?.startsWith("Der Vault wurde nicht gewechselt") == true }
        storage.delete()
        settle("the next try keeps it in the app's storage") { advance(1_000); keptEdits().size == 1 }
        model.changeFolder(other)
        model.changedTo(other)
        assertEquals("2026-12-10T09:00", storedEvents().single().start)
        assertTrue("2026-12-10T14:00" in keptEdits().single().readText())
        idle()
        model.viewModelScope.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        idle()
        val next = started()
        repeat(3) { advance(10_000); Thread.sleep(30) }
        assertEquals("it waits for its folder", 1, keptEdits().size)
        assertEquals(otherBefore, java.io.File(other, "Kalender.md").readText())
        next.usePrivateVault()
        settle("saved in its folder") { storedEvents().single().start == "2026-12-10T14:00" && keptEdits().isEmpty() }
        assertEquals(otherBefore, java.io.File(other, "Kalender.md").readText())
    }

    /** The folder does not answer: the change gives up with a notice, and the save goes on when the folder answers again. */
    @Test
    fun aSaveThatHangsDoesNotHoldTheChangeOfFolderForEver() {
        val model = calendarOpen()
        val other = folderB()
        val home = graph.vaultId
        val gated = gate()
        gated.holdWrite = "Kalender.md"
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        awaitHeld(gated)
        model.resizeCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T18:30"))
        model.changeFolder(other)
        repeat(10) { idle(); Thread.sleep(10) }
        model.message.value = null
        advance(16_000)
        settle("given up") { model.message.value?.startsWith("Der Vault wurde nicht gewechselt") == true }
        assertEquals("the folder stays", home, graph.vaultId)
        assertEquals("2026-12-10T18:30", model.calendar.value.events.single().end)
        gated.release.countDown()
        settle("both edits saved") { storedEvents().single().let { it.start == "2026-12-10T14:00" && it.end == "2026-12-10T18:30" } }
        model.changeFolder(other)
        model.changedTo(other)
    }

    /** The app ends and starts with another folder; the edit is saved when its folder is opened, without a look at the calendar. */
    @Test
    fun anEditThatWaitsOutlivesAStartWithAnotherFolder() {
        val model = calendarOpen()
        val other = folderB()
        gate().failWrites = { it.startsWith("Kalender") }
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        settle("kept in the app's storage") { keptEdits().size == 1 }
        model.changeFolder(other)
        model.changedTo(other)
        idle()
        model.viewModelScope.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        idle()
        val before = java.io.File(other, "Kalender.md").readText()
        val next = started()
        repeat(3) { advance(10_000); Thread.sleep(30) }
        assertEquals("it waits for its folder", 1, keptEdits().size)
        assertEquals(before, java.io.File(other, "Kalender.md").readText())
        next.usePrivateVault()
        settle("saved in its folder") { storedEvents().single().start == "2026-12-10T14:00" && keptEdits().isEmpty() }
    }

    /** What the app works out from the task list is dropped in another folder, and worked out again in its own one. */
    @Test
    fun aTasksDayInTheCalendarIsWorkedOutAgainInItsOwnFolder() {
        val model = calendarOpen()
        val other = folderB()
        val before = java.io.File(other, "Kalender.md").readText()
        val gated = gate()
        gated.holdWrite = "Kalender.md"
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        awaitHeld(gated)
        model.addHomework("Lesen", "Deutsch", "2026-12-11", "homework")
        // Past the change of folder that would wait: the task's saves find the other folder.
        graph.useDirectory(other)
        gated.release.countDown()
        settle("the task waits") { keptEdits().size >= 1 }
        repeat(3) { advance(10_000); Thread.sleep(30) }
        assertEquals(before, java.io.File(other, "Kalender.md").readText())
        assertEquals(emptyList<String>(), other.list()!!.filter { it.startsWith("Hausaufgaben") })
        model.usePrivateVault()
        model.changedTo(graph.defaultRoot)
        settle("the task is in its list") { ch.fasrv.fanotes.vault.readManagedNoteText(DirectoryVault(graph.defaultRoot.toPath()), "Hausaufgaben.md")?.contains("Lesen") == true && keptEdits().isEmpty() }
        model.loadCalendar()
        settle("and its day in the calendar") { storedEvents().any { it.title.contains("Lesen") } && storedEvents().any { it.id == "e" } }
    }

    /** A folder without lists: the first save makes the note. Every reader has its entry at once, and the next save keeps it. */
    @Test
    fun theFirstEntriesOfANewListAreAllKept() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        fun stored(list: String) = ch.fasrv.fanotes.vault.readManagedNoteText(DirectoryVault(graph.defaultRoot.toPath()), list).orEmpty()
        model.addHomework("Lesen", "Deutsch", "2026-12-11", "homework")
        settle("the first task is stored") { "Lesen" in stored("Hausaufgaben.md") }
        assertEquals(listOf("Lesen"), model.homework.value.tasks.map { it.title })
        model.addHomework("Rechnen", "Mathe", "2026-12-12", "homework")
        settle("the second task is stored") { "Rechnen" in stored("Hausaufgaben.md") }
        assertTrue("the first one is still there", "Lesen" in stored("Hausaufgaben.md"))
        model.loadHomework()
        advance(3_000)
        settle("both are shown") { model.homework.value.tasks.map { it.title }.toSet() == setOf("Lesen", "Rechnen") }
        settle("both days are in the calendar") { stored("Kalender.md").let { "Lesen" in it && "Rechnen" in it } }
    }

    @Test
    fun theFirstEntriesOfANewCalendarAreAllKept() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        fun stored() = ch.fasrv.fanotes.vault.readManagedNoteText(DirectoryVault(graph.defaultRoot.toPath()), "Kalender.md").orEmpty()
        for ((day, title) in listOf("Probe", "Turnen", "Zahnarzt").withIndex()) {
            model.addCalendarEvent(title, "2026-12-1$day", model.calendar.value.calendars.firstOrNull()?.id.orEmpty())
            settle("$title is stored") { title in stored() }
        }
        assertEquals(listOf("Probe", "Turnen", "Zahnarzt"), listOf("Probe", "Turnen", "Zahnarzt").filter { it in stored() })
        model.loadCalendar()
        advance(3_000)
        settle("all are shown") { model.calendar.value.events.map { it.title }.toSet() == setOf("Probe", "Turnen", "Zahnarzt") }
    }

    /** The last guard, for a folder that changed past [FaNotesViewModel.switchVaultTo]: kept for its own folder, written to no other. */
    @Test
    fun aSaveThatFindsAnotherFolderWritesNothingThere() {
        val model = calendarOpen()
        val other = folderB()
        val before = java.io.File(other, "Kalender.md").readText()
        val gated = gate()
        gated.holdRead = "Kalender.md"
        model.loadCalendar()
        awaitHeld(gated)
        model.moveCalendarOccurrence("e@2026-12-10", java.time.LocalDateTime.parse("2026-12-10T14:00"))
        val home = graph.vaultId
        graph.useDirectory(other)
        gated.release.countDown()
        settle("kept for its folder") { graph.listEdits.waiting(home, "Kalender.md").size == 1 }
        assertEquals(before, java.io.File(other, "Kalender.md").readText())
    }

    /** Both sides gave a calendar another name: the user's side is kept as a copy, not only refused with a notice. */
    @Test
    fun anEditThatCannotBeMergedAtTheFirstTryBecomesACopy() {
        val model = calendarOpen()
        val shown = model.calendar.value
        val id = shown.calendars.first().id
        val other = ch.fasrv.fanotes.desk.serializeCalendarMarkdown(ch.fasrv.fanotes.desk.renameCalendarList(shown, id, "Vom Laptop"))
        write("Kalender.md", other)
        model.renameCalendarList(id, "Von Hand")
        settle("the copy") { conflictCopies().size == 1 }
        assertEquals("Von Hand", ch.fasrv.fanotes.desk.parseCalendarMarkdown(file(conflictCopies().single()).readText()).calendars.first { it.id == id }.name)
        assertEquals("the list stays as the other device left it", other, file("Kalender.md").readText())
        settle("the screen shows the list") { model.calendar.value.calendars.first { it.id == id }.name == "Vom Laptop" }
        assertTrue(model.message.value?.contains("Deine Version liegt in") == true)
        assertEquals(0, keptEdits().size)
    }

    /** The sync must learn that the copy was removed; one that is only missing comes back with the next cycle. */
    @Test
    fun everyChoiceInAConflictTellsTheSyncThatTheCopyIsGone() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        // The kept state of a session that expired: a delete is noted there without a server.
        val state = ch.fasrv.fanotes.vault.syncStateFile(java.io.File(app.filesDir, "sync-state"), graph.vaultId)
        state.parentFile?.mkdirs()
        state.writeText("""{"version":1,"accountId":"test-account","cursor":0,"files":{},"conflicts":[],"pendingDeletes":[]}""")
        val model = started(expectOpen = "A.md")
        for (choice in listOf("remote", "local", "both")) {
            val copy = "A (Konflikt $choice).md"
            write(copy, "# A\n\n$choice\n")
            model.message.value = null
            model.resolveConflict(ch.fasrv.fanotes.sync.SyncConflict("A.md", copy, "2026-12-08T00:00:00Z"), choice)
            settle("$choice resolved") { !file(copy).exists() && model.message.value == "Konflikt gelöst." }
            assertTrue("$choice: the sync was not told", state.readText().substringAfter("\"pendingDeletes\"").substringBefore(']').contains(copy))
        }
    }

    /** The note is on screen while its worksheet still loads: a text box opened then must not be closed by the end of the load. */
    @Test
    fun aTextBoxOpenedWhileTheWorksheetLoadsStaysOpen() {
        write("A.md", "# A\n")
        write("N.md", ch.fasrv.fanotes.famd.attachWorksheet("# N\n", "blatt-1"))
        write(".fanotes/worksheets/blatt-1.json", """{"id":"blatt-1","title":"Blatt","kind":"image","sourceRelativePath":"Blatt.png"}""")
        write("Blatt.png", "kein Bild")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.focusNoteTextField("alt")
        val gated = gate()
        gated.holdRead = "Blatt.png"
        model.openPath("N.md")
        awaitHeld(gated)
        assertEquals("N.md", model.open.value?.path)
        assertEquals("the box of the note before is closed", null, model.noteTextFieldFocus.value)
        assertTrue("the note is still loading", model.openJob?.isCompleted == false)
        model.focusNoteTextField("a")
        gated.release.countDown()
        awaitReleased(gated)
        settle("note opened") { model.openJob?.isCompleted != false }
        assertEquals("a", model.noteTextFieldFocus.value)
    }

    @Test
    fun theCalendarExportWritesTheFileOffTheMainThread() {
        write("A.md", "# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        val target = java.io.File(graph.defaultRoot.parentFile, "export-test.ics")
        model.exportCalendarIcsTo(android.net.Uri.fromFile(target))
        settle("ics written") { target.isFile && target.readText().startsWith("BEGIN:VCALENDAR") }
        target.delete()
    }

    @Test
    fun closingAnUnchangedSplitDoesNotWriteItBack() {
        // A-13: closing the split wrote the copy it had loaded over the newer synced file.
        write("A.md", "# A\n")
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadSplit("B.md")
        settle("split") { model.splitMarkdown.value.startsWith("# B") }
        write("B.md", "# B\n\nsynced\n")
        model.closeSplit()
        Thread.sleep(300)
        idle()
        assertEquals("# B\n\nsynced\n", file("B.md").readText())
    }

    @Test
    fun typingWhileTheBackdropOfANewNoteLoadsIsSaved() {
        // An edit made while a worksheet backdrop loaded was marked saved when the load ended, and never written.
        write("A.md", "# A\n")
        write("W.md", ch.fasrv.fanotes.famd.attachWorksheet("# W\n", "sheet1"))
        write(".fanotes/worksheets/sheet1.json", """{"sourceRelativePath":"missing.png","title":"Sheet"}""")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        val gated = gate()
        gated.holdRead = ".fanotes/worksheets/sheet1.json"
        model.openPath("W.md")
        awaitHeld(gated)
        settle("W shown") { model.open.value?.path == "W.md" }
        model.updateMarkdown("# W\n\ntyped during the backdrop\n")
        gated.holdRead = null
        gated.release.countDown()
        awaitReleased(gated)
        settle("open finished") { model.openJob?.isCompleted != false }
        assertTrue(model.unsaved.value)
        model.saveInBackground()
        settle("saved") { file("W.md").readText().contains("typed during the backdrop") }
        assertTrue(model.awaitDiskWrites(2_000))
    }

    @Test
    fun swappingWithAnUnchangedSplitDoesNotWriteItOverANewerFile() {
        // The swap wrote the split's stale copy over the file another app or sync had changed since.
        write("A.md", "# A\n")
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadSplit("B.md")
        settle("split") { model.splitMarkdown.value.startsWith("# B") }
        write("B.md", "# B\n\nsynced\n")
        model.swapSplit()
        settle("swapped") { model.open.value?.path == "B.md" }
        assertTrue(model.awaitDiskWrites(2_000))
        assertEquals("# B\n\nsynced\n", file("B.md").readText())
        assertEquals(emptyList<String>(), graph.defaultRoot.listFiles().orEmpty().map { it.name }.filter { it.contains("Konflikt") })
    }

    @Test
    fun swappingWithAnEditedSplitOverANewerFileKeepsBothVersions() {
        write("A.md", "# A\n")
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadSplit("B.md")
        settle("split") { model.splitMarkdown.value.startsWith("# B") }
        model.updateSplitMarkdown("# B\n\nmine\n")
        write("B.md", "# B\n\nsynced\n")
        model.swapSplit()
        settle("conflict copy") { graph.defaultRoot.listFiles().orEmpty().any { it.name.contains("Konflikt") } }
        assertEquals("# B\n\nsynced\n", file("B.md").readText())
        val copy = graph.defaultRoot.listFiles().orEmpty().first { it.name.contains("Konflikt") }
        assertTrue(copy.readText().contains("mine"))
    }

    @Test
    fun typingIntoTheOldSplitWhileTheNextSplitNoteLoadsIsSaved() {
        // The new split note replaced the old one and its pending save, so the text typed meanwhile was never written.
        write("A.md", "# A\n")
        write("B.md", "# B\n")
        write("C.md", "# C\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadSplit("B.md")
        settle("split B") { model.splitMarkdown.value.startsWith("# B") }
        val gated = gate()
        gated.holdRead = "C.md"
        model.loadSplit("C.md")
        awaitHeld(gated)
        model.updateSplitMarkdown("# B\n\ntyped while C loads\n")
        gated.holdRead = null
        gated.release.countDown()
        awaitReleased(gated)
        settle("split C") { model.splitMarkdown.value.startsWith("# C") }
        settle("B saved") { file("B.md").readText().contains("typed while C loads") }
        assertEquals("# C\n", file("C.md").readText())
    }

    @Test
    fun switchingTheSplitNoteGoesOnAfterTheOldOnesSaveMadeAConflictCopy() {
        // The old split's save hit a newer file on disk; the reload that followed cancelled the switch to the new note.
        write("A.md", "# A\n")
        write("B.md", "# B\n")
        write("C.md", "# C\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.loadSplit("B.md")
        settle("split B") { model.splitMarkdown.value.startsWith("# B") }
        val gated = gate()
        gated.holdRead = "C.md"
        model.loadSplit("C.md")
        awaitHeld(gated)
        // Typed into B while C is read; B changed on disk meanwhile.
        model.updateSplitMarkdown("# B\n\nmine\n")
        write("B.md", "# B\n\nsynced\n")
        gated.holdRead = null
        gated.release.countDown()
        awaitReleased(gated)
        settle("conflict copy") { graph.defaultRoot.listFiles().orEmpty().any { it.name.contains("Konflikt") } }
        settle("split C") { model.splitPath.value == "C.md" && model.splitMarkdown.value.startsWith("# C") }
        assertEquals("# B\n\nsynced\n", file("B.md").readText())
        assertTrue(graph.defaultRoot.listFiles().orEmpty().first { it.name.contains("Konflikt") }.readText().contains("mine"))
    }

    @Test
    fun undoingASectionEditPutsTheMovedPictureBackAndRedoMovesItAgain() {
        // The ink step of the section edit was undone, but the picture it had pushed down stayed where the edit put it.
        write("A.md", ch.fasrv.fanotes.famd.attachWorksheet("# A\n", "sheet1"))
        write(".fanotes/worksheets/sheet1.json", """{"kind":"image","sourceRelativePath":"missing.png","title":"Sheet","aspect":0.5,"placement":{"x":0.1,"y":0.5,"width":0.4}}""")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        fun stored(): Double = (ch.fasrv.fanotes.json.parseJson(file(".fanotes/worksheets/sheet1.json").readText()) as ch.fasrv.fanotes.json.JsonValue.Obj).obj("placement")!!.double("y")!!
        // The sheet's image file is not decoded under this test's graphics: the slice the backdrop would hold is set directly.
        model.backdrop.value = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.1, 0.5, 0.4), storedAspect = 0.5))
        assertEquals(0.5, stored(), 1e-9)
        model.insertSection(0.2)
        settle("picture pushed down") { stored() > 0.5 + 1e-6 }
        val moved = stored()
        model.undo()
        settle("picture back") { kotlin.math.abs(stored() - 0.5) < 1e-9 }
        model.redo()
        settle("picture pushed again") { kotlin.math.abs(stored() - moved) < 1e-9 }
    }

    /** A box "in" and a picture on the same height, a box "low" further down; two sections, the first one around "in". */
    private fun sectionNote(name: String, sheet: String) {
        val text = ch.fasrv.fanotes.famd.attachWorksheet("# $name\n", sheet).trimEnd() + "\n\n<!-- fanotes-ink:$name-ink -->\n"
        fun line(y: Double) = """{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":$y,"t":1,"pressure":0.5},{"x":0.3,"y":$y,"t":2,"pressure":0.5}]}"""
        fun box(id: String, y: Double) = """{"id":"$id","page":1,"x":0.5,"y":$y,"width":0.3,"text":"$id","fontSize":16,"aspect":2.0}"""
        fun band(id: String, top: Double) = """{"id":"$id","top":$top,"bodyTop":${top + 0.04},"collapsed":false,"hidden":null}"""
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z","ink":{"schemaVersion":1,"title":"Handschrift","paperStyle":"lines","sourceWidth":900,"sourceHeight":1800,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[${line(0.3)},${line(0.8)}],"sections":[${band("one", 0.2)},${band("two", 0.6)}]},"worksheets":[],"textFields":[${box("in", 0.4)},${box("low", 0.8)}]}"""
        write("$name.md", text)
        write("$name.famd", "$text\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
        write(".fanotes/worksheets/$sheet.json", """{"kind":"image","sourceRelativePath":"missing.png","title":"Sheet","aspect":0.5,"placement":{"x":0.5,"y":0.8,"width":0.3}}""")
    }
    private fun storedY(sheet: String) = (ch.fasrv.fanotes.json.parseJson(file(".fanotes/worksheets/$sheet.json").readText()) as ch.fasrv.fanotes.json.JsonValue.Obj).obj("placement")!!.double("y")!!
    private fun tops(fields: List<ch.fasrv.fanotes.desk.NoteTextField>, ink: ch.fasrv.fanotes.ink.InkSession) =
        fields.associate { it.id to Math.round(ch.fasrv.fanotes.desk.noteTextFieldTopPx(it, ink.document.sourceWidth, ink.document.sourceHeight)) }
    private fun folded(ink: ch.fasrv.fanotes.ink.InkSession) = ch.fasrv.fanotes.ink.hiddenSectionTextBoxIds(ink.document) + ch.fasrv.fanotes.ink.hiddenSectionPictureIds(ink.document)

    @Test
    fun whatIsDraggedAfterASectionStepKeepsThatMoveThroughUndoAndRedo() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        model.backdrop.value = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3), storedAspect = 0.5))
        val ink = model.session
        fun tops() = tops(model.noteTextFields.value, ink)
        fun picture() = Math.round(model.backdrop.value.single().placement!!.y * ink.document.sourceWidth)
        fun drag(id: String, top: Double) = model.moveNoteTextField(id, ch.fasrv.fanotes.desk.NoteLinkPoint(1, 0.1, top / ink.document.sourceHeight), ink.document.sourceHeight / ink.document.sourceWidth)
        assertEquals(mapOf("in" to 720L, "low" to 1440L), tops())
        // Folded, opened, the box dragged out: the undo folds the section again without it.
        model.toggleInkSection("one"); val step = 1440 - tops().getValue("low")
        assertEquals(setOf("in", "sheet1"), folded(ink)); assertTrue(step > 0)
        model.toggleInkSection("one"); assertEquals(emptySet<String>(), folded(ink))
        drag("in", 90.0); drag("low", 1600.0)
        repeat(2) {
            model.undo()
            assertEquals(setOf("sheet1"), folded(ink)); assertEquals(mapOf("in" to 90L, "low" to 1600 - step), tops())
            model.redo()
            assertEquals(emptySet<String>(), folded(ink)); assertEquals(mapOf("in" to 90L, "low" to 1600L), tops()); assertEquals(720L, picture())
        }
        // The picture, moved after an undo of an insert (a drag of it is a step of its own, but the redo is still there).
        model.insertSection(0.05)
        val header = tops().getValue("low") - 1600
        assertEquals(720 + header, picture())
        model.undo(); assertEquals(720L, picture())
        model.placeWorksheetImage("sheet1", ch.fasrv.fanotes.desk.SheetImagePlacement(0.1, 1.5, 0.3))
        settle("the picture is dragged") { picture() == 1350L }
        model.redo(); assertEquals(1350 + header, picture())
        model.undo(); assertEquals(1350L, picture()); assertEquals(mapOf("in" to 90L, "low" to 1600L), tops())
        settle("the record") { kotlin.math.abs(storedY("sheet1") - 1.5) < 1e-6 }
        settle("the save") { advance(500); !model.unsaved.value }
        val stored = kotlinx.coroutines.runBlocking { graph.store.readNote("A.md") }
        assertEquals(mapOf("in" to 90L, "low" to 1600L), tops(ch.fasrv.fanotes.desk.parseNoteTextFields(stored.payload.array("textFields")), ink))
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    /**
     * The tablet does not tell the session of a box or picture that changed while a palm rubs, so the redo comes back with the ink. Every
     * way the tablet changes one, around the redo and undo of an insert, a fold and an unfold: as without the palm, and nothing is lost.
     */
    @Test
    fun aBoxOrPictureChangedWhileAPalmRubsStaysChangedThroughTheRedoThatComesBack() {
        comparePalmEdits("erase")
    }

    @Test fun aBoxOrPictureChangedDuringAPalmDragKeepsItsChangeAndRedo() = comparePalmEdits("move")

    @Test fun aBoxOrPictureChangedDuringAPalmTurnKeepsItsChangeAndRedo() = comparePalmEdits("turn")

    private fun comparePalmEdits(gesture: String) {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        val ink = model.session
        val note = model.open.value!!; val page = ink.document; val boxes = model.noteTextFields.value
        val sheet = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3), storedAspect = 0.5))
        fun picture() = model.backdrop.value.single().placement!!
        fun aspect() = ink.document.sourceHeight / ink.document.sourceWidth
        fun drag(id: String, top: Double) = model.moveNoteTextField(id, NoteLinkPoint(1, 0.1, top / ink.document.sourceHeight), aspect())
        /** As a save does it that found the box somewhere else on the disk. */
        fun merged(way: String) {
            val sent = model.open.value!!
            val fields = ch.fasrv.fanotes.desk.patchNoteTextField(model.noteTextFields.value, "low", x = 0.2, y = 100 / ink.document.sourceHeight, sheetAspect = aspect())
            val saved = sent.copy(payload = writeNoteTextFields(sent.payload, fields))
            val type = ch.fasrv.fanotes.vault.OpenNote::class.java
            if (way == "keepNewerTextFields") FaNotesViewModel::class.java.getDeclaredMethod(way, type, type).apply { isAccessible = true }.invoke(model, sent, saved)
            else { model.open.value = saved; FaNotesViewModel::class.java.getDeclaredMethod(way, type).apply { isAccessible = true }.invoke(model, saved) }
            assertEquals(100L, tops(model.noteTextFields.value, ink).getValue("low"))
        }
        val acts = listOf<Pair<String, () -> Unit>>(
            "text" to { model.updateNoteTextFieldText("low", "neu") },
            "style" to { model.styleNoteTextField("low", 24, true, "#aa0000", true) },
            "wider" to { model.widenNoteTextField("low", 0.45) },
            "moved in the part that moves" to { drag("low", 1500.0) },
            "moved to the part that stays" to { drag("low", 20.0) },
            "new" to { model.storePlacedTextField(NoteTextField("tf-new", 1, 0.1, 1450 / ink.document.sourceHeight, 0.3, "neu", 16, aspect = aspect())) },
            "deleted" to { model.removeNoteTextField("low") },
            "picture" to { model.placeWorksheetImage("sheet1", ch.fasrv.fanotes.desk.SheetImagePlacement(0.1, 1.5, 0.3)); settle("the picture is dragged") { picture().x == 0.1 } },
            "merged into newer boxes" to { merged("keepNewerTextFields") },
            "merged by a save" to { merged("adoptSavedTextFields") },
        )
        val steps = listOf<Pair<String, () -> Unit>>(
            "insert" to { model.insertSection(0.05) },
            "fold" to { model.toggleInkSection("one") },
            "unfold" to { model.toggleInkSection("one"); model.toggleInkSection("one") },
        )
        /** Boxes but for their edit time, the picture's px and what is folded away. */
        fun state() = Triple(model.noteTextFields.value.map { it.copy(updatedAt = null, y = 0.0, aspect = null) } to tops(model.noteTextFields.value, ink), Math.round(picture().x * 900) to Math.round(picture().y * 900), folded(ink))
        fun around(step: () -> Unit, act: () -> Unit, palm: Boolean): List<Any> {
            // The loaded note again, with empty histories.
            ink.replace(page); model.open.value = note; model.noteTextFields.value = boxes; model.backdrop.value = sheet
            step(); model.undo()
            val before = state()
            val strokes = ink.document.strokes
            if (palm) {
                val now = "2026-12-01T10:00:01.000Z"
                when (gesture) {
                    "erase" -> {
                        ink.beginErase()
                        assertTrue(ink.eraseSamples(listOf(strokes.last().points[0]), 12.0, now))
                    }
                    "move" -> {
                        ink.selectIndices(setOf(strokes.lastIndex))
                        ink.beginMove()
                        ink.moveSelection(0.05, 0.02, now)
                    }
                    "turn" -> {
                        ink.selectIndices(setOf(strokes.lastIndex))
                        ink.beginRotate()
                        assertTrue(ink.rotateSelectionTo(30.0, ink.selectionCenter()!!, now))
                    }
                }
                assertTrue(ink.redoSetAside)
            }
            act()
            if (palm) {
                val now = "2026-12-01T10:00:02.000Z"
                assertTrue(if (gesture == "erase") ink.cancelErase(now) else ink.cancelMove(now))
                assertEquals(strokes, ink.document.strokes)
            }
            val meant = state()
            assertFalse("the act does something", before == meant)
            assertTrue(model.canRedo)
            model.redo(); val redone = state()
            assertEquals("text, style, x and width after the redo", meant.first.first, redone.first.first)
            model.undo()
            assertEquals("all of it after the undo", meant, state())
            model.redo(); assertEquals(redone, state())
            return listOf(meant, redone)
        }
        for ((kind, step) in steps) for ((name, act) in acts) {
            // Folded away with its section: nobody can drag it.
            if (kind == "unfold" && name == "picture") continue
            assertEquals("$kind, $name", around(step, act, palm = false), around(step, act, palm = true))
        }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test fun aPictureMovedDuringAPalmDragCanStillBeUndone() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        val ink = model.session
        val original = ink.document.strokes
        val place = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3)
        model.backdrop.value = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = place, storedAspect = 0.5))
        model.beforePageChange = { ink.cancelMove("2026-12-01T10:00:02.000Z") }
        ink.selectIndices(setOf(0))
        ink.beginMove()
        ink.moveSelection(0.05, 0.02, "2026-12-01T10:00:01.000Z")
        model.placeWorksheetImage("sheet1", place.copy(x = 0.1))
        settle("picture moved") { model.backdrop.value.single().placement?.x == 0.1 }
        model.beforePageChange()
        assertEquals(original, ink.document.strokes)
        assertTrue(model.canUndo)
        model.undo()
        settle("picture restored") { model.backdrop.value.single().placement == place }
        assertEquals(original, ink.document.strokes)
    }

    /** The first of two writes of a picture's record takes longer than the second: the record ends with the place on show all the same. */
    @Test
    fun aQuickUndoAndRedoLeaveThePictureRecordWithThePlaceOnShow() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        model.backdrop.value = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3), storedAspect = 0.5))
        model.insertSection(0.05)
        fun shown() = model.backdrop.value.single().placement!!.y
        val inserted = shown()
        settle("the first record") { kotlin.math.abs(storedY("sheet1") - inserted) < 1e-6 }
        val inner = graph.vault
        val writes = java.util.concurrent.atomic.AtomicInteger(); val ended = java.util.concurrent.atomic.AtomicInteger(); val second = CountDownLatch(1)
        graph.vault = object : VaultIo by inner {
            override fun write(path: String, bytes: ByteArray) {
                if (path != ".fanotes/worksheets/sheet1.json") return inner.write(path, bytes)
                val turn = writes.incrementAndGet()
                if (turn == 1) second.await(1, TimeUnit.SECONDS)
                inner.write(path, bytes)
                if (turn == 2) second.countDown()
                ended.incrementAndGet()
            }
        }
        model.undo(); assertEquals(0.8, shown(), 1e-6); model.redo(); assertEquals(inserted, shown(), 1e-9)
        settle("both writes") { ended.get() == 2 }
        assertEquals(inserted, storedY("sheet1"), 1e-9)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    private val sheetRecord = ".fanotes/worksheets/sheet1.json"

    /** Note A with a placed picture, and the first write of the picture's record held on the disk. */
    private fun pictureRecordHeld(annotations: Boolean = false): Pair<FaNotesViewModel, GatedVault> {
        sectionNote("A", "sheet1")
        if (annotations) seedAnnotations()
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        model.backdrop.value = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3), storedAspect = 0.5))
        val gated = gate()
        gated.holdWrite = sheetRecord
        model.placeWorksheetImage("sheet1", ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 1.0, 0.3))
        awaitHeld(gated)
        gated.holdWrite = null
        return model to gated
    }

    private fun seedAnnotations() {
        write(sheetRecord, file(sheetRecord).readText().dropLast(1) +
            ""","textBoxes":[{"id":"box","text":"old","page":3,"x":0.31,"y":0.52,"width":0.41,"fontSize":21}],"highlights":[{"id":"mark"}]}""")
    }

    private fun storedBoxes() = ch.fasrv.fanotes.desk.parseWorksheetBoxes(file(sheetRecord).readText())
    private fun storedMarks() = ch.fasrv.fanotes.desk.parseWorksheetHighlights(file(sheetRecord).readText())

    private fun editBehindPicture(edit: (FaNotesViewModel) -> Unit) {
        val (model, gated) = pictureRecordHeld(annotations = true)
        settle("annotations") { model.worksheetBoxes.value.isNotEmpty() }
        edit(model)
        // An unguarded edit can finish here, only to be erased by the held picture write.
        repeat(30) { idle(); Thread.sleep(10) }
        gated.release.countDown()
        model.openPath("B.md")
        settle("B open") { model.open.value?.path == "B.md" }
        assertEquals(1.0, storedY("sheet1"), 1e-6)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test fun worksheetRecordAddBox() {
        editBehindPicture { it.placeWorksheetBox("sheet1", 1, 0.2, 0.3) {} }
        assertEquals(2, storedBoxes().size)
    }

    @Test fun worksheetRecordDeleteBox() {
        editBehindPicture { it.removeWorksheetBox("box") }
        assertTrue(storedBoxes().isEmpty())
    }

    @Test fun worksheetRecordAddHighlight() {
        editBehindPicture { it.addWorksheetHighlight("sheet1", ch.fasrv.fanotes.desk.WorksheetHighlight("new", 1, 0.2, 0.3, 0.1, 0.1)) }
        assertEquals(listOf("mark", "new"), storedMarks().map { it.id })
    }

    @Test fun worksheetRecordRemoveHighlight() {
        editBehindPicture { it.removeWorksheetHighlight("mark") }
        assertTrue(storedMarks().isEmpty())
    }

    private fun annotatedSheet(): Pair<FaNotesViewModel, GatedVault> {
        sectionNote("A", "sheet1")
        seedAnnotations()
        write("B.md", "# B\n")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        settle("annotations") { model.worksheetBoxes.value.isNotEmpty() && model.worksheetHighlights.value.isNotEmpty() }
        return model to gate()
    }

    @Test fun worksheetRecoveryRestoresTheBoxAsShownAfterAnExternalDelete() {
        val (model, _) = annotatedSheet()
        val shown = storedBoxes().single()
        write(sheetRecord, """{"title":"changed elsewhere","highlights":[{"id":"other"}]}""")
        model.updateWorksheetBox("box", "latest")
        model.openPath("B.md")
        settle("open finished") { model.openJob?.isCompleted == true }
        assertEquals("B.md", model.open.value?.path)
        assertEquals(shown.copy(text = "latest"), storedBoxes().single())
        assertEquals("other", storedMarks().single().id)
    }

    @Test fun worksheetRecoveryLocalBoxDeletionWinsOverQueuedTyping() {
        val (model, gated) = annotatedSheet()
        gated.holdWrite = sheetRecord
        model.updateWorksheetBox("box", "first")
        awaitHeld(gated)
        gated.holdWrite = null
        model.updateWorksheetBox("box", "queued")
        model.removeWorksheetBox("box")
        model.openPath("B.md")
        gated.release.countDown()
        settle("B open") { model.open.value?.path == "B.md" }
        assertTrue(storedBoxes().isEmpty())
        assertTrue(graph.noteRecovery.list().isEmpty())
    }

    @Test fun worksheetRecoveryLocalSheetDeletionFollowsAHeldWrite() {
        val (model, gated) = annotatedSheet()
        gated.holdWrite = sheetRecord
        model.updateWorksheetBox("box", "first")
        awaitHeld(gated)
        gated.holdWrite = null
        gated.failWrites = { it == sheetRecord }
        model.updateWorksheetBox("box", "queued")
        model.removeWorksheet("sheet1")
        model.acceptConfirm()
        try {
            settle("detached") { !file("A.md").readText().contains("sheet1") }
            repeat(15) { idle(); Thread.sleep(10) }
            assertTrue("deletion waits", file(sheetRecord).exists())
        } finally { gated.release.countDown() }
        model.openPath("B.md")
        settle("open finished") { model.openJob?.isCompleted == true }
        assertEquals("B.md", model.open.value?.path)
        assertFalse(file(sheetRecord).exists())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test fun worksheetRecoveryMissingSheetLeavesACopyAndAllowsNavigation() {
        val (model, _) = annotatedSheet()
        assertTrue(file(sheetRecord).delete())
        model.updateWorksheetBox("box", "lost sheet")
        model.openPath("B.md")
        settle("open finished") { model.openJob?.isCompleted == true }
        assertEquals("B.md", model.open.value?.path)
        assertFalse(file(sheetRecord).exists())
        assertTrue(graph.noteRecovery.list().any { graph.noteRecovery.read(it).markdown.orEmpty().contains("lost sheet") })
        assertEquals(WORK_KEPT_NOTICE.replace("{1}", "A"), model.message.value)
    }

    @Test fun worksheetRecoveryDamagedRecordAllowsFolderSwitchWithoutOverwrite() {
        val (model, _) = annotatedSheet()
        val other = folderB()
        val damaged = """{"textBoxes":["""
        write(sheetRecord, damaged)
        model.updateWorksheetBox("box", "damaged sheet")
        model.changeFolder(other)
        model.changedTo(other)
        assertEquals(damaged, file(sheetRecord).readText())
        assertTrue(graph.noteRecovery.list().any { graph.noteRecovery.read(it).markdown.orEmpty().contains("damaged sheet") })
    }

    @Test fun worksheetRecoveryOneFailureDoesNotStopOtherRetries() {
        val (model, gated) = annotatedSheet()
        var second: String? = null
        model.placeWorksheetBox("sheet1", 1, 0.2, 0.3) { second = it }
        settle("second box") { second != null }
        val writes = java.util.concurrent.atomic.AtomicInteger()
        gated.failWrites = { it == sheetRecord && writes.incrementAndGet() <= 3 }
        model.updateWorksheetBox("box", "one")
        model.updateWorksheetBox(second!!, "two")
        model.openPath("B.md")
        settle("both retried") { model.openJob?.isCompleted == true }
        assertEquals("A.md", model.open.value?.path)
        assertEquals(1, storedBoxes().count { it.text in listOf("one", "two") })
        model.openPath("B.md")
        settle("B open") { model.open.value?.path == "B.md" }
        assertEquals(setOf("one", "two"), storedBoxes().map { it.text }.toSet())
    }

    @Test fun worksheetRecordFailureKeepsTextAndReleasesTheLock() {
        val (model, gated) = annotatedSheet()
        gated.failWrites = { it == sheetRecord }
        model.message.value = null
        model.updateWorksheetBox("box", "keep me")
        settle("failed typing is reported") { model.message.value != null || crashes.isNotEmpty() }
        assertTrue(crashes.toString(), crashes.isEmpty())
        model.openPath("B.md")
        settle("failed retry") { model.openJob?.isCompleted == true }
        assertEquals("A.md", model.open.value?.path)
        assertEquals("old", storedBoxes().single().text)
        gated.failWrites = { false }
        model.removeWorksheetHighlight("mark")
        settle("another write and overlay refresh") { model.worksheetHighlights.value.isEmpty() }
        assertEquals("keep me", model.worksheetBoxes.value.single().box.text)
        model.openPath("B.md")
        settle("B open") { model.open.value?.path == "B.md" }
        assertEquals("keep me", storedBoxes().single().text)
        assertTrue(storedMarks().isEmpty())
    }

    @Test fun worksheetRecordQueuedTextStaysInItsFolder() {
        val (model, gated) = annotatedSheet()
        val other = folderB()
        val theirs = java.io.File(other, sheetRecord).apply { parentFile!!.mkdirs(); writeText(file(sheetRecord).readText()) }
        val before = theirs.readText()
        gated.holdWrite = sheetRecord
        model.updateWorksheetBox("box", "first")
        awaitHeld(gated)
        model.changeFolder(other)
        model.updateWorksheetBox("box", "last")
        gated.release.countDown()
        model.changedTo(other)
        assertEquals("last", storedBoxes().single().text)
        assertEquals(before, theirs.readText())
    }

    @Test fun worksheetRecordCloseWaitsForHighlightAndQueuedText() {
        val (model, gated) = annotatedSheet()
        gated.holdWrite = sheetRecord
        model.removeWorksheetHighlight("mark")
        awaitHeld(gated)
        gated.holdWrite = null
        model.updateWorksheetBox("box", "before closing")
        model.closeCurrentTab()
        try {
            repeat(30) { idle(); Thread.sleep(10) }
            assertEquals("A.md", model.open.value?.path)
        } finally { gated.release.countDown() }
        settle("last tab closed") { model.open.value == null }
        assertEquals("before closing", storedBoxes().single().text)
        assertTrue(storedMarks().isEmpty())
    }

    @Test fun worksheetRecordTypingDelaysLeaving() {
        val (model, gated) = annotatedSheet()
        gated.holdWrite = sheetRecord
        model.updateWorksheetBox("box", "first")
        awaitHeld(gated)
        model.updateWorksheetBox("box", "last")
        model.openPath("B.md")
        try {
            repeat(30) { idle(); Thread.sleep(10) }
            assertEquals("A.md", model.open.value?.path)
        } finally { gated.release.countDown() }
        settle("B open") { model.open.value?.path == "B.md" }
        assertEquals("last", storedBoxes().single().text)
    }

    @Test
    fun aPictureStepThatWaitsCountsFromThePlaceWrittenBeforeIt() {
        val (model, gated) = pictureRecordHeld()
        model.nudgeWorksheetImage("sheet1", 0.0, 0.1, 0.0)
        repeat(10) { idle(); Thread.sleep(10) }
        gated.release.countDown()
        settle("both steps") { kotlin.math.abs(storedY("sheet1") - 1.1) < 1e-6 }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun anotherNoteOpensOnlyAfterTheWaitingPictureRecords() {
        val (model, gated) = pictureRecordHeld()
        model.nudgeWorksheetImage("sheet1", 0.0, 0.1, 0.0)
        model.openPath("B.md")
        repeat(30) { idle(); Thread.sleep(10) }
        assertEquals("the note waits for its picture", "A.md", model.open.value?.path)
        gated.release.countDown()
        settle("B open") { model.open.value?.path == "B.md" }
        assertEquals("written before B came", 1.1, storedY("sheet1"), 1e-6)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aWaitingPictureRecordStaysInItsFolderThoughAnotherOneIsOpened() {
        val (model, gated) = pictureRecordHeld()
        // The other folder has a picture record of the same name.
        val other = folderB()
        val theirs = java.io.File(other, sheetRecord).apply { parentFile!!.mkdirs(); writeText(file(sheetRecord).readText()) }
        val before = theirs.readText()
        model.changeFolder(other)
        repeat(20) { idle(); Thread.sleep(10) }
        // Asked for while the change already waits: it has to wait for this one too.
        model.nudgeWorksheetImage("sheet1", 0.0, 0.1, 0.0)
        repeat(10) { idle(); Thread.sleep(10) }
        assertTrue("the change waits", graph.vaultId != ch.fasrv.fanotes.vault.directoryVaultId(other.absolutePath))
        gated.release.countDown()
        model.changedTo(other)
        assertEquals("written before the change", 1.1, storedY("sheet1"), 1e-6)
        repeat(10) { idle(); Thread.sleep(10) }
        assertEquals("the other folder's record", before, theirs.readText())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aWaitingPictureRecordIsWrittenThoughTheScreenEnds() {
        val (model, gated) = pictureRecordHeld()
        model.nudgeWorksheetImage("sheet1", 0.0, 0.1, 0.0)
        model.viewModelScope.coroutineContext[kotlinx.coroutines.Job]!!.cancel()
        gated.release.countDown()
        settle("both steps") { kotlin.math.abs(storedY("sheet1") - 1.1) < 1e-6 }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aPictureRecordThatCannotBeWrittenIsSaidAndTheNextOneGoesThrough() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        fun shown() = model.backdrop.value.singleOrNull()?.placement?.y
        model.backdrop.value = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3), storedAspect = 0.5))
        val gated = gate()
        for (step in listOf<() -> Unit>({ model.insertSection(0.05) }, { model.nudgeWorksheetImage("sheet1", 0.0, 0.1, 0.0) })) {
            gated.failWrites = { it == sheetRecord }
            model.message.value = null
            step()
            settle("the notice") { model.message.value != null }
            assertEquals("the record is whole", 0.8, storedY("sheet1"), 1e-6)
        }
        gated.failWrites = { false }
        model.placeWorksheetImage("sheet1", ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 1.0, 0.3))
        settle("the next write") { kotlin.math.abs(storedY("sheet1") - 1.0) < 1e-6 }
        settle("on show") { shown() == null || kotlin.math.abs(shown()!! - 1.0) < 1e-6 }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aBoxDraggedToItsNarrowestOrWidestAfterASectionStepKeepsThatWidth() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        fun width() = model.noteTextFields.value.single { it.id == "low" }.width
        for (wanted in listOf(0.5, 0.05, 1.0)) for (kind in listOf("fold", "insert")) {
            if (kind == "fold") model.toggleInkSection("one") else model.insertSection(0.05)
            model.widenNoteTextField("low", wanted); val meant = width()
            assertEquals(wanted.coerceIn(0.12, 0.92), meant, 1e-9)
            repeat(2) { model.undo(); assertEquals("$kind, $wanted, undo", meant, width(), 1e-6); model.redo(); assertEquals("$kind, $wanted, redo", meant, width(), 1e-6) }
            model.undo(); model.widenNoteTextField("low", 0.3)
        }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun whatIsChangedInAnOpenedSectionKeepsThatBehindTheFoldToo() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        val ink = model.session
        fun slice(place: ch.fasrv.fanotes.desk.SheetImagePlacement) = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = place, storedAspect = 0.5))
        model.backdrop.value = slice(ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, 0.8, 0.3))
        model.toggleInkSection("one"); model.toggleInkSection("one")
        model.moveNoteTextField("in", NoteLinkPoint(1, 0.1, 800 / ink.document.sourceHeight), ink.document.sourceHeight / ink.document.sourceWidth)
        model.widenNoteTextField("in", 0.6)
        // The place alone, as another device brings it: a drag here is a step of its own and would be undone first.
        settle("the record of the unfold") { kotlin.math.abs(storedY("sheet1") - 0.8) < 1e-6 }
        write(".fanotes/worksheets/sheet1.json", """{"kind":"image","sourceRelativePath":"missing.png","title":"Sheet","aspect":0.5,"placement":{"x":0.2,"y":1.0,"width":0.4}}""")
        model.backdrop.value = slice(ch.fasrv.fanotes.desk.SheetImagePlacement(0.2, 1.0, 0.4))
        fun state() = Triple(model.noteTextFields.value.map { it.x to it.width } to tops(model.noteTextFields.value, ink), model.backdrop.value.single().placement!!.let { Triple(Math.round(1e4 * it.x), Math.round(it.y * 900), Math.round(1e4 * it.width)) }, folded(ink))
        val meant = state()
        assertEquals(800L, meant.first.second.getValue("in")); assertEquals(Triple(2000L, 900L, 4000L), meant.second)
        repeat(2) {
            model.undo(); assertEquals(setOf("in", "sheet1"), folded(ink)); model.undo(); assertEquals("undo", meant, state())
            model.redo(); assertEquals(setOf("in", "sheet1"), folded(ink)); model.redo(); assertEquals("redo", meant, state())
        }
        advance(500); Thread.sleep(200); idle()
        assertEquals("the record", 1.0, storedY("sheet1"), 1e-6)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun whatIsMovedAfterSeveralFoldsKeepsItsHeightThroughAllUndos() {
        sectionNote("A", "sheet1")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md"); val ink = model.session
        val page = ink.document; val note = model.open.value!!; val boxes = model.noteTextFields.value
        fun slice(top: Double) = listOf(BackdropSlice(0f, 100f, 200f, null, worksheetId = "sheet1", placement = ch.fasrv.fanotes.desk.SheetImagePlacement(0.5, top / 900, 0.3), storedAspect = 0.5))
        for ((id, from, to, folds) in listOf(listOf("low", 1600.0, 1500.0, "two two"), listOf("low", 1600.0, 1200.0, "two two"), listOf("in", 720.0, 800.0, "one two one two"), listOf("low", 1600.0, 500.0, "one two one two"))) {
            ink.replace(page); model.open.value = note; model.noteTextFields.value = boxes
            fun drag(top: Any) = model.moveNoteTextField(id as String, NoteLinkPoint(1, 0.1, top as Double / ink.document.sourceHeight), ink.document.sourceHeight / ink.document.sourceWidth)
            fun places() = tops(model.noteTextFields.value, ink).getValue(id as String) to Math.round(model.backdrop.value.single().placement!!.y * 900)
            drag(from); model.backdrop.value = slice(from as Double)
            val steps = (folds as String).split(" "); steps.forEach { model.toggleInkSection(it) }
            assertEquals(Math.round(from) to Math.round(from), places())
            // The picture's place alone: a drag here is a step of its own and would be undone first.
            drag(to); model.backdrop.value = slice(to as Double)
            val meant = Math.round(to) to Math.round(to)
            repeat(2) {
                repeat(steps.size) { model.undo() }; assertEquals("$id $folds undone", meant, places())
                repeat(steps.size) { model.redo() }; assertEquals("$id $folds redone", meant, places())
            }
        }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    /** The main thread stands still in onStop; the next write in the queue needs it to begin, so it is not waited for. */
    @Test
    fun leavingTheAppWaitsOnlyForThePictureRecordThatIsBeingWritten() {
        val (model, gated) = pictureRecordHeld()
        model.nudgeWorksheetImage("sheet1", 0.0, 0.1, 0.0)
        assertFalse("one is being written", model.awaitDiskWrites(50))
        gated.release.countDown()
        assertTrue(model.awaitDiskWrites(5_000))
        settle("both steps") { kotlin.math.abs(storedY("sheet1") - 1.1) < 1e-6 }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aPictureRecordThatHangsIsSaidWhileTheNoteOrTheFolderWaits() {
        val (model, gated) = pictureRecordHeld()
        model.openPath("B.md")
        advance(1_000); assertEquals(null, model.message.value)
        advance(3_000); assertEquals(SHEET_WAITS_NOTICE, model.message.value)
        assertEquals("A.md", model.open.value?.path)
        // Gone from the screen, and still waiting: said again.
        model.message.value = null
        advance(16_000); assertEquals(SHEET_WAITS_NOTICE, model.message.value)
        val other = folderB()
        model.changeFolder(other)
        model.message.value = null
        advance(4_000); assertEquals(SHEET_WAITS_NOTICE, model.message.value)
        gated.release.countDown()
        model.changedTo(other)
        assertEquals("not lost", 1.0, storedY("sheet1"), 1e-6)
        assertTrue(model.message.value != SHEET_WAITS_NOTICE)
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    /** The second pane shows no boxes and no pictures; what another place moved in its note meanwhile must stay all the same. */
    @Test
    fun whatMovedInTheSplitNoteAfterASectionStepStaysMoved() {
        write("A.md", "# A\n")
        sectionNote("S", "sheet2")
        graph.writeDesk(mapOf("last-open" to "A.md", "fanote-format" to "off"))
        val model = started(expectOpen = "A.md")
        model.openInSplit("S.md")
        settle("the split") { model.splitMarkdown.value.contains("# S") && model.splitSession.document.strokes.size == 2 }
        fun <T> field(name: String) = FaNotesViewModel::class.java.getDeclaredField(name).apply { isAccessible = true }.let { f -> @Suppress("UNCHECKED_CAST") (f.get(model) as T) to { value: Any -> f.set(model, value) } }
        fun note() = field<ch.fasrv.fanotes.vault.OpenNote>("splitNote")
        fun sheets() = field<List<ch.fasrv.fanotes.desk.PlacedSheet>>("splitSheets")
        settle("its picture") { sheets().first.size == 1 }
        val ink = model.splitSession
        fun fields() = ch.fasrv.fanotes.desk.parseNoteTextFields(note().first.payload.array("textFields"))
        fun state() = Triple(tops(fields(), ink), Math.round(sheets().first.single().placement.y * ink.document.sourceWidth), folded(ink))
        val start = state()
        assertEquals(Triple(mapOf("in" to 720L, "low" to 1440L), 720L, emptySet<String>()), start)
        model.toggleSplitSection("one"); val step = 1440 - tops(fields(), ink).getValue("low")
        model.toggleSplitSection("one"); assertEquals(start, state())
        val next = ch.fasrv.fanotes.desk.patchNoteTextField(ch.fasrv.fanotes.desk.patchNoteTextField(fields(), "in", y = 0.05, sheetAspect = 2.0), "low", y = 0.85, sheetAspect = 2.0)
        note().let { (old, set) -> set(old.copy(payload = ch.fasrv.fanotes.desk.writeNoteTextFields(old.payload, next))) }
        sheets().let { (old, set) -> set(old.map { it.copy(placement = it.placement.copy(y = 1.7)) }) }
        val moved = Triple(mapOf("in" to 90L, "low" to 1530L), 1530L, emptySet<String>())
        assertEquals(moved, state())
        repeat(2) {
            model.undoSplit(); assertEquals(Triple(mapOf("in" to 90L, "low" to 1530 - step), 1530 - step, emptySet<String>()), state())
            model.redoSplit(); assertEquals(moved, state())
        }
        settle("the record") { kotlin.math.abs(storedY("sheet2") - 1.7) < 1e-6 }
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aRestoredSplitLoadsItsNote() {
        // A-14: the restored split named its note before reading it, and the read was then skipped.
        write("A.md", "# A\n")
        write("B.md", "# B\n\nbody\n")
        graph.writeDesk(mapOf("last-open" to "A.md"))
        val model = started(expectOpen = "A.md")
        model.splitPath.value = "B.md"
        model.loadSplit("B.md")
        settle("split note") { model.splitMarkdown.value.contains("body") }
        model.updateSplitMarkdown("# B\n\nbody typed\n")
        advance(1_500)
        settle("split saved") { file("B.md").readText().contains("typed") }
    }

    @Test
    fun emptyingANoteTellsTheSyncItWasClearedOnPurpose() {
        // Without the mark the sync took the blank file for damage and put the server copy back over the user's edit.
        write("Leer.md", "# Leer\n\nText\n")
        graph.writeDesk(mapOf("last-open" to "Leer.md"))
        val model = started(expectOpen = "Leer.md")
        model.updateMarkdown("")
        advance(1_500)
        settle("cleared save") { graph.engine.markedCleared("Leer.md") }
        assertTrue(graph.engine.markedCleared("Leer.famd"))
    }

    @Test
    fun aNoteWithTextIsNotMarkedCleared() {
        write("Voll.md", "# Voll\n\nText\n")
        graph.writeDesk(mapOf("last-open" to "Voll.md"))
        val model = started(expectOpen = "Voll.md")
        model.updateMarkdown("# Voll\n")
        advance(1_500)
        settle("save") { !file("Voll.md").readText().contains("Text") }
        assertFalse(graph.engine.markedCleared("Voll.md"))
    }

    @Test
    fun taskScreenKeepsTasksAddedElsewhere() {
        // B-3: toggling a task wrote the screen's stale list over a file sync had changed.
        val first = ch.fasrv.fanotes.desk.HomeworkTask("t1", "Mine", updatedAt = "2026-12-01T10:00:00Z")
        val second = ch.fasrv.fanotes.desk.HomeworkTask("t2", "ADDED-BY-OTHER-DEVICE", updatedAt = "2026-12-01T11:00:00Z")
        fun homework(vararg tasks: ch.fasrv.fanotes.desk.HomeworkTask) =
            ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.HomeworkDocument(tasks.toList()))
        fun onDisk() = ch.fasrv.fanotes.desk.parseHomeworkMarkdown(file("Hausaufgaben.md").readText()).tasks
        write("Hausaufgaben.md", homework(first))
        val model = started()
        model.loadHomework()
        settle("tasks") { model.homework.value.tasks.size == 1 }
        write("Hausaufgaben.md", homework(first, second))
        model.toggleHomework("t1")
        settle("written") { onDisk().any { it.id == "t1" && it.done } }
        assertEquals(setOf("t1", "t2"), onDisk().map { it.id }.toSet())
        assertFalse(crashes.toString(), crashes.isNotEmpty())
    }

    @Test
    fun pickedFilesAreReadInTheBackgroundAndHandedToTheMainThread() {
        // A-17: the picker callbacks read the whole file on the main thread.
        write("Mathe/Algebra.md", "# Algebra\n")
        val model = started(expectOpen = "Mathe/Algebra.md")
        val uri = android.net.Uri.parse("content://fanotes.test/doc/1")
        // The stream blocks until the test lets it go, so "the read is not finished yet" is a fact, not a race.
        val reading = CountDownLatch(1)
        val letGo = CountDownLatch(1)
        var readThread: Thread? = null
        val payload = java.io.ByteArrayInputStream(ByteArray(1000) { it.toByte() })
        fun gateRead() {
            if (readThread == null) {
                readThread = Thread.currentThread()
                reading.countDown()
                letGo.await(10, TimeUnit.SECONDS)
            }
        }
        shadowOf(app.contentResolver).registerInputStream(uri, object : java.io.InputStream() {
            override fun read(): Int = payload.read().also { gateRead() }
            override fun read(b: ByteArray, off: Int, len: Int): Int = payload.read(b, off, len).also { gateRead() }
        })
        var got: ByteArray? = null
        var onMain = false
        model.readUriInBackground(uri) { bytes ->
            got = bytes
            onMain = Looper.myLooper() == Looper.getMainLooper()
        }
        assertTrue("the read never started", reading.await(5, TimeUnit.SECONDS))
        assertTrue("the read must not happen on the calling thread", readThread !== Thread.currentThread())
        idle()
        assertEquals("the bytes must not arrive before the read is let go", null, got)
        letGo.countDown()
        settle("background read") { got != null }
        assertEquals(1000, got!!.size)
        assertTrue(onMain)

        val broken = android.net.Uri.parse("content://fanotes.test/doc/missing")
        var called = false
        model.readUriInBackground(broken) { called = true }
        settle("failure notice") { model.message.value != null }
        assertFalse(called)
    }

    @Test
    fun aSyncReloadDoesNotWipeAPenStrokeInProgress() {
        // A pen stroke in progress lives only in the ink session's live buffer: it sets neither dirty nor busy.
        write("N.md", "# N\n\nold\n")
        val model = started(expectOpen = "N.md")
        fun remote(text: String) {
            write("N.md", text)
            val listeners = synchronized(graph.remoteListeners) { graph.remoteListeners.toList() }
            listeners.forEach { it(listOf("N.md"), emptyList()) }
        }
        // Control: without a stroke the remote change loads.
        remote("# N\n\nremote one\n")
        settle("remote change loaded") { model.markdown.value.contains("remote one") }
        model.session.beginStroke()
        model.session.replaceLive(listOf(ch.fasrv.fanotes.ink.StrokePoint(1.0, 2.0, 0.0, 0.5, 0.0, 0.0, "stylus")))
        remote("# N\n\nremote two\n")
        val end = System.currentTimeMillis() + 1_500
        while (System.currentTimeMillis() < end) { idle(); Thread.sleep(10) }
        assertEquals(1, model.session.livePoints.size)
        assertTrue(model.markdown.value.contains("remote one"))
    }

    @Test
    fun theRememberedNoteIsReadOnlyAfterInterruptedWritesAreSettled() {
        // A save killed mid-write left a truncated document; the journal completes it. The start must do that before
        // it reads the remembered note, or the editor shows (and saves) the truncated text.
        write("N.md", "# N\n\nSta")
        graph.writeDesk(mapOf("last-open" to "N.md"))
        val inner = DirectoryVault(graph.defaultRoot.toPath())
        val vault = object : VaultIo by inner {
            override fun settleInterruptedWrites() = inner.write("N.md", "# N\n\nStand komplett\n".toByteArray())
        }
        graph.vault = vault
        graph.store = NoteStore(vault, graph::noteSaved)
        val model = started(expectOpen = "N.md")
        assertEquals("# N\n\nStand komplett", model.markdown.value)
    }
}
