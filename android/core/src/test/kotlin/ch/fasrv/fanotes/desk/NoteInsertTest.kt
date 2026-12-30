package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.fanote.writeFanote
import ch.fasrv.fanotes.fanote.FanoteWriteInput
import ch.fasrv.fanotes.study.writeStudyAnnotations
import ch.fasrv.fanotes.study.studyAfterSheetGrow
import ch.fasrv.fanotes.study.readStudyAnnotations
import ch.fasrv.fanotes.study.StudyStamp
import ch.fasrv.fanotes.ink.keepMarkOnPage
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.withSections
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.FanoteTestVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.deleteInserted
import ch.fasrv.fanotes.vault.insertWorksheetsOf
import ch.fasrv.fanotes.vault.insertedPicturesThere
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.readInsertArchive
import ch.fasrv.fanotes.vault.readInsertSource
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

class NoteInsertTest {
    private val now = "2026-12-01T10:00:00.000Z"
    private val lineHeight = 27.5

    /** A layout of equal lines; a blank text takes no room (InkSurfaceView `markdownBottomPagePx`). */
    private fun height(text: String): Double {
        val shown = text.replace(Regex("<!--.*?-->"), "")
        return if (shown.isBlank()) 0.0 else shown.split('\n').size * lineHeight
    }

    private fun stroke(yPx: Double, sheetHeight: Double, width: Double = 900.0, xPx: Double = 100.0, extras: String = "{}") = InkStroke(
        points = listOf(StrokePoint(xPx / width, yPx / sheetHeight, 1.0, 0.5, 0.0, 0.0, "pen"), StrokePoint((xPx + 50) / width, (yPx + 4) / sheetHeight, 2.0, 0.6, 0.0, 0.0, "pen")),
        baseWidth = 4.0, pressureEnabled = true, color = "#112233", extras = parseJson(extras) as JsonValue.Obj,
    )

    private fun page(vararg strokes: InkStroke, height: Double = 1273.0) = newInkDocument("T", "ruled", now).copy(sourceHeight = height, strokes = strokes.toList())
    private fun payload(json: String = "{}") = parseJson(json) as JsonValue.Obj
    private fun note(text: String, document: InkDocument = page(), payload: String = "{}", sheets: List<InsertWorksheet> = emptyList()) = InsertNote(text, document, payload(payload), sheets)
    private fun box(id: String, y: Double, text: String = "Feld") = """{"id":"$id","page":1,"x":0.2,"y":$y,"width":0.3,"fontSize":16,"text":"$text","aspect":${1273.0 / 900.0},"neu":7}"""
    private fun picture(id: String, y: Double) = InsertWorksheet(id, payload("""{"id":"$id","kind":"image","sourceRelativePath":".fanotes/worksheets/$id.png","placement":{"x":0.1,"y":$y,"width":0.3},"aspect":0.5}"""))
    private fun yOf(document: InkDocument, index: Int) = document.strokes[index].y(0) * document.sourceHeight
    private fun boxes(payload: JsonValue.Obj) = payload.array("textFields")!!.items.map { it as JsonValue.Obj }
    private fun boxTop(box: JsonValue.Obj, document: InkDocument) = box.double("y")!! * box.double("aspect")!! * document.sourceWidth
    private fun problem(block: () -> Unit) = assertFailsWith<NoteInsertProblem> { block() }.code

    @Test
    fun theInsertedPartKeepsItsLayoutBelowEverythingThatIsThere() {
        val target = note("# Ziel\n\nText\n\n<!-- fanotes-ink:ziel -->\n", page(stroke(900.0, 1273.0)), """{"textFields":[${box("a", 0.5)}]}""")
        val source = note("# Quelle\n\nZeile\n<!-- fanotes-ink:quelle -->", page(stroke(140.0, 1273.0)), """{"textFields":[${box("a", 0.25)}]}""", listOf())
        val result = insertNote(target, source, ::height)
        val dy = yOf(result.document, 1) - 140.0
        assertEquals(900.0, yOf(result.document, 0), 1e-6)
        assertTrue(INSERT_TEXT_TOP + dy > 906.0, "starts below the ink of the note")
        // The text moved by the same distance as the ink.
        val at = result.markdown.indexOf("# Quelle")
        assertEquals(dy, height(result.markdown.substring(0, at) + "x") - lineHeight, 1e-6)
        assertEquals(0.25 * 1273.0 + dy, boxTop(boxes(result.payload)[1], result.document), 0.01)
        assertEquals(0.5 * 1273.0, boxTop(boxes(result.payload)[0], result.document), 0.01)
        assertEquals(7.0, boxes(result.payload)[1].double("neu"), "a field this app does not know stays")
        assertNotEquals("a", boxes(result.payload)[1].string("id"))
        assertTrue(result.markdown.startsWith("# Ziel\n\nText\n"))
        assertTrue(result.markdown.trimEnd().endsWith("<!-- fanotes-ink:ziel -->"))
        assertEquals(1, Regex("fanotes-ink").findAll(result.markdown).count())
    }

