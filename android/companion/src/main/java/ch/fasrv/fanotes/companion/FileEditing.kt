package ch.fasrv.fanotes.companion

import android.content.Context
import android.graphics.Bitmap
import android.graphics.ImageDecoder
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.launch
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.VaultFiles
import ch.fasrv.fanotes.vault.extensionOf
import ch.fasrv.fanotes.vault.findConvertedOfficePdf
import ch.fasrv.fanotes.vault.isImageEditable
import ch.fasrv.fanotes.vault.isOfficeFile
import ch.fasrv.fanotes.vault.isTextFileName
import java.io.ByteArrayOutputStream
import java.io.File

/** How a library file is edited in the app. */
enum class FileEdit { Text, Image, Office }

/** The edit a library file of this [kind] and name offers, or null when it only has rename, move and delete. */
fun fileEditFor(kind: NoteKind, name: String): FileEdit? = when {
    kind == NoteKind.IMAGE && isImageEditable(name) -> FileEdit.Image
    kind != NoteKind.FILE -> null
    isTextFileName(name) -> FileEdit.Text
    isImageEditable(name) -> FileEdit.Image
    isOfficeFile(name) -> FileEdit.Office
    else -> null
}

/** Longest side of a decoded HEIC picture; bigger ones are scaled down before they become a worksheet. */
private const val HEIC_MAX_SIDE = 4096

/**
 * The bytes a picture is stored as in a worksheet: PNG, JPEG, WebP and GIF as they are, HEIC and HEIF decoded by the
 * device and re-encoded as JPEG. Returns the new file name too.
 */
internal fun worksheetImageBytes(file: File): Triple<String, ByteArray, String> {
    val extension = extensionOf(file.name)
    if (extension != ".heic" && extension != ".heif") return Triple(file.name, file.readBytes(), VaultFiles.mimeOf(file.name))
    val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
        decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
        val side = maxOf(info.size.width, info.size.height)
        if (side > HEIC_MAX_SIDE) {
            val scale = HEIC_MAX_SIDE.toFloat() / side
            decoder.setTargetSize((info.size.width * scale).toInt().coerceAtLeast(1), (info.size.height * scale).toInt().coerceAtLeast(1))
        }
    }
    try {
        val out = ByteArrayOutputStream()
        check(bitmap.compress(Bitmap.CompressFormat.JPEG, 92, out)) { "encode" }
        return Triple(file.nameWithoutExtension + ".jpg", out.toByteArray(), "image/jpeg")
    } finally { bitmap.recycle() }
}

/** Starts the edit that fits the file: the text editor, a handwriting note on a picture, or the converted Office PDF. */
fun CompanionModel.editFile(context: Context, path: String, kind: NoteKind) {
    when (fileEditFor(kind, path.substringAfterLast('/'))) {
        FileEdit.Text -> openFile(path)
        FileEdit.Image -> editImageAsNote(path)
        FileEdit.Office -> editOfficeFile(path)
        null -> openFileInAnotherApp(context, graph.root, graph.root.resolve(path))
    }
}

/**
 * Makes a desktop-compatible picture worksheet note beside the picture (the picture stays as it is) and opens it in
 * the handwriting editor.
 */
fun CompanionModel.editImageAsNote(path: String) {
    var created: String? = null
    perform(onSuccess = { created?.let { pendingEditorMode = "ink"; openNote(it) } }) {
        val folder = path.substringBeforeLast('/', "")
        val (name, bytes, mime) = try { worksheetImageBytes(graph.root.resolve(path)) } catch (error: java.io.IOException) { throw IllegalStateException(t(R.string.image_edit_failed)) }
        created = graph.store.importUniqueImageWorksheet(folder, name, bytes, mime)
        graph.engine.notifyLocalChange()
    }
}

/** Opens the PDF note the desktop made from a Word or PowerPoint file, or says how to get one. */
fun CompanionModel.editOfficeFile(path: String) {
    viewModelScope.launch {
        val pdf = kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { findConvertedOfficePdf(graph.vault, path) }
        if (pdf != null) openNote(pdf) else message = t(R.string.office_not_converted)
    }
}
