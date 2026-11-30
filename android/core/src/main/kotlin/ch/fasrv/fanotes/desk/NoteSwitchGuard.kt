package ch.fasrv.fanotes.desk

/**
 * Where the result of an asynchronous edit that was started for one note goes once it finishes.
 *
 * The editor holds exactly one note in memory. An import, a restore or a link placement suspends on IO; the user
 * may open another note meanwhile. Writing the result into the editor state then would put one note's text under
 * another note's path on the next save, so the result is applied to the open note only when it is still the note
 * the work was started for.
 */
enum class NoteEditRoute { OPEN_NOTE, SPLIT_NOTE, DISK, DROP }

fun noteEditRoute(openPath: String?, startedFor: String, canWriteDisk: Boolean = true, splitPath: String? = null): NoteEditRoute = when {
    openPath == startedFor -> NoteEditRoute.OPEN_NOTE
    // The split pane holds its own copy; a disk-only write would leave that copy stale and its next save would undo the edit.
    splitPath == startedFor -> NoteEditRoute.SPLIT_NOTE
    canWriteDisk -> NoteEditRoute.DISK
    else -> NoteEditRoute.DROP
}

/** True while [openPath] is still the note an asynchronous edit was started for. */
fun stillOpen(openPath: String?, startedFor: String): Boolean = openPath == startedFor

/**
 * Whether opening another note first writes the current note's pending edits. Only a reload that replaces the note
 * because the file changed on disk (sync, conflict resolution, a move) skips it: saving then would overwrite the
 * newer disk version or recreate the old path. Every other forced open (a new note, an import, a restore) still saves.
 */
fun savesBeforeOpen(replacesChangedFile: Boolean): Boolean = !replacesChangedFile
