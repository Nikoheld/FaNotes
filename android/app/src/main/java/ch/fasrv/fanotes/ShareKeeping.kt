package ch.fasrv.fanotes

import ch.fasrv.fanotes.share.ShareNote
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.buildShareFetch
import ch.fasrv.fanotes.share.parseSharePage
import ch.fasrv.fanotes.share.tellsNoteApart
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.contentStamp
import ch.fasrv.fanotes.vault.looseContentFiles
import ch.fasrv.fanotes.vault.looseContentProof

/*
 * What [ShareService] keeps to tell a link's notes from others: the server's pages it has read, and the marks a folder
 * link holds of notes in the old format.
 */

/**
 * The page of a link as the server has it, read like the app's other reads of a link (no owner key) and only to compare
 * it. One answer is kept until this device uploads to the link again.
 */
internal class SharePages(private val transport: ShareTransport) {
    private val known = java.util.concurrent.ConcurrentHashMap<String, List<ShareNote>>()

    /** Null: no answer, or no page. That says nothing about the note. */
    fun of(id: String): List<ShareNote>? = known[id] ?: runCatching {
        val response = transport.exchange(buildShareFetch(id))
        if (response.status != 200) null else parseSharePage(response.body)
    }.getOrNull()?.also { known[id] = it }

    fun forget(id: String) {
        known.remove(id)
    }
}

/** The mark a folder link holds of a note in the old format ([ch.fasrv.fanotes.share.ShareHeld.mark]); empty: none. */
internal fun looseMark(note: ShareNote, proof: String?, stamp: String): String = when {
    tellsNoteApart(note) -> proof?.let { "#$it" }.orEmpty()
    stamp.isNotEmpty() -> "~$stamp"
    else -> ""
}

/** Every mark the files of the note at [file] could be held under right now. */
internal fun looseMarksAt(vault: VaultIo, file: String): Set<String> {
    val files = looseContentFiles(vault, file)
    return setOfNotNull(
        looseContentProof(vault, files)?.let { "#$it" },
        contentStamp(vault, files).takeIf { it.isNotEmpty() }?.let { "~$it" },
    )
}
