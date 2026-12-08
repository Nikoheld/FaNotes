package ch.fasrv.fanotes.companion

import android.app.Application
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.io.File

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SchulnetzLogBoundTest {
    @Test fun `one huge message cannot keep the log above its size limit`() {
        val dir = File.createTempFile("schulnetz-log", "").apply { delete(); mkdirs() }
        try {
            val log = SchulnetzLog(dir)
            repeat(3) { log.info("CRASH " + "x".repeat(2_000_000)) }
            assertTrue("log is ${log.text().length} chars", log.text().length < 100_000)
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun `trim keeps the byte budget so the next appends do not rewrite the file again`() {
        val lines = List(2000) { "line $it " + "y".repeat(2_700) }
        val kept = trimLogLines(lines, 1500, 750_000)
        assertTrue("kept ${kept.size}", kept.size in 200..300)
        assertTrue(kept.sumOf { it.length + 1 } <= 750_000)
        assertEquals(lines.last(), kept.last())
        assertEquals(listOf("only"), trimLogLines(listOf("only"), 1500, 1))
        assertEquals(lines.takeLast(1500).size, trimLogLines(List(2000) { "s" }, 1500, 750_000).size)
    }
}