    @Test
    fun anEmptyNoteTakesThePartAtItsOwnPlace() {
        val result = insertNote(note("\n"), note("Zeile", page(stroke(300.0, 1273.0))), ::height)
        assertEquals(300.0, yOf(result.document, 0), 1e-6)
        assertTrue(result.markdown.startsWith("Zeile"))
    }

    @Test
    fun sheetsOfDifferentOriginKeepTheirInkAndBoxesOnTheSamePaper() {
        val wide = page(stroke(500.0, 1273.0, width = 1200.0, xPx = 350.0)).copy(sourceWidth = 1200.0, originX = 300.0)
        val result = insertNote(note("A", page(stroke(200.0, 1273.0)), """{"textFields":[${box("b", 0.1)}]}"""), note("B", wide), ::height)
        assertEquals(300.0, result.document.originX)
        assertEquals(1200.0, result.document.sourceWidth)
        assertEquals(400.0, result.document.strokes[0].x(0) * 1200.0, 1e-6)
        assertEquals(350.0, result.document.strokes[1].x(0) * 1200.0, 1e-6)
        assertEquals(0.2 * 900.0 + 300.0, boxes(result.payload)[0].double("x")!! * 1200.0, 1e-6)
    }

    @Test
    fun layersSectionsAndPicturesGetNewIdsThatStillBelongTogether() {
        val hidden = """{"id":"s1","top":0.1,"bodyTop":0.15,"collapsed":true,"hidden":{"widthPx":900,"heightPx":400,"strokes":[],"pictures":[{"id":"bild","y":0.2}],"textFields":[{"id":"a","y":0.3}]}}"""
        val section = sectionsOf(page().copy(extras = payload("""{"sections":[$hidden]}""")))
        val drawn = withSections(page(stroke(600.0, 1273.0, extras = """{"construction":true,"layerId":"l1"}""")).copy(extras = payload("""{"constructionLayers":[{"id":"l1","name":"Kreis","visible":true,"locked":false,"order":0}]}""")), section)
        val source = note("Text\n<!-- fanotes-worksheet:bild -->", drawn, """{"textFields":[${box("a", 0.4)}]}""", listOf(picture("bild", 0.5)))
        val once = insertNote(note("Ziel"), source, ::height)
        val twice = insertNote(InsertNote(once.markdown, once.document, once.payload, once.worksheets.map { InsertWorksheet(it.id, it.record) }), source, ::height)
        val sections = sectionsOf(twice.document)
        assertEquals(2, sections.map(InkSection::id).toSet().size)
        for ((index, entry) in sections.withIndex()) {
            assertEquals(boxes(twice.payload)[index].string("id"), entry.hidden!!.textBoxes.single().id)
            assertTrue("fanotes-worksheet:${entry.hidden!!.pictures.single().id} " in twice.markdown)
        }
        val layers = twice.document.extras.array("constructionLayers")!!.items.map { it as JsonValue.Obj }
        assertEquals(listOf("", "Kreis", "Kreis (2)"), layers.map { it.string("name") })
        assertEquals(layers.drop(1).map { it.string("id") }, twice.document.strokes.map { it.extras.string("layerId") })
        val record = twice.worksheets.single().record
        assertEquals(".fanotes/worksheets/${twice.worksheets.single().id}.png", record.string("sourceRelativePath"))
        // The picture moved as far as the ink.
        assertEquals(yOf(twice.document, 1) - 600.0, (readSheetPlacement(record)!!.y - 0.5) * 900.0, 0.01)
    }

