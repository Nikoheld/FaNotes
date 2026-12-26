package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.sync.SyncApi
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CompletableDeferred
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * An edit belongs to the account in which it was made: still waiting at sign-out, it is neither written as the next
 * account's nor uploaded to it, and it is not lost. Two invented accounts on the repository's own sync server, run by
 * scripts/cross-client-sync-driver.mjs; skipped without fanotes/node_modules.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SchoolAccountBoundTest {
    private val apps = OpenedApps()
    private class Driver(root: File) : AutoCloseable {
        private val process = ProcessBuilder("node", "scripts/cross-client-sync-driver.mjs")
            .directory(File(root, "fanotes"))
            .redirectError(ProcessBuilder.Redirect.INHERIT)
            .start()
        private val lines = LinkedBlockingQueue<String>()
        private var next = 1
        val origin: String

        init {
            Thread { process.inputStream.bufferedReader().forEachLine { lines.put(it) } }.apply { isDaemon = true }.start()
            origin = read { it.optBoolean("ready") }.getString("origin")
        }

        private fun read(wanted: (JSONObject) -> Boolean): JSONObject {
            while (true) {
                val line = lines.poll(120, TimeUnit.SECONDS) ?: error("the desktop driver did not answer")
                val parsed = runCatching { JSONObject(line) }.getOrNull() ?: continue
                if (wanted(parsed)) return parsed
            }
        }

        fun call(op: String, vararg args: Pair<String, Any?>): JSONObject {
            val id = next++
            val request = JSONObject().put("id", id).put("op", op)
            for ((key, value) in args) request.put(key, value)
            process.outputStream.write((request.toString() + "\n").toByteArray())
            process.outputStream.flush()
            val answer = read { it.optInt("id", -1) == id && it.has("ok") }
            check(answer.getBoolean("ok")) { "desktop $op failed: ${answer.optString("error")}" }
            return answer.optJSONObject("result") ?: JSONObject()
        }

        override fun close() {
            runCatching { call("exit") }
            if (!process.waitFor(20, TimeUnit.SECONDS)) process.destroyForcibly()
        }
    }

    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val stamp = "2026-12-01T10:00:00.000Z"
    private val run = System.nanoTime() % 1_000_000_000
    private val first = "bound.a.$run@example.test"
    private val second = "bound.b.$run@example.test"
    private val password = "korrektes Pferd Batterie Äpfel"
    private val guesses = CompanionGraph.HYPOTHETICAL_PATH
    private val book = CompanionGraph.GRADE_BOOK_PATH
    @Volatile private var secrets: String? = null
    private lateinit var desktop: Driver

    /** The route list the made-up commute server holds, by the token that asks; and what was saved to it. */
    private val routeLists = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val routePuts = java.util.concurrent.CopyOnWriteArrayList<String>()

    private val guest = "g".repeat(43)
    /** The list an account has whose token is not in [routeLists]: every sign-in gets another token. */
    @Volatile private var accountList: String? = null
    /** While above zero, the server cannot adopt; [guestsRefused]: it cannot make a phone's own identity. */
    private val adoptFails = java.util.concurrent.atomic.AtomicInteger()
    @Volatile private var guestsRefused = false

    /** No school server: every answer is empty. */
    private val fake = Interceptor { chain ->
        val request = chain.request()
        val token = request.header("Authorization").orEmpty().substringAfter(' ')
        var code = 200
        val text = when {
            request.method == "POST" && request.url.encodedPath.endsWith("/guest") && guestsRefused -> "{}".also { code = 500 }
            request.method == "POST" && request.url.encodedPath.endsWith("/guest") -> """{"accountId":"${"f".repeat(32)}","token":"$guest"}"""
            request.url.encodedPath.endsWith("/adopt") && adoptFails.getAndDecrement() > 0 -> "{}".also { code = 500 }
            request.url.encodedPath.endsWith("/adopt") -> {
                // As the server does: the guest's routes move into an account whose list is empty, and the guest goes.
                val from = JSONObject(okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8()).getString("guestToken")
                if (idsAt(token).isEmpty()) routeLists[from]?.let { routeLists[token] = it }
                routeLists.remove(from)
                """{"revision":1}"""
            }
            request.url.encodedPath.endsWith("/commute") && request.method == "PUT" ->
                okio.Buffer().also { request.body!!.writeTo(it) }.readUtf8().also { routeLists[token] = it; routePuts += it }
            request.url.encodedPath.endsWith("/commute") -> routeLists[token] ?: accountList?.takeIf { token != guest } ?: """{"routes":[]}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(code).message("x").body(text.toResponseBody("application/json".toMediaType())).build()
    }

    private fun repository(): File? = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
        .firstOrNull { File(it, "fanotes/scripts/cross-client-sync-driver.mjs").isFile }

    @Before fun start() {
        val root = repository()
        val there = root != null && File(root, "fanotes/node_modules/vite").isDirectory
        if (System.getenv("FANOTES_CROSS_SYNC") == "required") check(there) { "cannot run: fanotes/node_modules is missing" }
        assumeTrue("skipped: fanotes/node_modules is missing", there)
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        desktop = Driver(root!!)
        desktop.call("device", "name" to "A", "platform" to "linux")
        desktop.call("register", "device" to "A", "email" to first, "password" to password)
        desktop.call("device", "name" to "B", "platform" to "linux")
        desktop.call("register", "device" to "B", "email" to second, "password" to password)
    }

    @After fun stop() {
        apps.release()
        if (::desktop.isInitialized) desktop.close()
    }

    private fun <T> await(work: suspend () -> T): T {
        var result: Result<T>? = null
        val worker = Thread { result = runCatching { kotlinx.coroutines.runBlocking { work() } } }
        worker.start()
        waitFor("the work to finish") { !worker.isAlive }
        return result!!.getOrThrow()
    }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 90_000
        while (!condition()) {
            check(System.currentTimeMillis() < until) { "did not happen: $what" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun idleFor(millis: Long, unless: () -> Boolean = { false }) {
        val until = System.currentTimeMillis() + millis
        while (System.currentTimeMillis() < until && !unless()) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(5) }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private fun server(graph: CompanionGraph, origin: String) {
        val api = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("api").apply { isAccessible = true }.get(graph.engine)
        SyncApi::class.java.getDeclaredField("origin").apply { isAccessible = true }.set(api, origin)
        // The app's client refuses http; the local test server speaks only that.
        SyncApi::class.java.getDeclaredField("transport").apply { isAccessible = true }
            .set(api, ch.fasrv.fanotes.sync.OkHttpSyncTransport(OkHttpClient(), { mapOf("Accept-Language" to "de-CH") }))
    }

    private val email = mutableMapOf<String, String>()

    /** A phone signed in to the first account, with an empty vault. */
    private fun signedIn(): CompanionModel {
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        server(graph, desktop.origin)
        val real = graph.host()
        // Robolectric has no AndroidKeyStore to seal the sign-in with.
        graph.engine.attach(object : ch.fasrv.fanotes.sync.SyncHost by real {
            override suspend fun readSecrets(): String? = secrets
            override suspend fun writeSecrets(json: String?) { secrets = json }
        })
        await { graph.boot() }
        // No school in this test: a read would wait in a browser that never loads under Robolectric.
        graph.disconnectSchool()
        await { graph.engine.login(first, password) }
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { model.schoolReady && !model.loading && model.notesAccount }
        return model
    }

    private fun account(model: CompanionModel) = model.graph.engine.state.value.account?.email

    private fun CompanionModel.hold(): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        perform(action = { gate.await() })
        return gate
    }

    private fun signOut(model: CompanionModel) {
        model.logout()
        waitFor("signed out") { account(model) == null && !model.notesAccount }
    }

    private fun signInToTheSecond(model: CompanionModel) {
        model.email = second
        model.password = password
        model.login(false)
    }

    /** What the second account holds on the server, as another device of it sees it. */
    private fun ofTheSecond(model: CompanionModel): List<String> {
        repeat(2) {
            await { model.graph.engine.syncNow() }
            desktop.call("sync", "device" to "B")
        }
        val files = desktop.call("list", "device" to "B").getJSONArray("files")
        return (0 until files.length()).map { files.get(it).toString() }
    }

    private fun text(model: CompanionModel, path: String) = model.graph.vault.read(path)?.decodeToString().orEmpty()

    /** [edit] still waits when the user signs out and another account signs in. */
    private fun waitingAcrossAccounts(path: String, marker: String, edit: (CompanionModel) -> Unit) {
        val model = signedIn()
        val gate = model.hold()
        edit(model)
        signOut(model)
        signInToTheSecond(model)
        // Long enough for a sign-in that does not wait for the edit.
        idleFor(8_000) { account(model) == second && !model.busy }
        gate.complete(Unit)
        waitFor("the second account") { account(model) == second && !model.busy }
        var done = false
        model.perform(onSuccess = { done = true }, action = {})
        waitFor("the writes") { done }
        val there = ofTheSecond(model)
        assertEquals("nothing of the first account went up to the second", emptyList<String>(), there)
        assertTrue("the edit is not lost", text(model, path).contains(marker))
    }

    @Test fun aWhatIfGradeDoesNotGoToTheNextAccount() = waitingAcrossAccounts(guesses, "Invented what-if") {
        it.addHypothetical("D", "Invented what-if", 4.0, 1.0)
    }

    @Test fun anOwnGradeDoesNotGoToTheNextAccount() = waitingAcrossAccounts(book, "Invented own grade") {
        it.saveOwnGrade(ch.fasrv.fanotes.schulnetz.OwnGrade("o1", "D", "Invented own grade", 5.0, 1.0, "2026-12-01"))
    }

    @Test fun aTaskDoesNotGoToTheNextAccount() = waitingAcrossAccounts("Hausaufgaben.md", "Invented task") {
        it.saveTask(HomeworkTask("t1", "Invented task", createdAt = stamp, updatedAt = stamp), {})
    }

    @Test fun anAppointmentDoesNotGoToTheNextAccount() = waitingAcrossAccounts("Kalender.md", "Invented appointment") {
        it.saveEvent(CalendarEvent("e1", "school", "Invented appointment", "2026-12-20T10:00", "2026-12-20T11:00", allDay = false, location = ""), {})
    }

    private fun noteThatCannotBeSaved(model: CompanionModel, failure: () -> Throwable = { java.io.IOException("disk full") }): NoteEditorController {
        model.graph.vault.write("Invented note.md", "# Invented note\n".encodeToByteArray())
        model.openNote("Invented note.md")
        waitFor("the note") { model.editor?.loading == false }
        val editor = model.editor!!
        editor.beforeSave = { throw failure() }
        editor.editText("# Invented note\n\nnever fits on disk\n")
        return editor
    }

    private fun recovered(model: CompanionModel) =
        model.graph.noteRecovery.list().map { model.graph.noteRecovery.read(it).markdown.orEmpty() }

    @Test fun aNoteThatCannotBeSavedStaysInItsRecoveryCopyAndTheSignInGoesOn() {
        val model = signedIn()
        noteThatCannotBeSaved(model)
        signOut(model)
        signInToTheSecond(model)
        waitFor("the second account") { account(model) == second && !model.busy }
        idleFor(6_000)
        assertEquals("the note is let go", null, model.editor)
        assertTrue("its text is in a recovery copy", recovered(model).any { it.contains("never fits on disk") })
        assertTrue("and not in the vault by itself", !text(model, "Invented note.md").contains("never fits on disk"))
        assertEquals(emptyList<String>(), ofTheSecond(model))
    }

    @Test fun aNoteWithoutARecoveryCopyKeepsTheSignInWaiting() {
        // The app's folder for the copies cannot be made.
        val copies = File(app.filesDir, "note-recovery").apply { deleteRecursively(); writeText("not a folder") }
        val model = signedIn()
        val editor = noteThatCannotBeSaved(model)
        signOut(model)
        signInToTheSecond(model)
        waitFor("the sign-in to give up") { !model.busy }
        assertEquals(null, account(model))
        assertEquals("the note is named", t(R.string.sign_in_unsaved, "Invented note.md"), model.message)
        assertTrue("and kept open", model.editor === editor && editor.markdown.contains("never fits on disk"))
        model.openUnsaved()
        assertEquals(Page.Editor, model.route.page)
        model.closeEditor()
        waitFor("back again") { model.route.page != Page.Editor }
        assertTrue(model.editor === editor)
        // There is room again: the same sign-in saves the note and goes on.
        editor.beforeSave = {}
        copies.delete()
        signInToTheSecond(model)
        waitFor("the second account") { account(model) == second && !model.busy }
        assertTrue(text(model, "Invented note.md").contains("never fits on disk"))
        assertEquals(null, model.unsavedPath)
    }

    @Test fun theRoutesOfOneAccountNeverReachTheNext() {
        val model = signedIn()
        model.graph.commuteRequestsAllowed = true
        val mine = await { model.graph.engine.currentSession()!!.token }
        val list = """{"routes":[{"id":"abcabcabcabc","name":"Invented way","from":{"name":"Here"},"to":{"name":"There"}}]}"""
        routeLists[mine] = list
        val cache = File(app.filesDir, "commute")
        await { model.graph.commute.refresh(force = true, withRoutes = true) }
        waitFor("the first account's route") { model.commute.routes.map { it.id } == listOf("abcabcabcabc") }
        model.editCommuteRoute("abcabcabcabc")
        signOut(model)
        // On this phone it is gone at once, also for the widget, which reads the files.
        waitFor("the route to go") { model.commute.routes.isEmpty() && CommuteStore.readCache(cache).routes.isEmpty() }
        assertEquals(null, model.commuteDraft)
        await { model.graph.commute.refresh(force = true, withRoutes = true) }
        signInToTheSecond(model)
        waitFor("the second account") { account(model) == second && !model.busy }
        await { model.graph.commute.refresh(force = true, withRoutes = true) }
        idleFor(2_000)
        assertEquals("nothing of it was sent on", emptyList<String>(), routePuts.toList())
        assertTrue(model.commute.routes.isEmpty() && CommuteStore.readCache(cache).routes.isEmpty())
        assertEquals("the first account keeps it", list, routeLists[mine])
    }

    /** A note exists in the vault before it can be typed into, so the next account is asked before anything goes up. */
    @Test fun whatIsTypedInANoteDoesNotGoToTheNextAccount() {
        val model = signedIn()
        model.graph.vault.write("Invented note.md", "# Invented note\n".encodeToByteArray())
        model.openNote("Invented note.md")
        waitFor("the note") { model.editor?.loading == false }
        model.editor!!.editText("# Invented note\n\ntyped just before signing out\n")
        signOut(model)
        signInToTheSecond(model)
        waitFor("the second account") { account(model) == second && !model.busy }
        // Past the editor's own delay: a save that still waited has run by now.
        idleFor(6_000)
        assertEquals(emptyList<String>(), ofTheSecond(model))
        assertTrue("the typing is not lost", text(model, "Invented note.md").contains("typed just before signing out"))
    }

    @Test fun aNoteTooLargeForACopyStaysOpenAtASignIn() {
        val model = signedIn()
        val editor = noteThatCannotBeSaved(model) { ch.fasrv.fanotes.famd.FamdTooLargeException(99_000_000) }
        signOut(model)
        signInToTheSecond(model)
        waitFor("the sign-in to give up") { !model.busy }
        assertEquals(null, account(model))
        assertTrue("the note stays open", model.editor === editor && editor.markdown.contains("never fits on disk"))
        assertEquals("Invented note.md", model.unsavedPath)
        model.openUnsaved()
        assertEquals(Page.Editor, model.route.page)
    }

    @Test fun aWrongPasswordLeavesAnUnsaveableNoteOpen() {
        val model = signedIn()
        val editor = noteThatCannotBeSaved(model)
        signOut(model)
        model.email = second
        model.password = "falsches Passwort, erfunden"
        model.login(false)
        waitFor("the refusal") { !model.busy }
        assertEquals(null, account(model))
        assertTrue("the note is still open", model.editor === editor && editor.markdown.contains("never fits on disk"))
        model.openUnsaved()
        assertEquals(Page.Editor, model.route.page)
        // With the right password it is let go as before, its text in a copy.
        signInToTheSecond(model)
        waitFor("the second account") { account(model) == second && !model.busy }
        assertEquals(null, model.editor)
        assertTrue(recovered(model).any { it.contains("never fits on disk") })
    }

    private fun way(id: String) = """{"id":"$id","name":"Invented $id","from":{"name":"Here"},"to":{"name":"There"}}"""
    private fun list(vararg ids: String) = """{"routes":[${ids.joinToString(",") { way(it) }}]}"""
    private fun idsAt(token: String): List<String> {
        val routes = JSONObject(routeLists[token] ?: """{"routes":[]}""").getJSONArray("routes")
        return (0 until routes.length()).map { routes.getJSONObject(it).getString("id") }
    }

    private fun signInToTheFirst(model: CompanionModel) {
        model.email = first
        model.password = password
        model.login(false)
        waitFor("the first account") { account(model) == first && !model.busy }
    }

    /** A route made without an account, then a sign-in while the server cannot adopt the phone's own identity. */
    private fun signedInWithRoutesStillWaiting(vararg ofTheGuest: String): CompanionModel {
        val model = signedIn()
        signOut(model)
        model.graph.commuteRequestsAllowed = true
        routeLists[guest] = list(*ofTheGuest)
        adoptFails.set(1_000_000)
        signInToTheFirst(model)
        return model
    }

    private fun refreshed(model: CompanionModel) = await { model.graph.commute.refresh(force = true, withRoutes = true) }

    @Test fun routesStillWaitingToMoveAreNotOverwritten() {
        val before = "aaaaaaaaaaaa"
        val model = signedInWithRoutesStillWaiting(before)
        refreshed(model)
        model.editCommuteRoute(null)
        val added = model.commuteDraft!!.id
        model.commuteDraft = ch.fasrv.fanotes.commute.parseCommuteState(list(added))!!.routes.single()
        model.saveCommuteDraft()
        waitFor("the first try") { !model.commuteSaving }
        assertTrue("nothing is saved over the account's list", routePuts.isEmpty())
        assertEquals(t(R.string.commute_routes_moving), model.message)
        assertTrue(model.commute.moving)
        // The server answers again: the same tap saves, and both routes are there.
        adoptFails.set(0)
        model.saveCommuteDraft()
        waitFor("the second try") { !model.commuteSaving }
        val mine = await { model.graph.engine.currentSession()!!.token }
        assertEquals(listOf(before, added), idsAt(mine))
        waitFor("both routes on the phone") { model.commute.routes.map { it.id } == listOf(before, added) && !model.commute.moving }
    }

    @Test fun routesStillWaitingStayProtectedHoweverLongItTakes() {
        val model = signedInWithRoutesStillWaiting("aaaaaaaaaaaa")
        assertTrue("held", !refreshed(model))
        signOut(model)
        waitFor("the card to go with the account") { !model.commute.moving }
        // Two days on. A start time an app kept for this would be used up by now.
        app.getSharedPreferences("fanotes-companion", 0).edit()
            .putLong("commute-routes-waiting", System.currentTimeMillis() - 2 * 24 * 60 * 60 * 1000L).commit()
        signInToTheFirst(model)
        assertTrue("still held", !refreshed(model))
        model.editCommuteRoute(null)
        model.commuteDraft = ch.fasrv.fanotes.commute.parseCommuteState(list(model.commuteDraft!!.id))!!.routes.single()
        model.saveCommuteDraft()
        waitFor("the try") { !model.commuteSaving }
        assertTrue(routePuts.isEmpty())
        assertEquals(listOf("aaaaaaaaaaaa"), idsAt(guest))
    }

    @Test fun anIdentityWithoutRoutesHoldsNothingUp() {
        val model = signedInWithRoutesStillWaiting()
        assertTrue(refreshed(model))
        assertTrue(!model.graph.commute.state.value.moving)
    }

    @Test fun theRoutesComeBackWhenTheSameAccountSignsInAgain() {
        val model = signedIn()
        model.graph.commuteRequestsAllowed = true
        accountList = list("bbbbbbbbbbbb")
        refreshed(model)
        waitFor("the route") { model.commute.routes.map { it.id } == listOf("bbbbbbbbbbbb") }
        // As offline: no identity of the phone's own can be made.
        guestsRefused = true
        signOut(model)
        waitFor("the route to go") { model.commute.routes.isEmpty() }
        signInToTheFirst(model)
        idleFor(10_000) { model.commute.routes.isNotEmpty() }
        assertEquals(listOf("bbbbbbbbbbbb"), model.commute.routes.map { it.id })
    }
}
