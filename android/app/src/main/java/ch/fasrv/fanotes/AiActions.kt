package ch.fasrv.fanotes

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import ch.fasrv.fanotes.desk.AiActCard
import ch.fasrv.fanotes.desk.AiActCustom
import ch.fasrv.fanotes.desk.AiActDef
import ch.fasrv.fanotes.desk.AiActGroup
import ch.fasrv.fanotes.desk.AiActInput
import ch.fasrv.fanotes.desk.AiActKind
import ch.fasrv.fanotes.desk.AiActPrepared
import ch.fasrv.fanotes.desk.AiActResult
import ch.fasrv.fanotes.desk.AiJob
import ch.fasrv.fanotes.desk.DiffSegment
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** What the AI actions need from the note editor. [apply] is one undo step in the editor. */
class AiEditorBridge(
    val state: () -> Triple<String, Int, Int>,
    val apply: (String, Int) -> Boolean,
    val undo: () -> Boolean,
)

sealed class AiActPhase {
    data object Menu : AiActPhase()
    class Running(val def: AiActDef) : AiActPhase()
    class Edit(val def: AiActDef, val text: String, val segments: List<DiffSegment>, val warnings: List<String>, val accepted: Set<Int>) : AiActPhase()
    class Answer(val def: AiActDef, val markdown: String, val insertable: Boolean) : AiActPhase()
    class Insert(val def: AiActDef, val markdown: String) : AiActPhase()
    class Cards(val cards: List<AiActCard>, val picked: Set<Int>) : AiActPhase()
    class Failed(val message: String) : AiActPhase()
    class Done(val message: String) : AiActPhase()
}

data class AiActUi(
    val doc: String,
    val start: Int,
    val end: Int,
    val phase: AiActPhase = AiActPhase.Menu,
    val option: Map<String, String> = emptyMap(),
    val customs: List<AiActCustom> = emptyList(),
)

