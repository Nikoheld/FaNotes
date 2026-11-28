package ch.fasrv.fanotes.desk

/** Enter in the in-note search field: next hit, Shift+Enter previous hit, nothing when there are no hits. */
fun noteSearchEnterStep(shift: Boolean, hitCount: Int): Int = when {
    hitCount <= 0 -> 0
    shift -> -1
    else -> 1
}