    @Test
    fun undoAndRedoGiveBackExactlyWhatWasThere() {
        val target = note("Ziel\n\n<!-- fanotes-ink:z -->\n", page(stroke(900.0, 1273.0)), """{"textFields":[${box("a", 0.5)}],"annotations":[{"kind":"stamp","id":"m","page":1,"x":0.5,"y":0.5,"stamp":"star","size":24}]}""")
        val result = insertNote(target, note("Quelle", page(stroke(100.0, 1273.0)), """{"textFields":[${box("a", 0.2)}]}"""), ::height)
        val session = InkSession(target.document)
        val history = NoteInsertHistory()
        session.updateDocument(result.document)
        history.record(session.undoStamp, result.placed)
        assertEquals(result.placed, history.undoable(session.undoStamp))
        val (text, payload) = withoutInsertedNote(result.markdown, result.payload, result.placed)
        assertTrue(session.undo())
        history.undone()
        assertEquals(target.markdown, text)
        assertEquals(1, boxes(payload).size)
        assertEquals(0.5, boxes(payload)[0].double("y")!!, 1e-9)
        assertEquals(target.document.strokes, session.document.strokes)
        assertEquals(1273.0, session.document.sourceHeight)
        assertTrue(session.redo())
        assertEquals(result.placed, history.redoable(session.undoStamp))
        val (again, second) = withInsertedNoteAgain(text, payload, result.placed)
        assertEquals(result.markdown, again)
        // Only the stamp of the inserted box is new: it has to win over the delete the undo recorded.
        fun unstamped(payload: JsonValue.Obj) = boxes(payload).map { box -> (box.deepCopy() as JsonValue.Obj).also { it.fields.remove("updatedAt") }.stringify() }
        assertEquals(unstamped(result.payload), unstamped(second))
        assertEquals(result.document.strokes, session.document.strokes)
    }

    /** As the tablet does it (NoteInsertFlow.beforeUndo/afterRedo): the insert is undone, a palm rubs, a box changes meanwhile, redo, undo. */
    @Test
    fun aRedoThatOutlivesAPalmKeepsTheBoxesChangedAddedAndDeletedMeanwhile() {
        fun JsonValue.Obj.edit(change: (MutableList<JsonValue.Obj>) -> Unit) = (deepCopy() as JsonValue.Obj).also { next ->
            val all = boxes(next).toMutableList(); change(all)
            next.put("textFields", (parseJson("""{"l":[${all.joinToString(",") { it.stringify() }}]}""") as JsonValue.Obj).array("l")!!)
        }
        val acts = listOf<Pair<String, (JsonValue.Obj) -> JsonValue.Obj>>(
            "text" to { it.edit { all -> all[0] = payload(box("a", 0.5, "geändert")) } },
            "moved" to { it.edit { all -> all[0] = payload(box("a", 0.62)) } },
            "added" to { it.edit { all -> all += payload(box("neu", 0.8, "neu")) } },
            "deleted" to { it.edit { all -> all.removeAt(0) } },
            "all" to { it.edit { all -> all[1] = payload(box("b", 0.7, "geändert")); all.removeAt(0); all += payload(box("neu", 0.8, "neu")) } },
        )
        fun List<JsonValue.Obj>.plain() = map { b -> listOf(b.string("id"), b.string("text"), Math.round(1e6 * b.double("x")!!), Math.round(1e6 * b.double("width")!!)) }
        for ((name, act) in acts) {
            val target = note("Ziel\n\n<!-- fanotes-ink:z -->\n", page(stroke(900.0, 1273.0)), """{"textFields":[${box("a", 0.5)},${box("b", 0.3)}]}""")
            val result = insertNote(target, note("Quelle", page(stroke(100.0, 1273.0)), """{"textFields":[${box("a", 0.2, "Teil")}]}"""), ::height)
            val session = InkSession(target.document)
            val history = NoteInsertHistory()
            session.updateDocument(result.document)
            history.record(session.undoStamp, result.placed)
            val (text, bare) = withoutInsertedNote(result.markdown, result.payload, result.placed)
            assertTrue(session.undo()); history.undone()

            session.beginErase()
            assertTrue(session.eraseSamples(listOf(session.document.strokes[0].points[0]), 12.0, now), name)
            val changed = act(bare)
            assertTrue(session.cancelErase(now), name)
            val before = session.document
            assertTrue(session.redo(), name)
            assertEquals(result.document.strokes, session.document.strokes)
            val placed = history.redoable(session.undoStamp)!!
            val (again, joined) = withInsertedNoteAgain(text, changed, placed, sheetOf(before), sheetOf(session.document))
            history.redone()
            assertEquals(result.markdown, again)
            val own = boxes(joined).filter { it.string("id") !in placed.boxIds }
            assertEquals(boxes(changed).plain(), own.plain(), "$name, redo")
            boxes(changed).zip(own) { was, now -> assertEquals(boxTop(was, before), boxTop(now, session.document), 1e-6, "$name: in its place on the paper") }
            assertEquals(listOf("Teil"), boxes(joined).filter { it.string("id") in placed.boxIds }.map { it.string("text") })

            val (last, left) = withoutInsertedNote(again, joined, placed, sheetOf(session.document))
            assertTrue(session.undo())
            assertEquals(text, last)
            assertEquals(boxes(changed).plain(), boxes(left).plain(), "$name, undo")
            boxes(changed).zip(boxes(left)) { was, now -> assertEquals(boxTop(was, before), boxTop(now, session.document), 1e-6, "$name, undo: in its place") }
        }
    }

