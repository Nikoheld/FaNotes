package ch.fasrv.fanotes

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import ch.fasrv.fanotes.vault.INCOMING_MAX_FILES
import java.io.File
import java.util.UUID

/**
 * Receives "Teilen" (`ACTION_SEND`, `ACTION_SEND_MULTIPLE`) and "Öffnen mit" (`ACTION_VIEW`) from other apps: a PDF
 * from mail, Teams or the browser, photos, Markdown or text. It copies what it was handed into the app cache while it
 * holds the read grant, then hands the copies to the one [MainActivity] (no second editor in the other app's task)
 * and closes. [MainActivity] turns them into notes ([FaNotesViewModel.importIncoming]).
 */
class ShareIntakeActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val source = intent
        if (source == null || savedInstanceState != null) {
            finish()
            return
        }
        Thread({
            val handoff = runCatching { copyIncoming(source) }.getOrNull()
            runOnUiThread {
                if (handoff != null) {
                    deliver(handoff)
                } else {
                    // Nothing could be read (no grant, a provider error): say so instead of closing without a word (A-57).
                    android.widget.Toast.makeText(applicationContext, ch.fasrv.fanotes.desk.ChromeText.ui(SHARE_UNREADABLE), android.widget.Toast.LENGTH_LONG).show()
                }
                finish()
            }
        }, "fanotes-share-intake").start()
    }

    /**
     * Normally the editor comes forward with the import (CLEAR_TOP). While the writing mode is open, that would
     * destroy its WebView in the middle of the save it starts on pause, so the editor window behind it imports the
     * files and the task comes forward as it is; the writing mode stays open with everything typed in it.
     */
    private fun deliver(handoff: Intent) {
        if (WritingActivity.openCount <= 0) {
            runCatching { startActivity(handoff) }
            return
        }
        if (!MainActivity.importInLiveWindow(handoff)) parked = handoff
        val task = runCatching {
            getSystemService(android.app.ActivityManager::class.java)?.appTasks?.firstOrNull {
                it.taskInfo?.baseActivity?.className == MainActivity::class.java.name
            }
        }.getOrNull()
        runCatching { task?.moveToFront() }
        android.widget.Toast.makeText(
            applicationContext,
            ch.fasrv.fanotes.desk.ChromeText.ui(SHARED_WHILE_WRITING),
            android.widget.Toast.LENGTH_LONG,
        ).show()
    }

    private fun copyIncoming(source: Intent): Intent? {
        val uris = when (source.action) {
            Intent.ACTION_VIEW -> listOfNotNull(source.data)
            Intent.ACTION_SEND -> listOfNotNull(streamExtra(source))
            Intent.ACTION_SEND_MULTIPLE -> streamListExtra(source)
            else -> emptyList()
        }.filter { ch.fasrv.fanotes.vault.isAcceptableIncomingUri(it.scheme, it.authority, setOf("$packageName.files")) }
        val text = if (source.action == Intent.ACTION_SEND || source.action == Intent.ACTION_SEND_MULTIPLE) source.getStringExtra(Intent.EXTRA_TEXT) else null
        if (uris.isEmpty() && text.isNullOrBlank()) return null
        val folder = File(cacheDir, INCOMING_DIR).apply { mkdirs() }
        // A long text does not fit between two screens of the app; it goes as a file, whole.
        val longText = text?.takeIf { it.length > SHARED_TEXT_MAX }?.let { long -> File(folder, UUID.randomUUID().toString()).apply { writeText(long) } }
        val paths = ArrayList<String>()
        val names = ArrayList<String>()
        val mimes = ArrayList<String>()
        var copied = 0L
        for ((index, uri) in uris.withIndex()) {
            // Over the limit: not taken, and counted as such.
            if (index >= INCOMING_MAX_FILES) { paths += ""; names += ""; mimes += ""; continue }
            val name = displayName(uri)
            val mime = contentResolver.getType(uri) ?: source.type.orEmpty()
            val copy = File(folder, UUID.randomUUID().toString())
            // Per-kind and per-share limits keep a big share from exhausting the heap on import (A-41).
            val limit = minOf(
                ch.fasrv.fanotes.vault.incomingMaxBytes(ch.fasrv.fanotes.vault.incomingKind(name, mime)),
                ch.fasrv.fanotes.vault.INCOMING_MAX_TOTAL_BYTES - copied,
            )
            val ok = runCatching { copyCapped(uri, copy, limit) }.getOrDefault(false)
            if (ok) copied += copy.length() else copy.delete()
            // An empty path marks a file that was too large or unreadable; the summary counts it.
            paths += if (ok) copy.path else ""
            names += name.orEmpty()
            mimes += mime
        }
        return Intent(this, MainActivity::class.java).apply {
            action = ACTION_IMPORT
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
            putStringArrayListExtra(EXTRA_PATHS, paths)
            putStringArrayListExtra(EXTRA_NAMES, names)
            putStringArrayListExtra(EXTRA_MIMES, mimes)
            if (!text.isNullOrBlank()) {
                if (longText == null) putExtra(EXTRA_TEXT, text) else putExtra(EXTRA_TEXT_PATH, longText.path)
                putExtra(EXTRA_SUBJECT, source.getStringExtra(Intent.EXTRA_SUBJECT))
            }
        }
    }

    private fun copyCapped(uri: Uri, target: File, limit: Long): Boolean {
        if (limit <= 0) return false
        val input = contentResolver.openInputStream(uri) ?: return false
        input.use { stream ->
            target.outputStream().use { out ->
                val buffer = ByteArray(256 * 1024)
                var total = 0L
                while (true) {
                    val read = stream.read(buffer)
                    if (read < 0) break
                    total += read
                    if (total > limit) return false
                    out.write(buffer, 0, read)
                }
            }
        }
        return true
    }

    private fun displayName(uri: Uri): String? = runCatching {
        contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { cursor ->
            if (cursor.moveToFirst()) cursor.getString(0) else null
        }
    }.getOrNull() ?: uri.lastPathSegment?.substringAfterLast('/')

    @Suppress("DEPRECATION")
    private fun streamExtra(source: Intent): Uri? =
        if (Build.VERSION.SDK_INT >= 33) source.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java) else source.getParcelableExtra(Intent.EXTRA_STREAM)

    @Suppress("DEPRECATION")
    private fun streamListExtra(source: Intent): List<Uri> =
        (if (Build.VERSION.SDK_INT >= 33) source.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java) else source.getParcelableArrayListExtra(Intent.EXTRA_STREAM))
            .orEmpty()

    companion object {
        const val ACTION_IMPORT = "ch.fasrv.fanotes.action.IMPORT_SHARED"
        private const val SHARED_TEXT_MAX = 200_000
        const val EXTRA_TEXT_PATH = "ch.fasrv.fanotes.extra.SHARED_TEXT_PATH"
        const val EXTRA_PATHS = "ch.fasrv.fanotes.extra.SHARED_PATHS"
        const val EXTRA_NAMES = "ch.fasrv.fanotes.extra.SHARED_NAMES"
        const val EXTRA_MIMES = "ch.fasrv.fanotes.extra.SHARED_MIMES"
        const val EXTRA_TEXT = "ch.fasrv.fanotes.extra.SHARED_TEXT"
        const val EXTRA_SUBJECT = "ch.fasrv.fanotes.extra.SHARED_SUBJECT"
        const val INCOMING_DIR = "incoming"
        const val SHARE_UNREADABLE = "Die geteilte Datei konnte nicht gelesen werden."
        const val SHARED_WHILE_WRITING = "In FaNotes importiert. Die Notiz ist offen, sobald du den Schreibmodus schliesst."

        /** A hand-off that arrived with the writing mode open but no editor window; the next one imports it. */
        @Volatile private var parked: Intent? = null

        fun takeParked(): Intent? = parked.also { parked = null }
    }
}
