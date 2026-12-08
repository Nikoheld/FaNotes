package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.io.IOException
import java.util.concurrent.TimeUnit
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/*
 * Streaming and error handling for the AI providers on Android. The same rules as the desktop
 * (fanotes/electron/aiProviders.mjs): native streaming (SSE / NDJSON), cancel, retry with backoff on 429/5xx,
 * precise failures, reasoning removed. Plain JVM code so it is tested with a fake server (AiStreamTest).
 */

/** Why a provider call failed. The message of [AiProviderException] is a German sentence the UI translates. */
enum class AiFailure {
    Unreachable, Unauthorized, NoCredit, RateLimit, ModelMissing, NoModel, LoadFailed, Timeout, Stalled, Cancelled,
    ContextTooLong, NotVision, BadResponse, Empty, ReasoningOnly, Truncated, ServerError, Http, NoModels, BadUrl,
}

class AiProviderException(val failure: AiFailure, val provider: String, val status: Int = 0, val detail: String = "") :
    IllegalArgumentException(aiFailureText(failure, provider))

private fun isLocalProvider(provider: String) = provider == "lmstudio" || provider == "ollama" || provider == "opencode"

/** The same sentences as the desktop (aiErrors.mjs), so one English catalog serves both. */
fun aiFailureText(failure: AiFailure, provider: String): String {
    val local = isLocalProvider(provider)
    val lm = provider == "lmstudio"
    return when (failure) {
        AiFailure.Unreachable -> when {
            lm -> "LM Studio läuft nicht oder ist unter dieser Adresse nicht erreichbar. Starte den LM-Studio-Server (Developer, Status: Running) und prüfe Adresse und Port."
            local -> "Der lokale Server läuft nicht oder ist unter dieser Adresse nicht erreichbar. Starte ihn und prüfe Adresse und Port."
            else -> "Der Anbieter ist nicht erreichbar. Prüfe die Internetverbindung und versuche es noch einmal."
        }
        AiFailure.Unauthorized -> when {
            lm -> "LM Studio hat den API-Token abgelehnt. Trage den Token aus LM Studio (Developer, Server-Einstellungen) ein oder schalte die Authentifizierung dort aus."
            local -> "Der Server verlangt eine Anmeldung oder lehnt Token oder Passwort ab. Prüfe die Zugangsdaten."
            else -> "Der Anbieter lehnt den API-Schlüssel ab. Prüfe den Schlüssel und seine Berechtigungen."
        }
        AiFailure.NoCredit -> "Beim Anbieter ist kein Guthaben oder Kontingent mehr verfügbar. Prüfe Abrechnung und Limits im Konto des Anbieters."
        AiFailure.RateLimit -> "Der Anbieter hat zu viele Anfragen erhalten. Warte einen Moment und versuche es noch einmal."
        AiFailure.ServerError -> "Der Anbieter meldet einen Serverfehler. Versuche es später noch einmal."
        AiFailure.ModelMissing -> "Das gewählte Modell gibt es beim Anbieter nicht (mehr) oder dein Zugang darf es nicht nutzen. Lade die Modellliste neu und wähle ein anderes Modell."
        AiFailure.NoModel -> if (lm) {
            "In LM Studio ist kein Modell geladen. Lade ein Modell in LM Studio oder aktiviere dort „Just-in-Time-Laden“."
        } else {
            "Auf dem Server ist kein Modell geladen. Lade ein Modell und versuche es noch einmal."
        }
        AiFailure.LoadFailed -> "Der Server konnte das Modell nicht laden. Prüfe, ob genug Arbeitsspeicher frei ist."
        AiFailure.Timeout -> "Der Anbieter hat nicht rechtzeitig geantwortet. Ein lokales Modell lädt eventuell noch; versuche es später noch einmal."
        AiFailure.Stalled -> "Der Anbieter hat die Antwort mittendrin abgebrochen. Versuche es noch einmal."
        AiFailure.Cancelled -> "Die Anfrage wurde abgebrochen."
        AiFailure.ContextTooLong -> "Die Notiz ist länger als der Kontext des Modells. Wähle ein Modell mit größerem Kontext, erhöhe dort die Kontextlänge oder bearbeite einen kleineren Teil."
        AiFailure.NotVision -> "Das gewählte Modell kann keine Bilder lesen. Wähle ein Modell mit Bildunterstützung (Vision) oder markiere Text statt Handschrift."
        AiFailure.BadResponse -> "Der Anbieter hat keine gültige Antwort geliefert."
        AiFailure.Empty -> "Der Anbieter hat keine Antwort geliefert."
        AiFailure.ReasoningOnly -> "Das Modell hat seine ganze Antwortlänge zum Nachdenken verbraucht. Wähle ein Modell ohne langes Nachdenken oder erhöhe dort das Token-Limit."
        AiFailure.Truncated -> "Die Antwort wurde am Token-Limit abgeschnitten und ist unvollständig. Bearbeite einen kleineren Teil oder wähle ein Modell mit längerer Ausgabe."
        AiFailure.NoModels -> when {
            lm -> "LM Studio ist erreichbar, aber es wurde kein Sprachmodell gefunden. Lade zuerst ein LLM in LM Studio herunter."
            local -> "Der Server ist erreichbar, aber es wurde kein Sprachmodell gefunden. Lade zuerst ein Modell herunter."
            else -> "Der Anbieter ist erreichbar, aber es wurde kein Sprachmodell gefunden."
        }
        AiFailure.BadUrl -> if (lm) {
            "Gib eine vollständige LM-Studio-Adresse wie http://127.0.0.1:1234 ein."
        } else {
            "Gib eine vollständige Server-Adresse wie http://127.0.0.1:1234 ein."
        }
        AiFailure.Http -> "Der Anbieter hat die Anfrage abgelehnt."
    }
}