    @Test
    fun aNoteWithTextOnlyIsOneUndoStepToo() {
        val target = note("Ziel")
        val session = InkSession(target.document)
        session.updateDocument(insertNote(target, note("Quelle"), ::height).document)
        assertTrue(session.canUndo)
    }

    @Test
    fun undoKeepsWhatWasTypedElsewhereAndRefusesWhenThePartWasEdited() {
        val result = insertNote(note("Ziel\n"), note("Quelle mit Text"), ::height)
        assertEquals("Neu\nZiel\n", withoutInsertedNote("Neu\n" + result.markdown, result.payload, result.placed).first)
        assertEquals("undo-changed", problem { withoutInsertedNote(result.markdown.replace("mit", "ohne"), result.payload, result.placed) })
        assertEquals("redo-changed", problem { withInsertedNoteAgain("Anders", result.payload, result.placed) })
    }

    @Test
    fun anInsertedBoxSomebodyWroteInStaysAMovedOneGoes() {
        val result = insertNote(note("Ziel\n"), note("Quelle", payload = """{"textFields":[${box("a", 0.2)}]}"""), ::height)
        fun with(change: (JsonValue.Obj) -> Unit) = (result.payload.deepCopy() as JsonValue.Obj).also { change(boxes(it).single()) }
        assertEquals("undo-changed", problem { withoutInsertedNote(result.markdown, with { it.put("text", ch.fasrv.fanotes.json.jsonString("Feld, ergänzt")) }, result.placed) })
        assertEquals(0, withoutInsertedNote(result.markdown, with { it.put("x", ch.fasrv.fanotes.json.jsonNumber(0.4)) }, result.placed).second.array("textFields")?.items.orEmpty().size)
    }

    @Test
    fun whatDoesNotFitIsRefusedBeforeAnythingChanges() {
        val many = (1..120).joinToString(",") { box("f$it", 0.1) }
        assertEquals("too-many-boxes", problem { insertNote(note("A", payload = """{"textFields":[$many]}"""), note("B", payload = """{"textFields":[$many]}"""), ::height) })
        assertEquals("empty", problem { insertNote(note("A"), note(" \n<!-- fanotes-ink:x -->"), ::height) })
        assertEquals("missing-picture", problem { insertNote(note("A"), note("<!-- fanotes-worksheet:weg -->"), ::height) })
        val flow = InsertWorksheet("pdf", payload("""{"id":"pdf","kind":"pdf"}"""))
        assertEquals("blocks", problem { insertNote(note("A\n<!-- fanotes-worksheet:pdf -->", sheets = listOf(flow)), note("B"), ::height) })
        assertEquals("sheet-too-long", problem { insertNote(note("A", page(stroke(50_800.0, 50_900.0), height = 50_900.0)), note("B", page(stroke(900.0, 1273.0))), ::height) })
    }

