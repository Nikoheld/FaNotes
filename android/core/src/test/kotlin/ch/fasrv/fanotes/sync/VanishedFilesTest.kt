package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.vault.NoteStore
import org.junit.jupiter.api.AfterAll
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeAll
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.TestInstance
import java.io.File
import java.nio.file.Files
import java.nio.file.Path
import java.util.UUID

/**
 * A note is a family of files (`.md` or `.pdf` plus `.famd`, and `.fanotes/pdf-side/...`). The store renames, moves and
 * trashes the whole family and tells the sync exactly what went ([ch.fasrv.fanotes.vault.NoteChanges.gone]), wired here as
 * in both apps; a file missing for any other reason is restored by the sync. The account is not converted. Made-up data only.
 * Each case states what the user should get, and appends what really happened to `core/build/vanished-files.tsv`.
 */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class VanishedFilesTest {
    private var driver: DesktopDriver? = null
    private lateinit var temp: Path
    private val opened = mutableListOf<AutoCloseable>()
    private val password = "korrektes Pferd Batterie Äpfel"
    private val results = File("build/vanished-files.tsv")
    private var worlds = 0

    @BeforeAll
    fun start() {
        val missing = DesktopDriver.unavailableReason()
        if (missing != null && System.getenv("FANOTES_CROSS_SYNC") == "required") throw AssertionError("cannot run: $missing")
        assumeTrue(missing == null, "skipped: $missing")
        temp = Files.createTempDirectory("fanotes-vanished-")
        results.parentFile.mkdirs()
        results.delete()
    }

    @AfterAll
    fun stop() {
        opened.asReversed().forEach { runCatching { it.close() } }
        driver?.close()
        if (::temp.isInitialized) temp.toFile().deleteRecursively()
    }

    private inner class Device(val name: String, val root: Path, history: Boolean = false) {
        val sync = AndroidDevice(driver!!.origin, name, "android-phone", root, history, mergeBases = true).also { opened += it }

        /** The work a renamed folder leaves behind, done when a test says so (in the app: in the background). */
        val later = ArrayDeque<() -> Unit>()
        val changes = object : ch.fasrv.fanotes.vault.NoteChanges {
            override fun gone(paths: List<String>) = sync.engine.goneHere(paths)
            override fun going(paths: List<String>) = sync.engine.goingFrom(paths)
            override fun stayed(paths: List<String>) = sync.engine.stayedHere(paths)
        }
        val store = NoteStore(sync.vault, changes = changes, afterMove = { later += it })

        /** The same store, but [before] runs before and [after] after every move of a file. */
        fun moving(before: (Int) -> Unit = {}, after: (Int) -> Unit = {}): NoteStore {
            var count = 0
            val io = object : ch.fasrv.fanotes.vault.VaultIo by sync.vault {
                override fun move(from: String, to: String) {
                    count += 1
                    val now = count
                    before(now)
                    sync.vault.move(from, to)
                    after(now)
                }
            }
            return NoteStore(io, changes = changes, afterMove = { later += it })
        }

        /** CompanionModel.renameNote / FaNotesViewModel.rename. */
        fun rename(path: String, title: String) {
            store.rename(path, title)
        }

        /** CompanionModel.moveNote / FaNotesViewModel.moveEntryNow. */
        fun move(path: String, folder: String) {
            store.moveEntry(path, folder)
        }

        /** CompanionModel.trashNote / FaNotesViewModel trash. Returns the trash id. */
        fun trash(path: String): String {
            val id = UUID.randomUUID().toString()
            store.trashEntry(path, id, ch.fasrv.fanotes.famd.isoNow())
            return id
        }

        fun restore(id: String): String = store.restoreTrash(id).also { sync.engine.notifyLocalChange() }

        /** The sync has taken in what it was told so far (its one thread works in order). */
        fun told() = kotlinx.coroutines.runBlocking { sync.engine.currentSession() }

        fun marks(): List<String> {
            told()
            val state = ch.fasrv.fanotes.json.parseJson(root.resolve("sync-state/state.json").toFile().readText()) as ch.fasrv.fanotes.json.JsonValue.Obj
            return state.array("pendingDeletes")!!.items.map { (it as ch.fasrv.fanotes.json.JsonValue.Str).value }
        }

        fun cursor(): Long {
            told()
            return (ch.fasrv.fanotes.json.parseJson(root.resolve("sync-state/state.json").toFile().readText()) as ch.fasrv.fanotes.json.JsonValue.Obj).double("cursor")!!.toLong()
        }

        /** Kept however recent the version is that the store made of the note itself (a day's first save). */
        fun version(path: String, text: String) {
            ch.fasrv.fanotes.vault.recordNoteHistoryBytes(sync.vault, path, text.encodeToByteArray(), must = true)
            sync.engine.notifyLocalChange()
        }

        fun versions(path: String): List<String> = ch.fasrv.fanotes.vault.listNoteHistory(sync.vault, path)
            .map { ch.fasrv.fanotes.vault.readNoteHistory(sync.vault, path, it.id).content }

        fun historyFiles(): List<String> = sync.files().filter { it.startsWith(".fanotes/history/") }

        fun draw(path: String) {
            val note = store.readNote(path)
            val stroke = InkStroke(listOf(StrokePoint(0.2, 0.2, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.6, 0.4, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#ff0000")
            store.save(note, note.document.copy(strokes = note.document.strokes + stroke), note.markdown)
            sync.engine.notifyLocalChange()
        }

        fun strokes(path: String): Int = store.readNote(path).document.strokes.size

        /** The user's files, without the trash, the device's own records and the drawing copies. */
        /** Without `.keep`, which holds a folder of this device open and is never synced. */
        fun files(): List<String> = sync.files().filter { (!it.startsWith(".fanotes/") || it.startsWith(".fanotes/pdf-side/")) && !it.endsWith("/.keep") }
    }

    private inner class World(private val history: Boolean = false) {
        private val root: Path
        val email: String
        val a: Device
        val b: Device

        init {
            opened.asReversed().forEach { runCatching { it.close() } }
            opened.clear()
            if (worlds % 8 == 0) {
                driver?.close()
                driver = DesktopDriver.start()
            }
            root = Files.createDirectories(temp.resolve("world${++worlds}"))
            email = "vanished$worlds.${System.nanoTime() % 1_000_000}@example.test"
            a = Device("A", root.resolve("a"), history).also { it.sync.register(email, password) }
            b = Device("B", root.resolve("b"), history).also { it.sync.login(email, password) }
        }

        fun share() {
            a.sync.sync()
            b.sync.sync()
        }

        fun exchange() {
            a.sync.sync()
            b.sync.sync()
            a.sync.sync()
            b.sync.sync()
        }

        /** What the account holds: a device that signs in afterwards. */
        fun account(): List<String> = fresh().files()

        fun fresh(): Device = Device("C", root.resolve("c${System.nanoTime()}"), history).also { it.sync.login(email, password); it.sync.sync() }
    }

    private fun report(case: String, line: String) = results.appendText("$case\t$line\n")

    private fun outcome(world: World) = "A=${world.a.files()}\tB=${world.b.files()}\taccount=${world.account()}"

    /** What a new note of the old name does on [device]: refused, or how many strokes it shows. */
    private fun newNote(device: Device): String = runCatching {
        val path = device.store.createMarkdown("", "Heft")
        "created, strokes=${device.strokes(path)}"
    }.getOrElse { "refused (${it.message})" }

    private fun heft(history: Boolean = false): World = World(history).also {
        it.a.store.createMarkdown("", "Heft")
        it.a.draw("Heft.md")
        it.share()
        assertEquals(1, it.b.strokes("Heft.md"))
    }

    private fun blatt(side: Boolean = false, folder: String = ""): World = World().also {
        if (folder.isNotEmpty()) it.a.store.createFolder("", folder)
        val path = it.a.store.importPdf(folder, "Blatt.pdf", "%PDF-1.4 old sheet".toByteArray())
        it.a.draw(path)
        if (side) it.a.sync.put(".fanotes/pdf-side/$path.famd", "side pages of the old sheet")
        it.share()
        assertEquals(1, it.b.strokes(path))
    }

    @Test
    fun renamedNoteLeavesNothingUnderTheOldName() {
        val w = heft()
        w.a.rename("Heft.md", "Neu")
        w.exchange()
        val files = outcome(w)
        report("rename md+famd", "$files\tnewA=${newNote(w.a)}\tnewB=${newNote(w.b)}")
        assertEquals(listOf("Neu.famd", "Neu.md"), w.account())
        assertEquals(listOf("Neu.famd", "Neu.md"), w.a.files().filter { !it.startsWith("Heft") })
    }

    @Test
    fun movedNoteLeavesNothingUnderTheOldName() {
        val w = heft()
        w.a.store.createFolder("", "Ordner")
        w.a.move("Heft.md", "Ordner")
        w.exchange()
        report("move md+famd", "${outcome(w)}\tnewB=${newNote(w.b)}")
        assertEquals(listOf("Ordner/Heft.famd", "Ordner/Heft.md"), w.account())
    }

    @Test
    fun trashedNoteLeavesNothingInTheAccount() {
        val w = heft()
        w.a.trash("Heft.md")
        w.exchange()
        report("trash md+famd", "${outcome(w)}\tnewA=${newNote(w.a)}\tnewB=${newNote(w.b)}")
        assertEquals(emptyList<String>(), w.account())
    }

    @Test
    fun aNewNoteUnderTheOldNameBeforeTheSyncIsBlank() {
        val w = heft()
        w.a.rename("Heft.md", "Neu")
        val path = w.a.store.createMarkdown("", "Heft")
        val before = "files=${w.a.files()} strokes=${w.a.strokes(path)}"
        w.exchange()
        report("rename, new note of old name, then sync", "before: $before\t${outcome(w)}\tstrokesA=${w.a.strokes(path)}\tstrokesB=${w.b.strokes(path)}")
        assertEquals(0, w.a.strokes(path), "old handwriting in the new note on A")
        assertEquals(0, w.b.strokes(path), "old handwriting in the new note on B")
    }

    @Test
    fun aNewPdfUnderTheOldNameBeforeTheSyncIsBlank() {
        val w = blatt()
        w.a.rename("Blatt.pdf", "Alt")
        val path = w.a.store.importPdf("", "Blatt.pdf", "%PDF-1.4 a different sheet".toByteArray())
        w.a.sync.engine.notifyLocalChange()
        w.exchange()
        report("rename pdf, import another of the old name, then sync", "${outcome(w)}\tname=$path\tstrokesA=${w.a.strokes(path)}\tstrokesB=${w.b.strokes(path)}")
        assertEquals(0, w.a.strokes(path), "old annotations on the new PDF on A")
        assertEquals(0, w.b.strokes(path), "old annotations on the new PDF on B")
    }

    @Test
    fun aNewPdfUnderTheOldNameAfterTheSyncIsBlank() {
        val w = blatt()
        w.a.rename("Blatt.pdf", "Alt")
        w.exchange()
        val imported = runCatching { w.a.store.importPdf("", "Blatt.pdf", "%PDF-1.4 a different sheet".toByteArray()) }
        val path = imported.getOrNull()
        w.a.sync.engine.notifyLocalChange()
        w.exchange()
        val result = if (path == null) "refused (${imported.exceptionOrNull()?.message})" else "name=$path strokesA=${w.a.strokes(path)} strokesB=${w.b.strokes(path)}"
        report("rename pdf, sync, import another of the old name", "${outcome(w)}\t$result")
        assertEquals("name=Blatt.pdf strokesA=0 strokesB=0", result)
    }

    @Test
    fun restoreFromTrashAfterTheSyncBringsTheNoteBackOnce() {
        val w = heft()
        val id = w.a.trash("Heft.md")
        w.exchange()
        val between = w.a.files()
        val restored = w.a.restore(id)
        w.exchange()
        report("trash, sync, restore", "between A=$between\trestoredAs=$restored\t${outcome(w)}\tstrokesA=${w.a.strokes(restored)}")
        assertEquals("Heft.md", restored)
        assertEquals(listOf("Heft.famd", "Heft.md"), w.account())
        assertEquals(1, w.b.strokes("Heft.md"))
    }

    @Test
    fun restoreFromTrashBeforeTheSyncIsNotDeletedByTheMark() {
        val w = heft()
        val id = w.a.trash("Heft.md")
        val restored = w.a.restore(id)
        w.exchange()
        w.exchange()
        report("trash, restore at once, then sync", "restoredAs=$restored\t${outcome(w)}")
        assertEquals("Heft.md", restored)
        assertEquals(listOf("Heft.famd", "Heft.md"), w.a.files())
        assertEquals(listOf("Heft.famd", "Heft.md"), w.b.files())
    }

    @Test
    fun renamedThereAndBackWithoutASync() {
        val w = heft()
        w.a.rename("Heft.md", "Neu")
        w.a.rename("Neu.md", "Heft")
        w.exchange()
        w.exchange()
        report("rename A-B-A, then sync", outcome(w))
        assertEquals(listOf("Heft.famd", "Heft.md"), w.account())
        assertEquals(1, w.b.strokes("Heft.md"))
    }

    @Test
    fun renamedThereAndBackWithASyncBetween() {
        val w = heft()
        w.a.rename("Heft.md", "Neu")
        w.exchange()
        // What an unmarked companion left under the old name blocks the way back.
        val back = runCatching { w.a.rename("Neu.md", "Heft") }.exceptionOrNull()?.message
        w.exchange()
        report("rename A-B, sync, rename B-A", "refused=$back\t${outcome(w)}")
        assertEquals(null, back)
        assertEquals(listOf("Heft.famd", "Heft.md"), w.account())
    }

    @Test
    fun aRenamedFolderLeavesNothingBehind() {
        val w = blatt(side = true, folder = "Fach")
        w.a.rename("Fach", "Kurs")
        w.exchange()
        report("rename folder with pdf, famd, pdf-side", outcome(w))
        assertEquals(listOf(".fanotes/pdf-side/Kurs/Blatt.pdf.famd", "Kurs/Blatt.famd", "Kurs/Blatt.pdf"), w.account())
    }

    // ── The scan lists the names of a folder first and looks at each entry after that: taken away between the two ──

    /** [change] runs in the scan of the sync of A, when [path] was listed and is about to be looked at. */
    private fun betweenListingAndLooking(case: String, w: World, path: String, expected: List<String>, change: (Device) -> Unit) {
        var done = false
        val before = w.a.sync.downloads.get()
        w.a.sync.vault.beforeLook = { if (!done && it == w.a.sync.vaultDir.resolve(path)) { done = true; change(w.a) } }
        try { w.a.sync.sync() } finally { w.a.sync.vault.beforeLook = null }
        assertEquals(true, done, "the change came in the middle of the scan")
        assertEquals(0, w.a.sync.downloads.get() - before, "nothing comes back from the account")
        assertEquals(expected, w.a.files(), "after that sync")
        w.exchange()
        report("$case between listing and looking", outcome(w))
        for (device in listOf(w.a, w.b, w.fresh())) assertEquals(expected, device.files(), device.name)
    }

    @Test
    fun aNoteRenamedBetweenListingAndLooking() = betweenListingAndLooking("rename note", heft(), "Heft.md", listOf("Neu.famd", "Neu.md")) { it.rename("Heft.md", "Neu") }

    @Test
    fun aNoteTrashedBetweenListingAndLooking() = betweenListingAndLooking("trash note", heft(), "Heft.md", emptyList()) { it.trash("Heft.md") }

    @Test
    fun aPdfRenamedBetweenListingAndLooking() =
        betweenListingAndLooking("rename pdf", blatt(side = true), "Blatt.pdf", listOf(".fanotes/pdf-side/Alt.pdf.famd", "Alt.famd", "Alt.pdf")) { it.rename("Blatt.pdf", "Alt") }

    @Test
    fun aPdfTrashedBetweenListingAndLooking() = betweenListingAndLooking("trash pdf", blatt(side = true), "Blatt.pdf", emptyList()) { it.trash("Blatt.pdf") }

    @Test
    fun aFolderRenamedBetweenListingAndLooking() =
        betweenListingAndLooking("rename folder", blatt(side = true, folder = "Fach"), "Fach", listOf(".fanotes/pdf-side/Kurs/Blatt.pdf.famd", "Kurs/Blatt.famd", "Kurs/Blatt.pdf")) { it.rename("Fach", "Kurs") }

    @Test
    fun aFolderTrashedBetweenListingAndLooking() = betweenListingAndLooking("trash folder", blatt(side = true, folder = "Fach"), "Fach", emptyList()) { it.trash("Fach") }

    @Test
    fun aRenamedPdfTakesItsSidePagesAlong() {
        val w = blatt(side = true)
        w.a.rename("Blatt.pdf", "Alt")
        w.exchange()
        report("rename pdf with famd and pdf-side", outcome(w))
        assertEquals(listOf(".fanotes/pdf-side/Alt.pdf.famd", "Alt.famd", "Alt.pdf"), w.account())
    }

    // ── Guard for the fix: a mark on a companion must not throw away what another device wrote into it meanwhile ──

    /** The most strokes any note of the account shows. */
    private fun mostStrokes(world: World): Int = world.fresh().let { c ->
        c.files().filter { it.endsWith(".md") || it.endsWith(".famd") }.maxOfOrNull { runCatching { c.strokes(it) }.getOrDefault(0) } ?: 0
    }

    private fun drawnElsewhere(case: String, first: String, change: (Device) -> Unit) {
        val w = heft()
        change(w.a)
        w.b.draw("Heft.md")
        if (first == "B") w.b.sync.sync()
        w.exchange()
        w.exchange()
        report("$case, other device writes meanwhile, $first syncs first", "${outcome(w)}\tmostStrokes=${mostStrokes(w)}")
        assertEquals(2, mostStrokes(w), "the stroke written on the other device")
    }

    @Test
    fun handwritingAddedElsewhereSurvivesARenameSyncedAfterwards() = drawnElsewhere("rename", "A") { it.rename("Heft.md", "Neu") }

    @Test
    fun handwritingAddedElsewhereSurvivesARenameSyncedBefore() = drawnElsewhere("rename", "B") { it.rename("Heft.md", "Neu") }

    @Test
    fun handwritingAddedElsewhereSurvivesATrashSyncedAfterwards() = drawnElsewhere("trash", "A") { it.trash("Heft.md") }

    @Test
    fun handwritingAddedElsewhereSurvivesATrashSyncedBefore() = drawnElsewhere("trash", "B") { it.trash("Heft.md") }

    /** A PDF whose first stroke was laid out as Kanti+ lays it out: its `.famd` says that it is the PDF's. */
    private fun laidOutBlatt(): World = World().also {
        val path = it.a.store.importPdf("", "Blatt.pdf", "%PDF-1.4 old sheet".toByteArray())
        val note = it.a.store.readNote(path)
        val laid = ch.fasrv.fanotes.ink.preparePdfInkEdit(note.document, note.payload, listOf(ch.fasrv.fanotes.ink.PdfRenderedPage(595.0, 842.0))).document
        val stroke = InkStroke(listOf(StrokePoint(0.2, 0.2, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.6, 0.4, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#ff0000")
        it.a.store.save(note, laid.copy(strokes = laid.strokes + stroke), note.markdown)
        it.a.sync.engine.notifyLocalChange()
        it.share()
        assertEquals(1, it.b.strokes(path))
    }

    /** A same-name text beside a PDF is another note: what is surely the PDF's stays with it (FANOTE_FORMAT.md 11.6). */
    @Test
    fun trashingATextBesideAPdfKeepsThePdfsAnnotations() {
        val w = laidOutBlatt()
        w.a.sync.put("Blatt.md", "# Invented, unrelated text\n")
        w.exchange()
        w.a.trash("Blatt.md")
        w.exchange()
        w.exchange()
        report("trash an unrelated same-name text beside a PDF", "${outcome(w)}\tstrokesA=${w.a.strokes("Blatt.pdf")}\tstrokesB=${w.b.strokes("Blatt.pdf")}")
        assertEquals(listOf("Blatt.famd", "Blatt.pdf"), w.account())
        assertEquals(1, w.b.strokes("Blatt.pdf"), "the PDF's annotations on B")
    }

    /**
     * Without a layout record it is not certain whose the handwriting is (11.3 step 10): the text takes it into the trash,
     * and a copy of it stays beside the PDF, on every device.
     */
    @Test
    fun trashingATextBesideAPdfWithUnclearHandwritingLeavesACopy() {
        val w = blatt()
        w.a.sync.put("Blatt.md", "# Invented, unrelated text\n")
        w.exchange()
        w.a.trash("Blatt.md")
        w.exchange()
        w.exchange()
        report("trash a same-name text beside a PDF with unclear handwriting", outcome(w))
        val account = w.account().sorted()
        val copy = account.single { Regex("""Blatt \(Konflikt [0-9a-f]{8}\)\.famd""").matches(it) }
        assertEquals(listOf(copy, "Blatt.pdf").sorted(), account)
        assertEquals(1, w.b.strokes(copy), "the handwriting, in the copy on B")
        // B cannot say whose it was: the delete waits a minute there and the PDF keeps showing it (11.6, points 2 and 3).
        assertEquals(1, w.b.strokes("Blatt.pdf"))
    }

    /** What was not there is not marked: here no side pages, and not the history, which stays for the note that comes back. */
    @Test
    fun onlyWhatTheAccountHoldsIsMarked() {
        val w = heft()
        w.a.trash("Heft.md")
        val marks = w.a.marks()
        report("marks after trashing one note", marks.toString())
        assertEquals(listOf("Heft.md", "Heft.famd"), marks)
    }

    // ── Only what the store really took ──

    @Test
    fun aCompanionMissingBeforeTheRenameIsRestoredNotDeleted() {
        val w = heft()
        w.a.sync.vault.delete("Heft.famd")
        w.a.rename("Heft.md", "Neu")
        assertEquals(listOf("Heft.md", ch.fasrv.fanotes.vault.historyDirectory("Heft.md")), w.a.marks())
        w.exchange()
        assertEquals(listOf("Heft.famd", "Neu.md"), w.account())
        assertEquals(1, w.fresh().strokes("Heft.famd"), "the handwriting, which nobody deleted")
    }

    @Test
    fun aCompanionMissingBeforeTheTrashIsRestoredNotDeleted() {
        val w = heft()
        w.a.sync.vault.delete("Heft.famd")
        w.a.trash("Heft.md")
        w.exchange()
        assertEquals(listOf("Heft.famd"), w.account())
        assertEquals(1, w.fresh().strokes("Heft.famd"))
    }

    /** The app dies after the files moved and before the sync was told: everything comes back, nothing is deleted on a guess. */
    @Test
    fun killedBetweenTheMoveAndTheReportNothingIsDeleted() {
        val w = heft(history = true)
        w.a.version("Heft.md", "old\n")
        w.share()
        NoteStore(w.a.sync.vault).rename("Heft.md", "Neu")
        w.a.sync.engine.notifyLocalChange()
        w.exchange()
        assertEquals(listOf("Heft.famd", "Heft.md", "Neu.famd", "Neu.md"), w.account())
        val c = w.fresh()
        assertEquals(1, c.strokes("Heft.md"))
        assertEquals(1, c.strokes("Neu.md"))
        assertEquals(oldVersions, c.versions("Neu.md").sorted())
        assertEquals(oldVersions, c.versions("Heft.md").sorted())
    }

    @Test
    fun aNewNoteUnderTheOldNameAfterTheSyncIsBlank() {
        val w = heft()
        w.a.rename("Heft.md", "Neu")
        w.exchange()
        val path = w.b.store.createMarkdown("", "Heft")
        w.b.sync.engine.notifyLocalChange()
        w.exchange()
        assertEquals(0, w.a.strokes(path))
        assertEquals(0, w.b.strokes(path))
        assertEquals(1, w.a.strokes("Neu.md"))
    }

    // ── "sync-history" on ──

    /** The versions of the old note: the one the store kept when it got its first stroke, and the test's own. */
    private val oldVersions = listOf("# Heft\n\n", "old\n")

    private fun withVersion(): World = heft(history = true).also {
        it.a.version("Heft.md", "old\n")
        it.share()
        assertEquals(oldVersions, it.b.versions("Heft.md").sorted())
    }

    @Test
    fun theHistoryOfARenamedNoteDoesNotComeBackUnderTheOldName() {
        val w = withVersion()
        w.a.rename("Heft.md", "Neu")
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            assertEquals(oldVersions, device.versions("Neu.md").sorted(), device.name)
            assertEquals(emptyList<String>(), device.versions("Heft.md"), device.name)
        }
    }

    @Test
    fun aNewNoteOfTheOldNameBeforeTheSyncShowsNoOldVersions() {
        val w = withVersion()
        w.a.rename("Heft.md", "Neu")
        w.a.store.createMarkdown("", "Heft")
        w.a.version("Heft.md", "of the new note\n")
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            assertEquals(oldVersions, device.versions("Neu.md").sorted(), device.name)
            assertEquals(listOf("of the new note\n"), device.versions("Heft.md"), device.name)
            assertEquals(0, device.strokes("Heft.md"), device.name)
        }
    }

    /**
     * The folder's histories move in the background. A sync in between finds them where they were: a mark set at the rename
     * would be used up by then, and the old history would come back once it has moved.
     */
    @Test
    fun theHistoryOfARenamedFolderIsReportedWhenItHasMoved() {
        val w = World(history = true)
        w.a.store.createFolder("", "Fach")
        w.a.store.createMarkdown("Fach", "Heft")
        w.a.draw("Fach/Heft.md")
        w.a.version("Fach/Heft.md", "old\n")
        w.share()
        w.a.rename("Fach", "Kurs")
        assertEquals(listOf("Fach"), w.a.marks())
        w.exchange()
        assertEquals(listOf(ch.fasrv.fanotes.vault.historyDirectory("Fach/Heft.md")), w.a.historyFiles().map { it.substringBeforeLast('/') }.distinct())
        // A new note of the old name begins its history before the old one has moved.
        w.a.store.createFolder("", "Fach")
        w.a.store.createMarkdown("Fach", "Heft")
        w.a.version("Fach/Heft.md", "of the new note\n")
        while (w.a.later.isNotEmpty()) w.a.later.removeFirst()()
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            assertEquals(oldVersions, device.versions("Kurs/Heft.md").sorted(), device.name)
            assertEquals(listOf("of the new note\n"), device.versions("Fach/Heft.md"), device.name)
            assertEquals(0, device.strokes("Fach/Heft.md"), device.name)
            assertEquals(1, device.strokes("Kurs/Heft.md"), device.name)
        }
    }

    @Test
    fun aTrashedNoteKeepsItsHistoryForTheWayBack() {
        val w = withVersion()
        val id = w.a.trash("Heft.md")
        w.exchange()
        assertEquals(emptyList<String>(), w.account())
        w.a.restore(id)
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) assertEquals(oldVersions, device.versions("Heft.md").sorted(), device.name)
    }

    /** The report comes while the caller may hold a lock the sync waits for: it must return although the engine is busy. */
    @Test
    fun theReportDoesNotWaitForTheSync() {
        val device = AndroidDevice("http://127.0.0.1:9", "Busy", "android-phone", Files.createDirectories(temp.resolve("busy")))
        try {
            val running = java.util.concurrent.CountDownLatch(1)
            val release = java.util.concurrent.CountDownLatch(1)
            val blocked = SyncEngine(device.api, SyncEngineOptions(automatic = { false }, onLocalChange = { running.countDown(); release.await() }))
            try {
                blocked.goneHere(listOf("A.md"))
                org.junit.jupiter.api.Assertions.assertTrue(running.await(20, java.util.concurrent.TimeUnit.SECONDS))
                org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(java.time.Duration.ofSeconds(20)) { blocked.goneHere(listOf("B.md")) }
            } finally {
                release.countDown()
                blocked.close()
            }
        } finally {
            device.close()
        }
    }

    // ── A much smaller new note where a long one was: a new note, not a damaged one ──

    private val long = "# Heft\n" + (1..400).joinToString("") { "old line $it of the long note\n" }
    private val short = "# Heft\nnew\n"

    private val later = "2026-12-24T08:00:00.000Z"

    private fun archive(text: String, created: String = "2026-12-01T08:00:00.000Z") = ch.fasrv.fanotes.vault.newMarkdownFanote("Heft", text.toByteArray(), ch.fasrv.fanotes.fanote.FanoteGenerator("Test", "1", "android"), created)

    private fun textOf(device: Device, path: String): String {
        val bytes = device.sync.bytes(path) ?: return "missing"
        return if (path.endsWith(".fanote")) ch.fasrv.fanotes.fanote.openFanote(bytes).readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD) else bytes.decodeToString()
    }

    private fun bytesFor(path: String, text: String) = if (path.endsWith(".fanote")) archive(text) else text.toByteArray()

    /** Rename or trash the long note at [path], write a short one in its place, then sync ([restart]: the app starts again before). */
    private fun replacedNote(path: String, trash: Boolean = false, restart: Boolean = false, changedElsewhere: Boolean = false) {
        val w = World()
        if (path.endsWith(".fanote")) w.a.sync.convertAccount()
        w.a.sync.put(path, bytesFor(path, long + (1..60).joinToString("") { "${UUID.randomUUID()}\n" }))
        w.share()
        val old = textOf(w.b, path)
        assertEquals(true, old.length > 8_000)
        if (trash) w.a.trash(path) else w.a.rename(path, "Neu")
        w.a.sync.put(path, bytesFor(path, short))
        w.a.told()
        if (restart) w.a.sync.restart()
        val edited = old.replace("old line 7 of", "EDITED line 7 of")
        if (changedElsewhere) {
            w.b.sync.put(path, bytesFor(path, edited))
            w.b.sync.sync()
        }
        w.exchange()
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            val texts = device.files().associateWith { textOf(device, it) }
            assertEquals(short.trim(), texts[path]?.trim(), "${device.name}: the new note under its name")
            if (!trash) assertEquals(old.trim(), texts.filterKeys { it.startsWith("Neu") }.values.single().trim(), "${device.name}: the renamed one")
            val copies = texts.filterKeys { it != path && !it.startsWith("Neu") }
            assertEquals(if (changedElsewhere) listOf(edited.trim()) else emptyList<String>(), copies.values.map { it.trim() }, "${device.name}: beside it ${copies.keys}")
        }
    }

    @Test
    fun aShortNewNoteAfterARenameIsNotTakenForADamagedOne() = replacedNote("Heft.md")

    @Test
    fun aShortNewNoteAfterTheTrashIsNotTakenForADamagedOne() = replacedNote("Heft.md", trash = true)

    @Test
    fun aShortNewArchiveAfterARenameIsNotTakenForADamagedOne() = replacedNote("Heft.fanote")

    @Test
    fun aShortNewArchiveAfterTheTrashIsNotTakenForADamagedOne() = replacedNote("Heft.fanote", trash = true)

    @Test
    fun aShortNewNoteStaysAfterARestartBeforeTheSync() = replacedNote("Heft.md", restart = true)

    @Test
    fun aShortNewArchiveStaysAfterARestartBeforeTheSync() = replacedNote("Heft.fanote", restart = true)

    @Test
    fun aShortNewNoteAndTheOldOneEditedElsewhereAreBothKept() = replacedNote("Heft.md", changedElsewhere = true)

    @Test
    fun aShortNewArchiveAndTheOldOneEditedElsewhereAreBothKept() = replacedNote("Heft.fanote", changedElsewhere = true)

    /** The new note is still open in the editor while the mark is used up; it is uploaded later, as it is. */
    @Test
    fun aShortNewNoteOpenDuringTheFirstSyncIsUploadedLater() {
        val w = World()
        w.a.sync.put("Heft.md", long)
        w.share()
        w.a.rename("Heft.md", "Neu")
        w.a.sync.put("Heft.md", short)
        w.a.sync.busy = setOf("Heft.md")
        w.a.sync.sync()
        assertEquals(emptyList<String>(), w.a.marks())
        w.a.sync.busy = emptySet()
        w.a.sync.restart()
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            assertEquals(listOf("Heft.md", "Neu.md"), device.files(), device.name)
            assertEquals(short, textOf(device, "Heft.md"), device.name)
        }
    }

    /** Without a mark of the user the guard stays: a file cut to a fraction by something else is put back, a blank one too. */
    @Test
    fun aFileCutOffWithoutAMarkIsStillPutBack() {
        for (left in listOf(short, "")) {
            val w = World()
            w.a.sync.put("Heft.md", long)
            w.share()
            w.a.sync.put("Heft.md", left)
            w.exchange()
            assertEquals(long, textOf(w.a, "Heft.md"))
            assertEquals(long, textOf(w.b, "Heft.md"))
        }
    }

    /** The usual order: the new note is made, is empty for its first moments, and a sync runs. Then the user writes. */
    private fun emptyAtFirst(path: String, open: Boolean = false, changedElsewhere: Boolean = false) {
        val w = World()
        if (path.endsWith(".fanote")) w.a.sync.convertAccount()
        w.a.sync.put(path, bytesFor(path, long))
        w.share()
        w.a.rename(path, "Neu")
        w.a.sync.put(path, bytesFor(path, ""))
        val edited = long.replace("old line 7 of", "EDITED line 7 of")
        if (changedElsewhere) {
            w.b.sync.put(path, bytesFor(path, edited))
            w.b.sync.sync()
        }
        if (open) {
            w.a.sync.busy = setOf(path)
            w.exchange()
            assertEquals("", textOf(w.a, path).trim(), "still empty while it is open")
            w.a.sync.busy = emptySet()
        }
        w.exchange()
        fun check(expected: String) {
            for (device in listOf(w.a, w.b, w.fresh())) {
                val texts = device.files().associateWith { textOf(device, it).trim() }
                assertEquals(expected, texts[path], "${device.name}: the new note, there are ${texts.keys}")
                assertEquals(long.trim(), texts.filterKeys { it.startsWith("Neu") }.values.single(), device.name)
                val copies = texts.filterKeys { it != path && !it.startsWith("Neu") }.values.toList()
                assertEquals(if (changedElsewhere) listOf(edited.trim()) else emptyList<String>(), copies, device.name)
            }
        }
        check("")
        w.a.sync.put(path, bytesFor(path, short))
        w.exchange()
        check(short.trim())
    }

    @Test
    fun anEmptyNewNoteStaysEmptyUntilTheUserWrites() = emptyAtFirst("Heft.md")

    @Test
    fun anEmptyNewNoteOpenInTheEditorStaysEmpty() = emptyAtFirst("Heft.md", open = true)

    @Test
    fun anEmptyNewArchiveStaysEmptyUntilTheUserWrites() = emptyAtFirst("Heft.fanote")

    @Test
    fun anEmptyNewArchiveOpenInTheEditorStaysEmpty() = emptyAtFirst("Heft.fanote", open = true)

    @Test
    fun anEmptyNewNoteAndTheOldOneEditedElsewhereAreBothKept() = emptyAtFirst("Heft.md", changedElsewhere = true)

    /** A new archive that cannot be read is neither uploaded nor written over, also when the old one changed elsewhere. */
    @Test
    fun anUnreadableNewArchiveWaitsAsItIs() {
        for (changedElsewhere in listOf(false, true)) {
            val w = World()
            w.a.sync.convertAccount()
            w.a.sync.put("Heft.fanote", archive(long))
            w.share()
            w.a.rename("Heft.fanote", "Neu")
            val half = archive(short).copyOf(200)
            w.a.sync.put("Heft.fanote", half)
            if (changedElsewhere) {
                w.b.sync.put("Heft.fanote", archive(long + "more\n"))
                w.b.sync.sync()
            }
            w.exchange()
            assertEquals(half.toList(), w.a.sync.bytes("Heft.fanote")!!.toList())
            assertEquals(if (changedElsewhere) long + "more\n" else long, textOf(w.b, "Heft.fanote"))
            // Whole again, it goes up as the new note.
            w.a.sync.put("Heft.fanote", archive(short))
            w.exchange()
            assertEquals(short, textOf(w.b, "Heft.fanote"))
            assertEquals(short, textOf(w.fresh(), "Heft.fanote"))
        }
    }

    /** It may stay broken for ever: the others go on both ways, nothing is fetched for it again, and the user sees its name. */
    @Test
    fun aFileThatStaysBrokenHoldsUpNothingElse() {
        val w = World()
        w.a.sync.convertAccount()
        w.a.sync.put("Heft.fanote", archive(long))
        w.share()
        w.a.rename("Heft.fanote", "Neu")
        val half = archive(short).copyOf(200)
        w.a.sync.put("Heft.fanote", half)
        w.b.sync.put("Heft.fanote", archive(long + "more\n"))
        w.b.sync.sync()
        w.a.sync.sync()
        val broken = w.a.cursor()
        for (round in 1..3) {
            w.a.sync.put("FromA$round.fanote", archive("a$round\n"))
            w.b.sync.put("FromB$round.fanote", archive("b$round\n"))
            w.b.sync.sync()
            val before = w.a.sync.downloads.get()
            val state = w.a.sync.sync()
            assertEquals(1, w.a.sync.downloads.get() - before, "round $round: only the new file is fetched")
            assertEquals("„Heft.fanote“: $DAMAGED_NOTE_MESSAGE", state.error)
            w.b.sync.sync()
            assertEquals("b$round\n", textOf(w.a, "FromB$round.fanote"))
            assertEquals("a$round\n", textOf(w.b, "FromA$round.fanote"))
            assertEquals(half.toList(), w.a.sync.bytes("Heft.fanote")!!.toList())
            if (round == 2) w.a.sync.restart()
        }
        org.junit.jupiter.api.Assertions.assertTrue(w.a.cursor() >= broken + 3, "the read position goes on: $broken, ${w.a.cursor()}")
        val idle = w.a.sync.downloads.get()
        w.a.sync.sync()
        assertEquals(idle, w.a.sync.downloads.get(), "a cycle without news fetches nothing")
        // Removed by the user: the notice goes, and the old note, changed on the other device, is still in the account.
        w.a.trash("Heft.fanote")
        assertEquals(null, w.a.sync.sync().error)
        assertEquals(long + "more\n", textOf(w.fresh(), "Heft.fanote"))
    }

    // ── The device with the new note syncs first: the other one still holds its edit of the old note ──

    private val template = "# Title\n\n## Topics\n\n## Questions\n\n## Summary\n" + (1..80).joinToString("") { "line $it of the template\n" }

    /** Both notes come from one template; [written] is what the new one says so far. */
    private fun newNoteSyncsFirst(written: String) {
        val w = World()
        w.a.sync.convertAccount()
        w.a.sync.put("Heft.fanote", archive(template))
        w.share()
        w.a.rename("Heft.fanote", "Neu")
        val fresh = template.replace("## Questions\n", "## Questions\n$written")
        w.a.sync.put("Heft.fanote", archive(fresh, later))
        val edited = template.replace("line 60 of", "EDITED line 60 of")
        w.b.sync.put("Heft.fanote", ch.fasrv.fanotes.vault.replaceFanoteEntries(
            w.b.sync.bytes("Heft.fanote")!!, mapOf(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD to edited.toByteArray()),
            ch.fasrv.fanotes.fanote.FanoteGenerator("Test", "1", "android"), "2026-12-24T09:00:00.000Z",
        )!!)
        w.exchange()
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            val texts = device.files().associateWith { textOf(device, it) }
            assertEquals(fresh, texts["Heft.fanote"], "${device.name}: the new note, untouched")
            assertEquals(template, texts["Neu.fanote"], device.name)
            assertEquals(listOf(edited), texts.filterKeys { it != "Heft.fanote" && it != "Neu.fanote" }.values.toList(), "${device.name}: the edit of the old note")
        }
    }

    /** The user trashed the task list and the app writes a new, empty one: the account's tasks are not cleared by it. */
    private fun trashedList(path: String, empty: String) {
        val w = World()
        if (path.endsWith(".fanote")) w.a.sync.convertAccount()
        val tasks = (1..300).map { ch.fasrv.fanotes.desk.HomeworkTask("t$it", "Task $it ${UUID.randomUUID()} ${UUID.randomUUID()}", updatedAt = "2026-12-01T10:00:00Z") }
        val full = ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.HomeworkDocument(tasks))
        assertEquals(true, full.length > 30_000)
        w.a.sync.put(path, bytesFor(path, full))
        w.share()
        w.a.trash(path)
        w.a.sync.put(path, bytesFor(path, empty))
        w.a.told()
        w.exchange()
        w.exchange()
        for (device in listOf(w.a, w.b, w.fresh())) {
            val kept = ch.fasrv.fanotes.desk.parseHomeworkMarkdown(textOf(device, path)).tasks.map { it.id }.toSet()
            assertEquals(tasks.map { it.id }.toSet(), kept, "${device.name}: the tasks of the account")
        }
    }

    private val noTasks get() = ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.HomeworkDocument(emptyList()))

    @Test
    fun anEmptyLooseListAfterTheTrashDoesNotClearTheAccountsTasks() = trashedList("Hausaufgaben.md", noTasks)

    @Test
    fun aBlankLooseListAfterTheTrashDoesNotClearTheAccountsTasks() = trashedList("Hausaufgaben.md", "")

    @Test
    fun anEmptyListArchiveAfterTheTrashDoesNotClearTheAccountsTasks() = trashedList("Hausaufgaben.fanote", noTasks)

    /** The other device trashes the old note while this one has a new note of that name. [marked]: this device renamed the old one itself. */
    private fun deletedElsewhere(path: String, written: String, marked: Boolean = true) {
        val w = World()
        if (path.endsWith(".fanote")) w.a.sync.convertAccount()
        w.a.sync.put(path, bytesFor(path, template))
        w.share()
        if (marked) w.a.rename(path, "Neu")
        val fresh = template + written
        w.a.sync.put(path, if (path.endsWith(".fanote")) archive(fresh, later) else fresh.toByteArray())
        val mine = w.a.sync.bytes(path)!!
        w.a.told()
        w.b.trash(path)
        w.b.sync.sync()
        w.exchange()
        w.exchange()
        assertEquals(true, mine.contentEquals(w.a.sync.bytes(path)), "the new note, byte for byte")
        for (device in listOf(w.a, w.b, w.fresh())) {
            val texts = device.files().associateWith { textOf(device, it) }
            assertEquals(fresh, texts[path], "${device.name}: the new note under its name")
            assertEquals(if (marked) listOf(template) else emptyList<String>(), texts.filterKeys { it != path }.values.toList(), "${device.name}: beside it ${texts.keys}")
        }
    }

    @Test
    fun aDeleteOfTheOldNoteElsewhereDoesNotTakeTheNewOne() = deletedElsewhere("Heft.md", "new\n")

    @Test
    fun aDeleteOfTheOldNoteElsewhereDoesNotTakeANewOneThatIsStillTheTemplate() = deletedElsewhere("Heft.md", "")

    @Test
    fun aDeleteOfTheOldArchiveElsewhereDoesNotTakeTheNewOne() = deletedElsewhere("Heft.fanote", "new\n")

    @Test
    fun aDeleteOfTheOldArchiveElsewhereDoesNotTakeANewOneThatIsStillTheTemplate() = deletedElsewhere("Heft.fanote", "")

    @Test
    fun aDeleteElsewhereDoesNotTakeAnArchiveWithALaterDate() = deletedElsewhere("Heft.fanote", "", marked = false)

    @Test
    fun anEditOfTheOldArchiveIsNotMergedIntoTheNewOne() = newNoteSyncsFirst("new\n")

    @Test
    fun anEditOfTheOldArchiveIsNotMergedIntoANewOneThatIsStillTheTemplate() = newNoteSyncsFirst("")

    /** Loose files carry no such date. They are merged as before, but what this device had is whole in its history first. */
    @Test
    fun aLooseNoteIsKeptWholeInTheHistoryBeforeAMerge() {
        val w = World()
        w.a.sync.put("Heft.md", template)
        w.share()
        w.a.sync.put("Heft.md", template.replace("line 10 of", "line 10 from A of"))
        val mine = template.replace("line 60 of", "line 60 from B of")
        w.b.sync.put("Heft.md", mine)
        w.exchange()
        assertEquals(mine.replace("line 10 of", "line 10 from A of"), textOf(w.b, "Heft.md"), "merged")
        assertEquals(mine, w.b.versions("Heft.md").first())
    }

    /** A note keeps its date for life: one with an earlier date is another note, as one with a later date. Both are kept. */
    @Test
    fun anArchiveWithAnEarlierDateIsAnotherNote() {
        val w = World()
        w.a.sync.convertAccount()
        w.a.sync.put("Heft.fanote", archive(template))
        w.share()
        val theirs = template.replace("line 10 of", "line 10 from A of")
        w.a.sync.put("Heft.fanote", archive(theirs, "2026-11-01T08:00:00.000Z"))
        val mine = template.replace("line 60 of", "line 60 from B of")
        w.b.sync.put("Heft.fanote", archive(mine))
        w.exchange()
        w.exchange()
        for (device in listOf(w.a, w.b)) {
            assertEquals(theirs, textOf(device, "Heft.fanote"), device.name)
            assertEquals(listOf(mine), device.files().filter { it != "Heft.fanote" }.map { textOf(device, it) }, device.name)
        }
    }

    @Test
    fun aLooseNoteThatCannotBeKeptIsNotMerged() {
        val w = World()
        w.a.sync.put("Heft.md", template)
        w.share()
        w.a.sync.put("Heft.md", template.replace("line 10 of", "line 10 from A of"))
        val mine = template.replace("line 60 of", "line 60 from B of")
        w.b.sync.put("Heft.md", mine)
        w.b.sync.refuseHistory = true
        w.exchange()
        assertEquals(template.replace("line 10 of", "line 10 from A of"), textOf(w.b, "Heft.md"))
        assertEquals(listOf(mine), w.b.files().filter { it != "Heft.md" }.map { textOf(w.b, it) })
    }

    // ── School files (CompanionGraph): deleted with `vault.delete`, no mark ──

    private val link = ".fanotes/schulnetz/link.json"
    private val lease = ".fanotes/schulnetz/lease.json"
    private val snapshot = ".fanotes/schulnetz/snapshot.json"
    private val secondSchool = listOf("grade-book", "hypothetical", "colors", "hidden-lessons", "planned-absences")
        .map { ".fanotes/schulnetz/connections/c0123456789ab/$it.json" }

    private fun school(paths: List<String>): World = World().also { w ->
        for (path in paths) w.a.sync.put(path, """{"invented":"${path.substringAfterLast('/')}"}""")
        w.share()
    }

    private fun schoolFiles(device: Device) = device.sync.files().filter { it.startsWith(".fanotes/schulnetz/") || it.startsWith(".fanotes/trash/") }

    private fun deleteAsCompanionDoes(world: World, paths: List<String>) {
        for (path in paths) world.a.sync.vault.delete(path)
        world.a.sync.engine.notifyLocalChange()
        world.exchange()
    }

    @Test
    fun aMarkedSignInLeavesTheAccountAndTheOtherDevice() {
        val w = school(listOf(link, lease, snapshot))
        for (path in listOf(link, lease)) w.a.sync.remove(path)
        w.exchange()
        report("school: disconnect with marks", "A=${schoolFiles(w.a)}\tB=${schoolFiles(w.b)}\taccount=${schoolFiles(w.fresh())}")
        assertEquals(listOf(snapshot), schoolFiles(w.a))
        assertEquals(listOf(snapshot), schoolFiles(w.fresh()))
    }

    @Test
    fun aTrashedPdfLeavesNothingInTheAccount() {
        val w = blatt(side = true)
        w.a.trash("Blatt.pdf")
        w.exchange()
        report("trash pdf with famd and pdf-side", outcome(w))
        assertEquals(emptyList<String>(), w.account())
    }

    // ── A sync in the middle of a rename, move or trash ──

    private fun openMarks(device: Device): List<String> {
        device.told()
        val state = ch.fasrv.fanotes.json.parseJson(device.root.resolve("sync-state/state.json").toFile().readText()) as ch.fasrv.fanotes.json.JsonValue.Obj
        return state.array("leaving")?.items.orEmpty().map { (it as ch.fasrv.fanotes.json.JsonValue.Str).value }
    }

    private fun syncInTheMiddle(expected: (List<String>) -> List<String>, take: (NoteStore) -> Unit) {
        val w = blatt(side = true)
        val before = w.a.files()
        assertEquals(3, before.size)
        var cycles = 0
        val store = w.a.moving(before = { w.a.sync.sync(); cycles += 1 }, after = { w.a.sync.sync(); cycles += 1 })
        take(store)
        assertTrue(cycles >= 6, "a sync before and after every move: $cycles")
        assertEquals(expected(before), w.a.files(), "nothing came back on A")
        w.exchange()
        w.exchange()
        assertEquals(expected(before), w.a.files())
        assertEquals(expected(before), w.b.files())
        assertEquals(expected(before), w.account())
        assertEquals(emptyList<String>(), w.a.marks() + openMarks(w.a))
    }

    @Test
    fun aSyncInTheMiddleOfARenameBringsNothingBack() = syncInTheMiddle({ files -> files.map { it.replace("Blatt", "Neu") }.sorted() }) { it.rename("Blatt.pdf", "Neu") }

    @Test
    fun aSyncInTheMiddleOfAMoveBringsNothingBack() = syncInTheMiddle({ files -> files.map { it.replace("Blatt", "Fach/Blatt") }.sorted() }) {
        it.createFolder("", "Fach")
        it.moveEntry("Blatt.pdf", "Fach")
    }

    @Test
    fun aSyncInTheMiddleOfATrashBringsNothingBack() = syncInTheMiddle({ emptyList() }) { it.trashEntry("Blatt.pdf", "t1", ch.fasrv.fanotes.famd.isoNow()) }

    /**
     * The second file cannot move, so the first goes back: nothing is marked, and nothing is deleted anywhere. The sync in the
     * middle had sent the first one under its new name: that copy stays, as on the desktop.
     */
    @Test
    fun aRenameThatFailsTakesItsMarksBack() {
        val w = heft()
        val text = textOf(w.a, "Heft.md")
        var cycles = 0
        val store = w.a.moving(before = { if (it == 2) { w.a.sync.sync(); cycles += 1; throw java.io.IOException("Test: no room") } })
        assertTrue(runCatching { store.rename("Heft.md", "Neu") }.isFailure)
        assertEquals(1, cycles)
        assertEquals(emptyList<String>(), openMarks(w.a) + w.a.marks())
        w.exchange()
        for (device in listOf(w.a, w.b)) {
            assertEquals(listOf("Heft.famd", "Heft.md", "Neu.md"), device.files(), device.name)
            assertEquals(listOf(text, text), listOf("Heft.md", "Neu.md").map { textOf(device, it) }, device.name)
            assertEquals(1, device.strokes("Heft.md"), device.name)
        }
        assertEquals(listOf("Heft.famd", "Heft.md", "Neu.md"), w.account())
    }

    /** The desktop's case (check-sync-old-name.mjs): the other device's edit arrives in that moment, and the undo does not go over it. */
    @Test
    fun anEditThatArrivesWhileARenameFailsIsKept() {
        val w = heft()
        val edited = textOf(w.b, "Heft.md") + "\nAdded on B.\n"
        w.b.sync.put("Heft.md", edited)
        w.b.sync.sync()
        val store = w.a.moving(before = { if (it == 2) { w.a.sync.sync(); throw java.io.IOException("Test: no room") } })
        assertTrue(runCatching { store.rename("Heft.md", "Neu") }.isFailure)
        w.exchange()
        w.exchange()
        for (device in listOf(w.a, w.b)) {
            assertEquals(edited, textOf(device, "Heft.md"), device.name)
            assertEquals(1, device.strokes("Heft.md"), device.name)
        }
    }

    @Test
    fun anAppThatEndsBeforeTheMoveDeletesNothing() {
        val w = heft()
        w.a.changes.going(listOf("Heft.md", "Heft.famd"))
        assertEquals(listOf("Heft.famd", "Heft.md"), openMarks(w.a).sorted(), "written down before the first move")
        w.a.sync.restart()
        w.exchange()
        assertEquals(emptyList<String>(), openMarks(w.a) + w.a.marks())
        assertEquals(listOf("Heft.famd", "Heft.md"), w.account())
        // Nor does it wait for the day the file is missing for another reason.
        w.a.sync.vault.delete("Heft.md")
        w.a.sync.engine.notifyLocalChange()
        w.exchange()
        assertEquals(listOf("Heft.famd", "Heft.md"), w.a.files())
    }

    /** Heft and another note. The app ended in the middle of a rename of Heft, with its text [moved] already or not. */
    private fun endedInARename(moved: Boolean): World {
        val w = heft()
        w.a.sync.put("Other.md", "Another note.\n")
        w.share()
        w.a.changes.going(listOf("Heft.md", "Heft.famd"))
        openMarks(w.a)
        if (moved) for (name in listOf("Heft.md", "Heft.famd")) w.a.sync.vault.move(name, name.replace("Heft", "Neu"))
        w.a.sync.restart()
        return w
    }

    /** The folder is there and lists nothing, as a storage provider or an empty mount point does; nothing can be written in it. */
    private fun whileTheFolderIsAway(w: World, work: () -> Unit) {
        val folder = w.a.sync.vaultDir
        val aside = java.nio.file.Files.move(folder, folder.resolveSibling("vault-aside"))
        java.nio.file.Files.createDirectory(folder)
        assertTrue(folder.toFile().setWritable(false))
        work()
        folder.toFile().setWritable(true)
        folder.toFile().deleteRecursively()
        java.nio.file.Files.move(aside, folder)
    }

    /** An empty folder says nothing about what was announced: the marks wait, and nothing is deleted. */
    @Test
    fun aFolderThatIsAwayAfterAnEndedRenameDeletesNothing() {
        for (moved in listOf(false, true)) {
            val w = endedInARename(moved)
            whileTheFolderIsAway(w) {
                repeat(2) { runCatching { w.a.sync.sync() } }
                assertEquals(listOf("Heft.famd", "Heft.md", "Other.md"), w.account(), "moved=$moved: while it is away")
                assertEquals(listOf("Heft.famd", "Heft.md"), openMarks(w.a).sorted(), "moved=$moved: still open")
            }
            w.exchange()
            w.exchange()
            val expected = if (moved) listOf("Neu.famd", "Neu.md", "Other.md") else listOf("Heft.famd", "Heft.md", "Other.md")
            for ((where, files) in listOf("A" to w.a.files(), "B" to w.b.files(), "account" to w.account())) assertEquals(expected, files, "moved=$moved: $where")
            assertEquals(emptyList<String>(), openMarks(w.a) + w.a.marks(), "moved=$moved")
        }
    }

    /** The folder was really emptied (a file manager): everything comes back, also what the ended rename had announced. */
    @Test
    fun anEmptiedFolderAfterAnEndedRenameComesBackWhole() {
        val w = endedInARename(moved = false)
        for (name in w.a.files()) w.a.sync.vault.delete(name)
        w.exchange()
        w.exchange()
        val all = listOf("Heft.famd", "Heft.md", "Other.md")
        for ((where, files) in listOf("A" to w.a.files(), "B" to w.b.files(), "account" to w.account())) assertEquals(all, files, where)
        assertEquals(emptyList<String>(), openMarks(w.a) + w.a.marks())
    }

    /** Only a part of the folder is listed: what is missing besides the announced ones says that the look is not whole. */
    @Test
    fun aHalfListedFolderAfterAnEndedRenameDeletesNothing() {
        val w = endedInARename(moved = false)
        w.a.sync.put("New.md", "Written meanwhile.\n")
        for (name in listOf("Heft.famd", "Heft.md", "Other.md")) w.a.sync.vault.delete(name)
        w.exchange()
        w.exchange()
        val all = listOf("Heft.famd", "Heft.md", "New.md", "Other.md")
        for ((where, files) in listOf("A" to w.a.files(), "B" to w.b.files(), "account" to w.account())) assertEquals(all, files, where)
    }

    @Test
    fun anAppThatEndsAfterTheMoveLeavesNothingBehind() {
        val w = heft()
        w.a.changes.going(listOf("Heft.md", "Heft.famd"))
        w.a.told()
        for (ending in listOf("md", "famd")) w.a.sync.vault.move("Heft.$ending", "Neu.$ending")
        w.a.sync.restart()
        w.exchange()
        assertEquals(listOf("Neu.famd", "Neu.md"), w.a.files())
        assertEquals(listOf("Neu.famd", "Neu.md"), w.account())
    }

    /** A file was missing and is being brought back when the user renames its folder: it must not appear under the old name. */
    @Test
    fun aFolderRenamedWhileAFileInItIsBroughtBackStaysAway() {
        val w = blatt(folder = "Fach")
        w.a.sync.vault.delete("Fach/Blatt.famd")
        var renamed = false
        w.a.sync.duringDownload = { w.a.rename("Fach", "Kurs"); renamed = true }
        w.a.sync.sync()
        assertTrue(renamed, "the rename came during the download")
        assertEquals(listOf("Kurs/Blatt.pdf"), w.a.files())
        w.exchange()
        assertEquals(listOf("Kurs/Blatt.pdf"), w.a.files())
    }

    // ── The date tells one note from another, and one note can have two ──

    private val early = "2026-11-01T08:00:00.000Z"
    private val late = "2026-12-01T08:00:00.000Z"
    private val lines = "eins\n\nzwei\n\ndrei\n\nvier\n\nfuenf\n"

    private fun created(device: Device, path: String) = fanoteCreated(device.sync.bytes(path)!!)
    private fun text(device: Device, path: String) = ch.fasrv.fanotes.fanote.openFanote(device.sync.bytes(path)!!).readText(ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD)
    /** An edit as the editor makes it: the archive keeps its date. */
    private fun edit(device: Device, path: String, from: String, to: String) = device.sync.put(path, archive(text(device, path)!!.replace(from, to), created(device, path)!!))
    private fun copies(device: Device) = device.files().filter { parseConflictCopyName(it) != null }

    /** What the installed version wrote down: no date of the file here. */
    private fun asInstalled(device: Device) = device.sync.restart { state -> state.replace(Regex(",?\"created\":\"[^\"]*\"")) { "" } }

    /** One loose note, converted on both devices before either knew of the other's archive. */
    private fun convertedTwice(a: String, b: String): World = World().also { w ->
        w.a.sync.convertAccount()
        w.a.sync.put("Heft.fanote", archive(lines, a))
        w.b.sync.put("Heft.fanote", archive(lines, b))
        w.exchange()
        assertEquals(listOf(a, b), listOf(created(w.a, "Heft.fanote"), created(w.b, "Heft.fanote")), "both files are left as they are")
        assertEquals(emptyList<String>(), copies(w.a) + copies(w.b))
    }

    private fun everyWay(check: (World) -> Unit) {
        for ((a, b) in listOf(late to early, early to late)) for (installed in listOf(false, true)) {
            val w = convertedTwice(a, b)
            if (installed) {
                asInstalled(w.a)
                asInstalled(w.b)
                w.exchange()
            }
            try { check(w) } catch (error: AssertionError) { throw AssertionError("dates $a / $b, installed record=$installed: ${error.message}", error) }
        }
    }

    private fun assertOneNote(w: World, text: String) {
        assertEquals(emptyList<String>(), copies(w.a) + copies(w.b), "no conflict copy")
        for (device in listOf(w.a, w.b, w.fresh())) assertEquals(text, text(device, "Heft.fanote"), device.name)
    }

    @Test
    fun aNoteConvertedTwiceAndEditedOnOneSideStaysOne() = everyWay { w ->
        edit(w.b, "Heft.fanote", "eins", "eins B")
        w.b.sync.sync()
        w.exchange()
        edit(w.a, "Heft.fanote", "fuenf", "fuenf A")
        w.exchange()
        assertOneNote(w, lines.replace("eins", "eins B").replace("fuenf", "fuenf A"))
    }

    /** The account keeps the date both know, the file here keeps its own, and that difference is no change to send. */
    @Test
    fun aNoteConvertedTwiceIsSentWithTheCommonDateAndOnlyOnce() = everyWay { w ->
        val common = created(w.fresh(), "Heft.fanote")
        val (other, its) = listOf(w.a, w.b).map { it to created(it, "Heft.fanote") }.single { it.second != common }
        val sent = other.sync.uploads.get()
        edit(other, "Heft.fanote", "eins", "eins neu")
        val local = other.sync.bytes("Heft.fanote")!!
        other.sync.sync()
        assertEquals(sent + 1, other.sync.uploads.get())
        w.exchange()
        assertEquals(common, created(w.fresh(), "Heft.fanote"), "the account's date")
        assertEquals(its, created(other, "Heft.fanote"), "the date here")
        assertTrue(local.contentEquals(other.sync.bytes("Heft.fanote")!!), "the file here is not written")
        val before = listOf(w.a, w.b).map { it.sync.uploads.get() to it.sync.downloads.get() }
        repeat(2) { w.exchange() }
        assertEquals(before, listOf(w.a, w.b).map { it.sync.uploads.get() to it.sync.downloads.get() }, "nothing goes to and fro")
    }

    @Test
    fun aNoteConvertedTwiceAndEditedOnBothSidesIsMerged() = everyWay { w ->
        for ((round, first) in listOf(w.a to w.b, w.b to w.a).withIndex()) {
            edit(w.a, "Heft.fanote", if (round == 0) "eins" else "zwei", "A$round")
            edit(w.b, "Heft.fanote", if (round == 0) "fuenf" else "vier", "B$round")
            first.first.sync.sync()
            first.second.sync.sync()
            w.exchange()
        }
        assertOneNote(w, "A0\n\nA1\n\ndrei\n\nB1\n\nB0\n")
    }

    @Test
    fun aNoteConvertedTwiceAndDeletedOnOneSideStaysDeleted() {
        for (byA in listOf(true, false)) everyWay { w ->
            (if (byA) w.a else w.b).trash("Heft.fanote")
            w.exchange()
            w.exchange()
            assertEquals(emptyList<String>(), w.a.files() + w.b.files(), "deleted by ${if (byA) "A" else "B"}")
            assertEquals(emptyList<String>(), w.account())
        }
    }

    /** With the record of the installed version the first thing the new one hears of can be the deletion. */
    @Test
    fun aDeletionThatComesFirstAfterTheUpdateHolds() {
        for ((a, b) in listOf(late to early, early to late)) {
            val w = convertedTwice(a, b)
            asInstalled(w.b)
            w.a.trash("Heft.fanote")
            w.exchange()
            w.exchange()
            assertEquals(emptyList<String>(), w.a.files() + w.b.files())
        }
    }

    /**
     * Two notes of a template with other dates. Their files get other times: the archives have the same size, and written within one
     * millisecond a swap by another program would not show in size and time, which is all the scan compares.
     */
    private fun twoOfATemplate(w: World) {
        w.a.sync.put("Heft.fanote", archive(lines, late))
        w.a.sync.put("Alt.fanote", archive(lines, early))
        val now = System.currentTimeMillis()
        for ((name, time) in listOf("Heft.fanote" to now - 60_000, "Alt.fanote" to now - 30_000)) {
            check(java.io.File(w.a.sync.vaultDir.toFile(), name).setLastModified(time)) { name }
        }
    }

    /**
     * An older note of the same template gets the name: with the app's own rename (a mark), or by another program (none). The other
     * device's edit of the note that was there is not merged into it, and its deletion does not take it.
     */
    private fun olderNoteUnderTheName(marked: Boolean, there: (World) -> Unit): World {
        val w = World()
        w.a.sync.convertAccount()
        twoOfATemplate(w)
        w.share()
        there(w)
        w.b.sync.sync()
        if (marked) {
            w.a.rename("Heft.fanote", "Weg")
            w.a.rename("Alt.fanote", "Heft")
        } else {
            w.a.sync.vault.move("Heft.fanote", "Weg.fanote")
            w.a.sync.vault.move("Alt.fanote", "Heft.fanote")
            w.a.sync.engine.notifyLocalChange()
        }
        w.exchange()
        w.exchange()
        return w
    }

    @Test
    fun anOlderNoteOfTheSameTemplateIsNotDeletedForTheOther() {
        for (marked in listOf(true, false)) {
            val w = olderNoteUnderTheName(marked) { it.b.trash("Heft.fanote") }
            for (device in listOf(w.a, w.b, w.fresh())) assertEquals(early, created(device, "Heft.fanote"), "marked=$marked on ${device.name}")
        }
    }

    /**
     * The other device edits the note that was there only after this one has synced. The older note went up although it holds the
     * same, so the edit meets another note and does not get into it.
     */
    @Test
    fun anEditOfTheOldNoteAfterwardsDoesNotReachAnOlderOneOfTheSameTemplate() {
        for (marked in listOf(true, false)) {
            val w = World()
            w.a.sync.convertAccount()
            twoOfATemplate(w)
            w.share()
            if (marked) {
                w.a.rename("Heft.fanote", "Weg")
                w.a.rename("Alt.fanote", "Heft")
            } else {
                w.a.sync.vault.move("Heft.fanote", "Weg.fanote")
                w.a.sync.vault.move("Alt.fanote", "Heft.fanote")
                w.a.sync.engine.notifyLocalChange()
            }
            w.a.sync.sync()
            assertEquals(early, created(w.fresh(), "Heft.fanote"), "marked=$marked: the account has the date of the note")
            edit(w.b, "Heft.fanote", "eins", "eins B")
            w.b.sync.sync()
            w.exchange()
            w.exchange()
            assertEquals(early to lines, created(w.a, "Heft.fanote") to text(w.a, "Heft.fanote"), "marked=$marked")
            for (device in listOf(w.a, w.b)) {
                assertEquals(1, device.files().count { it.endsWith(".fanote") && text(device, it)!!.contains("eins B") }, "marked=$marked: the edit is kept once on ${device.name}: ${device.files()}")
            }
        }
    }

    @Test
    fun anOlderNoteOfTheSameTemplateIsNotMergedWithTheOther() {
        for (marked in listOf(true, false)) {
            val w = olderNoteUnderTheName(marked) { edit(it.b, "Heft.fanote", "eins", "eins B") }
            for (device in listOf(w.a, w.b, w.fresh())) {
                assertEquals(early to lines, created(device, "Heft.fanote") to text(device, "Heft.fanote"), "marked=$marked on ${device.name}")
                assertTrue(device.files().any { it.endsWith(".fanote") && text(device, it)!!.contains("eins B") }, "marked=$marked: the edit is kept on ${device.name}: ${device.files()}")
            }
        }
    }

    /**
     * Two notes of the same size whose files have the same time (written at once, or on a drive that keeps times in steps of two
     * seconds) change places by the app's own rename: the account gets what stands under each name now, also after a later edit.
     */
    @Test
    fun notesOfTheSameSizeAndTimeThatChangeNamesReachTheAccount() {
        val one = "eins\n\nMilch und Brot\n"
        for (date in listOf(early, late)) {
            val two = asBigAs(one, date)
            for (full in listOf(false, true)) for (editor in listOf("nobody", "a", "b")) {
                val told = "date=$date full=$full editor=$editor"
                val w = World()
                w.a.sync.convertAccount()
                w.a.sync.put("Heft.fanote", archive(one, late))
                w.a.sync.put("Alt.fanote", archive(two, date))
                sameTime(w.a, "Heft.fanote", "Alt.fanote")
                w.share()
                w.a.rename("Heft.fanote", "Weg")
                w.a.rename("Alt.fanote", "Heft")
                if (full) w.a.rename("Weg.fanote", "Alt")
                w.a.sync.sync()
                val other = if (full) "Alt.fanote" else "Weg.fanote"
                val account = w.fresh()
                assertEquals(two to one, text(account, "Heft.fanote") to text(account, other), "$told: the account")
                w.b.sync.sync()
                if (editor == "a") edit(w.a, "Heft.fanote", "eins", "eins neu")
                if (editor == "b") edit(w.b, "Heft.fanote", "eins", "eins neu")
                w.exchange()
                w.exchange()
                val expected = if (editor == "nobody") two else two.replace("eins", "eins neu")
                for (device in listOf(w.a, w.b, w.fresh())) {
                    assertEquals(setOf("Heft.fanote", other), device.files().filter { it.endsWith(".fanote") }.toSet(), "$told on ${device.name}")
                    assertEquals(expected to one, text(device, "Heft.fanote") to text(device, other), "$told on ${device.name}")
                }
            }
        }
    }

    private fun sameTime(device: Device, vararg names: String) {
        val time = System.currentTimeMillis() / 2000 * 2000 - 60_000
        for (name in names) check(java.io.File(device.sync.vaultDir.toFile(), name).setLastModified(time)) { name }
    }

    /** A text whose archive is as big as the one of [one]. */
    private fun asBigAs(one: String, date: String): String {
        val size = archive(one, late).size
        return (1..5000).map { "eins\n\nBrot und Milch $it\n" }.first { archive(it, date).size == size }
    }

    /** Whole files are read only where the user took a note away and something stands there again, and only until that is settled. */
    @Test
    fun aSyncReadsNoFileThatDidNotChange() {
        val w = World()
        w.a.sync.convertAccount()
        for (number in 1..30) w.a.sync.put("Fach/Notiz $number.fanote", archive("Notiz $number\n", late))
        val pdf = "%PDF-1.4\n".toByteArray() + ByteArray(3_000_000) { (it % 251).toByte() }
        for (name in listOf("Skript", "Blatt")) w.a.sync.put("$name.pdf", pdf + name.first().code.toByte())
        sameTime(w.a, "Skript.pdf", "Blatt.pdf")
        w.share()
        w.a.sync.sync()
        fun read(): List<String> { w.a.sync.reads.clear(); w.a.sync.sync(); return w.a.sync.reads.filter { !it.startsWith(".fanotes/") } }
        assertEquals(emptyList<String>(), read(), "nothing changed")
        w.a.rename("Fach/Notiz 1.fanote", "Umbenannt")
        val renamed = read()
        assertEquals(setOf("Fach/Umbenannt.fanote"), renamed.toSet(), "one note renamed: only that one")
        w.a.rename("Skript.pdf", "Weg")
        w.a.rename("Blatt.pdf", "Skript")
        val swapped = read()
        assertEquals(setOf("Weg.pdf", "Skript.pdf"), swapped.toSet(), "two PDFs changed names: only these")
        assertEquals(emptyList<String>(), read(), "settled: nothing is read any more")
    }

    /** The records of the version before hold no date: the first sync after an update sends nothing and makes no copy, also under an open mark. */
    @Test
    fun theFirstSyncAfterAnUpdateSendsNothing() {
        for (marked in listOf(false, true)) {
            val w = convertedTwice(late, early)
            w.a.sync.put("Zwei.fanote", archive("eins\n\nzwei\n", late))
            w.exchange()
            for (device in listOf(w.a, w.b)) {
                asInstalled(device)
                // Taken away and put back as it was, then the old version closed before a sync.
                if (marked) device.sync.engine.goneHere(listOf("Heft.fanote", "Zwei.fanote"))
                val sent = device.sync.uploads.get()
                device.sync.sync()
                device.sync.sync()
                assertEquals(sent, device.sync.uploads.get(), "marked=$marked: ${device.name} sends nothing")
            }
            w.exchange()
            assertEquals(emptyList<String>(), copies(w.a) + copies(w.b), "marked=$marked")
            for (device in listOf(w.a, w.b, w.fresh())) assertEquals(listOf("Heft.fanote", "Zwei.fanote"), device.files().filter { it.endsWith(".fanote") }.sorted(), "marked=$marked on ${device.name}")
        }
    }

    /** The two notes change names and both are edited as well, here ([elsewhere]: at the same time on the other device too): every text is kept. */
    @Test
    fun notesThatChangeNamesAndAreEditedKeepEveryText() {
        val one = "eins\n\nMilch und Brot\n"
        for (date in listOf(early, late)) for (elsewhere in listOf(false, true)) for (syncedBetween in listOf(false, true)) {
            val told = "date=$date elsewhere=$elsewhere syncedBetween=$syncedBetween"
            val two = asBigAs(one, date)
            val w = World()
            w.a.sync.convertAccount()
            w.a.sync.put("Heft.fanote", archive(one, late))
            w.a.sync.put("Alt.fanote", archive(two, date))
            sameTime(w.a, "Heft.fanote", "Alt.fanote")
            w.share()
            w.a.rename("Heft.fanote", "Weg")
            w.a.rename("Alt.fanote", "Heft")
            w.a.rename("Weg.fanote", "Alt")
            if (syncedBetween) w.a.sync.sync()
            edit(w.a, "Heft.fanote", "eins", "eins A-zwei")
            edit(w.a, "Alt.fanote", "eins", "eins A-eins")
            if (elsewhere) {
                edit(w.b, "Heft.fanote", "eins", "eins B-eins")
                edit(w.b, "Alt.fanote", "eins", "eins B-zwei")
            }
            w.exchange()
            w.exchange()
            for (device in listOf(w.a, w.b, w.fresh())) {
                val texts = device.files().filter { it.endsWith(".fanote") }.associateWith { text(device, it)!! }
                for (word in listOf("A-eins", "A-zwei") + if (elsewhere) listOf("B-eins", "B-zwei") else emptyList()) assertTrue(texts.values.any { word in it }, "$told: $word is kept on ${device.name}: $texts")
                assertEquals(texts.keys.toList(), w.a.files().filter { it.endsWith(".fanote") }, "$told: the same notes on ${device.name}")
                if (!elsewhere) assertEquals(mapOf("Heft.fanote" to two.replace("eins", "eins A-zwei"), "Alt.fanote" to one.replace("eins", "eins A-eins")), texts.toSortedMap(compareByDescending { it }).toMap(), "$told on ${device.name}")
            }
        }
    }
}
