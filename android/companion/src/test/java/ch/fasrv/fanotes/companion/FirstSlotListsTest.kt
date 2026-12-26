package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import ch.fasrv.fanotes.sync.sha256Hex
import java.io.File
import kotlinx.coroutines.launch
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * The lists of the first connection belong to one school: another school there neither shows nor writes them, and the
 * first one finds its own again. Invented schools and lists, the real graph, no server that knows anything.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class FirstSlotListsTest {
    private val apps = OpenedApps()
    @org.junit.After fun release() = apps.release()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val prefs get() = app.getSharedPreferences("fanotes-companion", Context.MODE_PRIVATE)
    private val vault get() = File(app.filesDir, "vault")

    private val a = "https://www.schulnetz-ag.ch/aksa"
    private val b = "https://www.schulnetz-ag.ch/kks"
    private val idA = "aaaaaa01"
    private val folderB = ".fanotes/schulnetz/schools/schulnetz-ag.ch_kks"
    private val rootGuesses = CompanionGraph.HYPOTHETICAL_PATH

    @Before fun install() {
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

    /** The school a server that keeps the link says it reads; null while it knows nothing. */
    @Volatile private var serverSchool: String? = null

    /** A school server that knows nothing; it still hands out the identity a connection asks for. */
    private val empty = Interceptor { chain ->
        val request = chain.request()
        val path = request.url.encodedPath
        val school = serverSchool
        val text = when {
            request.method == "POST" && path.endsWith("/guest") -> """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}"""
            school != null && (path.endsWith("/status") || path.endsWith("/link")) -> """{"linked":true,"mode":"web","baseUrl":"$school"}"""
            else -> "{}"
        }
        Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("x").body(text.toResponseBody("application/json".toMediaType())).build()
    }

    /** The first connection as an earlier version left it: connected to [school]. */
    private fun connectedTo(school: String) {
        val registry = ConnectionRegistry(listOf(SchoolConnection(idA, SchoolProvider.SCHULNETZ, "Kanti", school, PRIMARY_SLOT, "2026-11-09T20:00:00Z")), idA)
        prefs.edit().putString(CompanionGraph.CONNECTIONS_PREF, registry.toJson()).putString("schulnetz-base", school).putBoolean("school-linked", true).commit()
    }

    private fun start(): CompanionGraph {
        val graph = CompanionGraph(app, SchulnetzClient(OkHttpClient.Builder().addInterceptor(empty).build()).apply { onMainThread = { false } })
        graph.commuteRequestsAllowed = false
        waitFor("the snapshot") { graph.snapshotReady.value }
        return graph
    }

    private val CompanionGraph.first get() = sessionFor(PRIMARY_SLOT)

    private fun guess(id: String) = HypotheticalGrade(id, "D", "Test $id", 4.5, 1.0)
    private fun CompanionGraph.guesses(slot: String = PRIMARY_SLOT) = sessionFor(slot).hypothetical().map { it.id }

    /** One entry in each list of the first connection. */
    private fun CompanionGraph.fill(id: String) {
        first.saveHypothetical(listOf(guess(id)))
        first.saveGradeBook(GradeBook(own = listOf(OwnGrade(id, "D", "Own $id", 5.0, 1.0, "2026-12-01"))))
        first.saveHiddenLessons(listOf(HiddenLesson(id, "series", "k-9", "", "Fach $id", 2, "07:45")))
        first.savePlannedAbsences(listOf(PlannedAbsence(id, "2026-12-22", "07:45", "08:30", "Fach $id", "k-9", 1L)))
        first.setSubjectColor("Fach $id", "#112233")
    }

    private fun CompanionGraph.lists() = listOf(
        guesses(), first.gradeBook().own.map { it.id }, first.hiddenLessons().map { it.id }, first.plannedAbsences().map { it.id },
        first.subjectColors().keys.toList(),
    )

    private val nothing = List(5) { emptyList<String>() }

    /** Removes the first connection and connects [school] there, as the screens do. */
    private fun CompanionGraph.reconnect(school: String) {
        connections.value.bySlot(PRIMARY_SLOT)?.let { await { removeConnection(it.id, UnlinkHistory.KEEP) } }
        registerConnection(beginConnection(SchoolProvider.SCHULNETZ, school))
    }

    private fun rootFiles() = File(vault, ".fanotes/schulnetz").listFiles().orEmpty().filter { it.isFile }.associate { it.name to it.readText() }
    private fun record(school: String, since: Long) =
        File(vault, "$LIST_OWNER_DIR${schoolFolder(school)}.json").apply { parentFile!!.mkdirs(); writeText("{\"version\":1,\"since\":$since}") }

    @Test fun anotherSchoolNeitherSeesNorWritesTheListsAndTheFirstFindsItsOwnAgain() {
        connectedTo(a)
        val graph = start()
        graph.fill("a1")
        val own = graph.lists()
        val files = rootFiles()

        graph.reconnect(b)
        assertEquals("nothing of the first school", nothing, graph.lists())
        graph.fill("b1")
        assertEquals(listOf("b1"), graph.guesses())
        assertEquals("nothing of the first school's files was touched", files, rootFiles().filterKeys { it in files })
        assertTrue(File(vault, "$folderB/hypothetical.json").isFile)

        graph.reconnect(a)
        assertEquals(own, graph.lists())
        graph.reconnect(b)
        assertEquals(listOf("b1"), graph.guesses())
    }

    @Test fun theSameSchoolWrittenDifferentlyKeepsItsLists() {
        assertEquals("intranet.tam.ch_bmz", schoolFolder("https://intranet.tam.ch/bmz"))
        connectedTo(a)
        val graph = start()
        graph.fill("a1")
        for (spelling in listOf("https://schulnetz-ag.ch/aksa", "https://Schulnetz-AG.ch/AKSA/", "https://www.schulnetz-ag.ch//aksa/index.php")) {
            assertTrue(sameSchool(spelling, a))
            assertEquals("the same name as in Kanti+ web", "schulnetz-ag.ch_aksa", schoolFolder(spelling))
            graph.reconnect(spelling)
            assertEquals(spelling, listOf("a1"), graph.guesses())
        }
    }

    @Test fun listsFromBeforeThisVersionBelongToTheSchoolThePhoneStillKnows() {
        File(vault, rootGuesses).apply { parentFile!!.mkdirs(); writeText("""{"version":1,"grades":[{"id":"old","courseId":"D","title":"t","mark":5,"weight":1}]}""") }
        // Disconnected, or its data deleted: the address is all that is left.
        prefs.edit().putString("schulnetz-base", a).commit()
        val graph = start()
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, b))
        assertEquals(emptyList<String>(), graph.guesses())
        graph.reconnect(a)
        assertEquals(listOf("old"), graph.guesses())
    }

    @Test fun withoutAnAccountNoRecordIsWrittenAndThePhoneStillKnows() {
        connectedTo(a)
        val graph = start()
        graph.fill("a1")
        graph.settleListOwner()
        assertNull("no record without a FaNotes account", recordedListSchool(vault))
        assertEquals(schoolFolder(a), prefs.getString(LIST_SCHOOL_PREF, null))
    }

    @Test fun aRecordThatArrivesAfterTheListsMovesTheOtherSchoolAway() {
        // A new phone: nothing remembered, lists there, no record yet.
        File(vault, rootGuesses).apply { parentFile!!.mkdirs(); writeText("""{"version":1,"grades":[{"id":"of-a","courseId":"D","title":"t","mark":5,"weight":1}]}""") }
        val graph = start()
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, b))
        record(a, 5)
        assertEquals(emptyList<String>(), graph.guesses())
        graph.fill("b1")
        assertTrue(File(vault, rootGuesses).readText().contains("of-a"))
        assertFalse(File(vault, rootGuesses).readText().contains("b1"))
        graph.reconnect(a)
        assertEquals(listOf("of-a"), graph.guesses())
    }

    @Test fun twoRecordsAndADamagedOneStillNameOneSchool() {
        record(a, 9)
        record(b, 5)
        assertEquals("the older one", schoolFolder(b), recordedListSchool(vault))
        File(vault, "$LIST_OWNER_DIR${schoolFolder(b)}.json").writeText("{\"vers")
        assertEquals(schoolFolder(a), recordedListSchool(vault))
        File(vault, "$LIST_OWNER_DIR${schoolFolder(a)}.json").delete()
        assertEquals("damaged, but its name says the school", schoolFolder(b), recordedListSchool(vault))
        File(vault, "$LIST_OWNER_DIR${schoolFolder(a)} (conflict).json").writeText("{\"since\":1}")
        assertEquals(schoolFolder(b), recordedListSchool(vault))
    }

    @Test fun whileTheFirstSyncRunsAnUnknownSchoolWritesOnlyItsOwnFolder() {
        connectedTo(b)
        assertEquals("$folderB/hypothetical.json", schoolListPath(prefs, vault, PRIMARY_SLOT, rootGuesses, unsettled = true))
        assertEquals(rootGuesses, schoolListPath(prefs, vault, PRIMARY_SLOT, rootGuesses, unsettled = false))
        record(b, 5)
        assertEquals("its own original may still be on its way", "$folderB/hypothetical.json", schoolListPath(prefs, vault, PRIMARY_SLOT, rootGuesses, unsettled = true))
        File(vault, rootGuesses).apply { parentFile!!.mkdirs(); writeText("{}") }
        assertEquals(rootGuesses, schoolListPath(prefs, vault, PRIMARY_SLOT, rootGuesses, unsettled = true))
        // Only the lists move: the connection's other files stay where the sync knows them.
        record(a, 1)
        assertEquals(CompanionGraph.LEASE_PATH, schoolListPath(prefs, vault, PRIMARY_SLOT, CompanionGraph.LEASE_PATH))
        assertEquals(CompanionGraph.DESK_PATH, schoolListPath(prefs, vault, PRIMARY_SLOT, CompanionGraph.DESK_PATH))
    }

    @Test fun aSecondConnectionKeepsItsListsWhileTheFirstComesAndGoes() {
        connectedTo(a)
        val registry = parseConnectionRegistry(prefs.getString(CompanionGraph.CONNECTIONS_PREF, null))!!
            .listed(SchoolConnection("bbbbbb02", SchoolProvider.SCHULNETZ, "Zweite", "https://www.schulnetz-ag.ch/nkab", "cbbbbbb02", "2026-12-01T20:00:00Z"))
            .copy(activeId = idA, together = false)
        prefs.edit().putString(CompanionGraph.CONNECTIONS_PREF, registry.toJson()).commit()
        val graph = start()
        graph.fill("a1")
        graph.sessionFor("cbbbbbb02").saveHypothetical(listOf(guess("second")))
        await { graph.removeConnection(idA, UnlinkHistory.KEEP) }
        assertEquals(listOf("second"), graph.guesses("cbbbbbb02"))
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, b))
        assertEquals(emptyList<String>(), graph.guesses())
        assertEquals(listOf("second"), graph.guesses("cbbbbbb02"))
    }

    @Test fun anEditFromAScreenOfTheOtherSchoolIsNotWrittenToThisOne() {
        connectedTo(a)
        val graph = start()
        graph.fill("a1")
        val seen = graph.schoolLists().view
        graph.first.setBaseUrl(b)
        graph.editHypothetical(seen) { it + guess("late") }
        assertEquals(emptyList<String>(), graph.guesses())
        graph.first.setBaseUrl(a)
        assertEquals(listOf("a1"), graph.guesses())
    }

    @Test fun theNotificationsReadTheHiddenLessonsOfTheSchoolThatIsThere() {
        connectedTo(a)
        val graph = start()
        graph.fill("a1")
        assertTrue(hiddenLessonsFile(app, PRIMARY_SLOT).readText().contains("a1"))
        graph.reconnect(b)
        assertFalse(hiddenLessonsFile(app, PRIMARY_SLOT).exists())
    }

    private fun grades(vararg ids: String) =
        """{"version":1,"grades":[${ids.joinToString(",") { """{"id":"$it","courseId":"D","title":"$it","mark":5,"weight":1}""" }}]}"""

    private fun write(path: String, text: String) = File(vault, path).apply { parentFile!!.mkdirs(); writeText(text) }

    private fun io() = ch.fasrv.fanotes.vault.DirectoryVault(vault.toPath())

    @Test fun theCopyAnAppStoppedBeforeRemovingIsNotMergedAgain() {
        connectedTo(a)
        record(a, 5)
        val copy = "${SCHOOL_LISTS_DIR}schulnetz-ag.ch_aksa/hypothetical.json"
        write(rootGuesses, grades("old"))
        write(copy, grades("new"))
        assertTrue(foldSchoolLists(io(), prefs, vault, unsettled = false))
        assertFalse(File(vault, copy).exists())
        // As if the app had stopped just before the removal, and the entry were deleted afterwards.
        write(copy, grades("new"))
        prefs.edit().putString("first-lists-merged:$copy", sha256Hex(grades("new").toByteArray())).commit()
        write(rootGuesses, grades("old"))
        foldSchoolLists(io(), prefs, vault, unsettled = false)
        assertFalse(File(vault, copy).exists())
        assertEquals("deleted entries do not come back", grades("old"), File(vault, rootGuesses).readText())
        // The same merge on two devices finds every entry once.
        write(copy, grades("old"))
        foldSchoolLists(io(), prefs, vault, unsettled = false)
        assertEquals(1, Regex("\"id\":\"old\"").findAll(File(vault, rootGuesses).readText()).count())
    }

    @Test fun aSignInThatIsStoredButNotLoadedRecordsNoSchool() {
        write(rootGuesses, grades("of-a"))
        val graph = start()
        graph.signInStore = object : SignInStore {
            override fun read(): String? = throw java.io.IOException("made up: the key store does not answer")
            override fun write(json: String?) = Unit
            override fun present() = true
        }
        connectedTo(b)
        graph.settleListOwner()
        graph.first.saveHypothetical(listOf(guess("b1")))
        assertNull("not a guest: nothing is remembered for good", prefs.getString(LIST_SCHOOL_PREF, null))
        assertFalse(File(vault, rootGuesses).readText().contains("b1"))
        assertTrue(File(vault, "$folderB/hypothetical.json").readText().contains("b1"))
    }

    /** The visible sign-in at [address] works, as typed in the settings. */
    private fun signInAt(graph: CompanionGraph, address: String) {
        serverSchool = address
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Unconfined)
        val screen = scope.launch { graph.loginRequests.collect { graph.finishVisibleLogin(ch.fasrv.fanotes.schulnetz.WebSession(address, "p", "1", "2")) } }
        try {
            await { graph.current().runVisibleLogin("test", address) }
        } finally {
            screen.cancel()
        }
    }

    private val moved = "https://www.schulnetz-ag.ch/nkab"

    // Addresses the server reads: under Robolectric the phone's own browser read would never end.
    private val before = "https://aaaa.schulnetz.ch"
    private val after = "https://bbbb.schulnetz.ch"

    @Test fun theSameSchoolAtANewAddressKeepsItsLists() {
        connectedTo(before)
        val graph = start()
        await { graph.boot() } // The sign-in asks which account it is made with.
        graph.fill("a1")
        signInAt(graph, after)
        assertEquals(before to after, graph.addressQuestion.value)
        assertEquals("not before the answer", nothing, graph.lists())
        graph.answerAddressQuestion(same = true)
        assertNull(graph.addressQuestion.value)
        assertEquals(listOf("a1"), graph.schoolLists().hypothetical.map { it.id })
        assertEquals(listOf("a1"), graph.guesses())
        // The file Kanti+ web reads it from.
        assertEquals("{\"version\":1,\"same\":\"aaaa.schulnetz.ch\"}", File(vault, "${LIST_ALIAS_DIR}bbbb.schulnetz.ch.json").readText())
        signInAt(graph, before)
        assertNull("back and forth is the same school", graph.addressQuestion.value)
        assertEquals(listOf("a1"), graph.guesses())
    }

    @Test fun anotherSchoolAtANewAddressHasItsOwnLists() {
        connectedTo(before)
        val graph = start()
        await { graph.boot() }
        graph.fill("a1")
        signInAt(graph, after)
        graph.answerAddressQuestion(same = false)
        assertNull(graph.addressQuestion.value)
        assertEquals(nothing, graph.lists())
        assertFalse(File(vault, LIST_ALIAS_DIR).exists())
        signInAt(graph, before)
        assertNull(graph.addressQuestion.value)
        assertEquals(listOf("a1"), graph.guesses())
    }

    @Test fun deletingTheDataKeepsTheSecondSchoolsListsAndItFindsThemAgain() {
        connectedTo(a)
        val graph = start()
        graph.fill("a1")
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, moved))
        val second = graph.connections.value.connections.single { it.slot != PRIMARY_SLOT }
        graph.sessionFor(second.slot).saveHypothetical(listOf(guess("second")))
        await { graph.deleteKantiData() }
        assertEquals(emptyList<String>(), graph.connections.value.connections.map { it.id })
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, a))
        assertEquals(listOf("a1"), graph.guesses())
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, moved))
        val again = graph.connections.value.connections.single { it.slot != PRIMARY_SLOT }
        assertEquals(listOf("second"), graph.guesses(again.slot))
        // Removed on its own, a further school still takes its lists with it, as before.
        await { graph.removeConnection(again.id, UnlinkHistory.NONE) }
        assertFalse(File(vault, slotVaultPath(again.slot, rootGuesses)).exists())
    }

    @Test fun aKeptSecondSchoolConnectedFirstHasItsListsToo() {
        connectedTo(a)
        val graph = start()
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, moved))
        graph.sessionFor(graph.connections.value.connections.single { it.slot != PRIMARY_SLOT }.slot).saveHypothetical(listOf(guess("second")))
        graph.fill("a1")
        await { graph.deleteKantiData() }
        graph.registerConnection(graph.beginConnection(SchoolProvider.SCHULNETZ, moved))
        assertEquals(listOf("second"), graph.schoolLists().hypothetical.map { it.id })
    }

    @Test fun aVeryLongAddressHasOneNameThatStaysTheSame() {
        // The 80th character is a separator: trimmed first and cut after, the name would not be its own name.
        val long = schoolFolder("https://intranet.tam.ch/${"a".repeat(63)}/b")
        assertEquals("intranet.tam.ch_${"a".repeat(63)}", long)
        assertEquals(long, schoolFolder(long))
        record("https://intranet.tam.ch/${"a".repeat(63)}/b", 5)
        assertEquals("the record is found, so none is written again", long, recordedListSchool(vault))
    }
}
