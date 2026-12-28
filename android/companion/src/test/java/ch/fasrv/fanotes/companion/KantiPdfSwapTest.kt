package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import java.io.File
import java.io.RandomAccessFile
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * Kanti+ cases for a loose PDF that is swapped, touched or renamed under its open editor. Handwriting never beside a PDF it
 * was not drawn on, no stroke lost, no copy without a reason. Two limits are named in [limits]. Rows go to `build/x2283-pdfswap.tsv`. Made-up data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class KantiPdfSwapTest {
    /** The apps a case opened end before the next one: hundreds of them would fill the memory of the whole suite. */
    private val apps = OpenedApps()

    @After fun letGo() = apps.release()

    private val fixture = ReaderFixture()
    private val own = "#220000"
    private val rows = File("build/x2283-pdfswap.tsv")
    private val red = ArrayList<String>()

    /** Before the first stroke is saved no `.famd` says which PDF it was: what then cannot be told apart, and how it ends. */
    private val limits = mapOf(
        // Nothing but reading the whole PDF before every save shows this.
        "small first-stroke hashed swap-same-size-same-time" to "INK-ON-OTHER-PDF Scan.pdf strokes=[3, 4, 5]",
        // Touched before its content was read: in doubt the work goes to a recovery copy, nothing is lost.
        "large first-stroke right-after-open touch" to "COPY-WITHOUT-REASON copies=0 recovery=1; MESSAGE FaNotes could not check whether this is still the same PDF.",
    )

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()
    private fun settle() = repeat(50) { idle(); Thread.sleep(10) }

    @Before fun app() {
        AppLanguage.install(fixture.app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(fixture.app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    /** A made-up PDF that says whose it is in its first bytes, padded with zeros to [size]. */
    private fun pdf(file: File, mark: String, size: Long) {
        file.parentFile.mkdirs()
        file.writeBytes("%PDF-1.7\n% $mark\n1 0 obj<<>>endobj\ntrailer<<>>\n".toByteArray())
        RandomAccessFile(file, "rw").use { if (size > it.length()) it.setLength(size) }
    }

    private fun markOf(file: File): String = file.inputStream().use { input ->
        val head = ByteArray(40); val n = input.read(head)
        Regex("% ([A-Z]+)").find(String(head, 0, maxOf(n, 0)))?.groupValues?.get(1) ?: "?"
    }

    private fun draw(editor: NoteEditorController, y: Double) {
        val session = editor.session!!
        session.beginStroke()
        for (i in 0..3) session.addSample(StrokePoint(0.2 + i * 0.02, y, i * 8.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = own), "2026-12-24T12:00:00.000Z")
        editor.inkChanged()
    }

    private class Case(val name: String, val size: Long, val drawBefore: Boolean, val waitHash: Boolean, val change: String)

    private fun run(index: Int, case: Case): Pair<String, String> {
        apps.release()
        fixture.vault.listFiles()?.forEach { if (it.name != ".fanotes") it.deleteRecursively() }
        val model = apps.add(fixture.model())
        model.graph.noteRecovery.list().forEach { model.graph.noteRecovery.delete(it) }
        val dir = "r$index"
        val scan = File(fixture.vault, "$dir/Scan.pdf")
        pdf(scan, "OWN", case.size)
        scan.setLastModified(System.currentTimeMillis() - 600_000)
        val opening = System.nanoTime()
        val editor = fixture.open(model, "$dir/Scan.pdf")
        val openMs = (System.nanoTime() - opening) / 1_000_000
        var strokes = 0
        // Which PDF was on screen for each stroke (by its height): after a conflict the page shows what is on disk then.
        val drawnOn = LinkedHashMap<Int, String>()
        val firstGeneration = editor.loadGeneration
        fun onScreen() = if (editor.loadGeneration == firstGeneration) "OWN" else markOf(File(fixture.vault, "$dir/Scan.pdf"))
        fun heights(found: List<ch.fasrv.fanotes.ink.InkStroke>) = found.filter { it.color == own }.map { Math.round(it.points.first().y * 10).toInt() }
        if (case.drawBefore) {
            drawnOn[1] = "OWN"
            draw(editor, 0.1); strokes++
            check(runBlocking { editor.save() }) { "first save: ${editor.error}" }
        }
        if (case.waitHash) {
            val until = System.currentTimeMillis() + 30_000
            while (editor.note?.pdf?.hash == null) { check(System.currentTimeMillis() < until) { "no hash" }; idle(); Thread.sleep(5) }
        }
        val hashedAtChange = editor.note?.pdf?.hash != null
        val time = scan.lastModified()
        val away = File(fixture.vault, "$dir/Weg.pdf")
        val famd = File(fixture.vault, "$dir/Scan.famd")
        fun move() {
            check(scan.renameTo(away))
            if (famd.exists()) check(famd.renameTo(File(fixture.vault, "$dir/Weg.famd")))
        }
        var otherThere = false
        when (case.change) {
            "swap-same-size" -> { move(); pdf(scan, "OTHER", case.size); scan.setLastModified(time + 60_000); otherThere = true }
            "swap-other-size" -> { move(); pdf(scan, "OTHER", case.size + 1_000); otherThere = true }
            "swap-same-size-same-time" -> { move(); pdf(scan, "OTHER", case.size); scan.setLastModified(time); otherThere = true }
            "touch" -> scan.setLastModified(time + 60_000)
            "rename-nothing-there" -> move()
            "rename-pdf-only" -> check(scan.renameTo(away))
            "delete" -> scan.delete()
            "none" -> {}
        }
        val saveTimes = ArrayList<Long>()
        val counts = ArrayList<String>()
        val errors = ArrayList<String>()
        fun files() = File(fixture.vault, dir).listFiles().orEmpty().map { it.name }.sorted()
        repeat(3) { round ->
            drawnOn[3 + round] = onScreen()
            draw(editor, 0.3 + round * 0.1); strokes++
            val t = System.nanoTime()
            val saved = runCatching { runBlocking { editor.save(urgent = true) } }.getOrElse { errors += it.javaClass.simpleName; false }
            saveTimes += (System.nanoTime() - t) / 1_000_000
            settle()
            editor.error?.let { errors += it.take(70) }
            counts += "s${round + 1}=$saved files=${files().size} recovery=${model.graph.noteRecovery.list().size}"
        }
        val closed = runCatching { runBlocking { editor.close() } }.getOrElse { false }
        settle()

        val problems = ArrayList<String>()
        val holding = ArrayList<String>()
        val seen = HashSet<Int>()
        for (file in File(fixture.vault, dir).listFiles().orEmpty().filter { it.extension == "pdf" }.sortedBy { it.name }) {
            val here = heights(model.graph.store.readNote("$dir/${file.name}").document.strokes)
            if (here.isEmpty()) continue
            seen += here
            holding += "${file.name.replace(Regex(" \\(.*\\)"), " (copy)")}:$here on ${markOf(file)}"
            val wrong = here.filter { drawnOn[it] != markOf(file) }
            if (wrong.isNotEmpty()) problems += "INK-ON-OTHER-PDF ${file.name.substringBefore(' ')} strokes=$wrong"
        }
        val kept = model.graph.noteRecovery.list().flatMap { copy -> heights(model.graph.noteRecovery.read(copy).document.strokes) }
        seen += kept
        val recovered = kept.size
        // Handwriting beside no PDF at all: not a note the app can show.
        val orphans = File(fixture.vault, dir).listFiles().orEmpty().filter { it.extension == "famd" && !File(it.parentFile, it.nameWithoutExtension + ".pdf").exists() }.map { it.name }
        val missing = drawnOn.keys - seen
        if (missing.isNotEmpty()) problems += if (orphans.isEmpty()) "STROKES-LOST $missing" else "NOT-VISIBLE $missing orphan=$orphans"
        val copies = files().filter { it.endsWith(".pdf") && it != "Scan.pdf" && it != "Weg.pdf" }.size
        if (copies > 1) problems += "COPIES $copies"
        val changed = case.change.startsWith("swap")
        if (!changed && case.change != "rename-nothing-there" && case.change != "rename-pdf-only" && case.change != "delete") {
            if (copies > 0 || model.graph.noteRecovery.list().isNotEmpty()) problems += "COPY-WITHOUT-REASON copies=$copies recovery=${model.graph.noteRecovery.list().size}"
            if (errors.isNotEmpty()) problems += "MESSAGE ${errors.first()}"
        }
        if (otherThere && markOf(scan) != "OTHER") problems += "OTHER-PDF-CHANGED"
        val detail = "drawnOn=$drawnOn reloads=${editor.loadGeneration - firstGeneration} hashed=$hashedAtChange closed=$closed strokes=$strokes holding=$holding recovery=$recovered open=${openMs}ms saves=$saveTimes $counts orphans=$orphans errors=${errors.distinct()} files=${files().map { it.replace(Regex(" \\(.*\\)"), " (copy)") }}"
        return (if (problems.isEmpty()) "OK" else problems.joinToString("; ")) to detail
    }

    @Test
    fun aLoosePdfChangedUnderItsOpenEditor() {
        rows.parentFile.mkdirs()
        rows.writeText("")
        val small = 4_000L
        val large = 50L * 1024 * 1024
        val cases = ArrayList<Case>()
        for (drawBefore in listOf(false, true)) {
            val d = if (drawBefore) "with-ink" else "first-stroke"
            for (change in listOf("swap-same-size", "swap-other-size", "swap-same-size-same-time", "touch", "rename-nothing-there", "rename-pdf-only", "delete", "none"))
                cases += Case("small $d hashed $change", small, drawBefore, true, change)
            for (change in listOf("swap-same-size", "swap-other-size", "touch", "rename-nothing-there"))
                cases += Case("large $d right-after-open $change", large, drawBefore, false, change)
            for (change in listOf("swap-same-size", "touch", "none")) cases += Case("large $d hashed $change", large, drawBefore, true, change)
        }
        cases.forEachIndexed { index, case ->
            val (verdict, detail) = runCatching { run(index, case) }.getOrElse { "SETUP ${it.javaClass.simpleName}: ${it.message?.take(160)}" to "" }
            rows.appendText("${case.name}\t$verdict\t$detail\n")
            if (verdict != "OK" && limits[case.name] != verdict) red += "${case.name}: $verdict"
        }
        assertEquals("${red.size} of ${cases.size}\n" + red.joinToString("\n"), 0, red.size)
    }
}
