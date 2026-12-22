package ch.fasrv.fanotes

import android.app.Application
import android.view.View
import android.view.inputmethod.BaseInputConnection
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.platform.PlatformTextInputMethodRequest
import androidx.compose.ui.platform.PlatformTextInputSession
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.vault.DirectoryVault
import java.nio.file.Files
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** The on-screen keyboard is input too, though the activity gets no event of it. */
@OptIn(ExperimentalComposeUiApi::class)
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35], application = Application::class)
class QuietInputTest {
    private val view = View(ApplicationProvider.getApplicationContext<Application>())

    @Test
    fun textFromTheKeyboardCountsAndArrives() = runBlocking {
        var typed = 0
        val got = ArrayList<String>()
        val field = object : PlatformTextInputMethodRequest {
            override fun createInputConnection(outAttributes: EditorInfo): InputConnection = object : BaseInputConnection(view, true) {
                override fun commitText(text: CharSequence?, newCursorPosition: Int): Boolean { got += "commit $text"; return true }
                override fun setComposingText(text: CharSequence?, newCursorPosition: Int): Boolean { got += "compose $text"; return true }
                override fun deleteSurroundingText(beforeLength: Int, afterLength: Int): Boolean { got += "delete $beforeLength"; return true }
            }
        }
        var started: PlatformTextInputMethodRequest? = null
        val session = object : PlatformTextInputSession {
            override val view: View get() = this@QuietInputTest.view
            override suspend fun startInputMethod(request: PlatformTextInputMethodRequest): Nothing { started = request; throw CancellationException("the field is left") }
        }
        try {
            typingInterceptor { typed += 1 }.interceptStartInputMethod(field, session)
        } catch (_: CancellationException) { }
        val connection = started!!.createInputConnection(EditorInfo())
        assertEquals(0, typed)
        connection.setComposingText("Ha", 1)
        connection.commitText("Hallo", 1)
        connection.deleteSurroundingText(1, 0)
        assertEquals(listOf("compose Ha", "commit Hallo", "delete 1"), got)
        assertEquals(3, typed)
    }

    @Test
    fun thePageOfTheWritingModeTellsThatSomebodyTypes() {
        var typed = 0
        val bridge = StoryBridge(DirectoryVault(Files.createTempDirectory("story")), onSaved = {}, onClose = {}, onTyped = { typed += 1 })
        bridge.typed()
        assertEquals(1, typed)
        assertTrue(TYPING_SIGNAL.contains("FaNotesAndroid.typed()"))
    }
}
