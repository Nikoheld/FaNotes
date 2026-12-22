package ch.fasrv.fanotes

import ch.fasrv.fanotes.share.ShareNote
import ch.fasrv.fanotes.share.ShareTransport
import ch.fasrv.fanotes.share.buildShareFetch
import ch.fasrv.fanotes.share.parseSharePage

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
