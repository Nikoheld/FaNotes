package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import java.io.File
import java.io.RandomAccessFile
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertEquals

/**
 * A loose PDF note saved after its PDF was swapped, touched or renamed, with the content hash read and not read. No
 * handwriting beside a PDF it was not drawn on, no stroke silently lost, no copy without a reason. Limits are named in [limits]. Made-up data only.
 */
class KantiOpenedPdfTest {
    private val own = "#220000"

    /** Before the first stroke is saved no `.famd` says which PDF it was: what then cannot be told apart, and how it ends. */
    private val limits = mapOf(
        // Nothing but reading the whole PDF before every save shows this.
        "hashed first-stroke swap-same-size-same-time" to "INK-ON-OTHER-PDF Scan.pdf",
        "unhashed first-stroke swap-same-size-same-time" to "INK-ON-OTHER-PDF Scan.pdf",
        // Touched before its content was read: in doubt nothing is written here, the editor keeps a recovery copy.
        "unhashed first-stroke touch" to "COPY-WITHOUT-REASON refused:IllegalStateException:FaNotes konnte nicht prüfen, ob das noch dasselbe PDF ist. copies=0",
    )

    private fun pdf(file: File, mark: String, size: Long) {
        file.parentFile.mkdirs()
        file.writeBytes("%PDF-1.7\n% $mark\n1 0 obj<<>>endobj\ntrailer<<>>\n".toByteArray())
        RandomAccessFile(file, "rw").use { if (size > it.length()) it.setLength(size) }
    }

    private fun markOf(file: File): String = Regex("% ([A-Z]+)").find(String(file.readBytes().copyOf(40)))?.groupValues?.get(1) ?: "?"

    private fun stroke(y: Double) = InkStroke(listOf(StrokePoint(0.2, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.25, y + 0.01, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, own)

    private fun run(hashed: Boolean, inked: Boolean, change: String): Pair<String, String> {
        val root = Files.createTempDirectory("kanti-pdf")
        val io = DirectoryVault(root)
        val store = NoteStore(io, deviceName = { "Tablet" })
        val scan = File(root.toFile(), "f/Scan.pdf")
        pdf(scan, "OWN", 4_000)
        scan.setLastModified(1_700_000_000_000)
        var note = store.readNote("f/Scan.pdf")
        var drawn = 0
        if (inked) {
            note = store.save(note, note.document.copy(strokes = note.document.strokes + stroke(0.1)), note.markdown, guardDisk = true)
            drawn++
            note = store.readNote("f/Scan.pdf")
        }
        if (hashed) note.pdf?.remember(io, note.path)
        val away = File(root.toFile(), "f/Weg.pdf")
        val famd = File(root.toFile(), "f/Scan.famd")
        fun move() {
            check(scan.renameTo(away))
            if (famd.exists()) check(famd.renameTo(File(root.toFile(), "f/Weg.famd")))
        }
        val time = scan.lastModified()
        when (change) {
            "swap-same-size" -> { move(); pdf(scan, "OTHER", 4_000); scan.setLastModified(time + 60_000) }
            "swap-other-size" -> { move(); pdf(scan, "OTHER", 5_000) }
            "swap-same-size-same-time" -> { move(); pdf(scan, "OTHER", 4_000); scan.setLastModified(time) }
            "swap-old-gone" -> { scan.delete(); famd.delete(); pdf(scan, "OTHER", 5_000) }
            "touch" -> scan.setLastModified(time + 60_000)
            "rename-nothing-there" -> move()
            "rename-pdf-only" -> check(scan.renameTo(away))
            "none" -> {}
        }
        val otherBefore = if (change.startsWith("swap")) scan.readBytes() else null
        val inkBesideOther = if (change.startsWith("swap")) famd.exists() else false
        drawn++
        var outcome = "saved"
        try {
            store.save(note, note.document.copy(strokes = note.document.strokes + stroke(0.5)), note.markdown, guardDisk = true)
        } catch (changed: NoteChangedOnDiskException) {
            outcome = "conflict"
        } catch (refused: Exception) {
            outcome = "refused:${refused.javaClass.simpleName}:${refused.message?.take(60)}"
        }
        val folder = File(root.toFile(), "f")
        val problems = ArrayList<String>()
        val holding = ArrayList<String>()
        var most = 0
        for (file in folder.listFiles().orEmpty().filter { it.extension == "pdf" }.sortedBy { it.name }) {
            val n = store.readNote("f/${file.name}").document.strokes.count { it.color == own }
            if (n > 0) {
                holding += "${file.name.replace(Regex(" \\(.*\\)"), " (copy)")}:$n on ${markOf(file)}"
                most = maxOf(most, n)
                if (markOf(file) != "OWN") problems += "INK-ON-OTHER-PDF ${file.name}"
            }
        }
        val orphans = folder.listFiles().orEmpty().filter { it.extension == "famd" && !File(it.parentFile, it.nameWithoutExtension + ".pdf").exists() }.map { it.name }
        if (outcome.startsWith("refused")) {
            // The editor keeps a recovery copy then (KantiPdfSwapTest); here only nothing may have been written.
            if (change.startsWith("swap") && !inkBesideOther && famd.exists()) problems += "REFUSED-BUT-FAMD-WRITTEN"
        } else if (most < drawn) problems += "ONLY-$most-OF-$drawn-VISIBLE orphans=$orphans"
        val copies = folder.listFiles().orEmpty().count { it.extension == "pdf" && it.name != "Scan.pdf" && it.name != "Weg.pdf" }
        if (change == "touch" || change == "none") {
            if (copies > 0 || outcome != "saved") problems += "COPY-WITHOUT-REASON $outcome copies=$copies"
        }
        if (otherBefore != null && !scan.readBytes().contentEquals(otherBefore)) problems += "OTHER-PDF-CHANGED"
        val detail = "$outcome holding=$holding copies=$copies orphans=$orphans files=${folder.listFiles().orEmpty().map { it.name.replace(Regex(" \\(.*\\)"), " (copy)") }.sorted()}"
        root.toFile().deleteRecursively()
        return (if (problems.isEmpty()) "OK" else problems.joinToString("; ")) to detail
    }

    @Test
    fun savingAfterThePdfChanged() {
        val out = File("build/x228-openedpdf.tsv").also { it.parentFile.mkdirs() }
        out.writeText("")
        val red = ArrayList<String>()
        var total = 0
        for (hashed in listOf(true, false)) for (inked in listOf(true, false))
            for (change in listOf("swap-same-size", "swap-other-size", "swap-same-size-same-time", "swap-old-gone", "touch", "rename-nothing-there", "rename-pdf-only", "none")) {
                val name = "${if (hashed) "hashed" else "unhashed"} ${if (inked) "with-ink" else "first-stroke"} $change"
                val (verdict, detail) = runCatching { run(hashed, inked, change) }.getOrElse { "SETUP ${it.javaClass.simpleName}: ${it.message?.take(160)}" to "" }
                out.appendText("$name\t$verdict\t$detail\n")
                total++
                if (verdict != "OK" && limits[name] != verdict) red += "$name: $verdict"
            }
        assertEquals(0, red.size, "${red.size} of $total\n" + red.joinToString("\n"))
    }
}
