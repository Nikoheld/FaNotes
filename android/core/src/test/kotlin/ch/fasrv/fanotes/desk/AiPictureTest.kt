package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AiPictureTest {
    private val picture = AiPicture("image/png", "QUJD")
    private fun job(provider: String, withPicture: Boolean) =
        AiJob(provider, if (provider == "opencode") "a/b" else "m", "FRAGE", 0.2, 100, "http://127.0.0.1:1", "SYSTEM", if (withPicture) picture else null)

    @Test fun everyProviderGetsThePictureOnceAndTheQuestionWithIt() {
        for (provider in listOf("lmstudio", "ollama", "openai", "gemini", "anthropic")) {
            val body = aiTransformCall(job(provider, true), "key", "").body
            assertEquals(1, Regex("QUJD").findAll(body).count(), provider)
            assertTrue(body.contains("FRAGE"), provider)
            assertTrue(!aiTransformCall(job(provider, false), "key", "").body.contains("image"), "$provider without a picture is plain text")
        }
        assertTrue(openCodeMessageBody("a/b", "FRAGE", "S", picture).contains("data:image/png;base64,QUJD"))
        val ollama = parseJson(aiTransformCall(job("ollama", true), "key", "").body) as JsonValue.Obj
        val user = ollama.array("messages")!!.items.last() as JsonValue.Obj
        assertEquals("QUJD", (user.array("images")!!.items.single() as JsonValue.Str).value, "Ollama wants base64 without the data: prefix")
    }

    @Test fun textOnlyModelsAreKnownAndUnknownOnesStayUnknown() {
        for (id in listOf("gpt-3.5-turbo", "gpt-4", "gpt-4-0613", "o1-mini", "o1-preview", "o3-mini", "gpt-oss-120b")) assertEquals(false, openAiReadsPictures(id), id)
        for (id in listOf("gpt-4o-mini", "gpt-4.1", "gpt-4-turbo", "gpt-5", "o1", "o3", "o4-mini")) assertEquals(true, openAiReadsPictures(id), id)
        assertNull(openAiReadsPictures("neues-modell"))
        val listed = listOf(AiListedModel("text", "text", "", vision = false), AiListedModel("bild", "bild", "", vision = true), AiListedModel("offen", "offen", ""))
        assertEquals(listOf(false, true, null, null), listOf("text", "bild", "offen", "fehlt").map { aiModelReadsPictures("ollama", it, listed) })
    }

    @Test fun aPictureIsSharpButLimitedAndTheRectangleStaysOnTheSheet() {
        assertEquals(4f, aiPictureScale(300f, 200f))
        assertEquals(1600f, aiPictureScale(1000f, 500f) * 1000f, 0.5f)
        assertTrue(aiPictureScale(3000f, 800f) * 3000f <= 2200.5f)
        assertContentEquals(floatArrayOf(0f, 20f, 100f, 80f), aiAreaRect(100f, 80f, -30f, 20f, 500f, 400f, 10f))
        assertNull(aiAreaRect(100f, 80f, 104f, 200f, 500f, 400f, 10f), "a slip of the finger selects nothing")
    }

    @Test fun anAreaGoesWithoutTitleAndAFollowUpCarriesTheConversation() {
        val ask = AiActInput(aiActById("ask")!!, editable = true, selection = true, text = "", title = "GEHEIMER TITEL", instruction = "Was ist x?", picture = true)
        val first = aiActPrepare(ask)
        assertNull(first.error)
        assertTrue(first.prompt.contains("an area of a page the user selected") && first.prompt.contains("QUESTION: Was ist x?"))
        assertTrue(!first.prompt.contains("GEHEIMER") && !first.prompt.contains("<text>"))
        val next = aiActPrepare(ask.copy(thread = listOf(AiActTurn("Was ist x?", "x = 2")), followUp = "Warum?"))
        assertTrue(next.prompt.contains("YOU: x = 2") && next.prompt.contains("THE USER NOW ASKS: Warum?"))
        assertEquals(4000, aiActPrepare(ask.copy(def = aiActById("solve")!!)).maxTokens)
        val long = aiActPrepare(ask.copy(thread = listOf(AiActTurn("alt", "o".repeat(15_000)), AiActTurn("neu", "n".repeat(9_000))), followUp = "B"))
        assertTrue(!long.prompt.contains("ooo") && long.prompt.contains("n".repeat(9_000)))
    }

    @Test fun theThreeMainActionsExistAndEverythingElseIsStillThere() {
        assertEquals(listOf("ask", "explain", "solve"), AI_ACT_FRONT)
        assertTrue(AI_ACT_FRONT.all { aiActById(it) != null })
        val earlier = setOf("fix", "clarity", "shorter", "longer", "tone", "simplify", "translate", "summarize", "flashcards", "structure", "links")
        assertTrue(AI_ACT_ACTIONS.map { it.id }.containsAll(earlier))
    }
}