/** Every sentence [aiFailureText] can produce, for the English catalog check. */
fun allAiFailureTexts(): Set<String> =
    AiFailure.entries.flatMap { failure -> listOf("lmstudio", "ollama", "openai").map { aiFailureText(failure, it) } }.toSet()

fun classifyAiHttpFailure(status: Int, detail: String, hadImage: Boolean = false): AiFailure {
    val text = detail.lowercase()
    if (status == 401 || status == 403) {
        return if (Regex("(billing|credit|quota|payment|insufficient|exceeded your current)").containsMatchIn(text)) AiFailure.NoCredit else AiFailure.Unauthorized
    }
    if (status == 402 || Regex("(insufficient[_ ]quota|exceeded your current quota|credit balance|out of credits?|billing|payment required|quota exceeded)").containsMatchIn(text)) return AiFailure.NoCredit
    if (Regex("(context[_ ]length|context window|n_ctx|exceeds the (available )?context|prompt is too long|input is too long|maximum number of tokens|input token count|too many tokens|tokens to keep|reduce the length)").containsMatchIn(text)) return AiFailure.ContextTooLong
    if (hadImage && Regex("(image|vision|multimodal|mmproj|modalit)").containsMatchIn(text)) return AiFailure.NotVision
    if (Regex("no models? (are |is )?loaded|no model is currently loaded|model is not loaded").containsMatchIn(text)) return AiFailure.NoModel
    if (Regex("failed to load|error loading model|insufficient (system )?(memory|resources)|not enough memory|requires more system memory").containsMatchIn(text)) return AiFailure.LoadFailed
    if (status == 429 || Regex("rate[_ ]limit|too many requests").containsMatchIn(text)) return AiFailure.RateLimit
    if (status == 404 || Regex("model[^.]*(not found|does not exist|unknown|cannot be found|not supported)|(not found|unknown)[^.]*model").containsMatchIn(text)) return AiFailure.ModelMissing
    if (status >= 500) return AiFailure.ServerError
    return AiFailure.Http
}

// ---- reasoning ----------------------------------------------------------------------------------------------

