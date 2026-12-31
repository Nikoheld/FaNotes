package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Whose `X.famd` is when the conversion finds texts and a PDF of one name (FANOTE_FORMAT.md 11.3, `companionOwnerOf` on the
 * desktop): the text it repeats, then the text whose ink line names its drawing, only then the PDF. Made-up data only.
 */
class FanoteInkLineOwnerTest {
    private class Killed : Error()

    private val now = "2026-12-28T08:00:00.000Z"
    private val pdf = FanoteTestVault.pdfBytes
    private val side = ".fanotes/pdf-side/X.pdf.famd"
    private fun line(id: String) = "<!-- fanotes-ink:$id -->\n"
    private val drawn = "# Made-up text\n" + line("ink-n")
    private val edited = drawn + "a line from another program\n"

    /** An `.famd` with one stroke for each of [strokes]. [id]: the drawing's own id in the payload. [layout]: drawn on the PDF (11.3 step 9). */
    private fun famd(text: String, vararg strokes: String, id: String? = null, onPdf: Boolean = false, layout: Boolean = false): ByteArray {
        val payload = emptyFamdPayload(now)
        val lines = strokes.joinToString(",") { """{"id":"$it","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}""" }
        payload.fields["ink"] = parseJson("""{${if (id == null) "" else "\"id\":\"$id\","}"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"${if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""},"strokes":[$lines]}""")
        if (onPdf) payload.fields["pdfFrame"] = parseJson("1")
        return serializeFamd(text, payload).encodeToByteArray()
    }

