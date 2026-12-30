package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.insertSectionWithPictures
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.sectionsOf
import ch.fasrv.fanotes.ink.toggleSectionWithPictures
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** The app's undo of a section edit (FaNotesViewModel.undo/redo): the ink step and the places of the boxes it moved. */
class SectionTextBoxHistoryTest {
    private fun stroke(y: Double) = InkStroke(
        points = listOf(StrokePoint(0.2, y, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.4, y, 1.0, 0.5, 0.0, 0.0, "pen")),
        baseWidth = 3.0,
        pressureEnabled = false,
        color = "#202333",
    )

    private class App(val session: InkSession, var fields: List<NoteTextField>) {
        val history = SectionTextBoxHistory()

        /** FaNotesViewModel.insertSection / toggleSectionOf + applySectionTextBoxes. */
        fun edit(run: (List<ch.fasrv.fanotes.ink.SheetTextBoxSpan>) -> ch.fasrv.fanotes.ink.SectionEdit): ch.fasrv.fanotes.ink.SectionEdit {
            val doc = session.document
            val result = run(sectionTextBoxSpans(fields, doc.sourceWidth, doc.sourceHeight))
            session.updateDocument(result.document)
            val moved = noteTextFieldsAfterSectionMoves(fields, result.textBoxMoves, result.document.sourceWidth, result.document.sourceHeight)
            history.record(session, fields, result)
            fields = moved
            return result
        }

        fun undo() {
            val stamp = session.undoStamp
            if (session.undo()) history.undo(stamp, session, fields)?.let { fields = noteTextFieldsWithPlaces(fields, it) }
        }

        fun redo() {
            if (session.redo()) history.redo(session.undoStamp, session, fields)?.let { fields = noteTextFieldsWithPlaces(fields, it) }
        }

        fun type(id: String, text: String) {
            fields = fields.map { if (it.id == id) it.copy(text = text) else it }
        }
    }

    private fun app(): App {
        val document = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(strokes = listOf(stroke(0.3), stroke(0.7)))
        val below = NoteTextField(id = "tf-below", page = 1, x = 0.5, y = 0.7, width = 0.3, text = "unten", fontSize = 16)
        val above = NoteTextField(id = "tf-above", page = 1, x = 0.5, y = 0.02, width = 0.3, text = "oben", fontSize = 16)
        return App(InkSession(document), listOf(above, below))
    }

    @Test
    fun undoAndRedoOfASectionInsertMoveTheBoxesBackAndForthAndKeepTypedText() {
        val app = app()
        val start = app.fields
        val sheetBefore = app.session.document
        val edit = app.edit { boxes -> insertSectionWithPictures(app.session.document, 0.5, textBoxes = boxes) }
        assertTrue("tf-below" in edit.textBoxMoves, "the insert moved the box below it")
        val moved = app.fields
        assertNotEquals(start[1].y, moved[1].y)
        val sheetAfter = app.session.document
        assertEquals(
            noteTextFieldTopPx(start[0], sheetBefore.sourceWidth, sheetBefore.sourceHeight),
            noteTextFieldTopPx(moved[0], sheetAfter.sourceWidth, sheetAfter.sourceHeight),
            1e-6,
            "the box above stays on its sheet px (the taller sheet gives it a basis)",
        )

        app.type("tf-below", "unten, nach dem Einfügen getippt")
        app.undo()
        assertEquals(start[1].y, app.fields[1].y, "undo puts the box back")
        assertEquals(start[1].aspect, app.fields[1].aspect, "with its basis")
        assertEquals("unten, nach dem Einfügen getippt", app.fields[1].text, "text typed since stays")
        app.redo()
        assertEquals(listOf(moved[1].y, moved[1].aspect), listOf(app.fields[1].y, app.fields[1].aspect), "redo moves it again")
        assertEquals("unten, nach dem Einfügen getippt", app.fields[1].text)
    }

    @Test
    fun undoOfAFoldAndOfItsUnfoldRestoreTheBoxesBelow() {
        val app = app()
        val inserted = app.edit { boxes -> insertSectionWithPictures(app.session.document, 0.1, textBoxes = boxes) }
        val id = requireNotNull(inserted.sectionId)
        val open = app.fields
        val folded = app.edit { boxes -> toggleSectionWithPictures(app.session.document, id, textBoxes = boxes) }
        assertTrue(sectionsOf(app.session.document).single { it.id == id }.collapsed)
        assertTrue("tf-below" in folded.hiddenTextBoxes, "the fold holds the box in its body")
        app.undo()
        assertEquals(open, app.fields, "undo of the fold: every box where it was")
        assertTrue(!sectionsOf(app.session.document).single { it.id == id }.collapsed)
        app.redo()
        app.edit { boxes -> toggleSectionWithPictures(app.session.document, id, textBoxes = boxes) }
        val unfolded = app.fields
        app.undo()
        app.undo()
        assertEquals(open, app.fields, "two undos: back before the fold")
        app.redo()
        app.redo()
        assertEquals(unfolded, app.fields)
    }