/** Runs AI actions on the selection or the whole note and applies reviewed results through the editor bridge. */
class AiActionsController(
    private val scope: CoroutineScope,
    private val settings: () -> Map<String, String>,
    private val runJob: (AiJob, String, String) -> String,
    private val notes: () -> List<Pair<String, String>>,
    private val title: () -> String,
    private val saveCustoms: (String) -> Unit,
    private val loadCustoms: () -> String?,
    private val bridge: () -> AiEditorBridge?,
) {
    val ui = MutableStateFlow<AiActUi?>(null)
    private var job: Job? = null
    private var last: Triple<AiActDef, String, String?>? = null // def, instruction, previous raw

    val hasProvider: Boolean
        get() {
            val s = settings()
            val provider = s["ai-provider"].orEmpty().ifBlank { "lmstudio" }
            return s["ai-$provider-model"].orEmpty().isNotBlank()
        }

    fun open(doc: String, start: Int, end: Int) {
        ui.value = AiActUi(doc, start, end, customs = ch.fasrv.fanotes.desk.parseAiActCustom(loadCustoms()))
    }

    fun openWhole() {
        val state = bridge()?.state?.invoke()
        if (state == null) return
        open(state.first, state.second, state.third)
    }

    fun close() {
        job?.cancel()
        ui.value = null
    }

    fun setOption(id: String, value: String) {
        ui.value = ui.value?.let { it.copy(option = it.option + (id to value)) }
    }

    fun saveCustom(title: String, prompt: String, kind: AiActKind) {
        val current = ui.value ?: return
        val next = ch.fasrv.fanotes.desk.upsertAiActCustom(current.customs, null, title, prompt, kind) {
            "custom:" + java.util.UUID.randomUUID().toString().take(8)
        } ?: return
        saveCustoms(ch.fasrv.fanotes.desk.aiActCustomJson(next))
        ui.value = current.copy(customs = next)
    }

    fun deleteCustom(id: String) {
        val current = ui.value ?: return
        val next = current.customs.filterNot { it.id == id }
        saveCustoms(ch.fasrv.fanotes.desk.aiActCustomJson(next))
        ui.value = current.copy(customs = next)
    }

    private fun source(current: AiActUi): Triple<String, Int, Boolean> =
        if (current.end > current.start) Triple(current.doc.substring(current.start, current.end), current.start, true)
        else Triple(current.doc, 0, false)

    fun run(def: AiActDef, instruction: String = "", previous: String? = null) {
        val current = ui.value ?: return
        val editable = bridge() != null
        val (text, _, selection) = source(current)
        val input = AiActInput(
            def = def, editable = editable, selection = selection, text = text,
            before = if (selection) current.doc.substring(maxOf(0, current.start - 600), current.start) else "",
            after = if (selection) current.doc.substring(current.end, minOf(current.doc.length, current.end + 600)) else "",
            title = title(), option = def.option?.let { current.option[def.id] }, instruction = instruction, previous = previous,
            notes = notes().map { it.first },
        )
        val prepared = ch.fasrv.fanotes.desk.aiActPrepare(input)
        if (prepared.error != null) {
            ui.value = current.copy(phase = AiActPhase.Failed(if (prepared.error == "too-long") "Die Notiz ist zu lang. Markiere einen Abschnitt." else "Es gibt keinen Text für diese Aktion."))
            return
        }
        last = Triple(def, instruction, null)
        ui.value = current.copy(phase = AiActPhase.Running(def))
        job?.cancel()
        job = scope.launch {
            val outcome = withContext(Dispatchers.IO) { runCatching { request(prepared) } }
            val now = ui.value ?: return@launch
            outcome.onSuccess { raw ->
                last = Triple(def, instruction, raw)
                ui.value = now.copy(phase = when (val result = ch.fasrv.fanotes.desk.aiActInterpret(input, prepared, raw)) {
                    is AiActResult.Edit -> if (result.text == text) AiActPhase.Failed("Das Modell hat nichts geändert.")
                    else AiActPhase.Edit(def, result.text, result.segments, result.warnings, ch.fasrv.fanotes.desk.aiActHunks(result.segments).map { it.id }.toSet())
                    is AiActResult.Answer -> AiActPhase.Answer(def, result.markdown, editable)
                    is AiActResult.Insert -> AiActPhase.Insert(def, result.markdown)
                    is AiActResult.Cards -> AiActPhase.Cards(result.cards, result.cards.indices.toSet())
                    is AiActResult.Error -> AiActPhase.Failed(errorText(result.reason))
                })
            }.onFailure { error ->
                if (error is kotlinx.coroutines.CancellationException) return@onFailure
                ui.value = now.copy(phase = AiActPhase.Failed(ch.fasrv.fanotes.desk.aiErrorText(error, "Die Anfrage ist fehlgeschlagen.")))
            }
        }
    }

    private fun errorText(reason: String) = when (reason) {
        "protected" -> "Das Ergebnis hätte Handschrift- oder Metadaten-Marker verändert und wurde verworfen. Nichts wurde geändert."
        "content-lost" -> "Das Ergebnis hätte Inhalt entfernt und wurde verworfen."
        "fence", "math" -> "Das Ergebnis hätte Code oder Formeln beschädigt und wurde verworfen."
        "format" -> "Die Antwort hatte nicht das erwartete Format. Versuche es erneut."
        else -> "Das Modell hat keine brauchbare Antwort geliefert."
    }

    private fun request(prepared: AiActPrepared): String {
        val s = settings()
        val provider = s["ai-provider"].orEmpty().ifBlank { "lmstudio" }
        fun field(name: String) = s["ai-$provider-$name"].orEmpty()
        val local = ch.fasrv.fanotes.desk.AI_PROVIDERS.firstOrNull { it.id == provider }?.local == true
        val origin = if (local) ch.fasrv.fanotes.desk.localAiOrigin(field("url").ifBlank { ch.fasrv.fanotes.desk.defaultAiBaseUrl(provider) }, provider) else ""
        val job = AiJob(provider, field("model").trim(), prepared.prompt, prepared.temperature, prepared.maxTokens, origin, prepared.system)
        return runJob(job, field("key"), field("user"))
    }

    fun rerun(instruction: String) {
        val (def, _, previous) = last ?: return
        run(def, instruction, previous)
    }

    fun toggleHunk(id: Int) {
        val current = ui.value ?: return
        val phase = current.phase as? AiActPhase.Edit ?: return
        ui.value = current.copy(phase = AiActPhase.Edit(phase.def, phase.text, phase.segments, phase.warnings, if (id in phase.accepted) phase.accepted - id else phase.accepted + id))
    }

    fun toggleCard(index: Int) {
        val current = ui.value ?: return
        val phase = current.phase as? AiActPhase.Cards ?: return
        ui.value = current.copy(phase = AiActPhase.Cards(phase.cards, if (index in phase.picked) phase.picked - index else phase.picked + index))
    }

    /** Applies the reviewed result in one editor step. The note must still be what the model saw. */
    fun accept() {
        val current = ui.value ?: return
        val editor = bridge()
        if (editor == null || editor.state().first != current.doc) {
            ui.value = current.copy(phase = AiActPhase.Failed("Die Notiz hat sich geändert. Starte die Aktion erneut."))
            return
        }
        val (_, offset, selection) = source(current)
        val next: String
        val cursor: Int
        when (val phase = current.phase) {
            is AiActPhase.Edit -> {
                next = ch.fasrv.fanotes.desk.aiActApplyInNote(current.doc, offset, phase.segments, phase.accepted)
                cursor = offset + ch.fasrv.fanotes.desk.aiActApply(phase.segments, phase.accepted).length
            }
            is AiActPhase.Insert, is AiActPhase.Answer -> {
                val markdown = (phase as? AiActPhase.Insert)?.markdown ?: (phase as AiActPhase.Answer).markdown
                val def = (phase as? AiActPhase.Insert)?.def ?: (phase as AiActPhase.Answer).def
                val at = if (selection) current.end else ch.fasrv.fanotes.desk.aiActEndInsertionPoint(current.doc)
                val block = ch.fasrv.fanotes.desk.aiActInsertionBlock(def, markdown, "Zusammenfassung")
                next = current.doc.substring(0, at) + ch.fasrv.fanotes.desk.aiActSpacedInsertion(current.doc, at, block) + current.doc.substring(at)
                cursor = at
            }
            is AiActPhase.Cards -> {
                next = ch.fasrv.fanotes.desk.aiActInsertCards(current.doc, phase.cards.filterIndexed { i, _ -> i in phase.picked })
                cursor = current.end
            }
            else -> return
        }
        if (next == current.doc) { close(); return }
        if (!editor.apply(next, cursor)) {
            ui.value = current.copy(phase = AiActPhase.Failed("Die Notiz ist gerade gesperrt. Versuche es gleich noch einmal."))
            return
        }
        ui.value = current.copy(phase = AiActPhase.Done("Übernommen. Rückgängig macht alles in einem Schritt rückgängig."))
    }

    fun undo() {
        bridge()?.undo?.invoke()
        close()
    }

    fun back() {
        job?.cancel()
        ui.value = ui.value?.copy(phase = AiActPhase.Menu)
    }
}