private const val REASONING_TAGS = "(?:think|thinking|thought|reasoning)"
private val CLOSED_BLOCK = Regex("<($REASONING_TAGS)>[\\s\\S]*?</\\1>", RegexOption.IGNORE_CASE)
private val OPEN_BLOCK = Regex("<$REASONING_TAGS>[\\s\\S]*$", RegexOption.IGNORE_CASE)
private val ORPHAN_CLOSE = Regex("^[\\s\\S]*?</$REASONING_TAGS>", RegexOption.IGNORE_CASE)
private val ANY_CLOSE = Regex("</$REASONING_TAGS>", RegexOption.IGNORE_CASE)
private val PARTIAL_TAG = Regex("</?[a-zA-Z]*$")
private val TAG_PREFIXES = listOf("think", "thinking", "thought", "reasoning").flatMap { listOf("<$it", "</$it") }

/** Removes `<think>` style blocks anywhere, an unterminated trailing block and an orphan closing tag. */
fun stripReasoning(value: String): String {
    var text = CLOSED_BLOCK.replace(value, "")
    text = OPEN_BLOCK.replace(text, "")
    if (ANY_CLOSE.containsMatchIn(text)) text = ORPHAN_CLOSE.replace(text, "")
    return text.trim()
}

/** For text that is still arriving: also hides a half-received tag at the end. */
fun visibleStreamText(raw: String): String {
    val text = stripReasoning(raw)
    val partial = PARTIAL_TAG.find(text) ?: return text
    val candidate = partial.value.lowercase()
    return if (TAG_PREFIXES.any { it.startsWith(candidate) }) text.substring(0, partial.range.first).trimEnd() else text
}

// ---- incremental parsers ------------------------------------------------------------------------------------

/** `text/event-stream`: feed text, get one `data:` payload per event. */
class AiSseParser(private val onData: (String) -> Unit) {
    private val buffer = StringBuilder()

    fun push(chunk: String) {
        buffer.append(chunk)
        while (true) {
            val match = Regex("\r?\n\r?\n").find(buffer) ?: break
            flush(buffer.substring(0, match.range.first))
            buffer.delete(0, match.range.last + 1)
        }
    }

    fun end() {
        if (buffer.isNotBlank()) flush(buffer.toString())
        buffer.setLength(0)
    }

    private fun flush(block: String) {
        val data = block.split(Regex("\r?\n")).filter { it.startsWith("data:") }
            .joinToString("\n") { it.removePrefix("data:").removePrefix(" ") }
        if (data.isNotEmpty()) onData(data)
    }
}

/** Newline-delimited JSON (Ollama). */
class AiNdjsonParser(private val onLine: (String) -> Unit) {
    private val buffer = StringBuilder()

    fun push(chunk: String) {
        buffer.append(chunk)
        while (true) {
            val newline = buffer.indexOf("\n")
            if (newline < 0) break
            flush(buffer.substring(0, newline))
            buffer.delete(0, newline + 1)
        }
    }

    fun end() {
        flush(buffer.toString())
        buffer.setLength(0)
    }

    private fun flush(line: String) {
        if (line.isNotBlank()) onLine(line.trim())
    }
}

// ---- reading provider events --------------------------------------------------------------------------------

class AiStreamState {
    val raw = StringBuilder()
    val reasoning = StringBuilder()
    var finish = ""
    var inputTokens: Int? = null
    var outputTokens: Int? = null
}

private fun normalizeFinish(value: String?): String = when (value?.lowercase()) {
    "length", "max_tokens", "max_output_tokens" -> "length"
    null -> ""
    else -> value.lowercase()
}

private fun errorMessage(root: JsonValue.Obj): String =
    root.obj("error")?.string("message") ?: root.string("error") ?: root.string("message").orEmpty()

private fun JsonValue.Obj.int(key: String): Int? = double(key)?.toInt()

