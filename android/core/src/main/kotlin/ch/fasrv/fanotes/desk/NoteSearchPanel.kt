package ch.fasrv.fanotes.desk

/** Count label of the in-note find bar: empty without a query, "Keine Treffer", or "3 / 12". */
fun noteSearchStatus(query: String, hitCount: Int, index: Int): String = when {
    query.trim().isEmpty() -> ""
    hitCount <= 0 -> "Keine Treffer"
    else -> "${index + 1} / $hitCount"
}

const val NOTE_SEARCH_EXCERPTS = 6

/** First hit shown in the excerpt list: two before the current hit, never past the end of the list. */
fun noteSearchExcerptStart(index: Int, hitCount: Int): Int {
    if (hitCount <= 0) return 0
    return (index - 2).coerceIn(0, maxOf(0, hitCount - 1))
}

/** The find bar is a single slim row; only the panel header of other editor menus stays. */
fun editorMenuHasHeader(menu: String?, @Suppress("UNUSED_PARAMETER") pdf: Boolean): Boolean = !(menu == "search" || menu == "pdf-search")
