package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.DeskPrefs
import org.junit.Assert.assertEquals
import org.junit.After
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The start tab of Kanti+ is applied by the first load, which finishes on the main thread after the vault is read. A
 * note the user opened before that keeps the screen: the start tab never takes it away. The first load never runs
 * inside the model's constructor, however fast the vault is read.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class StartTabTest {
    private val fixture = ReaderFixture()

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    @After
    fun restore() {
        CompanionModel.loadIo = kotlinx.coroutines.Dispatchers.IO
    }

    private fun settle(what: String, model: CompanionModel, done: () -> Boolean) {
        val end = System.currentTimeMillis() + 30_000
        while (!done() && System.currentTimeMillis() < end) { idle(); Thread.sleep(10) }
        idle()
        assertTrue("timed out waiting for $what: route=${model.route} tree=${model.tree.size} error=${model.loadError}", done())
    }

    /** Like [ReaderFixture.model], with the planner as the start tab. The first load starts in the constructor. */
    private fun model(): CompanionModel {
        val graph = CompanionGraph(ApplicationProvider.getApplicationContext())
        graph.commuteRequestsAllowed = false
        graph.saveDeskPrefs(DeskPrefs(theme = "system", startTab = "planner"))
        graph.markOnboardingSeen(); graph.setLocalAccess(true)
        return CompanionModel(graph).also { it.notesAccount = true }
    }

    @Test
    fun aNoteOpenedBeforeTheFirstLoadIsNotReplacedByTheStartTab() {
        fixture.write("Bio/Zelle.md", "# Zelle\n")
        val model = model()
        // The first load is reading the vault; its result can only land on the main thread, which the test holds.
        model.openNote("Bio/Zelle.md")
        settle("first load", model) { model.tree.isNotEmpty() }
        assertEquals(Page.Editor, model.route.page)
        assertEquals("Bio/Zelle.md", model.editorPath)
    }

    @Test
    fun withoutATapTheStartTabIsApplied() {
        fixture.write("Bio/Zelle.md", "# Zelle\n")
        val model = model()
        settle("start tab", model) { model.tree.isNotEmpty() && model.route.destination == Destination.Planner }
        assertEquals(null, model.route.page)
    }

    /**
     * A vault read that is done before the constructor's thread suspends (here: every read, inline) let the first load
     * go on inside the constructor; it reached properties declared further down while they were still null, so the
     * load failed and the start tab was never applied. Seen as a flaky test on a slow CI runner.
     */
    @Test
    fun theFirstLoadNeverRunsInsideTheConstructor() {
        fixture.write("Bio/Zelle.md", "# Zelle\n")
        CompanionModel.loadIo = kotlinx.coroutines.Dispatchers.Unconfined
        val model = model()
        settle("start tab", model) { model.tree.isNotEmpty() && model.route.destination == Destination.Planner }
        assertEquals(null, model.loadError)
    }
}
