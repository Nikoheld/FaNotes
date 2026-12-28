package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import java.io.File
import java.nio.file.Files
import java.nio.file.Path

/** A synthetic legacy vault with every note kind the conversion handles (temp dir, no real data). */
object FanoteTestVault {
    val generator = FanoteGenerator("FaNotes", "2026.12.3", "android")
    const val WORKSHEET_ID = "0f9a1c2e-1111-4222-8333-944455556666"
    val pdfBytes: ByteArray = ByteArray(64 * 1024) { (it * 31 % 251).toByte() }.also { "%PDF-1.7\n".toByteArray().copyInto(it) }

    fun build(): Path {
        val root = Files.createTempDirectory("fanote-vault")
        val store = NoteStore(DirectoryVault(root), deviceName = { "Test" })
        // Text note with ink (md + famd + ink asset).
        store.createInkNote("Bio", "Zelle")
        // Handwriting page alone (famd only).
        store.createInkNote("Bio", "Skizze")
        Files.delete(root.resolve("Bio/Skizze.md"))
        // Plain text note.
        Files.createDirectories(root.resolve("Chemie"))
        Files.writeString(root.resolve("Chemie/Säuren.md"), "# Säuren\n\npH < 7\n")
        // Legacy .markdown note.
        Files.writeString(root.resolve("Chemie/Basen.markdown"), "# Basen\n")
        // PDF note with ink and side pages.
        Files.write(root.resolve("Skript.pdf"), pdfBytes)
        drawOnPdf(store, "Skript.pdf")
        Files.createDirectories(root.resolve(".fanotes/pdf-side"))
        Files.copy(root.resolve("Skript.famd"), root.resolve(".fanotes/pdf-side/Skript.pdf.famd"))
        // A worksheet picture shown in a note.
        Files.createDirectories(root.resolve(".fanotes/worksheets"))
        Files.write(root.resolve(".fanotes/worksheets/$WORKSHEET_ID.png"), byteArrayOf(-119, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3))
        Files.writeString(root.resolve(".fanotes/worksheets/$WORKSHEET_ID.json"), """{"schemaVersion":1,"kind":"image","id":"$WORKSHEET_ID"}""")
        Files.writeString(root.resolve("Bio/Blatt.md"), "# Blatt\n\n<!-- fanotes-worksheet:$WORKSHEET_ID -->\n")
        // md + pdf with the same stem. The PDF was drawn on before the note was there, so its famd records the layout and
        // is the PDF's (11.3 step 9): the md is numbered.
        Files.write(root.resolve("Mix.pdf"), pdfBytes)
        drawOnPdf(store, "Mix.pdf")
        Files.writeString(root.resolve("Mix.md"), "# Mix Text\n")
        // An existing archive name: the legacy note is numbered.
        Files.writeString(root.resolve("Alt.md"), "# Alt\n")
        Files.write(root.resolve("Alt.fanote"), ch.fasrv.fanotes.vault.newMarkdownFanote("Alt", "schon da\n".toByteArray(), generator, "2026-01-01T00:00:00.000Z"))
        // App data notes (owner decision: converted too).
        Files.writeString(root.resolve("Hausaufgaben.md"), "# Hausaufgaben\n")
        Files.writeString(root.resolve("Kalender.md"), "# Kalender\n")
        // A story stays as it is.
        Files.createDirectories(root.resolve("Roman.story/scenes"))
        Files.writeString(root.resolve("Roman.story/story.json"), "{}")
        Files.writeString(root.resolve("Roman.story/scenes/a.md"), "Szene\n")
        // Fixed times: the conversion is then byte-for-byte reproducible.
        var time = 1_760_000_000_000L
        Files.walk(root).sorted().forEach { path ->
            if (Files.isRegularFile(path)) Files.setLastModifiedTime(path, java.nio.file.attribute.FileTime.fromMillis(time))
            time += 60_000
        }
        return root
    }

    private fun drawOnPdf(store: NoteStore, path: String) {
        val now = "2026-12-01T08:00:00.000Z"
        val note = store.readNote(path)
        val setup = preparePdfInkEdit(note.document, note.payload, List(2) { PdfRenderedPage(595.0, 842.0) })
        val session = InkSession(setup.document).apply { fixedSheet = true }
        session.beginStroke()
        session.addSample(StrokePoint(0.2, 0.2, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(0.25, 0.22, 9.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#c62f4a"), now)
        store.save(note, session.document, note.markdown, now, guardDisk = true)
    }

    /** Every regular file below [root] (relative path -> bytes), optionally without some prefixes. */
    fun snapshot(root: Path, skip: List<String> = emptyList()): Map<String, ByteArray> {
        val out = sortedMapOf<String, ByteArray>()
        Files.walk(root).filter { Files.isRegularFile(it) }.forEach { file ->
            val relative = root.relativize(file).toString().replace(File.separatorChar, '/')
            if (skip.none { relative.startsWith(it) }) out[relative] = Files.readAllBytes(file)
        }
        return out
    }

    fun copy(root: Path): Path {
        val target = Files.createTempDirectory("fanote-vault-copy")
        Files.walk(root).sorted().forEach { path ->
            val dest = target.resolve(root.relativize(path).toString())
            if (Files.isDirectory(path)) Files.createDirectories(dest)
            else Files.copy(path, dest, java.nio.file.StandardCopyOption.COPY_ATTRIBUTES)
        }
        return target
    }
}
