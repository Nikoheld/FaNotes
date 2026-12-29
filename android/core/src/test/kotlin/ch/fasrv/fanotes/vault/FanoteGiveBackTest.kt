package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * A note that was planned again and then not converted gets its own files back from the backup (FANOTE_FORMAT.md 11.3):
 * what may be written, taken in again and removed. Most cases are from the review of this rule. Made-up data only.
 */
class FanoteGiveBackTest {
    private class Killed : Error()

    private val now = "2026-12-28T08:00:00.000Z"
    private val drawn = "# Made-up text\n<!-- fanotes-ink:ink-n -->\n"
    private val typed = "# Made-up text\n"
    private val pdf = FanoteTestVault.pdfBytes
    private val otherPdf = pdf + "\n% another document\n".encodeToByteArray()
    private val side = ".fanotes/pdf-side/X.pdf.famd"
    private val own = "X (Handschrift).famd"

    private fun strokes(ids: Collection<String>) = ids.joinToString(",") {
        """{"id":"$it","tool":"pen","color":"#111111","size":3,"createdAt":"$now","points":[{"x":0.2,"y":0.2,"t":0,"p":0.5}]}"""
    }

    private fun famd(text: String, ids: Collection<String>): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now","strokes":[${strokes(ids)}]}""")
        return serializeFamd(text, payload).encodeToByteArray()
    }

    private fun famd(text: String, vararg ids: String) = famd(text, ids.toList())

    private fun sidePages(vararg ids: String): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","pdf":"X.pdf","updatedAt":"$now","ink":[{"page":1,"width":595,"height":842,"ink":{"version":1,"title":"t","paperStyle":"blank","sourceWidth":595,"sourceHeight":842,"createdAt":"$now","updatedAt":"$now","strokes":[${strokes(ids.toList())}]}}]}""")
        return serializeFamd("", payload).encodeToByteArray()
    }

    private fun ids(text: String): Set<String> = Regex("\"id\":\"((?:n|p|d|b)[0-9]+)\"")
        .findAll((runCatching { parseFamd(text).payload as JsonValue? }.getOrNull() ?: parseJson("{}")).stringify()).map { it.groupValues[1] }.toSet()

    private class Held(val path: String, val ids: Set<String>, val kind: FanoteKind?)

    private inner class V(vararg files: Pair<String, ByteArray>) {
        val root: Path = Files.createTempDirectory("give-back")
        val work = Files.createTempDirectory("give-back-work").toFile()
        val io = DirectoryVault(root)
        val told = LinkedHashMap<String, String>()
        val hooks = object : MigrationSyncHooks {
            override fun legacyRemoved(legacy: String, archive: String) { told[legacy] = archive }
            override fun legacyRestored(legacy: String) { told.remove(legacy) }
        }

        init { for ((path, bytes) in files) put(path, bytes) }

        fun put(path: String, bytes: ByteArray) {
            Files.createDirectories(root.resolve(path).parent)
            Files.write(root.resolve(path), bytes)
        }

        fun mig(vault: VaultIo = io, hooked: MigrationSyncHooks = hooks, inUse: (String) -> Boolean = { false }) =
            FanoteMigration(vault, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0, hooks = hooked, inUse = inUse)

        /** [step] is told before and after every change of the vault. */
        fun watched(inner: VaultIo, step: () -> Unit): VaultIo = object : VaultIo by inner {
            override fun write(path: String, bytes: ByteArray) = inner.write(path, bytes).also { step() }
            override fun delete(path: String) { inner.delete(path); step() }
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) =
                inner.createVerified(path, open, size, sha256).also { step() }
            override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) =
                inner.writeVerified(path, open, size, sha256).also { step() }
        }

        /** No archive can be written. */
        fun refusing(): VaultIo = object : VaultIo by io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                check(!path.endsWith(".fanote")) { "refused" }
                return io.createVerified(path, open, size, sha256)
            }

            override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
                check(!path.endsWith(".fanote")) { "refused" }
                io.writeVerified(path, open, size, sha256)
            }
        }

        fun kill(run: () -> Unit): Boolean = try {
            run()
            false
        } catch (_: Killed) {
            true
        }

        fun held(): List<Held> = io.walkFiles().map { it.path }.sorted().filter { "/.removing/" !in it }.mapNotNull { path ->
            when {
                ".fanote" in path.substringAfterLast('/') && !path.endsWith(".json") -> openVaultFanote(io, path)?.use { archive ->
                    Held(path, archive.names.filter { it.endsWith("famd") }.flatMap { ids(archive.read(it).decodeToString()) }.toSet(), archive.kind)
                }
                path.endsWith(".famd") -> Held(path, ids(io.read(path)!!.decodeToString()), null)
                path.endsWith(".md") || path.endsWith(".pdf") -> Held(path, emptySet(), null)
                else -> null
            }
        }

        fun vis() = held().filter { !it.path.startsWith(FANOTE_LEGACY_BACKUP_DIR) }
        fun visIds() = vis().flatMap { it.ids }.toSet()
        fun allIds() = held().flatMap { it.ids }.toSet()
        fun pdfNotes() = vis().filter { it.kind == FanoteKind.PDF }.map { it.ids }
        fun typedInk() = vis().filter { it.kind == FanoteKind.MARKDOWN }.flatMap { it.ids }.toSet()
        fun shown() = held().joinToString("\n") { "  ${it.path} ${it.kind ?: ""} ${it.ids.sorted()}" }
        fun settle() = repeat(3) { mig().run() }

        fun drop() {
            root.toFile().deleteRecursively()
            work.deleteRecursively()
        }

        /** The PDF's own ink is only in the backup, the note's drawing stands in its place, no archive yet. */
        fun cut(): V {
            val dying = object : VaultIo by io {
                override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                    if (path.endsWith(".fanote")) throw Killed()
                    return io.createVerified(path, open, size, sha256)
                }
            }
            assertTrue(kill { mig(dying).run() })
            put("X.famd", famd(typed, "n1"))
            return this
        }
    }

    private fun twin() = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "p1")).cut()

    /** Given up: the PDF's ink lies beside as a page of its own. */
    private fun givenUp(): V = twin().also {
        it.mig(it.refusing()).run()
        assertEquals(setOf("p1"), ids(it.io.read(own)!!.decodeToString()), it.shown())
    }

    @Test
    fun anotherPdfOfTheNameGetsNoInkOfTheOldOne() {
        val v = givenUp()
        v.put("X.pdf", otherPdf)
        v.settle()
        assertTrue(v.pdfNotes().none { "p1" in it }, v.shown())
        assertTrue("p1" in v.visIds(), v.shown())
        v.drop()
    }

    /** A typed note that was given up, its own drawing as a page beside, and what stands at its place is not its own. */
    private fun typedGivenUp(): V {
        val v = V("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "n1"))
        val dying = object : VaultIo by v.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return v.io.createVerified(path, open, size, sha256)
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        // Another device's PDF drawing arrives under the name, and its PDF after it: the text's own stays in the backup.
        v.put("X.pdf", pdf)
        v.put("X.famd", famd("", "p7"))
        v.mig(v.refusing()).run()
        v.settleOnlyText()
        return v
    }

    private fun V.settleOnlyText() = assertTrue("n1" in visIds(), shown())

    @Test
    fun aTextThatWasReplacedByAnotherNoteDoesNotGetTheOldInk() {
        val v = typedGivenUp()
        v.put("X.md", "# Another text\n<!-- fanotes-ink:ink-other -->\n".encodeToByteArray())
        v.settle()
        assertTrue(v.vis().filter { it.kind == FanoteKind.MARKDOWN && it.path == "X.fanote" }.none { "n1" in it.ids }, v.shown())
        assertTrue("n1" in v.visIds(), v.shown())
        v.drop()
    }

    @Test
    fun anEditedTextStillGetsItsOwnInkBack() {
        val v = typedGivenUp()
        v.put("X.md", ("# Made-up text, with more\n<!-- fanotes-ink:ink-n -->\n").encodeToByteArray())
        v.settle()
        assertTrue(v.vis().any { it.kind == FanoteKind.MARKDOWN && "n1" in it.ids }, v.shown())
        assertTrue(v.vis().none { "Handschrift" in it.path }, v.shown())
        v.drop()
    }

    @Test
    fun inkDrawnOnThePdfSinceIsNeverReplacedByTheOld() {
        val v = givenUp()
        v.io.delete("X.md")
        v.put("X.famd", famd("", "p2"))
        v.settle()
        assertEquals(listOf(setOf("p2")), v.pdfNotes(), v.shown())
        assertTrue("p1" in v.visIds(), v.shown())
        v.drop()
    }

    /** Side pages drawn since the note was given up are the PDF's newer ones. */
    @Test
    fun sidePagesDrawnSinceAreNeverReplacedByTheOld() {
        val v = V("X.pdf" to pdf, "X.famd" to famd("", "p1"), side to sidePages("d1"))
        v.mig(v.refusing()).run()
        v.put(side, sidePages("d2"))
        v.settle()
        assertTrue(v.pdfNotes().single().contains("d2"), v.shown())
        v.drop()
    }

    /** Ink of the own drawn on the PDF between the plan and the run that goes on with it. */
    @Test
    fun inkDrawnBeforeTheNewPlanIsWrittenCounts() {
        val v = givenUp()
        v.io.delete("X.md")
        val dying = object : VaultIo by v.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return v.io.createVerified(path, open, size, sha256)
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        v.put("X.famd", famd("", "p2"))
        v.settle()
        assertEquals(listOf(setOf("p2")), v.pdfNotes(), v.shown())
        assertTrue("p1" in v.visIds(), v.shown())
        v.drop()
    }

    private fun convertBackAndAgain(more: Boolean) {
        val v = givenUp()
        v.mig().run()
        v.mig().revert()
        val main = v.vis().map { it.path }.single { it.endsWith(".pdf") }
        val ink = main.removeSuffix(".pdf") + ".famd"
        assertEquals(setOf("p1"), ids(v.io.read(ink)!!.decodeToString()), v.shown())
        if (more) v.put(ink, famd("", "p1", "p2"))
        v.settle()
        assertEquals(listOf(if (more) setOf("p1", "p2") else setOf("p1")), v.pdfNotes(), v.shown())
        v.drop()
    }

    @Test fun convertBackConvertAgain() = convertBackAndAgain(false)

    @Test fun convertBackDrawConvertAgain() = convertBackAndAgain(true)

    /** Converted back before there was an archive, and the given-back page deleted: the old drawing stays deleted. */
    @Test
    fun afterConvertBackOnlyACopyThatStillLiesThereCounts() {
        val v = twin()
        v.mig().revert()
        assertEquals(setOf("p1"), ids(v.io.read(own)!!.decodeToString()), v.shown())
        v.io.delete(own)
        v.settle()
        assertTrue(v.pdfNotes().none { "p1" in it }, v.shown())
        assertFalse(v.io.exists(own), v.shown())
        v.drop()
    }

    @Test
    fun convertBackToTheOwnPlaceDrawConvertAgain() {
        val v = givenUp()
        v.mig().run()
        v.vis().filter { it.kind == FanoteKind.MARKDOWN }.forEach { v.io.delete(it.path) }
        v.mig().revert()
        assertEquals(setOf("p1"), ids(v.io.read("X.famd")!!.decodeToString()), v.shown())
        v.put("X.famd", famd("", "p1", "p2"))
        v.settle()
        assertEquals(listOf(setOf("p1", "p2")), v.pdfNotes(), v.shown())
        v.drop()
    }

    @Test
    fun aSaveOnTheCopyWhileItIsTakenAwayStaysAsAPage() {
        val v = givenUp()
        var saved = false
        val slow = object : MigrationSyncHooks by v.hooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                v.hooks.legacyRemoved(legacy, archive)
                if (legacy == own && !saved) {
                    saved = true
                    v.put(own, famd("", "p1", "p5"))
                }
            }
        }
        v.mig(hooked = slow).run()
        assertTrue(saved)
        assertEquals(setOf("p1", "p5"), ids(v.io.read(own)!!.decodeToString()), v.shown())
        assertFalse(own in v.told)
        // It is a page of its own from here on.
        v.settle()
        assertEquals(listOf(setOf("p1")), v.pdfNotes(), v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "p5" in it.ids }, v.shown())
        v.drop()
    }

    /** A copy that was changed before the run: the PDF still takes its own, the changed one is a note of its own. */
    @Test
    fun aChangedCopyIsKeptAsAPageOfItsOwn() {
        val v = givenUp()
        v.put(own, famd("", "p1", "p5"))
        v.settle()
        assertEquals(listOf(setOf("p1")), v.pdfNotes(), v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "p5" in it.ids }, v.shown())
        v.drop()
    }

    @Test
    fun anOpenCopyIsNotTakenAway() {
        val v = givenUp()
        v.mig(inUse = { it == own }).run()
        assertTrue(v.io.exists(own), v.shown())
        v.settle()
        assertFalse(v.io.exists(own), v.shown())
        assertEquals(listOf(setOf("p1")), v.pdfNotes(), v.shown())
        v.drop()
    }

    @Test
    fun killedRightAfterTheCopyLeavesNoSecondOne() {
        val v = twin()
        val refusing = v.refusing()
        val dying = object : VaultIo by refusing {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean =
                refusing.createVerified(path, open, size, sha256).also { if (path == own) throw Killed() }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        repeat(4) { v.mig().run() }
        assertTrue(v.vis().none { "Handschrift" in it.path }, v.shown())
        assertEquals(listOf(setOf("p1")), v.pdfNotes(), v.shown())
        v.drop()
    }

    /**
     * The run that gives the drawing back and the one that takes it in again, cut off after every change; and a save on
     * the copy after every change, with the run going on and with the run cut off there.
     */
    @Test
    fun killedOrSavedOnAtEveryStepOfGivingBackAndTakingIn() {
        for (saving in listOf(false, true)) for (killing in listOf(false, true)) {
            if (!saving && !killing) continue
            var point = 1
            var savedAt = 0
            while (true) {
                val v = twin()
                var changes = 0
                var saved = false
                var reached = false
                fun step() {
                    if (++changes != point) return
                    reached = true
                    if (saving && v.io.exists(own)) {
                        v.put(own, famd("", "p1", "p5"))
                        saved = true
                    }
                    if (killing) throw Killed()
                }
                val hooked = object : MigrationSyncHooks by v.hooks {
                    override fun legacyRemoved(legacy: String, archive: String) {
                        v.hooks.legacyRemoved(legacy, archive)
                        step()
                    }
                }
                val cut = v.kill {
                    v.mig(v.watched(v.refusing(), ::step), hooked).run()
                    v.mig(v.watched(v.io, ::step), hooked).run()
                }
                if (cut) {
                    v.mig(v.refusing()).run()
                }
                v.settle()
                val message = "saving $saving killing $killing at $point\n${v.shown()}"
                assertTrue(v.visIds().containsAll(setOf("p1", "n1") + if (saved) setOf("p5") else emptySet()), message)
                assertEquals(listOf(setOf("p1")), v.pdfNotes().filter { "p1" in it }, message)
                assertTrue(v.typedInk().none { it.startsWith("p") }, message)
                if (saved) savedAt++
                assertTrue(v.pdfNotes().none { it.any { id -> id.startsWith("n") } }, message)
                if (!saved) assertTrue(v.vis().none { "Handschrift" in it.path }, message)
                assertTrue(v.told.keys.none { v.io.exists(it) }, message)
                v.drop()
                if (!reached) break
                point += 1
            }
            assertTrue(point > 10, "only $point points")
            assertTrue(!saving || savedAt > 2, "the copy was saved on at $savedAt points only")
        }
    }

    /** The PDF is written, not yet removed; the typed note draws; then another program adds a line to X.md. */
    @Test
    fun aDrawingWithTypedTextIsNeverThePdfs() {
        val v = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "p1"))
        assertTrue(v.kill { v.mig().also { it.checkpoint = { item -> if (item.main == "X.pdf" && item.state == MigrationItemState.VERIFIED) throw Killed() } }.run() })
        v.put("X.famd", famd(typed, "n1"))
        v.put("X.md", (typed + "a line from outside\n").encodeToByteArray())
        v.settle()
        assertTrue("p1" in v.visIds(), v.shown())
        assertTrue(v.pdfNotes().none { "n1" in it }, v.shown())
        v.drop()
    }

    @Test
    fun looseInkOfThePdfIsNotGivenToTheTypedNoteAfterConvertBack() {
        val v = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "p1"))
        val dying = object : VaultIo by v.io {
            override fun delete(path: String) {
                if (path == "X.famd") throw Killed()
                v.io.delete(path)
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        v.put("X.famd", famd("", "p1", "p2"))
        v.mig().run()
        v.mig().revert()
        v.settle()
        assertTrue(v.typedInk().none { it.startsWith("p") }, v.shown())
        v.drop()
    }

    /** The app writes the whole file anew when it adds a stroke: what was there must still count as held. */
    @Test
    fun aStrokeAddedByTheAppKeepsEverythingHeld() {
        // The app names the drawing after its note.
        val named = famd(drawn, "n1").decodeToString().replace("\"title\":\"t\"", "\"title\":\"X\"")
        val v = V("X.md" to drawn.encodeToByteArray(), "X.famd" to named.encodeToByteArray())
        val store = NoteStore(v.io, deviceName = { "T" })
        fun draw(color: String): String {
            val note = store.readNote("X.md")
            val session = InkSession(note.document)
            session.beginStroke()
            session.addSample(StrokePoint(0.4, 0.4, 1.0, 0.5, 0.0, 0.0, "pen"))
            session.addSample(StrokePoint(0.45, 0.42, 9.0, 0.5, 0.0, 0.0, "pen"))
            session.endStroke(StrokeStyle(color = color), now)
            store.save(note, session.document, note.markdown, now, guardDisk = true)
            return v.io.read("X.famd")!!.decodeToString()
        }
        val given = v.io.read("X.famd")!!.decodeToString()
        val once = draw("#222222")
        val twice = draw("#333333")
        assertTrue(famdHoldsAll(once, twice), "$once\n$twice")
        assertTrue(famdHoldsAll(given, once), "$given\n$once")
        assertFalse(famdHoldsAll(twice, once))
        v.drop()
    }

    /** Sides of "holds everything" that must answer no: not sure is no. */
    @Test
    fun holdsAllSaysNoWhenItIsNotSure() {
        fun file(ink: String, text: String = "") = serializeFamd(text, emptyFamdPayload(now).also { it.fields["ink"] = parseJson(ink) })
        fun stroke(id: String, more: String = "", x: String = "0.2", point: String = "") = """{"id":"$id","points":[{"x":$x,"y":0.2,"t":0$point}]$more}"""
        fun ink(strokes: String) = """{"version":1,"sourceWidth":900,"sourceHeight":1200,"strokes":[$strokes]}"""
        fun pages(vararg number: Int) = """{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","ink":[${number.joinToString(",") { """{"page":$it,"ink":${ink(stroke("s1"))}}""" }}]}"""
        val one = file(ink(stroke("s1")))
        val both = file(ink("${stroke("s1")},${stroke("s2")}"))
        assertTrue(famdHoldsAll(one, both))
        assertTrue(famdHoldsAll(file(pages(1)), file(pages(2, 1))))
        val no = mapOf(
            "older cut off" to (both.dropLast(30) to one),
            "older of an unknown schema" to (both.replace("\"fanotes-famd-v1\"", "\"fanotes-famd-v7\"") to one),
            "text after the payload" to (one + "more\n" to one),
            "unknown point field" to (file(ink(stroke("s1", point = ",\"zz\":1"))) to one),
            "synthesis" to (file(ink(stroke("s1", ",\"synthesis\":{\"text\":\"a\"}"))) to file(ink(stroke("s1", ",\"synthesis\":{\"text\":\"b\"}")))),
            "beyond the page" to (file(ink(stroke("s1", x = "1.5"))) to file(ink(stroke("s1", x = "1.2")))),
            "a not compared name further down" to (file(ink(stroke("s1", ",\"updatedAt\":\"a\""))) to one),
            "a page number twice" to (file(pages(1, 1)) to file(pages(1))),
            "a page gone" to (file(pages(1, 2)) to file(pages(1))),
        )
        assertEquals(emptyList(), no.filterValues { famdHoldsAll(it.first, it.second) }.keys.toList())
    }
}
