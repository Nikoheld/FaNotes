package ch.fasrv.fanotes

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.net.Uri
import android.os.Binder
import android.os.Bundle
import android.os.ParcelFileDescriptor
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.stringify
import java.io.File
import java.io.FileNotFoundException

/**
 * The door for `fanotes-audit tablet` on a computer the owner connected and allowed (USB debugging). docs/AUDIT.md, "Android".
 *
 * Only the shell of adb gets in. The manifest asks for DUMP, which apps cannot ask the owner for, but the owner can give it to
 * one by adb. So the caller is looked at as well: anyone but the shell and root is refused before anything is read.
 *
 * `content://<app>.audit/status` says whether the access is on, `…/bundle` gives the report while it is ([AuditAccess]), the
 * method `off` ends it. Nothing here switches it on, takes a path or changes anything else.
 */
class AuditProvider : ContentProvider() {
    /** Runs before the app itself, on the main thread: nothing is made here. */
    override fun onCreate(): Boolean = true

    private fun onlyShell() {
        val caller = Binder.getCallingUid()
        if (caller != SHELL_UID && caller != ROOT_UID) throw SecurityException("Only for adb.")
    }

    private val graph: AppGraph? get() = (context?.applicationContext as? FaNotesApplication)?.graphOrNull

    private fun status(): String {
        val access = graph?.auditAccess
        val state = access?.state() ?: AuditAccess.State.OFF
        val session = access?.session?.value.takeIf { state != AuditAccess.State.OFF }
        return jsonObject(
            "format" to jsonString("fanotes-audit"), "state" to jsonString(state.name.lowercase()),
            "until" to session?.let { AuditAccess.number(it.until) }, "version" to session?.let { jsonString(installedAppVersion(requireNotNull(context))) },
        ).stringify()
    }

    override fun call(method: String, arg: String?, extras: Bundle?): Bundle {
        onlyShell()
        if (method == "off") graph?.auditAccess?.end("off")
        return Bundle().apply { putString("state", (graph?.auditAccess?.state() ?: AuditAccess.State.OFF).name.lowercase()) }
    }

    override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
        onlyShell()
        val app = context ?: throw FileNotFoundException("off")
        if (mode != "r") throw FileNotFoundException("read-only")
        return when (uri.path) {
            "/status" -> handOver(app) { it.writeText(status() + "\n") }
            "/bundle" -> {
                val graph = graph ?: throw FileNotFoundException("off")
                var given: ParcelFileDescriptor? = null
                val allowed = try {
                    graph.auditAccess.reading {
                        var bytes = 0L
                        given = handOver(app) { file -> file.outputStream().use { graph.deviceJournal.report(graph, it) }; bytes = file.length() }
                        bytes
                    }
                } catch (_: Exception) { given?.close(); throw FileNotFoundException("failed") }
                val file = given
                if (!allowed || file == null) { file?.close(); throw FileNotFoundException(if (graph.auditAccess.state() == AuditAccess.State.ON) "busy" else graph.auditAccess.state().name.lowercase()) }
                file
            }
            else -> throw FileNotFoundException("unknown")
        }
    }

    /** The file has no name any more when it is handed over: nothing of it stays, however the reading ends. */
    internal fun handOver(app: Context, write: (File) -> Unit): ParcelFileDescriptor {
        val folder = File(app.cacheDir, READ_FOLDER).apply { mkdirs() }
        val file = File.createTempFile(OWN, null, folder)
        try {
            write(file)
            return ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        } finally { file.delete() }
    }

    override fun getType(uri: Uri): String? = null
    override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null
    override fun insert(uri: Uri, values: ContentValues?): Uri? = null
    override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = 0
    override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = 0

    companion object {
        /** `android.os.Process.SHELL_UID` and `ROOT_UID`, fixed numbers of Android. */
        const val SHELL_UID = 2000
        const val ROOT_UID = 0
        internal const val READ_FOLDER = "audit-read"

        /** Starts the names of this start of the app, so that no clock decides what is left from an earlier one. */
        private val OWN = "read-${java.util.UUID.randomUUID()}-"

        /** What a killed process left. It runs beside a reading, so the folder and the files of this start stay. */
        internal fun clearEarlier(cacheDir: File) {
            File(cacheDir, READ_FOLDER).listFiles()?.filterNot { it.name.startsWith(OWN) }?.forEach { it.deleteRecursively() }
        }
    }
}
