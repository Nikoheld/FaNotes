package ch.fasrv.fanotes.sync

import java.util.concurrent.ConcurrentHashMap
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test

/** Saving the state for one file while another one writes the record of its upload. */
class OpenSentRecordsTest {
    private val records = ConcurrentHashMap<String, String>()
    private val open = OpenSentRecords()

    @Test
    fun aRecordWrittenWhileOthersAreRemovedStays() = runBlocking {
        val ids = listOf("a", "b")
        for (id in ids) open.remember(id, 5) { records[id] = "sent on 5" }
        var again: Job? = null
        var other = ""
        // Both are settled. While the record of the first is being removed, the other file goes up again.
        open.forgetSettled({ ids.associateWith { 6L } }) { id ->
            if (again == null) {
                other = ids.single { it != id }
                val upload = launch(start = CoroutineStart.UNDISPATCHED) { open.remember(other, 6) { records[other] = "sent on 6" } }
                again = upload
                withTimeoutOrNull(300) { upload.join() }
            }
            records.remove(id)
        }
        again!!.join()
        assertEquals(mapOf(other to "sent on 6"), records.toMap())
        open.forgetSettled({ ids.associateWith { 7L } }) { records.remove(it) }
        assertEquals(emptyMap<String, String>(), records.toMap(), "settled in its turn")
    }

    @Test
    fun anUploadThatStartsWhileTheVersionsAreCopiedIsNotSettled() = runBlocking {
        open.remember("a", 5) { records["a"] = "sent on 5" }
        open.forgetSettled({
            val before = mapOf("a" to 5L)
            runBlocking { open.remember("a", 6) { records["a"] = "sent on 6" } }
            before
        }) { records.remove(it) }
        assertEquals(mapOf("a" to "sent on 6"), records.toMap())
    }

    @Test
    fun anUploadOnANewerVersionThanTheStateHasIsNotSettled() = runBlocking {
        // The server just told of a deletion at 9; the note is sent again on top of it, and the state still has 5.
        open.remember("a", 9) { records["a"] = "sent on 9" }
        open.forgetSettled({ mapOf("a" to 5L) }) { records.remove(it) }
        assertEquals(mapOf("a" to "sent on 9"), records.toMap())
        open.forgetSettled({ mapOf("a" to 10L) }) { records.remove(it) }
        assertEquals(emptyMap<String, String>(), records.toMap())
    }
}
