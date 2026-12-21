package ch.fasrv.fanotes.desk

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals

/** The same cases as `check-pdf-mark-exact.mjs` has for the desktop. */
class PdfMarkPaintRuleTest {
    private fun page(width: Int, height: Int, value: (Int, Int) -> Int) = tonesOfPixels(
        IntArray(width * height) { val v = value(it % width, it / width); (0xff shl 24) or (v shl 16) or (v shl 8) or v },
        width,
        height,
    )

    private fun look(tones: PdfPageTones?, left: Double, top: Double, width: Double, height: Double) = pdfMarkLook(tones, left, top, left + width, top + height)

    @Test
    fun aDarkHeaderAndALightBodyOnOnePage() {
        // Top half dark with light letters, bottom half light with dark letters.
        val tones = page(40, 40) { x, y -> if ((y < 20) != ((y * 40 + x) % 5 < 2)) 24 else 250 }
        assertEquals(PdfMarkLook.ON_DARK, look(tones, 0.1, 0.1, 0.5, 0.2))
        assertEquals(PdfMarkLook.ON_LIGHT, look(tones, 0.1, 0.7, 0.5, 0.2))
        assertEquals(PdfMarkLook.ON_DARK, look(tones, 1.2, -3.0, 0.0, 0.0), "a box beside the page reads its edge")
    }

    @Test
    fun aPageNotDrawnYetTakesTheLightLook() = assertEquals(PdfMarkLook.ON_LIGHT, look(null, 0.0, 0.0, 1.0, 1.0))

    @Test
    fun aDarkLabelOnASlopeOverWhitePaper() {
        val tones = page(100, 100) { x, y -> if (abs(x - y) < 8) 20 else 255 }
        val label = listOf(PdfMarkPoint(0.13, 0.07), PdfMarkPoint(0.93, 0.87), PdfMarkPoint(0.87, 0.93), PdfMarkPoint(0.07, 0.13))
        assertEquals(PdfMarkLook.ON_DARK, pdfMarkLook(tones, label))
        assertEquals(PdfMarkLook.ON_LIGHT, look(tones, 0.07, 0.07, 0.86, 0.86))
    }

    @Test
    fun thePaperIsDarkBelow48() {
        assertEquals(PdfMarkLook.ON_DARK, look(page(10, 10) { _, _ -> 47 }, 0.0, 0.0, 1.0, 1.0))
        assertEquals(PdfMarkLook.ON_LIGHT, look(page(10, 10) { _, _ -> 48 }, 0.0, 0.0, 1.0, 1.0))
        // Half of the place is not more than half.
        assertEquals(PdfMarkLook.ON_LIGHT, look(page(10, 10) { x, _ -> if (x < 5) 0 else 255 }, 0.0, 0.0, 1.0, 1.0))
        assertEquals(0.55, PdfMarkLook.ON_LIGHT.alpha)
        assertEquals(0.25, PdfMarkLook.ON_DARK.alpha)
    }
}
