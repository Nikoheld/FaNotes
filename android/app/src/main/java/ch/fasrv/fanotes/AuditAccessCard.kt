package ch.fasrv.fanotes

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Shield
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.desk.ChromeText
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun t(source: String) = ChromeText.ui(source)

private val DURATIONS = mapOf(15 to "15 Minuten", 60 to "1 Stunde", 240 to "4 Stunden", 480 to "8 Stunden")
private val QUESTIONS = mapOf(15 to "Prüfzugriff für 15 Minuten einschalten?", 60 to "Prüfzugriff für 1 Stunde einschalten?", 240 to "Prüfzugriff für 4 Stunden einschalten?", 480 to "Prüfzugriff für 8 Stunden einschalten?")

private fun describe(entry: AuditAccessLog.Entry): String = when (entry.kind) {
    "start" -> t("Eingeschaltet")
    "read" -> t("Prüfbericht gelesen") + if (entry.count > 1) " · ${entry.count}×" else ""
    else -> t(when (entry.reason) {
        "stopped-by-owner", "again" -> "Von dir beendet"
        "expired" -> "Zeit abgelaufen"
        "off" -> "Vom Programm beendet"
        "other-vault" -> "Beendet, weil ein anderer Vault geöffnet wurde"
        "closed" -> "Beendet, weil FaNotes geschlossen wurde"
        else -> "Beendet"
    })
}

/** "Prüfzugriff": the only place where the access can be switched on ([AuditAccess]), and always with a question. */
@Composable
internal fun AuditAccessCard(graph: AppGraph, modifier: Modifier = Modifier) {
    val access = graph.auditAccess
    val session by access.session.collectAsStateWithLifecycle()
    val scope = rememberCoroutineScope()
    var minutes by remember { mutableStateOf(60) }
    var asking by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    var entries by remember { mutableStateOf<List<AuditAccessLog.Entry>>(emptyList()) }
    var history by remember { mutableStateOf(false) }
    LaunchedEffect(session, history) { if (history) entries = withContext(Dispatchers.IO) { access.log.entries(session != null) } }
    val muted = LocalStatusInk.current.muted

    SettingCard("Prüfzugriff", Icons.Filled.Shield, modifier) {
        SettingRow("Ein KI-Programm nachsehen lassen", "Für die Fehlersuche mit einem Computer, den du über USB-Debugging verbunden hast. Das Programm liest den Prüfbericht: Protokoll, Sync-Stand, Speicherbelegung und Einstellungen, ohne Namen und Texte. Notizen liest es nicht. Was es liest, kann es an seinen Anbieter senden.") {
            Column(horizontalAlignment = Alignment.End, verticalArrangement = Arrangement.spacedBy(8.dp)) {
                val on = session
                if (on != null) {
                    DiagnosticsButton("Zugriff beenden", true) { access.end("stopped-by-owner") }
                } else {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for ((choice, label) in DURATIONS) StatsScopeChip(label, choice == minutes) { minutes = choice }
                    }
                    DiagnosticsButton("Einschalten …", true) { notice = ""; asking = true }
                }
                Text(
                    on?.let { t("Eingeschaltet. Er endet um {p1}, oder wenn FaNotes beendet wird.").replace("{p1}", DateFormat.getTimeInstance(DateFormat.SHORT, ChromeText.locale).format(Date(it.until))) } ?: t("Ausgeschaltet"),
                    fontSize = 12.sp, color = muted,
                )
            }
        }
        Text(
            t("Nur du kannst ihn einschalten, hier und mit einer Bestätigung. Solange er an ist, steht das oben im Fenster. Ist FaNotes nicht auf dem Bildschirm, bekommt das Programm keine Antwort. Er endet nach der gewählten Zeit, oder wenn FaNotes beendet wird. Er ersetzt keinen Schutz: Ein Computer mit USB-Debugging sieht auch ohne ihn vieles auf diesem Tablet, zum Beispiel den Bildschirm."),
            fontSize = 12.sp, color = muted, modifier = Modifier.padding(15.dp),
        )
        if (notice.isNotEmpty()) Text(t(notice), fontSize = 12.sp, color = LocalStatusInk.current.soft, modifier = Modifier.padding(horizontal = 15.dp))
        SettingRow("Bisherige Zugriffe", "Jeder Zugriff wird aufgeschrieben, nur auf diesem Gerät.", divider = false) {
            DiagnosticsButton(if (history) "Ausblenden" else "Anzeigen", true) { history = !history }
        }
        if (history) Column(Modifier.padding(start = 15.dp, end = 15.dp, bottom = 15.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            if (entries.isEmpty()) Text(t("Noch keine Zugriffe"), fontSize = 12.sp, color = muted)
            val format = DateFormat.getDateTimeInstance(DateFormat.SHORT, DateFormat.SHORT, ChromeText.locale)
            for (entry in entries.take(60)) Text("${format.format(Date(entry.at))}  ${describe(entry)}", fontSize = 12.sp, color = muted)
        }
    }

    if (asking) AlertDialog(
        onDismissRequest = { asking = false },
        title = { Text(t(QUESTIONS.getValue(minutes))) },
        text = { Text(t("Ein KI-Programm auf dem verbundenen Computer kann dann den Prüfbericht lesen, ohne Namen und Texte. Was es liest, kann es an seinen Anbieter senden.")) },
        dismissButton = { TextButton({ asking = false }) { Text(t("Abbrechen")) } },
        confirmButton = {
            TextButton({
                asking = false
                scope.launch {
                    try { withContext(Dispatchers.IO) { access.begin(minutes) } } catch (_: java.io.IOException) { notice = "Der Prüfzugriff konnte nicht eingeschaltet werden." }
                }
            }) { Text(t("Einschalten")) }
        },
    )
}
