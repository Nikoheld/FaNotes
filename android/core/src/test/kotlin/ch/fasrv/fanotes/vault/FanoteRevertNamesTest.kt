package ch.fasrv.fanotes.vault

import java.io.InputStream
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * "Convert back" with several notes of one name (by stem, by letters): every note comes back whole and with its own
 * handwriting, none over another, also after a kill at any step.
 */
class FanoteRevertNamesTest {
    private fun migration(io: VaultIo, work: Path) =
        FanoteMigration(io, work.toFile(), FanoteTestVault.generator, deviceName = { "Test" }, now = { 1_765_000_000_000L })

    private fun work() = Files.createTempDirectory("revert-work")

    /** A shared storage where letters do not count, as on Android: a name finds the file whatever its case. */
    private class Caseless(private val disk: DirectoryVault, private val root: Path) : VaultIo by disk {
        private fun at(path: String): String {
            var folder = root.toFile()
            return path.split('/').joinToString("/") { part ->
                val name = folder.list()?.firstOrNull { it == part } ?: folder.list()?.firstOrNull { it.equals(part, ignoreCase = true) } ?: part
                folder = java.io.File(folder, name)
                name
            }
        }

        override fun read(path: String) = disk.read(at(path))
        override fun write(path: String, bytes: ByteArray) = disk.write(at(path), bytes)
        override fun writeStream(path: String, input: InputStream, maxBytes: Long) = disk.writeStream(at(path), input, maxBytes)
        override fun writeVerified(path: String, open: () -> InputStream, size: Long, sha256: String) = disk.writeVerified(at(path), open, size, sha256)
        override fun createVerified(path: String, open: () -> InputStream, size: Long, sha256: String) = disk.createVerified(at(path), open, size, sha256)
        override fun delete(path: String) = disk.delete(at(path))
        override fun move(from: String, to: String) = disk.move(at(from), at(to))
        override fun exists(path: String) = disk.exists(at(path))
        override fun mtime(path: String) = disk.mtime(at(path))
        override fun size(path: String) = disk.size(at(path))
        override fun openInput(path: String) = disk.openInput(at(path))
        override fun openSource(path: String) = disk.openSource(at(path))
    }

    /** Stops the process before its [at]th change of a file. */
    private class Killing(private val base: VaultIo, private val at: Int) : VaultIo by base {
        var changes = 0
        private fun step() {
            if (++changes == at) throw MigrationKilled()
        }

        override fun write(path: String, bytes: ByteArray) { step(); base.write(path, bytes) }
        override fun writeStream(path: String, input: InputStream, maxBytes: Long): Long { step(); return base.writeStream(path, input, maxBytes) }
        override fun writeVerified(path: String, open: () -> InputStream, size: Long, sha256: String) { step(); base.writeVerified(path, open, size, sha256) }
        override fun createVerified(path: String, open: () -> InputStream, size: Long, sha256: String): Boolean { step(); return base.createVerified(path, open, size, sha256) }
        override fun delete(path: String) { step(); base.delete(path) }
        override fun move(from: String, to: String) { step(); base.move(from, to) }
    }

    private fun put(root: Path, path: String, text: String) {
        val file = root.resolve(path)
        Files.createDirectories(file.parent)
        Files.writeString(file, text)
    }

    /** A `.famd` whose text is [text], so that it belongs to the note that says the same. */
    private fun famd(mark: String, text: String): String {
        val payload = """{"schema":"fanotes-famd-v1","textFields":[{"id":"$mark","page":1,"x":0.5,"y":0.5,"width":0.3,"fontSize":16,"text":"$mark"}],"strokes":[]}"""
        val body = if (text.isEmpty()) "" else text.trimEnd() + "\n\n"
        return "$body<!-- fanotes-famd:v1 chars=${payload.length} -->\n$payload\n"
    }

    /** A text note and a PDF of one name, each with handwriting of its own. */
    private fun sameStem(markdown: String = "Skript.md", pdf: String = "Skript.pdf"): Path {
        val root = Files.createTempDirectory("revert-names")
        val text = "# Skript\nmeine Notiz\n"
        put(root, "S/$markdown", text)
        put(root, "S/${markdown.substringBeforeLast('.')}.famd", famd("NOTE-INK", text))
        put(root, "S/$pdf", "%PDF-1.7\n% the script\n")
        put(root, ".fanotes/pdf-side/S/$pdf.famd", famd("PDF-SIDE", ""))
        return root
    }

    private val internal = listOf(".fanotes/legacy-backup/", FANOTE_MIGRATION_JOURNAL, FANOTE_ALIASES_PATH)

    private fun files(root: Path) = FanoteTestVault.snapshot(root, internal).mapValues { it.value.decodeToString() }

