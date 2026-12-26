package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * What a disconnect or removal tells the sync: the stored sign-in and its lock, nothing else. Needs no sync server, so it
 * runs everywhere; [SchoolSignInGoneTest] shows what the marks do. Made-up data only.
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SchoolSignInMarkTest {
    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val school = "https://bbbb.schulnetz.ch"
    private val account = SchoolAuth(token = "account-token-never-stored", accountId = "a".repeat(32), guest = false)
    private val signIn = setOf(CompanionGraph.LOCAL_TOKEN_PATH, CompanionGraph.LEASE_PATH)

    private val fake = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath.substringAfterLast("/schulnetz")
        val text = when {
            request.method == "POST" && path == "/guest" -> """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}"""
            path == "/status" -> """{"linked":true,"mode":"web","baseUrl":"$school"}"""
            request.method == "DELETE" -> """{"linked":false}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x")
            .body(text.toResponseBody("application/json".toMediaType())).build()
    }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 20_000
        while (!condition()) {
            if (System.currentTimeMillis() > until) org.junit.Assert.fail("timed out waiting for $what")
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
    }

    private fun await(work: suspend () -> Unit) {
        var failure: Throwable? = null
        val worker = Thread { runCatching { kotlinx.coroutines.runBlocking { work() } }.onFailure { failure = it } }
        worker.start()
        waitFor("the work to finish") { !worker.isAlive }
        failure?.let { throw it }
    }

    /** A connected school, its files in the vault, and the kept sync state of a FaNotes account. */
    private fun model(): CompanionModel {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putBoolean("school-linked", true).putString("schulnetz-base", school).commit()
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        graph.accountAuthOverride = account
        val model = CompanionModel(graph)
        await { graph.boot() }
        waitFor("the model") { model.schoolReady && !model.loading }
        for (path in signIn + CompanionGraph.SNAPSHOT_VAULT_PATH + CompanionGraph.GRADE_BOOK_PATH) graph.vault.write(path, "{}".encodeToByteArray())
        await { graph.host().writeState(graph.host().vaultId(), """{"accountId":"${account.accountId}"}""") }
        return model
    }

    private fun marked(model: CompanionModel): Set<String> {
        var raw: String? = null
        // The engine takes its calls in order: what it was told before is written once this one answers.
        await { model.graph.engine.vaultHadAccount() }
        await { raw = model.graph.host().readState(model.graph.host().vaultId()) }
        val list = org.json.JSONObject(raw.orEmpty()).optJSONArray("pendingDeletes") ?: return emptySet()
        return (0 until list.length()).map { list.getString(it) }.toSet()
    }

    private fun disconnect(model: CompanionModel) {
        model.unlink(UnlinkHistory.KEEP)
        waitFor("the disconnect") { !model.busy && model.message != null }
    }

    @Test fun aDisconnectMarksTheSignInAndItsLock() {
        val model = model()
        assertEquals(emptySet<String>(), marked(model))
        disconnect(model)
        assertEquals(signIn, marked(model))
    }

    @Test fun removingTheConnectionMarksThemToo() {
        val model = model()
        await { model.graph.removeConnection(model.graph.connections.value.connections.single().id, UnlinkHistory.NONE) }
        assertEquals(signIn, marked(model))
    }

    @Test fun deletingTheKantiDataMarksThemToo() {
        val model = model()
        await { model.graph.deleteKantiData() }
        assertEquals(signIn, marked(model))
    }

    /** Emptying a slot by itself (a cancelled first sign-in does it) is no decision about the account. */
    @Test fun emptyingASlotMarksNothing() {
        val model = model()
        model.graph.sessionFor(PRIMARY_SLOT).wipeStorage()
        assertEquals(emptySet<String>(), marked(model))
    }
}