    @Test
    fun whatStandsAboveTheOldTopKeepsTheUndoBack() {
        val result = insertNote(note("Ziel\n"), note("Quelle"), ::height)
        // The sheet grew at the top since, and a mark was put on the new strip: the old sheet has no place for it.
        val current = result.placed.to.let { it.copy(height = it.height + 100, originY = it.originY + 100) }
        val stamped = writeStudyAnnotations(result.payload, listOf(StudyStamp("top", 1, 0.5, 20 / current.height, "event")))
        assertEquals("undo-changed", problem { withoutInsertedNote(result.markdown, stamped, result.placed, current) })
        val boxed = (result.payload.deepCopy() as JsonValue.Obj).also { it.put("textFields", ch.fasrv.fanotes.json.parseJson("""[{"id":"top","page":1,"x":0.2,"y":0.01,"width":0.3,"fontSize":16,"text":"Oben"}]""")) }
        assertEquals("undo-changed", problem { withoutInsertedNote(result.markdown, boxed, result.placed, current) })
    }

    @Test
    fun noPictureGoesOntoASheetWhoseWidthChanges() {
        val wide = page(stroke(100.0, 1273.0, width = 1224.0)).copy(sourceWidth = 1224.0)
        val left = page(stroke(100.0, 1273.0, width = 1008.0)).copy(sourceWidth = 1008.0, originX = 108.0)
        val placed = note("Bild\n<!-- fanotes-worksheet:p -->", sheets = listOf(picture("p", 0.2)))
        val flow = note("Bild\n<!-- fanotes-worksheet:pdf -->", sheets = listOf(InsertWorksheet("pdf", payload("""{"id":"pdf","kind":"pdf"}"""))))
        for (sheet in listOf(wide, left)) {
            // The inserted note's pictures would end on a wider sheet than their own.
            assertEquals("pictures-wide", problem { insertNote(note("A", sheet), placed, ::height) })
            assertEquals("pictures-wide", problem { insertNote(note("A", sheet), flow, ::height) })
            // The pictures of the note that takes it would, too: its sheet has to widen.
            assertEquals("pictures-wide", problem { insertNote(placed, note("B", sheet), ::height) })
            // Without pictures the sheet may be as wide as it likes.
            insertNote(note("A"), note("B", sheet), ::height)
        }
        assertEquals("pictures-wide", problem { insertNote(flow, note("", wide), ::height) })
        // Nor on a narrower one than normal: the placed picture's place is counted in pages of 900 px.
        val narrow = page(stroke(100.0, 1273.0, width = 600.0)).copy(sourceWidth = 600.0)
        assertEquals("pictures-wide", problem { insertNote(note("A", narrow), note("Bild\n<!-- fanotes-worksheet:p -->", narrow, sheets = listOf(picture("p", 0.2))), ::height) })
        // The usual case: both sheets stay as wide as they are.
        insertNote(placed, note("B"), ::height)
        insertNote(note("A"), placed, ::height)
        insertNote(note("A"), flow, ::height)
        // A sheet that is wide already and stays so keeps its own pictures where they are.
        insertNote(note("Bild\n<!-- fanotes-worksheet:p -->", wide, sheets = listOf(picture("p", 0.2))), note("B"), ::height)
    }

    // ---- files ------------------------------------------------------------------------------------------------------

    private fun files(root: Path) = FanoteTestVault.snapshot(root).mapValues { it.value.toList() }