/** Folds one event (SSE `data`, NDJSON line, or the whole JSON) into [state]. Throws [AiProviderException] for error events. */
fun readAiEvent(provider: String, root: JsonValue.Obj, state: AiStreamState) {
    when (provider) {
        "ollama" -> {
            root.string("error")?.let { throw AiProviderException(classifyAiHttpFailure(0, it), provider, 0, it.take(300)) }
            val message = root.obj("message")
            message?.string("content")?.let { state.raw.append(it) }
            message?.string("thinking")?.let { state.reasoning.append(it) }
            if (root.bool("done") == true) {
                state.finish = normalizeFinish(root.string("done_reason"))
                state.inputTokens = root.int("prompt_eval_count")
                state.outputTokens = root.int("eval_count")
            }
        }
        "openai" -> {
            when (root.string("type")) {
                "response.output_text.delta" -> root.string("delta")?.let { state.raw.append(it) }
                "response.reasoning_summary_text.delta", "response.reasoning_text.delta" -> root.string("delta")?.let { state.reasoning.append(it) }
                "response.completed", "response.incomplete" -> {
                    val response = root.obj("response")
                    state.finish = normalizeFinish(response?.obj("incomplete_details")?.string("reason") ?: "stop")
                    response?.obj("usage")?.let { state.inputTokens = it.int("input_tokens"); state.outputTokens = it.int("output_tokens") }
                    if (state.raw.isEmpty()) response?.let { state.raw.append(openAiOutputText(it)) }
                }
                "response.failed", "error" -> {
                    val message = errorMessage(root.obj("response") ?: root)
                    throw AiProviderException(classifyAiHttpFailure(0, message), provider, 0, message.take(300))
                }
                null -> state.raw.append(openAiOutputText(root)) // a non-streamed Responses document
            }
        }
        "anthropic" -> when (root.string("type")) {
            "error" -> {
                val kind = root.obj("error")?.string("type")
                val status = if (kind == "overloaded_error") 529 else if (kind == "rate_limit_error") 429 else 0
                throw AiProviderException(classifyAiHttpFailure(status, errorMessage(root)), provider, status, errorMessage(root).take(300))
            }
            "message_start" -> state.inputTokens = root.obj("message")?.obj("usage")?.int("input_tokens")
            "content_block_delta" -> {
                val delta = root.obj("delta")
                when (delta?.string("type")) {
                    "text_delta" -> delta.string("text")?.let { state.raw.append(it) }
                    "thinking_delta" -> delta.string("thinking")?.let { state.reasoning.append(it) }
                }
            }
            "message_delta" -> {
                root.obj("delta")?.string("stop_reason")?.let { state.finish = normalizeFinish(it) }
                root.obj("usage")?.int("output_tokens")?.let { state.outputTokens = it }
            }
            null -> { // a non-streamed message
                root.array("content")?.items.orEmpty().forEach { part ->
                    val obj = part as? JsonValue.Obj ?: return@forEach
                    if (obj.string("type") == "text") obj.string("text")?.let { state.raw.append(it) }
                }
                state.finish = normalizeFinish(root.string("stop_reason"))
            }
        }
        "gemini" -> {
            root.obj("error")?.let { throw AiProviderException(classifyAiHttpFailure(it.int("code") ?: 0, errorMessage(root)), provider, 0, errorMessage(root).take(300)) }
            val candidate = root.array("candidates")?.items?.firstOrNull() as? JsonValue.Obj
            candidate?.obj("content")?.array("parts")?.items.orEmpty().forEach { part ->
                val obj = part as? JsonValue.Obj ?: return@forEach
                val text = obj.string("text") ?: return@forEach
                if (obj.bool("thought") == true) state.reasoning.append(text) else state.raw.append(text)
            }
            candidate?.string("finishReason")?.let { state.finish = normalizeFinish(it) }
            root.obj("usageMetadata")?.let { state.inputTokens = it.int("promptTokenCount"); state.outputTokens = it.int("candidatesTokenCount") }
        }
        else -> { // lmstudio, and any OpenAI chat completions server
            root.obj("error")?.let { throw AiProviderException(classifyAiHttpFailure(0, errorMessage(root)), provider, 0, errorMessage(root).take(300)) }
            val choice = root.array("choices")?.items?.firstOrNull() as? JsonValue.Obj
            val delta = choice?.obj("delta") ?: choice?.obj("message")
            delta?.string("content")?.let { state.raw.append(it) }
            (delta?.string("reasoning_content") ?: delta?.string("reasoning"))?.let { state.reasoning.append(it) }
            choice?.string("finish_reason")?.let { state.finish = normalizeFinish(it) }
            root.obj("usage")?.let { state.inputTokens = it.int("prompt_tokens"); state.outputTokens = it.int("completion_tokens") }
        }
    }
}

