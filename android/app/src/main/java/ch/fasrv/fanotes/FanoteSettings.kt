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
import ch.fasrv.fanotes.sync.FanoteRolloutStatus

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
            "Jede Notiz wird eine Datei mit Text, Handschrift, PDF und Bildern. Vorher wird alles gesichert; die Umwandlung lässt sich rückgängig machen.",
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
    is FanoteRolloutStatus.Ran -> if (status.report.failed.isEmpty()) {
        ui("Alle Notizen verwenden das neue Format.")
    } else {
        ui("Einige Notizen konnten nicht umgewandelt werden; sie bleiben im alten Format:") + " " + status.report.failed.size
    }
    is FanoteRolloutStatus.Stopped -> ui("Die Umwandlung wurde unterbrochen und läuft beim nächsten Start weiter.")
}