    /** Every content of [before] is in the vault again, and each note's handwriting beside that note. */
    private fun assertAllBack(before: Map<String, String>, after: Map<String, String>, context: String = "") {
        for ((path, content) in before) {
            assertTrue(content in after.values, "$context: the content of $path is gone: ${after.keys}")
        }
        fun beside(famd: String, content: String) {
            val note = after.entries.firstOrNull { it.value == content } ?: error("$context: no note")
            val stem = note.key.substringBeforeLast('.')
            val ink = after.entries.firstOrNull { it.key.equals("$stem.famd", ignoreCase = true) }?.value
            assertEquals(famd, ink, "$context: the handwriting of ${note.key}: ${after.keys}")
        }
        before.entries.filter { it.key.endsWith(".md") }.forEach { (path, content) ->
            before[path.removeSuffix(".md") + ".famd"]?.let { beside(it, content) }
        }
        before.entries.filter { it.key.endsWith(".pdf") }.forEach { (path, content) ->
            val side = before[".fanotes/pdf-side/$path.famd"] ?: return@forEach
            val pdf = after.entries.firstOrNull { it.value == content } ?: error("$context: no PDF")
            assertEquals(side, after[".fanotes/pdf-side/${pdf.key}.famd"], "$context: the side pages of ${pdf.key}: ${after.keys}")
        }
    }

    private fun convertAndRevert(root: Path, io: VaultIo): RevertReport {
        val work = work()
        assertTrue(migration(io, work).run().finished)
        val report = migration(io, work).revert()
        assertEquals(emptyList(), report.failed)
        return report
    }

    @Test
    fun aTextNoteAndAPdfOfOneNameBothComeBack() {
        val root = sameStem()
        val before = files(root)
        convertAndRevert(root, DirectoryVault(root))
        assertEquals(before, files(root))
    }

    /** A note, converted; then another one of its name (or of the same letters), converted too. */
    private class Later(val root: Path, val io: VaultIo, val work: Path, val first: Map<String, String>, val second: Map<String, String>)

    private fun convertedOneAfterTheOther(second: String): Later {
        val root = Files.createTempDirectory("revert-names")
        val io = if (second == "plan.md") Caseless(DirectoryVault(root), root) else DirectoryVault(root)
        val work = work()
        fun loose() = files(root).filterKeys { it.startsWith("S/") && !it.endsWith(".fanote") }
        put(root, "S/Plan.md", "# Plan\nder erste\n")
        put(root, "S/Plan.famd", famd("FIRST", "# Plan\nder erste\n"))
        val one = loose()
        assertTrue(migration(io, work).run().finished)
        val text = if (second.endsWith(".pdf")) "" else "# Plan\nder zweite\n"
        put(root, "S/$second", text.ifEmpty { "%PDF-1.7\n% the second\n" })
        put(root, "S/${second.substringBeforeLast('.')}.famd", famd("SECOND", text))
        val two = loose()
        assertTrue(migration(io, work).run().finished)
        return Later(root, io, work, one, two)
    }

    private fun assertBothBack(made: Later, context: String) {
        val after = files(made.root)
        assertAllBack(made.first, after, context)
        assertAllBack(made.second, after, context)
        // Each of the two has its handwriting beside it, a PDF too.
        for (held in listOf(made.first, made.second)) {
            val content = held.entries.single { !it.key.endsWith(".famd") }.value
            val note = after.entries.firstOrNull { it.value == content } ?: error("$context: no note")
            val stem = note.key.substringBeforeLast('.')
            assertEquals(
                held.entries.single { it.key.endsWith(".famd") }.value,
                after.entries.firstOrNull { it.key.equals("$stem.famd", ignoreCase = true) }?.value,
                "$context: the handwriting of ${note.key}: ${after.keys}",
            )
        }
    }

    @Test
    fun aLaterNoteOfTheSameNameComesBackBesideTheFirstNeverOverIt() {
        for (second in listOf("Plan.md", "Plan.pdf", "plan.md")) {
            val made = convertedOneAfterTheOther(second)
            val report = migration(made.io, made.work).revert()
            assertEquals(emptyList(), report.failed, second)
            assertBothBack(made, second)
        }
    }

    @Test
    fun aKillWhileTwoNotesOfOneNameComeBackLosesNothing() {
        for (second in listOf("Plan.md", "plan.md")) {
            for (at in 1..60) {
                val made = convertedOneAfterTheOther(second)
                val first = runCatching { migration(Killing(made.io, at), made.work).revert() }
                first.exceptionOrNull()?.let { assertTrue(it is MigrationKilled, it.toString()) }
                val report = migration(made.io, made.work).revert()
                assertEquals(emptyList(), report.failed, "kill before change $at of $second")
                assertBothBack(made, "kill before change $at of $second")
                if (first.isSuccess) break
            }
        }
    }

    @Test
    fun handwritingThatBelongsToThePdfComesBackWithIt() {
        val root = sameStem()
        put(root, "S/Skript.famd", famd("ON-THE-PDF", ""))
        val before = files(root)
        convertAndRevert(root, DirectoryVault(root))
        assertEquals(before, files(root))
    }

