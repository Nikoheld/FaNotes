package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.FAMD_EXTENSION
import ch.fasrv.fanotes.fanote.FANOTE_EXTENSION

/*
 * The vault as the apps' editors see it while `.fanote` notes are open. The editors read and write a few files by
 * path beside the note (FANOTE_FORMAT.md 7.1 "path mapping"): a PDF note's side pages at
 * `.fanotes/pdf-side/<note path>.famd`, worksheet records and pictures at `.fanotes/worksheets/<id>.*`, the ink
 * mirror at `.fanotes/assets/<id>.json`. For a `.fanote` those live in its working copy; everything else passes
 * through. Sync never goes through this overlay: it works on [base], the real files.
 */
class FanoteOverlayIo(val base: VaultIo, private val workspace: () -> FanoteWorkspace?) : VaultIo by base {
    private class Target(val session: FanoteSession?, val io: VaultIo, val path: String)

    /** `.fanotes/pdf-side/Bio/X.fanote.famd` -> the open session of `Bio/X.fanote`. */
    private fun sidePagesTarget(path: String, open: Boolean): Target? {
        if (!path.startsWith(PDF_SIDE_DIR) || !path.endsWith(FANOTE_EXTENSION + FAMD_EXTENSION, ignoreCase = true)) return null
        val workspace = workspace() ?: return null
        val notePath = path.removePrefix(PDF_SIDE_DIR).dropLast(FAMD_EXTENSION.length)
        val session = workspace.sessionIfOpen(notePath)
            ?: if (open && base.exists(notePath)) runCatching { workspace.open(notePath) }.getOrNull() else null
        session ?: return null
        return Target(session, session.treeIo, pdfSidePagesPath(session.pdfTreePath))
    }

    /**
     * Worksheet or ink records an open working copy holds. The working copy wins over a vault file of the same name:
     * a pack copies the pictures a note shows into its working copy and leaves the vault file for other notes, so
     * after that the note's text boxes and highlights must be read from and saved into the working copy, or they
     * would never reach the archive.
     */
    private fun sessionFileTargets(path: String): List<Target> {
        if (!path.startsWith(WORKSHEETS_DIR) && !path.startsWith(INK_ASSETS_DIR)) return emptyList()
        val workspace = workspace() ?: return emptyList()
        return workspace.openPaths().sorted().mapNotNull { open ->
            val session = workspace.sessionIfOpen(open) ?: return@mapNotNull null
            if (session.treeIo.exists(path)) Target(session, session.treeIo, path) else null
        }
    }

    private fun target(path: String, open: Boolean = false): Target? {
        val normalized = normalize(path)
        return sidePagesTarget(normalized, open) ?: sessionFileTargets(normalized).firstOrNull()
    }

    /** The file of [path] inside an open working copy (a picture a viewer loads by file), or null when it is a vault file. */
    fun sessionFileOf(path: String): java.io.File? = target(path)?.let { t -> t.session?.treeFile(t.path) }

    override fun read(path: String): ByteArray? = target(path, open = true)?.let { it.io.read(it.path) } ?: base.read(path)
    override fun readHead(path: String, maxBytes: Int): VaultHead? =
        target(path, open = true)?.let { it.io.readHead(it.path, maxBytes) } ?: base.readHead(path, maxBytes)
    override fun exists(path: String): Boolean = target(path, open = true)?.let { it.io.exists(it.path) } ?: base.exists(path)
    override fun size(path: String): Long = target(path, open = true)?.let { it.io.size(it.path) } ?: base.size(path)
    override fun mtime(path: String): Long = target(path, open = true)?.let { it.io.mtime(it.path) } ?: base.mtime(path)
    override fun openInput(path: String): java.io.InputStream? = target(path, open = true)?.let { it.io.openInput(it.path) } ?: base.openInput(path)
    override fun openSource(path: String): ch.fasrv.fanotes.fanote.FanoteSource? = base.openSource(path)

    /** Writes into the working copy of [target]'s note under its lock (never into one a pack is replacing). */
    private fun writeInto(workspace: FanoteWorkspace, target: Target, change: (VaultIo, String) -> Unit) {
        val notePath = target.session!!.path
        workspace.locked(notePath) {
            val live = workspace.sessionIfOpen(notePath)?.takeIf { !it.closed } ?: workspace.open(notePath)
            if (live.readOnly || !workspace.writable) throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)
            change(live.treeIo, target.path)
            workspace.markEdited(live)
        }
    }

    override fun write(path: String, bytes: ByteArray) {
        val normalized = normalize(path)
        val workspace = workspace() ?: return base.write(path, bytes)
        // A whole archive (a resolved conflict, the task list): not while a pack of its working copy writes it.
        if (isFanotePath(normalized)) return workspace.locked(normalized) { base.write(path, bytes) }
        sidePagesTarget(normalized, open = true)?.let { side -> return writeInto(workspace, side) { io, at -> io.write(at, bytes) } }
        val targets = sessionFileTargets(normalized)
        if (targets.isEmpty()) return base.write(path, bytes)
        if (targets.any { it.session!!.readOnly } || !workspace.writable) throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)
        // Every open note that shows this picture gets the change; the vault copy (other, legacy notes) too.
        for (target in targets) writeInto(workspace, target) { io, at -> io.write(at, bytes) }
        if (base.exists(normalized)) base.write(path, bytes)
    }

    override fun delete(path: String) {
        val normalized = normalize(path)
        val workspace = workspace() ?: return base.delete(path)
        sidePagesTarget(normalized, open = false)?.let { side -> return writeInto(workspace, side) { io, at -> io.delete(at) } }
        // A vault file goes as before; a record only working copies hold goes from the first one (as before).
        if (base.exists(normalized)) return base.delete(path)
        val target = sessionFileTargets(normalized).firstOrNull() ?: return base.delete(path)
        writeInto(workspace, target) { io, at -> io.delete(at) }
    }
}
