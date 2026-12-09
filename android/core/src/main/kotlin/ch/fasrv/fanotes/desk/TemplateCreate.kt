package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.vault.NoteStore

sealed interface TemplateCreateResult {
    data class Created(val path: String) : TemplateCreateResult
    /** A note of that name is already in the folder. */
    data object Exists : TemplateCreateResult
    /** Anything else (disk, conversion): the half-created note has been removed again. */
    data class Failed(val error: Throwable) : TemplateCreateResult
}

/** Creates a note from a template. Only a real name clash is reported as [TemplateCreateResult.Exists]. */
fun createNoteFromTemplate(store: NoteStore, folder: String, fileName: String, markdown: String): TemplateCreateResult {
    val created = try {
        store.createMarkdown(folder, fileName)
    } catch (error: IllegalStateException) {
        return TemplateCreateResult.Exists
    } catch (error: Exception) {
        return TemplateCreateResult.Failed(error)
    }
    return try {
        val note = store.readNote(created)
        store.save(note, note.document, markdown)
        TemplateCreateResult.Created(created)
    } catch (error: Exception) {
        runCatching { store.delete(created) }
        TemplateCreateResult.Failed(error)
    }
}
