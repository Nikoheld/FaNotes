package ch.fasrv.fanotes.schulnetz

import java.math.BigDecimal
import java.math.RoundingMode

/*
 * What a school's report has to look like to pass the semester. It differs by kind of school, so each connection has
 * its own rule. Sources (read December 2026):
 *  - Gymnasien Kanton Zürich, Promotionsreglement LS 413.251.1 § 9, and Fachmittelschulen LS 413.251.4 § 8: the doubled
 *    sum of the deviations below 4 is not larger than the sum above 4, and at most three marks are below 4. The first
 *    half is what the Aargau calls Pluspunkte, so the same number is shown.
 *  - Berufsmaturität, BMV SR 412.103.1 Art. 16 and 17: overall mark (mean of the report marks, one decimal) at least 4,
 *    at most two marks below 4, and together no more than 2 below 4. The Zürich HMS and IMS use the same limits.
 *  - The vocational school of an apprenticeship has no promotion by marks.
 */
enum class PromotionRule(val wire: String) {
    /** Pluspunkte as at the Aargau gymnasiums; shown without a verdict. */
    POINTS("points"),
    GYM_ZH("gym-zh"),
    BM("bm"),
    NONE("none");

    /** Points above and (doubled) below 4 decide or inform at this school. */
    val countsPoints: Boolean get() = this == POINTS || this == GYM_ZH

    companion object {
        fun of(raw: String?): PromotionRule? = entries.firstOrNull { it.wire == raw?.trim()?.lowercase() }
    }
}

/** TAM school codes whose kind is known; every other TAM school is taken for a gymnasium until the user says otherwise. */
private val BM_SCHOOLS = setOf("bmz")
private val VOCATIONAL_SCHOOLS = setOf("tbz", "abz", "bfsu")

fun defaultPromotionRule(provider: SchoolProvider, baseUrl: String): PromotionRule = when (provider) {
    SchoolProvider.SCHULNETZ -> PromotionRule.POINTS
    SchoolProvider.TAM -> when (tamSlug(baseUrl)) {
        in BM_SCHOOLS -> PromotionRule.BM
        in VOCATIONAL_SCHOOLS -> PromotionRule.NONE
        else -> PromotionRule.GYM_ZH
    }
}

/** The rule of a connection: the user's choice, else what its school usually is. */
fun SchoolConnection.promotionRule(): PromotionRule = PromotionRule.of(promotion) ?: defaultPromotionRule(provider, baseUrl)

/** The rules the settings offer for a connection, its usual points rule first. */
fun SchoolConnection.promotionChoices(): List<PromotionRule> =
    listOf(if (provider == SchoolProvider.TAM) PromotionRule.GYM_ZH else PromotionRule.POINTS, PromotionRule.BM, PromotionRule.NONE)

const val GYM_ZH_MAX_BELOW = 3
const val BM_MAX_BELOW = 2
const val BM_MAX_MISSING = 2.0

enum class PromotionProblem { POINTS, TOO_MANY_BELOW, AVERAGE, MISSING }

/** How a report with these marks would stand. [met] is null without marks and where no verdict is given. */
data class PromotionState(
    val rule: PromotionRule,
    val points: Double,
    val below: Int,
    /** Sum of what the marks below 4 miss to 4. */
    val missing: Double,
    /** Mean of the report marks, one decimal: the overall mark of the Berufsmaturität. */
    val overall: Double?,
    val problems: List<PromotionProblem>,
    val met: Boolean?,
)

/** Report marks are the course averages rounded to a half; sport does not count, as in [promotionTotals]. */
fun promotionState(rule: PromotionRule, courses: List<CourseSummary>): PromotionState {
    val marks = courses.filter { it.promotion }.mapNotNull { it.zeugnis }
    val points = promotionTotals(courses).total
    val low = marks.filter { it < 4.0 }
    val missing = low.sumOf { 4.0 - it }
    val overall = if (marks.isEmpty()) null else BigDecimal.valueOf(marks.sum()).divide(BigDecimal.valueOf(marks.size.toLong()), 1, RoundingMode.HALF_UP).toDouble()
    val problems = when (rule) {
        PromotionRule.GYM_ZH -> listOfNotNull(PromotionProblem.POINTS.takeIf { points < 0 }, PromotionProblem.TOO_MANY_BELOW.takeIf { low.size > GYM_ZH_MAX_BELOW })
        PromotionRule.BM -> listOfNotNull(
            PromotionProblem.AVERAGE.takeIf { overall != null && overall < 4.0 },
            PromotionProblem.MISSING.takeIf { missing > BM_MAX_MISSING },
            PromotionProblem.TOO_MANY_BELOW.takeIf { low.size > BM_MAX_BELOW },
        )
        else -> emptyList()
    }
    val judged = rule == PromotionRule.GYM_ZH || rule == PromotionRule.BM
    return PromotionState(rule, points, low.size, missing, overall, problems, if (!judged || marks.isEmpty()) null else problems.isEmpty())
}
