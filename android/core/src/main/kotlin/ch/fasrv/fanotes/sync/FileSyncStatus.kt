package ch.fasrv.fanotes.sync

/**
 * Where one local file stands on its way to the sync server ([SyncEngine.fileSyncStatus]). "The file" is the version
 * on this device right now: a file changed after its upload is [Waiting] again until the new version is there.
 */
sealed interface FileSyncStatus {
    /** Not on the server yet. It goes up by itself as soon as [reason] is settled; nothing is lost meanwhile. */
    data class Waiting(val reason: FileSyncWait) : FileSyncStatus

    /** Being sent now. Both are encrypted bytes; [sentBytes] counts what went out, the server confirms with [Done]. */
    data class Uploading(val sentBytes: Long, val totalBytes: Long) : FileSyncStatus {
        val fraction: Float get() = if (totalBytes <= 0L) 0f else (sentBytes.toFloat() / totalBytes).coerceIn(0f, 1f)
    }

    /** The server confirmed exactly this version as [revision]: the account's other devices can fetch it. */
    data class Done(val revision: Long) : FileSyncStatus

    /** This version does not go up unless the user changes something. [message] says why, in the app's words (German). */
    data class Failed(val problem: FileSyncProblem, val message: String) : FileSyncStatus
}

/** Why a file still waits. */
enum class FileSyncWait {
    /** The next sync cycle takes it. */
    QUEUED,

    /** The last attempt did not reach the server; it is tried again. */
    OFFLINE,

    /** Nobody is signed in on this device. */
    SIGNED_OUT,

    /** Automatic sync is off, paused for memory, or the notes belong to another account: a manual sync is needed. */
    PAUSED,

    /** The note is open with unsaved edits, or a write of it was cut off. */
    BUSY,

    /** A `.fanote` waits until the account uses the new format. */
    FORMAT,
}

/** Why a file does not go up. */
enum class FileSyncProblem {
    /** There is no such file on this device. */
    MISSING,

    /** The file never syncs: a folder kept on this device, or a name that is local only (hidden, temporary). */
    NOT_SYNCED,

    /** Larger than the server takes. */
    TOO_LARGE,

    /** The account's storage is full. */
    QUOTA,

    /** The server's disk is short, not the account's storage. The note is safe here and goes up in a later cycle. */
    SERVER_FULL,

    /** Another file whose name differs only in the spelling of umlauts or accents is synced already. */
    DUPLICATE_NAME,

    /** The file cannot be read, or the note in it is damaged. */
    UNREADABLE,

    /** The server refused this file for another reason. It is tried again by every cycle. */
    REFUSED,
}
