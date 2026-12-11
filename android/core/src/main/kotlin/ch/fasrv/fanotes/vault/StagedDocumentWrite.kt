package ch.fasrv.fanotes.vault

import java.io.File
import java.io.InputStream
import java.io.OutputStream

/**
 * One target document in a folder of a provider that has no rename-over (the Storage Access Framework), seen by
 * [writeStaged]. The staging and backup documents live beside the target under fixed hidden `.tmp` names derived
 * from it ([stagedDocumentName]), so the sync never sees them (`isSyncablePath` skips dot and `.tmp` names).
 */
interface StagedDocumentTarget {
    /** Removes the staging document of this target, if there is one. */
    fun deleteStaging()

    /** Creates the empty staging document and opens it for writing. */
    fun openStaging(): OutputStream

    /** Reads the staging document back. */
    fun readStaging(): InputStream

    fun targetExists(): Boolean

    fun backupExists(): Boolean

    /** Removes the backup. Only ever called while the target exists. */
    fun deleteBackup()

    /** Renames the target to its backup name. False when the provider cannot rename (nothing changed then). */
    fun moveTargetToBackup(): Boolean

    /** Renames the backup back to the target name. */
    fun restoreBackup(): Boolean

    /**
     * Renames the staging document to the target name. False when the provider cannot rename or stores another name
     * (the staging document then stays under its own name and is removed by the caller).
     */
    fun promoteStaging(): Boolean

    /** The target is about to be moved to its backup: recorded durably, so a process killed now is put right later. */
    fun swapStarted() {}

    /** The target is in place again and its backup gone: the record of [swapStarted] can go. */
    fun swapFinished() {}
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
 * any step leaves the previous target (restored from its backup) and removes the staging document.
 *
 * A process killed between the two renames leaves the target missing and its backup beside it. That is put right
 * before anything else looks at the folder: by [recoverStaged] at the start of the next write of the target, and for
 * every swap still recorded ([StagedSwapJournal]) first thing in each sync cycle and before the vault is listed. A backup whose target is missing is never
 * deleted, only renamed back, so the missing file never looks like a delete.
 *
 * For sync downloads only, whose complete bytes stay in the app's download cache until this returns. A note the
 * editor saves keeps the journaled in-place write ([WriteJournal]).
 */
fun writeStaged(target: StagedDocumentTarget, open: () -> InputStream, size: Long, sha256: String): StagedWrite {
    recoverStaged(target)
    try {
        target.openStaging().use { output ->
            val written = open().use { input -> copyBounded(input, output, size) }
            output.flush()
            if (written != size) throw java.io.IOException("The download was shorter than expected")
        }
        val (actual, length) = target.readStaging().use { streamSha256(it) }
        if (actual != sha256 || length != size) throw java.io.IOException("The download did not read back intact")
        val existed = target.targetExists()
        if (existed) {
            target.swapStarted()
            if (!target.moveTargetToBackup()) {
                target.swapFinished()
                target.deleteStaging()
                return StagedWrite.UNSUPPORTED
            }
        }
        if (!target.promoteStaging()) {
            if (existed) {
                if (!target.restoreBackup()) throw java.io.IOException("The previous file could not be put back")
                target.swapFinished()
            }
            target.deleteStaging()
            return StagedWrite.UNSUPPORTED
        }
        if (existed) {
            target.deleteBackup()
            target.swapFinished()
        }
        return StagedWrite.WRITTEN
    } catch (error: Throwable) {
        // The previous file goes back first; the staging document goes; a backup is removed only beside its target.
        runCatching { recoverStaged(target) }
        throw error
    }
}

/**
 * Puts a target right after an interrupted [writeStaged]: a missing target gets its backup back (the backup is never
 * deleted while its target is missing), a backup beside its target is a leftover and goes, and so does a staging
 * document. Throws when a backup cannot be renamed back (it then stays, and so does its record).
 */
fun recoverStaged(target: StagedDocumentTarget) {
    if (!target.targetExists() && target.backupExists() && !target.restoreBackup()) {
        throw java.io.IOException("The previous file could not be put back")
    }
    target.deleteStaging()
    if (target.targetExists()) {
        if (target.backupExists()) target.deleteBackup()
        target.swapFinished()
    } else if (!target.backupExists()) {
        // Neither target nor backup (deleted meanwhile): nothing to put back.
        target.swapFinished()
    }
}

/**
 * Swaps of [writeStaged] in progress, by vault path, in the app's own storage: one small record per target, written
 * before its target is renamed away and removed once it is back in place. Every record is settled ([recoverStaged])
 * first thing in each sync cycle and before the vault is listed; until then its path counts as an unfinished write.
 */
class StagedSwapJournal(private val dir: File) {
    private var known: MutableSet<String>? = null

