package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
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
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * What a form sends to the server, or ends there, is meant for the school it was made for: commute routes (one list per
 * school identity) and a disconnect. Invented schools, a made-up server.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SchoolServerBoundTest {
    private val apps = OpenedApps()
    @org.junit.After fun release() = apps.release()
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val b = "bbbbbb02"
    private val account = SchoolAuth(token = "account-token-never-stored", accountId = "a".repeat(32), guest = false)
    private val guestToken = "g".repeat(43)

    /** The route ids the server holds, by the token that asks. */
    private val routes = java.util.concurrent.ConcurrentHashMap<String, String>()
    private val puts = CopyOnWriteArrayList<Pair<String, String>>()
    /** Holds back the second school's route list. */
    @Volatile private var secondList = CountDownLatch(0)

    private fun list(id: String) = """{"routes":[{"id":"$id","name":"$id","from":{"name":"Here"},"to":{"name":"There"}}]}"""

    private val fake = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath.substringAfterLast("/schulnetz")
        val token = request.header("Authorization").orEmpty().substringAfter(' ')
        val sent = request.body?.let { body -> okio.Buffer().also { body.writeTo(it) }.readUtf8() }.orEmpty()
        val text = when {
            request.method == "POST" && path == "/guest" -> """{"accountId":"${"f".repeat(32)}","token":"$guestToken"}"""
            path == "/commute" && request.method == "PUT" -> sent.also { puts += token to it; routes[token] = it }
            path == "/commute" -> {
                if (token == guestToken) secondList.await(20, TimeUnit.SECONDS)
                routes[token] ?: """{"routes":[]}"""
            }
            request.method == "DELETE" -> """{"linked":false}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x")
            .body(text.toResponseBody("application/json".toMediaType())).build()
    }

    @Before fun install() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        SecondSchool.install(app, SecondSchool.registry.copy(together = false))
        routes[account.token] = list("home")
        routes[guestToken] = list("evening")
    }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 30_000
        while (!condition()) {
            check(System.currentTimeMillis() < until) { "did not happen: $what" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
        shadowOf(Looper.getMainLooper()).idle()
    }

    private lateinit var graph: CompanionGraph

    private fun model(commute: Boolean = true): CompanionModel {
        graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = commute
        graph.accountAuthOverride = account
        waitFor("the snapshot") { graph.snapshotReady.value }
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { model.schoolReady && !model.loading }
        return model
    }

    private fun CompanionModel.routeIds() = commute.routes.map { it.id }
    private fun sentIds(body: String) = Regex("\"id\":\"([^\"]+)\"").findAll(body).map { it.groupValues[1] }.toList()

    @Test fun aRouteMadeForOneSchoolIsNotSavedToTheOneShownNext() {
        val model = model()
        kotlinx.coroutines.runBlocking { graph.commute.refresh(force = true, withRoutes = true) }
        waitFor("the first school's routes") { model.routeIds() == listOf("home") }
        model.editCommuteRoute(null)
        model.showConnection(b)
        waitFor("the second school's routes") { model.routeIds() == listOf("evening") }
        puts.clear()
        model.saveCommuteDraft()
        waitFor("the save to end") { !model.commuteSaving }
        assertEquals("nothing is sent", emptyList<Pair<String, String>>(), puts.toList())
        // Said as it is, and the draft stays. Written out: this test also runs on a build without the text.
        assertEquals("The school or account changed. This route was not saved.", model.message)
        assertTrue(model.commuteDraft != null)
    }

    @Test fun aRouteDeletedInAnEditorOfAnotherSchoolStaysAndSaysSo() {
        val model = model()
        kotlinx.coroutines.runBlocking { graph.commute.refresh(force = true, withRoutes = true) }
        waitFor("the first school's routes") { model.routeIds() == listOf("home") }
        model.editCommuteRoute("home")
        model.showConnection(b)
        waitFor("the second school's routes") { model.routeIds() == listOf("evening") }
        puts.clear()
        model.deleteCommuteRoute("home")
        waitFor("the delete to end") { !model.commuteSaving }
        assertEquals("nothing is sent", emptyList<Pair<String, String>>(), puts.toList())
        assertEquals("The school or account changed. This route was not saved.", model.message)
        assertTrue(model.commuteDraft != null)
    }

    @Test fun aRouteMadeRightAfterASwitchKeepsWhatTheSchoolHas() {
        val model = model()
        kotlinx.coroutines.runBlocking { graph.commute.refresh(force = true, withRoutes = true) }
        secondList = CountDownLatch(1)
        model.showConnection(b)
        // The second school's list is still on its way.
        model.editCommuteRoute(null)
        val made = model.commuteDraft!!.id
        puts.clear()
        model.saveCommuteDraft()
        secondList.countDown()
        waitFor("the save to end") { !model.commuteSaving && puts.isNotEmpty() }
        assertEquals(listOf("evening", made), sentIds(puts.single().second))
        assertEquals(guestToken, puts.single().first)
    }

    @Test fun theDisconnectDialogDisconnectsTheSchoolItWasOpenedFor() {
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putBoolean("school-linked", true).commit()
        val model = model(commute = false)
        rule.setContent { CompanionTheme(themeId = "system", systemDark = false) { SettingsScreen(model, Page.Connections) } }
        rule.waitForIdle()
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(hasText(t(R.string.disconnect_school)))
        rule.onNodeWithText(t(R.string.disconnect_school)).performClick()
        // The dialog is on screen, as it is when a notification tap switches the school behind it.
        rule.waitForIdle()
        model.showConnection(b)
        rule.waitForIdle()
        rule.onNode(hasText(t(R.string.disconnect)) and hasClickAction() and hasAnyAncestor(isDialog())).performClick()
        waitFor("the disconnect") { !model.busy && model.message != null && model.message != t(R.string.connection_switched, "TBZ") }
        assertTrue("the school the dialog named; message=${model.message} second=${graph.sessionFor(SecondSchool.SLOT).schoolDisconnected()} busy=${model.busy}", graph.sessionFor(PRIMARY_SLOT).schoolDisconnected())
        assertFalse("the school shown by now", graph.sessionFor(SecondSchool.SLOT).schoolDisconnected())
    }
}
