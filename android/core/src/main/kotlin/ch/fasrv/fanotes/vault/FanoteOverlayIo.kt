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

    /** A worksheet or ink record that only an open working copy holds. */
    private fun sessionFileTarget(path: String): Target? {
        if (!path.startsWith(WORKSHEETS_DIR) && !path.startsWith(INK_ASSETS_DIR)) return null
        val workspace = workspace() ?: return null
        if (base.exists(path)) return null
        for (open in workspace.openPaths()) {
            val session = workspace.sessionIfOpen(open) ?: continue
            if (session.treeIo.exists(path)) return Target(session, session.treeIo, path)
        }
        return null
    }

    private fun target(path: String, open: Boolean = false): Target? {
        val normalized = normalize(path)
        return sidePagesTarget(normalized, open) ?: sessionFileTarget(normalized)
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

    override fun write(path: String, bytes: ByteArray) {
        val target = target(path, open = true)
        if (target?.session == null) return base.write(path, bytes)
        val workspace = workspace() ?: return base.write(path, bytes)
        if (target.session.readOnly || !workspace.writable) throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)
        target.io.write(target.path, bytes)
        workspace.markEdited(target.session)
    }

    override fun delete(path: String) {
        val target = target(path)
        if (target?.session == null) return base.delete(path)
        val workspace = workspace() ?: return base.delete(path)
        if (target.session.readOnly || !workspace.writable) throw IllegalStateException(FANOTE_READ_ONLY_MESSAGE)
        target.io.delete(target.path)
        workspace.markEdited(target.session)
    }
}
