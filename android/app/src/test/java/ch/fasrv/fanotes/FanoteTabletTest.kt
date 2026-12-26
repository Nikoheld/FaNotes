package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.FanotePreviewInput
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.readManagedNote
import kotlinx.coroutines.Dispatchers
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * `.fanote` on the tablet (FANOTE_FORMAT.md 7, phase 2): a note opens from its archive, an edit lands in the archive
 * when the app leaves, the flag keeps archives read-only while off, old paths open their archive, the task screen
 * reads and writes `Hausaufgaben.fanote`, PDF readers get `document.pdf`, and "Öffnen mit" takes a `.fanote`.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class FanoteTabletTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph
    private val crashes = java.util.Collections.synchronizedList(ArrayList<Throwable>())
    private var previousHandler: Thread.UncaughtExceptionHandler? = null
    private val generator = FanoteGenerator("FaNotes", "2026.12.3", "linux")

    @Before
    fun catchCrashes() {
        previousHandler = Thread.getDefaultUncaughtExceptionHandler()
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

    private fun settle(what: String, timeoutMs: Long = 8_000, until: () -> Boolean) {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(10)
        }
        idle()
        assertTrue("timed out waiting for $what; crashes: $crashes", until())
    }

    private fun file(path: String) = java.io.File(graph.defaultRoot, path)

    private fun put(path: String, bytes: ByteArray) {
        file(path).parentFile?.mkdirs()
        file(path).writeBytes(bytes)
    }

    private fun flag(on: Boolean) = graph.writeDesk(graph.readDesk() + ("fanote-format" to if (on) "on" else "off"))

    private fun started(): FaNotesViewModel {
        val model = FaNotesViewModel(app)
        settle("tree") { model.tree.value.isNotEmpty() }
        return model
    }

    private fun archiveText(path: String) = openFanote(file(path).readBytes()).readText(ENTRY_NOTE_MD)

    /**
     * Re-review merge of #1704 into #1686: a screen that stops counts down once (the pack on leaving and the
     * upload job both hang on that one decrement). Counted twice, the app looked gone while a screen was still up.
     */
    @Test
    fun aStoppedScreenCountsDownOnce() {
        val field = android.app.Application::class.java.getDeclaredField("mActivityLifecycleCallbacks").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        val callbacks = (field.get(app) as ArrayList<android.app.Application.ActivityLifecycleCallbacks>)
            .filter { it.javaClass.name.startsWith(FaNotesApplication::class.java.name) }
        assertEquals(1, callbacks.size)
        val screens = callbacks.single()
        val first = android.app.Activity()
        val second = android.app.Activity()
        screens.onActivityStarted(first)
        screens.onActivityStarted(second)
        assertTrue(app.appVisible)
        screens.onActivityStopped(first)
        assertTrue("one screen is still up", app.appVisible)
        screens.onActivityStopped(second)
        assertFalse(app.appVisible)
        idle()
    }

    @Test
    fun aNoteOpensFromItsArchiveAndAnEditIsPackedWhenTheAppLeaves() {
        flag(true)
        put("Bio/Zelle.fanote", newMarkdownFanote("Zelle", "# Zelle\n\nalt\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
        val model = started()
        model.openPath("Bio/Zelle.fanote")
        settle("open") { model.open.value?.path == "Bio/Zelle.fanote" }
        assertTrue(model.markdown.value.contains("alt"))
        model.updateMarkdown("# Zelle\n\nneu vom Tablet\n")
        model.saveInBackground()
        settle("packed") { archiveText("Bio/Zelle.fanote").contains("neu vom Tablet") }
        assertEquals("android", openFanote(file("Bio/Zelle.fanote").readBytes()).manifest.generator.platform)
        assertFalse("no legacy file beside the archive", file("Bio/Zelle.md").exists())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    private fun conflictCopies(folder: String) = file(folder).list().orEmpty().filter { "(Konflikt " in it }.map { "$folder/$it" }

    /** The old and the new note of one name, with the same text: only their date tells them apart. */
    private fun openWhileAnotherNoteTakesTheName(): Pair<FaNotesViewModel, ByteArray> {
        flag(true)
        val text = "# Zelle\n\nVorlage\n".toByteArray()
        put("Bio/Zelle.fanote", newMarkdownFanote("Zelle", text, generator, "2026-12-01T08:00:00.000Z"))
        val model = started()
        model.openPath("Bio/Zelle.fanote")
        settle("open") { model.open.value?.path == "Bio/Zelle.fanote" }
        val another = newMarkdownFanote("Zelle", text, generator, "2026-12-20T08:00:00.000Z")
        put("Bio/Zelle.fanote", another)
        return model to another
    }

    @Test
    fun anUnsavedEditGoesIntoACopyWhenAnotherNoteTookTheName() {
        val (model, another) = openWhileAnotherNoteTakesTheName()
        model.updateMarkdown("# Zelle\n\nVorlage\nspät vom Tablet\n")
        model.saveInBackground()
        settle("the page shows the new note") { conflictCopies("Bio").size == 1 && !model.markdown.value.contains("spät vom Tablet") }
        val copy = conflictCopies("Bio").single()
        assertTrue(archiveText(copy).contains("spät vom Tablet"))
        settle("the notice names the copy") { model.message.value.orEmpty().contains(copy.substringAfterLast('/')) }
        assertEquals("Bio/Zelle.fanote", model.open.value?.path)
        assertEquals("2026-12-20T08:00:00.000Z", model.open.value?.created)
        graph.packFanotes()
        assertArrayEquals(another, file("Bio/Zelle.fanote").readBytes())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun withNothingUnsavedThePageShowsTheOtherNoteWithoutACopy() {
        val (model, another) = openWhileAnotherNoteTakesTheName()
        model.openPath("Bio/Zelle.fanote", force = true)
        settle("the new note is shown") { model.open.value?.created == "2026-12-20T08:00:00.000Z" }
        model.saveInBackground()
        idle()
        graph.packFanotes()
        assertEquals(emptyList<String>(), conflictCopies("Bio"))
        assertEquals(null, model.message.value)
        assertArrayEquals(another, file("Bio/Zelle.fanote").readBytes())
    }

    @Test
    fun withTheFlagOffANoteIsShownButItsArchiveNeverChanges() {
        flag(false)
        val bytes = newMarkdownFanote("Zelle", "# Zelle\n\nalt\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z")
        put("Zelle.fanote", bytes)
        val model = started()
        model.openPath("Zelle.fanote")
        settle("open") { model.open.value?.path == "Zelle.fanote" }
        assertTrue(model.markdown.value.contains("alt"))
        model.updateMarkdown("# Zelle\n\nversucht\n")
        model.saveInBackground()
        Thread.sleep(500)
        idle()
        graph.packFanotes()
        assertArrayEquals(bytes, file("Zelle.fanote").readBytes())
        assertFalse(file("Zelle.md").exists())
    }

    @Test
    fun aPathFromBeforeTheConversionOpensTheArchive() {
        flag(true)
        put("Mathe/Algebra.fanote", newMarkdownFanote("Algebra", "# Algebra\n\nx + 1\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
        val model = started()
        model.openPath("Mathe/Algebra.md")
        settle("redirected") { model.open.value?.path == "Mathe/Algebra.fanote" }
        assertTrue(model.markdown.value.contains("x + 1"))
        assertFalse(file("Mathe/Algebra.md").exists())
    }

    @Test
    fun theTaskScreenReadsAndWritesHausaufgabenFanote() {
        flag(true)
        val first = ch.fasrv.fanotes.desk.HomeworkTask("t1", "Mine", updatedAt = "2026-12-01T10:00:00Z")
        val text = ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.HomeworkDocument(listOf(first)))
        put("Hausaufgaben.fanote", newMarkdownFanote("Hausaufgaben", text.toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
        val model = started()
        model.loadHomework()
        settle("tasks") { model.homework.value.tasks.size == 1 }
        model.toggleHomework("t1")
        fun onDisk() = ch.fasrv.fanotes.desk.parseHomeworkMarkdown(readManagedNote(DirectoryVault(graph.defaultRoot.toPath()), "Hausaufgaben.md")!!.decodeToString()).tasks
        settle("written into the archive") { onDisk().single().done }
        assertFalse(file("Hausaufgaben.md").exists())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    /** FANOTE-REVIEW-1: with the flag off on this tablet but an account that uses `.fanote`, tasks are still saved. */
    @Test
    fun tasksAreSavedIntoTheArchiveWhenTheAccountUsesFanoteAndTheFlagIsOff() {
        flag(false)
        graph.accountUsesFanote = { true }
        try {
            val first = ch.fasrv.fanotes.desk.HomeworkTask("t1", "Mine", updatedAt = "2026-12-01T10:00:00Z")
            val text = ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.HomeworkDocument(listOf(first)))
            put("Hausaufgaben.fanote", newMarkdownFanote("Hausaufgaben", text.toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
            val model = started()
            model.loadHomework()
            settle("tasks") { model.homework.value.tasks.size == 1 }
            model.toggleHomework("t1")
            fun onDisk() = ch.fasrv.fanotes.desk.parseHomeworkMarkdown(readManagedNote(DirectoryVault(graph.defaultRoot.toPath()), "Hausaufgaben.md")!!.decodeToString()).tasks
            settle("written into the archive") { onDisk().single().done }
            assertTrue(crashes.toString(), crashes.isEmpty())
        } finally {
            graph.accountUsesFanote = { false }
        }
    }

    /** FANOTE-REVIEW-1: the background job packs working copies first, so unpacked edits reach the archive. */
    @Test
    fun theBackgroundJobPacksEditsLeftInWorkingCopies() {
        flag(true)
        put("Bio/Hinten.fanote", newMarkdownFanote("Hinten", "# Hinten\n\nalt\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z"))
        val note = graph.store.readNote("Bio/Hinten.fanote")
        graph.store.save(note, note.document, "# Hinten\n\nim Hintergrund\n")
        assertFalse(archiveText("Bio/Hinten.fanote").contains("im Hintergrund"))
        kotlinx.coroutines.runBlocking { graph.backgroundSync() }
        assertTrue(archiveText("Bio/Hinten.fanote").contains("im Hintergrund"))
    }

    @Test
    fun pdfReadersGetTheDocumentOfAPdfNote() {
        val pdf = ByteArray(40_000) { (it % 97).toByte() }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }
        val archive = writeFanote(
            FanoteWriteInput(
                "pdf", "Skript", "2026-12-01T08:00:00.000Z", "2026-12-01T08:00:00.000Z", generator,
                mapOf(ENTRY_DOCUMENT_PDF to pdf, "note.famd" to ByteArray(0), ENTRY_PREVIEW_PDF to pdf),
                FanotePreviewInput.Current,
            ),
        ).bytes
        put("Skript.fanote", archive)
        val model = started()
        assertArrayEquals(pdf, model.pdfBytesForText("Skript.fanote"))
    }

    @Test
    fun aFanoteOpenedFromAFileManagerIsTakenIn() {
        val bytes = newMarkdownFanote("Geteilt", "# Geteilt\n\nvom Laptop\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z")
        flag(true)
        val model = started()
        model.importIncoming(listOf(FaNotesViewModel.IncomingFile("Geteilt.fanote", "application/octet-stream", bytes)))
        val stored = { graph.defaultRoot.walk().firstOrNull { it.name == "Geteilt.fanote" } }
        settle("stored as an archive") { stored() != null }
        // The same note, as one of its own: a copy never passes for the note it was made from (a live link follows that).
        val taken = ch.fasrv.fanotes.fanote.openFanote(stored()!!.readBytes())
        val sent = ch.fasrv.fanotes.fanote.openFanote(bytes)
        assertEquals(sent.manifest.contentHash, taken.manifest.contentHash)
        assertTrue(taken.manifest.created != sent.manifest.created)
        // With the flag off, the same note comes in as the legacy family this vault still uses. Switched through the app:
        // the first import may still be opening its note, which saves the app's own copy of the settings.
        model.updateDesk("fanote-format", "off")
        model.importIncoming(listOf(FaNotesViewModel.IncomingFile("Zweite.fanote", ch.fasrv.fanotes.vault.FANOTE_MIME, bytes)))
        settle("converted back") { graph.defaultRoot.walk().any { it.name == "Zweite.md" } }
        assertEquals("# Geteilt\n\nvom Laptop\n", graph.defaultRoot.walk().first { it.name == "Zweite.md" }.readText())
        // A damaged archive is refused, nothing is written.
        model.importIncoming(listOf(FaNotesViewModel.IncomingFile("Kaputt.fanote", null, bytes.copyOf(bytes.size / 2))))
        Thread.sleep(300)
        idle()
        assertFalse(graph.defaultRoot.walk().any { it.name.startsWith("Kaputt") })
    }

    /**
     * Desktop re-review 2: with the flag on, a `.fanote` taken in while the account is not converted (here: it
     * converts) comes in legacy; the conversion takes it with the account.
     */
    @Test
    fun aFanoteTakenInBeforeTheAccountIsConvertedComesInLegacy() {
        val bytes = newMarkdownFanote("Geteilt", "# Geteilt\n\nvom Laptop\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z")
        flag(true)
        graph.newNotesAsArchives = { false }
        val model = started()
        model.importIncoming(listOf(FaNotesViewModel.IncomingFile("Geteilt.fanote", "application/octet-stream", bytes)))
        settle("taken in") { graph.defaultRoot.walk().any { it.name.startsWith("Geteilt") } }
        assertTrue(graph.defaultRoot.walk().any { it.name == "Geteilt.md" })
        assertFalse(graph.defaultRoot.walk().any { it.name == "Geteilt.fanote" })
    }

    /** Desktop re-review 3: switching the flag on records when, so an undo after that is not converted again. */
    @Test
    fun switchingTheFlagOnRecordsWhenForTheUndoRule() {
        // Explicitly off first, whatever the default (the beta switches it on by default).
        flag(false)
        val model = started()
        assertEquals(0L, graph.fanoteOnSince())
        val before = System.currentTimeMillis()
        model.setFanoteFormat(true)
        val since = graph.fanoteOnSince()
        assertTrue(since >= before)
        model.setFanoteFormat(true)
        assertEquals(since, graph.fanoteOnSince())
        idle()
    }

    @Test
    fun theManifestOpensFanoteFiles() {
        val manifest = java.io.File("src/main/AndroidManifest.xml").readText()
        val intake = manifest.substringAfter("android:name=\".ShareIntakeActivity\"").substringBefore("</activity>")
        assertTrue(intake.contains("application/vnd.fasrv.fanote+zip"))
        assertTrue(intake.contains(".*\\\\.fanote"))
    }

    /**
     * Beta.5 check: the conversion (on by default) runs while the editor is in use. The note shown in the editor is
     * left alone, so the next save goes to its own file (no conflict copy); everything else converts, and the note
     * converts once another one is opened.
     *
     * Deterministic: the app's own conversion rounds are off in tests (TestFaNotesApplication), the conversion does
     * not wait for open notes (fanoteBusyWaitMs = 0), each round is run here and its result checked, and every other
     * step waits for its state (the screen holding the note, the save), never for time.
     */
    @Test
    fun aNoteOpenInTheEditorIsNotConvertedUnderIt() {
        graph.fanoteBusyWaitMs = 0
        graph.fanoteQuietMs = 0
        flag(true)
        put("Bio/Zelle.md", "# Zelle\n\nalt\n".toByteArray())
        put("Bio/Andere.md", "# Andere\n".toByteArray())
        val model = FaNotesViewModel(app)
        // The screen's own start (tree, welcome note, last workspace) is over before the test opens a note: a late
        // restore of the remembered tabs would otherwise open the note shown before.
        settle("start finished", 30_000) { model.startupFinished && model.openJob?.isCompleted != false }
        model.openPath("Bio/Zelle.md")
        settle("open", 30_000) { model.open.value?.path == "Bio/Zelle.md" }
        settle("held by the screen", 30_000) { "Bio/Zelle.md" in graph.openNotes }

        val first = convert()
        // Only the open note is left (the vault may hold the app's own first notes too).
        assertEquals(first.toString(), 1, first.report.skipped)
        assertFalse(first.toString(), first.report.finished)
        assertTrue(file("Bio/Zelle.md").exists())
        assertFalse("no archive under the open note", file("Bio/Zelle.fanote").exists())
        assertTrue(file("Bio/Andere.fanote").exists())

        model.updateMarkdown("# Zelle\n\nneu vom Tablet\n")
        model.saveInBackground()
        settle("saved", 30_000) { file("Bio/Zelle.md").readText().contains("neu vom Tablet") && model.savePhase.value == "saved" }
        assertEquals("Bio/Zelle.md", model.open.value?.path)
        assertEquals(listOf("Andere.fanote", "Zelle.md"), file("Bio").list()!!.sorted())

        model.openPath("Bio/Andere.fanote")
        settle("other note", 30_000) { model.open.value?.path == "Bio/Andere.fanote" }
        settle("released by the screen", 30_000) { "Bio/Zelle.md" !in graph.openNotes }
        val second = convert()
        assertEquals(second.toString(), 0, second.report.skipped)
        assertTrue(second.toString(), second.report.finished)
        assertFalse(file("Bio/Zelle.md").exists())
        assertTrue(archiveText("Bio/Zelle.fanote").contains("neu vom Tablet"))
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    /**
     * A note opened just as the conversion reaches it: its files are read, but the editor does not show it yet. The
     * conversion took them then, and all further writing went into conflict copies beside an archive with the old note.
     */
    @Test
    fun aNoteBeingOpenedIsNotConvertedBeforeTheEditorShowsIt() {
        val model = convertWhileRead("Editor/Zelle.md") { it.openPath("Editor/Zelle.md") }
        settle("open", 30_000) { model.open.value?.path == "Editor/Zelle.md" }
        model.updateMarkdown("# Zelle\n\nneu vom Tablet\n")
        model.saveInBackground()
        settle("saved", 30_000) { model.savePhase.value == "saved" && !model.unsaved.value }
        assertEquals(listOf("Zelle.md"), file("Editor").list()!!.sorted())
        assertTrue(file("Editor/Zelle.md").readText().contains("neu vom Tablet"))
        convert()
        assertEquals("the editor holds it on", listOf("Zelle.md"), file("Editor").list()!!.sorted())
        assertTrue(crashes.toString(), crashes.isEmpty())
    }

    @Test
    fun aNoteBeingOpenedInTheSplitIsNotConvertedBeforeItIsShown() {
        val model = convertWhileRead("Spalte/Zelle.md") { it.loadSplit("Spalte/Zelle.md") }
        settle("open", 30_000) { model.splitPath.value == "Spalte/Zelle.md" }
        model.updateSplitMarkdown("# Zelle\n\nneu vom Tablet\n")
        settle("saved", 30_000) { org.robolectric.shadows.ShadowSystemClock.advanceBy(java.time.Duration.ofMillis(100)); !model.splitUnsaved.value }
        assertEquals(listOf("Zelle.md"), file("Spalte").list()!!.sorted())
        assertTrue(file("Spalte/Zelle.md").readText().contains("neu vom Tablet"))
    }

    /** A PDF stored as `Kalender.fanote`: the first event moves it aside and gets the name, the open PDF goes on under its new one. */
    @Test
    fun theFirstEventMovesAPdfWithTheCalendarsNameAside() {
        val pdf = ch.fasrv.fanotes.vault.newPdfFanote("Kalender", "%PDF-1.4\n%%EOF\n".toByteArray(), generator, "2026-12-01T08:00:00.000Z")
        flag(true)
        put("Kalender.fanote", pdf)
        val model = FaNotesViewModel(app)
        settle("start finished", 30_000) { model.startupFinished && model.openJob?.isCompleted != false }
        assertArrayEquals("reading changes nothing", pdf, file("Kalender.fanote").readBytes())
        // The look for another note in the calendar's place reads the vault: on shared storage it must not hold the screen up.
        val real = graph.vault
        val looks = java.util.Collections.synchronizedList(ArrayList<Boolean>())
        graph.vault = object : ch.fasrv.fanotes.vault.VaultIo by real {
            override fun list(directory: String): List<ch.fasrv.fanotes.vault.VaultEntry> {
                if (directory.isEmpty()) looks += android.os.Looper.myLooper() == android.os.Looper.getMainLooper()
                return real.list(directory)
            }
        }
        model.addCalendarEvent("Prüfung", "2026-12-28", "school")
        settle("the event is saved", 30_000) {
            val text = readManagedNote(DirectoryVault(graph.defaultRoot.toPath()), "Kalender.md")
            text != null && ch.fasrv.fanotes.desk.parseCalendarMarkdown(text.decodeToString()).events.any { it.title == "Prüfung" }
        }
        assertEquals("document.pdf is whole", "%PDF-1.4\n%%EOF\n", openFanote(file("Kalender (PDF).fanote").readBytes()).read(ENTRY_DOCUMENT_PDF).decodeToString())
        assertFalse(file("Kalender 2.fanote").exists() || file("Kalender 2.md").exists())
        assertTrue("looked for", looks.isNotEmpty())
        assertFalse("on the main thread", looks.any { it })
    }

    /** An archive nobody can read is not known to be another note: nothing is saved and nothing is moved. */
    @Test
    fun anEventIsNotSavedOverADamagedCalendar() {
        flag(true)
        put("Kalender.fanote", "damaged".toByteArray())
        val model = FaNotesViewModel(app)
        settle("start finished", 30_000) { model.startupFinished && model.openJob?.isCompleted != false }
        model.message.value = null
        model.addCalendarEvent("Prüfung", "2026-12-28", "school")
        settle("the message", 30_000) { model.message.value != null }
        assertEquals("damaged", file("Kalender.fanote").readText())
        assertEquals(listOf("Kalender.fanote"), graph.defaultRoot.list()!!.filter { it.startsWith("Kalender") })
    }

    /** The sidebar still names the old file: renaming takes the archive the note is in now. */
    @Test
    fun aNoteConvertedSinceTheListWasReadIsRenamedAndTrashed() {
        val model = closedNotes("Liste/Zelle.md", "Liste/Andere.md")
        convert()
        assertEquals(listOf("Andere.fanote", "Zelle.fanote"), file("Liste").list()!!.sorted())
        model.rename("Liste/Zelle.md", "Neu")
        settle("renamed", 30_000) { file("Liste/Neu.fanote").exists() }
        assertFalse(file("Liste/Zelle.fanote").exists())
        model.delete("Liste/Andere.md")
        settle("trashed", 30_000) { !file("Liste/Andere.fanote").exists() }
    }

    private fun closedNotes(vararg paths: String): FaNotesViewModel {
        graph.fanoteBusyWaitMs = 0
        graph.fanoteQuietMs = 0
        flag(true)
        put("Offen.md", "# Offen\n".toByteArray())
        // Folders of their own: the screen of an earlier test may still hold its notes.
        for (path in paths) put(path, "# Zelle\n\nalt\n".toByteArray())
        val model = FaNotesViewModel(app)
        settle("start finished", 30_000) { model.startupFinished && model.openJob?.isCompleted != false }
        // The start shows a note by itself: another one than those of the test.
        model.openPath("Offen.md")
        settle("another note open", 30_000) { "Offen.md" in graph.openNotes && paths.none { it in graph.openNotes } && model.openJob?.isCompleted == true }
        return model
    }

    /** Runs the conversion after [open] has read the note, and before the main thread goes on with what was read. */
    private fun convertWhileRead(path: String, open: (FaNotesViewModel) -> Unit): FaNotesViewModel {
        val model = closedNotes(path)
        idle()
        open(model)
        val end = System.currentTimeMillis() + 10_000
        while (shadowOf(Looper.getMainLooper()).isIdle && System.currentTimeMillis() < end) Thread.sleep(5)
        assertFalse("the note was read", shadowOf(Looper.getMainLooper()).isIdle)
        convert()
        return model
    }

    /** One conversion round, run here; nothing else runs one in a test, so it must have run (not skipped by the lock). */
    private fun convert(): ch.fasrv.fanotes.sync.FanoteRolloutStatus.Ran {
        graph.fanoteRolloutStatus.value = null
        kotlinx.coroutines.runBlocking { graph.runFanoteRollout() }
        val status = graph.fanoteRolloutStatus.value
        assertTrue("the round ran: $status", status is ch.fasrv.fanotes.sync.FanoteRolloutStatus.Ran)
        return status as ch.fasrv.fanotes.sync.FanoteRolloutStatus.Ran
    }
}