    private fun sidePages(stroke: String): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","pdf":"X.pdf","updatedAt":"$now","ink":[{"page":1,"width":595,"height":842,"ink":{"version":1,"title":"t","paperStyle":"blank","sourceWidth":595,"sourceHeight":842,"createdAt":"$now","updatedAt":"$now","strokes":[{"id":"$stroke","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}]}}]}""")
        return serializeFamd("", payload).encodeToByteArray()
    }

    private inner class Vault(vararg files: Pair<String, Any>) {
        val root: Path = Files.createTempDirectory("ink-line")
        val work = Files.createTempDirectory("ink-line-work").toFile()
        val io = DirectoryVault(root)
        init { for ((path, content) in files) put(path, content) }

        fun put(path: String, content: Any) {
            Files.createDirectories(root.resolve(path).parent)
            Files.write(root.resolve(path), content as? ByteArray ?: (content as String).encodeToByteArray())
        }
        fun run(vault: VaultIo = io, at: (MigrationItem) -> Unit = {}) =
            FanoteMigration(vault, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0, checkpoint = at).run()
        fun back() = FanoteMigration(io, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0).revert()

        /** Every note file outside the backup -> what kind it is and which strokes it has, each as often as it is there. */
        fun holds(): Map<String, String> = io.walkFiles().map { it.path }
            .filter { !it.startsWith(FANOTE_LEGACY_BACKUP_DIR) && it.substringAfterLast('.') in setOf("fanote", "famd", "md", "markdown", "pdf") }.sorted()
            .associateWith { path ->
                if (!path.endsWith(".fanote")) return@associateWith if (path.endsWith(".famd")) "loose " + strokes(io.read(path)!!) else "loose"
                openVaultFanote(io, path)!!.use { archive -> "${archive.kind?.id} " + archive.names.filter { it.endsWith("famd") }.sorted().joinToString("+") { strokes(archive.read(it)) } }.trim()
            }
        private fun strokes(famd: ByteArray) = Regex("\"id\":\"([npd][0-9])\"").findAll(famd.decodeToString()).map { it.groupValues[1] }.sorted().joinToString(",")

        fun files(): Map<String, Int> = io.walkFiles().associate { it.path to io.read(it.path)!!.contentHashCode() }
        fun expect(message: String, vararg notes: Pair<String, String>) {
            assertEquals(notes.toMap(), holds(), message)
            val before = files()
            assertTrue(run().finished, message)
            assertEquals(before.keys, files().keys, "$message: a second run changes nothing")
            assertEquals(before.filterKeys { "/." !in "/$it" }, files().filterKeys { "/." !in "/$it" }, "$message: a second run changes nothing")
            root.toFile().deleteRecursively()
            work.deleteRecursively()
        }
    }

    /** Converts [files] and says which of `.md`, `.markdown`, `.pdf` got the stroke of `X.famd`; "waits": 11.3 is unclear, and no file changed. */
    private fun ownerOf(message: String, vararg files: Pair<String, Any>): String {
        val v = Vault(*files)
        val before = v.files()
        val report = v.run()
        assertTrue(report.finished, message)
        if (v.io.exists("X.famd")) {
            assertEquals(before, v.files(), message)
            assertEquals(files.map { it.first }.filter { !it.endsWith(".famd") }.toSet(), report.failed.map { it.first }.toSet(), "$message: the run names what waits")
            v.root.toFile().deleteRecursively()
            return "waits"
        }
        val got = v.io.walkFiles().map { it.path }.filter { it.endsWith(".fanote") && !it.startsWith(".") }.mapNotNull { path ->
            openVaultFanote(v.io, path)!!.use { a -> if ("note.famd" !in a.names) null else if (a.kind?.id == "pdf") ".pdf" else a.manifest.legacyExtension ?: ".md" }
        }
        assertFalse(v.io.exists("X.famd"), message)
        assertEquals(1, got.size, "$message: one note has the drawing")
        assertEquals(1, v.holds().values.count { "n1" in it }, message)
        v.root.toFile().deleteRecursively()
        return got.single()
    }

    @Test
    fun theInkLineComesAfterTheMirrorAndBeforeThePdf() {
        val own = "one\n" + line("ink-n")
        val foreign = "one\n" + line("ink-other")
        val none = "one\n"
        // The .md, the .markdown, the text in the .famd (it names ink-n), and who gets it beside a PDF and without one.
        val rows = listOf(
            listOf(own, none, drawn, ".md", ".md"), listOf(none, own, drawn, ".markdown", ".markdown"), listOf(own, own, drawn, ".md", ".md"),
            listOf(none, none, drawn, "waits", ".md"), listOf(foreign, none, drawn, "waits", ".md"), listOf(none, foreign, drawn, "waits", ".md"),
            listOf(foreign, own, drawn, ".markdown", ".markdown"), listOf(own, foreign, drawn, ".md", ".md"),
            // The mirrored text wins, whichever of the two has the line.
            listOf(own, drawn, drawn, ".markdown", ".markdown"), listOf(drawn, own, drawn, ".md", ".md"),
            // A second line counts like the first.
            listOf(foreign + line("ink-n"), none, drawn, ".md", ".md"), listOf(none, foreign + line("ink-n"), drawn, ".markdown", ".markdown"),
        )
        for ((md, markdown, text, besidePdf, alone) in rows) {
            val message = "md=$md markdown=$markdown"
            val texts = arrayOf<Pair<String, Any>>("X.md" to md, "X.markdown" to markdown, "X.famd" to famd(text, "n1"))
            assertEquals(besidePdf, ownerOf(message, *texts, "X.pdf" to pdf), "$message, with a PDF")
            assertEquals(alone, ownerOf(message, *texts), "$message, without a PDF")
        }
    }

    @Test
    fun oneTextBesideThePdf() {
        for (ending in listOf(".md", ".markdown")) {
            fun owner(text: String, famd: ByteArray) = ownerOf("$ending $text", "X$ending" to text, "X.pdf" to pdf, "X.famd" to famd)
            assertEquals(ending, owner(edited, famd(drawn, "n1")))
            assertEquals(ending, owner(edited, famd("", "n1", id = "ink-n")), "the id stands in the payload only")
            assertEquals(ending, owner(line("ink-n"), famd("", "n1", id = "ink-n")), "nothing but the line")
            assertEquals("waits", owner("x\n" + line("ink-other"), famd(drawn, "n1", id = "ink-n")), "another id")
            assertEquals("waits", owner("something else\n", famd(drawn, "n1", id = "ink-n")), "no line")
            assertEquals("waits", owner("something else\n", famd("", "n1")), "no line and no text")
            // As everywhere in the apps, the line counts wherever it stands.
            assertEquals(ending, owner("Prose with <!-- fanotes-ink:ink-n --> in the middle.\n", famd(drawn, "n1")))
            assertEquals(ending, owner("```\n" + line("ink-n") + "```\n", famd(drawn, "n1")))
            assertEquals("waits", owner("The drawing is called fanotes-ink:ink-n here.\n", famd(drawn, "n1")), "no line, only its id")
        }
    }

    @Test
    fun aDrawingMadeOnAPdfThatTheTextNamesIsTheTexts() {
        val v = Vault("X.md" to edited, "X.famd" to famd(drawn, "n1", onPdf = true))
        assertTrue(v.run().finished)
        v.expect("no PDF is here", "X.fanote" to "markdown n1")
    }

    @Test
    fun whatCannotBeReadIsNotThePdfs() {
        for (unread in listOf("X.md", "X.markdown", "X.famd")) for (throws in listOf(false, true)) {
            val v = Vault("X.md" to "one\n", "X.markdown" to "two\n" + line("ink-n"), "X.pdf" to pdf, "X.famd" to famd(drawn, "n1"))
            if (unread == "X.md") { v.put("X.md", "one\n" + line("ink-n")); v.put("X.markdown", "two\n") }
            val before = v.holds()
            val silent = object : VaultIo by v.io {
                fun <T> no(path: String, real: () -> T?): T? = if (path != unread) real() else if (throws) throw java.io.IOException("no answer") else null
                override fun read(path: String) = no(path) { v.io.read(path) }
                override fun readHead(path: String, maxBytes: Int) = no(path) { v.io.readHead(path, maxBytes) }
                override fun openInput(path: String) = no(path) { v.io.openInput(path) }
            }
            val message = "$unread throws=$throws"
            val report = v.run(silent)
            assertEquals(before, v.holds(), "$message: all files of the name wait")
            assertTrue(report.failed.isNotEmpty(), "$message: the run says so")
            assertTrue(v.run().finished, message)
            val texts = if (unread == "X.md") arrayOf("X.fanote" to "markdown n1", "X (2).fanote" to "markdown") else arrayOf("X.fanote" to "markdown n1", "X (2).fanote" to "markdown")
            v.expect(message, *texts, "X (3).fanote" to "pdf")
        }
    }

    /** Nobody may write into a damaged file, so also one whose text names the note waits, byte for byte (11.3 step 2). */
    @Test
    fun aDamagedDrawingWaitsWithEveryByte() {
        val named = famd(drawn, "n1")
        val whole = famd("", "n1", id = "ink-n")
        val rows = listOf(
            "names the note" to named.copyOf(named.size - 40), "zeroed" to ByteArray(whole.size),
            "cut off before its id" to whole.copyOf(whole.decodeToString().indexOf("ink-n")), "cut off near its end" to whole.copyOf(whole.size - 40),
        )
        for ((how, damaged) in rows) for (besidePdf in listOf(true, false)) {
            val files = listOfNotNull<Pair<String, Any>>("X.md" to edited, if (besidePdf) "X.pdf" to pdf else null, "X.famd" to damaged)
            assertEquals("waits", ownerOf("$how, with a PDF: $besidePdf", *files.toTypedArray()))
        }
        // Without a text note there is no question, and the archive takes the bytes as they are.
        val v = Vault("X.pdf" to pdf, "X.famd" to whole.copyOf(whole.size - 40))
        assertTrue(v.run().finished)
        assertContentEquals(whole.copyOf(whole.size - 40), openVaultFanote(v.io, "X.fanote")!!.use { it.read("note.famd") })
        v.root.toFile().deleteRecursively()
    }

    @Test
    fun theDrawnNoteKeepsItsStrokesAndThePdfItsSidePages() {
        for (withSide in listOf(false, true)) {
            val v = Vault("X.md" to edited, "X.pdf" to pdf, "X.famd" to famd(drawn, "n1", "n2"))
            if (withSide) v.put(side, sidePages("d1"))
            assertTrue(v.run().finished)
            assertEquals(edited, openVaultFanote(v.io, "X.fanote")!!.use { it.read("note.md").decodeToString() })
            v.expect("side pages=$withSide", "X.fanote" to "markdown n1,n2", "X (2).fanote" to if (withSide) "pdf d1" else "pdf")
        }
    }

    private class Dying(private val inner: VaultIo, private val killAfter: Int) : VaultIo by inner {
        var changes = 0
        private fun <T> done(result: T): T { if (++changes == killAfter) throw Killed(); return result }
        override fun write(path: String, bytes: ByteArray) = done(inner.write(path, bytes))
        override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = done(inner.writeVerified(path, open, size, sha256))
        override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) = done(inner.createVerified(path, open, size, sha256))
        override fun delete(path: String) = done(inner.delete(path))
    }

    @Test
    fun aRunCutOffAnywhereGoesOnWithTheSameAnswer() {
        for (withSide in listOf(false, true)) {
            var kills = 0
            while (true) {
                val v = Vault("X.md" to edited, "X.pdf" to pdf, "X.famd" to famd(drawn, "n1"))
                if (withSide) v.put(side, sidePages("d1"))
                val killed = try { v.run(Dying(v.io, kills + 1)); false } catch (_: Killed) { true }
                if (!killed) break
                kills++
                assertTrue(v.run().finished, "killed after change $kills")
                v.expect("side pages=$withSide, killed after change $kills", "X.fanote" to "markdown n1", "X (2).fanote" to if (withSide) "pdf d1" else "pdf")
            }
            assertTrue(kills > 8, "$kills steps")
        }
    }

    /** The drawing gets a stroke after the kill: still the note's. */
    @Test
    fun aStrokeDrawnBetweenTheRunsStaysWithTheNote() {
        for (kill in 1..5) {
            val v = Vault("X.md" to edited, "X.pdf" to pdf, "X.famd" to famd(drawn, "n1"), side to sidePages("d1"))
            assertTrue(try { v.run(Dying(v.io, kill)); false } catch (_: Killed) { true })
            if (!v.io.exists("X.md") || !v.io.exists("X.famd")) continue
            v.put("X.famd", famd(drawn, "n1", "n2"))
            assertTrue(v.run().finished)
            v.expect("killed after change $kill", "X.fanote" to "markdown n1,n2", "X (2).fanote" to "pdf d1")
        }
    }

    /**
     * A list that gave the drawing to the PDF, and the text named it only later, no archive written yet. The file says it was made
     * on the PDF: against the text's claim nobody can tell whose it is (11.3 step 3), so nothing of the name is converted.
     */
    @Test
    fun aListThatGaveTheDrawingToThePdfIsNotFollowed() {
        val refusing = { v: Vault -> object : VaultIo by v.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return v.io.createVerified(path, open, size, sha256)
            }
        } }
        for (ending in listOf(".md", ".markdown")) {
            val v = Vault("X$ending" to "# Made-up text, no line\n", "X.pdf" to pdf, "X.famd" to famd("", "n1", id = "ink-n", layout = true), side to sidePages("d1"))
            assertTrue(try { v.run(refusing(v)); false } catch (_: Killed) { true })
            v.put("X$ending", edited)
            assertTrue(v.run().finished)
            v.expect(ending, side to "loose d1", "X.famd" to "loose n1", "X$ending" to "loose", "X.pdf" to "loose")
        }
    }

    /** The line arrives while the run is on, before the notes of the name get their turn. */
    @Test
    fun aLineThatArrivesDuringTheRunNeverDoublesTheDrawing() {
        val v = Vault("A.md" to "first\n", "X.md" to "# Made-up text, no line\n", "X.pdf" to pdf, "X.famd" to famd("", "n1", id = "ink-n", layout = true))
        var arrived = false
        assertTrue(v.run(at = { if (!arrived) { arrived = true; v.put("X.md", edited) } }).finished)
        assertTrue(arrived)
        v.expect("during the run", "A.fanote" to "markdown", "X.famd" to "loose n1", "X.md" to "loose", "X.pdf" to "loose")
    }

    /** The drawing changed after the kill and is that of the other text now: the first one does not keep it for its line. */
    @Test
    fun aChangedDrawingThatRepeatsTheOtherTextIsThatOnes() {
        val other = "# The other text\n" + line("ink-n")
        val v = Vault("X.md" to edited, "X.markdown" to "# The other text\n", "X.pdf" to pdf, "X.famd" to famd(drawn, "n1"))
        assertTrue(try { v.run(Dying(v.io, 2)); false } catch (_: Killed) { true })
        assertTrue(v.io.exists("X.md"))
        v.put("X.markdown", other)
        v.put("X.famd", famd(other, "n2"))
        assertTrue(v.run().finished)
        val holds = v.holds()
        assertEquals(1, holds.values.count { "n2" in it }, "$holds")
        assertTrue(holds.values.none { it.startsWith("pdf") && "n" in it }, "$holds")
        v.root.toFile().deleteRecursively()
    }

    /** The note goes back beside a drawing that grew meanwhile and a new PDF of the name; what `X.md` in the vault says is not asked. */
    @Test
    fun convertBackLeavesTheGrownDrawingWithTheTextThatNamesIt() {
        for (ending in listOf(".md", ".markdown")) {
            val v = Vault("X$ending" to edited, "X.famd" to famd(drawn, "n1"))
            assertTrue(v.run().finished)
            v.put("X.famd", famd(drawn, "n1", "n2"))
            v.put("X.pdf", pdf)
            assertEquals(emptyList(), v.back().failed)
            assertEquals(mapOf("X.famd" to "loose n1,n2", "X$ending" to "loose", "X.pdf" to "loose"), v.holds())
            assertEquals(edited, v.io.read("X$ending")!!.decodeToString())
            assertTrue(v.run().finished)
            v.expect(ending, "X.fanote" to "markdown n1,n2", "X (2).fanote" to "pdf")
        }
    }

    /** Without its line, or with that of another drawing, the note goes back under another name with the strokes it had. */
    @Test
    fun convertBackKeepsApartFromAGrownDrawingTheTextDoesNotName() {
        for ((text, inFile) in listOf("one\n" + line("ink-other") to drawn, "one\n" to "", "one\n" to drawn)) {
            val v = Vault("X.md" to text, "X.famd" to famd(inFile, "n1"))
            assertTrue(v.run().finished)
            v.put("X.famd", famd(inFile, "n1", "n2"))
            v.put("X.pdf", pdf)
            assertEquals(emptyList(), v.back().failed)
            assertEquals(mapOf("X (2).famd" to "loose n1", "X (2).md" to "loose", "X.famd" to "loose n1,n2", "X.pdf" to "loose"), v.holds(), text)
        }
    }

    /** Another text lies at the name of the note and names the drawing: that says nothing about the text that goes back. */
    @Test
    fun convertBackAsksTheTextOfTheArchiveNotTheOneInTheVault() {
        val v = Vault("X.md" to "one\n", "X.famd" to famd(drawn, "n1"))
        assertTrue(v.run().finished)
        v.put("X.famd", famd(drawn, "n1", "n2"))
        v.put("X.pdf", pdf)
        v.put("X.md", edited)
        assertEquals(emptyList(), v.back().failed)
        assertEquals("one\n", v.io.read("X (2).md")!!.decodeToString())
        assertEquals(edited, v.io.read("X.md")!!.decodeToString())
        assertEquals(mapOf("X (2).famd" to "loose n1", "X (2).md" to "loose", "X.famd" to "loose n1,n2", "X.md" to "loose", "X.pdf" to "loose"), v.holds())
        assertTrue(v.run().finished)
        assertEquals(listOf("markdown n1", "markdown n1,n2", "pdf"), v.holds().values.sorted())
    }

    /** The other text of the name has the better claim on the grown drawing: it does not stay for the one that goes back. */
    @Test
    fun convertBackLeavesTheGrownDrawingToTheOtherTextThatClaimsIt() {
        val mirrored = "# The other text\n" + line("ink-n")
        val named = "two\n" + line("ink-n")
        // The note that goes back, the text of the name that arrived meanwhile, and the text in the grown drawing.
        val rows = listOf(
            listOf(".md", edited, ".markdown", mirrored, mirrored), listOf(".markdown", edited, ".md", mirrored, mirrored),
            listOf(".markdown", edited, ".md", named, drawn), listOf(".md", "one\n", ".markdown", named, drawn),
        )
        for ((ending, text, otherEnding, other, inFile) in rows) for (besidePdf in listOf(true, false)) {
            val message = "$ending goes back, $otherEnding has $other, with a PDF: $besidePdf"
            // The drawing had the text it has later, so that the bigger one holds all of it.
            val v = Vault("X$ending" to text, "X.famd" to famd(inFile, "n1"))
            assertTrue(v.run().finished, message)
            v.put("X.famd", famd(inFile, "n1", "n2"))
            v.put("X$otherEnding", other)
            if (besidePdf) v.put("X.pdf", pdf)
            assertEquals(emptyList(), v.back().failed, message)
            assertEquals("loose n1", v.holds()["X (2).famd"], "$message ${v.holds()}")
            assertTrue(v.io.exists("X (2)$ending"), message)
            assertTrue(v.run().finished, message)
            openVaultFanote(v.io, "X.fanote")!!.use { assertEquals(other, it.read("note.md").decodeToString(), message) }
            assertEquals("markdown n1,n2", v.holds()["X.fanote"], "$message ${v.holds()}")
            assertTrue(v.holds().values.none { it.startsWith("pdf") && "n" in it.removePrefix("pdf") }, message)
        }
    }
}