private fun openAiOutputText(response: JsonValue.Obj): String =
    response.string("output_text") ?: response.array("output")?.items.orEmpty().flatMap { item ->
        (item as? JsonValue.Obj)?.array("content")?.items.orEmpty()
    }.mapNotNull { part -> (part as? JsonValue.Obj)?.takeIf { it.string("type") == "output_text" }?.string("text") }.joinToString("\n\n")

// ---- the client ---------------------------------------------------------------------------------------------

class AiStreamResult(val text: String, val inputTokens: Int?, val outputTokens: Int?, val truncated: Boolean)

/** Lets the UI stop a running request from another thread. */
class AiCancel {
    @Volatile private var call: okhttp3.Call? = null
    @Volatile var cancelled = false
        private set

    internal fun attach(next: okhttp3.Call) {
        call = next
        if (cancelled) next.cancel()
    }

    fun cancel() {
        cancelled = true
        call?.cancel()
    }
}

class AiStreamClient(
    private val clientFor: (readTimeoutSeconds: Long) -> OkHttpClient = { seconds ->
        OkHttpClient.Builder().connectTimeout(20, TimeUnit.SECONDS).readTimeout(seconds, TimeUnit.SECONDS).writeTimeout(60, TimeUnit.SECONDS)
            .addInterceptor(ch.fasrv.fanotes.net.AiCleartextInterceptor(::isLocalAiHost)).addNetworkInterceptor(ch.fasrv.fanotes.net.AiCleartextInterceptor(::isLocalAiHost)).build()
    },
    private val sleep: (Long) -> Unit = { Thread.sleep(it) },
    private val backoffMillis: Long = 1000,
    private val maxAttempts: Int = 3,
) {
    /**
     * Runs a streaming [call] (built with `aiTransformCall(.., stream = true)`) and delivers the visible text so far through
     * [onText]. [onStatus] gets "retrying" while waiting after a 429 or 5xx. Blocks; call it off the main thread.
     */
    fun run(
        call: AiCall,
        provider: String,
        cancel: AiCancel = AiCancel(),
        firstTokenSeconds: Long = if (isLocalProvider(provider)) 15 * 60 else 3 * 60,
        hadImage: Boolean = false,
        onText: (String) -> Unit = {},
        onStatus: (String) -> Unit = {},
    ): AiStreamResult {
        val client = clientFor(firstTokenSeconds)
        var attempt = 0
        while (true) {
            attempt += 1
            if (cancel.cancelled) throw AiProviderException(AiFailure.Cancelled, provider)
            val builder = Request.Builder().url(call.url).header("Accept", "text/event-stream, application/x-ndjson, application/json")
            call.headers.forEach { (name, value) -> builder.header(name, value) }
            builder.post(call.body.toRequestBody("application/json".toMediaType()))
            val running = client.newCall(builder.build())
            cancel.attach(running)
            val response = try {
                running.execute()
            } catch (error: IOException) {
                if (cancel.cancelled) throw AiProviderException(AiFailure.Cancelled, provider)
                val timedOut = error is java.net.SocketTimeoutException
                val failure = if (timedOut) AiFailure.Timeout else AiFailure.Unreachable
                // A refused connection to a local server is final; a flaky cloud link gets another try.
                if (failure == AiFailure.Unreachable && !isLocalProvider(provider) && attempt < maxAttempts) {
                    onStatus("retrying")
                    sleep(backoffMillis shl (attempt - 1))
                    continue
                }
                throw AiProviderException(failure, provider, 0, error.javaClass.simpleName)
            }
            response.use { reply ->
                if (!reply.isSuccessful) {
                    val body = runCatching { reply.body?.string().orEmpty() }.getOrDefault("")
                    val detail = runCatching { errorMessage(parseJson(body) as JsonValue.Obj) }.getOrDefault("").ifBlank { body.take(300) }
                    val failure = classifyAiHttpFailure(reply.code, detail, hadImage)
                    if ((failure == AiFailure.RateLimit || failure == AiFailure.ServerError) && attempt < maxAttempts) {
                        onStatus("retrying")
                        val wait = (reply.header("Retry-After")?.toLongOrNull()?.times(1000) ?: 0L).coerceAtMost(20_000)
                        sleep(maxOf(wait, backoffMillis shl (attempt - 1)))
                        return@use
                    }
                    throw AiProviderException(failure, provider, reply.code, detail)
                }
                return read(reply, provider, cancel, onText, onStatus)
            }
        }
    }

    private fun read(reply: okhttp3.Response, provider: String, cancel: AiCancel, onText: (String) -> Unit, onStatus: (String) -> Unit): AiStreamResult {
        val state = AiStreamState()
        var last = ""
        val handle = { payload: String ->
            val root = runCatching { parseJson(payload) as? JsonValue.Obj }.getOrNull()
            if (root != null) {
                readAiEvent(provider, root, state)
                val visible = visibleStreamText(state.raw.toString())
                if (visible.isNotEmpty() && visible != last) { last = visible; onText(visible) }
            }
        }
        val contentType = reply.header("Content-Type").orEmpty().lowercase()
        val body = reply.body ?: throw AiProviderException(AiFailure.BadResponse, provider)
        if (provider == "ollama" || "event-stream" in contentType) {
            val parser: (String) -> Unit
            val sse = AiSseParser { data -> if (data.trim() != "[DONE]") handle(data) }
            val nd = AiNdjsonParser { line -> handle(line) }
            parser = if (provider == "ollama") nd::push else sse::push
            var started = false
            try {
                val source = body.source()
                val buffer = okio.Buffer()
                val decoder = Utf8StreamDecoder()
                while (source.read(buffer, 8192) != -1L) {
                    if (!started) { started = true; onStatus("generating") }
                    // A read can end inside a multi-byte character: the decoder keeps the partial bytes for the next read.
                    val text = decoder.push(buffer.readByteArray())
                    if (text.isNotEmpty()) parser(text)
                }
                decoder.finish().takeIf { it.isNotEmpty() }?.let(parser)
            } catch (error: IOException) {
                if (cancel.cancelled) throw AiProviderException(AiFailure.Cancelled, provider)
                throw AiProviderException(if (error is java.net.SocketTimeoutException) AiFailure.Timeout else AiFailure.Stalled, provider)
            }
            if (provider == "ollama") nd.end() else sse.end()
        } else {
            val text = body.string()
            val root = runCatching { parseJson(text) as? JsonValue.Obj }.getOrNull() ?: throw AiProviderException(AiFailure.BadResponse, provider)
            readAiEvent(provider, root, state)
        }
        val text = stripReasoning(state.raw.toString())
        if (text.isEmpty()) throw AiProviderException(if (state.reasoning.isNotBlank() && state.finish == "length") AiFailure.ReasoningOnly else AiFailure.Empty, provider)
        return AiStreamResult(text, state.inputTokens, state.outputTokens, state.finish == "length")
    }
}

/** Decodes UTF-8 arriving in slices that may split a character; the unfinished bytes wait for the next slice. */
internal class Utf8StreamDecoder {
    private val decoder = Charsets.UTF_8.newDecoder()
        .onMalformedInput(java.nio.charset.CodingErrorAction.REPLACE)
        .onUnmappableCharacter(java.nio.charset.CodingErrorAction.REPLACE)
    private var pending = ByteArray(0)

    fun push(bytes: ByteArray): String = decode(pending + bytes, false)

    fun finish(): String = decode(pending, true)

    private fun decode(all: ByteArray, end: Boolean): String {
        val input = java.nio.ByteBuffer.wrap(all)
        val output = java.nio.CharBuffer.allocate(all.size + 4)
        decoder.decode(input, output, end)
        if (end) { decoder.flush(output); decoder.reset() }
        pending = ByteArray(input.remaining()).also { input.get(it) }
        output.flip()
        return output.toString()
    }
}
