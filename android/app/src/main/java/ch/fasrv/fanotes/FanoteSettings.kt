package ch.fasrv.fanotes

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Description
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import ch.fasrv.fanotes.sync.FANOTE_ALIAS_LIST_UNREADABLE
import ch.fasrv.fanotes.sync.FanoteRolloutStatus
import ch.fasrv.fanotes.sync.FanoteRunOutcome
import ch.fasrv.fanotes.sync.fanoteRunOutcome

/**
 * The `.fanote` feature flag (default off) and what the conversion did last. Off: `.fanote` notes open read-only and
 * nothing is converted. On: the vault converts (a local vault at once, a synced account once every device is ready).
 */
@Composable
internal fun FanoteFormatCard(model: FaNotesViewModel, settings: Map<String, String>, modifier: Modifier = Modifier) {
    val on = settings["fanote-format"] != "off"
    val status by model.fanoteRolloutStatus.collectAsState()
    SettingCard("Notizformat", Icons.Filled.Description, modifier) {
        SettingRow(
            "Neues Notizformat (.fanote)",
            "Jede Notiz wird eine Datei mit Text, Handschrift, PDF und Bildern. Vorher wird alles gesichert. Rückgängig machen lässt sich die Umwandlung nicht auf dem Tablet, sondern nur in der Desktop-App, wenn die Notizen über dein FaNotes-Konto synchronisiert sind; das gilt dann für alle deine Geräte.",
            divider = status == null,
        ) {
            Switch(checked = on, onCheckedChange = { model.setFanoteFormat(it) })
        }
        status?.let { current ->
            Column(Modifier.fillMaxWidth().padding(horizontal = 15.dp, vertical = 10.dp)) {
                Text(fanoteStatusText(current), fontSize = 12.sp, color = LocalStatusInk.current.muted)
            }
        }
    }
}

private const val FANOTE_LIST_UNREADABLE_TEXT =
    "Die Umwandlung kann nicht beginnen: Die Liste der alten Notiznamen (.fanotes/fanote-aliases.json) lässt sich nicht lesen. Die Notizen bleiben im alten Format."

private fun fanoteStatusText(status: FanoteRolloutStatus): String = when (status) {
    FanoteRolloutStatus.FlagOff -> ui("Aus: .fanote-Notizen lassen sich ansehen, aber nicht bearbeiten.")
    is FanoteRolloutStatus.Waiting -> when (status.state) {
        "converted" -> ui("Alle Notizen verwenden das neue Format.")
        "local" -> ui("Alle Notizen verwenden das neue Format.")
        else -> ui("Der Sync-Server lässt die Umwandlung noch nicht zu.")
    }
    is FanoteRolloutStatus.Blocked -> ui("Warten auf Geräte, die noch aktualisiert oder abgemeldet werden müssen:") + " " +
        status.devices.joinToString(", ") { it.name.ifBlank { it.platform } }
    is FanoteRolloutStatus.OtherLeader -> ui("Ein anderes Gerät wandelt die Notizen gerade um.")
    is FanoteRolloutStatus.Ran -> when (fanoteRunOutcome(status.report)) {
        FanoteRunOutcome.DONE -> ui("Alle Notizen verwenden das neue Format.")
        FanoteRunOutcome.FAILED_NOTES -> ui("Einige Notizen konnten nicht umgewandelt werden; sie bleiben im alten Format:") + " " + status.report.failed.size
        FanoteRunOutcome.UNFINISHED -> ui("Noch nicht alle Notizen verwenden das neue Format. Die Umwandlung wird später fortgesetzt.")
        FanoteRunOutcome.LIST_UNREADABLE -> ui(FANOTE_LIST_UNREADABLE_TEXT)
    }
    is FanoteRolloutStatus.Stopped -> if (status.reason == FANOTE_ALIAS_LIST_UNREADABLE) ui(FANOTE_LIST_UNREADABLE_TEXT)
        else ui("Die Umwandlung wurde unterbrochen und läuft beim nächsten Start weiter.")
}
