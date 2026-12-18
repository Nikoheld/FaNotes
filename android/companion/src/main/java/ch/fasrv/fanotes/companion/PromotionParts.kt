package ch.fasrv.fanotes.companion

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.CheckCircle
import androidx.compose.material.icons.outlined.ErrorOutline
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.schulnetz.*

/** One grade list: the courses of a school with its promotion rule, or of all schools counted together ([rule] null). */
/** [key] is unique per list (the school's slot): two connections may carry the same label. */
data class GradeGroup(val label: String, val courses: List<CourseSummary>, val rule: PromotionRule?, val key: String = label)

/** "Promotion erfüllt · Gesamtnote 4,5", or what is missing. Null where the school gives no verdict by marks. */
internal fun promotionText(state: PromotionState): String? {
    val met = state.met ?: return null
    if (met) return listOfNotNull(t(R.string.promotion_met), overallText(state)).joinToString(" · ")
    val reasons = state.problems.map { problem ->
        when (problem) {
            PromotionProblem.POINTS -> t(R.string.promotion_reason_points)
            PromotionProblem.AVERAGE -> t(R.string.promotion_reason_average, uiMark(state.overall, 1))
            PromotionProblem.MISSING -> t(R.string.promotion_reason_missing, uiMark(state.missing, 1))
            PromotionProblem.TOO_MANY_BELOW -> t(R.string.promotion_reason_below, state.below, if (state.rule == PromotionRule.BM) BM_MAX_BELOW else GYM_ZH_MAX_BELOW)
        }
    }
    return t(R.string.promotion_not_met, reasons.joinToString(", "))
}

private fun overallText(state: PromotionState): String? =
    if (state.rule == PromotionRule.BM && state.overall != null) t(R.string.promotion_overall, uiMark(state.overall, 1)) else null

/** The verdict of a list's school; counted together, one line per school, because each school decides for itself. */
@Composable
internal fun PromotionLines(model: CompanionModel, group: GradeGroup) {
    val semantics = LocalCompanionSemantics.current
    val scheme = MaterialTheme.colorScheme
    val showPlus = model.desk.showPluspunkte
    val lines = remember(group, model.connections, showPlus) {
        val schools = if (group.rule != null) listOf(group) else model.schoolGroups(group.courses)
        schools.mapNotNull { school ->
            val state = promotionState(school.rule ?: PromotionRule.NONE, school.courses)
            when {
                group.rule != null -> promotionText(state)?.let { it to (state.met == true) }
                // The common average has no points of its own, so the school's are named here.
                school.rule?.countsPoints == true && showPlus -> {
                    val points = "${t(R.string.promotion_points_2)} ${uiPlus(state.points)}"
                    "${school.label}: ${listOfNotNull(points, promotionText(state)).joinToString(" · ")}" to (state.met ?: (state.points >= 0))
                }
                else -> promotionText(state)?.let { "${school.label}: $it" to (state.met == true) }
            }
        }
    }
    if (lines.isEmpty()) return
    Column(Modifier.fillMaxWidth().padding(top = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        lines.forEach { (text, met) ->
            Row(Modifier.semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Icon(if (met) Icons.Outlined.CheckCircle else Icons.Outlined.ErrorOutline, null, Modifier.size(18.dp), tint = if (met) semantics.success else scheme.error)
                Text(text, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurface)
            }
        }
    }
}

internal fun promotionRuleName(rule: PromotionRule): String = when (rule) {
    PromotionRule.POINTS -> t(R.string.promotion_rule_points)
    PromotionRule.GYM_ZH -> t(R.string.promotion_rule_gym)
    PromotionRule.BM -> t(R.string.promotion_rule_bm)
    PromotionRule.NONE -> t(R.string.promotion_rule_none)
}
