package ch.fasrv.fanotes

import ch.fasrv.fanotes.ink.InkStroke
import ch.fasrv.fanotes.ink.StrokePoint
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.recognition.PadPoint
import ch.fasrv.fanotes.recognition.RecognitionHostException
import ch.fasrv.fanotes.recognition.RecognitionPage
import java.io.File
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch

/** A line that was taught, as the screen names it. */
data class TaughtLine(val text: String, val language: String)

/** `teachState` of the recognition host: the lines to write, where to go on, and what is taught. */
data class TeachState(
    val prompts: Map<String, List<String>>,
    val next: Map<String, Int>,
    val lines: Int,
    val words: Int,
    val enabled: Boolean,
    val last: TaughtLine?,
)

/** What came of one written line; [PART] and [OTHER_TEXT] are questions, nothing is stored yet. */
data class TeachOutcome(val kind: Kind, val read: String = "", val missing: String = "", val correct: Boolean = false) {
    enum class Kind { LEARNED, PART, OTHER_TEXT }
}

/** The teaching half of the recognition host; [WebInkRecognizer] runs the desktop's code for it. */
interface HandwritingTeacher {
    suspend fun teachState(): TeachState
    suspend fun teach(page: RecognitionPage, text: String, anyway: Boolean): TeachOutcome
    suspend fun undoTeach(): TaughtLine?
    suspend fun useTaught(enabled: Boolean)
    suspend fun learnWords(text: String, language: String)
}

private fun unreadable(): Nothing = throw RecognitionHostException("Die Handschrifterkennung hat keine lesbare Antwort geliefert.")

internal fun parseTaughtLine(value: JsonValue): TaughtLine? {
    val line = value as? JsonValue.Obj ?: return null
    return TaughtLine(line.string("text") ?: return null, line.string("language") ?: "de")
}

internal fun parseTeachState(value: JsonValue): TeachState {
    val state = value as? JsonValue.Obj ?: unreadable()
    val prompts = listOf("de", "en").associateWith { language ->
        state.obj("prompts")?.array(language)?.items.orEmpty().mapNotNull { (it as? JsonValue.Str)?.value }.ifEmpty { unreadable() }
    }
    fun count(from: JsonValue.Obj?, key: String) = from?.double(key)?.toInt()?.coerceAtLeast(0) ?: 0
    return TeachState(
        prompts, prompts.keys.associateWith { count(state.obj("next"), it) },
        count(state, "lines"), count(state, "words"), state.bool("enabled") != false, state["last"]?.let(::parseTaughtLine),
    )
}

internal fun parseTeachOutcome(value: JsonValue): TeachOutcome {
    val outcome = value as? JsonValue.Obj ?: unreadable()
    val kind = when (outcome.string("kind")) {
        "learned" -> TeachOutcome.Kind.LEARNED
        "part" -> TeachOutcome.Kind.PART
        "other-text" -> TeachOutcome.Kind.OTHER_TEXT
        else -> unreadable()
    }
    return TeachOutcome(kind, outcome.string("read").orEmpty(), outcome.string("missing").orEmpty(), outcome.bool("correct") == true)
}

/** The app's private copy of what was taught. The new file is complete on disk before it takes the place of the old one. */
internal class TaughtCopy(private val file: File) {
    /** '' when there is none. One that cannot be read now is not "none": the page must not write over it. */
    @Synchronized fun read(): String {
        if (!file.exists() && !File(file.path + ".bak").exists()) return ""
        return runCatching { android.util.AtomicFile(file).readFully().decodeToString() }.getOrDefault(UNREADABLE)
    }

    @Synchronized fun write(json: String) {
        if (json.length > MAX_LENGTH) return
        runCatching {
            file.parentFile?.mkdirs()
            val atomic = android.util.AtomicFile(file)
            val out = atomic.startWrite()
            try {
                out.write(json.encodeToByteArray())
                atomic.finishWrite(out)
            } catch (error: java.io.IOException) {
                atomic.failWrite(out)
            }
        }
    }

    companion object {
        /** No JSON, so `unpackTaught` refuses it. */
        const val UNREADABLE = "unreadable"
        private const val MAX_LENGTH = 2_000_000
    }
}

private val APP_START = java.util.UUID.randomUUID().toString()

/**
 * A database that does not open may be damaged, or storage has a passing fault (the disk is nearly full). It is made anew from
 * the copy, which holds the newest lines only, so that waits until it fails again in a later start of the app.
 */
internal class TaughtDatabaseFailures(context: android.content.Context, private val start: String = APP_START) {
    private val preferences = context.getSharedPreferences("taught-database", android.content.Context.MODE_PRIVATE)

    /** Notes the failure of this start; true when an earlier start failed too and none opened the database since. */
    @Synchronized fun failed(): Boolean {
        val earlier = preferences.getString(KEY, null)
        if (earlier == null) preferences.edit().putString(KEY, start).commit()
        return earlier != null && earlier != start
    }

    @Synchronized fun opened() {
        if (preferences.contains(KEY)) preferences.edit().remove(KEY).commit()
    }

    private companion object { const val KEY = "failed-in" }
}

/** The sheet a line is written on, the same as the desktop's; the pad has its shape at every size. */
internal const val TEACH_WIDTH = 1_200.0
internal const val TEACH_HEIGHT = 240.0
internal const val TEACH_PEN = 3.0