    @Test
    fun aVaultNoteIsReadWithItsPicturesAndLeftAlone() {
        val root = FanoteTestVault.build()
        val io = DirectoryVault(root)
        val store = NoteStore(io)
        Files.writeString(root.resolve("Bio/Blatt.md"), "# Blatt [Z](Zelle.md) `[Z](Zelle.md)`\n\n<!-- fanotes-worksheet:${FanoteTestVault.WORKSHEET_ID} -->\n")
        Files.writeString(root.resolve(".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.json"), """{"schemaVersion":1,"kind":"image","id":"${FanoteTestVault.WORKSHEET_ID}","sourceRelativePath":".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png"}""")
        val before = files(root)
        readInsertSource(store, io, "Bio/Blatt.md", "Chemie/Säuren.md", io.walkFiles().map { it.path }).use { source ->
            assertTrue("[Z](/Bio/Zelle.md) `[Z](Zelle.md)`" in source.note.markdown, source.note.markdown)
            val open = store.readNote("Chemie/Säuren.md")
            val result = insertNote(InsertNote(open.markdown, open.document, open.payload, insertWorksheetsOf(io, open.markdown)), source.note, ::height)
            assertEquals(before, files(root), "reading and planning write nothing")
            assertEquals("too-big", problem { source.writeFiles(io, result.worksheets, room = 5) })
            assertEquals(before, files(root), "a note that would grow too large gets no picture")
            val written = source.writeFiles(io, result.worksheets)
            assertTrue(insertedPicturesThere(io, result.markdown))
            assertTrue(!insertedPicturesThere(io, "![x](/.fanotes/assets/inserted/${"0".repeat(64)}.png)"))
            assertEquals(2, written.size)
            assertContentEquals(io.read(".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png"), io.read(".fanotes/worksheets/${result.worksheets.single().id}.png"))
            store.save(open, result.document, result.markdown)
            assertTrue(store.readNote("Chemie/Säuren.md").worksheets.contains(result.worksheets.single().id))
            assertEquals(before.filterKeys { it.startsWith("Bio/") }, files(root).filterKeys { it.startsWith("Bio/") })
            deleteInserted(io, written)
            assertTrue(written.none(io::exists))
        }
    }

    @Test
    fun archivesFromOutsideAreCheckedAndNeverUnpackedIntoTheVault() {
        val bytes = newMarkdownFanote("Fremd", "# Fremd\n\nHallo\n".toByteArray(), FanoteTestVault.generator, now)
        readInsertArchive(bytes, null, "Ziel.md", emptyList()).use { assertEquals("# Fremd\n\nHallo", it.note.markdown.trim()) }
        assertEquals("damaged", problem { readInsertArchive(bytes.copyOf(bytes.size / 2), null, "Ziel.md", emptyList()) })
        // What never was a note is called that: a text, and an archive of another program (a Word file).
        assertEquals("not-fanote", problem { readInsertArchive("kein Archiv".toByteArray(), null, "Ziel.md", emptyList()) })
        val word = java.io.ByteArrayOutputStream().also { out ->
            java.util.zip.ZipOutputStream(out).use { zip ->
                for (name in listOf("[Content_Types].xml", "word/document.xml")) { zip.putNextEntry(java.util.zip.ZipEntry(name)); zip.write("<w/>".toByteArray()); zip.closeEntry() }
            }
        }.toByteArray()
        assertEquals("not-fanote", problem { readInsertArchive(word, null, "Ziel.md", emptyList()) })
        val flipped = bytes.copyOf().also { data -> String(data, Charsets.ISO_8859_1).indexOf("note.md").let { data[it + 12] = (data[it + 12].toInt() xor 0x55).toByte() } }
        assertEquals("damaged", problem { readInsertArchive(flipped, null, "Ziel.md", emptyList()) })
    }

    @Test
    fun pdfNotesAndMissingNotesSaySo() {
        val root = FanoteTestVault.build()
        val io = DirectoryVault(root)
        assertEquals("pdf", problem { readInsertSource(NoteStore(io), io, "Skript.pdf", "Alt.md", emptyList()) })
        assertEquals("source-gone", problem { readInsertSource(NoteStore(io), io, "Weg.md", "Alt.md", emptyList()) })
        assertEquals("story", problem { readInsertSource(NoteStore(io), io, "Roman.story", "Alt.md", emptyList()) })
    }

    private val ownObjects = """{"textFields":[${box("feld", 0.4)}],"noteLinks":[{"id":"nl-own","sourcePath":"Ziel.md","targetPath":"Q.md","page":1,"x":0.5,"y":0.5,"label":"Q"}],"annotations":[{"id":"an-own","kind":"stamp","page":1,"x":0.6,"y":0.6,"stamp":"event","size":24}]}"""

