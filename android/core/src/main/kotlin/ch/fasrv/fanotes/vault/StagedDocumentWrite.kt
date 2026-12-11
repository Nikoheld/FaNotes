package ch.fasrv.fanotes.vault

import java.io.InputStream
import java.io.OutputStream

/**
 * One target document in a folder of a provider that has no rename-over (the Storage Access Framework), seen by
 * [writeStaged]. The staging and backup documents live beside the target under fixed hidden `.tmp` names derived
 * from it, so the sync never sees them (`isSyncablePath` skips dot and `.tmp` names) and the next write of the same
 * target removes what a killed process left.
 */
interface StagedDocumentTarget {
    /** Removes the staging and backup documents of this target, if there are any. */
    fun clearLeftovers()

    /** Creates the empty staging document and opens it for writing. */
    fun openStaging(): OutputStream

    /** Reads the staging document back. */
    fun readStaging(): InputStream

    fun targetExists(): Boolean

    /** Renames the target to its backup name. False when the provider cannot rename (nothing changed then). */
    fun moveTargetToBackup(): Boolean

    /** Renames the backup back to the target name (after a failed swap). */
    fun restoreBackup(): Boolean

    /**
     * Renames the staging document to the target name. False when the provider cannot rename or stores another name
     * (the staging document then stays under its own name and is removed by the caller).
     */
    fun promoteStaging(): Boolean
}

/** What [writeStaged] did. */
enum class StagedWrite {
    /** The target now holds exactly the checked bytes. */
    WRITTEN,

    /** The provider cannot rename: nothing in the folder changed; the caller may fall back to another way. */
    UNSUPPORTED,
}

/**
 * Writes a large file into a folder without rename-over, never holding it in memory and never leaving it partial:
 * the bytes from [open] are streamed into a hidden staging document, read back and checked against [size] and
 * [sha256], and only then swapped in by renames (target to backup, staging to target, backup removed). A failure at
 * any step leaves the previous target (restored from its backup) and removes the staging document. A process killed
 * between the two renames leaves the target missing, never short: the sync then brings it back.
 *
 * For sync downloads only, whose complete bytes stay in the app's download cache until this returns. A note the
 * editor saves keeps the journaled in-place write ([WriteJournal]).
 */
fun writeStaged(target: StagedDocumentTarget, open: () -> InputStream, size: Long, sha256: String): StagedWrite {
    target.clearLeftovers()
    try {
        target.openStaging().use { output ->
            val written = open().use { input -> copyBounded(input, output, size) }
            output.flush()
            if (written != size) throw java.io.IOException("The download was shorter than expected")
        }
        val (actual, length) = target.readStaging().use { streamSha256(it) }
        if (actual != sha256 || length != size) throw java.io.IOException("The download did not read back intact")
        val existed = target.targetExists()
        if (existed && !target.moveTargetToBackup()) {
            target.clearLeftovers()
            return StagedWrite.UNSUPPORTED
        }
        if (!target.promoteStaging()) {
            if (existed && !target.restoreBackup()) throw java.io.IOException("The previous file could not be put back")
            target.clearLeftovers()
            return StagedWrite.UNSUPPORTED
        }
        target.clearLeftovers()
        return StagedWrite.WRITTEN
    } catch (error: Throwable) {
        // The staging document goes; a backup that was made is put back first.
        runCatching { if (!target.targetExists()) target.restoreBackup() }
        runCatching { target.clearLeftovers() }
        throw error
    }
}

/** The hidden name of a staging (`staging = true`) or backup document for [name], fixed per target. */
fun stagedDocumentName(name: String, staging: Boolean): String {
    val digest = java.security.MessageDigest.getInstance("SHA-256").digest(name.toByteArray(Charsets.UTF_8))
    val key = digest.take(8).joinToString("") { "%02x".format(it) }
    return if (staging) ".fanotes-download-$key.tmp" else ".fanotes-previous-$key.tmp"
}
