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
        nowhere(graph)
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { graph.snapshotReady.value && !model.loading }
        return model
    }

    /** A sign-in that gets as far as the server finds none: nothing leaves this process's machine. */
    private fun nowhere(graph: CompanionGraph) {
        val api = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("api").apply { isAccessible = true }.get(graph.engine)
        ch.fasrv.fanotes.sync.SyncApi::class.java.getDeclaredField("origin").apply { isAccessible = true }.set(api, "http://127.0.0.1:9")
        ch.fasrv.fanotes.sync.SyncApi::class.java.getDeclaredField("transport").apply { isAccessible = true }
            .set(api, ch.fasrv.fanotes.sync.OkHttpSyncTransport(OkHttpClient.Builder().addInterceptor(offline).build(), { emptyMap() }))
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

    @Test fun aSignInWaitsWhileTheOpenNoteIsStillBeingSaved() {
        val model = model()
        model.graph.vault.write("Invented note.md", "# Invented note\n".encodeToByteArray())
        model.openNote("Invented note.md")
        waitFor("the note") { model.editor?.loading == false }
        val editor = model.editor!!
        val gate = java.util.concurrent.CountDownLatch(1)
        editor.beforeSave = { gate.await(30, java.util.concurrent.TimeUnit.SECONDS) }
        editor.editText("# Invented note\n\nnot yet on disk\n")
        signIn(model)
        waitFor("the sign-in to give up") { !model.busy }
        assertEquals(t(R.string.sign_in_still_saving), model.message)
        assertTrue("the note stays open with its text", model.editor === editor && editor.markdown.contains("not yet on disk"))
        editor.beforeSave = {}
        gate.countDown()
        waitFor("the save") { model.graph.vault.read("Invented note.md")?.decodeToString().orEmpty().contains("not yet on disk") }
    }

    /** A text file is open whose folder takes nothing new. */
    private fun unsavable(model: CompanionModel): TextFileController {
        model.graph.vault.write("Invented list.txt", "old\n".encodeToByteArray())
        val editor = TextFileController(model.graph, model.viewModelScope, "Invented list.txt")
        waitFor("the text file") { !editor.readOnly }
        check(java.io.File(app.filesDir, "vault").setWritable(false))
        editor.editText("typed but never saved\n")
        return editor
    }

    @Test fun aSignInGoesOnPastAKeptTextAndTakesItBackWhenItFails() {
        val model = model()
        val editor = unsavable(model)
        try {
            signIn(model)
            waitFor("the sign-in to end") { !model.busy }
            // It got as far as the server, which is not there: the page is as it was, with its text also in a copy.
            assertTrue(model.message != t(R.string.sign_in_unsaved, "Invented list.txt"))
            assertEquals("typed but never saved\n", model.graph.textRecovery.read("Invented list.txt"))
            assertEquals("Invented list.txt", model.unsavedPath)
            assertTrue("the page writes again", !editor.readOnly && editor.dirty && editor in model.graph.openTextFiles)
        } finally {
            java.io.File(app.filesDir, "vault").setWritable(true)
        }
    }

    @Test fun eachOfTwoTextsThatCannotBeKeptOpensAsItWasTyped() {
        val model = model()
        val one = unsavable(model)
        java.io.File(app.filesDir, "vault").setWritable(true)
        model.graph.vault.write("Invented second.txt", "old\n".encodeToByteArray())
        val two = TextFileController(model.graph, model.viewModelScope, "Invented second.txt")
        waitFor("the second file") { !two.readOnly }
        check(java.io.File(app.filesDir, "vault").setWritable(false))
        two.editText("typed into the second\n")
        java.io.File(app.filesDir, "text-recovery").apply { deleteRecursively(); writeText("not a folder") }
        try {
            signIn(model)
            waitFor("the sign-in to give up") { !model.busy }
            assertTrue(model.takeUnsaved("Invented list.txt") === one)
            assertTrue(model.takeUnsaved("Invented second.txt") === two)
        } finally {
            java.io.File(app.filesDir, "vault").setWritable(true)
        }
    }

    @Test fun aSignInWaitsForATextThatCanNeitherBeSavedNorKept() {
        val model = model()
        val editor = unsavable(model)
        val copies = java.io.File(app.filesDir, "text-recovery").apply { deleteRecursively(); writeText("not a folder") }
        try {
            signIn(model)
            waitFor("the sign-in to give up") { !model.busy }
            assertEquals(t(R.string.sign_in_unsaved, "Invented list.txt"), model.message)
            assertEquals("Invented list.txt", model.unsavedPath)
            model.openUnsaved()
            assertEquals(Page.File, model.route.page)
            assertTrue("with what was typed", model.takeUnsaved("Invented list.txt") === editor && editor.text.contains("never saved"))
        } finally {
            java.io.File(app.filesDir, "vault").setWritable(true)
            copies.delete()
        }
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