    /** What the app does to the note's objects when the page grows (FaNotesViewModel.pageGrew). */
    private fun grown(payload: JsonValue.Obj, from: Sheet, to: Sheet): JsonValue.Obj {
        val padX = to.originX - from.originX
        val next = payload.deepCopy() as JsonValue.Obj
        fun x(v: Double) = keepMarkOnPage(v, from.width, to.width, padX)
        fun y(v: Double) = keepMarkOnPage(v, from.height, to.height, 0.0)
        next.put("noteLinks", noteLinksJson(parseNoteLinkMarks(next).map { it.copy(x = x(it.x), y = y(it.y)) }))
        next.put("textFields", noteTextFieldsJson(noteTextFieldsAfterOriginGrow(parseNoteTextFields(next.array("textFields")), from.width, from.height, to.width, to.height, padX, 0.0)))
        return writeStudyAnnotations(next, studyAfterSheetGrow(readStudyAnnotations(next), from.width, from.height, to.width, to.height, padX, 0.0))
    }

    /** Every object by id, in page px from the text origin. */
    private fun places(payload: JsonValue.Obj, sheet: Sheet): Map<String, String> {
        fun px(x: Double, y: Double) = "%.0f,%.0f".format(x * sheet.width - sheet.originX, y - sheet.originY)
        return parseNoteTextFields(payload.array("textFields")).associate { it.id to px(it.x, noteTextFieldTopPx(it, sheet.width, sheet.height)) + " w%.0f".format(it.width * sheet.width) } +
            parseNoteLinkMarks(payload).associate { it.id to px(it.x, it.y * sheet.height) } +
            readStudyAnnotations(payload).filterIsInstance<StudyStamp>().associate { it.id to px(it.x, it.y * sheet.height) }
    }

    private fun raw(payload: JsonValue.Obj) = listOf("textFields", "noteLinks").map { key ->
        items(payload, key).map { box -> listOf("id", "x", "y", "width").map { box.double(it) ?: box.string(it) } }
    } + readStudyAnnotations(payload)

    private fun items(payload: JsonValue.Obj, key: String) = payload.array(key)?.items.orEmpty().map { it as JsonValue.Obj }

    @Test
    fun anUndoOnAGrownPagePutsTheNotesOwnObjectsBackExactly() {
        val target = note("Ziel", payload = ownObjects)
        val result = insertNote(target, note("Quelle", payload = """{"textFields":[${box("a", 0.2)}]}"""), ::height)
        val placed = result.placed
        val on = placed.to
        for ((name, to) in listOf("bottom" to on.copy(height = on.height + 455), "right" to on.copy(width = on.width + 396), "left" to on.copy(width = on.width + 108, originX = on.originX + 108))) {
            // With pictures or PDF pages behind the ink the app leaves the numbers as they are when the page grows.
            for ((kind, payload) in listOf("moved along" to grown(result.payload, on, to), "left as written" to result.payload)) {
                val (_, bare) = withoutInsertedNote(result.markdown, payload, placed, to)
                assertEquals(raw(target.payload), raw(bare), "$name, $kind")
                // The ink's redo brings the grown page back.
                val (text, again) = withInsertedNoteAgain("Ziel", bare, placed, placed.from, to)
                assertEquals(places(grown(result.payload, on, to), to), places(again, to), "$name, $kind: redo")
                assertEquals(raw(target.payload), raw(withoutInsertedNote(text, again, placed, to).second), "$name, $kind: undo again")
            }
        }
    }

    @Test
    fun whatWasMovedOrAddedSinceKeepsItsPlaceThroughAnUndo() {
        val target = note("Ziel", payload = ownObjects)
        val result = insertNote(target, note("Quelle", payload = """{"textFields":[${box("a", 0.2)}]}"""), ::height)
        val placed = result.placed
        val to = placed.to.copy(width = placed.to.width + 108, height = placed.to.height + 455, originX = placed.to.originX + 108)
        val payload = grown(result.payload, placed.to, to)
        // The own box and stamp moved, a link put down: all still within the sheet of before.
        fun at(x: Double, y: Double) = (x + to.originX) / to.width to y / to.height
        val moved = parseNoteTextFields(payload.array("textFields")).map { if (it.id == "feld") it.copy(x = at(100.0, 0.0).first, y = 200.0 / (to.width * it.aspect!!)) else it }
        payload.put("textFields", noteTextFieldsJson(moved))
        payload.put("noteLinks", noteLinksJson(parseNoteLinkMarks(payload) + NoteLinkMark("nl-new", "Ziel.md", "Q.md", at(300.0, 400.0).first, at(300.0, 400.0).second)))
        val marks = readStudyAnnotations(payload).map { if (it is StudyStamp) it.copy(x = at(500.0, 600.0).first, y = at(500.0, 600.0).second) else it }
        val before = places(writeStudyAnnotations(payload, marks), to)
        val (_, bare) = withoutInsertedNote(result.markdown, writeStudyAnnotations(payload, marks), placed, to)
        val after = places(bare, placed.from)
        assertEquals(setOf("feld", "nl-own", "nl-new", "an-own"), after.keys)
        for (id in listOf("nl-new", "an-own", "nl-own")) assertEquals(before[id], after[id], id)
        assertEquals(before["feld"]!!.substringBefore(' '), after["feld"]!!.substringBefore(' '))
    }

