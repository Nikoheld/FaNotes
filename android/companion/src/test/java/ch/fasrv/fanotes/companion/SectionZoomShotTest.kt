package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.HiddenSectionInk
import ch.fasrv.fanotes.ink.InkSection
import ch.fasrv.fanotes.ink.InkSession
import ch.fasrv.fanotes.ink.withSections
import java.io.File
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A wide desktop sheet with many folded sections at the phone's fit-width zoom (the look of a real report, made-up
 * content): the chrome stays inside each header, and opening and folding sections one by one never moves ink.
 * The pictures go to build/section-shots for a look by eye.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SectionZoomShotTest {
    @Test fun openingAndFoldingEachOfManyStackedSectionsKeepsEveryStroke() {
        val w = 2400.0; val h = 8000.0
        val head = 44.0 / h; val body = 300.0 / h
        val sections = ArrayList<InkSection>()
        val strokes = ArrayList<ch.fasrv.fanotes.ink.InkStroke>()
        var y = 0.03
        for (i in 0 until 11) {
            sections += InkSection("s$i", y, y + head, left = 0.1, width = 0.44)
            strokes += SectionFixtures.strokeOf(y + head + body * 0.05, 3 + i, x = 0.12)
            strokes += SectionFixtures.strokeOf(y + head + body * 0.1, 20 + i, x = 0.2)
            y += head + body
        }
        val open = withSections(SectionFixtures.base(strokes).copy(sourceWidth = w, sourceHeight = h), sections)
        // Positions in sheet px: folding shortens the sheet and opening lengthens it again, so 0-1 values differ.
        fun shape(doc: ch.fasrv.fanotes.ink.InkDocument) = doc.strokes.map { s -> s.points.size to s.points.map { Math.round(it.x * doc.sourceWidth * 1000) to Math.round(it.y * doc.sourceHeight * 1000) } }.sortedBy { it.first }
        // Fold every section, top to bottom: the ink goes away with its section.
        var folded = open
        for (i in 0 until 11) folded = ch.fasrv.fanotes.ink.toggleSection(folded, "s$i")
        org.junit.Assert.assertEquals(0, folded.strokes.size)
        org.junit.Assert.assertEquals(List(11) { 2 }, sectionBands(folded).map { it.hiddenStrokes })
        // Open one at a time (any order) and fold it again: exactly its own two strokes come and go.
        for (i in listOf(5, 0, 10, 3)) {
            val one = ch.fasrv.fanotes.ink.toggleSection(folded, "s$i")
            org.junit.Assert.assertEquals(setOf(3 + i, 20 + i), one.strokes.map { it.points.size }.toSet())
            val band = sectionBands(one).first { it.id == "s$i" }
            for (stroke in one.strokes) for (pt in stroke.points) org.junit.Assert.assertTrue("point outside its section", pt.y * one.sourceHeight >= band.bodyTop - 1e-6 && pt.y * one.sourceHeight <= band.bodyEnd + 1e-6)
            org.junit.Assert.assertEquals(shape(folded), shape(ch.fasrv.fanotes.ink.toggleSection(one, "s$i")))
        }
        // Open everything again, bottom to top: the sheet is as it was.
        var back = folded
        for (i in 10 downTo 0) back = ch.fasrv.fanotes.ink.toggleSection(back, "s$i")
        org.junit.Assert.assertEquals(shape(open), shape(back))
    }

    @Before fun setUp() = AppLanguage.install(ApplicationProvider.getApplicationContext<Application>())

    @Test fun manyFoldedSectionsOnAWideSheet() = render("folded-wide.png", 44.0)

    /** The same with headers four times as tall: the chrome at about 30 dp, shrunk but complete. */
    @Test fun tallerHeadersShowShrunkChrome() = render("folded-mid.png", 176.0)

    private fun render(name: String, headPx: Double) {
        val w = 2400.0; val h = 8000.0
        var doc = SectionFixtures.base().copy(sourceWidth = w, sourceHeight = h)
        val sections = ArrayList<InkSection>()
        var y = 0.03
        val head = headPx / h
        for (i in 0 until 11) {
            val collapsed = i != 2 && i != 10
            val hidden = if (collapsed) HiddenSectionInk(w, 300.0, listOf(SectionFixtures.stroke(0.1), SectionFixtures.stroke(0.5))) else null
            sections += InkSection("s$i", y, y + head, collapsed = collapsed, hidden = hidden, left = 0.1, width = 0.44, title = if (i == 2) "III. Quadratische Gleichungen" else if (i == 10) "7." else "")
            y += head + if (collapsed) 0.0 else 0.004
        }
        doc = withSections(doc.copy(strokes = (0 until 20).map { SectionFixtures.stroke(y + 0.003 + it * 0.004, x = 0.12) }), sections)
        val view = inkView(InkSession(doc), 1080, 2000)
        view.sectionHost = object : SectionHost {
            override var sectionsEnabled = true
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
        val bitmap = Bitmap.createBitmap(1080, 2000, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        canvas.drawColor(Color.WHITE)
        awaitTiles(view, canvas)
        view.draw(canvas)
        val out = File(System.getProperty("sectionShots") ?: "build/section-shots").apply { mkdirs() }
        File(out, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
