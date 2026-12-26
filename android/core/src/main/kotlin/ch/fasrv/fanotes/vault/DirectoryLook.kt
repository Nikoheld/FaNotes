package ch.fasrv.fanotes.vault

import java.io.IOException
import java.nio.file.AccessDeniedException
import java.nio.file.DirectoryIteratorException
import java.nio.file.Files
import java.nio.file.LinkOption
import java.nio.file.NoSuchFileException
import java.nio.file.NotDirectoryException
import java.nio.file.Path
import java.nio.file.attribute.BasicFileAttributes
import java.nio.file.attribute.FileTime

/** How often a folder that changes while it is read is read again before the look counts as failed. */
private const val LOOKS = 5

/** The temp files of [DirectoryVault]'s own writes. They come and go all the time and are nobody's note. */
private val OWN_TEMP = Regex("""^\.[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.tmp$""")

/**
 * Lists the folders of a [DirectoryVault] while other threads write, move and delete in it. An entry that vanishes
 * between the listing and its attributes may be deleted, or be a note that was just moved: then it can be missing under
 * its old and its new name. So the look is taken again until nothing went away during it. A list that may lack a note is
 * never returned: a folder that keeps changing, or one that cannot be read, throws an [IOException].
 */
internal class DirectoryLook(
    private val root: Path,
    /** Test seam: runs before an entry's attributes are read and before a folder is listed. */
    private val step: ((Path) -> Unit)?,
) {
    /** A folder that was listed: its time before that, and the names in it. */
    private class Seen(val changed: FileTime, val names: Set<String>)

    private var lost = false

    /** Every file below the root. */
    fun files(): List<VaultEntry> = look(deep = true) { found, seen -> folder(root, found, seen, deep = true) }

    /** The entries of one folder; none when it is not there. */
    fun entries(directory: Path): List<VaultEntry> = look(deep = false) { found, seen ->
        val isFolder = try {
            Files.readAttributes(directory, BasicFileAttributes::class.java).isDirectory
        } catch (error: AccessDeniedException) {
            throw error
        } catch (_: IOException) {
            false
        }
        if (isFolder) folder(directory, found, seen, deep = false)
    }

    private fun look(deep: Boolean, read: (MutableList<VaultEntry>, MutableMap<Path, Seen>) -> Unit): List<VaultEntry> {
        repeat(LOOKS) { time ->
            if (time > 0) Thread.sleep(10L * time)
            lost = false
            val found = ArrayList<VaultEntry>()
            val seen = LinkedHashMap<Path, Seen>()
            read(found, seen)
            // Until a check finds everything as it was read. New entries alone (an import) do not make the look fail.
            repeat(LOOKS) { if (!lost && !checkAgain(found, seen, deep)) return found }
            if (!lost) return found
        }
        throw IOException("Der Ordner konnte nicht gelesen werden.")
    }

    private fun folder(directory: Path, found: MutableList<VaultEntry>, seen: MutableMap<Path, Seen>, deep: Boolean) {
        val children: List<Path>
        try {
            step?.invoke(directory)
            val changed = Files.getLastModifiedTime(directory)
            children = childrenOf(directory)
            seen[directory] = Seen(changed, namesOf(children))
        } catch (error: IOException) {
            if (directory == root || !isGone(error)) throw error
            lost = true
            return
        }
        for (child in children) entry(child, found, seen, deep)
    }

    private fun entry(child: Path, found: MutableList<VaultEntry>, seen: MutableMap<Path, Seen>, deep: Boolean) {
        val own: BasicFileAttributes
        try {
            step?.invoke(child)
            own = Files.readAttributes(child, BasicFileAttributes::class.java, LinkOption.NOFOLLOW_LINKS)
        } catch (error: IOException) {
            if (!isGone(error)) throw error
            if (!OWN_TEMP.matches(child.fileName.toString())) lost = true
            return
        }
        // A link is listed as what it leads to; a walk takes a linked file and does not go into a linked folder.
        val target = if (!own.isSymbolicLink) own else try {
            Files.readAttributes(child, BasicFileAttributes::class.java)
        } catch (error: AccessDeniedException) {
            throw error
        } catch (_: IOException) {
            return // It leads nowhere.
        }
        if (deep && own.isDirectory) return folder(child, found, seen, deep = true)
        if (deep && !target.isRegularFile) return
        val path = root.relativize(child).toString().replace('\\', '/')
        found += VaultEntry(path, target.isDirectory, if (target.isRegularFile) target.size() else 0L, target.lastModifiedTime().toMillis())
    }

    /**
     * A note moved out of a folder that was still to be read into one that was read already is missed under both names,
     * and nothing fails. So a folder that changed since is listed once more: a new entry is added, a missing one means
     * a new look. Returns whether anything had changed.
     */
    private fun checkAgain(found: MutableList<VaultEntry>, seen: MutableMap<Path, Seen>, deep: Boolean): Boolean {
        var changed = false
        for ((directory, before) in seen.entries.map { it.toPair() }) {
            val time: FileTime
            val children = try {
                time = Files.getLastModifiedTime(directory)
                if (time == before.changed) continue
                childrenOf(directory)
            } catch (error: IOException) {
                if (!isGone(error)) throw error
                lost = true
                return true
            }
            changed = true
            val names = namesOf(children)
            if (!names.containsAll(before.names)) { lost = true; return true }
            seen[directory] = Seen(time, names)
            for (child in children) {
                val name = child.fileName.toString()
                if (name in names && name !in before.names) entry(child, found, seen, deep)
            }
        }
        return changed
    }

    private fun childrenOf(directory: Path): List<Path> = try {
        Files.newDirectoryStream(directory).use { it.toList() }
    } catch (error: DirectoryIteratorException) {
        throw error.cause ?: IOException(error)
    }

    private fun namesOf(children: List<Path>) = children.map { it.fileName.toString() }.filterNotTo(HashSet()) { OWN_TEMP.matches(it) }

    private fun isGone(error: IOException) = error is NoSuchFileException || error is NotDirectoryException
}

/** Deletes [target] with everything in it. What vanishes meanwhile is gone or was moved away, and is left alone. */
internal fun deleteTree(target: Path) {
    if (Files.isDirectory(target, LinkOption.NOFOLLOW_LINKS)) {
        val children = try {
            Files.newDirectoryStream(target).use { it.toList() }
        } catch (_: NoSuchFileException) {
            return
        } catch (error: DirectoryIteratorException) {
            throw error.cause ?: IOException(error)
        }
        children.forEach(::deleteTree)
    }
    Files.deleteIfExists(target)
}
