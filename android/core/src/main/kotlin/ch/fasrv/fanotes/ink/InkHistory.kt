package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import java.util.Collections
import java.util.IdentityHashMap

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
    private val ownBytes: Long = removed.sumOf { it.pointBytes + STROKE_REF_BYTES } + added.sumOf { it.pointBytes + STROKE_REF_BYTES } + 64L +
        (swap?.bytes ?: 0L)
    val bytes: Long get() = ownBytes + (swap?.foldedBytes ?: 0L)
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
    /** Folded ink that only this step keeps alive, or that it shares with older steps; only [FoldedInk] writes it. */
    var foldedBytes: Long = 0L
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

/**
 * [next], with every object and list that is equal in [old] taken from [old] itself. A section is compared with the one of
 * the same id, wherever it stood (another place in the list, parked in a folded one); anything else with what had its place.
 * Neither argument is changed. The result shares with both, so JSON of a document is never changed in place: whoever changes
 * extras takes a [ch.fasrv.fanotes.json.deepCopy] first.
 */
internal fun sharedExtras(old: JsonValue.Obj, next: JsonValue.Obj): JsonValue.Obj {
    if (old === next) return next
    val sections = HashMap<String, JsonValue>()
    fun find(list: JsonValue?) {
        for (entry in (list as? JsonValue.Arr)?.items.orEmpty()) {
            if (entry !is JsonValue.Obj) continue
            entry.string("id")?.let { sections.putIfAbsent(it, entry) }
            find((entry["hidden"] as? JsonValue.Obj)?.get("sections"))
        }
    }
    find(old["sections"])
    fun share(was: JsonValue?, now: JsonValue, isSections: Boolean): JsonValue {
        if (was === now) return now
        when (now) {
            is JsonValue.Obj -> {
                val from = (was as? JsonValue.Obj)?.fields ?: if (sections.isEmpty()) return now else null
                var same = from?.size == now.fields.size
                var mixed: LinkedHashMap<String, JsonValue>? = null
                for ((key, value) in now.fields) {
                    val then = from?.get(key)
                    val one = share(then, value, key == "sections")
                    if (one !== then && (one is JsonValue.Obj || one is JsonValue.Arr || one != then)) same = false
                    if (one !== value) (mixed ?: LinkedHashMap(now.fields).also { mixed = it })[key] = one
                }
                return if (same) was!! else mixed?.let { JsonValue.Obj(it) } ?: now
            }
            is JsonValue.Arr -> {
                val from = (was as? JsonValue.Arr)?.items
                if (from == null && !isSections) return now
                var same = from?.size == now.items.size
                var mixed: MutableList<JsonValue>? = null
                now.items.forEachIndexed { index, value ->
                    val then = from?.getOrNull(index)
                    val one = share((if (isSections) (value as? JsonValue.Obj)?.string("id")?.let(sections::get) else null) ?: then, value, false)
                    if (one !== then && (one is JsonValue.Obj || one is JsonValue.Arr || one != then)) same = false
                    if (one !== value) (mixed ?: ArrayList(now.items).also { mixed = it })[index] = one
                }
                return if (same) was!! else mixed?.let { JsonValue.Arr(it) } ?: now
            }
            else -> return now
        }
    }
    return share(old, next, false) as JsonValue.Obj
}

/**
 * Counts what the steps of [InkSession.pageStep] hold of folded ink. It lies in the page as JSON, some twenty times the heap of
 * the same strokes on the paper. Ink that the page in use has too costs nothing, and what several steps share counts once, for the
 * newest of them: that one is trimmed last, and only then the ink is free.
 */
internal class FoldedInk {
    /** A step came, or was undone or redone. */
    var stale = true
    private var counted: JsonValue? = null

    /** [page] has other section JSON than at the last count. */
    fun isNew(page: InkDocument): Boolean = page.extras["sections"] !== counted

    /** Renews [PageSwap.foldedBytes] of every page step; returns how much more they are together. */
    fun count(page: InkDocument, undo: List<InkChange>, redo: List<InkChange>): Long {
        val now = page.extras["sections"]
        if (!stale && now === counted) return 0L
        stale = false
        counted = now
        val seen = Collections.newSetFromMap(IdentityHashMap<JsonValue, Boolean>())
        // The strokes of the page are looked at one by one only when a step has others: a title or an edge leaves them alone.
        val later = ArrayList<JsonValue.Arr>()
        var listing = true
        fun held(value: JsonValue?, strokes: Boolean): Long {
            if (value is JsonValue.Obj) {
                if (!seen.add(value)) return 0L
                var bytes = OBJ_BYTES
                for ((key, one) in value.fields) bytes += ENTRY_BYTES + held(one, key == "strokes")
                return bytes
            }
            if (value is JsonValue.Arr) {
                if (!seen.add(value)) return 0L
                if (strokes && listing) { later += value; return 0L }
                if (strokes && later.isNotEmpty()) { val lists = later.toList(); later.clear(); for (list in lists) for (one in list.items) held(one, false) }
                var bytes = ARR_BYTES
                for (one in value.items) bytes += 4L + held(one, false)
                return bytes
            }
            return when (value) {
                is JsonValue.Num -> NUM_BYTES + value.raw.length
                is JsonValue.Str -> 24L + value.value.length
                else -> 0L
            }
        }
        held(now, false)
        listing = false
        var more = 0L
        fun step(change: InkChange) {
            val swap = change.swap?.takeIf { it.keys != null } ?: return
            val bytes = held(swap.document.extras["sections"], false)
            more += bytes - swap.foldedBytes
            swap.foldedBytes = bytes
        }
        for (at in undo.indices.reversed()) step(undo[at])
        for (at in redo.indices.reversed()) step(redo[at])
        return more
    }

    private companion object {
        /** A map with its table, a map entry, a list, a number with its text. */
        const val OBJ_BYTES = 152L
        const val ENTRY_BYTES = 40L
        const val ARR_BYTES = 56L
        const val NUM_BYTES = 68L
    }
}
