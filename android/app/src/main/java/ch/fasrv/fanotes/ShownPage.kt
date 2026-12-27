package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.applyFoldedEdit
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.desk.patchNoteTextField
import ch.fasrv.fanotes.desk.shiftFoldedLines
import ch.fasrv.fanotes.desk.writeNoteTextFields
import ch.fasrv.fanotes.famd.worksheetIdsFromMarkdown
import ch.fasrv.fanotes.ink.InkDocument
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.study.StudyAnnotation
import ch.fasrv.fanotes.study.readStudyAnnotations
import ch.fasrv.fanotes.study.writeStudyAnnotations
import ch.fasrv.fanotes.vault.OpenNote
import java.io.File

/** One opening of a note in a pane, from the moment it is shown until the pane shows something else. */
internal class ShownPage {
    /** Set when the pane turned to something else: the note as it was then, with what the page still sent for it. */
    var left: LeftNote? = null
    var changes = 0
    var saving = false
    /** Done once the pane shows another page. */
    val turned = kotlinx.coroutines.CompletableDeferred<Unit>()
}

internal data class LeftNote(
    /** The folder the note is in. It may be closed by now. */
    val home: AppGraph.BoundVault,
    val note: OpenNote,
    val text: String,
    val folds: Set<Int>,
    val document: InkDocument,
    /** The text boxes as last read from or saved to disk (see NoteStore.save). */
    val fields: List<NoteTextField>?,
) {
    fun withVisibleText(previous: String, next: String): LeftNote {
        if (previous == next) return this
        val full = if (folds.isEmpty()) next else applyFoldedEdit(text, folds, previous, next)
        return copy(note = note.copy(markdown = full, worksheets = worksheetIdsFromMarkdown(full)), text = full, folds = if (folds.isEmpty()) folds else shiftFoldedLines(text, full, folds))
    }

    fun withTextField(id: String, value: String): LeftNote {
        val before = parseNoteTextFields(note.payload.array("textFields"))
        val next = patchNoteTextField(before, id, text = value)
        return if (next == before) this else copy(note = note.copy(payload = writeNoteTextFields(note.payload, next)))
    }

    fun withStudy(before: List<StudyAnnotation>, next: List<StudyAnnotation>): LeftNote =
        if (next == before || readStudyAnnotations(note.payload) != before) this else copy(note = note.copy(payload = writeStudyAnnotations(note.payload, next)))
}

/** The note and page a picture is made for. It outlives a change of the open note, and as [text] the app itself. */
internal data class StudyTarget(val vault: String, val note: String, val page: Int) {
    fun text(): String = jsonObject("vault" to jsonString(vault), "note" to jsonString(note), "page" to jsonNumber(page.toDouble())).stringify()

    companion object {
        fun of(text: String?): StudyTarget? = runCatching {
            val saved = parseJson(text!!) as JsonValue.Obj
            StudyTarget(saved.string("vault")!!, saved.string("note")!!, saved.double("page")!!.toInt())
        }.getOrNull()
    }
}

/**
 * The photos of the camera on their way into a note. Beside each lies what it is for, written before the camera starts, so a
 * photo that could not be stored (a full disk, the app was killed) is tried again at the next start. It also waits here while
 * another folder than its own is open.
 */
internal class StudyPhotos(private val dir: File) {
    class Photo(val id: String, val file: File, val target: StudyTarget)

    private fun targetOf(file: File) = File(dir, file.name.removePrefix(TAKEN) + ".json")

    /** The empty file for the camera, or null when there is no room. */
    fun begin(target: StudyTarget): File? = runCatching {
        dir.mkdirs()
        val file = File(dir, "photo-${System.currentTimeMillis()}.jpg")
        targetOf(file).writeText(target.text())
        file
    }.getOrNull()

    private fun photo(file: File): Photo? = runCatching { StudyTarget.of(targetOf(file).readText()) }.getOrNull()?.let {
        Photo("an-" + file.name.removePrefix(TAKEN).removeSuffix(".jpg"), file, it)
    }

    /** The user kept the photo. The new name says so to the next start. */
    fun taken(file: File): Photo? {
        if (file.parentFile != dir || !file.isFile) return null
        val kept = File(dir, TAKEN + file.name)
        return photo(if (file.renameTo(kept)) kept else file)
    }

    fun waiting(): List<Photo> = dir.listFiles().orEmpty().filter { it.name.startsWith(TAKEN) }.sortedBy { it.name }.mapNotNull(::photo)

    fun drop(file: File) {
        if (file.parentFile != dir) return
        file.delete()
        targetOf(file).delete()
    }

    /** Removes what an interrupted camera left, but no photo the user kept, and not the one being taken ([keep]). */
    fun tidy(keep: String) {
        val files = dir.listFiles().orEmpty()
        val needed = files.filter { it.name.startsWith(TAKEN) || it.path == keep }.flatMap { listOf(it.name, targetOf(it).name) } + File(keep).name.let { listOf(it, "$it.json") }
        files.forEach { if (it.name !in needed) it.delete() }
    }

    private companion object {
        const val TAKEN = "taken-"
    }
}
