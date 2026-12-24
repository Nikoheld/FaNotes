package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FamdIntegrity
import ch.fasrv.fanotes.famd.FamdTooLargeException
import ch.fasrv.fanotes.famd.MAX_FAMD_PAYLOAD_CHARS
import ch.fasrv.fanotes.famd.MAX_SYNC_DOCUMENT_BYTES
import ch.fasrv.fanotes.famd.NoteSyncKind
import ch.fasrv.fanotes.famd.famdIntegrity
import ch.fasrv.fanotes.famd.identitySyncBytes
import ch.fasrv.fanotes.famd.noteSyncKind
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.ink.GROW_STEP_X
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.WRITE_CAP_HEIGHT
import ch.fasrv.fanotes.ink.WRITE_CAP_WIDTH
import ch.fasrv.fanotes.ink.growDocument
import ch.fasrv.fanotes.ink.growPageFromMark
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.toJson
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonArray
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.sync.BusyPaths
import java.nio.file.Files
import java.nio.file.Path
import kotlin.io.path.name
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Nothing may leave a note unreadable, short, or overwritten by a version this device never saw. */
class NoteIntegrityTest {
    private val now = "2026-12-01T08:00:00.000Z"

    private fun stroke(session: InkSession, x: Double, y: Double) {
        session.beginStroke()
        session.addSample(StrokePoint(x, y, 1.0, 0.6, 0.0, 0.0, "pen"))
        session.addSample(StrokePoint(x + 0.05, y + 0.01, 9.0, 0.6, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(color = "#2457d6"), now)
    }

    private fun tempFiles(root: Path): List<String> =
        Files.walk(root).use { stream -> stream.filter { it.name.endsWith(".tmp") }.map { it.name }.toList() }

    @Test
    fun aPayloadOverTheCapIsRefusedAndTheOldNoteStays() {
        val root = Files.createTempDirectory("fanotes-cap")
        val store = NoteStore(DirectoryVault(root))
        val path = store.createInkNote("", "Gross")
        val famd = root.resolve("Gross.famd")
        val before = Files.readAllBytes(famd)
        val beforeMd = Files.readAllBytes(root.resolve(path))
        val note = store.readNote(path)
        // Another client's key that alone passes what any reader accepts.
        val huge = note.copy(payload = JsonValue.Obj(LinkedHashMap(note.payload.fields)).put("futureBlob", jsonString("a".repeat(MAX_FAMD_PAYLOAD_CHARS))))
        assertFailsWith<FamdTooLargeException> { store.save(huge, note.document, note.markdown + "\nmehr", now, guardDisk = true) }
        assertContentEquals(before, Files.readAllBytes(famd))
        assertContentEquals(beforeMd, Files.readAllBytes(root.resolve(path)))
        assertNotNull(store.readNote(path).payload.obj("ink"))
        assertEquals(emptyList(), tempFiles(root))
    }

    @Test
    fun aCrashBetweenTempWriteAndRenameLeavesTheOldFileValid() {
        val root = Files.createTempDirectory("fanotes-crash")
        val vault = DirectoryVault(root)
        val store = NoteStore(vault)
        val path = store.createInkNote("", "Absturz")
        val famd = root.resolve("Absturz.famd")
        val before = Files.readAllBytes(famd)
        val note = store.readNote(path)
        val session = InkSession(note.document)
        stroke(session, 0.5, 0.5)
        class Crash : RuntimeException()
        vault.afterTempWrite = { throw Crash() }
        assertFailsWith<Crash> { store.save(note, session.document, note.markdown, now) }
        vault.afterTempWrite = null
        assertContentEquals(before, Files.readAllBytes(famd))
        assertEquals(FamdIntegrity.INTACT, famdIntegrity(Files.readAllBytes(famd)))
        assertEquals(1, store.readNote(path).document.strokes.size)
    }

    @Test
    fun aWriteThatDoesNotReadBackLeavesTheOldFile() {
        val root = Files.createTempDirectory("fanotes-readback")
        val vault = DirectoryVault(root)
        val store = NoteStore(vault)
        val path = store.createInkNote("", "Kurz")
        val famd = root.resolve("Kurz.famd")
        val before = Files.readAllBytes(famd)
        val note = store.readNote(path)
        val session = InkSession(note.document)
        stroke(session, 0.5, 0.5)
        // The storage keeps only part of what was written.
        vault.afterTempWrite = { temp -> Files.write(temp, Files.readAllBytes(temp).copyOf(100)) }
        assertFailsWith<java.io.IOException> { store.save(note, session.document, note.markdown, now) }
        vault.afterTempWrite = null
        assertContentEquals(before, Files.readAllBytes(famd))
        assertEquals(emptyList(), tempFiles(root))
        // The next save goes through.
        store.save(note, session.document, note.markdown, now)
        assertEquals(2, store.readNote(path).document.strokes.size)
    }

    @Test
    fun aNoteChangedOnDiskSinceItWasReadBecomesAConflictCopy() {
        val root = Files.createTempDirectory("fanotes-lost-update")
        val store = NoteStore(DirectoryVault(root), deviceName = { "Testhandy" })
        val path = store.createInkNote("Bio", "Zelle")
        val opened = store.readNote(path)
        // Meanwhile another device adds a stroke (the sync writes its version).
        val other = store.readNote(path)
        val otherSession = InkSession(other.document)
        stroke(otherSession, 0.1, 0.8)
        store.save(other, otherSession.document, other.markdown, now)
        val famdOnDisk = Files.readAllBytes(root.resolve("Bio/Zelle.famd"))
        val mdOnDisk = Files.readAllBytes(root.resolve(path))
        // This device's edit was based on the older version.
        val session = InkSession(opened.document)
        stroke(session, 0.6, 0.2)
        val changed = assertFailsWith<NoteChangedOnDiskException> { store.save(opened, session.document, opened.markdown + "\nVom Handy", now, guardDisk = true) }
        assertContentEquals(famdOnDisk, Files.readAllBytes(root.resolve("Bio/Zelle.famd")))
        assertContentEquals(mdOnDisk, Files.readAllBytes(root.resolve(path)))
        assertTrue(changed.conflictPath.startsWith("Bio/Zelle (Konflikt Testhandy "), changed.conflictPath)
        assertTrue(changed.conflictPath.endsWith(").md"))
        val copy = store.readNote(changed.conflictPath)
        assertTrue(copy.markdown.contains("Vom Handy"))
        assertEquals(2, copy.document.strokes.size)
        assertEquals(2, store.readNote(path).document.strokes.size)
        // A second refused save gets its own copy; nothing is overwritten.
        val again = assertFailsWith<NoteChangedOnDiskException> { store.save(opened, session.document, opened.markdown, now, guardDisk = true) }
        assertTrue(again.conflictPath != changed.conflictPath)
    }

    @Test
    fun ownSavesAndChangedTextBoxesAreNoConflict() {
        val root = Files.createTempDirectory("fanotes-guard-own")
        val store = NoteStore(DirectoryVault(root))
        val path = store.createInkNote("", "Eigen")
        var note = store.readNote(path)
        val session = InkSession(note.document)
        stroke(session, 0.3, 0.3)
        note = store.save(note, session.document, note.markdown, now, guardDisk = true)
        stroke(session, 0.3, 0.6)
        note = store.save(note, session.document, note.markdown, now, guardDisk = true)
        assertEquals(3, store.readNote(path).document.strokes.size)

        // The desktop adds a text box only: merged, not a conflict.
        val opened = store.readNote(path)
        val desktop = store.readNote(path)
        val boxes = jsonArray(jsonObject("id" to jsonString("tf-1"), "x" to ch.fasrv.fanotes.json.jsonNumber(0.2), "y" to ch.fasrv.fanotes.json.jsonNumber(0.2), "text" to jsonString("Vom Desktop")))
        // OpenNote.payload holds the ink as a shell (the strokes live in the document); the desktop writes them all.
        val withBox = desktop.copy(payload = JsonValue.Obj(LinkedHashMap(desktop.payload.fields)).put("textFields", boxes).put("ink", desktop.document.toJson()))
        val diskText = serializeFamd(desktop.markdown, JsonValue.Obj(LinkedHashMap(withBox.payload.fields)), "v2")
        Files.write(root.resolve("Eigen.famd"), diskText.encodeToByteArray())
        val edit = InkSession(opened.document)
        stroke(edit, 0.7, 0.7)
        store.save(opened, edit.document, opened.markdown, now, guardDisk = true)
        val merged = store.readNote(path)
        assertEquals(4, merged.document.strokes.size)
        assertEquals("Vom Desktop", (merged.payload.array("textFields")!!.items.single() as JsonValue.Obj).string("text"))
    }

    @Test
    fun aPlainMarkdownNoteChangedOnDiskIsKeptToo() {
        val root = Files.createTempDirectory("fanotes-guard-plain")
        val store = NoteStore(DirectoryVault(root), deviceName = { "Tab" })
        Files.write(root.resolve("Liste.md"), "# Liste\n- eins\n".encodeToByteArray())
        val opened = store.readNote("Liste.md")
        Files.write(root.resolve("Liste.md"), "# Liste\n- eins\n- zwei (Desktop)\n".encodeToByteArray())
        val changed = assertFailsWith<NoteChangedOnDiskException> { store.save(opened, opened.document, "# Liste\n- eins\n- drei (Handy)", now, guardDisk = true) }
        assertEquals("# Liste\n- eins\n- zwei (Desktop)\n", Files.readString(root.resolve("Liste.md")))
        assertEquals("# Liste\n- eins\n- drei (Handy)\n", Files.readString(root.resolve(changed.conflictPath)))
    }

    @Test
    fun trailingWhitespaceOfTheMarkdownFileSurvivesASave() {
        val root = Files.createTempDirectory("fanotes-trailing")
        val store = NoteStore(DirectoryVault(root))
        val path = store.createInkNote("", "Leer")
        val note = store.readNote(path)
        val text = "# Leer\n\nZeile mit Leerzeichen   \n\n\n<!-- fanotes-ink:${note.inkId} -->\n\nnach dem Marker  "
        store.save(note, note.document, text, now)
        assertEquals(text, store.readNote(path).markdown)
    }

    @Test
    fun busyPathOwnersDoNotClobberEachOther() {
        val busy = BusyPaths()
        busy.set("editor:a", setOf("Notiz.md", "Notiz.famd"))
        busy.set("planner-hold", setOf("Kalender.md"))
        // Releasing the planner hold (the old code assigned the whole set) keeps the editor's paths.
        busy.set("planner-hold", emptySet())
        assertTrue("Notiz.famd" in busy)
        assertFalse("Kalender.md" in busy)
        busy.add("editor:b", listOf("Notiz.md"))
        busy.clear("editor:a")
        assertTrue("Notiz.md" in busy, "another editor still holds it")
        assertFalse("Notiz.famd" in busy)
        busy.remove("editor:b", listOf("Notiz.md"))
        assertEquals(emptySet(), busy.all())
    }

    @Test
    fun syncRefusesATruncatedNoteTooLargeToParse() {
        val payload = jsonObject(
            "schema" to jsonString("fanotes-famd-v1"),
            "updatedAt" to jsonString(now),
            "ink" to jsonObject("strokes" to jsonArray()),
            "worksheets" to jsonArray(),
            "futureBlob" to jsonString("ü".repeat(MAX_SYNC_DOCUMENT_BYTES / 2 + 1024)),
        )
        for (encoding in listOf("v2", "v1")) {
            val bytes = serializeFamd("# Gross", payload, encoding).encodeToByteArray()
            assertTrue(bytes.size > MAX_SYNC_DOCUMENT_BYTES)
            assertEquals(NoteSyncKind.PRESENT, noteSyncKind("Gross.famd", bytes), encoding)
            assertNotNull(identitySyncBytes("Gross.famd", bytes))
            val cut = bytes.copyOf(bytes.size - 4096)
            assertEquals(NoteSyncKind.UNREADABLE, noteSyncKind("Gross.famd", cut), "$encoding cut off")
            assertNull(identitySyncBytes("Gross.famd", cut))
        }
        val v2 = serializeFamd("# Gross", payload, "v2").encodeToByteArray()
        // Same length, one byte changed in the middle of the payload: the checksum catches it.
        val flipped = v2.copyOf().also { it[it.size / 2] = 'x'.code.toByte(); it[it.size / 2 + 1] = 'x'.code.toByte() }
        assertEquals(NoteSyncKind.UNREADABLE, noteSyncKind("Gross.famd", flipped))
    }

    @Test
    fun aLargeNoteStillGetsHistoryWithinItsBudget() {
        val root = Files.createTempDirectory("fanotes-history-large")
        val vault = DirectoryVault(root)
        val big = "x".repeat(HISTORY_MAX_BYTES + 1024)
        val day = 24L * 60 * 60 * 1000
        val start = java.time.Instant.parse("2026-11-01T00:00:00Z").toEpochMilli()
        for (week in 0 until 4) {
            recordNoteHistory(vault, "Gross.famd", big + week, historyTimestamp(start + week * 8 * day), "w$week")
        }
        val kept = noteHistoryStamps(vault, "Gross.famd")
        assertEquals(HISTORY_LARGE_KEEP, kept.size, "large snapshots are kept, the oldest go first")
        assertEquals(historyTimestamp(start + 3 * 8 * day), kept.last())
        val files = Files.list(root.resolve(historyDirectory("Gross.famd"))).use { it.toList() }.filter { it.name.endsWith(".famd") }
        assertEquals(HISTORY_LARGE_KEEP, files.size)
    }

    @Test
    fun growingAtTheCapNeverPushesInkOffThePage() {
        // A page one step short of the cap; the pen lands in the left margin, which wants a full pad.
        val width = WRITE_CAP_WIDTH - GROW_STEP_X / 2
        val grown = growPageFromMark(width, 1273.0, 0.0, 0.0, 0.0, 0.5)
        assertTrue(width + grown.padX <= grown.width + 1e-9, "the pad fits in the grown page")
        var document = newInkDocument("Rand", "dots", now).copy(sourceWidth = width, sourceHeight = WRITE_CAP_HEIGHT)
        val session = InkSession(document)
        stroke(session, 0.94, 0.5)
        document = session.document
        val result = growDocument(document, 1.0, document.sourceHeight / 2).document
        for (point in result.strokes.flatMap { it.points }) {
            assertTrue(point.x in 0.0..1.0 && point.y in 0.0..1.0, "point $point left the page")
        }
        // A page larger than the cap (made elsewhere) never shrinks.
        val wide = growPageFromMark(WRITE_CAP_WIDTH * 2, 1273.0, 0.0, 0.0, 0.99, 0.5)
        assertEquals(WRITE_CAP_WIDTH * 2, wide.width)
    }

    @Test
    fun aRefusedEditIsKeptAsReadableRecovery() {
        val dir = Files.createTempDirectory("fanotes-recovery").toFile()
        val recovery = NoteRecovery(dir)
        val session = InkSession(newInkDocument("Notiz", "dots", now))
        stroke(session, 0.2, 0.2)
        stroke(session, 0.4, 0.4)
        val file = recovery.write("Schule/Notiz.md", "# Notiz\n\"zitiert\"", session.document, now)
        val parsed = parseJson(file.readText()) as JsonValue.Obj
        assertEquals(NoteRecovery.FORMAT, parsed.string("format"))
        assertEquals("Schule/Notiz.md", parsed.string("path"))
        assertEquals("# Notiz\n\"zitiert\"", parsed.string("markdown"))
        assertEquals(2, parsed.obj("ink")!!.array("strokes")!!.items.size)
        recovery.clear("Schule/Notiz.md")
        assertFalse(recovery.exists("Schule/Notiz.md"))
    }

    @Test
    fun everyOpeningHasARecoveryFileOfItsOwn() {
        val dir = Files.createTempDirectory("fanotes-recovery").toFile()
        val recovery = NoteRecovery(dir)
        val session = InkSession(newInkDocument("Notiz", "dots", now))
        stroke(session, 0.2, 0.2)
        val old = recovery.write("Schule/Notiz.md", "alt", session.document, now)
        val before = old.readText()
        val payload = parseJson("""{"schema":"fanotes-famd-v1","ink":{"strokes":[]},"textFields":[{"id":"tf-1","text":"Feld"}]}""") as JsonValue.Obj
        val own = recovery.newFile("Schule/Notiz.md")
        assertTrue(own != recovery.newFile("Schule/Notiz.md"))
        assertFalse(own.exists())
        recovery.write("Schule/Notiz.md", "neu", session.document, now, payload, own)
        assertEquals(before, old.readText())
        assertTrue(own.readText().startsWith("{\"format\":\"${NoteRecovery.FORMAT}\",\"path\":\"Schule/Notiz.md\",\"savedAt\":\"$now\","))
        val parsed = parseJson(own.readText()) as JsonValue.Obj
        assertEquals(1, parsed.obj("ink")!!.array("strokes")!!.items.size)
        assertEquals(1, parsed.obj("payload")!!.array("textFields")!!.items.size)
        assertEquals(null, parsed.obj("payload")!!.fields["ink"])
        assertTrue(payload.fields.containsKey("ink"))
        assertEquals(2, dir.listFiles()!!.size)
    }

    @Test
    fun aPayloadThatCannotBeWrittenNeverCostsTheStrokes() {
        val dir = Files.createTempDirectory("fanotes-recovery").toFile()
        val recovery = NoteRecovery(dir)
        val session = InkSession(newInkDocument("Notiz", "dots", now))
        for (i in 1..5) stroke(session, i * 0.1, 0.2)
        // Nested deeper than any JSON this app writes: stringify refuses it.
        fun deep(): JsonValue { var value: JsonValue = JsonValue.Arr(); repeat(100) { value = JsonValue.Arr(mutableListOf(value)) }; return value }
        val payload = JsonValue.Obj()
        payload.fields["textFields"] = parseJson("""[{"id":"tf-1","text":"Feld"}]""")
        payload.fields["textFieldTombstones"] = parseJson("""[{"id":"tf-0"}]""")
        payload.fields["studyPages"] = deep()
        var partial = 0
        val first = recovery.write("Notiz.md", "Text", session.document, now, payload, recovery.newFile("Notiz.md")) { partial += 1 }
        val kept = parseJson(first.readText()) as JsonValue.Obj
        assertEquals(5, kept.obj("ink")!!.array("strokes")!!.items.size)
        assertEquals("Text", kept.string("markdown"))
        assertEquals(setOf("textFields", "textFieldTombstones"), kept.obj("payload")!!.fields.keys.toSet())
        assertEquals(1, partial)
        // Not even the boxes: the strokes and the text are still there.
        payload.fields["textFields"] = deep()
        val second = recovery.write("Notiz.md", "Text", session.document, now, payload, recovery.newFile("Notiz.md")) { partial += 1 }
        val bare = parseJson(second.readText()) as JsonValue.Obj
        assertEquals(5, bare.obj("ink")!!.array("strokes")!!.items.size)
        assertEquals(null, bare.fields["payload"])
        assertEquals(2, partial)
        assertEquals(2, dir.listFiles()!!.size)
    }

    @Test
    fun anInkAssetTheDesktopWouldRefuseIsNotWrittenButTheNoteIs() {
        val root = Files.createTempDirectory("fanotes-asset")
        val store = NoteStore(DirectoryVault(root))
        val path = store.createInkNote("", "Viel")
        val note = store.readNote(path)
        // Ink data of another client that makes the asset larger than the desktop reads (the note itself still fits).
        val extras = JsonValue.Obj(LinkedHashMap(note.document.extras.fields)).put("futureInk", jsonString("a".repeat(MAX_INK_ASSET_BYTES + 1)))
        val heavy = note.document.copy(extras = extras)
        val asset = root.resolve(".fanotes/assets/${note.inkId}.json")
        val assetBefore = Files.readAllBytes(asset)
        store.save(note, heavy, note.markdown, now)
        val saved = assertNotNull(parseFamd(Files.readString(root.resolve("Viel.famd"))).payload)
        assertEquals(MAX_INK_ASSET_BYTES + 1, saved.obj("ink")!!.string("futureInk")!!.length)
        assertContentEquals(assetBefore, Files.readAllBytes(asset))
    }
}
