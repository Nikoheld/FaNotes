package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.MensaFeed
import ch.fasrv.fanotes.schulnetz.mensaRefreshDue
import ch.fasrv.fanotes.schulnetz.parseMensaFeed
import java.io.File

/**
 * Keeps the last good Mensa response on disk; the state file (or, for an older install, the file's modification time) is the time it was fetched. A small state file
 * next to it remembers the last attempt and the failed attempts in a row, so a failed request is retried soon
 * (1, 2, 5, then 10 minutes) instead of waiting for the next time the app opens.
 */
class MensaStore(
    private val file: File,
    private val fetch: () -> String?,
    private val clock: () -> Long = System::currentTimeMillis,
) {
    constructor(file: File, client: SchulnetzClient) : this(file, { client.mensa() })

    private val stateFile = File(file.parentFile, file.name + ".state")

    /** The cached feed, or null when there is none. */
    fun cached(): MensaFeed? = runCatching { file.takeIf { it.isFile }?.readText()?.let(::parseMensaFeed) }.getOrNull()

    /** Last attempt (ms), failures in a row, last good fetch (ms; 0 = not recorded, then the file's time counts). */
    private data class State(val attempt: Long = 0L, val failures: Int = 0, val fetched: Long = 0L)

    private fun readState(): State = runCatching {
        val parts = stateFile.readText().trim().split(' ')
        State(parts[0].toLong(), parts[1].toInt(), parts.getOrNull(2)?.toLong() ?: 0L)
    }.getOrDefault(State())

    private fun writeState(state: State) {
        runCatching { stateFile.writeText("${state.attempt} ${state.failures} ${state.fetched}") }
    }

    /**
     * Fetches when the cache is due (see [mensaRefreshDue]) or [force]; any failure keeps the cache and is
     * remembered for the retry delay. Only one request runs at a time.
     */
    @Synchronized
    fun refresh(force: Boolean = false): MensaFeed? {
        val state = readState()
        val fetchedAt = state.fetched.takeIf { it > 0 } ?: file.takeIf { it.isFile }?.lastModified() ?: 0L
        val now = clock()
        val current = cached()
        if (!force && !mensaRefreshDue(current, fetchedAt, state.attempt, state.failures, now)) return current
        val good = runCatching {
            val body = fetch() ?: return@runCatching false
            val feed = parseMensaFeed(body)
            // An empty answer (the page could not be read) never replaces a good cache.
            if (feed == null || feed.days.isEmpty()) return@runCatching false
            val temporary = File(file.parentFile, file.name + ".tmp")
            temporary.writeText(body)
            if (!temporary.renameTo(file)) { file.writeText(body); temporary.delete() }
            true
        }.getOrDefault(false)
        writeState(State(now, if (good) 0 else (state.failures + 1).coerceAtMost(10), if (good) now else fetchedAt))
        return cached()
    }
}
