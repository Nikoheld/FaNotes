package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.os.Looper
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.assertEquals
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/**
 * An edit of a school's lists belongs to the school (or both together) the user saw while making it, whatever is shown
 * when it is written. Two invented schools, the real graph and model.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class SchoolListsBoundTest {
    private val apps = OpenedApps()
    @org.junit.After fun release() = apps.release()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val a = "aaaaaa01"
    private val b = "bbbbbb02"
    private val lessonA = AgendaEvent("k-1", "2026-12-15T07:45:00", "2026-12-15T08:30:00", "Deutsch", "", "104", listOf("A. Lehrperson"), "D", "Deutsch", "", "0_stp", "", "Deutsch")
    private val first = SchulnetzSnapshot(
        revision = 1, fetchedAt = "2026-12-15T08:31:00Z",
        grades = listOf(SchoolGrade("k1", "Deutsch", "D", "Deutsch", "Aufsatz", "2026-11-12", 5.0, 1.0, true, null, "")),
        events = listOf(lessonA),
    )

    @Before fun install() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        slotFile(app, PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(first.toNormalizedJson())
        SecondSchool.install(app, SecondSchool.registry.copy(together = false))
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

    private fun idle() = repeat(20) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(10) }

    private lateinit var graph: CompanionGraph

    private fun guess(id: String, course: String) = HypotheticalGrade(id, course, "Test $id", 4.5, 1.0)
    private fun own(id: String, course: String) = OwnGrade(id, course, "Own $id", 5.0, 1.0, "2026-12-01")
    private fun rule(id: String, event: String) = HiddenLesson(id, "series", event, "", "Fach $id", 2, "07:45")
    private fun planned(id: String, lesson: String) = PlannedAbsence(id, "2026-12-22", "07:45", "08:30", "Fach $id", lesson, 1L)

    /** Each school's lists hold one entry of its own. */
    private fun model(shown: String = a): CompanionModel {
        graph = CompanionGraph(app)
        graph.commuteRequestsAllowed = false
        waitFor("the snapshot") { graph.snapshotReady.value }
        session(a).saveHypothetical(listOf(guess("a1", "D")))
        session(b).saveHypothetical(listOf(guess("b1", "tbz:D")))
        session(a).saveGradeBook(GradeBook(own = listOf(own("oa", "D"))))
        session(b).saveGradeBook(GradeBook(own = listOf(own("ob", "tbz:D"))))
        session(a).saveHiddenLessons(listOf(rule("ra", "k-9")))
        session(b).saveHiddenLessons(listOf(rule("rb", "tam-tbz-9")))
        session(a).savePlannedAbsences(listOf(planned("pa", "k-9")))
        session(b).savePlannedAbsences(listOf(planned("pb", "tam-tbz-9")))
        if (shown != a) graph.activateConnection(shown)
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { model.schoolReady && !model.loading && model.hypothetical.isNotEmpty() }
        return model
    }

    private fun session(id: String) = graph.sessionById(id)!!
    private val slotB = SecondSchool.SLOT
    private fun guesses(slot: String) = graph.sessionFor(slot).hypothetical().map { it.id to it.courseId }
    private fun titles(slot: String) = graph.sessionFor(slot).hypothetical().map { it.title }

    /** Keeps every later write waiting until it is completed. */
    private fun CompanionModel.hold(): CompletableDeferred<Unit> {
        val gate = CompletableDeferred<Unit>()
        perform(action = { gate.await() })
        return gate
    }

    /** Waits for every write asked for so far. */
    private fun CompanionModel.written() {
        var done = false
        perform(onSuccess = { done = true }, action = {})
        waitFor("the writes") { done }
        idle()
    }

    @Test fun anEditStillWaitingStaysWithTheSchoolItWasMadeIn() {
        val model = model()
        val gate = model.hold()
        model.addHypothetical("D", "new", 4.0, 1.0)
        model.showConnection(b)
        gate.complete(Unit)
        model.written()
        assertEquals(listOf("Test a1", "new"), titles(PRIMARY_SLOT))
        assertEquals(listOf("b1" to "tbz:D"), guesses(slotB))
    }

    @Test fun anEditRightAfterASwitchStartsFromTheNewSchool() {
        val model = model()
        model.showConnection(b)
        // Nothing of the school just left is on screen, whether or not the reload has run.
        assertEquals(listOf("b1"), model.hypothetical.map { it.id })
        assertEquals(listOf("ob"), model.gradeBook.own.map { it.id })
        assertEquals(listOf("rb"), model.hidden.map { it.id })
        assertEquals(listOf("pb"), model.plannedAbsences.map { it.id })
        model.addHypothetical("tbz:D", "new", 4.0, 1.0)
        model.written()
        assertEquals(listOf("Test a1"), titles(PRIMARY_SLOT))
        assertEquals(listOf("Test b1", "new"), titles(slotB))
    }

    @Test fun switchingToBothTogetherLosesNothing() {
        val model = model()
        model.showAllConnections()
        model.addHypothetical("tbz:D", "new", 4.0, 1.0)
        model.written()
        assertEquals(listOf("Test a1"), titles(PRIMARY_SLOT))
        assertEquals(listOf("Test b1", "new"), titles(slotB))
    }

    @Test fun switchingFromBothTogetherToOneCopiesNothing() {
        val model = model()
        model.showAllConnections()
        model.written()
        model.showConnection(a)
        model.addHypothetical("D", "new", 4.0, 1.0)
        model.written()
        assertEquals(listOf("Test a1", "new"), titles(PRIMARY_SLOT))
        assertEquals(listOf("Test b1"), titles(slotB))
    }

    @Test fun anEditMadeInBothTogetherAndStillWaitingKeepsItsSchool() {
        val model = model()
        model.showAllConnections()
        model.written()
        val gate = model.hold()
        model.addHypothetical("tbz:D", "new", 4.0, 1.0)
        model.showConnection(a)
        gate.complete(Unit)
        model.written()
        assertEquals(listOf("a1" to "D"), guesses(PRIMARY_SLOT))
        assertEquals(listOf("Test b1", "new"), titles(slotB))
    }

    @Test fun ownGradesHiddenLessonsAbsencesAndColoursStayWithTheirSchool() {
        val model = model()
        val gate = model.hold()
        model.saveOwnGrade(own("new", "D"))
        model.hideLesson(lessonA, true)
        model.togglePlannedAbsence(lessonA)
        model.paintSubject("Deutsch", "#112233")
        model.showConnection(b)
        gate.complete(Unit)
        model.written()
        assertEquals(listOf("oa", "new"), session(a).gradeBook().own.map { it.id })
        assertEquals(listOf("ob"), session(b).gradeBook().own.map { it.id })
        assertEquals(2, session(a).hiddenLessons().size)
        assertEquals(listOf("rb"), session(b).hiddenLessons().map { it.id })
        assertEquals(listOf("k-9", "k-1"), session(a).plannedAbsences().map { it.lessonId })
        assertEquals(listOf("pb"), session(b).plannedAbsences().map { it.id })
        assertFalse(session(a).subjectColors().isEmpty())
        assertEquals(emptyMap<String, String>(), session(b).subjectColors())
    }

    @Test fun whatASyncBroughtSurvivesTheNextEdit() {
        val model = model()
        // Another device's entries arrive in the files; the screen has not read them again.
        session(a).saveHypothetical(session(a).hypothetical() + guess("s1", "D"))
        session(a).saveGradeBook(GradeBook(own = listOf(own("oa", "D"), own("so", "D"))))
        session(a).saveHiddenLessons(session(a).hiddenLessons() + rule("sr", "k-7"))
        session(a).savePlannedAbsences(session(a).plannedAbsences() + planned("sp", "k-7"))
        model.addHypothetical("D", "new", 4.0, 1.0)
        model.removeHypothetical("a1")
        model.deleteOwnGrade("oa")
        model.restoreLesson("ra")
        model.removePlannedAbsence("pa")
        model.written()
        assertEquals(listOf("Test s1", "new"), titles(PRIMARY_SLOT))
        assertEquals(listOf("so"), session(a).gradeBook().own.map { it.id })
        assertEquals(listOf("sr"), session(a).hiddenLessons().map { it.id })
        assertEquals(listOf("sp"), session(a).plannedAbsences().map { it.id })
    }

    @Test fun whatASyncBroughtSurvivesTheNextEditWithBothSchoolsShown() {
        val model = model()
        model.showAllConnections()
        model.written()
        session(b).saveHypothetical(session(b).hypothetical() + guess("s1", "tbz:D"))
        model.addHypothetical("D", "new", 4.0, 1.0)
        model.written()
        assertEquals(listOf("Test a1", "new"), titles(PRIMARY_SLOT))
        assertEquals(listOf("Test b1", "Test s1"), titles(slotB))
    }

    private fun remove(model: CompanionModel, id: String) {
        model.removeConnection(id, UnlinkHistory.NONE)
        waitFor("the removal") { !model.busy && graph.connections.value.byId(id) == null }
    }

    private val listsOfB get() = listOf(CompanionGraph.HYPOTHETICAL_PATH, CompanionGraph.GRADE_BOOK_PATH, CompanionGraph.COLORS_PATH, CompanionGraph.HIDDEN_PATH, CompanionGraph.PLANNED_PATH)
        .map { slotVaultPath(slotB, it) }

    @Test fun anEditWaitingForARemovedSchoolGoesNowhere() {
        val model = model(shown = b)
        val gate = model.hold()
        model.addHypothetical("tbz:D", "new", 4.0, 1.0)
        model.saveOwnGrade(own("new", "tbz:D"))
        model.paintSubject("Deutsch", "#112233")
        remove(model, b)
        gate.complete(Unit)
        model.written()
        assertEquals("nothing is made again", emptyList<String>(), listsOfB.filter { graph.vault.exists(it) })
        assertEquals(listOf("a1" to "D"), guesses(PRIMARY_SLOT))
        assertEquals(listOf("oa"), session(a).gradeBook().own.map { it.id })
        assertEquals(emptyMap<String, String>(), session(a).subjectColors())
    }

    @Test fun anEditWaitingForARemovedSchoolGoesNowhereWithBothShown() {
        val model = model()
        model.showAllConnections()
        model.written()
        val gate = model.hold()
        model.addHypothetical("tbz:D", "new", 4.0, 1.0)
        model.saveOwnGrade(own("mine", "D"))
        remove(model, b)
        gate.complete(Unit)
        model.written()
        assertEquals("nothing is made again", emptyList<String>(), listsOfB.filter { graph.vault.exists(it) })
        assertEquals(listOf("a1" to "D"), guesses(PRIMARY_SLOT))
        // The other school's edit of the same moment still counts.
        assertEquals(listOf("oa", "mine"), session(a).gradeBook().own.map { it.id })
    }

    /** A made-up server that knows guest identities and nothing else. */
    private fun guestsOnly() = SchulnetzClient(okhttp3.OkHttpClient.Builder().addInterceptor { chain ->
        val request = chain.request()
        val text = if (request.method == "POST" && request.url.encodedPath.endsWith("/guest")) """{"accountId":"${"f".repeat(32)}","token":"${"g".repeat(43)}"}""" else "{}"
        okhttp3.Response.Builder().request(request).protocol(okhttp3.Protocol.HTTP_1_1).code(200).message("x")
            .body(text.toResponseBody("application/json".toMediaType())).build()
    }.build()).apply { onMainThread = { false } }

    /** "Delete my Kanti+ data" forgets the school: what is switched or taken back afterwards is still stored. */
    @Test fun anEditAfterDeletingTheDataIsStored() {
        SecondSchool.install(app, SecondSchool.registry.copy(together = false, connections = SecondSchool.registry.connections.take(1)))
        graph = CompanionGraph(app, guestsOnly())
        graph.commuteRequestsAllowed = false
        waitFor("the snapshot") { graph.snapshotReady.value }
        graph.sessionFor(PRIMARY_SLOT).saveHiddenLessons(listOf(rule("ra", "k-9")))
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { model.schoolReady && !model.loading && model.hidden.isNotEmpty() }
        model.deleteKantiData()
        waitFor("the delete") { !model.busy && graph.connections.value.connections.isEmpty() }
        idle()
        model.toggleSetting("guessGrades")
        model.restoreLesson("ra")
        model.written()
        assertTrue("the switch shows on", model.settings.guessGrades)
        // What a sign-in sends along, so new marks stay hidden.
        assertTrue("and is stored", graph.sessionFor(PRIMARY_SLOT).notifySettings().guessGrades)
        assertEquals(emptyList<String>(), graph.sessionFor(PRIMARY_SLOT).hiddenLessons().map { it.id })
    }

    @Test fun theListsFollowASwitchMadeElsewhere() {
        val model = model()
        graph.activateConnection(b)
        waitFor("the lists of the second school") { model.hypothetical.map { it.id } == listOf("b1") }
        model.toggleSetting("guessGrades")
        assertEquals(true, session(b).notifySettings().guessGrades)
        assertEquals(false, session(a).notifySettings().guessGrades)
    }
}
