package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.schulnetz.*
import java.time.LocalDate
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A dialog or sheet that stays open while another school is chosen (a tapped notification does that) still edits the
 * school it was opened for. Both schools call the subject "D", so the screen stays as it is.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class SchoolFormsBoundTest {
    private val apps = OpenedApps()
    @org.junit.After fun release() = apps.release()
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val b = "bbbbbb02"
    private val slotB = SecondSchool.SLOT
    private val lesson = AgendaEvent("k-1", "2027-06-01T07:45:00", "2027-06-01T08:30:00", "Deutsch", "", "104", listOf("A. Lehrperson"), "D", "Deutsch", "", "0_stp", "", "Deutsch")

    private fun snapshot(mark: Double) = SchulnetzSnapshot(
        revision = 1, fetchedAt = "2026-12-15T08:31:00Z",
        grades = listOf(SchoolGrade("g$mark", "Deutsch", "D", "Deutsch", "Aufsatz", "2026-11-12", mark, 1.0, true, null, "")),
        events = listOf(lesson),
    )

    @Before fun install() {
        AppLanguage.install(app)
        AppLanguage.choose("en")
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
        slotFile(app, PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(snapshot(5.0).toNormalizedJson())
        SecondSchool.install(app, SecondSchool.registry.copy(together = false))
        slotFile(app, slotB, "schulnetz-snapshot.json").writeText(snapshot(4.0).toNormalizedJson())
    }

    private fun waitFor(what: String, condition: () -> Boolean) {
        val until = System.currentTimeMillis() + 30_000
        while (!condition()) {
            check(System.currentTimeMillis() < until) { "did not happen: $what" }
            shadowOf(Looper.getMainLooper()).idle()
            // Before there is content the test rule waits seconds for some to appear.
            if (composed) rule.waitForIdle()
            Thread.sleep(10)
        }
        if (composed) rule.waitForIdle()
    }

    private var composed = false

    private lateinit var graph: CompanionGraph

    private fun show(content: @Composable (CompanionModel) -> Unit): CompanionModel {
        graph = CompanionGraph(app)
        graph.commuteRequestsAllowed = false
        waitFor("the snapshot") { graph.snapshotReady.value }
        val model = apps.add(CompanionModel(graph))
        waitFor("the model") { model.schoolReady && !model.loading }
        model.focusCourseId = "D"
        rule.setContent { CompanionTheme(themeId = "system", systemDark = false) { content(model) } }
        composed = true
        rule.waitForIdle()
        return model
    }

    private fun CompanionModel.written() {
        var done = false
        perform(onSuccess = { done = true }, action = {})
        waitFor("the writes") { done }
    }

    private fun reach(matcher: SemanticsMatcher) = rule.onNode(hasScrollToNodeAction()).performScrollToNode(matcher)

    /*
     * A dialog with a text field never counts as idle for the test clock here, with or without a switch: from the
     * moment one opens the frames are driven by hand.
     */
    private fun frames() = repeat(30) {
        rule.mainClock.advanceTimeByFrame()
        shadowOf(Looper.getMainLooper()).idle()
        Thread.sleep(2)
    }

    private fun type(label: Int, text: String) {
        rule.onNode(hasSetTextAction() and hasText(t(label))).performTextInput(text)
        frames()
    }

    private fun press(text: Int) {
        rule.onNode(hasText(t(text)) and hasClickAction() and hasAnyAncestor(isDialog())).performSemanticsAction(SemanticsActions.OnClick)
        frames()
    }

    /** The "New" button of a row of the course page; its dialog opens. */
    private fun add(row: Int) {
        val button = hasContentDescription(t(R.string.grades_course_head, t(row), t(R.string.grades_add_short)))
        reach(button)
        rule.mainClock.autoAdvance = false
        rule.onNode(button).performSemanticsAction(SemanticsActions.OnClick)
        frames()
    }

    private fun switchAway(model: CompanionModel) {
        model.showConnection(b)
        frames()
        assertEquals(b, model.connections.active?.id)
    }

    /** [written] without waiting for the screen to come to rest. */
    private fun savedBehindTheDialog(model: CompanionModel) {
        var done = false
        model.perform(onSuccess = { done = true }, action = {})
        val until = System.currentTimeMillis() + 30_000
        while (!done) {
            check(System.currentTimeMillis() < until) { "did not happen: the writes" }
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(10)
        }
    }

    @Test fun theWhatIfDialogKeepsItsSchool() {
        val model = show { CourseScreen(it) }
        add(R.string.what_if)
        type(R.string.mark_1_to_6, "4")
        switchAway(model)
        press(R.string.add)
        savedBehindTheDialog(model)
        assertEquals(listOf(4.0), graph.sessionFor(PRIMARY_SLOT).hypothetical().map { it.mark })
        assertEquals(emptyList<HypotheticalGrade>(), graph.sessionFor(slotB).hypothetical())
    }

    @Test fun theOwnGradeDialogKeepsItsSchool() {
        val model = show { CourseScreen(it) }
        add(R.string.your_marks)
        type(R.string.mark_1_to_6, "5")
        switchAway(model)
        press(R.string.save)
        savedBehindTheDialog(model)
        assertEquals(listOf(5.0), graph.sessionFor(PRIMARY_SLOT).gradeBook().own.map { it.mark })
        assertEquals(emptyList<Any>(), graph.sessionFor(slotB).gradeBook().own)
    }

    @Test fun theSubjectColourDialogKeepsItsSchool() {
        val model = show { CourseScreen(it) }
        rule.onNodeWithContentDescription(t(R.string.subject_options)).performClick()
        rule.waitForIdle()
        rule.mainClock.autoAdvance = false
        frames()
        rule.onNodeWithText(t(R.string.subject_name_color)).performSemanticsAction(SemanticsActions.OnClick)
        frames()
        switchAway(model)
        press(R.string.save)
        savedBehindTheDialog(model)
        assertEquals(false, graph.sessionFor(PRIMARY_SLOT).subjectColors().isEmpty())
        assertEquals(emptyMap<String, String>(), graph.sessionFor(slotB).subjectColors())
    }

    private fun entry() = AgendaEntry("k-1", "Deutsch", AgendaKind.Lesson, LocalDate.parse("2027-06-01"), "07:45", "08:30", school = lesson)

    @Test fun theLessonSheetHidesInItsSchool() {
        val model = show { AgendaDetails(it, entry()) {} }
        switchAway(model)
        rule.onNodeWithText(t(R.string.hide_this_weekly_lesson)).performScrollTo().performClick()
        model.written()
        assertEquals(1, graph.sessionFor(PRIMARY_SLOT).hiddenLessons().size)
        assertEquals(emptyList<HiddenLesson>(), graph.sessionFor(slotB).hiddenLessons())
    }

    @Test fun theLessonSheetPlansTheAbsenceInItsSchool() {
        val model = show { AgendaDetails(it, entry()) {} }
        switchAway(model)
        rule.onNodeWithText(t(R.string.planned_absence_mark)).performScrollTo().performClick()
        model.written()
        assertEquals(listOf("k-1"), graph.sessionFor(PRIMARY_SLOT).plannedAbsences().map { it.lessonId })
        assertEquals(emptyList<PlannedAbsence>(), graph.sessionFor(slotB).plannedAbsences())
    }
}
