package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class ImageSamplingTest {
    @Test
    fun aBigPhotoIsSampledDownToTheEdgeCap() {
        // 8000x6000 (48 MP) would be 192 MB at full size.
        val sample = imageSampleSize(8000, 6000, WORKSHEET_IMAGE_MAX_EDGE)
        assertEquals(4, sample)
        assertTrue(8000 / sample <= WORKSHEET_IMAGE_MAX_EDGE)
    }

    @Test
    fun aSmallImageIsNotSampledAndAHugeOneIsRefused() {
        assertEquals(1, imageSampleSize(1000, 800, WORKSHEET_IMAGE_MAX_EDGE))
        assertEquals(0, imageSampleSize(20000, 20000, WORKSHEET_IMAGE_MAX_EDGE))
        assertEquals(0, imageSampleSize(0, 10, WORKSHEET_IMAGE_MAX_EDGE))
    }

    @Test
    fun worksheetPdfPagesStayWithinTheMemoryBudget() {
        val (w, h) = worksheetPdfPageSize(595, 842, 40)
        assertTrue(w <= 1200 && w >= 480)
        assertTrue(40L * w * h * 4 <= 200L * 1024 * 1024)
        // A very tall page is cut to the height cap.
        val (tw, th) = worksheetPdfPageSize(595, 8000, 1)
        assertTrue(th <= 4001 && tw >= 16)
        // One normal page keeps the full width.
        assertEquals(1200, worksheetPdfPageSize(595, 842, 1).first)
    }
}

class ClampPanTest {
    @Test
    fun aPanKeepsAStripOfThePageOnScreen() {
        // A-64: 1000 px wide view, 3000 px wide zoomed page, 100 px margin.
        assertEquals(900f, clampPanOffset(5000f, 1000f, 3000f, 100f))
        assertEquals(-2900f, clampPanOffset(-9000f, 1000f, 3000f, 100f))
        assertEquals(-500f, clampPanOffset(-500f, 1000f, 3000f, 100f))
    }
}
