package ch.fasrv.fanotes.companion

import android.app.Application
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
}
