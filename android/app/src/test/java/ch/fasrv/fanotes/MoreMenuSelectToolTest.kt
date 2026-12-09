package ch.fasrv.fanotes

import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.ink.InkTool
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** #1921: rectangle select must stay reachable without a pen, from the editor's "Mehr" menu. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = android.app.Application::class)
class MoreMenuSelectToolTest {
    private val context get() = ApplicationProvider.getApplicationContext<android.app.Application>()

    @Test
    fun theSelectPageToolTurnsOnRectangleSelect() {
        val page = NotePageView(context)
        val chosen = ArrayList<InkTool>()
        page.onTool = { chosen += it }
        assertTrue(page.handleToolbarAction("select"))
        assertEquals(listOf(InkTool.SELECT), chosen)
    }

    @Test
    fun theMoreMenuOffersTheSelectTool() {
        val source = listOf(
            File("src/main/java/ch/fasrv/fanotes/MainActivity.kt"),
            File("app/src/main/java/ch/fasrv/fanotes/MainActivity.kt"),
            File("android/app/src/main/java/ch/fasrv/fanotes/MainActivity.kt"),
        ).first { it.isFile }.readText()
        val menu = source.substringAfter("private fun EditorMoreMenu(").substringBefore("\nprivate fun ")
        assertTrue("Mehr has no rectangle select", menu.contains("MoreAction(\"Verschieben\") { model.runPageTool(\"select\") }"))
    }
}
