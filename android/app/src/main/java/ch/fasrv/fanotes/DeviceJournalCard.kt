package ch.fasrv.fanotes

import android.content.ClipData
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Description
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.audit.AuditJournal
import ch.fasrv.fanotes.desk.ChromeText
import java.io.File
import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.time.format.FormatStyle
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

private fun t(source: String) = ChromeText.ui(source)

private fun sizeText(bytes: Long): String {
    val (value, unit) = if (bytes >= 1024 * 1024) bytes / 1048576.0 to "MB" else bytes / 1024.0 to "KB"
    return String.format(ChromeText.locale, if (value < 10) "%.1f" else "%.0f", value) + " " + unit
}

private fun dayText(day: String): String = LocalDate.parse(day).format(DateTimeFormatter.ofLocalizedDate(FormatStyle.LONG).withLocale(ChromeText.locale))

/** The folder of the reports that were made to be shared. The next one, and the next start of the app, remove the ones before. */
internal const val AUDIT_REPORT_FOLDER = "audit-report"

/** Makes the report and gives its file. Waits for the disk: never on the main thread. */
internal fun makeAuditReport(context: Context, graph: AppGraph, day: LocalDate = LocalDate.now()): File {
    val folder = File(context.cacheDir, AUDIT_REPORT_FOLDER)
    folder.listFiles()?.forEach { it.delete() }
    folder.mkdirs()
    val file = File(folder, "FaNotes-Pruefbericht-$day.zip")
    try { file.outputStream().use { graph.deviceJournal.report(graph, it) } } catch (error: Exception) { file.delete(); throw error }
    return file
}

/** Android's own dialog: the owner decides which app gets the file. */
private fun shareAuditReport(context: Context, file: File) {
    val uri = androidx.core.content.FileProvider.getUriForFile(context, "${context.packageName}.files", file)
    val send = Intent(Intent.ACTION_SEND).setType("application/zip").putExtra(Intent.EXTRA_STREAM, uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
    send.clipData = ClipData.newRawUri(null, uri)
    context.startActivity(Intent.createChooser(send, t("Prüfbericht exportieren")))
}

/** "Protokoll auf diesem Gerät": the same card as on the desktop (AuditSettingsSection.tsx). Its switch is no setting, so nothing that writes settings touches it. */
@Composable
internal fun DeviceJournalCard(graph: AppGraph, modifier: Modifier = Modifier) {
    val journal = graph.deviceJournal.journal
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf<AuditJournal.Status?>(null) }
    var busy by remember { mutableStateOf(false) }
    var notice by remember { mutableStateOf("") }
    LaunchedEffect(Unit) { status = withContext(Dispatchers.IO) { runCatching { journal.status() }.getOrNull() } }
    val now = status ?: return

    fun run(failed: String, work: () -> String) {
        if (busy) return
        busy = true
        notice = ""
        scope.launch {
            notice = try { withContext(Dispatchers.IO) { work() } } catch (error: kotlinx.coroutines.CancellationException) { throw error } catch (_: Exception) { failed }
            status = withContext(Dispatchers.IO) { runCatching { journal.status() }.getOrDefault(now) }
            busy = false
        }
    }

    SettingCard("Protokoll auf diesem Gerät", Icons.Filled.Description, modifier) {
        SettingRow("Protokoll führen", "Hält Ereignisse wie Start, Speichern, Sync und Fehler für die Fehlersuche fest, ohne Namen und Texte deiner Notizen. Es bleibt auf diesem Gerät und wird nie gesendet.") {
            Switch(
                checked = now.on,
                enabled = !busy,
                modifier = Modifier.semantics { contentDescription = t("Protokoll führen") },
                onCheckedChange = { on ->
                    run(if (on) "Das Protokoll konnte nicht eingeschaltet werden." else "Das Protokoll ist aus. Die Einstellung ließ sich aber nicht speichern, nach dem nächsten Start läuft es wieder.") { journal.setOn(on); "" }
                },
            )
        }
        SettingRow("Gespeichertes Protokoll", "Höchstens 8 MB und 30 Tage.") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = androidx.compose.ui.Alignment.CenterVertically) {
                Text(
                    now.since?.let { t("{p1} seit {p2}").replace("{p1}", sizeText(now.bytes)).replace("{p2}", dayText(it)) } ?: t("Noch leer"),
                    fontSize = 12.sp, color = LocalStatusInk.current.muted,
                )
                DiagnosticsButton("Löschen", !busy) {
                    run("Ein Teil des Protokolls ließ sich nicht löschen.") { if (journal.clear()) "Protokoll gelöscht." else "Ein Teil des Protokolls ließ sich nicht löschen." }
                }
            }
        }
        val message = notice.ifEmpty { if (now.on && now.failure != null) "Im Moment kann nichts gespeichert werden. Prüfe, ob auf dem Laufwerk noch Platz ist." else "" }
        SettingRow(
            "Prüfbericht exportieren",
            "Erstellt eine Datei mit dem Protokoll, dem Sync-Stand, der Speicherbelegung und den Einstellungen, ohne Namen und Texte. Du entscheidest, wohin du sie teilst.",
            divider = message.isNotEmpty(),
        ) {
            DiagnosticsButton("Exportieren", !busy) {
                run("Der Prüfbericht konnte nicht erstellt werden.") {
                    val file = makeAuditReport(context.applicationContext, graph)
                    scope.launch { runCatching { shareAuditReport(context, file) }.onFailure { notice = "Der Prüfbericht konnte nicht erstellt werden." } }
                    ""
                }
            }
        }
        if (message.isNotEmpty()) Text(t(message), fontSize = 12.sp, color = LocalStatusInk.current.soft, modifier = Modifier.padding(15.dp))
    }
}