    @Test
    fun anUndoneBoxIsNotBroughtBackByAnotherWindowOrDevice() {
        val result = insertNote(note("Ziel", payload = ownObjects), note("Quelle", payload = """{"textFields":[${box("a", 0.2)}]}"""), ::height, now = 1_000_000)
        val inserted = parseNoteTextFields(result.payload.array("textFields"))
        val (_, bare) = withoutInsertedNote(result.markdown, result.payload, result.placed, now = 2_000_000)
        val stored = parseNoteTextFields(bare.array("textFields"))
        val stones = parseNoteTextFieldTombstones(bare.array("textFieldTombstones"))
        assertEquals(result.placed.boxIds, stones.map { it.id }.toSet())
        // A window that still shows the inserted box, and never saw it on disk, saves over the undone note.
        fun window(deleted: List<NoteTextFieldTombstone>) = noteTextFieldsForSave(emptyList(), inserted, emptyList(), stored, deleted, 3_000_000).fields.map { it.id }.toSet()
        assertEquals(inserted.map { it.id }.toSet(), window(emptyList()), "without the record it would come back")
        assertEquals(setOf("feld"), window(stones))
        // A redo is newer than that delete.
        val again = withInsertedNoteAgain("Ziel", bare, result.placed, now = 4_000_000).second
        val back = parseNoteTextFields(again.array("textFields")).single { it.id != "feld" }
        assertTrue(back.updatedAt!! > stones.single().deletedAt)
        assertEquals(emptyList(), parseNoteTextFieldTombstones(again.array("textFieldTombstones")))
    }

    @Test
    fun anArchiveThatUnpacksToTooMuchIsRefusedAndLeavesNothing() {
        fun scratch() = java.io.File(System.getProperty("java.io.tmpdir")).list().orEmpty().filter { it.startsWith("fanote-insert") }.toSet()
        val before = scratch()
        fun refused(bytes: ByteArray) = problem { readInsertArchive(bytes, null, "T.md", emptyList()).close() }
        val generator = FanoteTestVault.generator
        val big = newMarkdownFanote("Q", ByteArray(17 * 1024 * 1024) { 'a'.code.toByte() }, generator, now)
        assertTrue(big.size < 100_000)
        assertEquals("source-too-big", refused(big))
        // Many entries, each small enough, together too much.
        val part = ByteArray(15 * 1024 * 1024)
        val many = writeFanote(FanoteWriteInput(kind = "markdown", title = "Q", created = now, modified = now, generator = generator,
            entries = linkedMapOf("note.md" to "Q".toByteArray()) + (1..9).associate { "files/$it.bin" to part })).bytes
        assertEquals("source-too-big", refused(many))
        // A header that says less than is inside: the reader stops at what it says.
        val honest = newMarkdownFanote("Q", ByteArray(2 * 1024 * 1024) { 'a'.code.toByte() }, generator, now)
        val lying = honest.copyOf()
        val size = 2 * 1024 * 1024
        val declared = byteArrayOf(0, 0, (size shr 16).toByte(), 0)
        var found = 0
        for (i in 0..lying.size - 4) if (declared.indices.all { lying[i + it] == declared[it] }) { lying[i + 2] = 0; lying[i + 1] = 16; found++ }
        assertTrue(found > 0)
        assertEquals("damaged", refused(lying))
        assertEquals(before, scratch())
    }
}
