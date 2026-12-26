package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import ch.fasrv.fanotes.sync.SyncApi
import java.io.File
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The record of the school the first lists belong to, with a FaNotes account: written only after a finished sync, and
 * the same on every device. Invented accounts on the repository's own sync server, the desktop as the other device.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class FirstSlotListsAccountTest {
    private val apps = OpenedApps()
    private val app: Application get() = ApplicationProvider.getApplicationContext()
    private val prefs get() = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    private val run = System.nanoTime() % 1_000_000_000
    private val user = "lists.$run@example.test"
    private val password = "korrektes Pferd Batterie Äpfel"
    private val a = "https://www.schulnetz-ag.ch/aksa"
    private val b = "https://www.schulnetz-ag.ch/kks"
    private val recordA = "$LIST_OWNER_DIR${schoolFolder("https://www.schulnetz-ag.ch/aksa")}.json"
    private val recordB = "$LIST_OWNER_DIR${schoolFolder("https://www.schulnetz-ag.ch/kks")}.json"
    private val rootGuesses = CompanionGraph.HYPOTHETICAL_PATH
    @Volatile private var secrets: String? = null
    /** While true the account's changes cannot be read: signed in, but no sync finishes. */
    @Volatile private var changesFail = false
    private lateinit var desktop: DesktopDriver

    /** A school server that knows nothing; it still hands out the identity "Delete my Kanti+ data" asks for. */
    private val empty = Interceptor { chain ->
        val request = chain.request()
        val text = if (request.method == "POST" && request.url.encodedPath.endsWith("/guest")) """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}""" else "{}"
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x").body(text.toResponseBody("application/json".toMediaType())).build()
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
        desktop = DesktopDriver(root!!)
        desktop.call("device", "name" to "A", "platform" to "linux")
        desktop.call("register", "device" to "A", "email" to user, "password" to password)
    }

    @After fun stop() {
        apps.release()
        if (::desktop.isInitialized) desktop.close()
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

    private fun <T> await(work: suspend () -> T): T {
        var result: Result<T>? = null
        val worker = Thread { result = runCatching { kotlinx.coroutines.runBlocking { work() } } }
        worker.start()
        waitFor("the work to finish") { !worker.isAlive }
        return result!!.getOrThrow()
    }

    /** A phone signed in to the account, with an empty vault and no school yet. */
    private fun signedIn(): CompanionGraph {
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(empty).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        val api = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("api").apply { isAccessible = true }.get(graph.engine)
        SyncApi::class.java.getDeclaredField("origin").apply { isAccessible = true }.set(api, desktop.origin)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            if (changesFail && chain.request().url.encodedPath.endsWith("/changes")) throw java.io.IOException("made up: offline")
            chain.proceed(chain.request())
        }.build()
        SyncApi::class.java.getDeclaredField("transport").apply { isAccessible = true }
            .set(api, ch.fasrv.fanotes.sync.OkHttpSyncTransport(client, { mapOf("Accept-Language" to "de-CH") }))
        val real = graph.host()
        // Robolectric has no AndroidKeyStore to seal the sign-in with.
        graph.engine.attach(object : ch.fasrv.fanotes.sync.SyncHost by real {
            override suspend fun readSecrets(): String? = secrets
            override suspend fun writeSecrets(json: String?) { secrets = json }
        })
        await { graph.boot() }
        // No school read in this test: it would wait in a browser that never loads under Robolectric.
        graph.disconnectSchool()
        await { graph.engine.login(user, password) }
        return graph
    }

    /** The school is connected in the first slot, as a finished sign-in leaves it. */
    private fun connect(school: String) = prefs.edit().putString("schulnetz-base", school).putBoolean("school-linked", true).commit()

    private fun sync(graph: CompanionGraph) = repeat(2) {
        await { graph.engine.syncNow() }
        desktop.call("sync", "device" to "A")
    }

    private fun onTheServer(): List<String> {
        val files = desktop.call("list", "device" to "A").getJSONArray("files")
        return (0 until files.length()).map { files.get(it).toString() }
    }

    private fun guess(id: String) = HypotheticalGrade(id, "D", "Test $id", 4.5, 1.0)
    private fun CompanionGraph.guesses() = sessionFor(PRIMARY_SLOT).hypothetical().map { it.id }

    @Test fun nothingIsWrittenToTheRecordBeforeTheFirstSync() {
        changesFail = true
        val graph = signedIn()
        connect(a)
        assertNull(graph.engine.state.value.lastSyncAt)
        graph.settleListOwner()
        graph.sessionFor(PRIMARY_SLOT).saveHypothetical(listOf(guess("early")))
        assertNull(recordedListSchool(graph.root))
        assertNull(prefs.getString(LIST_SCHOOL_PREF, null))
        assertTrue("nothing that may still arrive is written over", graph.root.resolve(rootGuesses).exists().not())

        changesFail = false
        await { graph.engine.syncNow() }
        waitFor("the record") { recordedListSchool(graph.root) == schoolFolder(a) }
        sync(graph)
        assertTrue(onTheServer().any { it.contains(recordA) })
    }

    /** A phone that has synced, then a school connected with no sync since: nothing has recorded it yet. */
    private fun connectedSinceTheLastSync(): CompanionGraph {
        val graph = signedIn()
        sync(graph)
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, a))
        connect(a)
        assertNull(recordedListSchool(graph.root))
        return graph
    }

    @Test fun theSchoolIsRecordedBeforeItsConnectionIsRemoved() {
        val graph = connectedSinceTheLastSync()
        await { graph.removeConnection(graph.connections.value.bySlot(PRIMARY_SLOT)!!.id, UnlinkHistory.KEEP) }
        assertNull("the address has left the phone", prefs.getString("schulnetz-base", null))
        assertEquals(schoolFolder(a), recordedListSchool(graph.root))
        sync(graph)
        assertTrue(onTheServer().any { it.contains(recordA) })
    }

    @Test fun theSchoolIsRecordedBeforeTheDataIsDeleted() {
        val graph = connectedSinceTheLastSync()
        await { graph.deleteKantiData() }
        assertEquals(schoolFolder(a), recordedListSchool(graph.root))
    }

    @Test fun twoDevicesThatRecordAtTheSameTimeEndUpWithOneSchool() {
        val graph = signedIn()
        sync(graph)
        connect(a)
        graph.settleListOwner()
        graph.sessionFor(PRIMARY_SLOT).saveHypothetical(listOf(guess("a1")))
        assertEquals(schoolFolder(a), recordedListSchool(graph.root))
        // The other device had recorded its school a moment earlier and only now gets it through.
        desktop.call("write", "device" to "A", "path" to recordB, "base64" to java.util.Base64.getEncoder().encodeToString("""{"version":1,"since":5}""".toByteArray()))
        sync(graph)
        assertEquals("both records are there", setOf(recordA, recordB), graph.root.resolve(LIST_OWNER_DIR).list()!!.map { "$LIST_OWNER_DIR$it" }.toSet())
        assertEquals(schoolFolder(b), recordedListSchool(graph.root))
        assertEquals("the other school has the old place now", emptyList<String>(), graph.guesses())
        assertTrue("and what was there is still there", graph.root.resolve(rootGuesses).readText().contains("a1"))
    }
}