    @Test
    fun anInkUndoThatIsNoSectionEditLeavesTheBoxesAlone() {
        val history = SectionTextBoxHistory()
        val box = NoteTextField(id = "a", page = 1, x = 0.1, y = 0.5, width = 0.3, text = "x", fontSize = 16)
        history.record(7, listOf(box), listOf(box.copy(y = 0.6, aspect = 1.4)))
        assertNull(history.undo(8), "another ink step: nothing to restore")
        assertEquals(mapOf("a" to SectionTextBoxHistory.Place(0.5, null)), history.undo(7))
        assertNull(history.undo(7), "taken once")
        assertNull(history.redo(9))
        assertEquals(mapOf("a" to SectionTextBoxHistory.Place(0.6, 1.4)), history.redo(7))
        history.record(10, listOf(box), listOf(box))
        assertEquals(mapOf("a" to SectionTextBoxHistory.Place(0.5, null)), history.undo(7), "an edit that moved nothing records nothing")
        val list = listOf(box)
        assertSame(list, noteTextFieldsWithPlaces(list, mapOf("a" to SectionTextBoxHistory.Place(0.5, null))), "same places: the same list")
        assertSame(list, noteTextFieldsWithPlaces(list, mapOf("gone" to SectionTextBoxHistory.Place(0.1, null))), "a box deleted since stays deleted")
    }

    /** A section insert is undone, [act] changes the boxes (while a palm rubs, or without one), then redo and undo as on the tablet. */
    private fun aroundARedo(palm: Boolean, told: Boolean = false, act: App.() -> Unit): Triple<App, List<NoteTextField>, List<NoteTextField>> {
        val app = app()
        app.edit { boxes -> insertSectionWithPictures(app.session.document, 0.5, textBoxes = boxes) }
        val inserted = app.session.document.strokes
        app.undo()
        val ink = app.session.document.strokes
        if (palm) {
            app.session.beginErase()
            assertTrue(app.session.eraseSamples(listOf(StrokePoint(0.3, 0.3, 0.0, 0.5, 0.0, 0.0, "touch")), 12.0, "2026-01-01T00:00:01.000Z"))
        }
        app.act()
        if (told) app.session.dropSetAsideRedo()
        if (palm) assertTrue(app.session.cancelErase("2026-01-01T00:00:02.000Z"))
        assertEquals(ink, app.session.document.strokes)
        assertEquals(!told, app.session.canRedo)
        app.redo()
        assertEquals(if (told) ink else inserted, app.session.document.strokes)
        val redone = app.fields
        if (!told) app.undo()
        assertEquals(ink, app.session.document.strokes)
        return Triple(app, redone, app.fields)
    }

    /** The tablet does not tell the session that a box changed while a palm rubbed: the redo that comes back may not cost any text or box. */
    @Test
    fun aRedoThatOutlivesAPalmKeepsTheBoxesChangedAddedAndDeletedMeanwhile() {
        val added = NoteTextField(id = "tf-new", page = 1, x = 0.1, y = 0.8, width = 0.3, text = "neu", fontSize = 16)
        val acts = listOf<Pair<String, App.() -> Unit>>(
            "text" to { type("tf-below", "geändert") },
            "size" to { fields = fields.map { if (it.id == "tf-below") it.copy(x = 0.2, width = 0.6, fontSize = 24) else it } },
            "added" to { fields = fields + added },
            "deleted" to { fields = fields.filter { it.id != "tf-below" } },
            "all" to { type("tf-above", "geändert"); fields = fields.filter { it.id != "tf-below" } + added },
        )
        for ((name, act) in acts) {
            val wanted = app().apply(act).fields
            val (_, redone, undone) = aroundARedo(palm = true, act = act)
            fun List<NoteTextField>.placeless() = map { it.copy(y = 0.0, aspect = null) }
            assertEquals(wanted.placeless(), redone.placeless(), "$name, redo")
            assertPlaced(wanted, undone, "$name, undo")
            assertEquals(aroundARedo(palm = false, act = act).let { it.second to it.third }, redone to undone, "$name: as without a palm")
        }
    }

    private fun assertPlaced(wanted: List<NoteTextField>, now: List<NoteTextField>, what: String) {
        fun List<NoteTextField>.places() = map { listOf(it.id, it.text, it.x, it.width, Math.round(100 * it.y * (it.aspect ?: (1273.0 / 900.0)))) }
        assertEquals(wanted.places(), now.places(), what)
    }

    /** A box moved meanwhile keeps that move, with a palm as without one; told of the change, the session has no redo left. */
    @Test
    fun aBoxMovedWhileAPalmRubsStaysWhereTheUserPutIt() {
        val act: App.() -> Unit = { fields = fields.map { if (it.id == "tf-below") it.copy(y = 0.9) else it } }
        assertEquals(aroundARedo(palm = false, act = act).let { it.second to it.third }, aroundARedo(palm = true, act = act).let { it.second to it.third })
        val wanted = app().apply(act).fields
        assertPlaced(wanted, aroundARedo(palm = true, act = act).third, "undo")
        val (_, redone, undone) = aroundARedo(palm = true, told = true, act = act)
        assertEquals(wanted, redone)
        assertEquals(wanted, undone)
    }
}
