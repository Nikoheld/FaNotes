package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.crcHex
import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.encodeV2Document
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

    /** Without [text]: drawn on the PDF, as the record of its page layout says (11.3 step 9). */
    private fun famd(text: String, ids: Collection<String>, layout: Boolean = text.isEmpty()): ByteArray {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now"${if (layout) ""","pdfLayout":{"column":760,"top":20,"gap":14,"border":1}""" else ""},"strokes":[${strokes(ids)}]}""")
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

        fun mig(
            vault: VaultIo = io,
            hooked: MigrationSyncHooks = hooks,
            inUse: (String) -> Boolean = { false },
            quietMs: Long = 0,
            gate: NoteGate = NoteGate(),
        ) = FanoteMigration(vault, work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0, hooks = hooked, inUse = inUse, quietMs = quietMs, gate = gate)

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
        val report = v.mig().run()
        assertTrue(report.failed.any { it.first == own && "another note" in it.second }, report.failed.toString())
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
    /** A typed note with lines of its own and no ink mark, given up with its drawing as a page beside. */
    private fun linedGivenUp(lined: String = "one\ntwo\nthree\nfour\n"): V {
        val v = V("X.md" to lined.encodeToByteArray(), "X.famd" to famd(lined, "n1"))
        val dying = object : VaultIo by v.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return v.io.createVerified(path, open, size, sha256)
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        v.put("X.pdf", pdf)
        v.put("X.famd", famd("", "p7"))
        v.mig(v.refusing()).run()
        assertTrue("n1" in v.visIds(), v.shown())
        return v
    }

    @Test
    fun halfOfTheLinesStillMakeItTheSameNote() {
        val v = linedGivenUp()
        v.put("X.md", "  two  \n\nnew\nfour\nmore\n".encodeToByteArray())
        v.settle()
        assertTrue(v.vis().any { it.kind == FanoteKind.MARKDOWN && "n1" in it.ids }, v.shown())
        assertTrue(v.vis().none { "Handschrift" in it.path }, v.shown())
        v.drop()
    }

    @Test
    fun fewerThanHalfOfTheLinesAreAnotherNoteAndTheRunSaysSo() {
        val v = linedGivenUp()
        v.put("X.md", "four\nnew\nmore\nstill more\n".encodeToByteArray())
        val report = v.mig().run()
        assertTrue(report.failed.any { "Handschrift" in it.first && "another note" in it.second }, report.failed.toString())
        v.settle()
        assertTrue(v.typedInk().let { "n1" !in it } || v.vis().any { "Handschrift" in it.path && "n1" in it.ids }, v.shown())
        assertTrue(v.vis().none { it.path == "X.fanote" && "n1" in it.ids }, v.shown())
        assertTrue("n1" in v.visIds(), v.shown())
        v.drop()
    }

    /** Killed before the archive was written, so the plan already names the old ink, and another document gets the name. */
    @Test
    fun anotherPdfBeforeTheArchiveIsWrittenGetsNoInkOfTheOldOne() {
        val v = twin()
        v.put("X.pdf", otherPdf)
        val report = v.mig().run()
        v.settle()
        assertTrue(v.pdfNotes().none { "p1" in it }, v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "p1" in it.ids }, v.shown())
        assertTrue(report.failed.any { "another note" in it.second }, report.failed.toString())
        v.drop()
    }

    @Test
    fun anotherTextBeforeTheArchiveIsWrittenGetsNoInkOfTheOldOne() {
        val v = V("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "n1"))
        val dying = object : VaultIo by v.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return v.io.createVerified(path, open, size, sha256)
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        v.put("X.pdf", pdf)
        v.put("X.famd", famd("", "p7"))
        assertTrue(v.kill { v.mig(dying).run() })
        v.put("X.md", "# Another text\n<!-- fanotes-ink:ink-other -->\n".encodeToByteArray())
        val report = v.mig().run()
        v.settle()
        assertTrue(v.vis().none { it.path == "X.fanote" && "n1" in it.ids }, v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "n1" in it.ids }, v.shown())
        assertTrue(report.failed.any { "another note" in it.second }, report.failed.toString())
        v.drop()
    }

    /** The run that puts the old ink aside for another document, cut off after every change. */
    @Test
    fun killedAtEveryStepWhileTheOldInkIsPutAside() {
        var point = 0
        while (true) {
            point += 1
            val v = twin()
            v.put("X.pdf", otherPdf)
            var steps = 0
            val killed = v.kill { v.mig(v.watched(v.io) { if (++steps == point) throw Killed() }).run() }
            v.settle()
            val where = "killed after change $point\n${v.shown()}"
            assertTrue(v.pdfNotes().none { "p1" in it }, where)
            assertEquals(1, v.vis().count { "p1" in it.ids }, where)
            assertTrue("n1" in v.typedInk(), where)
            v.drop()
            if (!killed) break
        }
        assertTrue(point > 5, "only $point changes")
    }

    /** Cut off right after the last old file went: its place is free, and another PDF is put under the name. */
    @Test
    fun anotherPdfAfterTheOldFilesWentGetsNoneOfTheirInk() {
        val v = V("X.pdf" to pdf, "X.famd" to famd("", "p1"))
        val dying = object : VaultIo by v.io {
            override fun delete(path: String) {
                v.io.delete(path)
                if (path == "X.famd") throw Killed()
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        assertFalse(v.io.exists("X.famd") || v.io.exists("X.pdf"), v.shown())
        v.put("X.pdf", otherPdf)
        val report = v.mig().run()
        v.settle()
        assertTrue(v.pdfNotes().none { "p1" in it }, v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "p1" in it.ids }, v.shown())
        assertTrue(report.failed.any { "another note" in it.second }, report.failed.toString())
        v.drop()
    }

    /** No archive can be written: the run dies as it writes the first one. */
    private fun V.cutAtTheArchive() {
        val dying = object : VaultIo by io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                if (path.endsWith(".fanote")) throw Killed()
                return io.createVerified(path, open, size, sha256)
            }
        }
        assertTrue(kill { mig(dying).run() })
    }

    /** Newer ink at the place, and no copy of the older one was ever made: it must not be left in the backup alone. */
    private fun olderInkComesBackAsAPage(v: V, older: String) {
        val reports = (1..3).map { v.mig().run().failed }
        assertTrue(older in v.visIds(), "$older is only in the backup\n${v.shown()}")
        assertTrue(reports.first().any { "Handschrift" in it.first }, reports.toString())
        v.drop()
    }

    @Test
    fun newerInkOfThePdfAfterASecondKillLeavesTheOlderAsAPage() {
        val v = twin()
        v.cutAtTheArchive()
        v.put("X.famd", famd("", "n1", "p2"))
        olderInkComesBackAsAPage(v, "p1")
    }

    @Test
    fun newerInkOfThePdfAfterARunThatOnlyWaitedLeavesTheOlderAsAPage() {
        val v = twin()
        v.mig(quietMs = MIGRATION_QUIET_MS).run()
        v.put("X.famd", famd("", "n1", "p2"))
        olderInkComesBackAsAPage(v, "p1")
    }

    @Test
    fun newerInkOfTheTextLeavesTheOlderAsAPage() {
        val v = V("X.md" to drawn.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd(drawn, "n1"))
        v.cutAtTheArchive()
        v.put("X.famd", famd("", "p1"))
        v.cutAtTheArchive()
        v.put("X.famd", famd(drawn, "p1", "n2"))
        olderInkComesBackAsAPage(v, "n1")
    }

    /** No page can be made for the older one: it stays with the note, it is not forgotten. */
    @Test
    fun olderInkThatCannotBeGivenAPageIsNotForgotten() {
        val v = twin()
        v.cutAtTheArchive()
        v.put("X.famd", famd("", "n1", "p2"))
        val noPages = object : VaultIo by v.io {
            override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean =
                "Handschrift" !in path && v.io.createVerified(path, open, size, sha256)
        }
        v.mig(noPages).run()
        v.settle()
        assertTrue("p1" in v.visIds(), "p1 is only in the backup\n${v.shown()}")
        v.drop()
    }

    /** The process ends right after the note's main file went, and the sync brings its handwriting with one stroke more. */
    @Test
    fun convertBackPutsANoteBesideItsOwnHandwritingContinuedSince() {
        for (text in listOf(false, true)) for (between in listOf(true, false)) {
            val main = if (text) "X.md" else "X.pdf"
            val ink = if (text) listOf("n1", "n2") else listOf("p1", "p2")
            fun written(vararg strokes: String) = famd(if (text) drawn else "", *strokes)
            val v = V("X.md" to (if (text) drawn else typed).encodeToByteArray(), "X.pdf" to pdf, "X.famd" to written(ink[0]))
            val dying = object : VaultIo by v.io {
                override fun delete(path: String) {
                    v.io.delete(path)
                    if (path == main) throw Killed()
                }
            }
            assertTrue(v.kill { v.mig(dying).run() })
            v.put("X.famd", written(ink[0], ink[1]))
            if (between) v.mig(v.refusing()).run()
            v.mig().revert()
            v.settle()
            val kind = if (text) FanoteKind.MARKDOWN else FanoteKind.PDF
            val where = "text=$text between=$between\n${v.shown()}"
            assertTrue(v.vis().any { it.kind == kind && it.ids.containsAll(ink) }, where)
            assertTrue(v.vis().none { it.kind != null && it.kind != kind && it.ids.any(ink::contains) }, where)
            v.drop()
        }
    }

    /** Side pages saved since do not count as going on: the PDF gets another name, away from the note's text and handwriting. */
    @Test
    fun convertBackKeepsThePdfApartFromTheNoteWhereItsSidePagesChanged() {
        val v = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "p1"), side to sidePages("d1"))
        v.mig().run()
        v.put(side, sidePages("d1", "d2"))
        v.mig().revert()
        // The note is drawn on, then its text changes outside: its handwriting no longer mirrors it.
        v.put("X.famd", famd(typed, "n1"))
        v.put("X.md", (typed + "more\n").encodeToByteArray())
        v.settle()
        assertTrue("n1" in v.visIds(), v.shown())
        assertTrue(v.vis().none { it.kind == FanoteKind.PDF && "n1" in it.ids }, v.shown())
        v.drop()
    }

    /** A killed removal left the PDF's `.famd`, and "convert back" gives the PDF another name: it does not stay for the text. */
    @Test
    fun convertBackUnderAnotherNameTakesThePdfsLeftoverHandwritingAlong() {
        for (erased in listOf(false, true)) {
            val v = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "p1"), side to sidePages("d1"))
            val dying = object : VaultIo by v.io {
                override fun delete(path: String) {
                    v.io.delete(path)
                    if (path == side) throw Killed()
                }
            }
            assertTrue(v.kill { v.mig(dying).run() })
            assertTrue(v.io.exists("X.famd"), v.shown())
            v.put(side, if (erased) sidePages("d4") else sidePages("d1", "d2"))
            v.mig().revert()
            v.settle()
            val where = "erased=$erased\n${v.shown()}"
            assertTrue(v.vis().any { it.kind == FanoteKind.PDF && "p1" in it.ids }, where)
            assertTrue(v.vis().none { it.kind == FanoteKind.MARKDOWN && "p1" in it.ids }, where)
            v.drop()
        }
    }

    /** By then a text of the name may carry the drawing's ink line: a claimed one is never taken away. */
    @Test
    fun convertBackUnderAnotherNameLeavesHandwritingATextClaims() {
        val payload = emptyFamdPayload(now)
        payload.fields["ink"] = parseJson("""{"id":"ink-x","version":1,"title":"t","paperStyle":"blank","sourceWidth":1114,"sourceHeight":1200,"createdAt":"$now","updatedAt":"$now","pdfLayout":{"column":760,"top":20,"gap":14,"border":1},"strokes":[${strokes(listOf("p1"))}]}""")
        val v = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to serializeFamd("", payload).encodeToByteArray(), side to sidePages("d1"))
        val dying = object : VaultIo by v.io {
            override fun delete(path: String) {
                v.io.delete(path)
                if (path == side) throw Killed()
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        v.put("X.md", (typed + "<!-- fanotes-ink:ink-x -->\n").encodeToByteArray())
        v.put(side, sidePages("d1", "d2"))
        v.mig().revert()
        assertTrue(v.io.exists("X (2).pdf") && v.io.exists("X.famd"), v.shown())
        v.drop()
    }

    /** Other handwriting at its place is not the note's continued: "convert back" keeps both, under another name. */
    @Test
    fun convertBackNeverDropsStrokesForOtherHandwritingAtThePlace() {
        val v = V("X.pdf" to pdf, "X.famd" to famd("", "p1"))
        v.mig().run()
        v.put("X.famd", famd("", "p9"))
        v.mig().revert()
        assertTrue("p1" in v.visIds() && "p9" in v.visIds(), v.shown())
        v.drop()
    }

    /** A drawing-only text made since claims the handwriting at its place by the ink line: the PDF keeps its own. */
    @Test
    fun convertBackLeavesThePdfItsOwnHandwritingWhereATextClaimsTheOneThere() {
        val line = "<!-- fanotes-ink:ink-n -->\n"
        val v = V("X.pdf" to pdf, "X.famd" to famd("", "p1"))
        v.mig().run()
        v.put("X.md", line.encodeToByteArray())
        v.put("X.famd", famd(line, "p1", "n1"))
        v.mig().revert()
        assertTrue(v.io.exists("X (2).famd") && "p1" in ids(v.io.read("X (2).famd")!!.decodeToString()), v.shown())
        v.drop()
    }

    /** A new version of the PDF has the name, with the very same handwriting: that file is its own, not a leftover. */
    @Test
    fun convertBackUnderAnotherNameLeavesTheHandwritingOfAnotherPdfOfTheName() {
        // The second time the new version is converted too, and the first note is open during the first "convert back".
        for (converted in listOf(false, true)) {
            val v = V("X.pdf" to pdf, "X.famd" to famd("", "p1"))
            v.mig().run()
            v.put("X.pdf", otherPdf)
            v.put("X.famd", famd("", "p1"))
            if (converted) {
                v.mig().run()
                v.mig(inUse = { it == "X.fanote" }).revert()
            }
            v.mig().revert()
            val where = "converted=$converted\n${v.shown()}"
            assertTrue(v.io.read("X.pdf")!!.contentEquals(otherPdf) && v.io.exists("X.famd") && v.io.exists("X (2).famd"), where)
            assertEquals(setOf("p1"), ids(v.io.read("X.famd")!!.decodeToString()), where)
            v.drop()
        }
    }

    /** A text note whose handwriting does not mirror it: the bigger file does not stay under the name beside a new PDF. */
    @Test
    fun convertBackKeepsTheTextsOwnHandwritingFromANewPdfOfTheName() {
        for (drawnText in listOf(true, false)) {
            // A drawn text with a line added outside, or typed text beside a drawing without text.
            val text = if (drawnText) drawn + "a line from another program\n" else typed
            val inFile = if (drawnText) drawn else ""
            // Without the sign of a PDF: with it, the drawing was never the text's (11.3 steps 6 and 9).
            fun page(vararg ids: String) = famd(inFile, ids.toList(), layout = false)
            val v = V("X.md" to text.encodeToByteArray(), "X.famd" to page("n1"))
            v.mig().run()
            v.put("X.famd", page("n1", "n2"))
            v.put("X.pdf", pdf)
            v.mig().revert()
            v.settle()
            assertTrue(v.vis().any { it.kind == FanoteKind.MARKDOWN && "n1" in it.ids }, "drawn=$drawnText\n${v.shown()}")
            v.drop()
        }
    }

    /** Handwriting with the layout of a PDF was never the text's, also while there was no PDF: the one that comes gets it. */
    @Test
    fun handwritingMadeOnAPdfGoesToThePdfThatComes() {
        val v = V("X.md" to typed.encodeToByteArray(), "X.famd" to famd("", "p1"))
        v.mig().run()
        assertTrue(v.vis().none { it.kind == FanoteKind.MARKDOWN && "p1" in it.ids } && v.io.exists("X.famd"), v.shown())
        v.put("X.pdf", pdf)
        v.settle()
        assertTrue(v.vis().single { "p1" in it.ids }.kind == FanoteKind.PDF, v.shown())
        v.drop()
    }

    /** The run after the give-up is killed at any step, before its archive is there; only then another document gets the name. */
    @Test
    fun whatWentBackToItsPlaceMovesOnAlsoAfterAKilledRun() {
        var point = 0
        while (true) {
            point += 1
            val v = atItsOwnPlace()
            var steps = 0
            val killed = v.kill { v.mig(v.watched(v.io) { if (++steps == point) throw Killed() }).run() }
            val written = v.io.exists("X.fanote")
            if (!written) {
                v.put("X.md", unrelated.encodeToByteArray())
                v.settle()
                assertTrue("n1" in v.visIds() && v.vis().none { it.path == "X.fanote" && "n1" in it.ids }, "killed after change $point\n${v.shown()}")
            }
            v.drop()
            if (!killed || written) break
        }
        assertTrue(point > 2, "$point steps")
    }

    /** The other document arrives while the run goes on with the note whose main file is gone. */
    @Test
    fun whatWentBackToItsPlaceDoesNotGoIntoADocumentThatArrivesDuringTheRun() {
        for (point in 1..30) {
            val v = atItsOwnPlace()
            v.io.delete("X.md")
            v.put("A.md", "first\n".encodeToByteArray())
            var steps = 0
            var oldThere = false
            v.mig(v.watched(v.io) {
                if (++steps == point) {
                    // Already in its archive: then it is that note's.
                    oldThere = v.io.exists("X.fanote")
                    v.put("X.md", unrelated.encodeToByteArray())
                }
            }).run()
            v.settle()
            if (!oldThere) assertTrue(v.vis().none { it.kind == FanoteKind.MARKDOWN && "n1" in it.ids && openVaultFanote(v.io, it.path)!!.use { a -> a.read("note.md").decodeToString() == unrelated } }, "arrived at change $point\n${v.shown()}")
            assertTrue("n1" in v.visIds(), "arrived at change $point\n${v.shown()}")
            v.drop()
        }
    }

    private fun V.damageBackups(name: String, how: String) {
        if (how == "folder") return root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().listFiles()!!.forEach { it.resolve(name).delete() }
        root.resolve(FANOTE_LEGACY_BACKUP_DIR).toFile().walkTopDown().filter { it.isFile && it.name == name }.forEach {
            when (how) {
                "gone" -> it.delete()
                "zeros" -> it.writeBytes(ByteArray(it.length().toInt()))
                else -> it.writeBytes(it.readBytes().copyOf(it.length().toInt() / 2))
            }
        }
    }

    /** The file at its old place has the planned bytes: it is what moves, the backup is not needed for it. */
    @Test
    fun whatWentBackToItsPlaceMovesAlsoWithoutItsBackup() {
        for (how in listOf("gone", "zeros", "cut")) {
            val v = atItsOwnPlace()
            v.put("X.md", unrelated.encodeToByteArray())
            v.damageBackups("X.famd", how)
            assertMovedOn(v)
            assertTrue(!v.io.exists("X.md"), "$how\n${v.shown()}")
            v.drop()
        }
        val same = atItsOwnPlace()
        same.put("X.md", (drawn + "one more line\n").encodeToByteArray())
        same.damageBackups("X.famd", "gone")
        same.damageBackups("X.md", "gone")
        same.settle()
        assertTrue(same.vis().any { it.path.startsWith("X") && it.kind == FanoteKind.MARKDOWN && "n1" in it.ids }, same.shown())
        same.drop()
    }

    /** Its ink is in no file any more: the note is converted all the same, and the run says which file is missing. */
    @Test
    fun inkThatIsInNoFileAnyMoreIsNamed() {
        for (how in listOf("gone", "zeros", "cut")) {
            val v = twin()
            v.damageBackups("X.famd", how)
            val report = v.mig().run()
            assertTrue(report.failed.any { it.first == "X.famd" && "neither" in it.second }, "$how ${report.failed}\n${v.shown()}")
            v.settle()
            assertTrue(!v.io.exists("X.pdf") && "n1" in v.visIds(), "$how\n${v.shown()}")
            v.drop()
        }
    }

    /** A list, run1, whose note [main] was given up, with [files] put back at their old places, and more items. */
    private fun V.listed(main: String, mainBytes: ByteArray, files: Map<String, ByteArray>, extra: List<MigrationItem> = emptyList()) {
        fun sha(bytes: ByteArray) = java.security.MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }
        val dir = "$FANOTE_LEGACY_BACKUP_DIR/run1"
        put("$dir/$main", mainBytes)
        for ((file, bytes) in files) put("$dir/$file", bytes)
        val item = MigrationItem(
            legacy = linkedMapOf(main to sha(mainBytes)).also { all -> files.forEach { (file, bytes) -> all[file] = sha(bytes) } },
            main = main, kind = if (main.endsWith(".pdf")) "pdf" else "markdown", target = main.substringBeforeLast('.') + ".fanote",
            state = MigrationItemState.FAILED, moved = listOf(main) + files.keys, error = "refused",
            fromBackup = files.keys.associateWith { "$dir/$it" }, back = files.keys.associateWith { it },
        )
        val at = "2026-12-28T08:00:00.000Z"
        put(FANOTE_MIGRATION_JOURNAL, MigrationJournal(id = "run1", startedAt = at, device = "T", items = listOf(item) + extra, finishedAt = at, famdLast = true).toJson().encodeToByteArray())
    }

    /** A run that goes on with a begun note must not forget what could not move yet. */
    @Test
    fun aRunThatGoesOnKeepsTheNoteWhoseHandwritingHasStillToMove() {
        val begun = "a begun note\n".encodeToByteArray()
        val v = V("Y.md" to begun)
        var item: MigrationItem? = null
        v.kill { v.mig().also { run -> run.checkpoint = { if (it.main == "Y.md" && it.state == MigrationItemState.VERIFIED) { item = it; throw Killed() } } }.run() }
        v.put("X.famd", famd("", "p1"))
        v.listed("X.pdf", pdf, mapOf("X.famd" to famd("", "p1")), listOf(item!!.copy(error = "no answer")))
        v.put("$FANOTE_LEGACY_BACKUP_DIR/run1/Y.md", begun)
        v.put("X.pdf", otherPdf)
        v.mig(inUse = { it == "X.famd" }).run()
        assertMovedOn(v, "p1")
        v.drop()
    }

    /** What an earlier list says is not known just now: the handwriting waits, or the run says why. */
    @Test
    fun anEarlierListThatGivesNoAnswerIsNotTakenForNone() {
        val early = "$FANOTE_LEGACY_BACKUP_DIR/run1/fanote-migration.json"
        for (how in listOf("null", "throws", "damaged")) {
            val v = V("X.famd" to famd("", "p1"), "B.md" to "other\n".encodeToByteArray())
            v.listed("X.pdf", pdf, mapOf("X.famd" to famd("", "p1")))
            v.put(early, v.io.read(FANOTE_MIGRATION_JOURNAL)!!)
            val at = "2026-12-28T09:00:00.000Z"
            v.put(FANOTE_MIGRATION_JOURNAL, MigrationJournal(id = "run2", startedAt = at, device = "T", items = emptyList(), finishedAt = at, famdLast = true).toJson().encodeToByteArray())
            v.put("X.pdf", otherPdf)
            val good = v.io.read(early)!!
            val silent = object : VaultIo by v.io {
                override fun read(path: String) = if (path != early) v.io.read(path) else when (how) {
                    "null" -> null
                    "throws" -> throw java.io.IOException("no")
                    else -> good.copyOf(good.size / 2)
                }
            }
            val report = v.mig(silent).run()
            assertTrue(report.failed.any { early in it.first + it.second }, "$how ${report.failed}")
            assertTrue(!v.io.exists("B.md"), "$how\n${v.shown()}")
            if (how != "damaged") {
                assertTrue(v.io.exists("X.pdf"), "$how\n${v.shown()}")
                assertMovedOn(v, "p1")
            }
            v.drop()
        }
    }

    /** The copy went into the archive and was deleted, the process ends before the list says so, another PDF gets the name. */
    @Test
    fun aCopyTheListStillNamesButThatIsGoneIsPutThereAgain() {
        val v = givenUp()
        val dying = object : VaultIo by v.io {
            override fun delete(path: String) {
                v.io.delete(path)
                if (path == own) throw Killed()
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        assertFalse(v.io.exists(own), v.shown())
        v.put("X.pdf", otherPdf)
        val report = v.mig().run()
        assertTrue(report.failed.any { "another note" in it.second && v.io.exists(it.first) }, "no page is named\n${report.failed}\n${v.shown()}")
        v.mig().run()
        assertTrue("p1" in v.visIds(), "the old PDF's ink is only in the backup\n${v.shown()}")
        assertTrue(v.pdfNotes().none { "p1" in it }, v.shown())
        v.drop()
    }

    /**
     * The typed note's own drawing was only in the backup (another one stood at its place for a while) when the run gave
     * the note up: it went back to its own place, "X.famd", and the list says so.
     */
    private fun atItsOwnPlace(): V = ownInBackup().also {
        it.mig(it.refusing()).run()
        assertEquals(setOf("n1"), ids(it.io.read("X.famd")!!.decodeToString()), it.shown())
    }

    private fun ownInBackup(): V = V("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "n1")).also {
        it.cutAtTheArchive()
        it.put("X.pdf", pdf)
        it.put("X.famd", famd("", "p7"))
        it.cutAtTheArchive()
        it.io.delete("X.pdf")
        it.io.delete("X.famd")
    }

    private val unrelated = "# Something else\nentirely new\n"

    /** The other document of the name has nothing of the old one, and the old drawing is a page of its own, once. */
    private fun assertMovedOn(v: V, id: String = "n1") {
        v.settle()
        assertTrue(v.vis().none { it.path.startsWith("X.") && id in it.ids }, v.shown())
        val pages = v.vis().filter { id in it.ids }
        assertEquals(1, pages.size, v.shown())
        assertTrue("Handschrift" in pages.single().path, v.shown())
    }

    @Test
    fun whatWentBackToItsPlaceMovesOnWhenAnotherDocumentGetsTheName() {
        val v = atItsOwnPlace()
        v.put("X.md", unrelated.encodeToByteArray())
        val report = v.mig().run()
        // The page is a note of its own by the end of that run.
        assertTrue(report.failed.any { "another note" in it.second && v.io.exists(it.first.removeSuffix(".famd") + ".fanote") }, "${report.failed}\n${v.shown()}")
        assertMovedOn(v)
        v.drop()
    }

    @Test
    fun aPdfsDrawingThatWentBackToItsPlaceMovesOnForAnotherPdf() {
        val v = V("X.pdf" to pdf, "X.famd" to famd("", "p1"))
        v.cutAtTheArchive()
        v.put("X.famd", famd(typed, "n1"))
        v.cutAtTheArchive()
        v.io.delete("X.famd")
        v.mig(v.refusing()).run()
        assertEquals(setOf("p1"), ids(v.io.read("X.famd")!!.decodeToString()), v.shown())
        v.put("X.pdf", otherPdf)
        assertMovedOn(v, "p1")
        v.drop()
    }

    @Test
    fun whatWentBackWhenTheNoteWasGoneMovesOnForANewOneOfTheName() {
        val v = ownInBackup()
        v.io.delete("X.md")
        v.mig().run()
        assertEquals(setOf("n1"), ids(v.io.read("X.famd")!!.decodeToString()), v.shown())
        v.put("X.md", unrelated.encodeToByteArray())
        assertMovedOn(v)
        v.drop()
    }

    /** Planned again, given up again: the list still knows where it lies. */
    @Test
    fun whatWentBackToItsPlaceMovesOnAlsoAfterAnotherGiveUp() {
        val v = atItsOwnPlace()
        v.mig(v.refusing()).run()
        v.put("X.md", unrelated.encodeToByteArray())
        assertMovedOn(v)
        v.drop()
    }

    @Test
    fun whatWentBackToItsPlaceAndWasChangedCountsForTheOtherDocument() {
        val v = atItsOwnPlace()
        v.put("X.md", unrelated.encodeToByteArray())
        v.put("X.famd", famd("", "n1", "n2"))
        v.settle()
        assertTrue(v.vis().any { it.path.startsWith("X.") && it.ids.containsAll(listOf("n1", "n2")) }, v.shown())
        assertTrue(v.vis().none { "Handschrift" in it.path }, v.shown())
        v.drop()
    }

    @Test
    fun handwritingDeletedAtItsOwnPlaceStaysDeletedAlsoForAnotherDocument() {
        val v = atItsOwnPlace()
        v.io.delete("X.famd")
        v.put("X.md", unrelated.encodeToByteArray())
        v.settle()
        assertTrue("n1" !in v.visIds(), v.shown())
        v.drop()
    }

    /** Every step of the move, then on: never into the other document, never nowhere, a copy too many at worst. */
    @Test
    fun aKillAtAnyStepOfTheMoveKeepsTheDrawingAndOutOfTheOtherDocument() {
        var point = 0
        while (true) {
            point += 1
            val v = atItsOwnPlace()
            v.put("X.md", unrelated.encodeToByteArray())
            var steps = 0
            val killed = v.kill { v.mig(v.watched(v.io) { if (++steps == point) throw Killed() }).run() }
            v.settle()
            assertTrue("n1" in v.visIds(), "killed after change $point\n${v.shown()}")
            assertTrue(v.vis().none { it.path.startsWith("X.") && "n1" in it.ids }, "killed after change $point\n${v.shown()}")
            assertTrue(v.told.keys.none { v.io.exists(it) }, "killed after change $point: ${v.told.keys}")
            v.drop()
            if (!killed) break
        }
        assertTrue(point > 3, "$point steps")
    }

    /** An open drawing does not move under its editor, and the document that has the name waits for it. */
    @Test
    fun whatWentBackToItsPlaceWaitsWhileItIsOpen() {
        val v = atItsOwnPlace()
        v.put("X.md", unrelated.encodeToByteArray())
        val report = v.mig(inUse = { it == "X.famd" }).run()
        assertEquals(setOf("n1"), ids(v.io.read("X.famd")!!.decodeToString()), "${report.failed}\n${v.shown()}")
        assertTrue(v.io.exists("X.md"), v.shown())
        assertMovedOn(v)
        v.drop()
    }

    /** A drawing that came back to its own place and was deleted there is not fetched from the backup by the next run. */
    @Test
    fun handwritingDeletedAtItsOwnPlaceStaysDeleted() {
        val v = atItsOwnPlace()
        v.io.delete("X.famd")
        v.settle()
        assertTrue("n1" !in v.visIds(), v.shown())
        v.drop()
    }

    /** The PDF and its side pages went and another archive took the place of theirs: the note is written anew, the side pages from the backup. */
    @Test
    fun sidePagesReadFromTheBackupGetIntoTheArchiveWrittenAnew() {
        val v = V("X.pdf" to pdf, side to famd("", "d1"), "X.famd" to famd("", "p1"))
        val dying = object : VaultIo by v.io {
            override fun delete(path: String) {
                v.io.delete(path)
                if (path == side) throw Killed()
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        val other = V("X.pdf" to otherPdf)
        other.mig().run()
        v.put("X.fanote", other.io.read("X.fanote")!!)
        other.drop()
        val report = v.mig().run()
        v.settle()
        assertTrue(v.pdfNotes().any { it.containsAll(listOf("d1", "p1")) }, "${report.failed}\n${v.shown()}")
        assertTrue(report.failed.isEmpty(), report.failed.toString())
        v.drop()
    }

    /** Every step of the run after a give-up, then another PDF under the name: the old PDF's ink never goes into it. */
    @Test
    fun anotherPdfAfterAKillAtAnyStepGetsNoInkOfTheOldOne() {
        val bad = ArrayList<String>()
        var point = 0
        while (true) {
            point += 1
            val v = givenUp()
            var steps = 0
            val killed = v.kill { v.mig(v.watched(v.io) { if (++steps == point) throw Killed() }).run() }
            v.put("X.pdf", otherPdf)
            v.settle()
            val inNewPdf = v.vis().filter { it.kind == FanoteKind.PDF }.filter { held ->
                "p1" in held.ids && openVaultFanote(v.io, held.path)!!.use { archive ->
                    archive.names.filter { it.endsWith(".pdf") && "preview" !in it }.any { archive.read(it).contentEquals(otherPdf) }
                }
            }
            if (inNewPdf.isNotEmpty()) bad.add("killed after change $point: ink of the old PDF in the new one\n${v.shown()}")
            if ("p1" !in v.visIds()) bad.add("killed after change $point: p1 is only in the backup\n${v.shown()}")
            if (v.told.keys.any { v.io.exists(it) }) bad.add("killed after change $point: marked for deletion and there ${v.told.keys}")
            v.drop()
            if (!killed) break
        }
        assertTrue(point > 10, "only $point changes")
        assertEquals(emptyList(), bad)
    }

    /** Killed after the sync heard of the copy and before the delete, then drawn on: it stays, and so does no mark. */
    @Test
    fun aChangedCopyKeepsNoMarkOfTheSync() {
        val v = givenUp()
        val dying = object : MigrationSyncHooks by v.hooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                v.hooks.legacyRemoved(legacy, archive)
                if (legacy == own) throw Killed()
            }
        }
        assertTrue(v.kill { v.mig(hooked = dying).run() })
        assertTrue(own in v.told)
        v.put(own, famd("", "p1", "p5"))
        v.mig().run()
        assertEquals(emptyList(), v.told.keys.filter { v.io.exists(it) }, v.shown())
        v.drop()
    }

    /** A new text under the name that shares only empty boxes and rules with the old one. */
    @Test
    fun emptyBoxesAndRulesDoNotMakeItTheSameNote() {
        val v = linedGivenUp("# Week 1\n- [ ]\n---\n- [ ]\n- [ ]\n")
        v.put("X.md", "# Birthday\n- [ ]\n---\ncake\n".encodeToByteArray())
        val report = v.mig().run()
        v.settle()
        assertTrue(v.vis().none { it.path == "X.fanote" && "n1" in it.ids }, v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "n1" in it.ids }, v.shown())
        assertTrue(report.failed.any { "another note" in it.second }, report.failed.toString())
        v.drop()
    }

    /** A typed note, cut off right after the last old file went, and another document under its name. */
    @Test
    fun anotherTextAfterTheOldFilesWentGetsNoneOfTheirInk() {
        val v = V("X.md" to drawn.encodeToByteArray(), "X.famd" to famd(drawn, "n1"))
        val dying = object : VaultIo by v.io {
            override fun delete(path: String) {
                v.io.delete(path)
                if (path == "X.famd") throw Killed()
            }
        }
        assertTrue(v.kill { v.mig(dying).run() })
        assertFalse(v.io.exists("X.famd") || v.io.exists("X.md"), v.shown())
        val other = "# Another text\n<!-- fanotes-ink:ink-other -->\n"
        v.put("X.md", other.encodeToByteArray())
        val report = v.mig().run()
        assertFalse(v.io.exists("X.famd"), "the old drawing came back beside the other document\n${v.shown()}")
        v.settle()
        assertTrue(v.vis().none { it.path == "X.fanote" && "n1" in it.ids }, v.shown())
        assertTrue(v.vis().any { "Handschrift" in it.path && "n1" in it.ids }, v.shown())
        assertTrue(report.failed.any { "another note" in it.second }, report.failed.toString())
        v.drop()
    }

    /**
     * The disk fills up at any write of a run (once, or for the rest of that run), then the note is left out for a run or
     * converted back or neither, and the disk is fine: no entry of an earlier list keeps the note from getting done.
     */
    @Test
    fun aNoteWhoseRunBrokeOffOnAFullDiskGetsDone() {
        val bad = ArrayList<String>()
        var cases = 0
        for (between in listOf("nothing", "left out", "converted back")) for (lasting in listOf(false, true)) {
            var point = 0
            while (true) {
                point += 1
                val v = V("X.md" to typed.encodeToByteArray(), "X.pdf" to pdf, "X.famd" to famd("", "p1"))
                var writes = 0
                fun full() {
                    writes += 1
                    if (writes == point || lasting && writes > point) throw java.io.IOException("disk full")
                }
                val filling = object : VaultIo by v.io {
                    override fun write(path: String, bytes: ByteArray) { full(); v.io.write(path, bytes) }
                    override fun createVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String): Boolean {
                        full()
                        return v.io.createVerified(path, open, size, sha256)
                    }
                    override fun writeVerified(path: String, open: () -> java.io.InputStream, size: Long, sha256: String) {
                        full()
                        v.io.writeVerified(path, open, size, sha256)
                    }
                }
                runCatching { v.mig(filling).run() }
                if (writes < point) {
                    v.drop()
                    break
                }
                cases += 1
                val where = "$between, ${if (lasting) "from" else "at"} write $point"
                if (between == "left out") FanoteMigration(v.io, v.work, FanoteTestVault.generator, deviceName = { "T" }, busyWaitMs = 0, excludedRoots = { listOf("X.md", "X.pdf", "X.famd") }).run()
                if (between == "converted back") v.mig().revert()
                repeat(3) { v.mig().run() }
                val before = v.held().map { it.path }
                val last = v.mig().run()
                val left = listOf("X.md", "X.pdf", "X.famd").filter { v.io.exists(it) }
                if (left.isNotEmpty() || !last.finished || before != v.held().map { it.path } || "p1" !in v.visIds()) {
                    bad.add("$where: still there $left, finished ${last.finished}, ${last.failed}\n${v.shown()}")
                }
                v.drop()
            }
        }
        assertTrue(cases > 30, "only $cases cases")
        assertEquals(emptyList(), bad.take(4), "${bad.size} of $cases")
    }

    /** The same examples as in the desktop's tests: which planned lines say something about which note it is. */
    @Test
    fun onlyLinesWithALetterOrANumberCount() {
        val not = listOf("- [ ]", "- [x]", "* [X]", "-", "1.", "2)", "---", "***", ">", "| --- |", "#", "-\u00A0[x]", "")
        val counted = listOf("- [ ] Milch", "- [x] a", "1. Zelle", "## 3", "é", "漢", "½", "x", "[x]")
        assertEquals(emptyList(), not.filter { linesThatCount(it).isNotEmpty() })
        assertEquals(emptyList(), counted.filter { linesThatCount("  $it\u00A0") != listOf(it) })
    }

    @Test
    fun aLongNameIsCutBetweenCharacters() {
        val stem = "a" + "\uD83D\uDE42".repeat(55)
        val v = V("$stem.md" to typed.encodeToByteArray(), "$stem.pdf" to pdf, "$stem.famd" to famd("", "p1"))
        v.cutAtTheArchive()
        v.put("$stem.famd", famd(typed, "n1"))
        v.mig(v.refusing()).run()
        val page = v.vis().single { "Handschrift" in it.path }.path
        assertEquals("a" + "\uD83D\uDE42".repeat(49) + " (Handschrift).famd", page)
        v.drop()
    }

    @Test
    fun aCopySavedMomentsAgoMakesTheNoteWait() {
        val v = givenUp()
        val old = java.nio.file.attribute.FileTime.fromMillis(System.currentTimeMillis() - 3_600_000)
        for (file in v.io.walkFiles().map { it.path }.filter { it != own }) Files.setLastModifiedTime(v.root.resolve(file), old)
        Files.setLastModifiedTime(v.root.resolve(own), java.nio.file.attribute.FileTime.fromMillis(System.currentTimeMillis()))
        v.mig(quietMs = MIGRATION_QUIET_MS).run()
        // Nothing of the note went: it waits as a whole.
        assertTrue(v.io.exists(own) && v.io.exists("X.pdf"), v.shown())
        Files.setLastModifiedTime(v.root.resolve(own), old)
        v.mig(quietMs = MIGRATION_QUIET_MS).run()
        assertFalse(v.io.exists(own) || v.io.exists("X.pdf"), v.shown())
        assertEquals(listOf(setOf("p1")), v.pdfNotes(), v.shown())
        v.drop()
    }

    /** An editor that opens the copy while it is taken away waits until it is gone: it can save nothing in between. */
    @Test
    fun aLoadOfTheCopyWaitsWhileItIsTakenAway() {
        val v = givenUp()
        val gate = NoteGate()
        var opener: Thread? = null
        var waited = false
        var thereWhenOpened: Boolean? = null
        val watching = object : MigrationSyncHooks by v.hooks {
            override fun legacyRemoved(legacy: String, archive: String) {
                v.hooks.legacyRemoved(legacy, archive)
                if (legacy != own || opener != null) return
                opener = kotlin.concurrent.thread { gate.holding(own) { thereWhenOpened = v.io.exists(own) } }
                opener!!.join(300)
                waited = opener!!.isAlive
            }
        }
        v.mig(hooked = watching, gate = gate).run()
        opener!!.join(5_000)
        assertTrue(waited, v.shown())
        assertEquals(false, thereWhenOpened, v.shown())
        v.drop()
    }

    /** The pairs of the desktop's check: a wrong yes would let a file take the place of one it does not hold. */
    @Test
    fun holdsAllSaysNoInDoubtInBothPackings() {
        val updatedAt = "2026-01-01T00:00:00.000Z"
        fun payload(drawing: String, extra: String) =
            """{"schema":"fanotes-famd-v1","updatedAt":"$updatedAt","worksheets":[],"ink":$drawing$extra}"""
        fun v1(json: String, text: String) = "${if (text.isEmpty()) "" else "$text\n\n"}<!-- fanotes-famd:v1 chars=${json.length} -->\n$json\n"
        // A stroke that reaches beyond the page stays unpacked in the desktop's v2 (#2333). Android's packing would
        // flatten it onto the edge, so that file is written here as the desktop stores it.
        fun v2(json: String, text: String): String {
            if ("\"x\":1." !in json) return encodeV2Document(text, parseJson(json) as JsonValue.Obj)
            val stored = json.replace("\"fanotes-famd-v1\"", "\"fanotes-famd-v2\"")
            return "${if (text.isEmpty()) "" else "$text\n\n"}<!-- fanotes-famd:v2 chars=${stored.length} crc=${crcHex(stored)} -->\n$stored\n"
        }
        val packings = mapOf("v1" to ::v1, "v2" to ::v2)
        fun stroke(id: String, extra: String = "", x: String = "0.2", point: String = "") =
            """{"id":"$id","color":"#111111"$extra,"points":[{"x":$x,"y":0.2,"t":0$point}]}"""
        fun sheet(strokes: List<String>, extra: String = "") =
            """{"version":1,"sourceWidth":900,"sourceHeight":1200$extra,"strokes":[${strokes.joinToString(",")}]}"""
        fun pages(vararg list: Pair<Int, String>, extra: String = "") =
            """{"schemaVersion":1,"kind":"fanotes-pdf-side-pages","ink":[${list.joinToString(",") { (page, drawing) -> """{"page":$page,"width":595$extra,"ink":$drawing}""" }}]}"""
        val a = stroke("s1")
        val b = stroke("s2")
        val wrong = ArrayList<String>()
        for ((oldName, old) in packings) for ((newName, fresh) in packings) {
            fun was(drawing: String, extra: String = "", text: String = "") = old(payload(drawing, extra), text)
            fun now(drawing: String, extra: String = "", text: String = "") = fresh(payload(drawing, extra), text)
            val both = was(sheet(listOf(a, b)))
            val one = was(sheet(listOf(a)))
            val next = now(sheet(listOf(a)))
            val no = linkedMapOf(
                "older cut off" to (both.dropLast(30) to next),
                "older damaged in the middle" to (both.replaceFirst("\"ink\"", "\"ink") to next),
                "older of a newer version" to (both.replace(Regex("fanotes-famd:v\\d"), "fanotes-famd:v9") to next),
                "older with a schema nobody knows" to (both.replace(Regex("\"fanotes-famd-v\\d\""), "\"fanotes-famd-v7\"") to next),
                "older is zeros" to ("\u0000".repeat(both.length) to next),
                "older begins with zeros" to ("\u0000".repeat(80) + both.drop(80) to next),
                "older without the begin of its header" to (both.drop(10) to next),
                "older is half a header" to (both.take(40) to next),
                "older is the begin of a header" to (both.take(12) to next),
                "newer cut off" to (one to now(sheet(listOf(a, b))).dropLast(30)),
                "equal stroke twice" to (was(sheet(listOf(a, a))) to next),
                "moved" to (one to now(sheet(listOf(stroke("s1", x = "0.3"))))),
                "unknown field of a stroke" to (was(sheet(listOf(stroke("s1", ",\"zz\":1")))) to next),
                "unknown field of a point" to (was(sheet(listOf(stroke("s1", point = ",\"zz\":1")))) to next),
                "synthesis" to (was(sheet(listOf(stroke("s1", ",\"synthesis\":{\"text\":\"a\"}")))) to now(sheet(listOf(stroke("s1", ",\"synthesis\":{\"text\":\"b\"}"))))),
                "beyond the page" to (was(sheet(listOf(stroke("s1", x = "1.5")))) to now(sheet(listOf(stroke("s1", x = "1.2"))))),
                "origin in the newer one only" to (one to now(sheet(listOf(a), ",\"sourceOriginX\":5"))),
                "origin in the older one only" to (was(sheet(listOf(a), ",\"sourceOriginX\":5")) to next),
                "frame in the newer one only" to (one to now(sheet(listOf(a)), ",\"pdfFrame\":2")),
                "frame in the older one only" to (was(sheet(listOf(a)), ",\"pdfFrame\":2") to next),
                "typed text" to (was(sheet(listOf(a)), text = "one") to now(sheet(listOf(a)), text = "two")),
                "empty paragraph" to (was(sheet(listOf(a)), text = "one\n\ntwo") to now(sheet(listOf(a)), text = "one\ntwo")),
                "name that is not compared, deeper" to (was(sheet(listOf(a), ",\"zz\":{\"pageStats\":{\"a\":1}}")) to now(sheet(listOf(a), ",\"zz\":{}"))),
                "name that is not compared, in a stroke" to (was(sheet(listOf(stroke("s1", ",\"pageStats\":{\"a\":1}")))) to next),
                "side page gone" to (was(pages(1 to sheet(listOf(a)), 2 to sheet(listOf(b)))) to now(pages(1 to sheet(listOf(a))))),
                "side page twice in the older one" to (was(pages(1 to sheet(listOf(a)), 1 to sheet(listOf(a)))) to now(pages(1 to sheet(listOf(a))))),
                "side page twice in the newer one" to (was(pages(1 to sheet(listOf(a)))) to now(pages(1 to sheet(listOf(a)), 1 to sheet(listOf(a, b))))),
                "width of a side page" to (was(pages(1 to sheet(listOf(a)))) to now(pages(1 to sheet(listOf(a)), extra = ",\"width\":600"))),
                "ink on another side page" to (was(pages(1 to sheet(listOf(a)))) to now(pages(2 to sheet(listOf(a))))),
                "unknown field of a side page" to (was(pages(1 to sheet(listOf(a)), extra = ",\"zz\":1")) to now(pages(1 to sheet(listOf(a))))),
            )
            assertEquals(30, no.size)
            val yes = linkedMapOf(
                "same" to (one to next),
                "more" to (one to now(sheet(listOf(a, b)))),
                "order" to (was(sheet(listOf(b, a))) to now(sheet(listOf(a, b)))),
                "only what is not compared" to (was(sheet(listOf(a), ",\"searchTranscript\":\"a\",\"inkHistory\":[1]"), ",\"pageStats\":{\"a\":1}") to next),
                "more side pages" to (was(pages(1 to sheet(listOf(a)))) to now(pages(2 to sheet(listOf(b)), 1 to sheet(listOf(b, a))))),
                "a box touched since" to (was(sheet(listOf(a)), ",\"textFields\":[{\"id\":\"b1\",\"text\":\"T\",\"updatedAt\":1}]") to
                    now(sheet(listOf(a)), ",\"textFields\":[{\"id\":\"b1\",\"text\":\"T\",\"updatedAt\":9}]")),
                "older is empty" to ("" to next),
            )
            wrong += no.filterValues { famdHoldsAll(it.first, it.second) }.keys.map { "wrong yes, $oldName against $newName: $it" }
            wrong += yes.filterValues { !famdHoldsAll(it.first, it.second) }.keys.map { "wrong no, $oldName against $newName: $it" }
        }
        assertEquals(emptyList(), wrong)
    }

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
            "a page number twice" to (file(pages(1, 1)) to file(pages(1))),
            "a page gone" to (file(pages(1, 2)) to file(pages(1))),
        )
        assertEquals(emptyList(), no.filterValues { famdHoldsAll(it.first, it.second) }.keys.toList())
    }
}
