package ch.fasrv.fanotes

import android.app.Application
import android.graphics.Bitmap
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.AI_ACT_ACTIONS
import ch.fasrv.fanotes.desk.AI_ACT_FRONT
import ch.fasrv.fanotes.desk.AiFailure
import ch.fasrv.fanotes.desk.AiJob
import ch.fasrv.fanotes.desk.AiPicture
import ch.fasrv.fanotes.desk.AiProviderException
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.NoteLinkPoint
import ch.fasrv.fanotes.desk.aiActById
import ch.fasrv.fanotes.desk.placeNoteTextField
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

/** The AI panel's flow with a fake provider: what is sent, when, and what stays when something fails. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class)
class AiActionsControllerTest {
    private val sent = java.util.Collections.synchronizedList(ArrayList<AiJob>())
    private val boxes = ArrayList<NoteTextField>()
    @Volatile private var answer: () -> String = { "Die Lösung ist \$x = 2\$." }
    @Volatile private var vision: Boolean? = true
    @Volatile private var checking: () -> Unit = {}
    private var document = "Löse 2x + 3 = 7.\n\nEnde."

    private val controller = AiActionsController(
        scope = CoroutineScope(Dispatchers.Default + SupervisorJob()),
        settings = { mapOf("ai-provider" to "lmstudio", "ai-lmstudio-model" to "fake") },
        runJob = { job, _, _ -> sent += job; answer() },
        notes = { listOf("Geheim" to "Geheim.famd") },
        title = { "Titel" },
        saveCustoms = {}, loadCustoms = { null },
        bridge = { AiEditorBridge({ Triple(document, 0, 16) }, { next, _ -> document = next; true }, { true }) },
        readsPictures = { _, _, _ -> checking(); vision },
        stop = {},
        placeBox = { boxes += it; true },
        removeBox = { id -> boxes.removeAll { it.id == id } },
    )
    private val picture = AiPicture("image/png", "QUJD")
    private fun area(text: String = "2x + 3 = 7") = AreaPicture(picture, Bitmap.createBitmap(2, 2, Bitmap.Config.ARGB_8888), { text }) { placeNoteTextField(NoteLinkPoint(1, 0.2, 0.5)).copy(text = it) }

    private inline fun <reified T : AiActPhase> waitFor(noinline more: (T) -> Boolean = { true }): T {
        val until = System.currentTimeMillis() + 10_000
        while (true) {
            val phase = controller.ui.value?.phase
            if (phase is T && more(phase)) return phase
            assertTrue("waiting for ${T::class.simpleName}, is $phase", System.currentTimeMillis() < until)
            Thread.sleep(5)
        }
    }

    @Test fun anAreaSendsOnlyItsPictureAndOnlyAfterAnAction() {
        controller.openArea(area())
        Thread.sleep(100)
        assertTrue("nothing before an action", sent.isEmpty())
        controller.run(aiActById("solve")!!)
        waitFor<AiActPhase.Answer>()
        assertSame(picture, sent.single().picture)
        for (secret in listOf("Titel", "Geheim", "Löse 2x")) assertTrue("$secret is not sent", secret !in sent.single().prompt && secret !in sent.single().system)
    }

    @Test fun aModelWithoutPicturesGetsNothingUntilTheUserSendsTheText() {
        vision = false
        controller.openArea(area())
        controller.setQuestion("Was ist x?")
        controller.ask()
        val phase = waitFor<AiActPhase.NoPictures> { it.text != null }
        assertEquals("2x + 3 = 7", phase.text)
        assertTrue("nothing was sent", sent.isEmpty())
        controller.sendAreaText(phase.text!!)
        waitFor<AiActPhase.Answer>()
        assertNull(sent.single().picture)
        assertTrue("2x + 3 = 7" in sent.single().prompt && "Was ist x?" in sent.single().prompt)
    }

    @Test fun theProvidersOwnRefusalOfThePictureOffersTheSame() {
        vision = null
        answer = { throw AiProviderException(AiFailure.NotVision, "lmstudio", 400) }
        controller.openArea(area(""))
        controller.run(aiActById("explain")!!)
        assertEquals("", waitFor<AiActPhase.NoPictures> { it.text != null }.text)
    }

    @Test fun anErrorAndACancelKeepTheQuestionAndThePicture() {
        answer = { throw AiProviderException(AiFailure.ServerError, "lmstudio", 500) }
        controller.openArea(area())
        controller.setQuestion("Was ist x?")
        controller.ask()
        waitFor<AiActPhase.Failed>()
        assertEquals("Was ist x?", controller.ui.value!!.question)
        answer = { Thread.sleep(300); "zu spät" }
        controller.retry()
        waitFor<AiActPhase.Running>()
        controller.cancelRequest()
        assertTrue(waitFor<AiActPhase.Failed>().stopped)
        Thread.sleep(500)
        assertTrue("a late answer does not replace the cancelled state", controller.ui.value!!.phase is AiActPhase.Failed)
        answer = { "x = 2" }
        controller.retry()
        waitFor<AiActPhase.Answer>()
        assertTrue("Was ist x?" in sent.last().prompt)
        assertSame(picture, sent.last().picture)
    }

    @Test fun cancellingWhileTheModelIsCheckedSendsNothing() {
        val asked = java.util.concurrent.CountDownLatch(1)
        val answered = java.util.concurrent.CountDownLatch(1)
        checking = { asked.countDown(); answered.await() }
        controller.openArea(area())
        controller.run(aiActById("solve")!!)
        asked.await()
        controller.cancelRequest()
        answered.countDown()
        Thread.sleep(300)
        assertTrue("the picture is not sent after the cancel", sent.isEmpty())
        assertTrue((controller.ui.value!!.phase as AiActPhase.Failed).stopped)
    }

    @Test fun aFollowUpCarriesTheConversationAndTheAnswerBecomesATextBox() {
        controller.openArea(area())
        controller.setQuestion("Was ist x?")
        controller.ask()
        waitFor<AiActPhase.Answer>()
        answer = { "Weil 4 / 2 = 2." }
        controller.followUp("Und warum?")
        waitFor<AiActPhase.Answer> { "Weil" in it.markdown }
        for (part in listOf("Was ist x?", "x = 2", "Und warum?")) assertTrue("$part is sent", part in sent.last().prompt)
        assertSame(picture, sent.last().picture)
        controller.accept()
        waitFor<AiActPhase.Done>()
        assertEquals("Weil 4 / 2 = 2.", boxes.single().text)
        assertEquals("the typed text is untouched", "Löse 2x + 3 = 7.\n\nEnde.", document)
        controller.undo()
        assertTrue(boxes.isEmpty())
    }

    @Test fun anAnswerAboutSelectedTextGoesBelowItsParagraph() {
        controller.open(document, 0, 4)
        controller.run(aiActById("explain")!!)
        waitFor<AiActPhase.Answer>()
        assertNull(sent.single().picture)
        controller.accept()
        // The spacing is the desktop's (spacedInsertion in flow.ts).
        assertEquals("Löse 2x + 3 = 7.\n\nDie Lösung ist \$x = 2\$.\n\n\nEnde.", document)
    }

    @Test fun moreHoldsEveryOtherAction() {
        assertEquals(listOf("ask", "explain", "solve"), AI_ACT_FRONT)
        assertTrue(AI_ACT_ACTIONS.size >= 14 && AI_ACT_FRONT.all { id -> AI_ACT_ACTIONS.any { it.id == id } })
    }
}
