package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** "Notiz einfügen" in the real view model: the note on the screen and on the disk, undo, redo, refusals. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class NoteInsertTabletTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            // The clock of the main thread stands still by itself; the autosave waits on it.
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(50))
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what; message: ${shown?.message?.value}", until())
    }

    private var shown: FaNotesViewModel? = null
    private fun file(path: String) = java.io.File(graph.defaultRoot, path)
    private fun put(path: String, text: String) { file(path).parentFile?.mkdirs(); file(path).writeText(text) }
    /** A note with one stroke and one text box, written like the desktop app writes it. */
    private fun note(path: String, markdown: String, y: Double, box: String) {
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z","ink":{"schemaVersion":1,"title":"Handschrift","paperStyle":"lines","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":$y,"t":1,"pressure":0.5},{"x":0.3,"y":$y,"t":2,"pressure":0.5}]}]},"worksheets":[],"textFields":[{"id":"feld","page":1,"x":0.2,"y":$y,"width":0.3,"fontSize":16,"text":"$box"}]}"""
        put("$path.md", markdown)
        put("$path.famd", "$markdown\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
    }

    private fun opened(path: String): FaNotesViewModel {
        val model = FaNotesViewModel(ApplicationProvider.getApplicationContext()).also { shown = it }
        // Equal lines stand in for the paper's layout.
        model.noteInsert.textHeight = { text -> text.replace(Regex("<!--.*?-->"), "").let { if (it.isBlank()) 0.0 else it.split('\n').size * 27.5 } }
        shadowOf(Looper.getMainLooper()).idle()
        model.openPath(path)
        settle("$path open") { model.open.value?.path == path }
        return model
    }

    private fun insert(model: FaNotesViewModel, path: String) {
        model.noteInsert.open()
        model.noteInsert.insertVaultNote(path)
        settle("insertion") { model.noteInsert.state.value != NoteInsertFlow.State.Working }
    }

    @Test
    fun aNoteGoesInAndOneUndoTakesItBack() {
        note("Ziel", "# Ziel\n\nEigenes\n\n<!-- fanotes-ink:ziel-ink -->\n", 0.5, "Eigenes Feld")
        note("Fach/Quelle", "# Quelle\n\nText\n\n<!-- fanotes-ink:quelle-ink -->\n", 0.1, "Fremdes Feld")
        val source = file("Fach/Quelle.md").readBytes() to file("Fach/Quelle.famd").readBytes()
        val model = opened("Ziel.md")
        val before = model.markdown.value
        insert(model, "Fach/Quelle.md")
        assertEquals(NoteInsertFlow.State.Closed, model.noteInsert.state.value)
        assertEquals(2, model.session.document.strokes.size)
        assertEquals(listOf("Eigenes Feld", "Fremdes Feld"), model.noteTextFields.value.map { it.text })
        assertEquals(2, model.noteTextFields.value.map { it.id }.toSet().size)
        settle("saved") { !model.unsaved.value }
        val stored = graph.store.readNote("Ziel.md")
        assertEquals(2, stored.document.strokes.size)
        assertTrue("# Quelle" in stored.markdown)
        assertEquals(2, parseNoteTextFields(stored.payload.array("textFields")).size)
        assertArrayEquals(source.first, file("Fach/Quelle.md").readBytes())
        assertArrayEquals(source.second, file("Fach/Quelle.famd").readBytes())

        model.undo()
        assertEquals(before, model.markdown.value)
        assertEquals(1, model.session.document.strokes.size)
        assertEquals(listOf("Eigenes Feld"), model.noteTextFields.value.map { it.text })
        model.redo()
        assertTrue("# Quelle" in model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
        assertEquals(2, model.noteTextFields.value.size)
        model.undo()
        settle("undo saved") { !model.unsaved.value }
        assertEquals(1, graph.store.readNote("Ziel.md").document.strokes.size)
        assertEquals(1, parseNoteTextFields(graph.store.readNote("Ziel.md").payload.array("textFields")).size)
    }

    @Test
    fun aNoteIntoItselfAndAnEditedPartThatStays() {
        put("Selbst.md", "Zeile\n")
        val model = opened("Selbst.md")
        insert(model, "Selbst.md")
        assertEquals(2, Regex("Zeile").findAll(model.markdown.value).count())
        model.updateMarkdown(model.markdown.value.trimEnd().dropLast(1) + "!\n")
        val edited = model.markdown.value
        model.undo()
        assertEquals("the edited part stays", edited, model.markdown.value)
        assertTrue(model.message.value.orEmpty().startsWith("Der eingefügte Teil wurde seither verändert."))
    }

    @Test
    fun archivesAreReadAndDamagedOnesChangeNothing() {
        val bytes = newMarkdownFanote("Fremd", "# Fremd\n".toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T10:00:00.000Z")
        put("Offen.md", "Offen\n")
        file("Fremd.fanote").writeBytes(bytes)
        file("Kaputt.fanote").writeBytes(bytes.copyOf(bytes.size / 2))
        val model = opened("Offen.md")
        val before = model.markdown.value
        insert(model, "Kaputt.fanote")
        assertTrue(model.noteInsert.state.value is NoteInsertFlow.State.Failed)
        assertEquals(before, model.markdown.value)
        assertTrue(!model.canUndo)
        model.noteInsert.close()
        insert(model, "Fremd.fanote")
        assertTrue("# Fremd" in model.markdown.value)
        assertArrayEquals(bytes, file("Fremd.fanote").readBytes())
    }

    @Test
    fun aPictureGoesIntoTheArchiveOfAnOpenFanoteNote() {
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)
        put(".fanotes/worksheets/bild-1.json", """{"schemaVersion":1,"id":"bild-1","title":"Bild","kind":"image","mimeType":"image/png","sourceRelativePath":".fanotes/worksheets/bild-1.png","dataRelativePath":".fanotes/worksheets/bild-1.json","createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","textBoxes":[],"highlights":[],"placement":{"x":0.5,"y":0.2,"width":0.2},"aspect":1}""")
        file(".fanotes/worksheets/bild-1.png").writeBytes(png)
        put("Bildnotiz.md", "Mit Bild\n\n<!-- fanotes-worksheet:bild-1 -->\n")
        file("Archiv.fanote").writeBytes(newMarkdownFanote("Archiv", "# Archiv\n".toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T10:00:00.000Z"))
        val model = opened("Archiv.fanote")
        insert(model, "Bildnotiz.md")
        assertEquals(NoteInsertFlow.State.Closed, model.noteInsert.state.value)
        settle("saved") { !model.unsaved.value }
        graph.packFanotes()
        val archive = openFanote(file("Archiv.fanote").readBytes())
        val id = Regex("fanotes-worksheet:([A-Za-z0-9-]+)").find(archive.read("note.md").decodeToString())!!.groupValues[1]
        assertTrue("the copy has a name of its own", id != "bild-1")
        assertArrayEquals(png, archive.read("pictures/$id.png"))
        assertTrue(archive.has("pictures/$id.json"))
        assertArrayEquals("the source's picture stays", png, file(".fanotes/worksheets/bild-1.png").readBytes())
    }

    @Test
    fun aKillBetweenInkAndTextIsPutRightWhenTheVaultIsOpened() {
        note("Ziel", "# Ziel\n\nEigenes\n\n<!-- fanotes-ink:ziel-ink -->\n", 0.5, "Eigenes Feld")
        note("Quelle", "# Quelle\n\nText\n\n<!-- fanotes-ink:quelle-ink -->\n", 0.1, "Fremdes Feld")
        val model = opened("Ziel.md")
        val before = file("Ziel.md").readBytes() to file("Ziel.famd").readBytes()
        insert(model, "Quelle.md")
        settle("saved") { !model.unsaved.value }
        val after = file("Ziel.md").readBytes() to file("Ziel.famd").readBytes()
        assertEquals("nothing waits after the save", null, graph.pendingInserts.expected("Ziel.md"))
        // The same save again, killed after the first of its files.
        file("Ziel.md").writeBytes(before.first)
        file("Ziel.famd").writeBytes(before.second)
        graph.pendingInserts.expect("Ziel.md")
        graph.pendingInserts.saving("Ziel.md", null, listOf(
            ch.fasrv.fanotes.vault.NoteFileChange("Ziel.famd", before.second, after.second),
            ch.fasrv.fanotes.vault.NoteFileChange("Ziel.md", before.first, after.first),
        ))
        file("Ziel.famd").writeBytes(after.second)
        graph.useDirectory(graph.defaultRoot)
        assertArrayEquals(after.first, file("Ziel.md").readBytes())
        assertArrayEquals(after.second, file("Ziel.famd").readBytes())
        model.undo()
        assertEquals("the undo waits for its save", true, graph.pendingInserts.expected("Ziel.md") != null)
        settle("undo saved") { !model.unsaved.value }
        assertEquals(null, graph.pendingInserts.expected("Ziel.md"))
    }

    @Test
    fun undoAndRedoGoOnAfterEachWasSaved() {
        put("Einfach.md", "Nur Text\n")
        note("Quelle", "# Quelle\n\nText\n\n<!-- fanotes-ink:quelle-ink -->\n", 0.1, "Fremdes Feld")
        val model = opened("Einfach.md")
        insert(model, "Quelle.md")
        for (round in 1..2) {
            settle("part saved") { !model.unsaved.value }
            assertEquals(1, graph.store.readNote("Einfach.md").document.strokes.size)
            model.undo()
            settle("undo saved") { !model.unsaved.value }
            assertEquals(0, graph.store.readNote("Einfach.md").document.strokes.size)
            assertTrue("# Quelle" !in graph.store.readNote("Einfach.md").markdown)
            model.redo()
            assertEquals("round $round: ${model.message.value}", 1, model.session.document.strokes.size)
            assertTrue("# Quelle" in model.markdown.value)
        }
    }

    /** What "Aus Datei …" gets from the system for [name]: an address nobody describes (no name, type or size). */
    private fun picked(model: FaNotesViewModel, name: String, stream: () -> java.io.InputStream?) {
        val uri = android.net.Uri.parse("content://fremd.test/$name")
        shadowOf(ApplicationProvider.getApplicationContext<FaNotesApplication>().contentResolver).registerInputStreamSupplier(uri) { stream() }
        model.noteInsert.open()
        model.noteInsert.insertPicked(uri)
        settle("$name read") { model.noteInsert.state.value != NoteInsertFlow.State.Working }
    }

    /** A `.fanote` with text, ink, a text box and a picture, written by the app itself. */
    private fun richArchive(png: ByteArray): ByteArray {
        put(".fanotes/worksheets/bild-lang-1.json", """{"schemaVersion":1,"id":"bild-lang-1","title":"Bild","kind":"image","mimeType":"image/png","sourceRelativePath":".fanotes/worksheets/bild-lang-1.png","dataRelativePath":".fanotes/worksheets/bild-lang-1.json","createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","textBoxes":[],"highlights":[],"placement":{"x":0.5,"y":0.2,"width":0.2},"aspect":1}""")
        file(".fanotes/worksheets/bild-lang-1.png").writeBytes(png)
        note("Reich", "# Reich\n\nText\n\n<!-- fanotes-worksheet:bild-lang-1 -->\n<!-- fanotes-ink:reich-ink -->\n", 0.1, "Fremdes Feld")
        file("Voll.fanote").writeBytes(newMarkdownFanote("Voll", "# Voll\n".toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T10:00:00.000Z"))
        val model = opened("Voll.fanote")
        insert(model, "Reich.md")
        settle("saved") { !model.unsaved.value }
        graph.packFanotes()
        return file("Voll.fanote").readBytes()
    }

    @Test
    fun aPickedFileGoesInLikeANoteOfTheVault() {
        val png = byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4)
        val bytes = richArchive(png)
        /** The saved note without the ids an insertion makes up. */
        fun stored(path: String): List<Any?> {
            val note = graph.store.readNote(path)
            val ids = Regex("fanotes-worksheet:([A-Za-z0-9-]+)").findAll(note.markdown).map { it.groupValues[1] }.toList()
            assertEquals(1, ids.size)
            assertArrayEquals(png, file(".fanotes/worksheets/${ids.single()}.png").readBytes())
            return listOf(
                note.markdown.replace(ids.single(), "ID").replace(Regex("fanotes-ink:[A-Za-z0-9-]+"), "INK"),
                note.document.strokes.map { stroke -> stroke.color to stroke.points.map { it.x to it.y } },
                note.document.sourceHeight,
                parseNoteTextFields(note.payload.array("textFields")).map { listOf(it.text, it.x, it.y, it.width) },
            )
        }
        put("Vault.md", "Eigenes\n")
        val first = opened("Vault.md")
        insert(first, "Voll.fanote")
        settle("saved") { !first.unsaved.value }
        val expected = stored("Vault.md")
        assertTrue("# Reich" in expected[0].toString())
        // No ending, the wrong one, and one that hides what it is: only the content counts.
        for ((number, name) in listOf("dokument/17", "Bild.jpg", "Notiz.fanote.txt").withIndex()) {
            put("Datei$number.md", "Eigenes\n")
            val model = opened("Datei$number.md")
            // Two bytes at a time and no idea how many are left, as a cloud provider may deliver them.
            picked(model, name) { object : java.io.ByteArrayInputStream(bytes) {
                override fun available() = 0
                override fun read(target: ByteArray, offset: Int, length: Int) = super.read(target, offset, minOf(length, 2))
            } }
            assertEquals(name, NoteInsertFlow.State.Closed, model.noteInsert.state.value)
            settle("saved") { !model.unsaved.value }
            assertEquals(name, expected, stored("Datei$number.md"))
            model.undo()
            assertEquals(name, "Eigenes", model.markdown.value.trim())
        }
    }

    @Test
    fun aPickedFileThatCannotBeUsedChangesNothingAndSaysWhy() {
        val bytes = richArchive(byteArrayOf(0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9))
        val word = java.io.ByteArrayOutputStream().also { out ->
            java.util.zip.ZipOutputStream(out).use { zip -> zip.putNextEntry(java.util.zip.ZipEntry("word/document.xml")); zip.write("<w/>".toByteArray()); zip.closeEntry() }
        }.toByteArray()
        note("Ziel", "# Ziel\n\nEigenes\n\n<!-- fanotes-ink:ziel-ink -->\n", 0.5, "Eigenes Feld")
        val model = opened("Ziel.md")
        val before = Triple(model.markdown.value, model.session.document, model.noteTextFields.value)
        // The app's own statistics may be written at any time.
        fun vaultFiles() = graph.defaultRoot.walkTopDown().filter { it.isFile && "/.fanotes/stats/" !in it.path }.associate { it.path to it.readBytes().toList() }
        val disk = vaultFiles()
        val unreadable = "Die Datei konnte nicht gelesen oder geschrieben werden."
        val none = "Das ist keine .fanote-Notiz."
        var given = 0L
        val cases = listOf<Triple<String, String, () -> java.io.InputStream?>>(
            Triple("breaks-off", unreadable) { object : java.io.ByteArrayInputStream(bytes.copyOf(bytes.size / 2)) {
                override fun read(target: ByteArray, offset: Int, length: Int) = super.read(target, offset, length).also { if (it < 0) throw java.io.IOException("connection reset") }
            } },
            Triple("ends-early", "Diese Notiz ist beschädigt und lässt sich nicht einfügen.") { bytes.copyOf(bytes.size / 2).inputStream() },
            Triple("permission-gone", unreadable) { throw SecurityException("Permission Denial: reading fremd.test") },
            Triple("file-gone", unreadable) { throw java.io.FileNotFoundException("gone") },
            Triple("provider-gone", unreadable) { null },
            Triple("photo.fanote", none) { ByteArray(5000) { (it * 7).toByte() }.inputStream() },
            Triple("text.fanote", none) { "# Nur Text\n".byteInputStream() },
            Triple("empty.fanote", none) { ByteArray(0).inputStream() },
            Triple("brief.docx", none) { word.inputStream() },
            // Never ends and has no size: the reading stops at the limit.
            Triple("endless", "Diese Notiz ist zu groß zum Einfügen.") { object : java.io.InputStream() {
                override fun read(): Int = 0.also { given++ }
                override fun read(target: ByteArray, offset: Int, length: Int): Int = length.also { given += it }
            } },
        )
        for ((name, sentence, stream) in cases) {
            picked(model, name, stream)
            assertEquals(name, NoteInsertFlow.State.Failed(sentence), model.noteInsert.state.value)
            assertEquals(name, before, Triple(model.markdown.value, model.session.document, model.noteTextFields.value))
            assertTrue(name, !model.canUndo && !model.unsaved.value)
            model.noteInsert.close()
        }
        assertTrue("$given bytes read", given <= ch.fasrv.fanotes.vault.INSERT_MAX_SOURCE_BYTES + 64 * 1024)
        // The picker was closed without a file: the dialog is still there, nothing else happened.
        model.noteInsert.open()
        model.noteInsert.insertPicked(null)
        assertEquals(NoteInsertFlow.State.Choosing, model.noteInsert.state.value)
        assertEquals(before, Triple(model.markdown.value, model.session.document, model.noteTextFields.value))
        assertEquals("no file of the vault changed, none was added", disk, vaultFiles())
        assertEquals(null, graph.pendingInserts.expected("Ziel.md"))
        // And after all that a good file still goes in.
        picked(model, "gut") { bytes.inputStream() }
        assertTrue("# Reich" in model.markdown.value)
    }

    private val ownMarks = ""","noteLinks":[{"id":"nl-own","sourcePath":"Ziel.md","targetPath":"Quelle.md","page":1,"x":0.5,"y":0.5,"style":"symbol","label":"Quelle"}],"annotations":[{"id":"an-own","kind":"stamp","page":1,"x":0.6,"y":0.6,"stamp":"event","size":24}]"""

    private fun addToSidecar(path: String, fields: String) {
        val text = file("$path.famd").readText()
        val json = text.substringAfter("<!-- fanotes-famd").substringAfter(" -->\n").dropLast(1) + fields + "}"
        put("$path.famd", text.substringBefore("<!-- fanotes-famd") + "<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
    }

    private fun marked(): FaNotesViewModel {
        note("Ziel", "# Ziel\n\nEigenes\n\n<!-- fanotes-ink:ziel-ink -->\n", 0.5, "Eigenes Feld")
        note("Quelle", "# Quelle\n\nText\n\n<!-- fanotes-ink:quelle-ink -->\n", 0.1, "Fremdes Feld")
        addToSidecar("Ziel", ownMarks)
        addToSidecar("Quelle", ""","annotations":[{"id":"an-src","kind":"stamp","page":1,"x":0.3,"y":0.3,"stamp":"event","size":24}]""")
        val model = opened("Ziel.md")
        settle("marks") { model.studyAnnotations.value.size == 1 && model.noteLinks.value.size == 1 }
        return model
    }

    /** One pen stroke as the page hands it over, growing the sheet where the pen reaches its edge. */
    private fun draw(model: FaNotesViewModel, x: Double, y: Double) {
        val session = model.session
        session.beginStroke()
        for (i in 0..2) {
            val before = session.document
            session.addSample(ch.fasrv.fanotes.ink.StrokePoint(x + i * 0.002, y, i * 9.0 + 1, 0.5, 0.0, 0.0, "pen"))
            val after = session.document
            if (after.sourceWidth != before.sourceWidth || after.sourceHeight != before.sourceHeight || after.originX != before.originX || after.originY != before.originY) {
                model.pageGrew(before.sourceWidth, before.sourceHeight, after.sourceWidth, after.sourceHeight, after.originX - before.originX, after.originY - before.originY)
            }
        }
        session.endStroke(ch.fasrv.fanotes.ink.StrokeStyle(color = "#c62f4a"), "2026-12-22T00:00:00.000Z")
        model.inkEdited()
    }

    /** The note's own objects as numbers of the payload and of the model. */
    private fun own(model: FaNotesViewModel): List<Any?> {
        val box = model.noteTextFields.value.single { it.id == "feld" }
        val link = ch.fasrv.fanotes.desk.parseNoteLinkMarks(model.open.value!!.payload).single { it.id == "nl-own" }
        val stamp = model.studyAnnotations.value.filterIsInstance<ch.fasrv.fanotes.study.StudyStamp>().single { it.id == "an-own" }
        return listOf(box.x, box.y, box.width, link.x, link.y, stamp.x, stamp.y)
    }

    private fun undoOnAGrownPage(x: Double, y: Double) {
        val model = marked()
        val start = own(model)
        insert(model, "Quelle.md")
        val inserted = model.session.document
        draw(model, x, y)
        val grown = model.session.document
        assertTrue("the page grew", grown.sourceWidth > inserted.sourceWidth || grown.sourceHeight > inserted.sourceHeight)
        model.undo()
        model.undo()
        assertEquals(model.message.value, start, own(model))
        settle("undo saved") { !model.unsaved.value }
        val stored = graph.store.readNote("Ziel.md")
        assertEquals(0.5 to 0.5, ch.fasrv.fanotes.desk.parseNoteLinkMarks(stored.payload).single().let { it.x to it.y })
        model.redo()
        assertEquals(grown.sourceWidth to grown.sourceHeight, model.session.document.let { it.sourceWidth to it.sourceHeight })
        model.undo()
        assertEquals(start, own(model))
    }

    @Test fun anUndoAfterThePageGrewAtTheBottom() = undoOnAGrownPage(0.5, 0.97)
    @Test fun anUndoAfterThePageGrewToTheRight() = undoOnAGrownPage(0.97, 0.5)
    @Test fun anUndoAfterThePageGrewToTheLeft() = undoOnAGrownPage(0.02, 0.5)

    private class Gate(val inner: ch.fasrv.fanotes.vault.VaultIo) : ch.fasrv.fanotes.vault.VaultIo by inner {
        @Volatile var hold: java.util.concurrent.CountDownLatch? = null
        @Volatile var waiting = false
        override fun read(path: String): ByteArray? {
            val gate = hold
            if (gate != null && path.endsWith("eigen-1.json")) { waiting = true; gate.await(15, java.util.concurrent.TimeUnit.SECONDS) }
            return inner.read(path)
        }
    }

    @Test
    fun sheetsReadLateForTheNoteLeftBehindDoNotWriteItsBoxesOverTheOpenOne() {
        note("Ziel", "# Ziel\n\n<!-- fanotes-worksheet:eigen-1 -->\n<!-- fanotes-ink:ziel-ink -->\n", 0.5, "Feld der ersten")
        note("Andere", "# Andere\n\n<!-- fanotes-ink:andere-ink -->\n", 0.3, "Feld der anderen")
        put(".fanotes/worksheets/eigen-1.json", """{"schemaVersion":1,"id":"eigen-1","kind":"image","sourceRelativePath":".fanotes/worksheets/eigen-1.png"}""")
        val gate = Gate(ch.fasrv.fanotes.vault.DirectoryVault(graph.defaultRoot.toPath()))
        graph.useSaf(gate, "content://test/tree/late-sheets")
        val model = opened("Ziel.md")
        val latch = java.util.concurrent.CountDownLatch(1)
        gate.hold = latch
        model.refreshOverlays()
        settle("reading") { gate.waiting }
        model.openPath("Andere.md")
        settle("other note") { model.open.value?.path == "Andere.md" && model.noteTextFields.value.map { it.text } == listOf("Feld der anderen") }
        gate.hold = null
        latch.countDown()
        repeat(40) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        assertEquals(listOf("Feld der anderen"), model.noteTextFields.value.map { it.text })
    }

    /** "Ziel" is opened after "Andere" and its sheet record is still being read; [meanwhile] happens then. */
    private fun whileTheSheetsAreRead(meanwhile: (FaNotesViewModel) -> Unit): FaNotesViewModel {
        note("Ziel", "# Ziel\n\n<!-- fanotes-worksheet:eigen-1 -->\n<!-- fanotes-ink:ziel-ink -->\n", 0.5, "Feld der ersten")
        note("Andere", "# Andere\n\n<!-- fanotes-ink:andere-ink -->\n", 0.3, "Feld der anderen")
        put(".fanotes/worksheets/eigen-1.json", """{"schemaVersion":1,"id":"eigen-1","kind":"image","sourceRelativePath":".fanotes/worksheets/eigen-1.png"}""")
        val gate = Gate(ch.fasrv.fanotes.vault.DirectoryVault(graph.defaultRoot.toPath()))
        graph.useSaf(gate, "content://test/tree/half-open")
        val model = opened("Andere.md")
        repeat(20) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        val latch = java.util.concurrent.CountDownLatch(1)
        gate.hold = latch
        model.openPath("Ziel.md")
        settle("reading") { model.open.value?.path == "Ziel.md" && gate.waiting }
        meanwhile(model)
        gate.hold = null
        latch.countDown()
        repeat(40) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        return model
    }

    private fun boxes(path: String) = parseNoteTextFields(graph.store.readNote(path).payload.array("textFields")).map { it.text }
    private fun place(model: FaNotesViewModel) = model.storePlacedTextField(ch.fasrv.fanotes.desk.NoteTextField("neu", 1, 0.1, 0.1, 0.3, "Neues Feld", 16))

    @Test
    fun aBoxPlacedWhileTheSheetsAreReadDoesNotBringTheBoxesOfTheNoteBefore() {
        val model = whileTheSheetsAreRead(::place)
        settle("saved") { !model.unsaved.value }
        assertEquals(listOf("Feld der ersten", "Neues Feld"), boxes("Ziel.md"))
        assertEquals(listOf("Feld der anderen"), boxes("Andere.md"))
    }

    @Test
    fun aRenameWhileTheSheetsAreReadKeepsTheNotesOwnBoxes() {
        val model = whileTheSheetsAreRead { model ->
            model.rename("Ziel.md", "Umbenannt")
            settle("renamed") { model.open.value?.path == "Umbenannt.md" }
        }
        assertEquals(listOf("Feld der ersten"), model.noteTextFields.value.map { it.text })
        place(model)
        settle("saved") { !model.unsaved.value }
        assertEquals(listOf("Feld der ersten", "Neues Feld"), boxes("Umbenannt.md"))
    }

    @Test
    fun theStudyUndoNeverTakesPartOfAnInsertionBack() {
        val model = marked()
        val before = model.studyAnnotations.value
        model.commitStudy(before, before + ch.fasrv.fanotes.study.StudyStamp("an-new", 1, 0.2, 0.2, "event"))
        settle("saved") { !model.unsaved.value }
        insert(model, "Quelle.md")
        for (step in listOf("inserted", "undone", "redone")) {
            if (step == "undone") model.undo()
            if (step == "redone") model.redo()
            settle("marks $step") { model.studyAnnotations.value == ch.fasrv.fanotes.study.readStudyAnnotations(model.open.value!!.payload) }
            val now = model.studyAnnotations.value
            assertEquals(step, if (step == "undone") 2 else 3, now.size)
            model.undoStudy()
            assertEquals(step, now, model.studyAnnotations.value)
        }
        // Steps made on the new sheet work as ever.
        val joined = model.studyAnnotations.value
        model.commitStudy(joined, joined + ch.fasrv.fanotes.study.StudyStamp("an-later", 1, 0.3, 0.3, "event"))
        model.undoStudy()
        assertEquals(joined, model.studyAnnotations.value)
    }
}