private val GROUP_ORDER = listOf(AiActGroup.REWRITE, AiActGroup.UNDERSTAND, AiActGroup.STUDY, AiActGroup.ORGANISE, AiActGroup.CUSTOM)

@Composable
private fun AiChip(label: String, selected: Boolean = false, primary: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(10.dp)
    val fill = when { primary -> scheme.primary; selected -> scheme.primary.copy(alpha = 0.16f); else -> scheme.surface }
    val ink = if (primary) scheme.onPrimary else scheme.onSurface
    Box(
        Modifier.heightIn(min = 48.dp).clip(shape).background(fill, shape)
            .clickable(enabled = enabled, onClick = onClick).padding(horizontal = 14.dp),
        contentAlignment = Alignment.Center,
    ) { Text(ui(label), fontSize = 14.sp, color = if (enabled) ink else ink.copy(alpha = 0.4f), fontWeight = if (primary || selected) FontWeight.SemiBold else FontWeight.Normal) }
}

@Composable
fun AiActionsSheet(model: FaNotesViewModel) {
    val controller = model.aiActions
    val state by controller.ui.collectAsState()
    val current = state ?: return
    val scheme = MaterialTheme.colorScheme
    val selection = current.end > current.start
    var instruction by remember(current.phase::class) { mutableStateOf("") }
    Dialog(onDismissRequest = { controller.close() }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.widthIn(max = 640.dp).fillMaxWidth().padding(16.dp), shape = RoundedCornerShape(16.dp), color = scheme.surface, border = BorderStroke(1.dp, scheme.outline.copy(alpha = 0.3f))) {
            Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(ui(if (selection) "AI auf Auswahl" else "AI auf ganze Notiz"), fontSize = 16.sp, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                    AiChip("Schließen") { controller.close() }
                }
                when (val phase = current.phase) {
                    AiActPhase.Menu -> MenuBody(model, current, controller)
                    is AiActPhase.Running -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                        CircularProgressIndicator(Modifier.padding(4.dp), strokeWidth = 2.dp)
                        Text(ui(phase.def.title) + " …", fontSize = 14.sp)
                        Spacer(Modifier.weight(1f))
                        AiChip("Abbrechen") { controller.back() }
                    }
                    is AiActPhase.Edit -> {
                        val hunks = ch.fasrv.fanotes.desk.aiActHunks(phase.segments)
                        Text("${phase.accepted.size} / ${hunks.size} " + ui("Änderungen ausgewählt. Tippe auf eine Änderung, um sie abzuwählen."), fontSize = 13.sp, color = scheme.onSurface.copy(alpha = 0.7f))
                        phase.warnings.forEach { Text(ui(if (it == "much-shorter") "Das Ergebnis ist deutlich kürzer als das Original." else "Das Ergebnis ist deutlich länger als das Original."), fontSize = 13.sp, color = scheme.error) }
                        DiffBody(phase, controller)
                        Refine(instruction, { instruction = it }) { controller.rerun(instruction) }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AiChip("Übernehmen", primary = true, enabled = phase.accepted.isNotEmpty()) { controller.accept() }
                            AiChip("Nochmal") { controller.rerun("") }
                            AiChip("Verwerfen") { controller.back() }
                        }
                    }
                    is AiActPhase.Answer -> {
                        Text(phase.markdown, fontSize = 15.sp, lineHeight = 22.sp)
                        Refine(instruction, { instruction = it }) { controller.rerun(instruction) }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            if (phase.insertable) AiChip("In Notiz einfügen", primary = true) { controller.accept() }
                            AiChip("Nochmal") { controller.rerun("") }
                            AiChip("Zurück") { controller.back() }
                        }
                    }
                    is AiActPhase.Insert -> {
                        Text(phase.markdown, fontSize = 15.sp, lineHeight = 22.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AiChip("Einfügen", primary = true) { controller.accept() }
                            AiChip("Nochmal") { controller.rerun("") }
                            AiChip("Verwerfen") { controller.back() }
                        }
                    }
                    is AiActPhase.Cards -> {
                        Text(ui("Wähle die Karten, die in die Notiz kommen."), fontSize = 13.sp, color = scheme.onSurface.copy(alpha = 0.7f))
                        phase.cards.forEachIndexed { index, card ->
                            val picked = index in phase.picked
                            Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(if (picked) scheme.primary.copy(alpha = 0.12f) else scheme.background)
                                .clickable { controller.toggleCard(index) }.padding(12.dp)) {
                                Text(card.front, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                                Text(card.back, fontSize = 14.sp, color = scheme.onSurface.copy(alpha = 0.8f))
                            }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AiChip("Karten einfügen", primary = true, enabled = phase.picked.isNotEmpty()) { controller.accept() }
                            AiChip("Nochmal") { controller.rerun("") }
                            AiChip("Verwerfen") { controller.back() }
                        }
                    }
                    is AiActPhase.Failed -> {
                        Text(ui(phase.message), fontSize = 14.sp, color = scheme.error)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AiChip("Nochmal") { controller.rerun("") }
                            AiChip("Zurück") { controller.back() }
                        }
                    }
                    is AiActPhase.Done -> {
                        Text(ui(phase.message), fontSize = 14.sp)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AiChip("Rückgängig", primary = true) { controller.undo() }
                            AiChip("Fertig") { controller.close() }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Refine(value: String, onChange: (String) -> Unit, onSend: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(scheme.background).padding(start = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f).heightIn(min = 48.dp), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(ui("Anpassen: kürzer, formeller …"), fontSize = 14.sp, color = scheme.onSurface.copy(alpha = 0.5f))
            BasicTextField(value, onChange, textStyle = androidx.compose.ui.text.TextStyle(color = scheme.onSurface, fontSize = 14.sp), cursorBrush = androidx.compose.ui.graphics.SolidColor(scheme.primary), modifier = Modifier.fillMaxWidth())
        }
        AiChip("Senden", enabled = value.isNotBlank(), onClick = onSend)
    }
}