    @Synchronized
    fun begin(path: String) {
        dir.mkdirs()
        writeFileAtomically(recordOf(path), path.toByteArray(Charsets.UTF_8))
        loaded().add(path)
    }

    @Synchronized
    fun finish(path: String) {
        recordOf(path).delete()
        loaded().remove(path)
    }

    @Synchronized
    fun pending(): List<String> = loaded().toList()

    /** A swap of [path] is not settled yet: its target may be missing while its backup holds the file. */
    @Synchronized
    fun isPending(path: String): Boolean = path in loaded()

    private fun loaded(): MutableSet<String> = known ?: dir.listFiles { file -> file.isFile && file.name.endsWith(".swap") }
        .orEmpty().mapNotNullTo(mutableSetOf()) { file ->
            runCatching { file.readText(Charsets.UTF_8) }.getOrNull()?.takeIf { it.isNotEmpty() }
        }.also { known = it }

    private fun recordOf(path: String): File {
        val digest = java.security.MessageDigest.getInstance("SHA-256").digest(path.toByteArray(Charsets.UTF_8))
        return File(dir, digest.take(16).joinToString("") { "%02x".format(it) } + ".swap")
    }
}

/** The hidden name of a staging (`staging = true`) or backup document for [name], fixed per target. */
fun stagedDocumentName(name: String, staging: Boolean): String {
    val digest = java.security.MessageDigest.getInstance("SHA-256").digest(name.toByteArray(Charsets.UTF_8))
    val key = digest.take(8).joinToString("") { "%02x".format(it) }
    return if (staging) ".fanotes-download-$key.tmp" else ".fanotes-previous-$key.tmp"
}

private val STAGING_NAME = Regex("""^(\.fanotes-download-[0-9a-f]{16})(?: \(\d{1,4}\))?\.tmp$""")

/**
 * Whether [name] is a staging document of [writeStaged] (also with the " (1)" a provider adds to a taken name). A backup
 * (`.fanotes-previous-*`) never is.
 */
fun isStagingDocumentName(name: String): Boolean = STAGING_NAME.matches(name)

/**
 * The staging documents [writeStaged] is writing right now, process-wide, by vault and folder. A process killed while a
 * download streamed into its staging document left it behind before any swap was recorded ([StagedSwapJournal]), so
 * nothing settled it. [sweep] removes such orphans found in a listing, never one a write is using. A staging document
 * is only ever a copy (the download stays in the app's cache until [writeStaged] returns), so removing one loses nothing.
 */
object StagingDocuments {
    private val active = HashMap<String, Int>()

    private fun key(vault: String, folder: String, stem: String) = "$vault\u0000$folder\u0000$stem"

    /** A write of [targetName] in [folder] of [vault] starts; hand the result to [end] once it returned. */
    @Synchronized
    fun begin(vault: String, folder: String, targetName: String): String {
        val key = key(vault, folder, stagedDocumentName(targetName, staging = true).removeSuffix(".tmp"))
        active[key] = (active[key] ?: 0) + 1
        return key
    }

    @Synchronized
    fun end(key: String) {
        val left = (active[key] ?: return) - 1
        if (left <= 0) active.remove(key) else active[key] = left
    }

    /**
     * Removes, with [delete], each staging document among [paths] (vault paths of one listing of [vault]) that no write is
     * using; other names are never passed to [delete]. Holds the lock while it deletes, so no write of it starts
     * meanwhile. Returns the paths removed.
     */
    @Synchronized
    fun sweep(vault: String, paths: Collection<String>, delete: (String) -> Boolean): Set<String> {
        val removed = HashSet<String>()
        for (path in paths) {
            val stem = STAGING_NAME.matchEntire(path.substringAfterLast('/'))?.groupValues?.get(1) ?: continue
            if (key(vault, path.substringBeforeLast('/', ""), stem) in active) continue
            if (runCatching { delete(path) }.getOrDefault(false)) removed += path
        }
        return removed
    }
}
