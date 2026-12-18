package ch.fasrv.fanotes

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import ch.fasrv.fanotes.desk.AI_PROVIDERS
import ch.fasrv.fanotes.desk.aiActById

/** A 48 dp icon button with a spoken name. */
@Composable
internal fun AiIconButton(icon: String, label: String, onClick: () -> Unit) {
    val ink = MaterialTheme.colorScheme.onSurface.toArgb()
    val name = ui(label)
    Box(
        Modifier.size(48.dp).clip(RoundedCornerShape(10.dp)).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = name },
        contentAlignment = Alignment.Center,
    ) { PenIcon(icon, ink) }
}

@Composable
private fun PenIcon(icon: String, ink: Int) {
    AndroidView(
        factory = { android.widget.ImageView(it).apply { importantForAccessibility = android.view.View.IMPORTANT_FOR_ACCESSIBILITY_NO } },
        update = { it.setImageDrawable(PenIconDrawable(icon, ink)) },
        modifier = Modifier.size(20.dp),
    )
}

/** One of the three main actions: icon and word. */
@Composable
private fun FrontAction(icon: String, label: String, modifier: Modifier, enabled: Boolean = true, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val ink = if (enabled) scheme.onSurface else scheme.onSurface.copy(alpha = 0.4f)
    Row(
        modifier.heightIn(min = 48.dp).clip(RoundedCornerShape(10.dp)).background(scheme.background)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
    ) {
        PenIcon(icon, (if (enabled) scheme.primary else ink).toArgb())
        Text(ui(label), fontSize = 14.sp, color = ink, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

/** A one-line question field; the keyboard's send key does what the button does. */
@Composable
internal fun AiQuestionField(value: String, placeholder: String, onChange: (String) -> Unit, onSend: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val name = ui(placeholder)
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(scheme.background).heightIn(min = 48.dp).padding(horizontal = 12.dp, vertical = 12.dp), contentAlignment = Alignment.CenterStart) {
        if (value.isEmpty()) Text(name, fontSize = 14.sp, color = scheme.onSurface.copy(alpha = 0.55f))
        BasicTextField(
            value, onChange, maxLines = 4,
            textStyle = TextStyle(color = scheme.onSurface, fontSize = 14.sp), cursorBrush = SolidColor(scheme.primary),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send), keyboardActions = KeyboardActions(onSend = { onSend() }),
            modifier = Modifier.fillMaxWidth().semantics { contentDescription = name },
        )
    }
}

/** The picture that will be sent, whole and small. */
@Composable
internal fun AiAreaPreview(area: AreaPicture, caption: String?) {
    val image = remember(area) { area.preview.asImageBitmap() }
    Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(MaterialTheme.colorScheme.background).padding(6.dp), contentAlignment = Alignment.Center) {
            Image(image, ui("Bild, das gesendet wird"), Modifier.fillMaxWidth().heightIn(max = 180.dp), contentScale = ContentScale.Fit)
        }
        if (caption != null) Text(caption, fontSize = 12.sp, lineHeight = 17.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.7f))
    }
}

@Composable
internal fun AiAnswerBody(markdown: String) {
    val ink = MaterialTheme.colorScheme.onSurface.toArgb()
    AndroidView(factory = { AiAnswerView(it) }, update = { it.show(markdown, ink) }, modifier = Modifier.fillMaxWidth())
}

internal fun aiProviderName(settings: Map<String, String>): String {
    val id = settings["ai-provider"].orEmpty().ifBlank { "lmstudio" }
    return AI_PROVIDERS.firstOrNull { it.id == id }?.title ?: id
}

/** Ask, Explain, Give solution; select area, More and the provider as icons below. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AiFrontBody(model: FaNotesViewModel, current: AiActUi, provider: String) {
    val controller = model.aiActions
    current.area?.let { AiAreaPreview(it, ui("Nur dieses Bild und deine Frage gehen an {provider}, sobald du eine Aktion wählst.").replace("{provider}", provider)) }
    AiQuestionField(current.question, "Deine Frage …", controller::setQuestion, controller::ask)
    FlowRow(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FrontAction("circle-help", "Fragen", Modifier.weight(1f), enabled = current.question.isNotBlank()) { controller.ask() }
        FrontAction("lightbulb", "Erklären", Modifier.weight(1f)) { controller.run(aiActById("explain")!!) }
        FrontAction("list-ordered", "Lösung geben", Modifier.weight(1f)) { controller.run(aiActById("solve")!!) }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(
            ui(if (current.area != null) "Ausgewählter Bereich" else if (current.end > current.start) "Auswahl" else "Ganze Notiz"),
            fontSize = 12.sp, color = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.65f), modifier = Modifier.weight(1f),
        )
        val select = model.selectAiArea
        if (select != null) AiIconButton("square-dashed-mouse-pointer", "Bereich auswählen und als Bild senden") { controller.close(); select() }
        if (current.area == null) AiIconButton("ellipsis", "Mehr Aktionen") { controller.showMore() }
        AiIconButton("settings-2", "Anbieter und Modell") { controller.close(); model.openAiSettings() }
    }
}

/** The model takes no pictures: what it is, and what works instead. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun AiNoPicturesBody(model: FaNotesViewModel, phase: AiActPhase.NoPictures, provider: String) {
    val scheme = MaterialTheme.colorScheme
    Text(ui("{provider} kann mit dem gewählten Modell keine Bilder lesen.").replace("{provider}", provider), fontSize = 14.sp)
    val text = phase.text
    if (text == null) CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp)
    else if (text.isNotBlank()) {
        Text(ui("Dieser Text wurde im Bereich erkannt:"), fontSize = 13.sp, color = scheme.onSurface.copy(alpha = 0.7f))
        Text(text, fontSize = 14.sp, lineHeight = 20.sp, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(scheme.background).padding(12.dp))
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        if (!text.isNullOrBlank()) AiChip("Nur diesen Text senden", primary = true) { model.aiActions.sendAreaText(text) }
        AiChip("Anbieter und Modell") { model.aiActions.close(); model.openAiSettings() }
        AiChip("Zurück") { model.aiActions.back() }
    }
}
