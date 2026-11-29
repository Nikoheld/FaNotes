package ch.fasrv.fanotes.desk

/**
 * Where the result of an asynchronous edit that was started for one note goes once it finishes.
 *
 * The editor holds exactly one note in memory. An import, a restore or a link placement suspends on IO; the user
 * may open another note meanwhile. Writing the result into the editor state then would put one note's text under
 * another note's path on the next save, so the result is applied to the open note only when it is still the note
 * the work was started for.
 */
enum class NoteEditRoute { OPEN_NOTE, DISK, DROP }

fun noteEditRoute(openPath: String?, startedFor: String, canWriteDisk: Boolean = true): NoteEditRoute = when {
    openPath == startedFor -> NoteEditRoute.OPEN_NOTE
    canWriteDisk -> NoteEditRoute.DISK
    else -> NoteEditRoute.DROP
}

/** True while [openPath] is still the note an asynchronous edit was started for. */
fun stillOpen(openPath: String?, startedFor: String): Boolean = openPath == startedFor
