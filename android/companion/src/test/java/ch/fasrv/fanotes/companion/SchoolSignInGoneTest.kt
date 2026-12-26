package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import ch.fasrv.fanotes.schulnetz.ConnectionRegistry
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SchoolConnection
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.schulnetz.slotVaultPath
import ch.fasrv.fanotes.sync.SyncApi
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.io.File
import java.util.Base64
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit

/**
 * The stored school sign-in (`link.json`, `lease.json`) after a disconnect or removal: Kanti+'s own calls, the real sync
 * engine and server code, a desktop device as the second one and another that signs in afterwards. The school server is a
 * fake; made-up data only. Skipped where the desktop's Node modules are not installed (`FANOTES_CROSS_SYNC=required`
 * makes that a failure).
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class SchoolSignInGoneTest {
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
    private val school = "https://bbbb.schulnetz.ch"
    private val second = SchoolConnection("bbbbbb02", SchoolProvider.SCHULNETZ, "Second school", school, "cbbbbbb02")
    private val email = "signin.${System.nanoTime() % 1_000_000_000}@example.test"
    private val password = "korrektes Pferd Batterie Äpfel"

    private val link = CompanionGraph.LOCAL_TOKEN_PATH
    private val lease = CompanionGraph.LEASE_PATH
    private val snapshot = CompanionGraph.SNAPSHOT_VAULT_PATH
    private val gradeBook = CompanionGraph.GRADE_BOOK_PATH
    private fun secondSchool(path: String) = slotVaultPath(second.slot, path)

    /** The school server is away. */
    @Volatile private var schoolDown = false
    /** What the key store would hold, so that a new process finds the FaNotes session again. */
    @Volatile private var secrets: String? = null
    private lateinit var desktop: Driver
    private var opened: CompanionGraph? = null

    private val fake = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath.substringAfterLast("/schulnetz")
        if (schoolDown) throw java.io.IOException("offline")
        val text = when {
            request.method == "POST" && path == "/guest" -> """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}"""
            path == "/status" -> """{"linked":true,"mode":"web","baseUrl":"$school","lateDisconnect":true}"""
            request.method == "DELETE" -> """{"linked":false}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x")
            .body(text.toResponseBody("application/json".toMediaType())).build()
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
    }

    @After fun stop() {
        opened?.engine?.close()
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

    private fun server(graph: CompanionGraph, origin: String) {
        val api = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("api").apply { isAccessible = true }.get(graph.engine)
        SyncApi::class.java.getDeclaredField("origin").apply { isAccessible = true }.set(api, origin)
        // The app's client refuses http; the local test server speaks only that.
        SyncApi::class.java.getDeclaredField("transport").apply { isAccessible = true }
            .set(api, ch.fasrv.fanotes.sync.OkHttpSyncTransport(OkHttpClient(), { mapOf("Accept-Language" to "de-CH") }))
    }

    /** A Kanti+ process: the app's own graph and host, but for the sign-in (Robolectric has no AndroidKeyStore to seal it with). */
    private fun process(): CompanionGraph {
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(fake).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        server(graph, desktop.origin)
        val real = graph.host()
        graph.engine.attach(object : ch.fasrv.fanotes.sync.SyncHost by real {
            override suspend fun readSecrets(): String? = secrets
            override suspend fun writeSecrets(json: String?) { secrets = json }
        })
        await { graph.boot() }
        opened = graph
        return graph
    }

    /** The app is closed and started again. */
    private fun restart(graph: CompanionGraph): CompanionGraph {
        // Whatever the engine was told before this is written: its one thread takes the calls in order.
        await { graph.engine.vaultHadAccount() }
        graph.engine.close()
        return process()
    }

    private fun write(graph: CompanionGraph, path: String, version: String) =
        graph.vault.write(path, """{"invented":"$version"}""".encodeToByteArray())

    /** A connected school whose files the FaNotes account and the desktop hold too. */
    private fun connected(vararg more: String, twoSchools: Boolean = false): CompanionGraph {
        val prefs = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE).edit().putBoolean("school-linked", true).putString("schulnetz-base", school)
        if (twoSchools) {
            val first = SchoolConnection("aaaaaa01", SchoolProvider.SCHULNETZ, "First school", school, PRIMARY_SLOT)
            prefs.putString(CompanionGraph.CONNECTIONS_PREF, ConnectionRegistry(listOf(first, second), first.id).toJson())
        }
        prefs.commit()
        val graph = process()
        assertEquals("setup: the schools", if (twoSchools) 2 else 1, graph.connections.value.connections.size)
        desktop.call("device", "name" to "D", "platform" to "linux")
        desktop.call("register", "device" to "D", "email" to email, "password" to password)
        await { graph.engine.login(email, password) }
        val files = listOf(link, lease, snapshot, gradeBook) + more
        for (path in files) write(graph, path, "old")
        exchange(graph)
        for (path in files) assertEquals("setup: the desktop has $path", "old", onDesktop(path))
        return graph
    }

    private fun sync(graph: CompanionGraph) = await { graph.engine.syncNow() }
    private fun desktopSync(device: String = "D") { desktop.call("sync", "device" to device) }

    /** Twice each way: what one round restores, the next one must not bring back to the other side. */
    private fun exchange(graph: CompanionGraph) = repeat(2) { sync(graph); desktopSync() }

    private fun version(bytes: ByteArray?): String? = bytes?.let { JSONObject(it.decodeToString()).getString("invented") }
    private fun onPhone(graph: CompanionGraph, path: String) = version(graph.vault.read(path))
    private fun onDesktop(path: String, device: String = "D"): String? {
        val answer = desktop.call("read", "device" to device, "path" to path)
        return if (answer.isNull("base64")) null else version(Base64.getDecoder().decode(answer.getString("base64")))
    }

    /** What the account holds: a device that signs in only now. */
    private fun fresh(): String {
        val device = "F${System.nanoTime()}"
        desktop.call("device", "name" to device, "platform" to "linux")
        desktop.call("login", "device" to device, "who" to email, "password" to password)
        desktopSync(device)
        return device
    }

    /** [path] holds [version] (null: is not there) on the phone, on the desktop and on a device signing in afterwards. */
    private fun everywhere(graph: CompanionGraph, expected: Map<String, String?>) {
        val later = fresh()
        val found = expected.keys.associateWith { path -> Triple(onPhone(graph, path), onDesktop(path), onDesktop(path, later)) }
        assertEquals("phone, desktop, new device", expected.mapValues { (_, value) -> Triple(value, value, value) }, found)
    }

    private val signInGone = mapOf(link to null, lease to null, snapshot to "old", gradeBook to "old")

    private fun disconnect(graph: CompanionGraph) {
        val model = CompanionModel(graph)
        waitFor("the model") { model.schoolReady && !model.loading && !model.busy }
        model.unlink(UnlinkHistory.KEEP)
        waitFor("the disconnect") { !model.busy && model.message != null }
    }

    @Test fun aDisconnectedSignInStaysGone() {
        val graph = connected()
        disconnect(graph)
        exchange(graph)
        everywhere(graph, signInGone)
    }

    @Test fun aRemovedConnectionsSignInStaysGone() {
        val graph = connected()
        await { graph.removeConnection(graph.connections.value.connections.single().id, UnlinkHistory.NONE) }
        exchange(graph)
        // The cached snapshot goes back to the phone and stays in the account, as before.
        everywhere(graph, signInGone)
    }

    @Test fun deletingTheKantiDataLeavesNoSignIn() {
        val graph = connected()
        await { graph.deleteKantiData() }
        exchange(graph)
        everywhere(graph, signInGone)
    }

    /** The phone dropped its copy by itself (the server holds the link) and has not synced since: the account still has it. */
    @Test fun aDisconnectAlsoTakesACopyThatAlreadyLeftThePhone() {
        val graph = connected()
        graph.vault.delete(link)
        disconnect(graph)
        exchange(graph)
        everywhere(graph, signInGone)
    }

    @Test fun aDisconnectWithoutNetworkIsSentAfterARestart() {
        var graph = connected()
        server(graph, "http://127.0.0.1:1")
        schoolDown = true
        disconnect(graph)
        graph = restart(graph)
        schoolDown = false
        exchange(graph)
        everywhere(graph, signInGone)
    }

    @Test fun aNewerSignInFromAnotherDeviceSurvivesADisconnectSentLate() {
        var graph = connected()
        server(graph, "http://127.0.0.1:1")
        schoolDown = true
        disconnect(graph)
        // Written by the other device after the disconnect, before the phone is heard of again. The lock is not rewritten.
        desktop.call("write", "device" to "D", "path" to link, "base64" to Base64.getEncoder().encodeToString("""{"invented":"desktop"}""".toByteArray()))
        desktopSync()
        graph = restart(graph)
        schoolDown = false
        exchange(graph)
        graph = restart(graph)
        exchange(graph)
        everywhere(graph, signInGone + (link to "desktop"))
    }

    @Test fun aNewerSignInMadeAfterTheDisconnectArrivedStays() {
        var graph = connected()
        disconnect(graph)
        exchange(graph)
        assertEquals("the other device followed", null, onDesktop(link))
        desktop.call("write", "device" to "D", "path" to link, "base64" to Base64.getEncoder().encodeToString("""{"invented":"desktop"}""".toByteArray()))
        desktopSync()
        exchange(graph)
        graph = restart(graph)
        exchange(graph)
        everywhere(graph, signInGone + (link to "desktop"))
    }

    /** As an early build stored it after a new sign-in on this phone. */
    private fun connectAgain(graph: CompanionGraph) =
        graph.sessionFor(PRIMARY_SLOT).writeLocalToken(CompanionGraph.LocalToken(school, "made-up-device", "made-up-new", "", 0L))

    private fun assertNewSignInEverywhere(graph: CompanionGraph) {
        fun token(bytes: ByteArray?) = bytes?.let { JSONObject(it.decodeToString()).optString("refreshToken") }
        fun desktopToken(device: String): String? {
            val answer = desktop.call("read", "device" to device, "path" to link)
            return if (answer.isNull("base64")) null else token(Base64.getDecoder().decode(answer.getString("base64")))
        }
        val later = fresh()
        assertEquals("phone, desktop, new device", listOf("made-up-new", "made-up-new", "made-up-new"), listOf(token(graph.vault.read(link)), desktopToken("D"), desktopToken(later)))
        assertEquals("the old lock stays gone", listOf<String?>(null, null, null), listOf(onPhone(graph, lease), onDesktop(lease), onDesktop(lease, later)))
    }

    @Test fun connectingAgainBeforeTheSyncKeepsTheNewSignIn() {
        val graph = connected()
        server(graph, "http://127.0.0.1:1")
        disconnect(graph)
        connectAgain(graph)
        server(graph, desktop.origin)
        exchange(graph)
        exchange(graph)
        assertNewSignInEverywhere(graph)
    }

    @Test fun connectingAgainAfterTheSyncKeepsTheNewSignIn() {
        val graph = connected()
        disconnect(graph)
        exchange(graph)
        connectAgain(graph)
        exchange(graph)
        exchange(graph)
        assertNewSignInEverywhere(graph)
    }

    @Test fun removingASecondSchoolLeavesTheFirstSchoolsFiles() {
        val own = listOf(link, lease, snapshot, gradeBook).map(::secondSchool)
        val graph = connected(*own.toTypedArray(), twoSchools = true)
        await { graph.removeConnection(second.id, UnlinkHistory.NONE) }
        exchange(graph)
        val later = fresh()
        val expected = mapOf(link to "old", lease to "old", snapshot to "old", gradeBook to "old",
            secondSchool(link) to null, secondSchool(lease) to null, secondSchool(snapshot) to "old", secondSchool(gradeBook) to "old")
        assertEquals("desktop", expected, expected.keys.associateWith { onDesktop(it) })
        assertEquals("new device", expected, expected.keys.associateWith { onDesktop(it, later) })
        for (path in listOf(link, lease, secondSchool(link), secondSchool(lease))) assertEquals("phone: $path", expected[path], onPhone(graph, path))
    }

    @Test fun disconnectingOneSchoolLeavesTheOtherSchoolsSignIn() {
        val own = listOf(link, lease).map(::secondSchool)
        val graph = connected(*own.toTypedArray(), twoSchools = true)
        disconnect(graph)
        exchange(graph)
        everywhere(graph, signInGone + (secondSchool(link) to "old") + (secondSchool(lease) to "old"))
    }

    /** Emptying a slot by itself is no decision about the account (a cancelled first sign-in does it). */
    @Test fun emptyingASlotWithoutTheUsersDisconnectKeepsTheAccountsSignIn() {
        val graph = connected()
        graph.sessionFor(PRIMARY_SLOT).wipeStorage()
        exchange(graph)
        everywhere(graph, mapOf(link to "old", lease to "old"))
    }
}