    @Test
    fun twoTextNotesOfOneNameBothComeBack() {
        val root = Files.createTempDirectory("revert-names")
        put(root, "S/Plan.md", "# Plan\nder erste\n")
        put(root, "S/Plan.famd", famd("FIRST", "# Plan\nder erste\n"))
        put(root, "S/plan.markdown", "# Plan\nder zweite\n")
        val before = files(root)
        convertAndRevert(root, DirectoryVault(root))
        assertAllBack(before, files(root))
    }

    @Test
    fun namesThatDifferInLettersOnlyBothComeBackWhereLettersDoNotCount() {
        val root = sameStem("Skript.md", "skript.pdf")
        val before = files(root)
        convertAndRevert(root, Caseless(DirectoryVault(root), root))
        assertAllBack(before, files(root))
        assertEquals(before.getValue(".fanotes/pdf-side/S/skript.pdf.famd"), files(root).entries.single { it.key.startsWith(".fanotes/pdf-side/") }.value)
    }

    @Test
    fun namesThatDifferInLettersOnlyBothComeBackWhereLettersCount() {
        val root = sameStem("Skript.md", "skript.pdf")
        val before = files(root)
        convertAndRevert(root, DirectoryVault(root))
        assertAllBack(before, files(root))
    }

    @Test
    fun aNewerNoteUnderTheNameStaysAndTheOldOneComesBackBesideIt() {
        val root = sameStem()
        val before = files(root)
        val work = work()
        assertTrue(migration(DirectoryVault(root), work).run().finished)
        put(root, "S/Skript.md", "# Skript\nviel neuer\n")
        put(root, "S/Skript.famd", famd("NEWER", "# Skript\nviel neuer\n"))
        val report = migration(DirectoryVault(root), work).revert()
        assertEquals(emptyList(), report.failed)
        val after = files(root)
        assertEquals("# Skript\nviel neuer\n", after["S/Skript.md"])
        assertEquals(famd("NEWER", "# Skript\nviel neuer\n"), after["S/Skript.famd"])
        assertAllBack(before, after)
    }

    /** After a kill the files of one note are back already; those of another of the same letters must not send it on. */
    @Test
    fun aKillNeverBringsANoteBackTwice() {
        val first = "# N\nder erste\n"
        val third = "# N\nder dritte\n"
        // Which of the two was edited since decides which comes back first, and whether its archive is kept.
        for (edits in listOf(listOf("der erste"), listOf("der dritte"), listOf("der erste", "der dritte"))) {
            for (at in 1..60) {
                val context = "edited $edits, kill before change $at"
                val root = Files.createTempDirectory("revert-names")
                val io = DirectoryVault(root)
                val work = work()
                put(root, "S/A.md", first)
                put(root, "S/A.famd", famd("FIRST", first))
                put(root, "S/A.pdf", "%PDF-1.7\n% the script\n")
                put(root, "S/a.md", third)
                put(root, "S/a.famd", famd("THIRD", third))
                assertTrue(migration(io, work).run().finished)
                for (text in edits) {
                    val archive = io.walkFiles().map { it.path }.single { isFanotePath(it) && text in fanoteNoteText(io, it).orEmpty() }
                    val edited = mapOf("note.md" to "# N\n$text, neu\n".toByteArray())
                    io.write(archive, replaceFanoteEntries(io.read(archive)!!, edited, FanoteTestVault.generator, "2026-12-22T08:00:00.000Z")!!)
                }
                val killed = runCatching { migration(Killing(io, at), work).revert() }
                killed.exceptionOrNull()?.let { assertTrue(it is MigrationKilled, it.toString()) }
                assertEquals(emptyList(), migration(io, work).revert().failed, context)
                val after = files(root)
                for ((text, mark) in listOf("der erste" to "FIRST", "der dritte" to "THIRD")) {
                    val notes = after.entries.filter { !it.key.endsWith(".famd") && text in it.value }
                    assertEquals(1, notes.size, "$context: $text in ${after.keys}")
                    val ink = after[notes.single().key.substringBeforeLast('.') + ".famd"]
                    assertTrue(ink != null && mark in ink, "$context: the handwriting of $text in ${after.keys}")
                }
                if (killed.isSuccess) break
            }
        }
    }

    @Test
    fun aKillAtAnyStepLosesNothing() {
        for ((markdown, pdf) in listOf("Skript.md" to "Skript.pdf", "Skript.md" to "skript.pdf")) {
            for (at in 1..60) {
                val root = sameStem(markdown, pdf)
                val before = files(root)
                val io = Caseless(DirectoryVault(root), root)
                val work = work()
                assertTrue(migration(io, work).run().finished)
                val killing = Killing(io, at)
                val first = runCatching { migration(killing, work).revert() }
                first.exceptionOrNull()?.let { assertTrue(it is MigrationKilled, it.toString()) }
                val report = migration(io, work).revert()
                assertEquals(emptyList(), report.failed, "kill before change $at of $pdf")
                assertAllBack(before, files(root), "kill before change $at of $pdf")
                if (first.isSuccess) break
            }
        }
    }
}
