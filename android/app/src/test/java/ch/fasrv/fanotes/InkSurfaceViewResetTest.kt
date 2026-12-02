package ch.fasrv.fanotes

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class InkSurfaceViewResetTest {
    @Test
    fun openingAnotherNoteDropsTheSheetRotation() {
        // A-31: reload() reset zoom and offset but kept the rotation of the previous note.
        val view = InkSurfaceView(ApplicationProvider.getApplicationContext())
        view.rotatePage()
        assertEquals(90f, view.sheetRotation(), 0.01f)
        view.reload()
        assertEquals(0f, view.sheetRotation(), 0.01f)
    }
}
