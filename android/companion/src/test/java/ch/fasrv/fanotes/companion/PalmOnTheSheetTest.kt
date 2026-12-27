package ch.fasrv.fanotes.companion

import android.app.Application
import android.view.MotionEvent
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkCamera
import ch.fasrv.fanotes.ink.InkSession
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * A palm on the sheet beside the pen, and a touch the system ends: everything the pen wrote is there, exactly once, a finger or palm
 * draws nothing, and the page stays where it is.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PalmOnTheSheetTest {
    @Before fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    /** [penBefore]: a pen was used on this sheet already; until then a finger draws. */
    private inner class Sheet(zoomed: Boolean, penBefore: Boolean, notes: List<ch.fasrv.fanotes.ink.InkStroke> = emptyList()) {
        val view: CompanionInkView = inkView(InkSession(SectionFixtures.base(notes)), 450, 800)
        private val down = LinkedHashMap<Int, Triple<Int, Float, Float>>()
        private var time = 1_000_000L
        private var since = 0L
        private var penX = 60f
        var penSamples = 0

        init {
            if (penBefore) { penLands(); lift(PEN); rest(5_000) }
            // Away from the edges: ink there makes the page grow, which moves the view on purpose.
            if (zoomed) CompanionInkView::class.java.getDeclaredField("camera").apply { isAccessible = true }.set(view, InkCamera(2f, 250f, 200f))
        }

        fun rest(ms: Long) { time += ms }
        private fun send(action: Int, flags: Int = 0) {
            rest(8)
            if (action == MotionEvent.ACTION_DOWN) since = time
            val props = down.map { (key, value) -> MotionEvent.PointerProperties().apply { id = key; toolType = value.first } }.toTypedArray()
            val coords = down.values.map { MotionEvent.PointerCoords().apply { x = it.second; y = it.third; pressure = 0.5f } }.toTypedArray()
            val event = MotionEvent.obtain(since, time, action, down.size, props, coords, 0, 0, 1f, 1f, 0, 0, 0x4002, flags)
            view.onTouchEvent(event)
            event.recycle()
        }
        private fun shifted(action: Int, id: Int) = action or (down.keys.indexOf(id) shl MotionEvent.ACTION_POINTER_INDEX_SHIFT)
        private fun land(id: Int, tool: Int, x: Float, y: Float) { down[id] = Triple(tool, x, y); send(if (down.size == 1) MotionEvent.ACTION_DOWN else shifted(MotionEvent.ACTION_POINTER_DOWN, id)) }
        fun lift(id: Int, flags: Int = 0) { send(if (down.size == 1) MotionEvent.ACTION_UP else shifted(MotionEvent.ACTION_POINTER_UP, id), flags); down.remove(id) }
        fun cancelAll(flags: Int) { send(MotionEvent.ACTION_CANCEL, flags); down.clear() }
        /** The pen is in no event any more, without a word about its end; a finger still is. */
        fun penVanishes() { down.remove(PEN); if (down.isEmpty()) palmLands() else send(MotionEvent.ACTION_MOVE) }
        fun fingersMove(steps: Int) = repeat(steps) { for ((id, at) in down.toMap()) down[id] = Triple(at.first, at.second, at.third - 6f); send(MotionEvent.ACTION_MOVE) }
        /** A finger rubs along [stroke], seen with the whole width of the page on the view. */
        fun fingerOver(stroke: ch.fasrv.fanotes.ink.InkStroke) {
            val doc = view.session.document
            val scale = view.width / doc.sourceWidth
            fun at(i: Int) = stroke.points[i].let { (it.x * doc.sourceWidth * scale).toFloat() to (it.y * doc.sourceHeight * scale).toFloat() }
            land(PALM, MotionEvent.TOOL_TYPE_FINGER, at(0).first, at(0).second)
            for (i in 1..8) { val (a, b) = at(0) to at(1); down[PALM] = Triple(MotionEvent.TOOL_TYPE_FINGER, a.first + (b.first - a.first) * i / 8, a.second + (b.second - a.second) * i / 8); send(MotionEvent.ACTION_MOVE) }
        }
        fun secondFinger() = land(FINGER, MotionEvent.TOOL_TYPE_FINGER, 120f, 500f)
        /** What still comes in after the end of a touch. */
        fun stray() { down[PEN] = Triple(MotionEvent.TOOL_TYPE_STYLUS, 300f, 600f); send(MotionEvent.ACTION_MOVE); send(MotionEvent.ACTION_UP); down.clear() }
        fun penJumps(x: Float, y: Float) { down[PEN] = Triple(MotionEvent.TOOL_TYPE_STYLUS, x, y) }
        /** The end of the touch never arrives. */
        fun forget() = down.clear()
        fun lastPoint() = view.session.document.strokes.last().points.last()
        fun penLands() { penX = 60f; land(PEN, MotionEvent.TOOL_TYPE_STYLUS, penX, 300f); penSamples = 1 }
        fun palmLands() = land(PALM, MotionEvent.TOOL_TYPE_FINGER, 380f, 420f)
        fun write(steps: Int, slide: Float = 3f) = repeat(steps) {
            penX += 5f
            down[PEN] = Triple(MotionEvent.TOOL_TYPE_STYLUS, penX, 300f + 15f * kotlin.math.sin(penX / 9.0).toFloat())
            slidePalm(slide)
            send(MotionEvent.ACTION_MOVE)
            penSamples += 1
        }
        private fun slidePalm(by: Float) { down[PALM]?.let { down[PALM] = Triple(it.first, it.second - by, it.third + by) } }
        fun palmMoves(steps: Int, by: Float) = repeat(steps) { slidePalm(by); send(MotionEvent.ACTION_MOVE) }
        fun camera(): Any? = CompanionInkView::class.java.getDeclaredField("camera").apply { isAccessible = true }.get(view)
        fun strokes() = view.session.document.strokes.map { it.points.size }
    }

    private object NoBoxes : TextBoxHost {
        override val textFields = emptyList<ch.fasrv.fanotes.desk.NoteTextField>()
        override val textSurface: ch.fasrv.fanotes.desk.NoteTextFieldSurface? = null
        override val selectedTextField: String? = null
        override fun selectTextField(id: String?) {}
        override fun placeTextField(x: Double, y: Double) {}
        override fun moveTextField(id: String, point: ch.fasrv.fanotes.desk.NoteLinkPoint) {}
        override fun resizeTextField(id: String, width: Double) {}
        override fun toggleTextTask(id: String, line: Int) {}
    }

    private object NoSections : SectionHost {
        override val sectionsEnabled = true
        override fun placeSection(y: Double, nested: Boolean) {}
        override fun toggleSection(id: String) {}
        override fun openSectionMenu(id: String) {}
        override fun editSectionTitle(id: String) {}
        override fun toggleMergePick(id: String) {}
        override fun resizeSectionBody(id: String, endY: Double) {}
        override fun sectionResizeGuide(id: String, endY: Double): Double? = null
        override fun setSectionEdges(id: String, left: Double, right: Double) {}
        override fun dragSection(id: String, pointerY: Double, topY: Double) {}
        override fun sectionDragGuide(id: String, pointerY: Double, topY: Double): Double? = null
    }

    private companion object { const val PEN = 0; const val PALM = 1; const val FINGER = 2 }

    private fun check(name: String, steps: Sheet.() -> Unit) {
        val bad = ArrayList<String>()
        for (zoomed in listOf(false, true)) for (penBefore in listOf(true, false)) {
            val sheet = Sheet(zoomed, penBefore)
            val before = sheet.camera()
            val had = sheet.strokes().size
            sheet.steps()
            val strokes = sheet.strokes().drop(had)
            val good = strokes.size == 1 && strokes[0] in sheet.penSamples..sheet.penSamples + 1 && sheet.camera() == before
            val line = "$name, zoomed $zoomed, pen before $penBefore: pen sent ${sheet.penSamples}, strokes $strokes, camera ${if (sheet.camera() == before) "same" else "$before -> ${sheet.camera()}"}"
            println("PALM ${if (good) "ok  " else "BAD "} Kanti+ $line")
            if (!good) bad += line
        }
        assertEquals(emptyList<String>(), bad)
    }

    /** Without a palm: the measure for the others. */
    @Test fun thePenAlone() = check("pen alone") { penLands(); write(36); lift(PEN) }
    @Test fun thePenWritesOnAfterThePalmLands() { for (rest in listOf(0L, 700L, 1_300L, 2_000L)) check("pen rested $rest ms, palm lands and lifts") { penLands(); write(12); rest(rest); palmLands(); write(12); lift(PALM); write(12); lift(PEN) } }
    @Test fun thePalmStaysAfterThePen() = check("pen lifts first, palm rests and slides") { penLands(); write(12); palmLands(); write(12); lift(PEN); rest(1_200); palmMoves(6, 8f); lift(PALM) }
    @Test fun thePalmLandsBeforeThePen() = check("palm first, lifts while the pen writes") { palmLands(); rest(60); penLands(); write(20); lift(PALM); write(12); lift(PEN) }
    @Test fun thePalmThatWasThereFirstMovesNoPageAfterThePen() = check("palm first, stays after the pen, slides") { palmLands(); rest(60); penLands(); write(20); lift(PEN); rest(1_200); palmMoves(2, 4f); lift(PALM) }
    @Test fun aRejectedPalmEndsNothing() = check("palm rejected by the system") { penLands(); write(12); palmLands(); write(12); lift(PALM, MotionEvent.FLAG_CANCELED); write(12); lift(PEN) }
    @Test fun aRejectedPalmThatWasThereFirstEndsNothing() = check("palm first, rejected by the system") { palmLands(); rest(60); penLands(); write(12); lift(PALM, MotionEvent.FLAG_CANCELED); write(12); lift(PEN) }
    @Test fun aGestureTheSystemTakesKeepsWhatThePenWrote() { for (flags in listOf(0, MotionEvent.FLAG_CANCELED)) check("system takes the gesture, flags $flags") { penLands(); write(12); palmLands(); write(12); cancelAll(flags) } }

    private val flags = listOf(0, MotionEvent.FLAG_CANCELED)

    @Test fun aCancelledPenKeepsItsStrokeOnce() { for (flag in flags) check("cancel of the pen alone, flags $flag, stray events after") { penLands(); write(24); cancelAll(flag); stray() } }

    /** The stroke ends where the pen last wrote, not at the place the cancel names. */
    @Test fun noLineToThePlaceOfTheCancel() {
        for (flag in flags) for (zoomed in listOf(false, true)) for (palm in listOf(false, true)) {
            val sheet = Sheet(zoomed, penBefore = true)
            var last: Any? = null
            sheet.view.session.let { session ->
                sheet.penLands(); if (palm) sheet.palmLands(); sheet.write(12)
                last = session.livePoints.last().let { it.x to it.y }
                sheet.penJumps(430f, 780f)
                if (palm) sheet.lift(PEN, MotionEvent.FLAG_CANCELED) else sheet.cancelAll(flag)
            }
            assertEquals("zoomed $zoomed, palm $palm, flags $flag", last, sheet.lastPoint().let { it.x to it.y })
        }
    }

    /** One undo takes the kept stroke away and nothing else; the next stroke starts cleanly, and fingers move the page again. */
    @Test fun afterACancelEverythingGoesOn() {
        for (flag in flags) for (zoomed in listOf(false, true)) {
            val sheet = Sheet(zoomed, penBefore = true)
            val before = sheet.strokes()
            sheet.penLands(); sheet.palmLands(); sheet.write(12); sheet.cancelAll(flag)
            sheet.rest(20)
            sheet.penLands(); sheet.write(10); sheet.lift(PEN)
            assertEquals(before + listOf(13, 12), sheet.strokes())
            sheet.view.session.undo()
            assertEquals(before + listOf(13), sheet.strokes())
            sheet.view.session.undo()
            assertEquals(before, sheet.strokes())
            sheet.rest(900)
            val camera = sheet.camera()
            sheet.palmLands(); sheet.secondFinger(); sheet.fingersMove(6)
            assertEquals("two fingers move the page", false, camera == sheet.camera())
        }
    }

    @Test fun aCancelledFingerDrawsNothing() {
        for (flag in flags) {
            val sheet = Sheet(zoomed = false, penBefore = false)
            sheet.palmLands(); sheet.palmMoves(10, 5f); sheet.cancelAll(flag)
            assertEquals(emptyList<Int>(), sheet.strokes())
            assertEquals(false, sheet.view.session.canUndo)
        }
    }

    /** What the eraser took up to the cancel is one step back. */
    @Test fun aCancelledEraserIsOneStep() {
        for (flag in flags) {
            val sheet = Sheet(zoomed = false, penBefore = true)
            repeat(3) { sheet.penLands(); sheet.write(20); sheet.lift(PEN); sheet.rest(20) }
            val before = sheet.strokes()
            sheet.view.eraser = true
            sheet.penLands(); sheet.palmLands(); sheet.write(10); sheet.cancelAll(flag)
            sheet.view.eraser = false
            assertEquals("something was erased", false, before == sheet.strokes())
            sheet.view.session.undo()
            assertEquals(before, sheet.strokes())
        }
    }

    /** Rubbed out by a finger the system takes back, or by a palm before the pen lands: nothing is missing. */
    @Test fun aCancelledFingerErasesNothing() {
        for (end in listOf("cancel", "cancel, flagged", "the pen lands", "a second finger")) {
            val sheet = Sheet(zoomed = false, penBefore = false, notes = listOf(SectionFixtures.stroke(0.2), SectionFixtures.stroke(0.7)))
            sheet.view.eraser = true
            val before = sheet.view.session.document.strokes
            sheet.fingerOver(before[0])
            assertEquals("$end: something was erased", false, before == sheet.view.session.document.strokes)
            when (end) {
                "cancel" -> sheet.cancelAll(0)
                "cancel, flagged" -> sheet.cancelAll(MotionEvent.FLAG_CANCELED)
                "the pen lands" -> { sheet.view.eraser = false; sheet.penLands(); sheet.lift(PEN) }
                else -> { sheet.secondFinger(); sheet.fingersMove(2) }
            }
            assertEquals(end, before, sheet.view.session.document.strokes.take(2))
            assertEquals(end, if (end == "the pen lands") 3 else 2, sheet.strokes().size)
        }
    }

    /** A stroke from elsewhere arrives while a palm lies there as the eraser: it stays, and so does the last own one. */
    @Test fun aPalmThatRubsTakesNoOtherWorkAway() {
        for (rubs in listOf(false, true)) {
            val own = SectionFixtures.stroke(0.2)
            val sheet = Sheet(zoomed = false, penBefore = false, notes = listOf(SectionFixtures.stroke(0.1)))
            val session = sheet.view.session
            session.placeStrokes(listOf(own), "2026-12-26T10:00:00.000Z")
            val before = session.document.strokes
            assertEquals(2, before.size)
            sheet.view.eraser = true
            sheet.fingerOver(if (rubs) before[1] else SectionFixtures.stroke(0.38))
            assertEquals("the palm rubs", rubs, before != session.document.strokes)
            val foreign = SectionFixtures.stroke(0.3)
            session.updateDocument(session.document.copy(strokes = session.document.strokes + foreign))
            sheet.cancelAll(0)
            assertEquals("rubs $rubs", before + foreign, session.document.strokes)
        }
    }

    /** The other ways a running stroke ends without the pen lifting. */
    @Test fun thePenIsInNoEventAnyMore() = check("the pen vanishes, a finger is still there") { penLands(); palmLands(); write(24); penVanishes(); stray() }
    @Test fun twoFingersWithoutThePen() = check("the pen vanishes, two fingers") { penLands(); palmLands(); write(24); secondFinger(); rest(900); penVanishes(); stray() }
    @Test fun theHandIsChosenUnderThePen() = check("switch to moving the page") { penLands(); write(24); view.panning = true; stray(); view.panning = false }
    @Test fun theNoteIsLockedUnderThePen() = check("read-only under the pen") { penLands(); write(24); view.readOnly = true; stray(); view.readOnly = false }

    @Test fun theTextToolIsChosenUnderThePen() = check("text tool under the pen") {
        view.textHost = NoBoxes
        penLands(); write(24); view.textMode = true; stray(); view.textMode = false
    }

    /** A finger that began on a placing tap moves the page; then the pen lands. */
    @Test fun thePenWritesWhileAFingerScrollsFromASection() {
        for (zoomed in listOf(false, true)) {
            val sheet = Sheet(zoomed, penBefore = true)
            val before = sheet.strokes()
            sheet.view.sectionHost = NoSections
            sheet.view.sectionPlacing = SectionPlacing.TOP
            sheet.palmLands(); sheet.palmMoves(8, 6f)
            val camera = sheet.camera()
            sheet.penLands(); sheet.write(12); sheet.lift(PEN); sheet.rest(1_200); sheet.palmMoves(4, 6f)
            assertEquals("zoomed $zoomed", 1, sheet.strokes().size - before.size)
            assertEquals("zoomed $zoomed", 13, minOf(13, sheet.strokes().last()))
            assertEquals("zoomed $zoomed: the page", camera, sheet.camera())
        }
    }

    @Test fun theNextPenDownWithoutAnEnd() {
        val sheet = Sheet(zoomed = false, penBefore = true)
        val before = sheet.strokes()
        sheet.penLands(); sheet.write(12); sheet.forget()
        sheet.penLands(); sheet.write(5); sheet.lift(PEN)
        assertEquals(before + listOf(13, 7), sheet.strokes())
    }
}
