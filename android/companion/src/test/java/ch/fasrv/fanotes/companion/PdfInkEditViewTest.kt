package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.os.Looper
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteTextFieldEditor
import ch.fasrv.fanotes.desk.NoteTextFieldSurface
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.famd.companionPath
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.PdfInkEditSetup
import ch.fasrv.fanotes.ink.PdfRenderedPage
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.ink.desktopPdfInkPages
import ch.fasrv.fanotes.ink.holds
import ch.fasrv.fanotes.ink.localPoint
import ch.fasrv.fanotes.ink.newInkDocument
import ch.fasrv.fanotes.ink.normalizedToScreen
import ch.fasrv.fanotes.ink.pdfFrameAspects
import ch.fasrv.fanotes.ink.pdfLayoutPin
import ch.fasrv.fanotes.ink.preparePdfInkEdit
import ch.fasrv.fanotes.ink.sheetPoint
import ch.fasrv.fanotes.json.JsonValue
import java.io.File
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Writing on PDF pages in Kanti+: the pen draws where it touches the page (stored so every client places it there),
 * a stroke stays on the page it started on, text boxes are placed and moved with the text tool, and the editor saves
 * only the note's sidecar, with the disk guard.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PdfInkEditViewTest {
    private val w = 720
    private val h = 1280
    private val a4 = 842.0 / 595.0

    @Before
    fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun setup(pages: Int): PdfInkEditSetup =
        preparePdfInkEdit(newInkDocument("Skript", "blank", ""), JsonValue.Obj(), List(pages) { PdfRenderedPage(595.0, 842.0) })

    private fun pdfView(setup: PdfInkEditSetup, page: Int): CompanionInkView {
        val session = InkSession(setup.document).apply { fixedSheet = true }
        val view = inkView(session, w, h)
        view.pageClip = setup.pages
        val box = setup.pages[page]
        view.focusSheet((box.left - 8).toFloat(), (box.top - 8).toFloat(), (box.width + 16).toFloat())
        return view
    }

    /** Screen px of page-local ([u], [v]) on page [page] as [view] shows it. */
    private fun screenOf(view: CompanionInkView, setup: PdfInkEditSetup, page: Int, u: Double, v: Double): Pair<Float, Float> {
        val (x, y) = setup.pages[page].sheetPoint(u, v)
        val doc = view.session.document
        return normalizedToScreen(x / doc.sourceWidth, y / doc.sourceHeight, view.shownCamera, w.toFloat(), doc.sourceWidth, doc.sourceHeight)
    }

    /** Page-local spots joined by samples a few screen px apart, as a real pen sends them. */
    private fun dense(spots: List<Pair<Double, Double>>, steps: Int = 30): List<Pair<Double, Double>> =
        listOf(spots.first()) + spots.zipWithNext().flatMap { (a, b) -> (1..steps).map { i -> val f = i / steps.toDouble(); (a.first + (b.first - a.first) * f) to (a.second + (b.second - a.second) * f) } }

    private fun penStroke(view: CompanionInkView, points: List<Pair<Float, Float>>) {
        val script = TouchScript()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, points.first().first, points.first().second, MotionEvent.TOOL_TYPE_STYLUS))
        for (point in points.drop(1)) view.onTouchEvent(script.one(MotionEvent.ACTION_MOVE, point.first, point.second, MotionEvent.TOOL_TYPE_STYLUS))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, points.last().first, points.last().second, MotionEvent.TOOL_TYPE_STYLUS))
    }

    @Test
    fun aStrokeOnPageSixtyIsStoredWhereTheDesktopShowsIt() {
        val setup = setup(60)
        val view = pdfView(setup, 59)
        val spots = dense(listOf(0.1 to 0.2, 0.4 to 0.25, 0.8 to 0.6))
        penStroke(view, spots.map { (u, v) -> screenOf(view, setup, 59, u, v) })
        val doc = view.session.document
        assertEquals(setup.document.sourceWidth, doc.sourceWidth, 0.0)
        assertEquals(setup.document.sourceHeight, doc.sourceHeight, 0.0)
        val stroke = doc.strokes.single()
        // The desktop's own layout of this sheet (and the web's, which reads the same pdfLayout).
        val desktop = desktopPdfInkPages(doc.sourceWidth, doc.sourceHeight, List(60) { a4 }, doc.pdfLayoutPin())
        // Every sample is kept (the last one twice: the pen's lift repeats it).
        assertTrue(stroke.pointCount >= spots.size)
        spots.forEachIndexed { index, (u, v) ->
            val (pu, pv) = desktop[59].localPoint(stroke.x(index) * doc.sourceWidth, stroke.y(index) * doc.sourceHeight)
            assertEquals(u, pu, 2e-3)
            assertEquals(v, pv, 2e-3)
        }
    }

    @Test
    fun aStrokeStaysOnThePageItStartedOn() {
        val setup = setup(3)
        val view = pdfView(setup, 0)
        val page = setup.pages[0]
        // Starts on the page, leaves it to the right (beside the column), comes back.
        val path = dense(listOf(0.5 to 0.3, 0.9 to 0.3, 1.2 to 0.3, 1.3 to 0.35, 0.9 to 0.4, 0.7 to 0.4), steps = 12)
        penStroke(view, path.map { (u, v) -> screenOf(view, setup, 0, u, v) })
        val doc = view.session.document
        assertEquals(2, doc.strokes.size)
        for (stroke in doc.strokes) for (i in 0 until stroke.pointCount) {
            assertTrue("point $i off the page", page.holds(stroke.x(i) * doc.sourceWidth, stroke.y(i) * doc.sourceHeight))
        }
        // The first piece ends on the page's right border, the second starts there.
        val first = doc.strokes[0]
        assertEquals(1.0, page.localPoint(first.x(first.pointCount - 1) * doc.sourceWidth, 0.0).first, 1e-6)
        val second = doc.strokes[1]
        assertEquals(1.0, page.localPoint(second.x(0) * doc.sourceWidth, 0.0).first, 1e-6)
        // A stroke that starts in the gap between pages draws nothing.
        val gapY = page.top + page.height + 8
        val doc2 = view.session.document
        val (gx, gy) = normalizedToScreen(0.5, gapY / doc2.sourceHeight, view.shownCamera, w.toFloat(), doc2.sourceWidth, doc2.sourceHeight)
        penStroke(view, (0..20).map { gx + it * 2f to gy + it * 10f })
        assertEquals(2, view.session.document.strokes.size)
    }

    @Test
    fun theHighlighterWritesTheDesktopTextmarker() {
        val setup = setup(1)
        val view = pdfView(setup, 0)
        view.highlighter = true
        view.penColor = "#ffd43b"
        view.penWidth = 22.0
        penStroke(view, dense(listOf(0.2 to 0.2, 0.6 to 0.2)).map { (u, v) -> screenOf(view, setup, 0, u, v) })
        val stroke = view.session.document.strokes.single()
        assertEquals("highlighter", stroke.brush)
        assertEquals("art", stroke.purpose)
        assertEquals(1.0, stroke.opacity!!, 0.0)
        assertFalse(stroke.pressureEnabled)
        assertEquals(22.0, stroke.baseWidth, 0.0)
        assertTrue(isHighlighterStroke(stroke))
        assertEquals(HIGHLIGHTER_ALPHA, inkStrokeAlpha(stroke), 1e-9)
    }

    @Test
    fun thePagesAreDrawnUnderTheInk() {
        val setup = setup(4)
        val view = pdfView(setup, 1)
        val source = FakePdfSource(4)
        val backdrop = PdfSheetBackdrop(source, setup.pages, setup.turns, onReady = { view.invalidate() })
        view.backdrop = backdrop
        val bitmap = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        // Pages render off the main thread; draw until they are in, then once more.
        var frames = 0
        while (frames < 400 && backdrop.renders < 3) { view.draw(Canvas(bitmap)); idle(); Thread.sleep(5); frames++ }
        idle()
        view.draw(Canvas(bitmap))
        assertTrue(backdrop.renders > 0)
        // Page 2 fills the screen: the fake page's text bars (#c9cdd8) show through the ink layer.
        val (cx, top) = screenOf(view, setup, 1, 0.5, 0.2)
        val (_, bottom) = screenOf(view, setup, 1, 0.5, 0.6)
        val bars = (top.toInt().coerceAtLeast(0) until bottom.toInt().coerceAtMost(h)).count { y ->
            val pixel = bitmap.getPixel(cx.toInt(), y)
            android.graphics.Color.red(pixel) in 190..212 && android.graphics.Color.blue(pixel) in 206..226
        }
        assertTrue("no page drawn under the ink", bars > 0)
    }

    /** A host over a [NoteTextFieldEditor], as the note editor is. */
    private class Boxes(override val textSurface: NoteTextFieldSurface) : TextBoxHost {
        val editor = NoteTextFieldEditor(JsonValue.Obj())
        override val textFields: List<NoteTextField> get() = editor.fields
        override var selectedTextField: String? = null
        override fun selectTextField(id: String?) { selectedTextField = id }
        override fun placeTextField(x: Double, y: Double) { selectedTextField = editor.place(textSurface, x, y, 16)?.id }
        override fun moveTextField(id: String, point: NoteLinkPoint) { editor.move(id, point, textSurface) }
        override fun resizeTextField(id: String, width: Double) { editor.resize(id, width) }
        override fun toggleTextTask(id: String, line: Int) { editor.toggleTask(id, line) }
    }

    @Test
    fun theTextToolPlacesAndMovesBoxesOnPages() {
        val setup = setup(2)
        val view = pdfView(setup, 0)
        val host = Boxes(NoteTextFieldSurface.pdf(setup.pages, setup.document.sourceWidth, setup.document.sourceHeight, setup.border))
        view.textHost = host
        view.textMode = true
        val (tx, ty) = screenOf(view, setup, 0, 0.3, 0.4)
        val script = TouchScript()
        view.onTouchEvent(script.one(MotionEvent.ACTION_DOWN, tx, ty))
        view.onTouchEvent(script.one(MotionEvent.ACTION_UP, tx, ty))
        val placed = host.editor.fields.single()
        assertEquals(1, placed.page)
        assertEquals(0.3, placed.x, 2e-3)
        assertEquals(0.4, placed.y, 2e-3)
        assertNull(placed.aspect)
        assertEquals(placed.id, host.selectedTextField)
        host.editor.setText(placed.id, "Notiz")
        // Drag the box by its top-left corner to page-local (0.5, 0.7).
        val (gx, gy) = screenOf(view, setup, 0, 0.3 + 0.01, 0.4 + 0.004)
        val (dx, dy) = screenOf(view, setup, 0, 0.5 + 0.01, 0.7 + 0.004)
        val drag = TouchScript()
        view.onTouchEvent(drag.one(MotionEvent.ACTION_DOWN, gx, gy))
        view.onTouchEvent(drag.one(MotionEvent.ACTION_MOVE, (gx + dx) / 2, (gy + dy) / 2))
        view.onTouchEvent(drag.one(MotionEvent.ACTION_MOVE, dx, dy))
        view.onTouchEvent(drag.one(MotionEvent.ACTION_UP, dx, dy))
        val moved = host.editor.fields.single()
        assertEquals(0.5, moved.x, 3e-3)
        assertEquals(0.7, moved.y, 3e-3)
        assertTrue(moved.updatedAt!! >= placed.updatedAt!!)
        assertTrue(view.session.document.strokes.isEmpty())
        // Drawn over the page where the desktop puts it (nothing crashes on a frame with boxes).
        view.draw(Canvas(Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)))
    }

    @Test
    fun theEditorSavesOnlyTheSidecarRecordsTheFrameAndMergesNothingAway() {
        val fixture = ReaderFixture()
        val pdf = ByteArray(2048) { (it * 7 % 251).toByte() }
        fixture.writeBytes("Kurs/Skript.pdf", pdf)
        val model = fixture.model()
        val editor = fixture.open(model, "Kurs/Skript.pdf")
        assertTrue(editor.isPdf)
        assertFalse(editor.readOnly)
        // Page 1 is turned by its /Rotate: the desktop records the frame of a blank note on its first save.
        val setup = editor.preparePdf(listOf(PdfRenderedPage(842.0, 595.0, 90), PdfRenderedPage(595.0, 842.0)), sidePagesExist = false)!!
        val session = editor.session!!
        val (x, y) = setup.pages[1].sheetPoint(0.5, 0.5)
        session.beginStroke()
        session.addSample(StrokePoint(x / session.document.sourceWidth, y / session.document.sourceHeight, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), "2026-12-01T08:00:00.000Z")
        editor.inkChanged()
        editor.placeTextField(x, y + 40)
        val id = editor.selectedTextField!!
        editor.setTextFieldText(id, "Merke")
        editor.restyleTextField(id, fontSize = 28, setColor = true, color = "#1f8a5b", bold = true)
        assertTrue(runBlocking { editor.save() })
        assertArrayEquals(pdf, File(fixture.vault, "Kurs/Skript.pdf").readBytes())
        val stored = model.graph.store.readNote("Kurs/Skript.pdf")
        assertEquals(2.0, stored.payload.double("pdfFrame")!!, 0.0)
        assertEquals(820.0, stored.document.pdfLayoutPin()!!.column, 0.0)
        assertEquals(1, stored.document.strokes.size)
        val box = parseNoteTextFields(stored.payload.array("textFields")).single()
        assertEquals(listOf("Merke", 28, "#1f8a5b", true, 2), listOf(box.text, box.fontSize, box.color, box.bold, box.page))
        // Where the reader and the desktop put the box: page 2 at the spot it was placed.
        val (u, v) = desktopPdfInkPages(stored.document.sourceWidth, stored.document.sourceHeight, pdfFrameAspects(listOf(PdfRenderedPage(842.0, 595.0, 90), PdfRenderedPage(595.0, 842.0)), ch.fasrv.fanotes.ink.PdfInkFrame.PAGE), stored.document.pdfLayoutPin())[1]
            .localPoint(x, y + 40)
        assertEquals(u, box.x, 1e-9)
        assertEquals(v, box.y, 1e-9)
        editor.selectTextField(null)
    }

    @Test
    fun aPdfNoteChangedElsewhereWhileEditingBecomesAConflictCopy() {
        val fixture = ReaderFixture()
        val pdf = ByteArray(1024) { (it * 3 % 251).toByte() }
        fixture.writeBytes("Skript.pdf", pdf)
        val model = fixture.model()
        val editor = fixture.open(model, "Skript.pdf")
        val setup = editor.preparePdf(List(2) { PdfRenderedPage(595.0, 842.0) }, false)!!
        // Another device writes the note meanwhile.
        val store = model.graph.store
        val theirs = store.readNote("Skript.pdf")
        val theirSession = InkSession(setup.document).apply { fixedSheet = true }
        theirSession.beginStroke()
        theirSession.addSample(StrokePoint(0.3, 0.3, 1.0, 0.5, 0.0, 0.0, "pen"))
        theirSession.endStroke(StrokeStyle(), "2026-12-01T08:00:00.000Z")
        store.save(theirs, theirSession.document, theirs.markdown)
        val famd = File(fixture.vault, companionPath("Skript.pdf", ".famd"))
        val onDisk = famd.readBytes()

        val session = editor.session!!
        session.beginStroke()
        session.addSample(StrokePoint(0.6, 0.2, 1.0, 0.5, 0.0, 0.0, "pen"))
        session.endStroke(StrokeStyle(), "2026-12-01T08:00:00.000Z")
        editor.inkChanged()
        assertFalse(runBlocking { editor.save() })
        assertArrayEquals(onDisk, famd.readBytes())
        assertArrayEquals(pdf, File(fixture.vault, "Skript.pdf").readBytes())
        val copies = fixture.vault.listFiles()!!.map { it.name }.filter { it.contains("Konflikt") || it.contains("onflict") }
        assertTrue("conflict copy: $copies", copies.any { it.endsWith(".pdf") } && copies.any { it.endsWith(".famd") })
    }

    @Test
    fun boxesOnDesktopSidePagesAreDrawnNowhere() {
        val setup = setup(2)
        val side = NoteTextField("tf-side", 1, 0.2, 0.3, 0.5, "Zusatzseite", 24, color = "#c62f4a", bold = true, side = true)
        fun blank(bitmap: Bitmap) = (0 until bitmap.width step 4).all { x -> (0 until bitmap.height step 4).all { y -> bitmap.getPixel(x, y) == 0 } }
        // The reader's page bitmap.
        val pageBitmap = Bitmap.createBitmap(400, (400 * a4).toInt(), Bitmap.Config.ARGB_8888)
        drawTextBoxesOnPdfPage(pageBitmap, PdfPageBoxes(setup.pages[0], setup.border, listOf(side)))
        assertTrue("reader drew a side-page box", blank(pageBitmap))
        // The handwriting preview of a Markdown sheet.
        val preview = runBlocking { rasterizeInkPage(newInkDocument("Notiz", "dots", "").copy(sourceWidth = 900.0, sourceHeight = 1200.0), 300, boxes = listOf(side)) }!!
        assertTrue("preview drew a side-page box", blank(preview))
        // The editor: not drawn, not hit, so it cannot be opened, moved or resized.
        val view = pdfView(setup, 0)
        val host = Boxes(NoteTextFieldSurface.pdf(setup.pages, setup.document.sourceWidth, setup.document.sourceHeight, setup.border))
        val payload = JsonValue.Obj().also { it.put("textFields", ch.fasrv.fanotes.desk.noteTextFieldsJson(listOf(side))) }
        val sideHost = object : TextBoxHost by host {
            val editor = NoteTextFieldEditor(payload)
            override val textFields: List<NoteTextField> get() = editor.fields
        }
        view.textHost = sideHost
        val (x, y) = setup.pages[0].sheetPoint(0.25, 0.32)
        assertNull(view.textBoxes.hit(x, y, 1f, 10.0))
        val canvas = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        view.textBoxes.draw(Canvas(canvas), 1f, 0f, 0f, 2000f, 3000f, 0xFF2563C9.toInt())
        assertTrue("editor drew a side-page box", blank(canvas))
    }
}
