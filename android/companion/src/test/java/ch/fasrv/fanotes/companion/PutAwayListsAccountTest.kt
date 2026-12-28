package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.PRIMARY_SLOT
import ch.fasrv.fanotes.schulnetz.SchoolProvider
import ch.fasrv.fanotes.sync.SyncApi
import java.io.File
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.launch
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assume.assumeTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/**
 * "Put away" with a FaNotes account: the lists lose an entry only once the account has its copy. Invented accounts on
 * the repository's own sync server; the desktop app is the second device, one that knows nothing of putting away.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class PutAwayListsAccountTest {
    private lateinit var phone: PutAwayPhone
    private lateinit var desktop: DesktopDriver
    private val run = System.nanoTime() % 1_000_000_000
    private val user = "putaway.$run@example.test"
    private val password = "korrektes Pferd Batterie Äpfel"
    @Volatile private var secrets: String? = null
    @Volatile private var offline = false
    /** The account is full: it takes no new file, and still takes a smaller version of one it has. */
    @Volatile private var full = false
    @Volatile private var onNewUpload: (() -> Unit)? = null
    /** Runs before a new file is sent. */
    @Volatile private var beforeNewUpload: (() -> Unit)? = null
    /** While true nothing of the account can be fetched: signed in, but no first sync. */
    @Volatile private var changesFail = false

    private fun repository(): File? = generateSequence(File(System.getProperty("user.dir")!!).absoluteFile) { it.parentFile }
        .firstOrNull { File(it, "fanotes/scripts/cross-client-sync-driver.mjs").isFile }

    @Before fun start() {
        val root = repository()
        val there = root != null && File(root, "fanotes/node_modules/vite").isDirectory
        if (System.getenv("FANOTES_CROSS_SYNC") == "required") check(there) { "cannot run: fanotes/node_modules is missing" }
        assumeTrue("skipped: fanotes/node_modules is missing", there)
        phone = PutAwayPhone()
        desktop = DesktopDriver(root!!)
        desktop.call("device", "name" to "A", "platform" to "linux")
        desktop.call("register", "device" to "A", "email" to user, "password" to password)
    }

    @After fun stop() {
        if (::phone.isInitialized) phone.close()
        if (::desktop.isInitialized) desktop.close()
    }

    private fun server(graph: CompanionGraph) {
        val api = ch.fasrv.fanotes.sync.SyncEngine::class.java.getDeclaredField("api").apply { isAccessible = true }.get(graph.engine)
        SyncApi::class.java.getDeclaredField("origin").apply { isAccessible = true }.set(api, desktop.origin)
        val client = OkHttpClient.Builder().addInterceptor { chain ->
            val request = chain.request()
            if (offline || changesFail && request.url.encodedPath.endsWith("/changes")) throw java.io.IOException("made up: offline")
            val newFile = request.method == "PUT" && request.header("If-Match") == "0"
            if (newFile && full) return@addInterceptor Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(507).message("x")
                .body("""{"error":"made up: full"}""".toResponseBody("application/json".toMediaType())).build()
            if (newFile) beforeNewUpload?.invoke()
            chain.proceed(request).also { if (newFile) onNewUpload?.invoke() }
        }.build()
        SyncApi::class.java.getDeclaredField("transport").apply { isAccessible = true }
            .set(api, ch.fasrv.fanotes.sync.OkHttpSyncTransport(client, { mapOf("Accept-Language" to "de-CH") }))
    }

    /** A phone signed in to the account. */
    private fun signedIn(graph: CompanionGraph = phone.start(), account: String = user): CompanionGraph {
        server(graph)
        // Robolectric has no AndroidKeyStore to seal the sign-in with.
        val real = graph.host()
        graph.engine.attach(object : ch.fasrv.fanotes.sync.SyncHost by real {
            override suspend fun readSecrets(): String? = secrets
            override suspend fun writeSecrets(json: String?) { secrets = json }
        })
        phone.await { graph.engine.login(account, password) }
        sync(graph)
        return graph
    }

    private fun sync(graph: CompanionGraph) = repeat(2) {
        phone.await { graph.engine.syncNow() }
        desktop.call("sync", "device" to "A")
    }

    private fun desktopWrites(path: String, text: String) =
        desktop.call("write", "device" to "A", "path" to path, "base64" to java.util.Base64.getEncoder().encodeToString(text.toByteArray()))

    /** What the website and the desktop read: the file as the account has it now. */
    private fun atTheAccount(path: String): String? {
        desktop.call("sync", "device" to "A")
        val answer = desktop.call("read", "device" to "A", "path" to path)
        return if (answer.isNull("base64")) null else String(java.util.Base64.getDecoder().decode(answer.getString("base64")))
    }

    private fun copiesAtTheAccount(): List<String> {
        desktop.call("sync", "device" to "A")
        val files = desktop.call("list", "device" to "A").getJSONArray("files")
        return (0 until files.length()).map { files.get(it).toString() }.filter { "put-away/" in it }
    }

    private fun ids(path: String) = Regex("\"(?:id|targetId)\":\"([^\"]+)\"").findAll(atTheAccount(path).orEmpty()).map { it.groupValues[1] }.toList().sorted()

    /** Signed in, at school A with something in every list, all of it on the account and noted. */
    private fun atSchoolA(): CompanionGraph = signedIn().also { graph ->
        phone.signInAtSchool(graph, SCHOOL_A)
        graph.writeLists()
        sync(graph)
        phone.await { graph.current().noteListsSeen() }
    }

    private fun CompanionGraph.putAway(onlySeen: Boolean = true) = phone.await { putListsAway(onlySeen) }

    private fun assertNothingRemoved(graph: CompanionGraph) {
        assertEquals(PUT_AWAY_LISTS, graph.listTexts())
        offline = false
        full = false
        sync(graph)
        assertEquals(PUT_AWAY_LISTS, graph.listTexts())
        for (path in PUT_AWAY_LISTS.keys) assertEquals(path, PUT_AWAY_LISTS[path], atTheAccount(path))
    }

    @Test fun removedOnlyWithTheCopyOnTheAccountAndAnotherDeviceSeesTheSame() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        assertEquals(SCHOOL_A to SCHOOL_B, graph.question())
        // The desktop adds an entry that reaches this phone only while it is putting away.
        desktop.call("sync", "device" to "A")
        desktopWrites(CompanionGraph.HYPOTHETICAL_PATH,
            """{"version":1,"grades":[{"id":"g1","courseId":"D","title":"Test","mark":5,"weight":1},{"id":"desk","courseId":"D","title":"Desk","mark":4,"weight":1}]}""")
        desktop.call("sync", "device" to "A")

        assertTrue(graph.putAway())
        sync(graph)
        assertEquals(listOf("desk"), ids(CompanionGraph.HYPOTHETICAL_PATH))
        assertEquals(emptyList<String>(), ids(CompanionGraph.HIDDEN_PATH))
        assertEquals(emptyList<String>(), ids(CompanionGraph.PLANNED_PATH))
        assertEquals(emptyList<String>(), ids(CompanionGraph.GRADE_BOOK_PATH))
        val copy = graph.putAwayLists().single()
        assertEquals(1, copiesAtTheAccount().size)
        assertEquals(graph.vault.read(copy.path)!!.decodeToString(), atTheAccount(copy.path))
        sync(graph)
        assertEquals("nothing comes back", setOf("hypothetical.json/grades/desk"), graph.entries())

        assertTrue(phone.await { graph.bringBackLists(copy.path) })
        sync(graph)
        assertEquals(listOf("desk", "g1"), ids(CompanionGraph.HYPOTHETICAL_PATH))
        assertEquals(listOf("c1", "o1", "t1"), ids(CompanionGraph.GRADE_BOOK_PATH))
        assertEquals(listOf("h1"), ids(CompanionGraph.HIDDEN_PATH))
        assertEquals(listOf("p1"), ids(CompanionGraph.PLANNED_PATH))
        assertEquals(ALL_ENTRIES + "hypothetical.json/grades/desk", graph.entries())
    }

    @Test fun offlineRemovesNothing() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        offline = true
        assertFalse(graph.putAway())
        assertEquals("the copy is taken back", emptyList<PutAwayCopy>(), graph.putAwayLists())
        assertNothingRemoved(graph)
        assertEquals(emptyList<String>(), copiesAtTheAccount())
        assertTrue("later it works, from the settings", graph.putAway(onlySeen = false))
        assertEquals(emptySet<String>(), graph.entries())
    }

    @Test fun aFullAccountRemovesNothing() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        full = true
        assertFalse(graph.putAway())
        assertNothingRemoved(graph)
        assertEquals(emptyList<String>(), copiesAtTheAccount())
    }

    @Test fun anotherAccountBetweenTheCopyAndTheRemovalRemovesNothing() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        onNewUpload = { graph.accountAuthOverride = SchoolAuth("e".repeat(32), "t".repeat(43), false) }
        assertFalse(graph.putAway())
        onNewUpload = null
        graph.accountAuthOverride = null
        assertNothingRemoved(graph)
    }

    @Test fun listsNotedWithoutAnAccountAreNotAskedAboutInOne() {
        val guest = phone.start()
        phone.signInAtSchool(guest, SCHOOL_A)
        guest.writeLists()
        // Gone before the account: nothing can be noted under it at school A.
        phone.await { guest.removeConnection(guest.connections.value.bySlot(PRIMARY_SLOT)!!.id, UnlinkHistory.KEEP) }
        val graph = signedIn(guest)
        phone.signInAtSchool(graph, SCHOOL_B)
        assertNull(graph.question())
        assertEquals(PUT_AWAY_LISTS, graph.listTexts())
    }

    private fun signOut(graph: CompanionGraph) {
        phone.await { graph.detachKeepingSchool() }
        phone.await { graph.engine.logout() }
    }

    @Test fun oneSchoolWithAnAccountSignedOutAndInIsAskedNothing() {
        val graph = atSchoolA()
        signOut(graph)
        assertNull(graph.question())
        phone.await { graph.engine.login(user, password) }
        sync(graph)
        phone.signInAtSchool(graph, SCHOOL_A)
        sync(graph)
        assertNull(graph.question())
        assertEquals(PUT_AWAY_LISTS, graph.listTexts())
        for (path in PUT_AWAY_LISTS.keys) assertEquals(path, PUT_AWAY_LISTS[path], atTheAccount(path))
        assertEquals(emptyList<String>(), copiesAtTheAccount())
    }

    @Test fun aNewPhoneBeforeAndAfterItsFirstSyncIsAskedNothing() {
        PUT_AWAY_LISTS.forEach { (path, text) -> desktopWrites(path, text) }
        desktop.call("sync", "device" to "A")
        changesFail = true
        val graph = phone.start()
        server(graph)
        val real = graph.host()
        graph.engine.attach(object : ch.fasrv.fanotes.sync.SyncHost by real {
            override suspend fun readSecrets(): String? = secrets
            override suspend fun writeSecrets(json: String?) { secrets = json }
        })
        phone.await { graph.engine.login(user, password) }
        phone.signInAtSchool(graph, SCHOOL_A)
        assertNull("before the first sync", graph.question())
        changesFail = false
        sync(graph)
        assertNull("after it", graph.question())
        assertEquals(PUT_AWAY_LISTS, graph.listTexts())
        for (path in PUT_AWAY_LISTS.keys) assertEquals(path, PUT_AWAY_LISTS[path], atTheAccount(path))
    }

    @Test fun keptWhileTheServerStillNamesTheOldSchool() {
        val graph = atSchoolA()
        var asked: Pair<String, String>? = null
        phone.meanwhile = { request ->
            if (request == "PUT /link") {
                phone.meanwhile = null
                // The sign-in is on its way: the server still names school A.
                asked = graph.listsQuestion.value
                graph.keepLists()
                kotlinx.coroutines.runBlocking { graph.current().noteListsSeen() }
            }
        }
        phone.signInAtSchool(graph, SCHOOL_B)
        assertEquals("the question was open before the sign-in arrived", SCHOOL_A to SCHOOL_B, asked)
        assertEquals(SCHOOL_B, phone.serverSchool)
        sync(graph)
        phone.await { graph.current().noteListsSeen() }
        phone.signInAtSchool(graph, SCHOOL_A)
        assertEquals("noting went on at school B", SCHOOL_B to SCHOOL_A, graph.question())
    }

    @Test fun aSignInCancelledWhileTheServerIsAskedLeavesTheSchoolDisconnected() {
        val graph = atSchoolA()
        graph.disconnectSchool()
        assertTrue(graph.schoolDisconnected())
        val asked = java.util.concurrent.CountDownLatch(1)
        val answer = java.util.concurrent.CountDownLatch(1)
        phone.meanwhile = { request -> if (request == "GET /status") { asked.countDown(); answer.await() } }
        val signingIn = CoroutineScope(Dispatchers.Default).launch { graph.current().runVisibleLogin("test", SCHOOL_B) }
        phone.waitFor("the server to be asked") { asked.count == 0L }
        signingIn.cancel()
        phone.meanwhile = null
        answer.countDown()
        phone.waitFor("the end") { signingIn.isCompleted }
        assertTrue(graph.schoolDisconnected())
    }

    /** A guest with a second school B, whose data is then deleted: B's lists stay in its slot, which is returned. */
    private fun guestKeptSecondSchool(graph: CompanionGraph): String {
        phone.signInAtSchool(graph, SCHOOL_A)
        val added = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        phone.signInAtSchool(graph, SCHOOL_B, added)
        val path = ".fanotes/schulnetz/connections/${added.slot}/hypothetical.json"
        File(graph.root, path).parentFile!!.mkdirs()
        graph.vault.write(path, PUT_AWAY_LISTS.getValue(CompanionGraph.HYPOTHETICAL_PATH).encodeToByteArray())
        phone.await { graph.deleteKantiData() }
        return added.slot
    }

    @Test fun listsLeftWhileSignedOutAreFoundAfterSigningInAndNotByALaterAccount() {
        val guest = phone.start()
        val slot = guestKeptSecondSchool(guest)
        val graph = signedIn(guest)
        graph.updateListsQuestion()
        phone.signInAtSchool(graph, SCHOOL_A)
        val again = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        assertEquals(slot, again.slot)
        assertEquals(listOf("g1"), again.hypothetical().map { it.id })
        graph.discardPending(again)

        signOut(graph)
        desktop.call("device", "name" to "B", "platform" to "linux")
        desktop.call("register", "device" to "B", "email" to "other.$user", "password" to password)
        phone.await { graph.engine.login("other.$user", password) }
        sync(graph)
        if (graph.engine.state.value.foreignVault != null) {
            phone.await { graph.engine.adoptForeignVault() }
            sync(graph)
        }
        assertNotEquals("noted for the first account", slot, graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B).slot)
    }

    @Test fun aSecondSchoolsListsAreThereAgainAfterSigningInAndOut() {
        val guest = phone.start()
        val slot = guestKeptSecondSchool(guest)
        val graph = signedIn(guest)
        graph.updateListsQuestion()
        signOut(graph)
        phone.signInAtSchool(graph, SCHOOL_A)
        val again = graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B)
        assertEquals(slot, again.slot)
        assertEquals(listOf("g1"), again.hypothetical().map { it.id })
    }

    @Test fun anOlderPlaceThatANewerOneReplacesAtTheSignInIsOfferedAsACopy() {
        val guest = phone.start()
        val older = guestKeptSecondSchool(guest)
        val graph = signedIn(guest)
        graph.updateListsQuestion()
        assertEquals(emptyList<PutAwayCopy>(), graph.putAwayLists())
        // Left by a later "Delete my Kanti+ data" while signed out, in another place: the older one was not free then.
        val newer = "c" + "0".repeat(12)
        File(graph.root, ".fanotes/schulnetz/connections/$newer").mkdirs()
        graph.vault.write(".fanotes/schulnetz/connections/$newer/hypothetical.json", """{"version":1,"grades":[]}""".encodeToByteArray())
        val prefs = phone.app.getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE)
        ListsMemory(prefs).keepSlot("", SCHOOL_B, newer)
        graph.updateListsQuestion()
        val copy = graph.putAwayLists().single()
        assertEquals(SCHOOL_B, copy.school)
        assertTrue(graph.vault.read(copy.path)!!.decodeToString().contains("\"g1\""))
        assertTrue("the older files are left", graph.vault.exists(".fanotes/schulnetz/connections/$older/hypothetical.json"))
        graph.updateListsQuestion()
        assertEquals("written once", listOf(copy), graph.putAwayLists())
        // The first school has the first place; the second one then gets the newer of its own.
        phone.signInAtSchool(graph, SCHOOL_A)
        assertEquals(newer, graph.beginConnection(SchoolProvider.SCHULNETZ, SCHOOL_B).slot)
    }

    private fun putAwayInBackground(graph: CompanionGraph): Triple<kotlinx.coroutines.Deferred<Boolean>, java.util.concurrent.CountDownLatch, java.util.concurrent.CountDownLatch> {
        val sending = java.util.concurrent.CountDownLatch(1)
        val answer = java.util.concurrent.CountDownLatch(1)
        beforeNewUpload = { beforeNewUpload = null; sending.countDown(); answer.await() }
        val work = CoroutineScope(Dispatchers.Default).async { graph.putListsAway(true) }
        phone.waitFor("the copy to be on its way") { sending.count == 0L }
        return Triple(work, sending, answer)
    }

    @Test fun cancelledDuringTheUploadRemovesNothing() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        val (work, _, answer) = putAwayInBackground(graph)
        work.cancel()
        phone.waitFor("the end") { work.isCompleted }
        assertEquals("the copy is taken back", emptyList<PutAwayCopy>(), graph.putAwayLists())
        answer.countDown()
        assertNothingRemoved(graph)
        assertEquals("asked again", SCHOOL_A to SCHOOL_B, graph.question())
        assertTrue(graph.putAway())
        assertEquals(emptySet<String>(), graph.entries())
    }

    @Test fun anUploadThatTakesTooLongRemovesNothing() {
        val graph = atSchoolA()
        phone.signInAtSchool(graph, SCHOOL_B)
        graph.copyUploadWaitMs = 1_000
        val (work, _, answer) = putAwayInBackground(graph)
        phone.waitFor("the wait to end") { work.isCompleted }
        assertFalse(phone.await { work.await() })
        assertEquals(PUT_AWAY_LISTS, graph.listTexts())
        answer.countDown()
        assertNothingRemoved(graph)
    }

    @Test fun aTamReadDoesNotWaitForAServerThatHangs() {
        val tam = "https://intranet.tam.ch/bmz"
        val (planned, connection) = ch.fasrv.fanotes.schulnetz.ConnectionRegistry().add(SchoolProvider.TAM, "", tam, "c".repeat(24), "2026-11-01T08:00:00Z")
        phone.app.getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE).edit()
            .putString(CompanionGraph.CONNECTIONS_PREF, planned.listed(connection).toJson()).putString("schulnetz-base", tam).commit()
        val guest = phone.start { graph -> graph.tamTransport = { TamTransport { TamResponse(500, "", it.url) } } }
        // An identity from before the account, not yet moved to it.
        phone.await { guest.current().ensureGuest() }
        val graph = signedIn(guest)
        graph.writeLists()
        sync(graph)
        phone.requests.clear()
        phone.statusHangs = true
        val started = System.currentTimeMillis()
        phone.await { graph.current().refreshSchulnetz("test") }
        val took = System.currentTimeMillis() - started
        assertTrue("took $took ms", took < 20_000)
        assertEquals(1, phone.requests.count { it == "GET /status" })
        assertEquals("nothing is moved to the account by a read", emptyList<String>(), phone.requests.filter { it.endsWith("/adopt") })
        phone.await { graph.current().refreshSchulnetz("test") }
        assertEquals("not asked again for hours", 1, phone.requests.count { it == "GET /status" })
    }

    @Test fun whatAnotherPhoneAddsAfterSwitchingIsNotTakenForTheOldSchools() {
        val graph = atSchoolA()
        // The other phone signs in at school B: the account says so before this one knows.
        phone.serverSchool = SCHOOL_B
        desktop.call("sync", "device" to "A")
        desktopWrites(CompanionGraph.HYPOTHETICAL_PATH,
            """{"version":1,"grades":[{"id":"g1","courseId":"D","title":"Test","mark":5,"weight":1},{"id":"of-b","courseId":"D","title":"B","mark":4,"weight":1}]}""")
        sync(graph)
        phone.await { graph.current().noteListsSeen() }
        // Then the other phone's connection ends: the account names no school any more. Noting stays stopped.
        phone.serverSchool = null
        phone.await { graph.current().noteListsSeen() }

        phone.signInAtSchool(graph, SCHOOL_B)
        assertEquals(SCHOOL_A to SCHOOL_B, graph.question())
        assertTrue(graph.putAway())
        assertEquals(setOf("hypothetical.json/grades/of-b"), graph.entries())
    }
}
