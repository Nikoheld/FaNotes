package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AiActionKitTest {
    private fun input(id: String, text: String, selection: Boolean = true) =
        AiActInput(aiActById(id)!!, editable = true, selection = selection, text = text, title = "T")

    @Test fun aSelectionOverTheEditLimitIsRefusedNotCutOff() {
        val long = "word ".repeat(10_000)
        assertEquals("too-long", aiActPrepare(input("fix", long, selection = true)).error)
        assertEquals("too-long", aiActPrepare(input("fix", long, selection = false)).error)
    }

    @Test fun extractsResultTagsAndStripsNoise() {
        assertEquals("Hallo Welt", aiActExtract("<think>x</think>Sure, here it is:\n<result>Hallo Welt</result> trailing"))
        assertEquals("a\nb", aiActExtract("```markdown\na\nb\n```"))
        assertEquals("text", aiActExtract("Here is the text:\n\ntext"))
    }

    @Test fun protectedSpansRoundTripAndRejectLoss() {
        val note = "---\ntitle: x\n---\nHello <!-- fanotes-ink:abc --> world"
        val (masked, spans) = aiActMask(note)
        assertEquals(2, spans.size)
        assertTrue(!masked.contains("fanotes-ink"))
        assertEquals(note, aiActRestore(masked, spans))
        assertNull(aiActRestore(masked.replace("⟦P2⟧", ""), spans))
        assertNull(aiActRestore(masked + "⟦P2⟧", spans))
        assertNull(aiActRestore(masked + "⟦P9⟧", spans))
    }

    @Test fun promptNeverContainsMarkersAndKeepsContextClean() {
        val prepared = aiActPrepare(input("fix", "Hi <!-- fanotes-ink:abc --> there").copy(before = "<!-- fanotes-ink:zzz -->prior", after = "next"))
        assertTrue(!prepared.prompt.contains("fanotes-ink"))
        assertTrue(prepared.prompt.contains("⟦P1⟧"))
        assertTrue(prepared.prompt.contains("<before>prior</before>"))
    }

    @Test fun shorterAndLongerGetAWordTarget() {
        val forty = (0 until 40).joinToString(" ") { "wort$it" }
        assertTrue(aiActPrepare(input("shorter", forty)).prompt.contains("Write at most 20 words."))
        assertTrue(aiActPrepare(input("longer", forty)).prompt.contains("Write between 56 and 72 words."))
        assertTrue(!aiActPrepare(input("shorter", "kurz")).prompt.contains("Write at most"))
    }

    @Test fun editInterpretationBuildsDiffAndChecksStructure() {
        val inp = input("fix", "Ich habe ein Fehler gemacht. Ende.")
        val prepared = aiActPrepare(inp)
        val result = aiActInterpret(inp, prepared, "<result>Ich habe einen Fehler gemacht. Ende.</result>")
        val edit = result as AiActResult.Edit
        val hunks = aiActHunks(edit.segments)
        assertEquals(1, hunks.size)
        assertEquals(edit.text, aiActApply(edit.segments, hunks.map { it.id }.toSet()))
        assertEquals(inp.text, aiActApply(edit.segments, emptySet()))
        val broken = aiActInterpret(input("fix", "```\ncode\n```"), prepared, "<result>```\ncode</result>")
        assertTrue(broken is AiActResult.Error)
    }

    @Test fun markerLossIsRejected() {
        val inp = input("clarity", "A <!-- fanotes-ink:abc --> b")
        val prepared = aiActPrepare(inp)
        assertTrue(aiActInterpret(inp, prepared, "<result>A b</result>") is AiActResult.Error)
        assertTrue(aiActInterpret(inp, prepared, "<result>A ⟦P1⟧ b</result>") is AiActResult.Edit)
    }

    @Test fun partialAcceptAppliesOnlyChosenHunksInNote() {
        val original = "alpha beta\n\ngamma delta"
        val segments = aiActDiff(original, "ALPHA beta\n\ngamma DELTA")
        val hunks = aiActHunks(segments)
        assertEquals(2, hunks.size)
        val doc = "pre " + original + " post"
        assertEquals("pre ALPHA beta\n\ngamma delta post", aiActApplyInNote(doc, 4, segments, setOf(hunks[0].id)))
        assertEquals(doc, aiActApplyInNote(doc, 4, segments, emptySet()))
    }

    @Test fun structureRejectsContentLossAndLinksDropUnknown() {
        val inp = input("structure", "one two three four five six seven eight nine ten")
        val prepared = aiActPrepare(inp)
        assertTrue(aiActInterpret(inp, prepared, "<result>## H\none two</result>") is AiActResult.Error)
        assertEquals("Foo and Bar", aiActDropUnknownLinks("[[Foo]] and [[Bar]]", setOf("bar")).replace("[[Bar]]", "Bar"))
    }

    @Test fun cardsParseJsonAndLineFormat() {
        assertEquals(1, aiActParseCards("<result>{\"cards\":[{\"q\":\"What is X?\",\"a\":\"Y\"}]}</result>").size)
        val lines = aiActParseCards("Q: What is X?\nA: Y\nQ: Why?\nA: Because")
        assertEquals(2, lines.size)
    }

    @Test fun insertionGoesBeforeFamdBlock() {
        val doc = "text\n<!-- fanotes-famd:v1 {} -->"
        val at = aiActEndInsertionPoint(doc)
        assertEquals(4, at)
        assertTrue(aiActSpacedInsertion(doc, at, "x").startsWith("\n\nx"))
    }

    @Test fun customActionsStoreAndReject() {
        var n = 0
        val list = upsertAiActCustom(emptyList(), null, " My  action ", "Do it", AiActKind.EDIT) { "custom:id${n++}" }!!
        assertEquals("My action", list[0].title)
        assertNull(upsertAiActCustom(list, null, "", "x", AiActKind.EDIT) { "custom:z" })
        assertEquals(list, parseAiActCustom(aiActCustomJson(list)))
        assertNotNull(aiActById(list[0].id, list))
        assertTrue(parseAiActCustom("not json").isEmpty())
    }

    @Test fun readOnlyNotesTurnEditsIntoAnswers() {
        val def = aiActById("clarity")!!
        assertEquals(AiActKind.ANSWER, aiActEffectiveKind(def, false))
        assertTrue(!aiActAvailable(aiActById("structure")!!, false))
    }

    @Test fun cardsAreAppendedWithoutTouchingMetadata() {
        val cards = listOf(AiActCard("Was ist X?", "Y"))
        val doc = "# T\n\nText\n<!-- fanotes-famd:v1 {} -->"
        val out = aiActInsertCards(doc, cards)
        assertTrue(out.contains("## Lernfragen"))
        assertTrue(out.endsWith("<!-- fanotes-famd:v1 {} -->"))
        assertTrue(out.startsWith("# T\n\nText\n"))
        val again = aiActInsertCards(out, listOf(AiActCard("Zwei?", "B")))
        assertEquals(1, Regex("## Lernfragen").findAll(again).count())
        assertTrue(again.indexOf("Zwei?") > again.indexOf("Was ist X?"))
    }
}
