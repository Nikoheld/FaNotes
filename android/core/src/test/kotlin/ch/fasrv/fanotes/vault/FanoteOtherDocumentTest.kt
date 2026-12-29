package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Another document takes the name of a note while its conversion is cut off: the handwriting that still lies at its place is the
 * earlier note's and never goes into the new one (FANOTE_FORMAT.md 11.3). Made-up data only.
 */
class FanoteOtherDocumentTest {
    private class Killed : Error()

    private val now = "2026-12-28T08:00:00.000Z"
    private val drawn = "# Made-up text\n<!-- fanotes-ink:ink-n -->\n"
    private val otherText = "# Something else\nentirely new\n".encodeToByteArray()
    private val pdf = FanoteTestVault.pdfBytes
    private val otherPdf = pdf + "\n% another document\n".encodeToByteArray()
    private val side = ".fanotes/pdf-side/X.pdf.famd"

    private fun strokes(ids: Array<out String>) = ids.joinToString(",") {
        """{"id":"$it","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}"""
    }

    private fun famd(text: String, vararg ids: String): ByteArray {
        val payload = emptyFamdPayload(now)
        val layout = if (text.isEmpty()) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""
        payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"$layout,"strokes":[${strokes(ids)}]}""")
        return serializeFamd(text, payload).encodeToByteArray()
    }

    private fun sidePages(vararg ids: String): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","pdf":"X.pdf","updatedAt":"$now","ink":[{"page":1,"width":595,"height":842,"ink":{"version":1,"title":"t","paperStyle":"blank","sourceWidth":595,"sourceHeight":842,"createdAt":"$now","updatedAt":"$now","strokes":[${strokes(ids)}]}}]}""")
        return serializeFamd("", payload).encodeToByteArray()
    }

    private inner class V(files: Map<String, ByteArray>) {
        val root: Path = Files.createTempDirectory("other-document")
        val work = Files.createTempDirectory("other-document-work").toFile()
        val io = DirectoryVault(root)

        init { for ((path, bytes) in files) put(path, bytes) }

        fun put(path: String, bytes: ByteArray) {
            Files.createDirectories(root.resolve(path).parent)
            Files.write(root.resolve(path), bytes)
        }

        fun mig(vault: VaultIo = io) = FanoteMigration(vault, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0)

        /** False when the run ended before change [at]. */
        fun killedAt(at: Int): Boolean {
            var n = 0
            fun <T> done(result: T): T { if (++n == at) throw Killed(); return result }
            val dying = object : VaultIo by io {
                override fun write(path: String, bytes: ByteArray) = done(io.write(path, bytes))
                override fun delete(path: String) = done(io.delete(path))
                override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = done(io.createVerified(path, open, size, sha256))
                override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = done(io.writeVerified(path, open, size, sha256))
            }
            return try { mig(dying).run(); false } catch (_: Killed) { true }
        }

        private fun ids(bytes: ByteArray) = Regex("\"id\":\"([npd][0-9])\"").findAll(bytes.decodeToString()).map { it.groupValues[1] }.toSet()

        /** Path -> kind, main bytes and strokes of each file outside the backup. */
        fun held(): Map<String, Triple<FanoteKind?, ByteArray, Set<String>>> = io.walkFiles().map { it.path }.filter { !it.startsWith(FANOTE_LEGACY_BACKUP_DIR) }.mapNotNull { path ->
            if (path.endsWith(".fanote")) path to openVaultFanote(io, path)!!.use { a ->
                Triple(a.kind, a.read(if (a.kind == FanoteKind.PDF) ENTRY_DOCUMENT_PDF else if (ENTRY_NOTE_MD in a.names) ENTRY_NOTE_MD else "note.famd"), a.names.filter { it.endsWith("famd") }.flatMap { ids(a.read(it)) }.toSet())
            } else if (path.endsWith(".famd")) path to Triple(null, ByteArray(0), ids(io.read(path)!!)) else null
        }.toMap()

        fun drop() { root.toFile().deleteRecursively(); work.deleteRecursively() }
    }

    /** Killed at each change, then [other] lies at [main]: none of [old] is in the new document, and all of it is in the vault. */
    private fun sweep(files: Map<String, ByteArray>, main: String, other: ByteArray, old: Set<String>, afterArchive: Boolean = true) {
        var at = 1
        while (true) {
            val v = V(files)
            if (!v.killedAt(at)) { v.drop(); break }
            // Before the archive is written nothing says that the document there is not the note itself, edited.
            val begun = v.io.exists("X.fanote")
            if (begun || !afterArchive) {
                v.put(main, other)
                repeat(3) { v.mig().run() }
                val held = v.held()
                val said = "killed at $at: " + held.map { (path, it) -> "$path ${it.first} ${it.third}" }
                for ((path, it) in held) if (it.second.contentEquals(other)) assertTrue(it.third.none { id -> id in old }, "$path took it, $said")
                assertTrue(held.values.any { it.second.contentEquals(other) }, said)
                assertTrue(held.values.flatMap { it.third }.containsAll(old), "not in the vault, $said")
            }
            v.drop()
            at++
        }
        assertTrue(at > 6, "$at")
    }

    @Test
    fun anotherPdfAfterAKillTakesNoInkOfTheEarlierOne() =
        sweep(mapOf("X.pdf" to pdf, "X.famd" to famd("", "p1"), side to sidePages("d1")), "X.pdf", otherPdf, setOf("p1", "d1"))

    @Test
    fun anotherTextAfterAKillTakesNoInkOfTheEarlierOne() =
        sweep(mapOf("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "n1")), "X.md", otherText, setOf("n1"))

    /** A note given up in an earlier run, whose handwriting [files] was put back at its old place: the list says so. */
    private fun placed(main: String, mainBytes: ByteArray, files: Map<String, ByteArray>): Map<String, ByteArray> {
        val backup = "$FANOTE_LEGACY_BACKUP_DIR/run1"
        fun sha(bytes: ByteArray) = streamSha256(bytes.inputStream()).first
        val all = mapOf(main to mainBytes) + files
        val item = MigrationItem(
            legacy = LinkedHashMap(all.mapValues { sha(it.value) }), main = main, kind = if (main.endsWith(".pdf")) "pdf" else "markdown", target = "X.fanote",
            state = MigrationItemState.FAILED, moved = all.keys.toList(), error = "refused", fromBackup = files.keys.associateWith { "$backup/$it" }, back = files.keys.associateWith { it },
        )
        val list = MigrationJournal(id = "run1", startedAt = now, device = "T", items = listOf(item), finishedAt = now, famdLast = true).toJson().encodeToByteArray()
        return all + all.mapKeys { "$backup/${it.key}" } + (FANOTE_MIGRATION_JOURNAL to list)
    }

    private fun placedPdf() = placed("X.pdf", pdf, mapOf("X.famd" to famd("", "p1"), side to sidePages("d1")))
    private fun placedText() = placed("X.md", drawn.encodeToByteArray(), mapOf("X.famd" to famd(drawn, "n1")))

    @Test
    fun aRunCutOffAfterInkWasPutBackLeavesItOutOfAnotherPdf() = sweep(placedPdf(), "X.pdf", otherPdf, setOf("p1", "d1"), afterArchive = false)

    @Test
    fun aRunCutOffAfterInkWasPutBackLeavesItOutOfAnotherText() = sweep(placedText(), "X.md", otherText, setOf("n1"), afterArchive = false)

    /** The document that comes is of the other kind: the PDF is gone and a text has its name, or the reverse. */
    @Test
    fun aDocumentOfTheOtherKindTakesNoInkOfTheEarlierOne() {
        for (runBetween in listOf(false, true)) for (text in listOf(true, false)) {
            val v = V(if (text) placedPdf() else placedText())
            v.io.delete(if (text) "X.pdf" else "X.md")
            if (runBetween) v.mig().run()
            v.put(if (text) "X.md" else "X.pdf", if (text) otherText else otherPdf)
            repeat(3) { v.mig().run() }
            val said = "a text comes: $text, a run between: $runBetween: " + v.held().map { (path, it) -> "$path ${it.first} ${it.third}" }
            val new = v.held().values.filter { it.second.contentEquals(if (text) otherText else otherPdf) }
            assertEquals(listOf(emptySet()), new.map { it.third }, said)
            assertTrue(v.held().values.any { (if (text) "p1" else "n1") in it.third }, said)
            v.drop()
        }
    }

    /** A text that names the drawing is no other document: it takes its own ink. */
    @Test
    fun aTextThatNamesTheDrawingTakesItInPlaceOfThePdf() {
        val v = V(placed("X.pdf", pdf, mapOf("X.famd" to famd(drawn, "n1"))))
        v.io.delete("X.pdf")
        v.put("X.md", drawn.encodeToByteArray())
        repeat(3) { v.mig().run() }
        assertEquals(setOf("n1"), v.held().getValue("X.fanote").third)
        v.drop()
    }
}
