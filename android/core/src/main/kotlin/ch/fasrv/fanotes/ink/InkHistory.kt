package ch.fasrv.fanotes.ink

/**
 * Heap the undo history of one page may hold for strokes it alone keeps alive (estimated, shared strokes counted in
 * full). The newest step is always kept, however large.
 */
const val HISTORY_BUDGET_BYTES = 48L * 1024 * 1024

/** Most undo steps kept, whatever their size (each step is a few small arrays when it changed little). */
const val MAX_UNDO_STEPS = 5_000

/** Bytes counted per stroke reference of a step, besides its points. */
private const val STROKE_REF_BYTES = 48L

/**
 * One undo step as what it changed: the strokes it removed, at their indices in the list before ([removedAt], read at
 * page epoch [removedEpoch]), and the strokes it added, at their indices in the list after ([addedAt], epoch
 * [addedEpoch]). Undo drops the added and puts the removed back; redo the other way round. Nothing else of the page is
 * copied, so a step that adds one stroke to a page of a million points holds one stroke.
 */
internal class InkChange(
    val id: Long,
    val removedAt: IntArray,
    val removed: Array<InkStroke>,
    val removedEpoch: Int,
    val addedAt: IntArray,
    val added: Array<InkStroke>,
    val addedEpoch: Int,
    /** Set for a step of [InkSession.updateDocument]: the whole page on the other side of the step. */
    val swap: PageSwap? = null,
) {
    val bytes: Long = removed.sumOf { it.pointBytes + STROKE_REF_BYTES } + added.sumOf { it.pointBytes + STROKE_REF_BYTES } + 64L +
        (swap?.bytes ?: 0L)
}

/** The page (and its grow log) an [InkSession.updateDocument] step brings back; undo and redo trade it with the current one. */
internal class PageSwap(
    var document: InkDocument,
    var frameLog: List<FrameOp>,
    /**
     * Only for a step of [InkSession.pageStep]: the keys of [InkDocument.extras] the step changed. Undo and redo trade the ink,
     * the sheet and these; everything else, and paper the sheet gained since, stays. Null: the whole page as it was.
     */
    val keys: Set<String>? = null,
) {
    /** How many grows the page now in use had when it took this one's place: the later ones happened to this one, too. */
    var epoch: Int = 0
    var bytes: Long = 0L
}

/** Heap a swapped-out page holds beyond the page in use: its strokes that the other page does not share. */
internal fun pageSwapBytes(kept: InkDocument, current: InkDocument): Long {
    val shared = java.util.Collections.newSetFromMap(java.util.IdentityHashMap<InkStroke, Boolean>())
    shared.addAll(current.strokes)
    return kept.strokes.sumOf { if (it in shared) STROKE_REF_BYTES else it.pointBytes + STROKE_REF_BYTES } + 64L
}

/**
 * The [InkChange] that turns [before] into [after]. Strokes are matched by [InkStroke.id] (a page grow keeps it), so
 * the common prefix and suffix cost nothing; inside, a stroke kept by both lists stays out of the change. When the kept
 * strokes are not in the same order on both sides (or an id repeats), the whole differing range is recorded instead,
 * which is always correct.
 */
internal fun inkChange(id: Long, before: List<InkStroke>, beforeEpoch: Int, after: List<InkStroke>, afterEpoch: Int): InkChange {
    val shorter = minOf(before.size, after.size)
    var prefix = 0
    while (prefix < shorter && before[prefix].id == after[prefix].id) prefix++
    var suffix = 0
    while (suffix < shorter - prefix && before[before.size - 1 - suffix].id == after[after.size - 1 - suffix].id) suffix++
    val beforeEnd = before.size - suffix
    val afterEnd = after.size - suffix
    fun whole(): InkChange = InkChange(
        id,
        IntArray(beforeEnd - prefix) { prefix + it },
        Array(beforeEnd - prefix) { before[prefix + it] },
        beforeEpoch,
        IntArray(afterEnd - prefix) { prefix + it },
        Array(afterEnd - prefix) { after[prefix + it] },
        afterEpoch,
    )
    if (beforeEnd == prefix || afterEnd == prefix) return whole()
    val afterIds = HashSet<Long>(afterEnd - prefix)
    for (index in prefix until afterEnd) if (!afterIds.add(after[index].id)) return whole()
    val beforeIds = HashSet<Long>(beforeEnd - prefix)
    for (index in prefix until beforeEnd) if (!beforeIds.add(before[index].id)) return whole()
    val removedAt = ArrayList<Int>()
    val addedAt = ArrayList<Int>()
    // The kept strokes must come in the same order on both sides.
    var cursor = prefix
    for (index in prefix until beforeEnd) {
        val stroke = before[index]
        if (stroke.id !in afterIds) {
            removedAt += index
            continue
        }
        while (cursor < afterEnd && after[cursor].id !in beforeIds) {
            addedAt += cursor
            cursor++
        }
        if (cursor >= afterEnd || after[cursor].id != stroke.id) return whole()
        cursor++
    }
    while (cursor < afterEnd) {
        if (after[cursor].id in beforeIds) return whole()
        addedAt += cursor
        cursor++
    }
    return InkChange(
        id,
        removedAt.toIntArray(),
        Array(removedAt.size) { before[removedAt[it]] },
        beforeEpoch,
        addedAt.toIntArray(),
        Array(addedAt.size) { after[addedAt[it]] },
        afterEpoch,
    )
}
