package ch.fasrv.fanotes.desk

/** Space a short notice keeps from the top, left and right edge of the page, in px. */
data class NoticeSpot(val top: Int, val left: Int, val right: Int)

/** A bar drawn over the page, in px of the page. */
data class BarBox(val left: Int, val top: Int, val right: Int, val bottom: Int)

/**
 * Where a notice covers no tools on a page [width] px wide: below the host's top row ([row] px, 0 without one), below a
 * bar that lies within [reach] px under it, and beside a side rail.
 */
fun noticeSpot(width: Int, row: Int, bar: BarBox?, vertical: Boolean, reach: Int): NoticeSpot {
    if (bar == null || bar.right <= bar.left || bar.bottom <= bar.top) return NoticeSpot(row, 0, 0)
    if (vertical) {
        return if (bar.left + bar.right < width) NoticeSpot(row, bar.right, 0) else NoticeSpot(row, 0, width - bar.left)
    }
    val inTheWay = bar.bottom > row && bar.top < row + reach
    return NoticeSpot(if (inTheWay) bar.bottom else row, 0, 0)
}
