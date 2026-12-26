package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import kotlinx.coroutines.CompletableDeferred
import okhttp3.Interceptor
import okhttp3.OkHttpClient
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** A sign-in waits for what was edited before, but not forever; demo mode loses nothing. No server is asked. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SchoolSignInWaitsTest {
    private val apps = OpenedApps()
    @org.junit.After fun release() = apps.release()
    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val offline = Interceptor { throw java.io.IOException("offline") }

    @Before fun language() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 30_000
        while (!condition()) {
            check(System.currentTimeMillis() < until) { "did not happen: $what" }
            // The clock moves too: the sign-in's limit is a delay on the main thread.
            shadowOf(Looper.getMainLooper()).idleFor(java.time.Duration.ofMillis(10))
            Thread.sleep(5)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun model(): CompanionModel {
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(offline).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { graph.snapshotReady.value && !model.loading }
        return model
    }

    private fun CompanionModel.hold(): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        perform(action = { gate.await() })
        return gate
    }

    private fun CompanionModel.written() {
        var done = false
        perform(onSuccess = { done = true }, action = {})
        waitFor("the writes") { done }
    }

    private fun signIn(model: CompanionModel) {
        model.settleMs = 300
        model.email = "nobody@example.test"
        model.password = "invented password 123"
        model.login(false)
    }

    @Test fun aSignInGivesUpOnASaveThatHangsAndTheSaveStillHappens() {
        val model = model()
        val gate = model.hold()
        model.addHypothetical("D", "Invented", 4.0, 1.0)
        signIn(model)
        waitFor("the sign-in to give up") { !model.busy }
        assertEquals(t(R.string.sign_in_still_saving), model.message)
        assertNull(model.graph.engine.state.value.account)
        gate.complete(Unit)
        model.written()
        assertEquals(listOf("Invented"), model.graph.sessionFor(PRIMARY_SLOT).hypothetical().map { it.title })
    }

    @Test fun aSignInWaitsWhileTheOpenNoteCannotBeSaved() {
        val model = model()
        model.graph.vault.write("Invented note.md", "# Invented note\n".encodeToByteArray())
        model.openNote("Invented note.md")
        waitFor("the note") { model.editor?.loading == false }
        val editor = model.editor!!
        editor.beforeSave = { throw java.io.IOException("disk full") }
        editor.editText("# Invented note\n\nnot yet on disk\n")
        signIn(model)
        waitFor("the sign-in to give up") { !model.busy }
        assertEquals(t(R.string.sign_in_still_saving), model.message)
        assertTrue("the note stays open with its text", model.editor === editor && editor.markdown.contains("not yet on disk"))
        editor.beforeSave = {}
    }

    @Test fun aSignInSavesAnOpenTextFileFirst() {
        val model = model()
        model.graph.vault.write("Invented list.txt", "old\n".encodeToByteArray())
        val editor = TextFileController(model.graph, model.viewModelScope, "Invented list.txt")
        waitFor("the text file") { !editor.readOnly }
        editor.editText("typed just before signing in\n")
        signIn(model)
        waitFor("the sign-in to end") { !model.busy }
        assertEquals("typed just before signing in\n", model.graph.vault.read("Invented list.txt")?.decodeToString())
    }

    @Test fun whatWaitsAcrossDemoModeIsKept() {
        val model = model()
        val gate = model.hold()
        model.addHypothetical("D", "Before the demo", 4.0, 1.0)
        assertTrue(model.graph.startDemo())
        model.addHypothetical("D", "In the demo", 5.0, 1.0)
        model.graph.stopDemo()
        gate.complete(Unit)
        model.written()
        assertEquals(listOf("Before the demo", "In the demo"), model.graph.sessionFor(PRIMARY_SLOT).hypothetical().map { it.title })
    }
}
