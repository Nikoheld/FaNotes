package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.parseNoteLinkMarks
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.sync.SyncConflict
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.OpenNote
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import java.time.Duration
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * A choice in the conflict review while the open note has unsaved text and something else unsaved on its page: a changed
 * or a new text box, a picture, a placed link, a stroke. One note afterwards has all of it, whichever version was chosen.
 * The same for what is done while the files change and until the chosen version is on screen.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ConflictKeepsPageTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var model: FaNotesViewModel

    private enum class Edit { BOX_CHANGED, BOX_NEW, BOX_AND_PEN, PICTURE, LINK, PEN }

    private fun settle(what: String, stepMs: Long = 20, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(stepMs))
            if (until()) return
            Thread.sleep(3)
        }
        assertTrue("timed out waiting for $what; message=${model.message.value}", until())
    }

    private fun opened() = model.openJob?.isCompleted != false

    private fun put(name: String, text: String) {
        graph.defaultRoot.mkdirs()
        val file = File(graph.defaultRoot, name)
        if (name.endsWith(".fanote")) file.writeBytes(newMarkdownFanote(name.removeSuffix(".fanote"), text.toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-11-02T08:00:00.000Z"))
        else file.writeText(text)
    }

    private fun open(name: String) {
        model.openPath(name)
        settle("$name open") { model.open.value?.path == name && opened() }
    }

    private fun box(id: String, text: String) = NoteTextField(id = id, page = 1, x = 0.2, y = 0.3, width = 0.4, text = text, fontSize = 16, updatedAt = 1L)

    private fun start(name: String) {
        if (round > 1) return
        graph.writeDesk(graph.readDesk() + mapOf("last-open" to name, "fanote-format" to "on"))
        model = FaNotesViewModel(ApplicationProvider.getApplicationContext())
        settle("the start") { model.startupFinished && opened() }
        vault = graph.vault
        store = graph.store
    }

    private fun draw() {
        model.session.beginStroke()
        for (i in 0..2) model.session.addSample(StrokePoint(0.3 + i * 0.01, 0.2, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        model.session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
        model.inkEdited()
    }

    private fun boxes(note: OpenNote) = parseNoteTextFields(note.payload.array("textFields")).map { it.text }

    private var round = 0
    private lateinit var vault: VaultIo
    private lateinit var store: NoteStore

    private fun resolved(ending: String, choice: String, edit: Edit): List<String> {
        round += 1
        val what = "$ending, $edit, choice $choice"
        val a = "A$round.$ending"
        val copy = "A$round (Konflikt).$ending"
        val other = "B$round.$ending"
        put(a, "# A\n")
        put(other, "# B\n")
        start(a)
        open(a)
        if (edit == Edit.BOX_CHANGED) {
            model.storePlacedTextField(box("alt", "vorher"))
            settle("$what: the box is saved") { !model.unsaved.value }
        }
        put(copy, "# A\n\nvom anderen Gerät\n")
        model.updateMarkdown(model.markdown.value.trimEnd() + "\n\nmeine Worte\n")
        when (edit) {
            Edit.BOX_CHANGED -> model.updateNoteTextFieldText("alt", "im Feld")
            Edit.BOX_NEW -> model.storePlacedTextField(box("neu", "im Feld"))
            Edit.BOX_AND_PEN -> { model.storePlacedTextField(box("neu", "im Feld")); draw() }
            Edit.PICTURE -> {
                val before = model.open.value!!.worksheets.size
                model.importBytes("Bild.png", byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4), pdf = false, mime = "image/png")
                settle("$what: the picture", 0) { model.open.value!!.worksheets.size > before && model.message.value.orEmpty().contains("liegt auf dem Blatt") }
            }
            Edit.LINK -> { model.placeNoteLink(1, 0.4, 0.3, "symbol-text"); settle("$what: the link", 0) { model.noteLinks.value.isNotEmpty() } }
            Edit.PEN -> draw()
        }
        val sheets = model.open.value!!.worksheets
        assertTrue("$what: the edit is not unsaved", model.unsaved.value)
        model.message.value = null
        model.resolveConflict(SyncConflict(a, copy, "2026-12-08T00:00:00Z"), choice)
        settle("$what: resolved", 0) { model.message.value?.startsWith("Konflikt") == true && opened() }
        settle("$what: saved") { !model.unsaved.value && opened() }
        open(other)
        repeat(20) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200)); Thread.sleep(3) }
        graph.fanoteWorkspace?.packAll()
        val names = graph.defaultRoot.list()!!.filter { it.startsWith("A$round") && it.endsWith(".$ending") }.sorted()
        // Read from the files alone, as another device gets them.
        val notes = names.associateWith { NoteStore(graph.vault).peekNote(it) }
        val seen = notes.map { (name, note) -> "$name[words=${"meine Worte" in note.markdown}, other=${"vom anderen Gerät" in note.markdown}, boxes=${boxes(note)}, strokes=${note.document.strokes.size}, sheets=${note.worksheets.size}, links=${parseNoteLinkMarks(note.payload).size}]" }
        fun has(note: OpenNote) = when (edit) {
            Edit.BOX_CHANGED, Edit.BOX_NEW -> boxes(note) == listOf("im Feld")
            Edit.BOX_AND_PEN -> boxes(note) == listOf("im Feld") && note.document.strokes.size == 1
            Edit.PICTURE -> sheets.isNotEmpty() && note.worksheets == sheets
            Edit.LINK -> parseNoteLinkMarks(note.payload).size == 1
            Edit.PEN -> note.document.strokes.size == 1
        }
        val wrong = ArrayList<String>()
        if (notes.values.none { "meine Worte" in it.markdown }) wrong += "the typed text is in no note"
        if (notes.values.none(::has)) wrong += "the edit on the page is in no note"
        else if (notes.values.none { "meine Worte" in it.markdown && has(it) }) wrong += "the typed text and the edit on the page are not in one note"
        if (names.count { "Konflikt" in it } > 1) wrong += "more than one copy"
        if (choice != "remote" && notes.values.none { "vom anderen Gerät" in it.markdown }) wrong += "the chosen version is gone"
        return wrong.map { "$what: $it; $seen" }
    }

    private fun all(ending: String, choices: List<String>) {
        val wrong = choices.flatMap { choice -> Edit.entries.flatMap { resolved(ending, choice, it) } }
        assertEquals("", wrong.joinToString("\n"))
    }

    @Test fun looseNoteOtherVersion() = all("md", listOf("remote"))
    @Test fun looseNoteThisVersion() = all("md", listOf("local"))
    @Test fun looseNoteBothVersions() = all("md", listOf("both"))
    @Test fun archiveOtherVersion() = all("fanote", listOf("remote"))
    @Test fun archiveThisVersion() = all("fanote", listOf("local"))

    private enum class Work { LETTER, STROKE, BOX_CHANGED, BOX_MOVED, BOX_NEW }

    /** Where the choice is held up: writing the user's copy, replacing the note, deleting the other version, reading the note again. */
    private enum class At { COPY, REPLACE, DELETE, READ }

    private class Held(private val inner: VaultIo, private val note: String, private val other: String, private val at: At) : VaultIo by inner {
        val reached = CountDownLatch(1)
        val go = CountDownLatch(1)
        @Volatile var deleted = false
        private fun stop(here: Boolean) {
            if (!here || go.count == 0L) return
            reached.countDown()
            go.await(60, TimeUnit.SECONDS)
        }
        override fun read(path: String): ByteArray? { stop(at == At.READ && deleted && path == note); return inner.read(path) }
        override fun write(path: String, bytes: ByteArray) {
            stop(at == At.COPY && "Konflikt" in path && path != other || at == At.REPLACE && path == note)
            inner.write(path, bytes)
        }
        override fun delete(path: String) { stop(at == At.DELETE && path == other); inner.delete(path); if (path == other) deleted = true }
    }

    private var held: Held? = null

    @After fun letGo() { held?.go?.countDown() }

    private fun drawIn(session: ch.fasrv.fanotes.ink.InkSession, y: Double) {
        session.beginStroke()
        for (i in 0..2) session.addSample(StrokePoint(0.3 + i * 0.01, y, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
    }

    /** [words]: the unsaved work before the choice is text, otherwise a stroke. */
    private fun meanwhile(ending: String, choice: String, words: Boolean, work: Work, at: At, split: Boolean): List<String> {
        round += 1
        val what = "$ending, choice $choice, ${if (words) "text" else "a stroke"} before, $work at $at${if (split) ", in the split" else ""}"
        val a = "C$round.$ending"
        val copy = "C$round (Konflikt).$ending"
        val other = "D$round.$ending"
        put(a, "# C\n")
        put(other, "# D\n")
        start(a)
        model.closeSplit()
        settle("$what: no split") { model.splitPath.value == null }
        open(a)
        model.storePlacedTextField(box("alt", "vorher"))
        settle("$what: the box is saved") { !model.unsaved.value }
        if (split) {
            open(other)
            model.loadSplit(a)
            settle("$what: the split") { model.splitPath.value == a && model.splitMarkdown.value.startsWith("# C") }
        }
        fun type(line: String) =
            if (split) model.updateSplitMarkdown(model.splitMarkdown.value.trimEnd() + "\n\n$line\n") else model.updateMarkdown(model.markdown.value.trimEnd() + "\n\n$line\n")
        fun pen(y: Double) = if (split) { drawIn(model.splitSession, y); model.splitChanged() } else { drawIn(model.session, y); model.inkEdited() }
        put(copy, "# C\n\nvom anderen Gerät\n")
        if (words) type("meine Worte") else pen(0.2)
        val gate = Held(vault, a, copy, at)
        held = gate
        graph.vault = gate
        if (at == At.READ && ending == "md") graph.store = NoteStore(gate, fanote = graph.fanoteWorkspace)
        model.message.value = null
        model.resolveConflict(SyncConflict(a, copy, "2026-12-08T00:00:00Z"), choice)
        settle("$what: held", 0) { gate.reached.count == 0L }
        when (work) {
            Work.LETTER -> type("später")
            Work.STROKE -> pen(0.6)
            Work.BOX_CHANGED -> model.updateNoteTextFieldText("alt", "nachher")
            Work.BOX_MOVED -> model.moveNoteTextField("alt", ch.fasrv.fanotes.desk.NoteLinkPoint(1, 0.5, 0.6), 1.4)
            Work.BOX_NEW -> model.storePlacedTextField(box("neu", "nachher"))
        }
        // Long enough for an autosave: it may not write into the file that is being replaced.
        repeat(60) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(50)); Thread.sleep(2) }
        gate.go.countDown()
        settle("$what: resolved", 0) { !File(graph.defaultRoot, copy).exists() && model.message.value != null && opened() }
        settle("$what: saved") { !model.unsaved.value && !model.splitUnsaved.value && opened() }
        repeat(20) { shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(200)); Thread.sleep(3) }
        graph.vault = vault
        graph.store = store
        val shown = if (split) model.splitMarkdown.value else model.markdown.value
        graph.fanoteWorkspace.packAll()
        val names = graph.defaultRoot.list()!!.filter { it.startsWith("C$round") && (it.startsWith("C$round.") || it.startsWith("C$round ")) && it.endsWith(".$ending") }.sorted()
        val notes = names.associateWith { NoteStore(graph.vault).peekNote(it) }
        fun fields(note: OpenNote) = parseNoteTextFields(note.payload.array("textFields"))
        fun before(note: OpenNote) = if (words) "meine Worte" in note.markdown else note.document.strokes.any { Math.round(it.points.first().y * 10) == 2L }
        fun after(note: OpenNote) = when (work) {
            Work.LETTER -> "später" in note.markdown
            Work.STROKE -> note.document.strokes.any { Math.round(it.points.first().y * 10) == 6L }
            Work.BOX_CHANGED -> fields(note).any { it.id == "alt" && it.text == "nachher" }
            Work.BOX_MOVED -> fields(note).any { it.id == "alt" && it.x == 0.5 }
            Work.BOX_NEW -> fields(note).map { it.text } == listOf("vorher", "nachher")
        }
        val wrong = ArrayList<String>()
        if (notes.values.none(::before)) wrong += "the work from before is in no note"
        if (notes.values.none(::after)) wrong += "the work done meanwhile is in no note"
        else if (notes.values.none { before(it) && after(it) && fields(it).any { box -> box.id == "alt" } }) wrong += "no note has all of it"
        val copies = names.count { "Konflikt" in it }
        if (copies > 1) wrong += "$copies copies"
        val file = notes[a]?.markdown.orEmpty()
        if (choice == "local" && "vom anderen Gerät" !in file) wrong += "the note is not the chosen version"
        fun plain(text: String) = text.replace(Regex("\\n*<!-- fanotes-ink:[^>]*-->"), "").trimEnd()
        if (plain(shown) != plain(file)) wrong += "the screen shows something else than the file"
        return wrong.map { "$what: $it" }
    }

    private fun meanwhile(ending: String, split: Boolean, words: Boolean) {
        val works = if (split) listOf(Work.LETTER, Work.STROKE) else Work.entries
        val wrong = listOf("remote", "local").flatMap { choice ->
            // The archive's own files are not read or copied through this vault: there only the change of the note is held.
            At.entries.filter { at ->
                when (at) {
                    At.COPY -> ending == "md" && words
                    At.REPLACE -> choice == "local"
                    At.DELETE -> true
                    At.READ -> ending == "md"
                }
            }.flatMap { at -> works.flatMap { meanwhile(ending, choice, words, it, at, split) } }
        }
        assertEquals("", wrong.joinToString("\n"))
    }

    @Test fun workMeanwhileAfterTextInALooseNote() = meanwhile("md", split = false, words = true)
    @Test fun workMeanwhileAfterAStrokeInALooseNote() = meanwhile("md", split = false, words = false)
    @Test fun workMeanwhileAfterTextInAnArchive() = meanwhile("fanote", split = false, words = true)
    @Test fun workMeanwhileAfterAStrokeInAnArchive() = meanwhile("fanote", split = false, words = false)
    @Test fun workMeanwhileAfterTextInTheSplit() = meanwhile("md", split = true, words = true)
    @Test fun workMeanwhileInAnArchiveInTheSplit() = meanwhile("fanote", split = true, words = true)

    /** The copy or the chosen version cannot be written: nothing has changed, and the work is still open and unsaved. */
    @Test
    fun aFailureLeavesTheFilesAndTheWork() {
        val wrong = ArrayList<String>()
        for ((ending, at) in listOf("md" to At.COPY, "md" to At.REPLACE, "fanote" to At.REPLACE)) for (split in listOf(false, true)) {
            round += 1
            val what = "$ending, $at fails${if (split) ", in the split" else ""}"
            val a = "F$round.$ending"
            val copy = "F$round (Konflikt).$ending"
            val other = "G$round.$ending"
            put(a, "# F\n")
            put(other, "# G\n")
            start(a)
            model.closeSplit()
            settle("$what: no split") { model.splitPath.value == null }
            open(if (split) other else a)
            if (split) { model.loadSplit(a); settle("$what: the split") { model.splitPath.value == a && model.splitMarkdown.value.startsWith("# F") } }
            put(copy, "# F\n\nvom anderen Gerät\n")
            val files = { graph.defaultRoot.list()!!.filter { it.startsWith("F$round") }.sorted() }
            val names = files()
            val bytes = names.associateWith { File(graph.defaultRoot, it).readBytes() }
            if (split) model.updateSplitMarkdown("# F\n\nmeine Worte\n") else model.updateMarkdown("# F\n\nmeine Worte\n")
            if (split) { drawIn(model.splitSession, 0.2); model.splitChanged() } else { drawIn(model.session, 0.2); model.inkEdited() }
            graph.vault = object : VaultIo by vault {
                override fun write(path: String, bytes: ByteArray) {
                    if (at == At.COPY && path.endsWith(".md") && "Konflikt" in path || at == At.REPLACE && path == a) throw java.io.IOException("The folder does not answer.")
                    vault.write(path, bytes)
                }
            }
            model.message.value = null
            model.resolveConflict(SyncConflict(a, copy, "2026-12-08T00:00:00Z"), "local")
            settle("$what: the message", 0) { model.message.value != null }
            if (model.message.value!!.startsWith("Konflikt gelöst")) wrong += "$what: it says ${model.message.value}"
            if (files() != names) wrong += "$what: the files are ${files()}"
            for ((name, before) in bytes) if (ending == "md" && !File(graph.defaultRoot, name).takeIf { it.exists() }?.readBytes().contentEquals(before)) wrong += "$what: $name has changed"
            if (!(if (split) model.splitUnsaved.value else model.unsaved.value)) wrong += "$what: the work counts as saved"
            graph.vault = vault
            settle("$what: saved") { !model.unsaved.value && !model.splitUnsaved.value }
            graph.fanoteWorkspace.packAll()
            val note = NoteStore(graph.vault).peekNote(a)
            if ("meine Worte" !in note.markdown || note.document.strokes.size != 1) wrong += "$what: the work is not in the note afterwards"
            if (files().count { "Konflikt" in it } != 1) wrong += "$what: afterwards the files are ${files()}"
        }
        assertEquals("", wrong.joinToString("\n"))
    }

    /** The conflict is over the ink file, which holds the strokes and the boxes: alone, or beside the open text. */
    @Test
    fun aConflictOverTheInkFile() {
        val wrong = ArrayList<String>()
        for (choice in listOf("remote", "local")) for (alone in listOf(false, true)) {
            round += 1
            val what = "the ink file${if (alone) " alone" else ""}, choice $choice"
            for (name in listOf("H$round", "H$round (Konflikt)")) {
                val theirs = "Konflikt" in name
                val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z","ink":{"schemaVersion":1,"title":"Handschrift","paperStyle":"lines","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":${if (theirs) 0.9 else 0.1},"t":1,"pressure":0.5},{"x":0.3,"y":0.1,"t":2,"pressure":0.5}]}]},"worksheets":[],"textFields":[]}"""
                if (!theirs && !alone) put("$name.md", "# H\n\n<!-- fanotes-ink:h$round -->\n")
                put("$name.famd", "# H\n\n<!-- fanotes-ink:h$round -->\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
            }
            val a = if (alone) "H$round.famd" else "H$round.md"
            put("I$round.md", "# I\n")
            start(a)
            open(a)
            drawIn(model.session, 0.2)
            model.inkEdited()
            model.storePlacedTextField(box("neu", "im Feld"))
            model.message.value = null
            model.resolveConflict(SyncConflict("H$round.famd", "H$round (Konflikt).famd", "2026-12-08T00:00:00Z"), choice)
            settle("$what: resolved", 0) { model.message.value?.startsWith("Konflikt gelöst") == true && opened() }
            settle("$what: saved") { !model.unsaved.value && opened() }
            open("I$round.md")
            val names = graph.defaultRoot.list()!!.filter { it.startsWith("H$round") }.sorted()
            val notes = names.filter { it.endsWith(".famd") }.associateWith { NoteStore(graph.vault).peekNote(if (File(graph.defaultRoot, it.removeSuffix(".famd") + ".md").exists()) it.removeSuffix(".famd") + ".md" else it) }
            fun ys(note: OpenNote) = note.document.strokes.map { Math.round(it.points.first().y * 10) }
            if (notes.values.none { 2L in ys(it) && boxes(it) == listOf("im Feld") }) wrong += "$what: the work is in no note; ${notes.mapValues { ys(it.value) }}"
            if (choice == "local" && notes["H$round.famd"]?.let(::ys) != listOf(9L)) wrong += "$what: the note is not the chosen version; ${notes.mapValues { ys(it.value) }}"
            if (notes.keys.count { "Konflikt" in it } != if (choice == "local") 1 else 0) wrong += "$what: $names"
        }
        assertEquals("", wrong.joinToString("\n"))
    }

    @Test
    fun aNoteThatIsNotOpen() {
        for (ending in listOf("md", "fanote")) for (choice in listOf("remote", "local")) {
            round += 1
            put("J$round.$ending", "# J\n")
            put("J$round (Konflikt).$ending", "# J\n\nvom anderen Gerät\n")
            put("K$round.$ending", "# K\n")
            start("K$round.$ending")
            open("K$round.$ending")
            model.updateMarkdown("# K\n\nmeine Worte\n")
            val chosen = File(graph.defaultRoot, if (choice == "local") "J$round (Konflikt).$ending" else "J$round.$ending").readBytes()
            model.message.value = null
            model.resolveConflict(SyncConflict("J$round.$ending", "J$round (Konflikt).$ending", "2026-12-08T00:00:00Z"), choice)
            settle("$ending, $choice: resolved", 0) { model.message.value != null }
            assertEquals("Konflikt gelöst.", model.message.value)
            assertEquals(listOf("J$round.$ending"), graph.defaultRoot.list()!!.filter { it.startsWith("J$round") })
            assertArrayEquals(chosen, File(graph.defaultRoot, "J$round.$ending").readBytes())
            assertEquals("K$round.$ending", model.open.value?.path)
            assertTrue("meine Worte" in model.markdown.value)
            settle("saved") { !model.unsaved.value }
        }
    }
}