@Composable
private fun DiffBody(phase: AiActPhase.Edit, controller: AiActionsController) {
    val scheme = MaterialTheme.colorScheme
    val removed = Color(0xFFC0392B)
    val added = Color(0xFF2E8B57)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(scheme.background).padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        val groups = ArrayList<List<DiffSegment>>()
        var bucket = ArrayList<DiffSegment>()
        // One text block per run of segments; every change is its own tappable block.
        for (segment in phase.segments) {
            if (segment is DiffSegment.Change) { if (bucket.isNotEmpty()) groups.add(bucket); groups.add(listOf(segment)); bucket = ArrayList() } else bucket.add(segment)
        }
        if (bucket.isNotEmpty()) groups.add(bucket)
        groups.forEach { group ->
            val first = group.first()
            if (first is DiffSegment.Same) Text(group.joinToString("") { (it as DiffSegment.Same).text }, fontSize = 14.sp, lineHeight = 21.sp, color = scheme.onSurface.copy(alpha = 0.75f))
            else {
                val hunk = (first as DiffSegment.Change).hunk
                val on = hunk.id in phase.accepted
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(8.dp)).background(if (on) scheme.primary.copy(alpha = 0.10f) else Color.Transparent).clickable { controller.toggleHunk(hunk.id) }.padding(vertical = 6.dp, horizontal = 8.dp)) {
                    Text(buildAnnotatedString {
                        if (hunk.before.isNotEmpty()) withStyle(SpanStyle(color = removed, textDecoration = TextDecoration.LineThrough)) { append(hunk.before) }
                        if (hunk.before.isNotEmpty() && hunk.after.isNotEmpty()) append("\n")
                        if (hunk.after.isNotEmpty()) withStyle(SpanStyle(color = added, fontWeight = FontWeight.Medium)) { append(hunk.after) }
                    }, fontSize = 14.sp, lineHeight = 21.sp)
                    Text(ui(if (on) "Wird übernommen" else "Wird verworfen"), fontSize = 12.sp, color = scheme.onSurface.copy(alpha = 0.55f))
                }
            }
        }
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
private fun MenuBody(model: FaNotesViewModel, current: AiActUi, controller: AiActionsController) {
    val scheme = MaterialTheme.colorScheme
    val editable = model.aiEditor != null
    var instruction by remember { mutableStateOf("") }
    var addingCustom by remember { mutableStateOf(false) }
    var customTitle by remember { mutableStateOf("") }
    var customPrompt by remember { mutableStateOf("") }
    val customDefs = current.customs.map { it.toDef() }
    if (!model.aiActions.hasProvider) {
        Text(ui("Wähle zuerst Anbieter und Modell."), fontSize = 14.sp)
        AiChip("Anbieter einrichten", primary = true) { controller.close(); model.openAi() }
        return
    }
    GROUP_ORDER.forEach { group ->
        val defs = (ch.fasrv.fanotes.desk.AI_ACT_ACTIONS + customDefs).filter { it.group == group && ch.fasrv.fanotes.desk.aiActAvailable(it, editable) }
        if (defs.isEmpty() && group != AiActGroup.CUSTOM) return@forEach
        Text(ui(group.title), fontSize = 13.sp, fontWeight = FontWeight.SemiBold, color = scheme.onSurface.copy(alpha = 0.65f))
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            defs.forEach { def ->
                // The question action is driven by the text field below.
                if (!def.needsInput) AiChip(ui(def.title)) { controller.run(def) }
            }
            if (group == AiActGroup.CUSTOM) AiChip("Eigene Aktion …") { addingCustom = !addingCustom }
        }
        defs.filter { it.option != null }.forEach { def ->
            val chosen = current.option[def.id] ?: def.option!!.fallback
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(ui(def.title) + ":", fontSize = 13.sp, modifier = Modifier.padding(top = 14.dp, end = 4.dp))
                def.option!!.choices.forEach { choice -> AiChip(ui(choice.label), selected = chosen == choice.value) { controller.setOption(def.id, choice.value) } }
            }
        }
    }
    Refine(instruction, { instruction = it }) { controller.run(ch.fasrv.fanotes.desk.aiActById("ask")!!, instruction) }
    Text(ui("Frage zur Auswahl oder Notiz stellen und senden."), fontSize = 12.sp, color = scheme.onSurface.copy(alpha = 0.55f))
    if (addingCustom) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Refine(customTitle, { customTitle = it }) {}
            Text(ui("Name oben, Anweisung unten."), fontSize = 12.sp)
            Refine(customPrompt, { customPrompt = it }) {
                controller.saveCustom(customTitle, customPrompt, AiActKind.EDIT)
                customTitle = ""; customPrompt = ""; addingCustom = false
            }
        }
    }
    current.customs.forEach { custom ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(custom.title, fontSize = 13.sp, modifier = Modifier.weight(1f), color = scheme.onSurface.copy(alpha = 0.7f))
            AiChip("Löschen") { controller.deleteCustom(custom.id) }
        }
    }
}
