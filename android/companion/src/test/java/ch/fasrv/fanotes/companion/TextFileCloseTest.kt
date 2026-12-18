package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A closed text file is always handed back to sync, also when neither the file nor the app's copy could be written. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class TextFileCloseTest {
    private fun waitFor(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }
        shadowOf(Looper.getMainLooper()).idle()
        assertTrue("timed out: $what", done())
    }

    @Test fun aFileThatCannotBeSavedOrKeptIsStillReleased() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        fixture.write("Liste.txt", "eins\n")
        val model = fixture.model()
        val controller = TextFileController(model.graph, model.viewModelScope, "Liste.txt")
        waitFor("opened") { !controller.loading }
        assertFalse(controller.readOnly)
        assertTrue("Liste.txt" in model.graph.busy)
        // Disk trouble: the vault folder takes no new file and the app's recovery folder cannot be made.
        val recovery = File(app.filesDir, "text-recovery")
        recovery.deleteRecursively()
        recovery.writeText("not a folder")
        assertTrue(fixture.vault.setWritable(false))
        try {
            controller.editText("eins\nzwei\n")
            controller.close()
            waitFor("released") { "Liste.txt" !in model.graph.busy }
        } finally {
            fixture.vault.setWritable(true)
            recovery.delete()
        }
    }
}
