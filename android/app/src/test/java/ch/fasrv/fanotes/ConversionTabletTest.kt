package ch.fasrv.fanotes

import android.os.Looper
import androidx.lifecycle.viewModelScope
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.recognition.ConversionInclude
import ch.fasrv.fanotes.recognition.ConversionResult
import ch.fasrv.fanotes.recognition.InkRecognitionEngine
import ch.fasrv.fanotes.recognition.MathCheckOutcome
import ch.fasrv.fanotes.recognition.MathCheckResult
import ch.fasrv.fanotes.recognition.MathReading
import ch.fasrv.fanotes.recognition.MathSolverResult
import ch.fasrv.fanotes.recognition.MathStepReading
import ch.fasrv.fanotes.recognition.PageReading
import ch.fasrv.fanotes.recognition.RecognitionPage
import ch.fasrv.fanotes.recognition.RecognitionPreference
import ch.fasrv.fanotes.recognition.TranscriptEntry
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancel
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

/** Answers without a model. [gate] holds an answer until a test lets it go. */
internal class FakeReader(var answer: ConversionResult) : InkRecognitionEngine, HandwritingTeacher {
    val asked = ArrayList<Pair<RecognitionPage, ConversionInclude?>>()
    val words = ArrayList<String>()
    var gate: CompletableDeferred<Unit>? = null
    var failure: String? = null
    override val neuralInstalled = true
    override suspend fun recognize(page: RecognitionPage, mode: RecognitionPreference, lastMode: String, include: ConversionInclude?): ConversionResult {
        asked += page to include
        gate?.await()
        failure?.let { throw IllegalStateException(it) }
        return answer
    }
    override suspend fun transcribe(page: RecognitionPage, mode: RecognitionPreference, lastMode: String): List<TranscriptEntry> = emptyList()
    override suspend fun readPage(page: RecognitionPage, formulas: Boolean): PageReading = error("unused")
    override suspend fun readMath(page: RecognitionPage): MathReading = error("unused")
    override suspend fun solve(input: String, action: String, variable: String?): MathSolverResult = error("unused")
    override suspend fun checkSteps(page: RecognitionPage): MathCheckOutcome = error("unused")
    override suspend fun verifyLines(lines: List<MathStepReading>): MathCheckResult = error("unused")
    override suspend fun teachState(): TeachState = error("unused")
    override suspend fun teach(page: RecognitionPage, text: String, anyway: Boolean): TeachOutcome = error("unused")
    override suspend fun undoTeach(): TaughtLine? = null
    override suspend fun useTaught(enabled: Boolean) = Unit
    override suspend fun learnWords(text: String, language: String) { words += text }
}

