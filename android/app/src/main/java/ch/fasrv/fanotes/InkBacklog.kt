package ch.fasrv.fanotes

import ch.fasrv.fanotes.desk.DocSource
import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.recognition.PageReading
import ch.fasrv.fanotes.recognition.SEARCH_READER_VERSION
import java.io.File
import java.security.MessageDigest
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.first

/** The files the search index covers, as the last look at the vault found them. */
class IndexedSources(val vaultId: String, val list: List<DocSource>)

/** The handwriting of a note file. [key]: its name in the store of readings. */
class NoteInk(val famdText: String, val strokes: List<InkStroke>, val width: Double, val height: Double, val key: String)

/**
 * Reads the handwriting of notes nobody has opened, one page at a time while the user rests, so the search finds it
 * (`useBackgroundReading.ts` on the desktop).
 *
 * Only this device's store of readings and the search index are written, never a note. A file is looked at once: [done]
 * remembers it by path, size and time, and a page by its ink ([InkReadingStore]), so a start of the app repeats nothing.
 */
class InkBacklog(
    private val sources: StateFlow<IndexedSources?>,
    private val readings: InkReadingStore,
    private val done: DoneFiles,
    private val quiet: QuietInput,
    private val inkOf: suspend (IndexedSources, DocSource) -> NoteInk?,
    /** Returns once the line model is on the device. */
    private val awaitModel: suspend () -> Unit,
    private val read: suspend (NoteInk) -> PageReading,
    /** The search index takes the reading in. */
    private val publish: suspend (IndexedSources, DocSource, NoteInk) -> Unit,
    private val quietMs: Long = 8_000,
    private val shortestRestMs: Long = 1_000,
) {
    /** Ends when the reader fails on several pages in a row: it does not work here, the next start of the app tries again. */
    suspend fun run() {
        var failures = 0
        while (failures < FAILURES && !readings.full) {
            val files = sources.first { it != null }!!
            done.keepOnly(files)
            for (source in files.list) {
                if (sources.value !== files || failures >= FAILURES) break
                if (done.has(files, source)) continue
                if (readings.full) break
                quiet.rest(quietMs)
                val started = System.nanoTime()
                try {
                    val ink = inkOf(files, source)
                    if (ink != null) {
                        if (!readings.has(ink.key)) {
                            awaitModel()
                            // The open page may have been read meanwhile (`RecognitionController`).
                            quiet.whileQuiet(quietMs) { if (readings.has(ink.key)) null else read(ink) }?.let { readings.save(ink.key, it.transcript()) }
                            failures = 0
                        }
                        publish(files, source, ink)
                    }
                    done.add(files, source)
                    if (ink == null) continue
                } catch (error: CancellationException) {
                    throw error
                } catch (_: Exception) {
                    failures += 1
                    done.failed(files, source)
                }
                delay(((System.nanoTime() - started) / 1_000_000).coerceIn(shortestRestMs, 30_000))
            }
            if (failures < FAILURES && !readings.full) sources.first { it !== files }
        }
    }

    private companion object {
        const val FAILURES = 3
    }
}

/**
 * The files [InkBacklog] is through with, one short digest per line. It lies in the folder of the readings: whoever
 * deletes the readings deletes this too, and everything is read again.
 */
class DoneFiles(private val file: File) {
    private val marks: MutableSet<String> by lazy { LinkedHashSet(runCatching { file.readLines() }.getOrDefault(emptyList())) }

    private fun mark(files: IndexedSources, source: DocSource): String =
        MessageDigest.getInstance("SHA-256")
            .digest("$SEARCH_READER_VERSION\u0000${files.vaultId}\u0000${source.path}\u0000${source.signature}".toByteArray())
            .take(12).joinToString("") { "%02x".format(it) }

    fun has(files: IndexedSources, source: DocSource) = mark(files, source) in marks

    fun add(files: IndexedSources, source: DocSource) = append(mark(files, source))

    /** A file that fails twice is left alone until it changes. */
    fun failed(files: IndexedSources, source: DocSource) {
        val mark = mark(files, source)
        append(if ("?$mark" in marks) mark else "?$mark")
    }

    private fun append(line: String) {
        if (marks.add(line)) runCatching {
            file.parentFile?.mkdirs()
            file.appendText("$line\n")
        }
    }

    /** Every version of a file leaves a line: the old ones go once they are most of the list. */
    fun keepOnly(files: IndexedSources) {
        if (marks.size <= files.list.size * 2 + 1_000) return
        val live = files.list.mapTo(HashSet()) { mark(files, it) }
        marks.retainAll { it.removePrefix("?") in live }
        runCatching { file.writeText(marks.joinToString("") { "$it\n" }) }
    }
}
