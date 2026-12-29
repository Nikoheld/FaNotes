package ch.fasrv.fanotes

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.Looper
import android.view.View
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.ink.StrokeStyle
import ch.fasrv.fanotes.vault.newMarkdownFanote
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements

/** "In aktuelle Notiz", writing on the sheet, closing and opening again: the sheet stands where the ink was written. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class, shadows = [SheetStaysUnderInkTest.OnePagePdf::class, SheetStaysUnderInkTest.OnePagePdf.Page::class])
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SheetStaysUnderInkTest {
    /** Robolectric has no PDF renderer: one empty A4 page. */
    @Implements(PdfRenderer::class)
    class OnePagePdf {
        @Implementation fun __constructor__(input: android.os.ParcelFileDescriptor) = Unit
        @Implementation fun getPageCount() = 1
        @Implementation fun close() = Unit
        @Implementation fun openPage(index: Int): PdfRenderer.Page = org.robolectric.shadow.api.Shadow.newInstanceOf(PdfRenderer.Page::class.java)

        @Implements(PdfRenderer.Page::class)
        class Page {
            @Implementation fun getWidth() = 595
            @Implementation fun getHeight() = 842
            @Implementation fun close() = Unit
            @Implementation fun render(target: Bitmap, clip: android.graphics.Rect?, transform: android.graphics.Matrix?, mode: Int) = Unit
        }
    }

    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private fun file(path: String) = java.io.File(graph.defaultRoot, path)
    private var shown: FaNotesViewModel? = null

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(50))
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what; message: ${shown?.message?.value}", until())
    }

    private val png by lazy {
        java.io.ByteArrayOutputStream().also { Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
    }
    private val pdf = "%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n".toByteArray()

    private fun opened(path: String): FaNotesViewModel {
        val model = FaNotesViewModel(ApplicationProvider.getApplicationContext()).also { shown = it }
        shadowOf(Looper.getMainLooper()).idle()
        model.openPath(path)
        settle("$path open") { model.open.value?.path == path && model.backdrop.value.size == model.open.value!!.worksheets.size &&
            // The start may show the note first: its second reading takes the sheets away for a moment.
            model.openJob?.isCompleted != false }
        return model
    }

    private fun insert(model: FaNotesViewModel, kind: String) {
        val sheets = model.open.value!!.worksheets.size
        if (kind == "pdf") model.importWorksheetFile("Blatt.pdf", pdf, "application/pdf", intoCurrent = true)
        else model.importWorksheetFile("Bild.png", png, "image/png", intoCurrent = true)
        settle("$kind inserted") { model.backdrop.value.size == sheets + 1 }
    }

    /** The top of every sheet in page px, from the real paper view with the model's text. */
    private fun tops(model: FaNotesViewModel): List<Double> {
        val view = InkSurfaceView(ApplicationProvider.getApplicationContext())
        view.session = model.session
        view.measure(View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1600, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1200, 1600)
        view.showMarkdown = true
        view.markdown = model.markdown.value
        view.backdrop = model.backdrop.value
        return view.sheetTops()
    }

    private fun write(model: FaNotesViewModel) {
        model.session.beginStroke()
        for (i in 0..2) model.session.addSample(StrokePoint(0.3 + i * 0.01, 0.4, i * 9.0, 0.5, 0.0, 0.0, "pen"))
        model.session.endStroke(StrokeStyle(color = "#112233"), "2026-12-22T00:00:00.000Z")
        model.inkEdited()
    }

    private fun put(path: String, text: String) {
        file(path).parentFile?.mkdirs()
        if (path.endsWith(".fanote")) file(path).writeBytes(newMarkdownFanote("Heft", text.toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T10:00:00.000Z"))
        else file(path).writeText(text)
    }

    private fun stays(path: String, model: FaNotesViewModel, sheets: Int = 1) {
        val before = tops(model)
        assertEquals(sheets, before.size)
        settle("saved") { !model.unsaved.value }
        assertEquals("after the save", before, tops(model))
        val again = opened(path)
        assertTrue(again.session.document.strokes.isNotEmpty())
        assertEquals("reopened", before, tops(again))
        // And after more ink in the note opened again.
        write(again)
        settle("saved again") { !again.unsaved.value }
        assertEquals("reopened twice", before, tops(opened(path)))
    }

    /** Both kinds in both note formats. */
    private fun everywhere(text: String, sheets: Int = 1, steps: (FaNotesViewModel, String) -> Unit) {
        for (kind in listOf("pdf", "bild")) for (end in listOf("md", "fanote")) {
            val path = "$kind-$end.$end"
            put(path, text)
            val model = opened(path)
            steps(model, kind)
            stays(path, model, sheets)
        }
    }

    @Test fun inANewNote() = everywhere("# Neu\n") { model, kind -> insert(model, kind); write(model) }
    @Test fun inAnEmptyNote() = everywhere("") { model, kind -> insert(model, kind); write(model) }
    @Test fun belowTypedText() = everywhere("# Titel\n\nErste Zeile\n\n- a\n- b\n") { model, kind -> insert(model, kind); write(model) }
    @Test fun twoSheets() = everywhere("# Neu\n", sheets = 2) { model, kind -> insert(model, kind); write(model); insert(model, "pdf") }
    @Test fun inANoteThatHasInk() = everywhere("# Neu\n") { model, kind ->
        write(model)
        settle("ink saved") { !model.unsaved.value }
        insert(model, kind)
        write(model)
    }
    @Test fun inANoteWithInkOpenedAgain() = everywhere("# Neu\n") { model, kind ->
        write(model)
        settle("ink saved") { !model.unsaved.value }
        val again = opened(model.open.value!!.path)
        insert(again, kind)
        write(again)
        settle("sheet saved") { !again.unsaved.value }
        val at = tops(again)
        model.openPath(again.open.value!!.path, force = true)
        settle("shown") { model.backdrop.value.size == 1 }
        assertEquals(at, tops(model))
    }
    @Test fun textAddedLater() = everywhere("# Neu\n") { model, kind ->
        insert(model, kind)
        write(model)
        settle("saved") { !model.unsaved.value }
        // Above the sheet, and below its marker with a line break at the end.
        model.updateMarkdown(model.markdown.value.replace("# Neu\n", "# Neu\nDazu\n") + "\nSpäter\n")
    }

    /** The desktop put the sheet in; the first ink comes from the tablet. Opening alone writes nothing. */
    @Test
    fun aSheetFromTheDesktop() {
        put("Vom Desktop.md", "# T\n\n<!-- fanotes-worksheet:ws-1 -->\n")
        put(".fanotes/worksheets/ws-1.json", """{"schemaVersion":1,"id":"ws-1","title":"Bild","kind":"image","mimeType":"image/png","sourceRelativePath":".fanotes/worksheets/ws-1.png"}""")
        file(".fanotes/worksheets/ws-1.png").writeBytes(png)
        val bytes = file("Vom Desktop.md").readBytes()
        val model = opened("Vom Desktop.md")
        model.saveSoon()
        assertArrayEquals(bytes, file("Vom Desktop.md").readBytes())
        assertTrue(!file("Vom Desktop.famd").exists())
        write(model)
        stays("Vom Desktop.md", model)
    }

    /** A note an older version saved keeps the text, and so the place, it has today. */
    @Test
    fun anOlderNoteStaysAsItIs() {
        val old = "# T\n\n<!-- fanotes-worksheet:ws-1 -->\n\n<!-- fanotes-ink:alt -->"
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z","ink":{"schemaVersion":1,"title":"T","paperStyle":"dots","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":0.4,"t":1,"pressure":0.5},{"x":0.3,"y":0.4,"t":2,"pressure":0.5}]}]},"worksheets":[]}"""
        put("Alt.md", "$old\n")
        put("Alt.famd", "$old\n\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
        put(".fanotes/worksheets/ws-1.json", """{"schemaVersion":1,"id":"ws-1","title":"Bild","kind":"image","mimeType":"image/png","sourceRelativePath":".fanotes/worksheets/ws-1.png"}""")
        file(".fanotes/worksheets/ws-1.png").writeBytes(png)
        val model = opened("Alt.md")
        assertEquals(old, model.markdown.value)
        write(model)
        stays("Alt.md", model)
        assertEquals("$old\n", file("Alt.md").readText())
    }

    /** The page grows at the bottom: a link and a box without its sheet's ratio (older files) are fractions of its height. */
    @Test
    fun aBoxAndALinkBesideAPictureStayWhenThePageGetsLonger() {
        put("Lang.md", "# T\n")
        val model = opened("Lang.md")
        insert(model, "bild")
        model.noteTextFields.value = listOf(ch.fasrv.fanotes.desk.NoteTextField(id = "k1", page = 1, x = 0.3, y = 0.4, width = 0.4, text = "Kasten", fontSize = 16))
        model.noteLinks.value = listOf(ch.fasrv.fanotes.desk.NoteLinkMark("l1", "Lang.md", "Ziel.md", 0.2, 0.5))
        fun places() = model.session.document.sourceHeight.let { h -> listOf(ch.fasrv.fanotes.desk.noteTextFieldYOnSheet(model.noteTextFields.value.single(), h / 900.0) * h, model.noteLinks.value.single().y * h) }
        val before = places()
        val view = InkSurfaceView(ApplicationProvider.getApplicationContext())
        view.session = model.session
        view.backdrop = model.backdrop.value
        view.onPageGrew = { a, b, c, d, x, y -> model.pageGrew(a, b, c, d, x, y) }
        view.measure(View.MeasureSpec.makeMeasureSpec(1200, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(1800, View.MeasureSpec.EXACTLY))
        view.layout(0, 0, 1200, 1800)
        var at = Triple(0f, 0f, 1f)
        view.onCamera = { x, y, s -> at = Triple(x, y, s) }
        view.resetView()
        val t = android.os.SystemClock.uptimeMillis()
        for (i in 0..6) {
            val props = arrayOf(android.view.MotionEvent.PointerProperties().apply { id = 0; toolType = android.view.MotionEvent.TOOL_TYPE_STYLUS })
            val coords = arrayOf(android.view.MotionEvent.PointerCoords().apply { x = at.first + (400 + i * 10) * at.third; y = at.second + 1200 * at.third; pressure = 0.6f })
            val action = when (i) { 0 -> android.view.MotionEvent.ACTION_DOWN; 6 -> android.view.MotionEvent.ACTION_UP; else -> android.view.MotionEvent.ACTION_MOVE }
            view.dispatchTouchEvent(android.view.MotionEvent.obtain(t, t + i * 8L, action, 1, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, 0))
        }
        assertTrue("the page got longer", model.session.document.sourceHeight > 1273.0)
        assertEquals(before[0], places()[0], 0.1)
        assertEquals(before[1], places()[1], 0.1)
    }

    private fun FaNotesViewModel.saveSoon() = repeat(40) { shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(100)); Thread.sleep(5) }
}
