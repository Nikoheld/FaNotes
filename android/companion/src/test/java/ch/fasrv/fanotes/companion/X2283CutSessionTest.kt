package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.newPdfFanote
import java.io.File
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A working copy whose session.json was cut at many places. The unpacked edit must be in exactly one place the user can
 * see (note, conflict copy or recovery copy), never twice, stay so over further starts, and not come back after the user
 * deleted the recovery copy. A copy without an edit gives nothing new, except one
 * recovery copy when the file has become another one: a cut-off session.json no longer says whether there was an edit, and
 * in doubt both are kept. Rows go to `build/x2283-cut.tsv`. Made-up data.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class X2283CutSessionTest {
    /** The apps a case opened end before the next one: hundreds of them would fill the memory of the whole suite. */
    private val apps = OpenedApps()

    @After fun letGo() = apps.release()

    private val generator = X2283.generator
    private val created = "2026-12-10T08:00:00.000Z"
    private val vault get() = File(X2283.app.filesDir, "vault")
    private val kept get() = File(X2283.app.filesDir, "note-recovery")
    private val sessions get() = File(X2283.app.noBackupFilesDir, "fanote-work")
    private val ink = "#220000"

    private enum class Kind { TEXT, INK, PDFINK }
    private enum class Elsewhere { NOTHING, SAME_NOTE, LATER_NOTE, EARLIER_NOTE }
    private val cuts = listOf("empty", "one", "zeros", "5", "15", "30", "50", "70", "85", "95", "minus2", "minus1")

    private fun pdf(mark: String) = "%PDF-1.7\n% $mark\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n".toByteArray()

    private fun archive(kind: Kind, theirs: Boolean, same: Boolean, at: String): ByteArray =
        if (kind == Kind.PDFINK) newPdfFanote("Zelle", pdf(if (theirs && !same) "OTHER" else "OWN"), generator, at)
        else newMarkdownFanote("Zelle", (if (!theirs) "# Zelle\n\nVorlage\n" else if (same) "# Zelle\n\nVorlage\nTHEIRS\n" else "# Zelle\n\nTHEIRS\n").toByteArray(), generator, at)

    private fun start(): CompanionGraph {
        val graph = apps.add(ReaderFixture(X2283.app).model()).graph
        X2283.await("start") { graph.fanoteWorkspace.recover(); graph.packDueFanotes() }
        return graph
    }

    private fun snapshot(): Map<String, String> = listOf("vault" to vault, "work" to sessions, "kept" to kept).flatMap { (label, root) ->
        root.walkTopDown().filter { it.isFile }.map { "$label/${it.relativeTo(root).path}" to X2283.sha(it.readBytes()) }.toList()
    }.toMap()

    private fun cut(meta: File, how: String) {
        val bytes = meta.readBytes()
        meta.writeBytes(
            when (how) {
                "empty" -> ByteArray(0)
                "one" -> bytes.copyOf(1)
                "zeros" -> ByteArray(bytes.size)
                "minus2" -> bytes.copyOf(bytes.size - 2)
                "minus1" -> bytes.copyOf(bytes.size - 1)
                else -> bytes.copyOf(bytes.size * how.toInt() / 100)
            },
        )
    }

    /** The text and strokes of an archive, read in a folder of its own: the app gets no working copy from the looking. */
    private fun readAside(bytes: ByteArray): Pair<String, List<InkStroke>> {
        val root = java.nio.file.Files.createTempDirectory("x2283-aside").toFile()
        val work = java.nio.file.Files.createTempDirectory("x2283-aside-work").toFile()
        try {
            File(root, "x.fanote").writeBytes(bytes)
            val io = ch.fasrv.fanotes.vault.DirectoryVault(root.toPath())
            val workspace = ch.fasrv.fanotes.vault.FanoteWorkspace(io, work, ch.fasrv.fanotes.vault.FanoteWorkspaceOptions(generator = generator))
            val note = ch.fasrv.fanotes.vault.NoteStore(io, fanote = workspace).readNote("x.fanote")
            return note.markdown to note.document.strokes
        } finally {
            root.deleteRecursively(); work.deleteRecursively()
        }
    }

    /** How often [mark] is held in each place the user can see. */
    private fun places(graph: CompanionGraph, folder: File, kind: Kind, mark: String): List<Pair<String, Int>> {
        // The two edits draw at their own height.
        val height = if (mark == "MINE-SAVED") 0.2 else 0.5
        fun count(markdown: String, strokes: List<InkStroke>) =
            if (kind == Kind.TEXT) markdown.split(mark).size - 1 else strokes.count { it.color.lowercase() == ink && kotlin.math.abs(it.points.first().y - height) < 0.05 }
        val notes = folder.walkTopDown().filter { it.isFile && it.name.endsWith(".fanote") }.map { file ->
            val held = readAside(file.readBytes())
            (if (file.name == "Zelle.fanote") "note" else "copy") to count(held.first, held.second)
        }.toList()
        val recovered = graph.noteRecovery.list().map { copy -> graph.noteRecovery.read(copy).let { "recovery" to count(it.markdown.orEmpty(), it.document.strokes) } }
        return (notes + recovered).filter { it.second > 0 }
    }

    private fun edit(graph: CompanionGraph, path: String, kind: Kind, mark: String) {
        val note = X2283.await("open") { graph.store.readNote(path) }
        val y = if (mark == "MINE-SAVED") 0.2 else 0.5
        val stroke = InkStroke(listOf(StrokePoint(0.2, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.25, y + 0.01, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, ink)
        X2283.await("save") {
            if (kind == Kind.TEXT) graph.store.save(note, note.document, note.markdown + "$mark\n", guardDisk = true)
            else graph.store.save(note, note.document.copy(strokes = note.document.strokes + stroke), note.markdown, guardDisk = true)
        }
    }

    private fun run(index: Int, kind: Kind, dirty: Boolean, elsewhere: Elsewhere, how: String, again: Boolean): Pair<String, String> {
        apps.release()
        vault.deleteRecursively(); sessions.deleteRecursively(); kept.deleteRecursively(); vault.mkdirs()
        val path = "r$index/Zelle.fanote"
        val file = File(vault, path).also { it.parentFile.mkdirs() }
        file.writeBytes(archive(kind, false, true, created))
        val graph = apps.add(ReaderFixture(X2283.app).model()).graph
        X2283.await("open") { graph.store.readNote(path) }
        if (dirty) edit(graph, path, kind, "MINE-SAVED")
        val other = when (elsewhere) {
            Elsewhere.NOTHING -> null
            Elsewhere.SAME_NOTE -> archive(kind, true, true, created)
            Elsewhere.LATER_NOTE -> archive(kind, true, false, "2026-12-20T08:00:00.000Z")
            Elsewhere.EARLIER_NOTE -> archive(kind, true, false, "2026-12-01T08:00:00.000Z")
        }
        if (other != null) file.writeBytes(other)
        cut(sessions.walkTopDown().single { it.name == "session.json" }, how)
        val untouched = file.readBytes()
        val folder = file.parentFile
        val problems = ArrayList<String>()

        var now = start()
        val first = places(now, folder, kind, "MINE-SAVED")
        val once = snapshot()
        now = start()
        snapshot().let { twice -> if (twice != once) problems += "SECOND-START-CHANGED " + (once.keys + twice.keys).filter { once[it] != twice[it] }.map { (if (it !in once) "+" else if (it !in twice) "-" else "~") + it.replace(Regex("[0-9a-f]{16,}"), "H").replace(Regex("-[0-9a-f]{8}-[0-9a-f-]{27}"), "") }.sorted().take(8) }
        // Then the user opens the note, as they would, and the app starts a third time.
        var shown = "ok"
        runCatching { X2283.await("open again") { now.store.readNote(path) } }.onFailure { shown = "cannot open: ${it.javaClass.simpleName}" }
        X2283.await("pack") { now.packFanotes() }
        now = start()
        val third = places(now, folder, kind, "MINE-SAVED")

        fun judge(label: String, found: List<Pair<String, Int>>) {
            if (dirty) {
                val total = found.sumOf { it.second }
                if (total == 0) {
                    val inWork = sessions.walkTopDown().any { it.isFile && it.name != "session.json" && it.extension in setOf("md", "famd") && ("MINE-SAVED" in it.readText() || ink in it.readText()) }
                    problems += "$label ${if (inWork) "ONLY-IN-WORK-FOLDER" else "LOST"}"
                }
                if (total > 1) problems += "$label TWICE $found"
            } else if (found.isNotEmpty()) problems += "$label MINE-FROM-NOWHERE $found"
        }
        judge("start1", first)
        judge("start3", third)
        val listed = now.noteRecovery.list()
        if (!dirty && listed.isNotEmpty()) {
            val copy = now.noteRecovery.read(listed.first())
            problems += "RECOVERY-COPY-WITHOUT-EDIT ${listed.size} text=${copy.markdown.orEmpty().trim().replace("\n", "/").take(40)} strokes=${copy.document.strokes.size}"
        }
        val noteCopies = folder.listFiles()!!.filter { it.name.endsWith(".fanote") && it.name != "Zelle.fanote" }
        if (!dirty && noteCopies.isNotEmpty()) problems += "NOTE-COPY-WITHOUT-EDIT ${noteCopies.size}"
        if (!dirty && !file.readBytes().contentEquals(untouched)) problems += "UNEDITED-NOTE-CHANGED"
        if ((elsewhere == Elsewhere.LATER_NOTE || elsewhere == Elsewhere.EARLIER_NOTE) && !file.readBytes().contentEquals(untouched)) problems += "OTHER-NOTE-CHANGED"

        if (again) {
            // A second working copy of the same note is cut off later: its work must be kept as well.
            runCatching { edit(now, path, kind, "MINE-SECOND") }.onFailure { problems += "second edit failed: ${it.javaClass.simpleName}" }
            val meta = sessions.listFiles().orEmpty().filter { "-kept-" !in it.name }.mapNotNull { File(it, "session.json").takeIf(File::isFile) }.filter { "\"dirty\":true" in it.readText().replace("\": ", "\":") }
            if (meta.size != 1) problems += "setup: ${meta.size} dirty copies" else {
                cut(meta.single(), how)
                now = start()
                val second = places(now, folder, kind, "MINE-SECOND")
                if (second.sumOf { it.second } != 1) problems += "second cut: MINE-SECOND in $second"
                val older = places(now, folder, kind, "MINE-SAVED")
                if (older.none { it.second == 1 }) problems += "second cut: MINE-SAVED gone $older"
            }
        }

        val before = now.noteRecovery.list().size
        for (copy in now.noteRecovery.list()) now.noteRecovery.delete(copy)
        now = start()
        now = start()
        val back = now.noteRecovery.list().size
        if (back != 0) problems += "DELETED-COPY-CAME-BACK $back"
        val detail = "first=$first third=$third recovery=$before open=$shown work=${sessions.listFiles()?.map { if ("-kept-" in it.name) "kept" else "live" }}"
        return (if (problems.isEmpty()) "OK" else problems.joinToString("; ")) to detail
    }

    @Test
    fun cutOffSessionFiles() {
        X2283.setUp()
        data class Case(val kind: Kind, val dirty: Boolean, val elsewhere: Elsewhere, val cut: String, val again: Boolean)
        val cases = ArrayList<Case>()
        for (how in cuts) for (dirty in listOf(true, false)) for (elsewhere in Elsewhere.entries) cases += Case(Kind.TEXT, dirty, elsewhere, how, false)
        for (kind in listOf(Kind.INK, Kind.PDFINK)) for (how in listOf("15", "50", "95")) for (dirty in listOf(true, false))
            for (elsewhere in listOf(Elsewhere.NOTHING, Elsewhere.LATER_NOTE)) cases += Case(kind, dirty, elsewhere, how, false)
        for (kind in Kind.entries) for (how in listOf("15", "50", "95")) cases += Case(kind, true, Elsewhere.NOTHING, how, true)
        val out = File("build/x2283-cut.tsv").also { it.parentFile.mkdirs() }
        out.writeText("")
        val red = ArrayList<String>()
        var kept = 0
        val oldContent = Regex("RECOVERY-COPY-WITHOUT-EDIT 1 text=\\S* ?\\S* strokes=0")
        cases.forEachIndexed { index, c ->
            val name = "${c.kind} ${if (c.dirty) "SAVED" else "NONE"} ${c.elsewhere} cut=${c.cut}${if (c.again) " again" else ""}"
            val (verdict, detail) = runCatching { run(index, c.kind, c.dirty, c.elsewhere, c.cut, c.again) }.getOrElse { "SETUP ${it.javaClass.simpleName}: ${it.message?.take(160)}" to "" }
            out.appendText("$name\t$verdict\t$detail\n")
            if (!c.dirty && c.elsewhere != Elsewhere.NOTHING && oldContent.matches(verdict)) kept++
            else if (verdict != "OK") red += "$name: $verdict"
        }
        assertEquals("recovery copies of the old content without an edit", 19, kept)
        assertEquals("${red.size} of ${cases.size}\n" + red.take(30).joinToString("\n"), 0, red.size)
    }
}
