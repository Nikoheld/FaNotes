package ch.fasrv.fanotes.desk

/**
 * Multi-select in the note list: pick several notes or folders, then move or delete them together.
 * Pure helpers so the rules (nesting, ranges, valid targets) are tested without a device.
 */

/** Adds the path, or removes it when it is already selected. Keeps pick order. */
fun toggleTreeSelection(selection: Set<String>, path: String): Set<String> =
    if (path in selection) selection - path else selection + path

/** Shift-click: every visible row between the anchor and the target, added to the selection. */
fun rangeTreeSelection(visible: List<String>, selection: Set<String>, anchor: String?, target: String): Set<String> {
    val to = visible.indexOf(target)
    val from = if (anchor == null) -1 else visible.indexOf(anchor)
    if (to < 0) return selection
    if (from < 0) return selection + target
    return selection + visible.subList(minOf(from, to), maxOf(from, to) + 1)
}

/** Drops selected paths that no longer exist (moved, deleted, synced away). */
fun pruneTreeSelection(selection: Set<String>, existing: Set<String>): Set<String> =
    selection.filterTo(linkedSetOf()) { it in existing }

/**
 * The entries an action really has to touch: a note inside a selected folder travels with
 * the folder, so it is not listed again. Result is sorted for a stable order.
 */
fun treeSelectionRoots(selection: Set<String>): List<String> {
    val paths = selection.map { it.replace('\\', '/').trim('/') }.filter { it.isNotEmpty() }.distinct()
    return paths.filter { path -> paths.none { other -> other != path && path.startsWith("$other/") } }.sorted()
}

/**
 * Folders every selected entry can move into: not a selected folder or one of its descendants.
 * A folder that already is the parent of one entry stays (the others still move into it).
 */
fun bulkMoveTargets(folders: List<String>, roots: List<String>): List<String> {
    val clean = roots.map { it.replace('\\', '/').trim('/') }
    return folders.map { it.replace('\\', '/').trim('/') }.filter { folder ->
        folder.isNotEmpty() && clean.none { root -> folder == root || folder.startsWith("$root/") } &&
            clean.any { root -> root.substringBeforeLast('/', "") != folder }
    }
}

/** Whether moving the root to the folder changes anything. */
fun bulkMoveNeeded(root: String, destFolder: String): Boolean =
    root.replace('\\', '/').trim('/').substringBeforeLast('/', "") != destFolder.replace('\\', '/').trim('/')

const val TREE_SELECT_START = "Mehrere auswählen"
const val TREE_SELECT_CLEAR = "Auswahl aufheben"
const val TREE_SELECT_MOVE = "Auswahl verschieben"
const val TREE_SELECT_DELETE = "Auswahl in den Papierkorb"
const val TREE_SELECT_BAR_DP = 44

private fun en(language: String) = language == "en"

fun treeSelectionCount(count: Int, language: String = ChromeText.language): String =
    if (en(language)) "$count selected" else if (count == 1) "1 ausgewählt" else "$count ausgewählt"

fun bulkDeleteMessage(count: Int, language: String = ChromeText.language): String = when {
    en(language) && count == 1 -> "Move 1 entry to the trash? You can restore it there."
    en(language) -> "Move $count entries to the trash? You can restore them there."
    count == 1 -> "1 Eintrag in den Papierkorb verschieben? Du kannst ihn dort wiederherstellen."
    else -> "$count Einträge in den Papierkorb verschieben? Du kannst sie dort wiederherstellen."
}

fun bulkTrashNotice(count: Int, language: String = ChromeText.language): String = when {
    en(language) -> if (count == 1) "1 entry moved to the trash." else "$count entries moved to the trash."
    count == 1 -> "1 Eintrag in den Papierkorb verschoben."
    else -> "$count Einträge in den Papierkorb verschoben."
}

fun bulkMoveNotice(count: Int, language: String = ChromeText.language): String = when {
    en(language) -> if (count == 1) "1 entry moved." else "$count entries moved."
    count == 1 -> "1 Eintrag verschoben."
    else -> "$count Einträge verschoben."
}
