package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.schulnetz.*
import java.io.File
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/** What [SchulnetzClient] asks the server about kept grade history, against a fake server (synthetic data). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class GradeHistoryKeptClientTest {
    private val account = SchoolAuth(token = "t", accountId = "a", guest = false)
    private val guest = SchoolAuth(token = "t", accountId = "g", guest = true)
    private val seen = mutableListOf<String>()

    private fun client(code: Int, text: String): SchulnetzClient {
        val fake = Interceptor { chain ->
            val url = chain.request().url
            seen += chain.request().method + " " + url.encodedPath.substringAfterLast("/schulnetz") + url.encodedQuery?.let { "?$it" }.orEmpty()
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("x")
                .body(text.toResponseBody("application/json".toMediaType())).build()
        }
        return SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } }
    }

    @Test fun anAccountAsksForWhatTheCallerChose() {
        client(200, """{"ok":true}""").unlink(account, UnlinkHistory.KEEP)
        client(200, """{"ok":true}""").unlink(account, UnlinkHistory.KEEP, hideGrades = true)
        client(200, """{"ok":true}""").unlink(account, UnlinkHistory.EARLIER)
        client(200, """{"ok":true}""").unlink(account, UnlinkHistory.NONE, hideGrades = true)
        assertEquals(listOf("DELETE /link?history=keep", "DELETE /link?history=keep&hidden=1", "DELETE /link?history=earlier", "DELETE /link"), seen)
    }

    @Test fun aGuestAsksToDeleteEverything() {
        client(200, """{"ok":true}""").unlink(guest, UnlinkHistory.KEEP, hideGrades = true)
        assertEquals(listOf("DELETE /link"), seen)
    }

    @Test fun theStatusSaysWhetherTheServerKeepsThem() {
        assertTrue(client(200, """{"linked":true,"keepsGradeHistory":true}""").status(account).keepsGradeHistory)
        // An older server does not say so, and the dialogs then promise nothing.
        assertFalse(client(200, """{"linked":true}""").status(account).keepsGradeHistory)
    }

    @Test fun keptGradesAreReadAndDeleted() {
        val tracks = client(200, """{"tracks":[{"id":"g1","courseId":"M","course":"Mathematik","hidden":true,"versions":[{"mark":null,"weight":1,"title":"Probe","date":"2026-10-12","seenAt":"2026-10-14T08:00:00Z"}]}]}""").keptGrades(account)
        assertEquals("g1", tracks.single().id)
        assertTrue(tracks.single().hidden)
        assertEquals(null, tracks.single().latest.mark)
        client(200, """{"ok":true}""").deleteGradeHistory(account)
        assertEquals(listOf("GET /grade-history", "DELETE /grade-history"), seen)
    }

    @Test fun linkingSaysThatThisPhoneHidesAndAnUploadSaysWhichSchool() {
        val bodies = mutableListOf<String>()
        val schools = mutableListOf<String?>()
        val fake = Interceptor { chain ->
            val request = chain.request()
            bodies += okio.Buffer().also { request.body?.writeTo(it) }.readUtf8()
            schools += request.header("X-Kanti-School")
            Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x").body("{}".toResponseBody("application/json".toMediaType())).build()
        }
        val client = SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } }
        val school = "https://www.schulnetz-ag.ch/aksa"
        client.linkWeb(account, school, "d", "ua", mapOf("h" to "v"), "K", hideGrades = true)
        client.link(account, school, "d", SchulnetzTokens("a", "r", 600, null), "K", hideGrades = true)
        client.linkDevice(account, school, "d", "K", hideGrades = true)
        client.adopt(account, "g", "t", hideGrades = true)
        assertTrue(bodies.all { parseJson(it) is JsonValue.Obj && it.contains("\"guessGrades\":true") })
        bodies.clear()
        client.linkWeb(account, school, "d", "ua", mapOf("h" to "v"), "K", hideGrades = false)
        client.adopt(account, "g", "t", hideGrades = false)
        assertTrue(bodies.none { it.contains("guessGrades") })
        schools.clear()
        client.uploadSnapshot(account, SchulnetzSnapshot(), school)
        assertEquals(listOf<String?>(school), schools)
    }

    @Test fun anOlderServerHasNoneToShow() {
        assertEquals(emptyList<GradeTrack>(), client(404, """{"error":"x"}""").keptGrades(account))
    }
}

/**
 * The disconnect dialog, the settings row and the kept grades page, in German on synthetic data. Assertions always
 * run; PNGs are written only with KANTI_SHOT_DIR set.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h1700dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class GradeHistoryKeptShotTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
    private val app: Application get() = ApplicationProvider.getApplicationContext()

    @Before fun language() {
        AppLanguage.install(app)
        AppLanguage.choose("de")
        // Disconnecting re-plans background delivery (WorkManager), as on a phone.
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** A phone with a connected school, signed in to FaNotes unless [signedIn] is false. */
    private fun model(signedIn: Boolean = true, linked: Boolean = true, serverKeeps: Boolean = true, client: SchulnetzClient = SchulnetzClient()): CompanionModel {
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit()
            .putBoolean("school-linked", linked).putBoolean(CompanionGraph.KEEPS_HISTORY_PREF, serverKeeps).commit()
        val graph = CompanionGraph(app, client)
        graph.commuteRequestsAllowed = false
        val start = System.currentTimeMillis()
        while (!graph.snapshotReady.value && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        graph.markOnboardingSeen(); graph.setLocalAccess(true)
        val model = CompanionModel(graph)
        while ((!model.schoolReady || model.loading) && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        model.notesAccount = signedIn
        return model
    }

    private fun show(dark: Boolean = false, content: @androidx.compose.runtime.Composable () -> Unit) {
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = dark) {
                Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
        rule.waitForIdle()
    }

    private fun shot(name: String, node: SemanticsNodeInteraction = rule.onRoot()) {
        if (out.isBlank()) return
        val bitmap = node.captureToImage().asAndroidBitmap()
        File(out).mkdirs()
        File(out, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun count(text: String) = rule.onAllNodes(hasText(text, substring = true)).fetchSemanticsNodes().size

    @Test fun theDisconnectDialogSaysWhatStaysInTheAccount() {
        val model = model()
        show { SettingsScreen(model, Page.Connections) }
        rule.onNodeWithText(t(R.string.disconnect_school)).performClick()
        rule.waitForIdle()
        assertEquals(1, count(t(R.string.grades_stay_in_account)))
        shot("disconnect-dialog-de", rule.onNode(isDialog()))
    }

    @Test fun withoutAnAccountTheDialogPromisesNothing() {
        val model = model(signedIn = false)
        show { SettingsScreen(model, Page.Connections) }
        rule.onNodeWithText(t(R.string.disconnect_school)).performClick()
        rule.waitForIdle()
        assertEquals(1, count(t(R.string.your_last_school_snapshot_stays_available_you_ca)))
        assertEquals(0, count(t(R.string.grades_stay_in_account)))
        assertEquals(0, count(t(R.string.kept_grades_row)))
    }

    @Test fun onAnOlderServerTheDialogPromisesNothing() {
        val model = model(serverKeeps = false)
        show { SettingsScreen(model, Page.Connections) }
        rule.onNodeWithText(t(R.string.disconnect_school)).performClick()
        rule.waitForIdle()
        assertEquals(0, count(t(R.string.grades_stay_in_account)))
    }

    private val account = SchoolAuth(token = "t", accountId = "a".repeat(24), guest = false)
    private val requests = java.util.Collections.synchronizedList(mutableListOf<String>())
    private fun unlinks() = synchronized(requests) { requests.filter { it.startsWith("DELETE /link") } }
    private fun prefs() = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)

    private val bodies = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val uploadSchools = java.util.Collections.synchronizedList(mutableListOf<String?>())

    /** A current server that records every request; [mode] is how the account's school is linked there. */
    private fun server(mode: String = "web", upload: Int = 200): SchulnetzClient {
        val fake = Interceptor { chain ->
            val url = chain.request().url
            val path = url.encodedPath.substringAfterLast("/schulnetz")
            requests += chain.request().method + " " + path + url.encodedQuery?.let { "?$it" }.orEmpty()
            if (chain.request().method == "PUT") bodies[path] = okio.Buffer().also { chain.request().body?.writeTo(it) }.readUtf8()
            if (path == "/snapshot" && chain.request().method == "PUT") uploadSchools += chain.request().header("X-Kanti-School")
            val body = when (path) {
                "/status" -> """{"linked":true,"keepsGradeHistory":true,"mode":"$mode"}"""
                "/web-sessions" -> """{"sessions":[]}"""
                else -> "{}"
            }
            val code = if (path == "/snapshot" && chain.request().method == "PUT") upload else 200
            Response.Builder().request(chain.request()).protocol(Protocol.HTTP_1_1).code(code).message("x")
                .body(body.toResponseBody("application/json".toMediaType())).build()
        }
        return SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } }
    }

    private fun awaitUnlink() {
        val start = System.currentTimeMillis()
        while (unlinks().isEmpty() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
    }

    private fun inDialog(text: String) = rule.onNode(hasText(text) and hasClickAction() and hasAnyAncestor(isDialog()))

    /**
     * Signed in, the server's answer about keeping being [serverKeeps] when the dialog opens. A status read then turns
     * it round before the dialog is confirmed. Returns whether the dialog showed the note.
     */
    private fun disconnect(serverKeeps: Boolean): Boolean {
        val model = model(serverKeeps = serverKeeps, client = server())
        model.graph.accountAuthOverride = account
        show { SettingsScreen(model, Page.Connections) }
        rule.onNodeWithText(t(R.string.disconnect_school)).performClick()
        rule.waitForIdle()
        val noted = count(t(R.string.grades_stay_in_account)) == 1
        prefs().edit().putBoolean(CompanionGraph.KEEPS_HISTORY_PREF, !serverKeeps).commit()
        inDialog(t(R.string.disconnect)).performClick()
        awaitUnlink()
        return noted
    }

    @Test fun aDisconnectDialogWithoutTheNoteAsksOnlyForWhatEarlierSchoolsLeft() {
        assertFalse(disconnect(serverKeeps = false))
        assertEquals(listOf("DELETE /link?history=earlier"), unlinks())
    }

    @Test fun aDisconnectDialogWithTheNoteAsksToKeepTheChanges() {
        assertTrue(disconnect(serverKeeps = true))
        assertEquals(listOf("DELETE /link?history=keep"), unlinks())
    }

    private fun remove(serverKeeps: Boolean): Boolean {
        val model = model(serverKeeps = serverKeeps, client = server())
        model.graph.accountAuthOverride = account
        show { SettingsScreen(model, Page.Connections) }
        val label = model.connections.connections.single().label
        rule.onAllNodes(hasText(label) and hasClickAction()).onFirst().performClick()
        rule.waitForIdle()
        inDialog(t(R.string.remove_connection)).performClick()
        rule.waitForIdle()
        val noted = count(t(R.string.grades_stay_in_account)) == 1
        prefs().edit().putBoolean(CompanionGraph.KEEPS_HISTORY_PREF, !serverKeeps).commit()
        inDialog(t(R.string.remove_connection)).performClick()
        awaitUnlink()
        return noted
    }

    @Test fun removingAConnectionWithoutTheNoteAsksOnlyForWhatEarlierSchoolsLeft() {
        assertFalse(remove(serverKeeps = false))
        assertEquals(listOf("DELETE /link?history=earlier"), unlinks())
    }

    @Test fun removingAConnectionWithTheNoteAsksToKeepTheChanges() {
        assertTrue(remove(serverKeeps = true))
        assertEquals(listOf("DELETE /link?history=keep"), unlinks())
    }

    @Test fun aFurtherConnectionIsAGuestAndAsksToKeepNothing() {
        val (first, one) = ConnectionRegistry().add(SchoolProvider.SCHULNETZ, "", "https://www.schulnetz-ag.ch/aksa", "d".repeat(24), "2026-11-01T08:00:00Z")
        val both = first.listed(one)
        val (second, two) = both.add(SchoolProvider.SCHULNETZ, "", "https://www.schulnetz-ag.ch/aksb", "e".repeat(24), "2026-11-02T08:00:00Z")
        prefs().edit().putString("school-connections", second.listed(two).toJson()).commit()
        val graph = model().graph
        assertEquals(UnlinkHistory.NONE, graph.unlinkChoice(signedIn = true, id = two.id))
        assertEquals(UnlinkHistory.KEEP, graph.unlinkChoice(signedIn = true, id = one.id))
    }

    /** A TAM connection in the account's slot, shared with a browser. */
    private fun tamShare(mode: String, upload: Int = 200): Pair<CompanionModel, String> {
        val (planned, connection) = ConnectionRegistry().add(SchoolProvider.TAM, "", "https://intranet.tam.ch/bmz", "c".repeat(24), "2026-11-01T08:00:00Z")
        prefs().edit().putString("school-connections", planned.listed(connection).toJson())
            .putBoolean("tam-device-linked", true).commit()
        val model = model(client = server(mode, upload))
        model.graph.accountAuthOverride = account
        return model to connection.id
    }

    @Test fun endingATamShareAsksOnlyForWhatEarlierSchoolsLeft() {
        val (model, id) = tamShare("device")
        kotlinx.coroutines.runBlocking { model.graph.revokeWebBrowser(id, "browser-1") }
        assertEquals(listOf("DELETE /link?history=earlier"), unlinks())
        assertFalse(prefs().getBoolean("tam-device-linked", false))
    }

    @Test fun revokingATamBrowserNeverEndsASchulnetzLink() {
        val (model, id) = tamShare("web")
        kotlinx.coroutines.runBlocking { model.graph.revokeWebBrowser(id, "browser-1") }
        assertEquals(emptyList<String>(), unlinks())
    }

    @Test fun removingATamConnectionNeverEndsASchulnetzLink() {
        val (model, id) = tamShare("web")
        kotlinx.coroutines.runBlocking { model.graph.removeConnection(id, UnlinkHistory.EARLIER) }
        assertEquals(emptyList<String>(), unlinks())
    }

    @Test fun removingASharedTamConnectionEndsTheShare() {
        val (model, id) = tamShare("device")
        kotlinx.coroutines.runBlocking { model.graph.removeConnection(id, UnlinkHistory.EARLIER) }
        assertEquals(listOf("DELETE /link?history=earlier"), unlinks())
    }

    @Test fun everyDisconnectLeavesTheAlertSettingsToBeSentAgain() {
        val model = model()
        prefs().edit().remove("notify-settings-pending").commit()
        model.graph.disconnectSchool()
        assertTrue(prefs().getBoolean("notify-settings-pending", false))
    }

    @Test fun sharingSaysThatThisPhoneHidesAndWhichSchoolWasRead() {
        val (model, _) = tamShare("device")
        model.graph.setNotifySettings(model.graph.notifySettings().copy(guessGrades = true))
        model.graph.current().snapshot.value = SchulnetzSnapshot(fetchedAt = "2026-11-01T08:00:00Z")
        kotlinx.coroutines.runBlocking { model.graph.current().joinWebPairing("ABCDEFGH", true) }
        assertTrue(bodies.getValue("/link").contains("\"guessGrades\":true"))
        assertEquals(listOf<String?>(model.graph.baseUrl()), uploadSchools)
    }

    @Test fun aPhoneOnAnotherSchoolThanTheAccountNeitherUploadsNorInsists() {
        val (model, _) = tamShare("device")
        val session = model.graph.current()
        val read = SchulnetzSnapshot(fetchedAt = "2026-11-01T08:00:00Z")
        assertFalse(session.uploadShared(account, read, SchulnetzLinkState(linked = true, baseUrl = "https://www.schulnetz-ag.ch/aksb")))
        assertEquals(emptyList<String?>(), uploadSchools)
        assertTrue(session.uploadShared(account, read, SchulnetzLinkState(linked = true, baseUrl = model.graph.baseUrl().uppercase().replace("HTTPS", "https") + "/")))
        assertEquals(1, uploadSchools.size)
    }

    @Test fun aRefusedUploadOfAnotherSchoolCountsTheSame() {
        val (model, _) = tamShare("device", upload = 409)
        val remote = SchulnetzLinkState(linked = true, baseUrl = model.graph.baseUrl())
        assertFalse(model.graph.current().uploadShared(account, SchulnetzSnapshot(fetchedAt = "2026-11-01T08:00:00Z"), remote))
    }

    @Test fun aTamDisconnectAddsNoHistoryAndKeepsWhatIsThere() {
        val (model, id) = tamShare("device")
        assertEquals(UnlinkHistory.EARLIER, model.graph.unlinkChoice(signedIn = true))
        assertEquals(UnlinkHistory.EARLIER, model.graph.unlinkChoice(signedIn = true, id = id))
    }

    @Test fun aRevealNotSentYetIsForgottenWhenTheSchoolChanges() {
        val model = model()
        prefs().edit().putStringSet("revealed-pending", setOf("grade-id")).commit()
        model.graph.setBaseUrl(model.graph.baseUrl())
        assertEquals(setOf("grade-id"), prefs().getStringSet("revealed-pending", null))
        model.graph.setBaseUrl("https://www.schulnetz-ag.ch/other")
        assertEquals(null, prefs().getStringSet("revealed-pending", null))
    }

    @Test fun theGradeHistoryIsReachableWithNoSchoolConnected() {
        val model = model(linked = false)
        show { SettingsScreen(model, Page.Connections) }
        rule.onNodeWithText(t(R.string.kept_grades_row)).assertIsDisplayed().performClick()
        rule.waitForIdle()
        assertEquals(Page.GradeHistory, model.route.page)
    }

    private fun version(mark: Double?, title: String, seenAt: String) = GradeVersion(mark, 1.0, title, "2026-10-12", seenAt)

    private val corrected = GradeTrack(
        "g1", "m2", "M-K26A", "Mathematik", "Prüfung Geometrie", "2026-10-12", "2026-10-14T08:00:00Z",
        listOf(version(4.0, "Prüfung Geometrie", "2026-10-14T08:00:00Z"), version(4.5, "Prüfung Geometrie", "2026-10-21T16:30:00Z")),
    )
    private val removed = GradeTrack(
        "g2", "m3", "M-K26A", "Mathematik", "Test Funktionen", "2026-10-12", "2026-10-01T09:00:00Z",
        listOf(version(3.0, "Test Funktionen", "2026-10-01T09:00:00Z")), removedAt = "2026-11-02T07:00:00Z",
    )
    private val sealed = GradeTrack(
        "g3", "d1", "D-K26A", "Deutsch", "Aufsatz", "2026-10-12", "2026-10-02T09:00:00Z",
        listOf(version(null, "Aufsatz", "2026-10-02T09:00:00Z"), version(null, "Aufsatz", "2026-10-09T09:00:00Z")), hidden = true,
    )

    private fun history(dark: Boolean, name: String) {
        val deletes = mutableStateOf(0)
        show(dark) { KeptGradesList(listOf(corrected, removed, sealed), false, false, emptySet(), 2, {}, { deletes.value++ }) }
        rule.onNodeWithText("Prüfung Geometrie").assertIsDisplayed()
        rule.onNodeWithText("Test Funktionen").assertIsDisplayed()
        rule.onNodeWithText("Aufsatz").assertIsDisplayed()
        rule.onNodeWithText("?").assertIsDisplayed()
        shot(name)
        rule.onNodeWithText(t(R.string.delete_grade_history)).performClick()
        rule.waitForIdle()
        // Nothing is deleted before the confirmation.
        assertEquals(0, deletes.value)
        if (!dark) shot("delete-history-dialog-de", rule.onNode(isDialog()))
        rule.onNodeWithText(t(R.string.delete)).performClick()
        rule.waitForIdle()
        assertEquals(1, deletes.value)
    }

    @Test fun keptGradesLight() = history(false, "grade-history-de-light")
    @Test fun keptGradesDark() = history(true, "grade-history-de-dark")

    @Test fun anEmptyHistoryHasNoDeleteButton() {
        show { KeptGradesList(emptyList(), false, false, emptySet(), 2, {}, {}) }
        rule.onNodeWithText(t(R.string.kept_grades_empty)).assertIsDisplayed()
        assertEquals(0, count(t(R.string.delete_grade_history)))
        shot("grade-history-empty-de")
    }
}
