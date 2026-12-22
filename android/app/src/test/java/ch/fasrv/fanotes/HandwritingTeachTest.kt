package ch.fasrv.fanotes

import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.recognition.PadPoint
import ch.fasrv.fanotes.recognition.RecognitionPage
import java.io.File
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** "Beibringen" on the tablet without a model: what the screen shows and when the ink may go. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class)
class HandwritingTeachTest {
    private class Teacher : HandwritingTeacher {
        var outcome: () -> TeachOutcome = { TeachOutcome(TeachOutcome.Kind.LEARNED, "eins", correct = true) }
        var gate: CompletableDeferred<Unit>? = null
        val pages = ArrayList<RecognitionPage>()
        val lines = ArrayList<TaughtLine>()
        override suspend fun teachState() = TeachState(mapOf("de" to listOf("eins", "zwei"), "en" to listOf("one")), mapOf("de" to 0, "en" to 0), lines.size, 0, true, lines.lastOrNull())
        override suspend fun teach(page: RecognitionPage, text: String, anyway: Boolean): TeachOutcome {
            pages += page
            gate?.await()
            val answer = if (anyway) TeachOutcome(TeachOutcome.Kind.LEARNED) else outcome()
            if (answer.kind == TeachOutcome.Kind.LEARNED) lines += TaughtLine(text, page.language)
            return answer
        }
        override suspend fun undoTeach() = lines.removeLastOrNull()
        override suspend fun useTaught(enabled: Boolean) = Unit
        override suspend fun learnWords(text: String, language: String) = Unit
    }

    private val teacher = Teacher()
    private val notices = ArrayList<String>()
    private val controller = HandwritingTeachController(CoroutineScope(Dispatchers.Unconfined), { teacher }, { true }, { "de" }, { notices += it })
    private val ui get() = controller.ui.value
    private val line = listOf(PadPoint(0.1, 0.5, 5_000.0, 0.5, 0.0, 0.0, "pen"), PadPoint(0.2, 0.6, 5_010.0, 0.5, 0.0, 0.0, "pen"))

    @Test
    fun aLearnedLineMakesRoomForTheNextAndCanBeTakenBack() {
        controller.open()
        assertEquals("eins", ui.prompt)
        controller.draw(line)
        controller.draw(line.map { it.copy(t = it.t + 100) })
        controller.teach()
        val page = teacher.pages.single()
        assertEquals("the order of the strokes is kept", listOf(5_000.0, 5_100.0), page.strokes.map { it.points.first().t })
        assertEquals(1_200.0 to 240.0, page.width to page.height)
        assertEquals(listOf("zwei", 0, 1), listOf(ui.prompt, ui.strokes.size, ui.state!!.lines))
        assertTrue(ui.outcome!!.correct)
        controller.draw(line)
        assertEquals("the answer to the line before goes away", null, ui.outcome)
        controller.takeBack()
        assertEquals(listOf("eins", "eins", 0), listOf(ui.prompt, ui.undone, ui.state!!.lines))
    }

    @Test
    fun aQuestionOrAFailureKeepsTheInk() {
        controller.open()
        controller.draw(line)
        teacher.outcome = { TeachOutcome(TeachOutcome.Kind.PART, "ei", missing = "ns") }
        controller.teach()
        assertEquals(listOf(1, "eins", 0), listOf(ui.strokes.size, ui.prompt, teacher.lines.size))
        teacher.outcome = { throw IllegalStateException("beendet") }
        controller.teach()
        assertEquals(listOf("beendet", 1, false), listOf(ui.error, ui.strokes.size, ui.busy))
        controller.close()
        controller.open()
        assertEquals("also after a turn of the tablet", 1, ui.strokes.size)
        controller.teach(anyway = true)
        assertEquals(1, teacher.lines.size)
        assertTrue(notices.isEmpty())
    }

    @Test
    fun aLineReadAfterLeavingIsKeptOrTheUserIsTold() {
        controller.open()
        controller.draw(line)
        teacher.gate = CompletableDeferred()
        controller.teach()
        assertTrue(ui.reading)
        controller.draw(line)
        assertEquals("the pad waits while it is read", 1, ui.strokes.size)
        controller.close()
        teacher.gate!!.complete(Unit)
        assertEquals(1, teacher.lines.size)
        assertTrue(notices.isEmpty())

        controller.open()
        controller.draw(line)
        teacher.outcome = { TeachOutcome(TeachOutcome.Kind.OTHER_TEXT, "x") }
        teacher.gate = CompletableDeferred()
        controller.teach()
        controller.close()
        teacher.gate!!.complete(Unit)
        assertEquals(1, notices.size)
    }

    @Test
    fun theAnswersOfTheHostAreRead() {
        val state = parseTeachState(parseJson("""{"prompts":{"de":["a","b"],"en":["c"]},"next":{"de":1,"en":0},"lines":3,"words":9,"enabled":false,"last":{"text":"a","language":"de"}}"""))
        assertEquals(TeachState(mapOf("de" to listOf("a", "b"), "en" to listOf("c")), mapOf("de" to 1, "en" to 0), 3, 9, false, TaughtLine("a", "de")), state)
        assertEquals(null, parseTaughtLine(parseJson("null")))
        assertEquals(TeachOutcome(TeachOutcome.Kind.PART, "x", "y"), parseTeachOutcome(parseJson("""{"kind":"part","read":"x","missing":"y"}""")))
    }

    @Test
    fun theCopyIsReplacedWholeAndBounded() {
        val folder = java.nio.file.Files.createTempDirectory("taught").toFile()
        val file = File(folder, "recognition/taught.json")
        val copy = TaughtCopy(file)
        assertEquals("", copy.read())
        copy.write("eins ü")
        assertEquals("eins ü", TaughtCopy(file).read())
        copy.write("x".repeat(2_000_001))
        assertEquals("too long: the old one stays", "eins ü", copy.read())
        assertFalse(File(folder, "recognition/taught.json.new").exists())
        val locked = File(folder, "locked").apply { mkdirs() }
        assertEquals("there, but not readable: not the same as none", TaughtCopy.UNREADABLE, TaughtCopy(locked).read())
        folder.deleteRecursively()
    }

    @Test
    fun aDatabaseIsMadeAnewOnlyWhenItFailsInTwoStarts() {
        val app = androidx.test.core.app.ApplicationProvider.getApplicationContext<android.content.Context>()
        assertFalse(TaughtDatabaseFailures(app, "one").failed())
        assertFalse("the page was loaded again in the same start", TaughtDatabaseFailures(app, "one").failed())
        assertTrue(TaughtDatabaseFailures(app, "two").failed())
        TaughtDatabaseFailures(app, "two").opened()
        assertFalse("it opened since", TaughtDatabaseFailures(app, "three").failed())
    }
}
