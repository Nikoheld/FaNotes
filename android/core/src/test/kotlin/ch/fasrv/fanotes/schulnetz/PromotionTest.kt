package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

/** The promotion rules of the Zürich gymnasiums, the Berufsmaturität and the vocational schools. */
class PromotionTest {
    private fun report(vararg marks: Double, sport: Double? = null): List<CourseSummary> =
        courseSummaries(marks.mapIndexed { i, mark -> grade("Fach $i", mark) } + listOfNotNull(sport?.let { grade("Sport", it) }))

    private fun grade(name: String, mark: Double) = SchoolGrade("g-$name", name, name, name, "Test", "2026-11-02", mark, 1.0, true, null, "")

    private fun check(rule: PromotionRule, met: Boolean?, problems: List<PromotionProblem>, vararg marks: Double) {
        val state = promotionState(rule, report(*marks))
        assertEquals(problems, state.problems, marks.joinToString())
        assertEquals(met, state.met)
    }

    @Test fun zurichGymnasiumDoublesWhatIsMissingAndAllowsThreeBelowFour() {
        // Twice 1.0 missing against 2.0 above: just enough.
        check(PromotionRule.GYM_ZH, true, emptyList(), 3.0, 5.0, 5.0, 4.0)
        check(PromotionRule.GYM_ZH, false, listOf(PromotionProblem.POINTS), 3.0, 5.0, 4.5, 4.0)
        check(PromotionRule.GYM_ZH, true, emptyList(), 3.5, 3.5, 3.5, 6.0, 6.0)
        check(PromotionRule.GYM_ZH, false, listOf(PromotionProblem.TOO_MANY_BELOW), 3.5, 3.5, 3.5, 3.5, 6.0, 6.0)
    }

    @Test fun berufsmaturitaetNeedsAFourAtMostTwoLowMarksAndAtMostTwoMissing() {
        check(PromotionRule.BM, true, emptyList(), 3.0, 3.0, 5.0, 5.0)
        check(PromotionRule.BM, false, listOf(PromotionProblem.MISSING), 3.0, 2.5, 6.0, 6.0)
        check(PromotionRule.BM, false, listOf(PromotionProblem.TOO_MANY_BELOW), 3.5, 3.5, 3.5, 6.0)
        check(PromotionRule.BM, false, listOf(PromotionProblem.AVERAGE), 3.5, 4.0, 4.0, 4.0)
        // The overall mark is rounded to one decimal: 39.5 / 10 = 3.95 counts as 4.0.
        check(PromotionRule.BM, true, emptyList(), 3.5, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0, 4.0)
        assertEquals(4.0, promotionState(PromotionRule.BM, report(3.0, 3.0, 5.0, 5.0)).overall)
    }

    @Test fun theSameMarksPassAtOneSchoolAndNotAtTheOther() {
        // Two marks of 3: passes the BM (2.0 missing) but not the gymnasium (4.0 doubled against 3.0).
        val marks = report(3.0, 3.0, 5.0, 5.0, 5.0)
        assertEquals(true, promotionState(PromotionRule.BM, marks).met)
        assertEquals(false, promotionState(PromotionRule.GYM_ZH, marks).met)
    }

    @Test fun noVerdictWithoutMarksAtAVocationalSchoolOrForPlainPoints() {
        assertNull(promotionState(PromotionRule.BM, emptyList()).met)
        assertNull(promotionState(PromotionRule.NONE, report(3.0)).met)
        assertNull(promotionState(PromotionRule.POINTS, report(3.0)).met)
    }

    @Test fun sportDoesNotCount() {
        assertEquals(0, promotionState(PromotionRule.BM, report(4.0, 4.0, sport = 3.0)).below)
    }

    @Test fun eachSchoolStartsWithItsOwnRuleAndTheUserCanChangeIt() {
        fun tam(code: String) = defaultPromotionRule(SchoolProvider.TAM, "https://intranet.tam.ch/$code")
        assertEquals(PromotionRule.BM, tam("bmz"))
        assertEquals(PromotionRule.NONE, tam("tbz"))
        assertEquals(PromotionRule.GYM_ZH, tam("krm"))
        assertEquals(PromotionRule.POINTS, defaultPromotionRule(SchoolProvider.SCHULNETZ, AKSA_SCHULNETZ_BASE))
        val registry = ConnectionRegistry(listOf(SchoolConnection("aaaaaa", SchoolProvider.TAM, "TAM BMZ", "https://intranet.tam.ch/bmz", "")), "aaaaaa")
        val changed = registry.withPromotion("aaaaaa", PromotionRule.GYM_ZH)
        val read = parseConnectionRegistry(changed.toJson())!!
        assertEquals(PromotionRule.GYM_ZH, read.active!!.promotionRule())
        // Back to the usual rule stores nothing, so a later correction of the school list still reaches it.
        assertEquals("", changed.withPromotion("aaaaaa", PromotionRule.BM).active!!.promotion)
    }

    @Test fun countingGradesTogetherIsAChoiceOfTheCommonView() {
        val two = ConnectionRegistry(listOf(
            SchoolConnection("aaaaaa", SchoolProvider.TAM, "BMZ", "https://intranet.tam.ch/bmz", ""),
            SchoolConnection("bbbbbb", SchoolProvider.TAM, "TBZ", "https://intranet.tam.ch/tbz", "cbbbbbb"),
        ), "aaaaaa", together = true)
        assertEquals(false, two.mergesGrades)
        val one = parseConnectionRegistry(two.copy(oneAverage = true).toJson())!!
        assertEquals(true, one.mergesGrades)
        // The choice survives looking at one school on its own.
        assertEquals(false, one.activate("bbbbbb").mergesGrades)
        assertEquals(true, one.activate("bbbbbb").showAll().mergesGrades)
    }
}
