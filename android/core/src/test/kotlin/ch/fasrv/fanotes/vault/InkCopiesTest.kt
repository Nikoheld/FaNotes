package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.inkJsonBytes
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.fanote.FanoteKind
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.parseInkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * Notes of older versions whose handwriting is only in the drawing record `.fanotes/assets/<id>.json`: shown as on the
 * desktop, written into the note's own file by the next save, and never replaced by a page that lacks its strokes.
 * Every note form, saved as the editors do (`guardDisk`, a text box patch).
 */
class InkCopiesTest {
    private val now = "2026-12-24T10:00:00.000Z"
    private val body = "# Heft\n\nText\n\n<!-- fanotes-ink:heft-1 -->"
    private val record = ".fanotes/assets/heft-1.json"

    /** Strokes told apart by their times: 1, 2, 3 … */
    private fun page(vararg names: Int, at: String = now): InkDocument {
        val session = InkSession(newInkDocument("Heft", "dots", at))
        for (name in names) draw(session, name)
        return session.document.copy(updatedAt = at)
    }
    private fun draw(session: InkSession, name: Int) {
        session.beginStroke()
        for (step in 0..2) session.addSample(StrokePoint(0.2 + step * 0.05, 0.05 + name * 0.02, name * 1000.0 + step * 20, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#2457d6"), now)
    }
    private fun namesOf(document: InkDocument) = document.strokes.map { (it.t(0) / 1000).toInt() }.sorted()
    private fun namesOf(bytes: ByteArray) = namesOf(ch.fasrv.fanotes.famd.readInkRecord(bytes, "Heft"))
    private fun famd(ink: InkDocument?) = serializeFamd(body, emptyFamdPayload(now).also { if (ink != null) it.put("ink", ink.toJson()) }).encodeToByteArray()

    private inner class Fixture(val path: String, files: Map<String, ByteArray>, vaultRecord: ByteArray?) {
        val io = DirectoryVault(Files.createTempDirectory("ink-copies"))
        val archive = path.endsWith(".fanote")
        private fun workspace() = FanoteWorkspace(io, Files.createTempDirectory("work").toFile(), FanoteWorkspaceOptions(generator = FanoteTestVault.generator, deviceName = { "Tablet" }, writable = { true }, now = { 1_766_000_000_000L }))
        private var space = workspace()
        var store = NoteStore(io, deviceName = { "Tablet" }, fanote = space)
        init {
            if (archive) io.write(path, writeFanote(FanoteWriteInput(FanoteKind.MARKDOWN.id, "Heft", now, now, FanoteTestVault.generator, files)).bytes)
            else for ((name, bytes) in files) io.write(name, bytes)
            if (vaultRecord != null) io.write(record, vaultRecord)
        }
        /** The app closed and started again. */
        fun again(): OpenNote {
            if (archive) { space.pack(path); space = workspace() }
            store = NoteStore(io, deviceName = { "Tablet" }, fanote = space)
            return store.readNote(path)
        }
        fun own(): InkDocument? = (if (archive) readFanoteNoteSnapshot(io, path) else NoteStore(io).readNote(path, Long.MAX_VALUE, exact = false, copies = false))?.document
        fun library() = io.read(record)!!
        fun save(note: OpenNote, document: InkDocument, markdown: String = note.markdown) =
            store.save(note, document, markdown, now, guardDisk = true, payloadPatch = { it.put("textFields", parseJson("""[{"id":"tf","x":0.1,"y":0.1,"width":0.3,"text":"Feld","updatedAt":5}]""")) })
    }

    /** Every form of a note without a page of its own; `inner`: what a `.fanote` took along. */
    private fun forms(copy: InkDocument, inner: InkDocument? = null, run: (String, Fixture) -> Unit) {
        val bytes = inkJsonBytes(copy)
        val text = "$body\n".encodeToByteArray()
        val empty = page()
        for ((name, ink) in listOf("no page" to null, "an empty page" to empty)) {
            run(".md + .famd, $name", Fixture("Heft.md", mapOf("Heft.md" to text, "Heft.famd" to famd(ink)), bytes))
            run(".famd, $name", Fixture("Heft.famd", mapOf("Heft.famd" to famd(ink)), bytes))
            val inside = inner?.let { mapOf("assets/heft-1.json" to inkJsonBytes(it)) }.orEmpty()
            run(".fanote, $name", Fixture("Heft.fanote", mapOf("note.md" to text, "note.famd" to famd(ink)) + inside, bytes))
        }
        run(".md alone", Fixture("Heft.md", mapOf("Heft.md" to text), bytes))
        run(".fanote without note.famd", Fixture("Heft.fanote", mapOf("note.md" to text) + inner?.let { mapOf("assets/heft-1.json" to inkJsonBytes(it)) }.orEmpty(), bytes))
    }

    @Test
    fun theStrokesAreShownAndTheNextSaveWritesThemIntoTheNote() = forms(page(1, 2, 3)) { form, f ->
        val note = f.store.readNote(f.path)
        assertFalse(note.inkPending, form)
        assertEquals(listOf(1, 2, 3), namesOf(note.document), form)
        // Typing alone, then a stroke.
        val typed = f.save(note, note.document, note.markdown + "\nMehr")
        assertEquals(listOf(1, 2, 3), namesOf(f.again().document), form)
        assertEquals(listOf(1, 2, 3), namesOf(f.own()!!), "$form, own file")
        val open = f.store.readNote(f.path)
        val session = InkSession(open.document)
        draw(session, 4)
        f.save(open, session.document)
        assertEquals(listOf(1, 2, 3, 4), namesOf(f.again().document), form)
        assertTrue(namesOf(f.library()).containsAll(listOf(1, 2, 3)), "$form, library")
        assertTrue(typed.markdown.contains("Mehr"))
    }

    @Test
    fun ofTwoCopiesTheOneWithAllStrokesCounts() {
        forms(page(1, 2, 3), inner = page(1)) { form, f -> assertEquals(listOf(1, 2, 3), namesOf(f.store.readNote(f.path).document), form) }
        // Older by its time, but it has all of the other.
        forms(page(1), inner = page(1, 2, at = "2026-01-01T00:00:00.000Z")) { form, f -> if (f.archive) assertEquals(listOf(1, 2), namesOf(f.store.readNote(f.path).document), form) }
        // Each has a stroke of its own: the newer is shown, and neither copy is written over.
        forms(page(1, 2), inner = page(1, 3, at = "2026-01-01T00:00:00.000Z")) { form, f ->
            if (!f.archive) return@forms
            val note = f.store.readNote(f.path)
            assertEquals(listOf(1, 2), namesOf(note.document), form)
            f.save(note, note.document)
            f.again()
            assertEquals(listOf(1, 3), namesOf(openFanote(f.io.read(f.path)!!).read("assets/heft-1.json")), form)
            assertEquals(listOf(1, 2), namesOf(f.library()), form)
        }
    }

    @Test
    fun aPageReadWithoutTheStrokesNeverReplacesTheCopy() = forms(page(1, 2, 3)) { form, f ->
        // As a caller that builds the note itself, or read it before the copy arrived.
        val note = f.store.readNote(f.path).copy(document = page(), inkFromCopy = false)
        runCatching { f.save(note, page(9)) }
        assertEquals(listOf(1, 2, 3), namesOf(f.library()), form)
    }

    @Test
    fun aCopyThatCannotBeReadStopsTheSave() = forms(page(1)) { form, f ->
        val broken = "{\"schemaVersion\":1,\"strokes\":[{\"poi".encodeToByteArray()
        f.io.write(record, broken)
        val note = f.store.readNote(f.path)
        assertTrue(note.inkPending, form)
        assertFailsWith<IllegalStateException>(form) { f.save(note, page(9)) }
        assertContentEquals(broken, f.library(), form)
    }

    @Test
    fun whatThePersonErasesStaysErased() = forms(page(1, 2)) { form, f ->
        val note = f.store.readNote(f.path)
        val session = InkSession(note.document)
        session.clearInk(now)
        val saved = f.save(note, session.document)
        val back = f.again()
        assertEquals(emptyList(), namesOf(back.document), form)
        // The sign the desktop looks for (ink-save-guard.cjs, inkHistoryHasSteps); it goes with the next stroke.
        assertTrue(emptiedOnPurpose(f.own()!!), form)
        assertTrue(saved.path == f.path)
        val more = InkSession(back.document)
        draw(more, 5)
        f.save(back, more.document)
        val last = f.again()
        assertEquals(listOf(5), namesOf(last.document), form)
        assertFalse(emptiedOnPurpose(last.document), form)
        // The erased page is in the note's history.
        assertTrue(f.io.walkFiles().any { it.path.startsWith(".fanotes/history/") }, form)
    }

    @Test
    fun aNoteThatNeverHadAPageGetsNoSign() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(null)), null)
        val note = f.store.readNote(f.path)
        f.save(note, note.document, note.markdown + "\nMehr")
        assertFalse(emptiedOnPurpose(f.own()!!))
    }

    /** The original has its own page, its copy only the shared record: the copy shows it, and its saves leave the original alone. */
    @Test
    fun aSaveInTheCopyLeavesTheOriginalAlone() {
        for (original in listOf("Alt.md", "Alt.fanote")) {
            val text = "$body\n".encodeToByteArray()
            val f = Fixture("Heft.md", mapOf("Heft.md" to text, "Heft.famd" to famd(null)), inkJsonBytes(page(1, 2)))
            if (original == "Alt.md") { f.io.write("Alt.md", text); f.io.write("Alt.famd", famd(page(1, 2))) }
            else f.io.write(original, writeFanote(FanoteWriteInput(FanoteKind.MARKDOWN.id, "Alt", now, now, FanoteTestVault.generator, mapOf("note.md" to text, "note.famd" to famd(page(1, 2))))).bytes)
            val note = f.store.readNote(f.path)
            assertEquals(listOf(1, 2), namesOf(note.document), original)
            f.save(note, page(1, 2, 9))
            assertEquals(listOf(1, 2), namesOf(f.library()), original)
            assertEquals(listOf(1, 2), namesOf(f.store.readNote(original).document), original)
            assertEquals(listOf(1, 2, 9), namesOf(f.again().document), original)
        }
    }

    /** Copied while the handwriting was only in the record: both notes name it, and it may be all the original has. */
    @Test
    fun aSaveInTheCopyLeavesTheOriginalsOnlyRecordAlone() {
        val text = "$body\n".encodeToByteArray()
        for (erase in listOf(false, true)) {
            val f = Fixture("Kopie.md", mapOf("Kopie.md" to text, "Heft.md" to text), inkJsonBytes(page(1, 2)))
            val before = f.library()
            var note = f.store.readNote("Kopie.md")
            assertEquals(listOf(1, 2), namesOf(note.document))
            // Typing first (the page is then its own), then the change, also after a restart.
            note = f.save(note, note.document, note.markdown + "\nMehr")
            assertEquals(listOf(1, 2), namesOf(f.library()))
            repeat(2) { round ->
                val session = InkSession(note.document)
                if (erase) session.clearInk(now) else draw(session, 8 + round)
                f.save(note, session.document)
                note = f.again()
                assertEquals(listOf(1, 2), namesOf(f.library()), "erase $erase, round $round")
            }
            assertEquals(if (erase) emptyList() else listOf(1, 2, 8, 9), namesOf(note.document))
            assertEquals(listOf(1, 2), namesOf(f.store.readNote("Heft.md").document), "the original")
            assertEquals(namesOf(before), namesOf(f.library()))
        }
    }

    @Test
    fun theTrashNeverTakesTheRecordAnotherNoteNeeds() {
        val text = "$body\n".encodeToByteArray()
        for (folder in listOf(false, true)) {
            val copy = if (folder) "Ordner/Kopie.md" else "Kopie.md"
            val f = Fixture("Heft.md", mapOf("Heft.md" to text, copy to text), inkJsonBytes(page(1, 2)))
            f.store.trashEntry(copy.substringBefore('/'), "weg-1", now)
            assertEquals(listOf(1, 2), namesOf(f.store.readNote("Heft.md").document), "trashed, folder $folder")
            f.store.emptyTrash()
            assertEquals(listOf(1, 2), namesOf(f.store.readNote("Heft.md").document), "emptied, folder $folder")
        }
    }

    /** The record is written again while the note is in the trash: the newer one stays, and nothing of the older is lost. */
    @Test
    fun aRestoreNeverWritesAnOlderRecordOverANewerOne() {
        val text = "$body\n".encodeToByteArray()
        fun trashed(): Fixture = Fixture("Heft.md", mapOf("Heft.md" to text), inkJsonBytes(page(1, 2))).also { it.store.trashEntry("Heft.md", "weg-1", now) }
        val same = trashed()
        same.store.restoreTrash("weg-1")
        assertEquals(listOf(1, 2), namesOf(same.store.readNote("Heft.md").document))
        assertEquals(emptyList(), same.store.listTrash())
        val more = trashed()
        more.io.write(record, inkJsonBytes(page(1, 2, 3)))
        more.store.restoreTrash("weg-1")
        assertEquals(listOf(1, 2, 3), namesOf(more.library()))
        assertEquals(emptyList(), more.store.listTrash())
        val other = trashed()
        other.io.write(record, inkJsonBytes(page(1, 7)))
        other.store.restoreTrash("weg-1")
        assertEquals(listOf(1, 7), namesOf(other.library()))
        assertEquals(listOf(1, 2), namesOf(other.io.read(".fanotes/trash/weg-1/$record")!!), "what only the trash has stays there")
        // A trash of an older version moved the record: it comes back.
        val old = trashed()
        old.io.delete(record)
        old.store.restoreTrash("weg-1")
        assertEquals(listOf(1, 2), namesOf(old.library()))
    }

    @Test
    fun aRecordFromAnotherDeviceIsNotTakenBack() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(page(1))), inkJsonBytes(page(1)))
        val note = f.store.readNote(f.path)
        // The sync brings the desktop's record with a stroke more, before the .famd that belongs to it.
        f.io.write(record, inkJsonBytes(page(1, 7)))
        f.save(note, page(1, 2))
        assertEquals(listOf(1, 7), namesOf(f.library()))
        assertEquals(listOf(1, 2), namesOf(f.own()!!))
        // Later saves of the same page keep to their own record.
        f.io.write(record, inkJsonBytes(page(1, 2)))
        f.save(f.again(), page(1, 2, 3))
        assertEquals(listOf(1, 2, 3), namesOf(f.library()))
    }

    /**
     * The web client reads the record its ink line names and nothing else: it has every change of the note, also after a
     * restart, and with the text of an editor that still has the old line. The record it was found in stays as it is.
     */
    @Test
    fun theRecordTheNoteNamesFollowsItsPage() = forms(page(1, 2, 3)) { form, f ->
        if (f.archive) return@forms
        fun named() = Regex("fanotes-ink:([\\w-]+)").find(f.io.read(f.path)!!.decodeToString())!!.groupValues[1]
        fun web() = parseInkDocument(parseJson(f.io.read(".fanotes/assets/${named()}.json")!!.decodeToString()) as JsonValue.Obj, "Heft", "dots", now)
        val note = f.store.readNote(f.path)
        val editor = note.markdown
        var open = f.save(note, note.document, editor + "\nMehr")
        assertEquals(listOf(1, 2, 3), namesOf(web()), form)
        val own = named()
        assertTrue(own != "heft-1", form)
        open = f.save(open, page(1, 2, 3, 4), editor + "\nMehr")
        assertEquals(own, named(), form)
        assertEquals(listOf(1, 2, 3, 4), namesOf(web()), form)
        open = f.again()
        assertEquals(own, open.inkId, form)
        open = f.save(open, page(2, 4))
        assertEquals(listOf(2, 4), namesOf(web()), form)
        // Erased, and not back after a restart, with the full old record still beside it.
        f.save(f.again(), page())
        assertEquals(emptyList(), namesOf(web()), form)
        assertTrue(emptiedOnPurpose(web()), form)
        assertEquals(emptyList(), namesOf(f.again().document), form)
        assertTrue(emptiedOnPurpose(f.own()!!), form)
        assertEquals(listOf(1, 2, 3), namesOf(f.library()), form)
    }

    /** The first save writes the page, the text and the new record one after the other; the app may end at any of them. */
    @Test
    fun anEndDuringTheFirstSaveLeavesAReadableNoteWithAllStrokes() {
        var landed = 0
        var step = 0
        while (landed < 5 && step < 40) {
            landed = 0
            forms(page(1, 2, 3)) { form, f ->
                if (f.archive) return@forms
                var left = step
                val ending = object : VaultIo by f.io {
                    override fun write(path: String, bytes: ByteArray) { if (left-- <= 0) throw java.io.IOException("ended"); f.io.write(path, bytes) }
                }
                val store = NoteStore(ending, deviceName = { "Tablet" })
                val note = store.readNote(f.path)
                val session = InkSession(note.document).also { draw(it, 4) }
                runCatching { store.save(note, session.document, note.markdown + "\nMehr", now, guardDisk = true) }
                if (left >= 0) landed++
                val open = f.again()
                assertTrue(namesOf(open.document) in listOf(listOf(1, 2, 3), listOf(1, 2, 3, 4)), "$form, ended at $step: ${namesOf(open.document)}")
                assertFalse(open.inkPending, form)
                // And the note goes on from there.
                val more = InkSession(open.document).also { draw(it, 5) }
                f.save(open, more.document)
                assertEquals(namesOf(more.document), namesOf(f.again().document), "$form, ended at $step")
                assertTrue(namesOf(f.library()).containsAll(listOf(1, 2, 3)), form)
            }
            step++
        }
        assertTrue(landed > 0, "a save without an end was reached")
    }

    @Test
    fun undoAndTypingRightAfterTheFirstSaveKeepOneInkLine() = forms(page(1, 2, 3)) { form, f ->
        val note = f.store.readNote(f.path)
        val session = InkSession(note.document).also { draw(it, 4) }
        val saved = f.save(note, session.document, note.markdown)
        session.undo()
        // The editor still has the text it opened, and it typed on while the save ran: only the disk stamp is new to it.
        f.save(note.copy(diskStamp = saved.diskStamp), session.document, note.markdown.replace("Text", "Text getippt"))
        val open = f.again()
        assertEquals(listOf(1, 2, 3), namesOf(open.document), form)
        assertTrue(open.markdown.contains("Text getippt"), form)
        assertEquals(1, Regex("fanotes-ink:").findAll(open.markdown).count(), form)
        assertEquals(saved.inkId, open.inkId, form)
        assertTrue(f.io.walkFiles().none { it.path.contains("Konflikt", ignoreCase = true) || it.path.contains("conflict", ignoreCase = true) }, form)
    }

    /** A copied note with a page of its own that still shares the record: what is erased there can be brought back. */
    @Test
    fun strokesTakenFromARecordOfAnotherRunAreInTheHistoryFirst() {
        for (path in listOf("Heft.md", "Heft.famd")) for (fails in listOf(false, true)) {
            val own = mapOf("Heft.famd" to famd(page(1, 2, 3))) + if (path == "Heft.md") mapOf("Heft.md" to "$body\n".encodeToByteArray()) else emptyMap()
            val f = Fixture(path, own, inkJsonBytes(page(1, 2, 3)))
            // An entry from just now: the usual pace would leave the next one out.
            recordNoteHistoryBytes(f.io, path, "vorher".encodeToByteArray())
            val io = object : VaultIo by f.io {
                override fun write(path: String, bytes: ByteArray) { if (fails && path.startsWith(".fanotes/history/")) throw java.io.IOException("full"); f.io.write(path, bytes) }
            }
            val store = NoteStore(io, deviceName = { "Tablet" })
            val before = listNoteHistory(f.io, path).size
            val saved = store.save(store.readNote(path), page(1), body, now, guardDisk = true)
            assertEquals(listOf(1), namesOf(f.own()!!), path)
            if (fails) { assertEquals(listOf(1, 2, 3), namesOf(f.library()), path); continue }
            assertEquals(listOf(1), namesOf(f.library()), path)
            val entries = listNoteHistory(f.io, path)
            assertEquals(before + 1, entries.size, path)
            val file = f.io.walkFiles().map { it.path }.single { it.contains(entries.first().id) && it.endsWith(".famd") }
            assertEquals(listOf(1, 2, 3), namesOf(ch.fasrv.fanotes.famd.readFamdForEdit(f.io.read(file)!!, "Heft", null).document), path)
            // Once: from here on the record is this app's own.
            store.save(saved, page(), body, now, guardDisk = true)
            assertEquals(before + 1, listNoteHistory(f.io, path).size, path)
            assertEquals(emptyList(), namesOf(f.library()), path)
        }
    }

    /** Every save asks about the record, also for a page of many thousand strokes: it is read once per run, stroke by stroke. */
    @Test
    fun theRecordIsReadOncePerRunAndNeverAsASecondPage() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(page(1))), null)
        f.save(f.store.readNote(f.path), page(1, 2, 3))
        var reads = 0
        val io = object : VaultIo by f.io {
            override fun read(path: String): ByteArray? { if (path == record) reads++; return f.io.read(path) }
        }
        // The app started again, with memory for the record's bytes and not for a second page.
        val store = NoteStore(io, deviceName = { "Tablet" }, noteReadLimit = { f.library().size / 3L })
        var note = store.readNote(f.path, Long.MAX_VALUE)
        for (next in listOf(page(1, 2, 3, 4), page(1, 2), page(1, 2, 5))) {
            note = store.save(note, next, note.markdown, now, guardDisk = true)
            assertEquals(namesOf(next), namesOf(f.library()))
            assertEquals(1, reads)
        }
        // Another device's record is looked at once more, and left alone from then on.
        f.io.write(record, inkJsonBytes(page(1, 2, 5, 7)))
        repeat(2) {
            note = store.save(note, page(1, 2, 5, 8 + it), note.markdown, now, guardDisk = true)
            assertEquals(listOf(1, 2, 5, 7), namesOf(f.library()))
        }
        assertTrue(reads <= 2, "$reads")
    }

    /**
     * A page and its record as the desktop wrote them (electron/famd.cjs, v2): the page has rounded places, folded sections with
     * strokes, and a stroke this app cannot draw. It is one page, so the record follows the next save.
     */
    @Test
    fun theDesktopsOwnPairIsOnePage() {
        fun file(name: String) = javaClass.getResourceAsStream("/famd/library-pair/$name")!!.readBytes()
        val f = Fixture("Heft.famd", mapOf("Heft.famd" to file("Heft.famd")), file("heft-1.json"))
        val note = f.store.readNote(f.path)
        assertFalse(note.inkFromCopy)
        val stored = parseInkDocument(parseJson(f.library().decodeToString()) as JsonValue.Obj, "Heft", "dots", now)
        assertEquals(listOf(1, 3), namesOf(stored))
        assertEquals(1, stored.opaqueStrokes.size)
        // Stored differently, or this would test nothing.
        assertTrue(stored.toJson().stringify() != note.document.toJson().stringify())
        val session = InkSession(note.document).also { draw(it, 9) }
        f.save(note, session.document)
        assertTrue(9 in namesOf(f.library()))
        val text = f.library().decodeToString()
        for (time in listOf("2049.8", "4049.8", "5049.8")) assertTrue(text.contains("\"t\":$time"), "the stroke at $time")
        // A record with a folded stroke more is another page.
        val more = file("heft-1.json").decodeToString().replace("\"t\":5000,", "\"t\":7000,")
        f.io.write(record, more.encodeToByteArray())
        f.save(f.again(), page(1))
        assertEquals(more, f.library().decodeToString())
    }

    /** A record left alone is looked at again when the page gets the stroke that was missing, here from another device. */
    @Test
    fun aRecordLeftAloneFollowsAgainWhenThePageHasItsStrokes() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(page(1))), inkJsonBytes(page(1, 7)))
        f.save(f.store.readNote(f.path), page(1, 2))
        assertEquals(listOf(1, 7), namesOf(f.library()))
        // Its page arrives after its record; the same store reads the note again.
        f.io.write("Heft.famd", famd(page(1, 2, 7)))
        f.save(f.store.readNote(f.path), page(1, 2, 7, 8))
        assertEquals(listOf(1, 2, 7, 8), namesOf(f.library()))
    }

    /** What the editors mark for the sync covers the record the next save writes. */
    @Test
    fun theOpenNoteNamesTheRecordItsSaveWrites() = forms(page(1, 2)) { form, f ->
        val note = f.store.readNote(f.path)
        val saved = f.save(note, page(1, 2, 3))
        assertTrue(note.inkRecordPaths().containsAll(saved.inkRecordPaths()), form)
        if (!f.archive) assertTrue(saved.inkRecordPaths().single().let { it != record && f.io.exists(it) }, form)
    }

    /** Erased, then typed in: the second save must not drop the sign the first one wrote, or the old strokes are back. */
    @Test
    fun erasedStaysErasedAfterFurtherSaves() = forms(page(1, 2, 3)) { form, f ->
        var note = f.store.readNote(f.path)
        val session = InkSession(note.document).also { it.clearInk(now) }
        note = f.save(note, session.document)
        for (text in listOf("eins", "zwei")) note = f.save(note, session.document, note.markdown.replace("Text", text))
        val open = f.again()
        assertTrue(emptiedOnPurpose(f.own()!!), form)
        assertEquals(emptyList(), namesOf(open.document), form)
        f.save(open, open.document, open.markdown.replace("zwei", "drei"))
        assertEquals(emptyList(), namesOf(f.again().document), form)
        // Drawn on again, the sign goes.
        val drawn = f.store.readNote(f.path)
        f.save(drawn, page(5))
        assertEquals(listOf(5), namesOf(f.again().document), form)
        assertFalse(emptiedOnPurpose(f.own()!!), form)
    }

    /** More points than a JSON tree may have nodes: shown from the record, kept, and the record follows. */
    @Test
    fun aLargeRecordIsShownAndFollowsItsNote() {
        val points = List(60) { StrokePoint(0.05 + it * 0.014, 0.3, it * 8.0, 0.5, 0.0, 0.0, "pen") }
        val large = page().copy(strokes = List(3_000) { n -> ch.fasrv.fanotes.ink.InkStroke(points.map { it.copy(t = it.t + n * 1000.0) }, 3.0, true, "#202333") })
        val f = Fixture("Heft.fanote", mapOf("note.md" to "$body\n".encodeToByteArray(), "note.famd" to famd(page()), "assets/heft-1.json" to inkJsonBytes(large)), null)
        fun inner() = openFanote(f.io.read(f.path)!!).read("assets/heft-1.json")
        val note = f.store.readNote(f.path)
        assertEquals(3_000, note.document.strokes.size)
        f.save(note, large.copy(strokes = large.strokes + page(9).strokes))
        val open = f.again()
        assertEquals(3_001, open.document.strokes.size)
        assertEquals(3_001, namesOf(inner()).size)
        f.save(open, open.document.copy(strokes = open.document.strokes.drop(1)))
        f.again()
        assertEquals(3_000, namesOf(inner()).size)
        // Without the memory for it the note is not loaded: nothing is empty and editable.
        val loose = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray()), inkJsonBytes(large))
        val refused = loose.store.readNote(loose.path, 1L shl 20)
        assertTrue(refused.inkTooLarge)
        assertFailsWith<IllegalStateException> { loose.save(refused, page(1)) }
        assertEquals(3_000, namesOf(loose.library()).size)
    }

    /** The note is open from its record when its own page arrives: neither is lost, whichever is there first. */
    @Test
    fun aPageThatArrivesLateIsNeverWrittenOver() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray()), inkJsonBytes(page(1, 2)))
        val note = f.store.readNote(f.path)
        val late = famd(page(1, 2, 9))
        f.io.write("Heft.famd", late)
        val conflict = assertFailsWith<NoteChangedOnDiskException> { f.save(note, page(1, 2, 5)) }
        assertContentEquals(late, f.io.read("Heft.famd"))
        assertEquals(listOf(1, 2, 5), namesOf(f.store.readNote(conflict.conflictPath).document))
        assertEquals(listOf(1, 2, 9), namesOf(f.again().document))
    }

    /** With no memory to look at the record, the save goes on and leaves it. */
    @Test
    fun aRecordTooLargeForTheFreeMemoryIsLeftAsItIs() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(page(1))), inkJsonBytes(page(1)))
        val store = NoteStore(f.io, deviceName = { "Tablet" }, noteReadLimit = { 1L })
        store.save(store.readNote(f.path, Long.MAX_VALUE), page(1, 2), body, now, guardDisk = true)
        assertEquals(listOf(1), namesOf(f.library()))
        assertEquals(listOf(1, 2), namesOf(f.own()!!))
    }

    /** A record this note made is its own mirror, and every save keeps it in line, without a look at any other note. */
    @Test
    fun theRecordOfANewNoteFollowsItsPage() {
        val io = DirectoryVault(Files.createTempDirectory("ink-copies-new"))
        var walks = 0
        val counted = object : VaultIo by io { override fun walkFiles() = io.walkFiles().also { walks++ } }
        val store = NoteStore(counted)
        var note = store.readNote(store.createMarkdown("", "Neu"))
        walks = 0
        for (names in listOf(intArrayOf(1), intArrayOf(1, 2), intArrayOf(2))) {
            note = store.save(note, page(*names), "Neu\n", now, guardDisk = true)
            assertEquals(names.toList(), namesOf(io.read(".fanotes/assets/${note.inkId}.json")!!))
        }
        assertEquals(0, walks)
    }

    /** Stamps as the desktop stores them (`commitStampStroke`): one point, no pressure, what they are in fields of their own. */
    private fun stamp(own: String, size: Int = 160, seed: Int? = null, x: Double = 0.5) = parseJson(
        """{"points":[{"x":$x,"y":0.4,"t":0,"pressure":0.5,"tiltX":0,"tiltY":0,"pointerType":"pen"}],"baseWidth":$size,"pressureEnabled":false,"color":"#111827","purpose":"art","brush":"fineliner","colorEffect":"solid","opacity":1,${seed?.let { "\"textureSeed\":$it," }.orEmpty()}$own}""",
    )
    private fun graph(formula: String, path: String) = """"graphExpression":"$formula","graphXMin":-5,"graphXMax":5,"graphPaths":["$path"],"figureLineWidth":2,"symbolRotation":0"""
    private fun figure(id: String, param: String) = """"figureId":"$id","figureParams":{$param},"figureLineWidth":2,"figurePaths":["M2 2L22 22"],"symbolRotation":0"""
    private fun stamped(vararg strokes: JsonValue): InkDocument {
        val ink = page().toJson().also { it.put("strokes", JsonValue.Arr(strokes.toMutableList())) }
        return parseInkDocument(ink, "Heft", "dots", now)
    }
    private val square = graph("x^2", "M2 2L12 20L22 2")

    @Test
    fun aRecordWithAnotherStampIsNeverReplaced() {
        val pairs = linkedMapOf(
            "formula" to (stamp(square) to stamp(graph("x^3", "M2 22L12 12L22 2"))),
            "range" to (stamp(square) to stamp(square.replace("-5", "-9"))),
            "figure" to (stamp(figure("unit-circle", "\"angle\":30")) to stamp(figure("triangle", "\"angle\":30"))),
            "figure's numbers" to (stamp(figure("triangle", "\"a\":3,\"b\":4")) to stamp(figure("triangle", "\"a\":3,\"b\":5"))),
            "size" to (stamp(square) to stamp(square, size = 240)),
            "two placed one after the other" to (stamp(square, seed = 1200345) to stamp(square, seed = 9400121)),
            "symbol this app does not know" to (stamp(""""symbolId":"new-1"""") to stamp(""""symbolId":"new-2"""")),
            "fill" to (stamp(""""layerId":"a"""", seed = 5) to stamp(""""layerId":"a"""", seed = 6)),
            "stroke without points" to (parseJson("""{"points":[],"color":"#111827","note":"a"}""") to parseJson("""{"points":[],"color":"#111827","note":"b"}""")),
        )
        val replaced = ArrayList<String>()
        for ((what, pair) in pairs) for (path in listOf("Heft.md", "Heft.fanote")) {
            val (inPage, inRecord) = pair
            val own = famd(stamped(inPage))
            val text = "$body\n".encodeToByteArray()
            val old = inkJsonBytes(stamped(inRecord))
            val f = if (path == "Heft.md") Fixture(path, mapOf("Heft.md" to text, "Heft.famd" to own), old)
            else Fixture(path, mapOf("note.md" to text, "note.famd" to own, "assets/heft-1.json" to old), null)
            val note = f.store.readNote(path)
            val session = InkSession(note.document).also { draw(it, 7) }
            f.save(note, session.document)
            f.again()
            val now = if (f.archive) openFanote(f.io.read(path)!!).read("assets/heft-1.json") else f.library()
            if (!old.contentEquals(now)) replaced += "$what in $path"
        }
        assertEquals(emptyList(), replaced)
    }

    @Test
    fun oneOfTwoStampsTwiceInThePageIsNotBoth() {
        val a = stamp(square)
        val b = stamp(graph("x^3", "M2 22L12 12L22 2"))
        val old = inkJsonBytes(stamped(a, b))
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(stamped(a, a))), old)
        val note = f.store.readNote("Heft.md")
        f.save(note, note.document, note.markdown + "\nMehr")
        assertContentEquals(old, f.library())
    }

    @Test
    fun aStampIsTheSameWhereverItIsAndHoweverItIsWritten() {
        val turned = JsonValue.Obj().also { out -> (stamp(square, seed = 77, x = 0.25) as JsonValue.Obj).fields.entries.reversed().forEach { (key, value) -> out.put(key, value) } }
        for ((one, other) in listOf(stamp(square, seed = 77) to turned, stamp(""""symbolId":"star","symbolRotation":0""", seed = 1) to stamp(""""symbolId":"star""""))) {
            val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(stamped(one))), inkJsonBytes(stamped(other)))
            val note = f.store.readNote("Heft.md")
            val session = InkSession(note.document).also { draw(it, 7) }
            f.save(note, session.document)
            assertEquals(2, parseInkDocument(parseJson(f.library().decodeToString()) as JsonValue.Obj, "Heft", "dots", now).strokes.size)
        }
    }

    @Test
    fun aStampInAFoldedSectionHasTheSameName() {
        fun folded(stamp: JsonValue) = page().toJson().also {
            it.put("sections", parseJson("""[{"id":"s","hidden":{"strokes":[${stamp.stringify()}],"sections":[]}}]"""))
        }
        for ((other, follows) in listOf(stamp(square, seed = 77, x = 0.1) to true, stamp(graph("x^3", "M2 22L12 12L22 2"), seed = 77) to false)) {
            val old = folded(other).stringify().encodeToByteArray()
            val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(stamped(stamp(square, seed = 77)))), old)
            val note = f.store.readNote("Heft.md")
            f.save(note, note.document, note.markdown + "\nMehr")
            assertEquals(follows, !old.contentEquals(f.library()), "same: $follows")
        }
    }

    /** Record and page have the same stamp, and the page grew since: the record goes on following the note. */
    @Test
    fun theRecordOfAGrownPageWithAStampFollows() {
        val text = "$body\n".encodeToByteArray()
        // Placed on the desktop, on the tablet, and one that the desktop fitted to another window on a PDF.
        for ((what, inRecord, inPage) in listOf(
            Triple("with a seed", stamp(square, seed = 77), stamp(square, seed = 77)),
            Triple("without a seed", stamp(square), stamp(square)),
            Triple("fitted", stamp(square, seed = 77), stamp(square.replace("\"figureLineWidth\":2", "\"figureLineWidth\":1.2345"), size = 97, seed = 77)),
        )) {
            val before = stamped(inPage)
            val grown = ch.fasrv.fanotes.ink.growDocument(before, before.sourceWidth - 5, before.sourceHeight - 5).document
            assertTrue(grown.sourceHeight > before.sourceHeight && grown.strokes[0].y(0) != before.strokes[0].y(0), what)
            val v2 = serializeFamd(body, emptyFamdPayload(now).also { it.put("ink", grown.toJson()) }, "v2").encodeToByteArray()
            val f = Fixture("Heft.md", mapOf("Heft.md" to text, "Heft.famd" to v2), inkJsonBytes(stamped(inRecord)))
            val note = f.store.readNote("Heft.md")
            val session = InkSession(note.document).also { draw(it, 7) }
            f.save(note, session.document)
            assertEquals(2, ch.fasrv.fanotes.famd.readInkRecord(f.library(), "Heft").strokes.size, what)
        }
    }

    /** A fill as this app stores it (`commitFill`): no times, no seed. [at]: its corner, [tall]: its height, in px of a sheet of 900 x 1273. */
    private fun fill(at: Double, tall: Double, time: Int = 0) = (0 until 40).joinToString(",", """{"points":[""", """],"baseWidth":1,"pressureEnabled":false,"color":"#2457d6","purpose":"art","brush":"fill","colorEffect":"solid","opacity":1}""") { step ->
        val turn = step * Math.PI / 20
        """{"x":${(at + 100 + 97.3 * Math.cos(turn)) / 900},"y":${(at + 200 + tall * Math.sin(turn)) / 1273},"t":${time * (step + 1)},"pressure":0.5,"tiltX":0,"tiltY":0,"pointerType":"pen"}"""
    }.let { parseJson(it) }

    @Test
    fun aRecordWithAnotherFillIsNeverReplaced() {
        val a = fill(100.0, 80.0)
        for ((what, inPage, inRecord) in listOf(
            Triple("other outline", listOf(a), listOf(fill(100.0, 120.0))),
            Triple("other place", listOf(a), listOf(fill(160.0, 80.0))),
            Triple("one of two twice in the page", listOf(a, a), listOf(a, fill(160.0, 80.0))),
        )) {
            val old = inkJsonBytes(stamped(*inRecord.toTypedArray()))
            val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(stamped(*inPage.toTypedArray()))), old)
            // The second save asks what was missing the first time.
            var note = f.store.readNote("Heft.md")
            for (name in 7..8) {
                val session = InkSession(note.document).also { draw(it, name) }
                note = f.save(note, session.document)
                assertContentEquals(old, f.library(), what)
            }
        }
    }

    @Test
    fun theRecordOfAPageWithFillsFollowsAfterAGrowAtTheBottom() {
        // Many fills, so that some points lie where rounding turns; the sheet's size stored last, as another writer may.
        val fills = (0 until 12).map { fill(20.0 + it * 13.37, 60.0 + it) }.toTypedArray()
        val before = stamped(*fills)
        val grown = ch.fasrv.fanotes.ink.growInkPage(before, before.sourceWidth, 9000.0, 0.0, 0.0)
        val v2 = serializeFamd(body, emptyFamdPayload(now).also { it.put("ink", grown.toJson()) }, "v2").encodeToByteArray()
        val stored = before.toJson().also { ink -> val height = ink["sourceHeight"]!!; ink.fields.remove("sourceHeight"); ink.put("sourceHeight", height) }
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to v2), stored.stringify().encodeToByteArray())
        val note = f.store.readNote("Heft.md")
        val session = InkSession(note.document).also { draw(it, 7) }
        f.save(note, session.document)
        assertEquals(13, ch.fasrv.fanotes.famd.readInkRecord(f.library(), "Heft").strokes.size)
    }

    @Test
    fun aStrokeWithTimesIsTheSameWhereverItIs() {
        val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(stamped(fill(100.0, 80.0, time = 8)))), inkJsonBytes(stamped(fill(160.0, 80.0, time = 8))))
        val note = f.store.readNote("Heft.md")
        val session = InkSession(note.document).also { draw(it, 7) }
        f.save(note, session.document)
        assertEquals(2, ch.fasrv.fanotes.famd.readInkRecord(f.library(), "Heft").strokes.size)
    }

    /** A record passed over for lack of memory is asked for again when there is more, and not read at every save until then. */
    @Test
    fun aRecordPassedOverForMemoryFollowsOnceThereIsEnough() {
        for (ranOut in listOf(false, true)) {
            val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(page(1))), inkJsonBytes(page(1)))
            var limit = if (ranOut) 1_000_000L else 1L
            var full = ranOut
            var reads = 0
            val io = object : VaultIo by f.io {
                override fun read(path: String): ByteArray? { if (path == record) { reads++; if (full) throw OutOfMemoryError("test") }; return f.io.read(path) }
            }
            val store = NoteStore(io, deviceName = { "Tablet" }, noteReadLimit = { limit })
            var note = store.readNote(f.path, Long.MAX_VALUE)
            for (last in 2..5) note = store.save(note, page(*(1..last).toList().toIntArray()), body, now, guardDisk = true)
            assertEquals(listOf(1), namesOf(f.library()), "ran out: $ranOut")
            assertEquals(if (ranOut) 1 else 0, reads, "ran out: $ranOut")
            limit = 2_000_000L
            full = false
            store.save(note, page(1, 2, 3, 4, 5, 6), body, now, guardDisk = true)
            assertEquals((1..6).toList(), namesOf(f.library()), "ran out: $ranOut")
        }
    }

    /** The same outline drawn in another way is another stroke, unless its times tell it is the same one. */
    @Test
    fun howAStrokeWithoutTimesIsDrawnCounts() {
        for ((from, to) in listOf("\"brush\":\"fill\"" to "\"brush\":\"marker\"", "\"baseWidth\":1," to "\"baseWidth\":4,", "\"opacity\":1}" to "\"opacity\":0.4}", ",\"opacity\":1}" to "}")) {
            for (time in listOf(0, 8)) {
                val stroke = fill(100.0, 80.0, time)
                val other = parseJson(stroke.stringify().replace(from, to))
                assertTrue(other.stringify() != stroke.stringify(), to)
                val old = inkJsonBytes(stamped(other))
                val f = Fixture("Heft.md", mapOf("Heft.md" to "$body\n".encodeToByteArray(), "Heft.famd" to famd(stamped(stroke))), old)
                val note = f.store.readNote("Heft.md")
                val session = InkSession(note.document).also { draw(it, 7) }
                f.save(note, session.document)
                assertEquals(time > 0 || to == "}", !old.contentEquals(f.library()), "$to, time $time")
            }
        }
    }
}
