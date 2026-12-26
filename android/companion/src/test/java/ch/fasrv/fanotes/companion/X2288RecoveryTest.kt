package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.newPdfFanote
import java.io.File
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * #2288: a note is renamed or restored away while its editor holds unsaved work, another note takes the old name, the app
 * is killed and the recovery copy is opened from the list. The handwriting must come back on the pages of its own note, or
 * without a PDF and marked incomplete; never on another PDF. A copy that carries the note's mark (Kanti+ passes it) is held
 * to that in full; one without is held only to what the other note contradicts. Made-up data only.
 * Rows go to `build/x2288-recovery.tsv`.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class X2288RecoveryTest {
    private enum class By { RENAME, RESTORE }
    private enum class Kind { PDF, INK, TEXT, BOTH }
    private enum class Date(val created: String) { EARLIER("2026-12-01T08:00:00.000Z"), LATER("2026-12-20T08:00:00.000Z"), AFTER_COPY("2027-06-01T08:00:00.000Z") }
    private enum class State { CLEAN, PACKED, DIRTY }
    private enum class End { CLOSE, BACKGROUND }
    private data class Case(val by: By, val kind: Kind, val date: Date, val state: State, val otherInk: Boolean, val ownGone: Boolean)

    private val app get() = X2283.app
    private val createdA = "2026-12-10T08:00:00.000Z"
    private val recoveryDir get() = File(app.filesDir, "note-recovery")

    private fun pdf(mark: String) = "%PDF-1.7\n% $mark\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()

    private fun archive(kind: Kind, mine: Boolean, created: String): ByteArray = if (kind == Kind.PDF) {
        newPdfFanote("Zelle", pdf(if (mine) "A-PAGE" else "O-PAGE"), X2283.generator, created)
    } else {
        newMarkdownFanote("Zelle", (if (mine) "# Zelle\n\nVorlage\n" else "# Zelle\n\nO-TEXT der anderen Notiz\n").toByteArray(), X2283.generator, created)
    }

    private fun draw(editor: NoteEditorController, color: String, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.05, y + i * 0.004, i * 8.0, 0.4 + i * 0.1, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = color), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private fun box(editor: NoteEditorController, y: Double, text: String) {
        editor.placeTextField(0.3, y)
        val id = editor.selectedTextField ?: return
        editor.setTextFieldText(id, text)
        editor.selectTextField(null)
    }

    private fun edit(editor: NoteEditorController, kind: Kind, tag: String, color: String, y: Double) {
        if (kind != Kind.TEXT) draw(editor, color, y)
        if (kind == Kind.TEXT || kind == Kind.BOTH) editor.editText(editor.markdown + "\n$tag-TEXT\n")
        if (kind == Kind.BOTH || kind == Kind.PDF) box(editor, y + 0.05, "$tag-BOX\nsecond line")
    }

    private fun strokesDiffer(want: List<InkStroke>, have: List<InkStroke>): String? {
        if (want.size != have.size) return "${have.size} of ${want.size} strokes"
        want.zip(have).forEachIndexed { i, (a, b) ->
            if (a.color != b.color || abs(a.baseWidth - b.baseWidth) > 1e-6 || a.points.size != b.points.size) return "stroke $i differs (colour, width or points)"
            if (a.points.zip(b.points).any { (p, q) -> abs(p.x - q.x) > 0.02 || abs(p.y - q.y) > 0.02 || abs(p.pressure - q.pressure) > 0.01 }) return "stroke $i has other places"
        }
        return null
    }

    private fun boxesDiffer(want: List<NoteTextField>, have: List<NoteTextField>): String? {
        fun key(f: NoteTextField) = "${f.text}|${f.page}|${"%.4f".format(f.x)}|${"%.4f".format(f.y)}|${"%.4f".format(f.width)}|${f.fontSize}|${f.color}|${f.bold}"
        return if (want.map(::key).sorted() == have.map(::key).sorted()) null else "${have.size} of ${want.size} boxes or other content"
    }

    private fun prose(text: String) = text.replace(Regex("<!--\\s*fanotes-ink:[^>]*-->"), "").trim()

    private class Row(val problems: List<String>, val detail: String)

    private fun run(index: Int, case: Case, end: End): Row {
        recoveryDir.deleteRecursively()
        val (by, kind, date, state, otherInk, ownGone) = case
        val fixture = ReaderFixture(app)
        // A vault of this case's own: a note of an earlier case must never be found by date or PDF.
        fixture.vault.listFiles()?.forEach { it.deleteRecursively() }
        val folder = "v$index"
        val path = "$folder/Zelle.fanote"
        var model = fixture.model()
        var graph = model.graph
        var trashed: String? = null
        val other = archive(kind, false, date.created)
        fun drawOther(at: String) {
            val editor = fixture.open(model, at)
            draw(editor, "#0000ff", 0.75)
            check(X2283.await("save the other note") { editor.save() }) { "the other note was not saved: ${editor.error}" }
            check(X2283.await("close the other note") { editor.close() }) { "the other note did not close" }
            X2283.await("pack the other note") { graph.packFanotes() }
            model = fixture.model(); graph = model.graph
        }
        if (by == By.RESTORE) {
            fixture.writeBytes(path, other)
            if (otherInk) drawOther(path)
            trashed = graph.store.trashEntry(path, java.util.UUID.randomUUID().toString(), ch.fasrv.fanotes.famd.isoNow()).id
        } else {
            fixture.writeBytes("$folder/Alt.fanote", other)
            if (otherInk) drawOther("$folder/Alt.fanote")
        }
        // The other note's bytes as they are before it takes the name.
        var otherBytes: ByteArray? = if (by == By.RENAME) File(fixture.vault, "$folder/Alt.fanote").readBytes() else null
        fixture.writeBytes(path, archive(kind, true, createdA))
        val editor = fixture.open(model, path)
        check(!editor.loading && editor.session != null) { "the editor did not open: ${editor.error}" }
        if (state != State.CLEAN) {
            edit(editor, kind, "SAVED", "#110000", 0.15)
            check(X2283.await("save the first edit") { editor.save() }) { "the first edit was not saved: ${editor.error}" }
            if (state == State.PACKED) X2283.await("pack") { graph.fanoteWorkspace.pack(path) }
        }
        edit(editor, kind, "UNSAVED", "#220000", 0.35)
        X2283.await("move away") {
            graph.store.rename(path, "Weg")
            if (by == By.RENAME) graph.store.rename("$folder/Alt.fanote", "Zelle") else graph.store.restoreTrash(trashed!!)
        }
        if (otherBytes == null) otherBytes = File(fixture.vault, path).readBytes()
        check(File(fixture.vault, path).readBytes().contentEquals(otherBytes)) { "setup: the other note is not under the name" }

        val problems = ArrayList<String>()
        check(!X2283.await("first refused save") { editor.save() }) { "saved instead of refused" }
        edit(editor, kind, "LATE", "#330000", 0.55)
        if (end == End.CLOSE) {
            if (X2283.await("close") { editor.close() }) problems += "CLOSED-ALTHOUGH-NOT-SAVED"
        } else {
            editor.flush()
            val until = System.currentTimeMillis() + 10_000
            fun written() = editor.openRecoveryFile?.takeIf { it.isFile }?.readText().orEmpty().let { "#330000" in it || "LATE-TEXT" in it }
            while (!written() && System.currentTimeMillis() < until) { X2283.idle(); Thread.sleep(5) }
        }
        // A hash that is added behind the copy gets the time a user would take to kill the app.
        repeat(100) { X2283.idle(); Thread.sleep(5) }
        val strokes = editor.document!!.strokes.toList()
        val text = editor.markdown
        val boxes = editor.textFields.toList()
        val copy = graph.noteRecovery.list().singleOrNull() ?: return Row(problems + "RECOVERY-COPIES ${graph.noteRecovery.list().size}", "")
        val head = copy.file.readText().substringBefore("\"markdown\"")
        val marked = "\"noteCreated\"" in head
        val hash = Regex("\"pdfSha256\":\"([0-9a-f]{64})\"").find(head)?.groupValues?.get(1)
        if (marked && kind == Kind.PDF && hash == null) problems += "NO-PDF-HASH-IN-COPY"
        if (hash != null && hash != X2283.sha(pdf("A-PAGE"))) problems += "COPY-HAS-ANOTHER-PDFS-HASH"
        if (marked && createdA !in head) problems += "COPY-HAS-ANOTHER-DATE"
        val work = graph.noteRecovery.read(copy)
        strokesDiffer(strokes, work.document.strokes)?.let { problems += "COPY-INK $it" }
        if (work.markdown != text) problems += "COPY-TEXT"
        boxesDiffer(boxes, parseNoteTextFields(work.payload?.array("textFields")))?.let { problems += "COPY-BOXES $it" }

        // Killed, started again; in some cases the own note is deleted for good meanwhile.
        model = ReaderFixture(app).model()
        graph = model.graph
        X2283.await("start") { graph.fanoteWorkspace.recover(); graph.packFanotes() }
        if (ownGone) check(File(fixture.vault, "$folder/Weg.fanote").delete()) { "setup: no own note to delete" }
        fun files() = fixture.vault.walkTopDown().filter { it.isFile && (it.name.endsWith(".fanote") || it.name.endsWith(".md") || it.name.endsWith(".pdf")) }.map { it.relativeTo(fixture.vault).path }.toSet()
        val before = files()
        val list = model.recovery
        list.refresh()
        X2283.until("the list is read") { list.loaded }
        val item = list.items.firstOrNull { it.file == copy.file } ?: return Row(problems + "NOT-IN-THE-LIST", "")
        list.open(item)
        X2283.until("the copy was opened") { list.opening == null }
        repeat(20) { X2283.idle(); Thread.sleep(5) }
        val made = files() - before
        val said = list.problem?.second.orEmpty()
        var page = "-"
        var shownName = "-"
        // Exactly one new note; anything else the restore wrote is named.
        val notes = made.filter { it.endsWith(".fanote") && !it.substringAfterLast('/').startsWith(".") }
        if (made.size != 1) problems += "ALSO-WRITTEN ${made.sorted()}"
        if (notes.size != 1) {
            problems += "RESTORE-MADE ${notes.size} notes; says '${said.take(100)}'"
        } else {
            shownName = notes.single()
            val note = X2283.await("read the restored note") { graph.store.readNote(shownName) }
            strokesDiffer(strokes, note.document.strokes)?.let { problems += "RESTORED-INK $it" }
            if (kind != Kind.PDF && prose(note.markdown) != prose(text)) problems += "RESTORED-TEXT"
            boxesDiffer(boxes, parseNoteTextFields(note.payload.array("textFields")))?.let { problems += "RESTORED-BOXES $it" }
            if (kind == Kind.PDF) {
                page = openFanote(File(fixture.vault, shownName).readBytes()).use { opened ->
                    if ("document.pdf" !in opened.names) "NONE" else opened.read("document.pdf").decodeToString().let { if ("A-PAGE" in it) "A-PAGE" else if ("O-PAGE" in it) "O-PAGE" else "?" }
                }
                // Whether the other note contradicts a copy without a mark: made after the copy, or ink begun at another time.
                val contradicted = date == Date.AFTER_COPY || otherInk
                val incomplete = said.isNotEmpty()
                if (page == "NONE" && !incomplete) problems += "NO-PDF-AND-NOT-MARKED"
                when {
                    page == "O-PAGE" && (marked || contradicted) -> problems += "ON-ANOTHER-PDF"
                    page == "O-PAGE" -> problems += "ON-ANOTHER-PDF (copy without mark, nothing contradicts: the stated limit)"
                    page == "A-PAGE" && ownGone -> problems += "PDF-OF-A-DELETED-NOTE"
                    page == "A-PAGE" && incomplete -> problems += "SAID-INCOMPLETE-ALTHOUGH-WHOLE"
                    page == "NONE" && marked && !ownGone -> problems += "OWN-PDF-NOT-FOUND"
                }
            } else if (said.isNotEmpty()) {
                problems += "RESTORE-SAYS '${said.take(100)}'"
            }
        }
        if (!File(fixture.vault, path).readBytes().contentEquals(otherBytes)) problems += "OTHER-NOTE-CHANGED"
        val detail = "end=$end marked=$marked hash=${hash != null} strokes=${strokes.size} boxes=${boxes.size} page=$page said='${said.take(60)}'"
        return Row(problems, detail)
    }

    private fun cases(): List<Case> {
        val all = ArrayList<Case>()
        // The twelve cases of #2283 first, then the same with another note that contradicts, then without the own note.
        for (by in By.entries) for (date in listOf(Date.EARLIER, Date.LATER)) for (state in State.entries) all += Case(by, Kind.PDF, date, state, false, false)
        for (by in By.entries) for (state in State.entries) {
            all += Case(by, Kind.PDF, Date.AFTER_COPY, state, false, false)
            all += Case(by, Kind.PDF, Date.EARLIER, state, true, false)
            all += Case(by, Kind.PDF, Date.LATER, state, true, false)
        }
        for (date in listOf(Date.EARLIER, Date.LATER, Date.AFTER_COPY)) all += Case(By.RENAME, Kind.PDF, date, State.DIRTY, false, true)
        for (by in By.entries) for (kind in listOf(Kind.INK, Kind.TEXT, Kind.BOTH)) for (date in listOf(Date.EARLIER, Date.LATER)) {
            all += Case(by, kind, date, State.DIRTY, false, false)
        }
        return all
    }

    @Test
    fun theRecoveryCopyComesBackOnItsOwnPages() {
        X2283.setUp()
        val rows = StringBuilder()
        val red = ArrayList<String>()
        cases().forEachIndexed { index, case ->
            val name = "${case.by} ${case.kind} ${case.date} ${case.state}" + (if (case.otherInk) " OTHER-HAS-INK" else "") + (if (case.ownGone) " OWN-NOTE-DELETED" else "")
            val end = End.entries[(index / 2 + index) % 2]
            val row = runCatching { run(index, case, end) }.getOrElse { Row(listOf("SETUP ${it.javaClass.simpleName}: ${it.message?.take(200)}"), "") }
            rows.append("$name\t${if (row.problems.isEmpty()) "OK" else row.problems.joinToString("; ")}\t${row.detail}\n")
            File("build/x2288-recovery.tsv").also { it.parentFile.mkdirs() }.writeText(rows.toString())
            println("X2288ROW\t$name\t${if (row.problems.isEmpty()) "OK" else row.problems.joinToString("; ")}\t${row.detail}")
            if (row.problems.isNotEmpty()) red += "$name: ${row.problems}"
        }
        assertEquals(red.take(12).joinToString("\n"), 0, red.size)
    }
}
