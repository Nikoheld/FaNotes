package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** A note that fails to open holds no sync lock: sync may bring it meanwhile, and Retry then opens it. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class NoteEditorLoadTest {
    @Test
    fun aNoteThatFailsToOpenIsNotKeptFromSync() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app)
        val fixture = ReaderFixture(app)
        val model = fixture.model()
        val editor = fixture.open(model, "Later.md")
        assertNotNull("the missing note shows an error", editor.error)
        assertNull(editor.note)
        assertFalse("Later.md" in model.graph.busy)

        // Sync brings the note; Retry opens it and only then protects it.
        fixture.writeInkNote("Later", "Text\n", SectionFixtures.base(listOf(SectionFixtures.stroke(0.1))))
        editor.load()
        val start = System.currentTimeMillis()
        while (editor.loading && System.currentTimeMillis() - start < 20_000) { org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle(); Thread.sleep(10) }
        org.robolectric.Shadows.shadowOf(android.os.Looper.getMainLooper()).idle()
        assertNull(editor.error)
        assertNotNull(editor.note)
        assertTrue("Later.md" in model.graph.busy)
    }
}
