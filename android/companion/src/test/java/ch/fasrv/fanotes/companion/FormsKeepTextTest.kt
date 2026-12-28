package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.saveable.LocalSaveableStateRegistry
import androidx.compose.runtime.saveable.SaveableStateRegistry
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasAnyAncestor
import androidx.compose.ui.test.hasAnyDescendant
import androidx.compose.ui.test.hasClickAction
import androidx.compose.ui.test.hasContentDescription
import androidx.compose.ui.test.hasScrollToNodeAction
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.performScrollToNode
import androidx.compose.ui.test.performSemanticsAction
import ch.fasrv.fanotes.schulnetz.SchoolGrade
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.courseSummaries
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.StateRestorationTester
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.performTextReplacement
import androidx.compose.ui.test.performTouchInput
import androidx.compose.ui.test.swipeDown
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.schulnetz.NotifyLink
import java.io.File
import java.time.LocalDate
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowDialog

/**
 * Nothing typed in a task, event, route or grade dialog is thrown away without a question, and a due task that the
 * calendar shows as the event `hw:<task id>` is changed as a task. The real screens, synthetic data only.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class FormsKeepTextTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val app = ApplicationProvider.getApplicationContext<Application>()
    private val apps = OpenedApps()
    private lateinit var fixture: ReaderFixture
    private val stamp = "2026-12-01T10:00:00.000Z"
    private val day = "2026-12-20"
    private var closed = false

    @Before fun setUp() {
        AppLanguage.install(app); AppLanguage.choose("en"); fixture = ReaderFixture(app)
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    @After fun release() = apps.release()

    private fun task(id: String = "t1", title: String = "Read chapter 3") =
        HomeworkTask(id, title, subject = "Biology", dueDate = day, createdAt = stamp, updatedAt = stamp)

    private fun event(id: String = "e1", title: String = "Study group") =
        CalendarEvent(id, "school", title, "${day}T10:00", "${day}T11:00", allDay = false, location = "Room 1", notes = "Bring the atlas")

    private fun arrives(vararg tasks: HomeworkTask) = fixture.writeBytes("Hausaufgaben.md", serializeHomeworkMarkdown(HomeworkDocument(tasks.toList())).toByteArray())
    private fun arrives(vararg events: CalendarEvent) = fixture.writeBytes("Kalender.md", serializeCalendarMarkdown(emptyCalendar().copy(events = events.toList())).toByteArray())

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun until(done: () -> Boolean): Boolean {
        val start = System.currentTimeMillis()
        while (System.currentTimeMillis() - start < 10_000) {
            idle(); rule.waitForIdle()
            if (done()) return true
            Thread.sleep(10)
        }
        return false
    }

    private fun settle() = repeat(20) { idle(); rule.waitForIdle(); Thread.sleep(10) }

    private fun model(): CompanionModel {
        val model = apps.add(fixture.model())
        model.graph.mensaStoreOverride = MensaStore(File(app.filesDir, "mensa.json"), fetch = { null })
        val start = System.currentTimeMillis()
        while (model.loading && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(10) }
        idle()
        return model
    }

    private fun content(content: @Composable () -> Unit): @Composable () -> Unit = { CompanionTheme(themeId = "system", systemDark = false) { content() } }

    private fun show(content: @Composable () -> Unit) { rule.setContent(content(content)); settle() }

    private fun shown(text: String) = rule.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty()
    private fun typedShown(text: String) = rule.onAllNodes(hasSetTextAction() and hasText(text)).fetchSemanticsNodes().isNotEmpty()

    /** The question is up: only it has a button that says Discard. */
    private fun asked() = shown(t(R.string.discard))

    private fun type(field: String, typed: String) {
        rule.onNode(hasSetTextAction() and hasText(field, substring = false)).performScrollTo().performTextReplacement(typed)
        settle()
    }

    private fun tap(text: String) { rule.onNodeWithText(text).performClick(); settle() }
    private fun close() { rule.onNodeWithContentDescription(t(R.string.close)).performClick(); settle() }

    private fun topDialog() = ShadowDialog.getShownDialogs().last { it.isShowing }

    /** The system's Back, at the window on top. */
    private fun back() { rule.runOnUiThread { @Suppress("DEPRECATION") topDialog().onBackPressed() }; settle() }

    private fun keptOnScreen(typed: String) {
        assertTrue("the typed text is gone", typedShown(typed))
        rule.onNode(hasSetTextAction() and hasText(typed)).assertIsDisplayed()
    }

    // ── A: the event form asks, like the task form ──────────────────────────────

    private fun newEvent() {
        closed = false
        val model = model()
        model.day = LocalDate.parse(day)
        var open by mutableStateOf(true)
        show { if (open) EventForm(model) { open = false; closed = true } }
        type(t(R.string.event_title), "Museum visit")
    }

    private fun asksThenKeeps(leave: () -> Unit) {
        leave()
        assertTrue("closed without a question", !closed && asked())
        tap(t(R.string.cancel))
        assertTrue(!closed && !asked())
        keptOnScreen("Museum visit")
        leave()
        tap(t(R.string.discard))
        assertTrue("Discard did not close", closed)
    }

    @Test fun eventBackAsks() { newEvent(); asksThenKeeps(::back) }

    @Test fun eventCloseButtonAsks() { newEvent(); asksThenKeeps(::close) }

    @Test fun eventSwipeDownAsks() {
        newEvent()
        asksThenKeeps {
            rule.onNodeWithText(t(R.string.new_event)).performTouchInput { swipeDown(startY = top, endY = top + 2400f, durationMillis = 150) }
            settle()
        }
    }

    @Test fun anUnchangedNewEventClosesAtOnce() {
        val model = model()
        show { if (!closed) EventForm(model) { closed = true } }
        close()
        assertTrue(closed)
    }

    @Test fun anUnchangedExistingEventClosesAtOnce() {
        arrives(event())
        val model = model()
        val opened = model.graph.calendar().events.single()
        show { if (!closed) EventForm(model, opened) { closed = true } }
        back()
        assertTrue(closed)
    }

    @Test fun anEventChangedAndChangedBackClosesAtOnce() {
        arrives(event())
        val model = model()
        val opened = model.graph.calendar().events.single()
        show { if (!closed) EventForm(model, opened) { closed = true } }
        type("Study group", "Study group 2")
        type("Study group 2", "Study group")
        close()
        assertTrue(closed)
    }

    // ── A: the task form ───────────────────────────────────────────────────────

    @Test fun aTaskKeptAfterBackStaysOnScreen() {
        val model = model()
        var open by mutableStateOf(true)
        show { if (open) TaskForm(model) { open = false; closed = true } }
        type(t(R.string.what_needs_doing), "Museum visit")
        asksThenKeeps(::back)
    }

    /** What was typed is measured against what the form showed, not against a newer version of the task handed in later. */
    @Test fun changedComparesWithWhatTheTaskFormShowed() {
        arrives(task())
        val model = model()
        var shownTask by mutableStateOf(model.graph.homework().tasks.single())
        show { if (!closed) TaskForm(model, shownTask) { closed = true } }
        shownTask = shownTask.copy(title = "Read chapter 9")
        settle()
        close()
        assertTrue("asked although nothing was typed", closed)
    }

    /** Holds the lock every planner write needs, so the save stays running until [release] is called. */
    private fun holdSaves(model: CompanionModel): () -> Unit {
        val held = CountDownLatch(1)
        val release = CountDownLatch(1)
        val holder = thread { synchronized(model.graph.plannerLock) { held.countDown(); release.await(20, TimeUnit.SECONDS) } }
        held.await(5, TimeUnit.SECONDS)
        return { release.countDown(); holder.join(5_000) }
    }

    private fun closingWhileSavingKeepsTheText(model: CompanionModel, typed: String, save: Int, gone: () -> Unit, error: Int) {
        val release = holdSaves(model)
        try {
            tap(t(save))
            back()
            close()
            assertTrue("a question to discard what is being saved", !asked())
            assertTrue("closed while saving", !closed)
            gone()
        } finally { release() }
        assertTrue("no error shown", until { shown(t(error)) })
        keptOnScreen(typed)
    }

    @Test fun closingWhileATaskIsSavingKeepsTheTextWhenTheSaveFails() {
        arrives(task())
        val model = model()
        val opened = model.graph.homework().tasks.single()
        show { if (!closed) TaskForm(model, opened) { closed = true } }
        type("Read chapter 3", "Read chapter 4")
        closingWhileSavingKeepsTheText(model, "Read chapter 4", R.string.save_task, { arrives(task("other", "Other")) }, R.string.task_deleted_elsewhere)
    }

    @Test fun closingWhileAnEventIsSavingKeepsTheTextWhenTheSaveFails() {
        arrives(event())
        val model = model()
        val opened = model.graph.calendar().events.single()
        show { if (!closed) EventForm(model, opened) { closed = true } }
        type("Study group", "Study group 2")
        closingWhileSavingKeepsTheText(model, "Study group 2", R.string.save_event, { arrives(event("other", "Other")) }, R.string.event_deleted_elsewhere)
    }

    @Test fun aSecondTapOnSaveMakesNoSecondEntry() {
        val model = model()
        model.day = LocalDate.parse(day)
        show { if (!closed) EventForm(model) { closed = true } }
        type(t(R.string.event_title), "Museum visit")
        val release = holdSaves(model)
        try {
            rule.onNodeWithText(t(R.string.save_event)).performClick()
            rule.onNode(hasText(t(R.string.save_event)) or hasText(t(R.string.saving))).performClick()
            settle()
        } finally { release() }
        assertTrue(until { closed })
        settle()
        assertEquals(1, model.graph.calendar().events.size)
    }

    // ── A: the form stays where the user left it ────────────────────────────────

    private var rootModel: CompanionModel? = null

    private fun root(model: CompanionModel): StateRestorationTester {
        rootModel = model
        val tester = StateRestorationTester(rule)
        tester.setContent(content { CompanionRoot(rootModel!!) })
        settle()
        return tester
    }

    /** As after a rotation, or with a new model as after the app was killed in the background. */
    private fun recreate(tester: StateRestorationTester, killed: Boolean) {
        if (killed) rootModel = model()
        tester.emulateSavedInstanceStateRestore()
        settle()
    }

    private fun openTaskFromTheList(): Pair<CompanionModel, StateRestorationTester> {
        arrives(task())
        val model = model()
        model.selectNav("tasks")
        val tester = root(model)
        tap("Read chapter 3")
        type("Read chapter 3", "Read chapter 4")
        return model to tester
    }

    private fun openEventFromTheCalendar(): Pair<CompanionModel, StateRestorationTester> {
        arrives(event())
        val model = model()
        model.selectNav("planner")
        model.day = LocalDate.parse(day); model.planWeek = false
        val tester = root(model)
        // The agenda row reads out as one sentence; its title is only in the unmerged tree.
        rule.onNode(hasText("Study group"), useUnmergedTree = true).performClick()
        settle()
        tap(t(R.string.edit_event))
        type("Study group", "Study group 2")
        return model to tester
    }

    private fun survives(killed: Boolean) {
        val (_, tester) = openTaskFromTheList()
        recreate(tester, killed)
        keptOnScreen("Read chapter 4")
    }

    @Test fun anOpenTaskSurvivesARotation() = survives(killed = false)

    @Test fun anOpenTaskSurvivesTheAppBeingKilled() = survives(killed = true)

    @Test fun anOpenEventSurvivesARotation() {
        val (_, tester) = openEventFromTheCalendar()
        recreate(tester, killed = false)
        keptOnScreen("Study group 2")
    }

    /** "Opened" survives too: after a rotation, Save still writes only what was typed, and Back still asks. */
    @Test fun whatTheFormShowedWhenItOpenedSurvivesARotation() {
        val (model, tester) = openEventFromTheCalendar()
        recreate(tester, killed = false)
        arrives(event().copy(location = "Room 7", extra = mapOf("color" to "\"red\"")))
        back()
        assertTrue("no question after a rotation", asked())
        tap(t(R.string.cancel))
        tap(t(R.string.save_event))
        assertTrue(until { !shown(t(R.string.save_event)) })
        val stored = model.graph.calendar().events.single()
        assertEquals("Study group 2", stored.title)
        assertEquals("Room 7", stored.location)
        assertEquals("Bring the atlas", stored.notes)
    }

    @Test fun aNotificationLinkDoesNotCloseAnOpenTask() {
        val (model, _) = openTaskFromTheList()
        rule.runOnUiThread { model.applyNotify(NotifyLink("home")) }
        settle()
        assertEquals(Destination.Today, model.route.destination)
        keptOnScreen("Read chapter 4")
    }

    @Test fun aTabChangeDoesNotCloseAnOpenEvent() {
        val (model, _) = openEventFromTheCalendar()
        rule.runOnUiThread { model.selectNav("school") }
        settle()
        keptOnScreen("Study group 2")
    }

    @Test fun aDeletionOnAnotherDeviceDoesNotCloseTheOpenTask() {
        val (model, _) = openTaskFromTheList()
        arrives(task("other", "Other"))
        rule.runOnUiThread { model.reload() }
        assertTrue(until { model.tasks.singleOrNull()?.id == "other" })
        keptOnScreen("Read chapter 4")
    }

    // ── B: a due task in the calendar ───────────────────────────────────────────

    /** The event the desktop makes of a due task, with fields the form does not show. */
    private fun taskEvent(title: String = "Read chapter 3", taskId: String = "t1") =
        event("hw:$taskId", title).copy(notePath = "Hausaufgaben.md", recurrence = "weekly", recurrenceUntil = "2027-01-31", extra = mapOf("color" to "\"red\""))

    private fun searchFor(needle: String) {
        val model = model()
        show { CompanionSearchScreen(model) }
        rule.onNode(hasSetTextAction()).performTextInput(needle)
        settle()
    }

    @Test fun searchShowsADueTaskOnce() {
        arrives(task())
        arrives(taskEvent())
        searchFor("chapter")
        assertEquals(1, rule.onAllNodes(hasText("Read chapter 3")).fetchSemanticsNodes().size)
        assertTrue("the event of the task is offered as an event", !shown(t(R.string.calendar)))
    }

    @Test fun searchStillShowsTheEventOfADeletedTask() {
        arrives(task("other", "Other"))
        arrives(taskEvent())
        searchFor("chapter")
        assertTrue(shown(t(R.string.calendar)) && shown("Read chapter 3"))
    }

    private fun eventForm(model: CompanionModel, id: String) {
        closed = false
        val opened = model.graph.calendar().events.single { it.id == id }
        show { if (!closed) EventForm(model, opened) { closed = true } }
    }

    private fun saveEventForm() {
        tap(t(R.string.save_event))
        assertTrue("not saved", until { closed })
    }

    /** What the desktop does at its next save of the task list. */
    private fun afterTheNextTaskSave(model: CompanionModel) = ch.fasrv.fanotes.desk.applyHomeworkToCalendar(model.graph.calendar(), model.graph.homework()).events

    @Test fun theEventOfADeletedTaskIsSavedAsAnOrdinaryEventWithEveryField() {
        arrives(task("other", "Other"))
        arrives(taskEvent())
        val model = model()
        eventForm(model, "hw:t1")
        type("Read chapter 3", "Read chapter 4")
        saveEventForm()
        val stored = model.graph.calendar().events.single()
        assertTrue("still ${stored.id}", !stored.id.startsWith("hw:"))
        assertEquals(taskEvent("Read chapter 4").copy(id = stored.id), stored)
        assertTrue("the next task save removes it", afterTheNextTaskSave(model).any { it.id == stored.id })
    }

    @Test fun savingItUnchangedKeepsItTooAndDropsTheDoneMark() {
        arrives(task("other", "Other"))
        arrives(taskEvent("✓ Read chapter 3"))
        val model = model()
        eventForm(model, "hw:t1")
        saveEventForm()
        val stored = model.graph.calendar().events.single()
        assertTrue("still ${stored.id}", !stored.id.startsWith("hw:"))
        assertEquals("Read chapter 3", stored.title)
    }

    /** The desktop removed the event with its task while the form was open: the second Save adds it again. */
    @Test fun anEventRemovedWithItsTaskComesBackAsAnOrdinaryEvent() {
        arrives(task("other", "Other"))
        arrives(taskEvent())
        val model = model()
        eventForm(model, "hw:t1")
        type("Read chapter 3", "Read chapter 4")
        arrives(event("e9", "Other event"))
        tap(t(R.string.save_event))
        assertTrue(until { shown(t(R.string.event_deleted_elsewhere)) })
        saveEventForm()
        val stored = model.graph.calendar().events.single { it.title == "Read chapter 4" }
        assertTrue("still ${stored.id}", !stored.id.startsWith("hw:"))
    }

    /** The task is back (the deletion was undone elsewhere): the change goes to the task, by its id. */
    @Test fun aChangeToTheEventOfAnExistingTaskChangesTheTask() {
        arrives(task("other", "Other"))
        arrives(taskEvent())
        val model = model()
        eventForm(model, "hw:t1")
        arrives(task().copy(notes = "Pages 40 to 52"))
        type("Read chapter 3", "Read chapter 4")
        saveEventForm()
        val changed = model.graph.homework().tasks.single()
        assertEquals("Read chapter 4", changed.title)
        assertEquals("Pages 40 to 52", changed.notes)
        assertEquals("Biology", changed.subject)
        assertEquals(day, changed.dueDate)
        assertEquals("Read chapter 4", afterTheNextTaskSave(model).single { it.id == "hw:t1" }.title)
    }

    @Test fun aSecondTapOnTheEventOfADeletedTaskMakesOneEvent() {
        arrives(task("other", "Other"))
        arrives(taskEvent())
        val model = model()
        eventForm(model, "hw:t1")
        val release = holdSaves(model)
        try {
            rule.onNodeWithText(t(R.string.save_event)).performClick()
            rule.onNode(hasText(t(R.string.save_event)) or hasText(t(R.string.saving))).performClick()
            settle()
        } finally { release() }
        assertTrue(until { closed })
        settle()
        assertEquals(1, model.graph.calendar().events.size)
    }

    // ── A: other places with more than one typed field ──────────────────────────

    private fun routeEditor(): CompanionModel {
        val model = model()
        show { CompanionRoot(model) }
        rule.runOnUiThread { model.editCommuteRoute(null) }
        settle()
        return model
    }

    private fun systemBack() { rule.runOnUiThread { rule.activity.onBackPressedDispatcher.onBackPressed() }; settle() }

    private fun routeAsks(leave: (CompanionModel) -> Unit) {
        val model = routeEditor()
        type(t(R.string.commute_name), "Way to school")
        leave(model)
        assertTrue("left without a question", asked())
        assertEquals(Page.CommuteEdit, model.route.page)
        tap(t(R.string.cancel))
        keptOnScreen("Way to school")
        leave(model)
        tap(t(R.string.discard))
        assertNotEquals("Discard did not leave", Page.CommuteEdit, model.route.page)
        assertTrue(!asked())
    }

    @Test fun routeEditorBackAsks() = routeAsks { systemBack() }

    @Test fun routeEditorTabChangeAsks() = routeAsks { model -> rule.runOnUiThread { model.selectNav("school") }; settle() }

    @Test fun routeEditorNotificationLinkAsks() = routeAsks { model -> rule.runOnUiThread { model.applyNotify(NotifyLink("home")) }; settle() }

    @Test fun anUnchangedRouteEditorClosesAtOnce() {
        val model = routeEditor()
        systemBack()
        assertTrue(!asked())
        assertNotEquals(Page.CommuteEdit, model.route.page)
    }

    @Test fun theOnboardingRouteDialogAsks() {
        val model = model()
        show { OnboardingScreen(model) }
        rule.runOnUiThread { model.onboardingCommute = true; model.editCommuteRoute(null) }
        settle()
        type(t(R.string.commute_name), "Way to school")
        close()
        assertTrue("closed without a question", model.onboardingCommute && model.commuteDraft != null)
    }

    /*
     * As in SchoolFormsBoundTest: a dialog with a text field never counts as idle for the test clock, so the course page
     * is driven frame by frame. Its own restoration too: StateRestorationTester waits for that idle.
     */
    private fun frames() = repeat(30) {
        rule.mainClock.advanceTimeByFrame()
        idle()
        Thread.sleep(2)
    }

    private var registry by mutableStateOf(SaveableStateRegistry(null) { true })
    private var composed by mutableStateOf(true)

    private fun rotate() {
        val saved = registry.performSave()
        composed = false
        frames()
        registry = SaveableStateRegistry(saved) { true }
        composed = true
        frames()
    }

    private fun coursePage(): CompanionModel {
        val model = model()
        val grades = listOf(SchoolGrade("g1", "Mathematik", "M", "Mathematik", "Test 1", "2026-11-02", 5.0, 1.0, confirmed = true, courseGrade = null, comment = ""))
        model.snapshot = SchulnetzSnapshot(grades = grades)
        model.focusCourseId = courseSummaries(grades).single().courseId
        show { CompositionLocalProvider(LocalSaveableStateRegistry provides registry) { if (composed) CourseScreen(model) } }
        return model
    }

    /** The "New" button of a row of the course page; its dialog opens. */
    private fun add(row: Int) {
        val button = hasContentDescription(t(R.string.grades_course_head, t(row), t(R.string.grades_add_short)))
        rule.onNode(hasScrollToNodeAction()).performScrollToNode(button)
        rule.mainClock.autoAdvance = false
        rule.onNode(button).performSemanticsAction(SemanticsActions.OnClick)
        frames()
    }

    private fun typeName() {
        rule.onAllNodes(hasSetTextAction() and hasText(t(R.string.name)))[0].performTextInput("Museum visit")
        frames()
    }

    private fun press(text: Int) {
        rule.onNode(hasText(t(text)) and hasClickAction() and hasAnyAncestor(isDialog())).performSemanticsAction(SemanticsActions.OnClick)
        frames()
    }

    private fun dialogBack() { rule.runOnUiThread { @Suppress("DEPRECATION") topDialog().onBackPressed() }; frames() }

    private fun open(title: Int) = shown(t(title))

    private fun gradeAsks(row: Int, title: Int) {
        coursePage()
        add(row)
        typeName()
        dialogBack()
        assertTrue("closed without a question", open(title) && asked())
        dialogBack()
        assertTrue(open(title) && !asked())
        assertTrue("the typed text is gone", typedShown("Museum visit"))
        press(R.string.cancel)
        assertTrue("Cancel closed without a question", open(title) && asked())
        press(R.string.discard)
        assertTrue(!open(title))
    }

    @Test fun ownGradeDialogAsks() = gradeAsks(R.string.your_marks, R.string.add_your_mark)

    @Test fun collectiveGradeDialogAsks() = gradeAsks(R.string.collective_grades, R.string.collective_grade)

    @Test fun anUnchangedGradeDialogClosesAtOnce() {
        coursePage()
        add(R.string.your_marks)
        press(R.string.cancel)
        assertTrue(!open(R.string.add_your_mark))
    }

    private fun gradeSurvivesARotation(row: Int) {
        coursePage()
        add(row)
        typeName()
        rotate()
        assertTrue("the typed text is gone", typedShown("Museum visit"))
    }

    @Test fun anOwnGradeDialogSurvivesARotation() = gradeSurvivesARotation(R.string.your_marks)

    @Test fun aCollectiveGradeDialogSurvivesARotation() = gradeSurvivesARotation(R.string.collective_grades)

    /** The new questions in German, to look at. Written only with KANTI_SHOT_DIR set. */
    @Test fun picturesInGerman() {
        val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
        AppLanguage.choose("de")
        fun shot(name: String) {
            assertTrue(asked())
            if (out.isBlank()) return
            val bitmap = rule.onNode(isDialog() and hasAnyDescendant(hasText(t(R.string.discard)))).captureToImage().asAndroidBitmap()
            File(out).mkdirs()
            File(out, name).outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        var form by mutableStateOf("event")
        val model = model()
        model.day = LocalDate.parse(day)
        show {
            when (form) {
                "event" -> EventForm(model) {}
                "route" -> CompanionRoot(model)
                else -> {}
            }
        }
        type(t(R.string.event_title), "Museumsbesuch")
        close()
        shot("event-discard-de.png")
        tap(t(R.string.cancel))
        form = "route"
        settle()
        rule.runOnUiThread { model.editCommuteRoute(null) }
        settle()
        type(t(R.string.commute_name), "Schulweg")
        systemBack()
        shot("route-discard-de.png")
    }
}