/** [strokes] are in parts of the pad (0 to 1). Their times stay as they are: they tell which stroke came first. */
internal fun teachPage(strokes: List<List<PadPoint>>, language: String) = RecognitionPage(
    strokes.filter { it.isNotEmpty() }.map { points ->
        InkStroke(
            points = points.map { StrokePoint(it.x.coerceIn(0.0, 1.0), it.y.coerceIn(0.0, 1.0), it.t, it.pressure.coerceIn(0.0, 1.0), it.tiltX, it.tiltY, it.pointerType) },
            baseWidth = TEACH_PEN, pressureEnabled = true, color = "#111111",
        )
    },
    TEACH_WIDTH, TEACH_HEIGHT, language, neural = true,
)

data class TeachUi(
    val language: String,
    /** Null until the host has answered. */
    val state: TeachState? = null,
    val position: Map<String, Int> = emptyMap(),
    /** The ink on the pad, in parts of it. It stays until the line is learned or the user clears it. */
    val strokes: List<List<PadPoint>> = emptyList(),
    val busy: Boolean = false,
    /** The line is being read (not only taken back or switched). */
    val reading: Boolean = false,
    val outcome: TeachOutcome? = null,
    val undone: String? = null,
    val error: String? = null,
    val modelMissing: Boolean = false,
) {
    val prompt: String get() = state?.prompts?.get(language)?.let { it[(position[language] ?: 0) % it.size] }.orEmpty()
}

/**
 * "Beibringen" (`HandwritingTeach.tsx`): one line at a time is read, then learned; the newest can be taken back. A line that is
 * being read goes on when the screen closes. If it then has a question, [notice] says that it was not kept.
 */
class HandwritingTeachController(
    private val scope: CoroutineScope,
    private val teacher: () -> HandwritingTeacher?,
    private val modelInstalled: suspend () -> Boolean,
    private val language: () -> String,
    private val notice: (String) -> Unit,
) {
    val ui = MutableStateFlow(TeachUi("de"))
    private var shown = false

    fun open() {
        shown = true
        if (ui.value.busy) return
        // A line that was begun is still there after a turn of the tablet.
        ui.value = if (ui.value.strokes.isEmpty()) TeachUi(language()) else ui.value.copy(outcome = null, undone = null, error = null)
        val begun = ui.value.strokes.isNotEmpty()
        run {
            if (!modelInstalled()) ui.value = ui.value.copy(modelMissing = true)
            else refresh(jump = !begun)
        }
    }

    fun close() {
        shown = false
    }

    private suspend fun refresh(jump: Boolean = false) {
        val state = teacher()?.teachState() ?: return
        ui.value = ui.value.copy(state = state, position = if (jump) state.next else ui.value.position)
    }

    private fun run(reading: Boolean = false, action: suspend () -> Unit) {
        if (ui.value.busy) return
        ui.value = ui.value.copy(busy = true, reading = reading, outcome = null, undone = null, error = null)
        scope.launch {
            try {
                action()
            } catch (error: CancellationException) {
                throw error
            } catch (error: Exception) {
                // The ink stays on the pad: one more tap tries again.
                ui.value = ui.value.copy(error = error.message ?: "Das hat nicht geklappt.")
                if (reading && !shown) notice(NOT_KEPT)
            } finally {
                ui.value = ui.value.copy(busy = false, reading = false)
            }
        }
    }

    /** A new stroke. The answer to the line before goes away; the question about this one stays until it is taught again. */
    fun draw(stroke: List<PadPoint>) {
        val now = ui.value
        if (now.busy) return
        ui.value = now.copy(strokes = now.strokes + listOf(stroke), outcome = now.outcome?.takeIf { it.kind != TeachOutcome.Kind.LEARNED }, undone = null, error = null)
    }

    fun undoStroke() {
        if (!ui.value.busy) ui.value = ui.value.copy(strokes = ui.value.strokes.dropLast(1))
    }

    fun clear() {
        if (!ui.value.busy) ui.value = ui.value.copy(strokes = emptyList(), outcome = null, error = null)
    }

    fun keepWriting() {
        ui.value = ui.value.copy(outcome = null)
    }

    fun setLanguage(language: String) {
        if (!ui.value.busy) ui.value = ui.value.copy(language = language, strokes = emptyList(), outcome = null, undone = null, error = null)
    }

    fun skip() {
        if (!ui.value.busy) ui.value = next(ui.value.copy(outcome = null, undone = null, error = null))
    }

    private fun next(now: TeachUi) = now.copy(strokes = emptyList(), position = now.position + (now.language to (now.position[now.language] ?: 0) + 1))

    fun teach(anyway: Boolean = false) {
        val now = ui.value
        if (now.strokes.isEmpty() || now.prompt.isEmpty()) return
        run(reading = true) {
            val outcome = teacher()?.teach(teachPage(now.strokes, now.language), now.prompt, anyway) ?: return@run
            if (outcome.kind != TeachOutcome.Kind.LEARNED) {
                ui.value = ui.value.copy(outcome = outcome)
                if (!shown) notice(NOT_KEPT)
                return@run
            }
            ui.value = next(ui.value.copy(outcome = outcome))
            refresh()
        }
    }

    /** Takes the newest taught line back and offers it again. */
    fun takeBack() = run {
        val line = teacher()?.undoTeach() ?: return@run
        val at = ui.value.state?.prompts?.get(line.language)?.indexOf(line.text) ?: -1
        ui.value = ui.value.copy(
            language = line.language, strokes = emptyList(), undone = line.text,
            position = if (at >= 0) ui.value.position + (line.language to at) else ui.value.position,
        )
        refresh()
    }

    fun useTaught(enabled: Boolean) = run {
        teacher()?.useTaught(enabled)
        refresh()
    }

    private companion object { const val NOT_KEPT = "Die letzte Zeile wurde nicht gemerkt. Du kannst sie nochmals schreiben." }
}