/** Handwriting to text in a note on disk: nothing is lost, and one "Rückgängig" takes a conversion back. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class ConversionTabletTest {
    private val app get() = ApplicationProvider.getApplicationContext<FaNotesApplication>()
    private val graph get() = app.graph

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 8_000
        while (System.currentTimeMillis() < end) {
            shadowOf(Looper.getMainLooper()).idle()
            if (until()) return
            Thread.sleep(10)
        }
        assertTrue("timed out waiting for $what", until())
    }

    private fun file(path: String) = java.io.File(graph.defaultRoot, path)

    private fun stroke(x: Double, y: Double = 0.2, purpose: String = "handwriting") =
        InkStroke(List(4) { StrokePoint(x + it * 0.01, y + it * 0.005, 100.0 + it, 0.5, 0.0, 0.0, "pen") }, 3.0, true, "#111111", purpose = purpose)

    private fun text(value: String, words: Int = 0, drawing: Set<Int> = emptySet()) =
        ConversionResult("text", value, 90, "", "fanotes-ink", "", leftOutWords = words, leftOutDrawing = drawing)

    private lateinit var reader: FakeReader

    private fun started(): FaNotesViewModel {
        val model = FaNotesViewModel(app)
        settle("the note") { model.open.value?.path == "A.md" && model.startupFinished && model.openJob?.isCompleted != false }
        model.recognition.reader = reader
        model.recognition.teacher = reader
        return model
    }

    private fun withInk(answer: ConversionResult, vararg strokes: InkStroke): FaNotesViewModel {
        reader = FakeReader(answer)
        file("A.md").apply { parentFile?.mkdirs() }.writeText("# A\n")
        graph.writeDesk(mapOf("last-open" to "A.md", SETTING_HANDWRITING_TO_TEXT to "on"))
        val model = started()
        for (each in strokes) model.session.placeStrokes(listOf(each), isoNow())
        model.noteChanged()
        save(model)
        return model
    }

    private fun save(model: FaNotesViewModel) {
        model.saveInBackground()
        settle("saved") { !model.unsaved.value }
    }

    private fun onDisk() = NoteStore(DirectoryVault(graph.defaultRoot.toPath())).readNote("A.md")

    private fun convert(model: FaNotesViewModel, vararg selected: Int) {
        if (selected.isNotEmpty()) model.session.selectIndices(selected.toSet())
        model.recognition.startConversion(selectionOnly = selected.isNotEmpty())
        settle("the reading") { model.recognition.conversion.value?.running == false }
    }

    private fun insert(model: FaNotesViewModel, replace: Boolean) {
        model.recognition.insertConversion(removeInk = replace)
        settle("the insertion") { model.recognition.conversion.value == null }
    }

    private fun count(text: String, part: String) = text.split(part).size - 1

    @Test
    fun oneUndoBringsReplacedHandwritingBackAndTakesTheTextOut() {
        val model = withInk(text("Hallo Welt"), stroke(0.1), stroke(0.3), stroke(0.6))
        convert(model, 0, 1)
        insert(model, replace = true)
        assertEquals("# A\n\nHallo Welt\n", model.markdown.value)
        assertEquals(1, model.session.document.strokes.size)
        assertTrue(model.canUndo)
        model.undo()
        assertEquals("# A", model.markdown.value)
        assertEquals(listOf(0.1, 0.3, 0.6), model.session.document.strokes.map { it.points.first().x })
        assertEquals("", model.session.document.extras.string("searchTranscript").orEmpty())
        save(model)
        assertEquals(3, onDisk().document.strokes.size)
        assertFalse("Hallo" in file("A.md").readText())
        assertTrue(model.canRedo)
        model.redo()
        settle("the redo") { model.session.document.strokes.size == 1 }
        assertEquals("# A\n\nHallo Welt\n", model.markdown.value)
        model.undo()
        assertEquals(3, model.session.document.strokes.size)
        assertEquals("# A", model.markdown.value)
    }

    /** The ink is still on the page: what the conversion left out stays in the text the search of other devices uses. */
    @Test
    fun whatAPageConversionLeftOutStaysFindable() {
        val model = withInk(text("Hallo"), stroke(0.1), stroke(0.3))
        model.session.setSearchTranscript("0.2000\tHallo gestrichen")
        fun transcriptAfter(answer: ConversionResult): String {
            reader.answer = answer
            convert(model)
            insert(model, replace = false)
            val after = model.session.document.extras.string("searchTranscript").orEmpty()
            model.undo()
            assertEquals("0.2000\tHallo gestrichen", model.session.document.extras.string("searchTranscript"))
            return after
        }
        val left = transcriptAfter(text("Hallo", words = 1))
        assertTrue(left, "gestrichen" in left && left.lines().size == 2)
        assertTrue("gestrichen" in transcriptAfter(text("Hallo", drawing = setOf(1))))
        val all = transcriptAfter(text("Hallo"))
        assertTrue(all, "Hallo" in all && "gestrichen" !in all)
    }

    @Test
    fun anInsertedPageIsUndoneBeforeTheStrokesBelowIt() {
        val model = withInk(text("Hallo"), stroke(0.1), stroke(0.3))
        convert(model)
        insert(model, replace = false)
        assertEquals(2, model.session.document.strokes.size)
        settle("learned words") { reader.words == listOf("Hallo") }
        model.session.placeStrokes(listOf(stroke(0.5)), isoNow())
        model.undo()
        assertEquals("the newer stroke goes first", "# A\n\nHallo\n", model.markdown.value)
        model.undo()
        assertEquals("# A", model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
        model.redo()
        assertEquals("# A\n\nHallo\n", model.markdown.value)
        model.undo()
        model.undo()
        assertEquals("then the ink as before", 1, model.session.document.strokes.size)
    }

    @Test
    fun aKillBetweenTheTwoWritesKeepsTextAndInkAndTheTextIsNotDoubled() {
        val model = withInk(text("Hallo Welt"), stroke(0.1), stroke(0.3), stroke(0.6))
        val gated = GatedVault(DirectoryVault(graph.defaultRoot.toPath()))
        // The text is on disk: from here on nothing is written any more.
        gated.failWrites = { "Hallo Welt" in file("A.md").readText() }
        graph.vault = gated
        graph.store = NoteStore(gated, graph::noteSaved)
        convert(model, 0, 1)
        insert(model, replace = true)
        model.viewModelScope.cancel()
        assertEquals("the handwriting is still there", 3, onDisk().document.strokes.size)
        assertEquals(1, count(file("A.md").readText(), "Hallo Welt"))

        graph.vault = DirectoryVault(graph.defaultRoot.toPath())
        graph.store = NoteStore(graph.vault, graph::noteSaved)
        val next = started()
        assertEquals(3, next.session.document.strokes.size)
        convert(next, 0, 1)
        next.recognition.editConversion("Hallo Welt!")
        insert(next, replace = true)
        save(next)
        assertEquals("the same ink takes the place of its text", 1, count(file("A.md").readText(), "Hallo Welt"))
        assertTrue("Hallo Welt!" in file("A.md").readText())
        assertEquals(1, onDisk().document.strokes.size)

        // The replacement is finished: the same words from other ink are new text.
        reader.answer = text("Hallo Welt!")
        convert(next, 0)
        insert(next, replace = true)
        assertEquals(2, count(next.markdown.value, "Hallo Welt!"))
    }

    @Test
    fun theHandwritingStaysWhenTheNoteCannotBeSaved() {
        val model = withInk(text("Hallo Welt"), stroke(0.1), stroke(0.3))
        val gated = GatedVault(DirectoryVault(graph.defaultRoot.toPath()))
        gated.failWrites = { true }
        graph.vault = gated
        graph.store = NoteStore(gated, graph::noteSaved)
        convert(model, 0, 1)
        insert(model, replace = true)
        assertEquals(2, model.session.document.strokes.size)
        assertEquals("# A\n\nHallo Welt\n", model.markdown.value)
        model.undo()
        assertEquals("# A", model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
    }

    @Test
    fun replacingLeavesDrawingsAndSymbolsOnThePage() {
        // Read are strokes 0, 2 and 3 (1 is a symbol); the third of them was a drawing.
        val model = withInk(text("Hallo", drawing = setOf(2)), stroke(0.1), stroke(0.2, purpose = "art"), stroke(0.3), stroke(0.5))
        convert(model, 0, 1, 2, 3)
        assertEquals(3, reader.asked.single().first.strokes.size)
        insert(model, replace = true)
        assertEquals(listOf(0.2, 0.5), model.session.document.strokes.map { it.points.first().x })
    }

    @Test
    fun undoKeepsTextTheUserChanged() {
        val model = withInk(text("Hallo Welt"), stroke(0.1), stroke(0.3))
        convert(model, 0, 1)
        insert(model, replace = true)
        model.updateMarkdown("# A\n\nHallo liebe Welt\n")
        model.undo()
        assertEquals("# A\n\nHallo liebe Welt\n", model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
    }

    @Test
    fun aStrokeWrittenDuringTheReadingStaysAndClosingTheCardChangesNothing() {
        val model = withInk(text("Hallo"), stroke(0.1), stroke(0.3))
        reader.gate = CompletableDeferred()
        model.session.selectIndices(setOf(0, 1))
        model.recognition.startConversion(selectionOnly = true)
        settle("asked") { reader.asked.size == 1 }
        model.session.placeStrokes(listOf(stroke(0.7)), isoNow())
        reader.gate!!.complete(Unit)
        settle("the reading") { model.recognition.conversion.value?.running == false }
        insert(model, replace = true)
        assertEquals(listOf(0.7), model.session.document.strokes.map { it.points.first().x })

        reader.gate = CompletableDeferred()
        model.recognition.startConversion(selectionOnly = false)
        settle("asked again") { reader.asked.size == 2 }
        model.recognition.closeConversion()
        reader.gate!!.complete(Unit)
        shadowOf(Looper.getMainLooper()).idle()
        assertNull(model.recognition.conversion.value)
        assertEquals("# A\n\nHallo\n", model.markdown.value)
    }

    @Test
    fun leftOutWordsAreReadOnATapAndTheCardSurvivesACancelAndAFailure() {
        val model = withInk(text("Hallo", words = 2), stroke(0.1), stroke(0.3))
        convert(model)
        val card = { model.recognition.conversion.value!! }
        assertNull("the first reading leaves out", reader.asked.last().second)
        assertEquals(2, card().struckWords)
        model.recognition.editConversion("Hallo!")

        reader.gate = CompletableDeferred()
        model.recognition.includeLeftOut(words = true, drawing = false)
        settle("asked") { reader.asked.size == 2 }
        assertEquals(ConversionInclude(true, false, "Hallo", "Hallo!"), reader.asked.last().second)
        model.recognition.cancelInclude()
        reader.gate!!.complete(Unit)
        reader.gate = null
        assertEquals(listOf(false, "Hallo!", 2), listOf(card().running, card().value, card().struckWords))

        reader.failure = "nein"
        model.recognition.includeLeftOut(words = true, drawing = false)
        settle("the failure") { !card().running }
        assertEquals("Hallo!", card().value)

        reader.failure = null
        reader.answer = text("Hallo alte Welt").copy(edited = "Hallo! alte Welt")
        model.recognition.includeLeftOut(words = true, drawing = false)
        settle("the words") { !card().running }
        assertEquals(listOf("Hallo! alte Welt", 2, true), listOf(card().value, card().struckWords, card().included.words))
    }

    @Test
    fun aNoteReadAgainDuringTheInsertionGetsNoTextAndTheCardCanBeClosed() {
        val model = withInk(text("Hallo"), stroke(0.1), stroke(0.3))
        convert(model, 0, 1)
        model.recognition.insertConversion(removeInk = true)
        model.session.replace(model.session.document)
        settle("the card") { model.recognition.conversion.value?.inserting == false }
        assertEquals("# A", model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
        model.recognition.closeConversion()
        assertNull(model.recognition.conversion.value)
    }

    /** From here on the note cannot be saved, until [action] is through. */
    private fun withoutStorage(action: () -> Unit) {
        val gated = GatedVault(DirectoryVault(graph.defaultRoot.toPath()))
        gated.failWrites = { true }
        graph.vault = gated
        graph.store = NoteStore(gated, graph::noteSaved)
        action()
        graph.vault = DirectoryVault(graph.defaultRoot.toPath())
        graph.store = NoteStore(graph.vault, graph::noteSaved)
    }

    @Test
    fun anUnfinishedReplacementNeverOverwritesTheUsersOwnLine() {
        val model = withInk(text("Hallo"), stroke(0.1), stroke(0.3))
        model.updateMarkdown("# A\n\nHallo\n")
        convert(model, 0, 1)
        withoutStorage { insert(model, replace = true) }
        assertEquals("# A\n\nHallo\n\nHallo\n", model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
        // The user deletes the inserted one and converts the same ink again.
        model.updateMarkdown("# A\n\nHallo\n")
        convert(model, 0, 1)
        model.recognition.editConversion("Hallo Welt")
        insert(model, replace = true)
        assertEquals("# A\n\nHallo\n\nHallo Welt\n", model.markdown.value)
    }

    @Test
    fun undoEndsAnUnfinishedReplacement() {
        val model = withInk(text("Hallo"), stroke(0.1), stroke(0.3))
        convert(model, 0, 1)
        withoutStorage { insert(model, replace = true) }
        model.undo()
        assertEquals("# A", model.markdown.value)
        model.updateMarkdown("# A\n\nHallo\n")
        convert(model, 0, 1)
        model.recognition.editConversion("Hallo Welt")
        insert(model, replace = true)
        assertEquals("# A\n\nHallo\n\nHallo Welt\n", model.markdown.value)
    }

    @Test
    fun aNoteChangedOnDiskMakesOneCopyWithTextAndInk() {
        val model = withInk(text("Hallo Welt"), stroke(0.1), stroke(0.3))
        convert(model, 0, 1)
        file("A.md").writeText(file("A.md").readText().replace("# A", "# A von anderswo"))
        insert(model, replace = true)
        settle("the reload") { "anderswo" in model.markdown.value && !model.unsaved.value }
        val copies = graph.defaultRoot.listFiles()!!.filter { "(Konflikt" in it.name && it.extension == "md" }
        assertEquals(1, copies.size)
        val copy = NoteStore(DirectoryVault(graph.defaultRoot.toPath())).readNote(copies.single().name)
        assertEquals(2, copy.document.strokes.size)
        assertTrue("Hallo Welt" in copy.markdown)
        assertTrue(model.message.value.orEmpty(), model.message.value.orEmpty().contains("anderswo"))
        assertEquals("counted for this note only", listOf(1, 0), listOf(model.conflictCopies("A.md"), model.conflictCopies("B.md")))
    }

    @Test
    fun aDrawingThatGivesNoTextStaysOnThePageAfterItWasAskedFor() {
        val model = withInk(text("Hallo", drawing = setOf(2)), stroke(0.1), stroke(0.3), stroke(0.6))
        convert(model, 0, 1, 2)
        model.recognition.includeLeftOut(words = false, drawing = true)
        settle("the reading") { model.recognition.conversion.value?.running == false }
        val card = model.recognition.conversion.value!!
        assertEquals(listOf(setOf(2), setOf(2), true), listOf(card.drawing, card.result!!.leftOutDrawing, card.included.drawing))
        insert(model, replace = true)
        assertEquals(listOf(0.6), model.session.document.strokes.map { it.points.first().x })
    }

    @Test
    fun theHandwritingStaysWhenItsTextIsChangedDuringTheSave() {
        val model = withInk(text("Hallo Welt"), stroke(0.1), stroke(0.3))
        convert(model, 0, 1)
        val gated = GatedVault(DirectoryVault(graph.defaultRoot.toPath()))
        gated.holdWrite = "A.md"
        graph.vault = gated
        graph.store = NoteStore(gated, graph::noteSaved)
        model.recognition.insertConversion(removeInk = true)
        settle("the save") { gated.entered.count == 0L }
        model.updateMarkdown("# A\n\nHal\n")
        gated.release.countDown()
        settle("the insertion") { model.recognition.conversion.value == null }
        assertEquals("# A\n\nHal\n", model.markdown.value)
        assertEquals(2, model.session.document.strokes.size)
    }
}
