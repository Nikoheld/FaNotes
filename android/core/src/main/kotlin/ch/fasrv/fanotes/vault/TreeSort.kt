package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.desk.compareVaultEntries

/** Sidebar tree order: "name" (the default) or "modified" (newest first at every level). */
const val TREE_SORT_MODIFIED = "modified"

fun treeSortMode(setting: String?): String = if (setting == TREE_SORT_MODIFIED) TREE_SORT_MODIFIED else "name"

/**
 * Newest modification time inside a node. A file uses its own time, a folder the newest time of anything inside it
 * and its own time only when it holds nothing with a known time.
 */
fun nodeRecency(node: VaultNode): Long {
    if (node.kind != NoteKind.FOLDER) return node.modifiedAt
    val newest = node.children.maxOfOrNull(::nodeRecency) ?: 0L
    return if (newest > 0L) newest else node.modifiedAt
}

/**
 * The tree in the chosen order. Folders stay before files; "modified" puts the most recently edited entry first,
 * with the name order as the tie breaker. Only a display order: nothing on disk changes.
 */
fun sortVaultTree(nodes: List<VaultNode>, mode: String): List<VaultNode> {
    if (mode != TREE_SORT_MODIFIED) return nodes
    fun sorted(list: List<VaultNode>): List<VaultNode> = list
        .map { if (it.kind == NoteKind.FOLDER && it.children.isNotEmpty()) it.copy(children = sorted(it.children)) else it }
        .sortedWith { left, right ->
            val folders = (right.kind == NoteKind.FOLDER).compareTo(left.kind == NoteKind.FOLDER)
            if (folders != 0) return@sortedWith folders
            val recency = nodeRecency(right).compareTo(nodeRecency(left))
            if (recency != 0) recency
            else compareVaultEntries(left.kind == NoteKind.FOLDER, left.name, right.kind == NoteKind.FOLDER, right.name)
        }
    return sorted(nodes)
}
