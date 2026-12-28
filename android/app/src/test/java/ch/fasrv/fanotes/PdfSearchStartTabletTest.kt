package ch.fasrv.fanotes

import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.PDF_SEARCH_PAGE_CAP
import ch.fasrv.fanotes.study.PdfTextApi
import ch.fasrv.fanotes.study.PdfTextSnapshot
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Looking a word up in a PDF starts at the page being read, not at the first page of the book. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class PdfSearchStartTabletTest {
    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 15_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(50))
            if (until()) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what", until())
    }

    @Test
    fun startsAtThePageBeingRead() {
        val app = ApplicationProvider.getApplicationContext<FaNotesApplication>()
        java.io.File(app.graph.defaultRoot, "Buch.pdf").apply { parentFile?.mkdirs() }.writeBytes("%PDF-1.4\n%%EOF\n".toByteArray())
        val model = FaNotesViewModel(app)
        shadowOf(Looper.getMainLooper()).idle()
        model.openPath("Buch.pdf")
        settle("the book") { model.open.value?.path == "Buch.pdf" && model.openJob?.isCompleted == true }
        // The text of the pages: Robolectric reads no PDF.
        val pages = listOf("Arbeit", "leer", "Arbeit und Kraft", "leer", "Arbeit").map { listOf(it) }
        FaNotesViewModel::class.java.getDeclaredField("pdfTextCache").apply { isAccessible = true }
            .set(model, Triple("Buch.pdf", PDF_SEARCH_PAGE_CAP, PdfTextSnapshot(PdfTextApi.NONE, pages, emptyMap())))
        fun search(word: String): Int? {
            model.updatePdfSearch(word)
            settle("the matches of $word") { !model.pdfSearchBusy.value && model.pdfSearchHits.value.isNotEmpty() }
            return model.pdfSearchHits.value[model.pdfSearchIndex.value].page
        }
        model.notePdfPage(2)
        assertEquals(3, search("Arb"))
        model.notePdfPage(3)
        assertEquals("typing on stays there", 3, search("Arbeit"))
        // Read on by hand, then another word: from there.
        model.notePdfPage(4)
        assertEquals(5, search("Arbei"))
        model.updatePdfSearch("")
        model.notePdfPage(4)
        assertEquals("nothing further on: around to the first", 3, search("Kraft"))
        model.updatePdfSearch("")
        model.notePdfPage(1)
        assertEquals(1, search("Arbeit"))
    }
}
