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
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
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

    @Test fun disconnectingAnAccountAsksToKeepTheGradeChanges() {
        client(200, """{"ok":true}""").unlink(account)
        client(200, """{"ok":true}""").unlink(account, hideGrades = true)
        assertEquals(listOf("DELETE /link?history=keep", "DELETE /link?history=keep&hidden=1"), seen)
    }

    @Test fun aGuestAsksToDeleteEverything() {
        client(200, """{"ok":true}""").unlink(guest, hideGrades = true)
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
    }

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    /** A phone with a connected school, signed in to FaNotes unless [signedIn] is false. */
    private fun model(signedIn: Boolean = true, linked: Boolean = true, serverKeeps: Boolean = true): CompanionModel {
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit()
            .putBoolean("school-linked", linked).putBoolean(CompanionGraph.KEEPS_HISTORY_PREF, serverKeeps).commit()
        val graph = CompanionGraph(app)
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
