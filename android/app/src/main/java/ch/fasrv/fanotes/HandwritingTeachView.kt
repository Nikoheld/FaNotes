package ch.fasrv.fanotes

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.input.pointer.pointerInteropFilter
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.recognition.InkModelState
import ch.fasrv.fanotes.recognition.PadPoint
import ch.fasrv.fanotes.recognition.recognitionUi

private fun t(source: String) = recognitionUi(source)

/** `HandwritingTeach.tsx` on the tablet: write the line shown, press "Beibringen". */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun HandwritingTeachView(recognition: RecognitionController) {
    val controller = recognition.teaching
    val ui by controller.ui.collectAsStateWithLifecycle()
    val model by recognition.modelState.collectAsStateWithLifecycle()
    DisposableEffect(controller) {
        controller.open()
        onDispose { controller.close() }
    }
    LaunchedEffect(model is InkModelState.Installed) { if (model is InkModelState.Installed && controller.ui.value.modelMissing) controller.open() }
    val muted = LocalStatusInk.current.muted
    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        if (ui.modelMissing) {
            Text(t("Das Handschriftmodell ist auf diesem Gerät nicht installiert."), fontSize = 14.sp)
            when (val current = model) {
                is InkModelState.Downloading -> Text("${current.percent} %", fontSize = 14.sp, color = muted)
                InkModelState.Verifying -> Text(t("Wird geprüft …"), fontSize = 14.sp, color = muted)
                else -> {
                    if (current is InkModelState.Failed) Text(t(current.message), fontSize = 13.sp, color = MaterialTheme.colorScheme.error)
                    Button(onClick = recognition::downloadModel, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Laden")) }
                }
            }
            return@Column
        }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            Text(t("Schreibe diese Zeile"), fontSize = 14.sp, color = muted, modifier = Modifier.weight(1f, fill = false))
            Segmented(listOf("de" to "DE", "en" to "EN"), ui.language, enabled = !ui.busy) { controller.setLanguage(it) }
        }
        // The line itself is never translated.
        Text(ui.prompt, fontSize = 26.sp, fontWeight = FontWeight.SemiBold)
        TeachPad(ui, controller)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            val ink = ui.strokes.isNotEmpty() && !ui.busy
            TextButton(onClick = controller::undoStroke, enabled = ink, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Rückgängig")) }
            TextButton(onClick = controller::clear, enabled = ink, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Leeren")) }
            TextButton(onClick = controller::skip, enabled = !ui.busy && ui.state != null, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Andere Zeile")) }
            Button(onClick = { controller.teach() }, enabled = ink && ui.state != null, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Beibringen")) }
        }
        TeachAnswer(ui, controller)
        ui.state?.let { state ->
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("${state.lines} ${t("gelernte Zeilen")}", fontSize = 13.sp, color = muted, modifier = Modifier.weight(1f, fill = false))
                Text(t("Gelerntes verwenden"), fontSize = 13.sp)
                Switch(checked = state.enabled, onCheckedChange = controller::useTaught, enabled = !ui.busy)
            }
        }
    }
}

/** What was read, or the question about the line, with its buttons. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun TeachAnswer(ui: TeachUi, controller: HandwritingTeachController) {
    val outcome = ui.outcome
    val question = outcome != null && outcome.kind != TeachOutcome.Kind.LEARNED
    if (ui.reading) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp)
            Text(t("Wird gelesen …"), fontSize = 14.sp)
        }
    }
    val text = when {
        ui.error != null -> t(ui.error)
        ui.undone != null -> "${t("Zurückgenommen:")} „${ui.undone}“"
        outcome == null -> null
        outcome.kind == TeachOutcome.Kind.PART -> "${t("Die Zeile ist noch nicht ganz da. Es fehlt:")} „${outcome.missing}“"
        outcome.kind == TeachOutcome.Kind.OTHER_TEXT -> "${t("Das sieht nach einem anderen Text aus:")} „${outcome.read.ifEmpty { "…" }}“"
        outcome.correct -> t("Richtig gelesen und gemerkt.")
        else -> "${t("Gemerkt. Gelesen wurde:")} „${outcome.read.ifEmpty { "…" }}“"
    }
    if (text != null) Text(text, fontSize = 14.sp, color = if (ui.error != null) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        if (question && !ui.busy) {
            if (outcome?.kind == TeachOutcome.Kind.PART) TextButton(onClick = controller::keepWriting, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Weiterschreiben")) }
            else TextButton(onClick = controller::clear, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Neu schreiben")) }
            TextButton(onClick = { controller.teach(anyway = true) }, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Trotzdem beibringen")) }
        }
        if (!question && ui.state?.last != null) {
            TextButton(onClick = controller::takeBack, enabled = !ui.busy, modifier = Modifier.heightIn(min = 48.dp)) { Text(t("Letzte Zeile zurücknehmen")) }
        }
    }
}

@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun TeachPad(ui: TeachUi, controller: HandwritingTeachController) {
    // The stroke under the pen: a plain buffer in pad pixels, redrawn by [tick].
    val live = remember { ArrayList<PadPoint>() }
    var tick by remember { mutableIntStateOf(0) }
    var pad by remember { mutableStateOf(IntSize.Zero) }
    var penSeen by remember { mutableStateOf(false) }
    val ink = MaterialTheme.colorScheme.onSurface
    val shape = RoundedCornerShape(ch.fasrv.fanotes.desk.roundedDp(14).dp)
    Box(
        Modifier
            .fillMaxWidth()
            .aspectRatio((TEACH_WIDTH / TEACH_HEIGHT).toFloat())
            .clip(shape)
            .border(1.dp, ink.copy(alpha = 0.2f), shape)
            .background(LocalStatusInk.current.panelStrong)
            .onSizeChanged { pad = it }
            .pointerInteropFilter { event ->
                if (ui.busy || pad.width == 0) {
                    live.clear()
                    return@pointerInteropFilter true
                }
                handlePad(event, penSeen, { penSeen = true }, live, { tick += 1 }) { finished ->
                    controller.draw(finished.map { it.copy(x = it.x / pad.width, y = it.y / pad.height) })
                }
            },
        contentAlignment = Alignment.Center,
    ) {
        Canvas(Modifier.fillMaxSize()) {
            @Suppress("UNUSED_EXPRESSION") tick
            drawLine(ink.copy(alpha = 0.18f), Offset(size.width * 0.02f, size.height * 0.72f), Offset(size.width * 0.98f, size.height * 0.72f), strokeWidth = 2f)
            val pen = Stroke(width = (TEACH_PEN / TEACH_WIDTH * size.width).toFloat().coerceAtLeast(2f), cap = StrokeCap.Round, join = StrokeJoin.Round)
            fun draw(points: List<PadPoint>, scaleX: Float, scaleY: Float) {
                val first = points.firstOrNull() ?: return
                val path = Path()
                path.moveTo(first.x.toFloat() * scaleX, first.y.toFloat() * scaleY)
                points.drop(1).forEach { path.lineTo(it.x.toFloat() * scaleX, it.y.toFloat() * scaleY) }
                if (points.size == 1) path.lineTo(first.x.toFloat() * scaleX + 0.5f, first.y.toFloat() * scaleY)
                drawPath(path, ink, style = pen)
            }
            ui.strokes.forEach { draw(it, size.width, size.height) }
            draw(live, 1f, 1f)
        }
        if (ui.strokes.isEmpty() && live.isEmpty()) Text(t("Hier schreiben"), fontSize = 14.sp, color = LocalStatusInk.current.muted)
    }
}
