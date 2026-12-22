package ch.fasrv.fanotes

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import java.io.File
import java.io.RandomAccessFile
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The first reading after an app start creates the store: it must wait for the look at the files, not read without the line model. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class InkModelStoreTest {
    private val context = ApplicationProvider.getApplicationContext<Application>()

    private fun store() = InkModelStore(context, CoroutineScope(Dispatchers.Default)).also { it.refresh() }

    @Test
    fun aModelOnTheTabletCountsForTheFirstReading() = runBlocking {
        val manifest = InkModelStore(context, this).manifest
        val directory = File(context.filesDir, "recognition/fanotes-ink").apply { mkdirs() }
        manifest.files.forEach { entry -> RandomAccessFile(File(directory, entry.file), "rw").use { it.setLength(entry.size) } }
        File(directory, "verified.txt").writeText(manifest.files.joinToString("\n") { "${it.file} ${it.size} ${it.sha256}" })
        assertTrue(withTimeout(20_000) { store().installedWhenChecked() })
    }

    @Test
    fun withoutAModelTheReadingDoesNotWaitForOne() = runBlocking {
        File(context.filesDir, "recognition/fanotes-ink").deleteRecursively()
        assertFalse(withTimeout(20_000) { store().installedWhenChecked() })
    }
}
