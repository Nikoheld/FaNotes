package ch.fasrv.fanotes

import android.app.Application
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.SystemUpdate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// The sideload build's updater: it reads the GitHub release list on the update channel, downloads the
// release APK and hands it to the package installer (AndroidUpdateInstall.kt). src/play has the same
// entry points without any of this, because Google Play updates the Play build.

/** True in the sideload build: Settings shows the Updates page. */
internal const val SELF_UPDATE = true

/** An emulator or Robolectric: every start there asked GitHub twice, and one address has 60 requests an hour for everything. */
internal fun isTestDevice(fingerprint: String?, hardware: String?): Boolean =
    fingerprint == "robolectric" || hardware == "ranchu" || hardware == "goldfish" || hardware == "robolectric"

/** Called once when the main screen opens. The button in the settings still asks on every device. */
internal fun FaNotesViewModel.checkUpdateOnStart(desk: Map<String, String>) {
    if (isTestDevice(android.os.Build.FINGERPRINT, android.os.Build.HARDWARE)) return
    if (desk["update-check"] != "off") checkUpdate()
}

fun FaNotesViewModel.clearUpdateOffer() {
    updateOffer.value = null
    updateLabel.value = ""
}

fun FaNotesViewModel.checkUpdate() {
    if (updateBusy.value) return
    updateBusy.value = true
    updateLabel.value = "Suche nach einem Release…"
    val channel = ch.fasrv.fanotes.desk.updateChannelId(deskSettings.value["update-channel"])
    val installed = installedVersion
    viewModelScope.launch {
        val outcome = withContext(Dispatchers.IO) {
            runCatching {
                val client = okhttp3.OkHttpClient()
                // The list is ordered by publication time and capped, so the newest
                // stable can sit behind a long prerelease run: also ask for /latest.
                // One of the two failing never hides an update; both failing does.
                fun fetch(url: String): List<ch.fasrv.fanotes.desk.GithubAndroidRelease> {
                    val request = okhttp3.Request.Builder()
                        .url(url)
                        .header("Accept", "application/vnd.github+json")
                        .header("User-Agent", "FaNotes-Android")
                        .build()
                    return client.newCall(request).execute().use { response ->
                        if (!response.isSuccessful) error("Release-Liste ${response.code}")
                        ch.fasrv.fanotes.desk.androidReleasesFromGithub(response.body?.string().orEmpty())
                    }
                }
                val listed = runCatching { fetch("https://api.github.com/repos/Nikoheld/FaNotes/releases?per_page=100") }
                val latest = runCatching { fetch("https://api.github.com/repos/Nikoheld/FaNotes/releases/latest") }
                if (listed.isFailure && latest.isFailure) throw listed.exceptionOrNull() ?: IllegalStateException("Release-Liste")
                ch.fasrv.fanotes.desk.chooseAndroidUpdate(
                    installed,
                    channel,
                    listed.getOrDefault(emptyList()) + latest.getOrDefault(emptyList()),
                )
            }
        }
        updateBusy.value = false
        outcome.onSuccess { offer ->
            updateOffer.value = offer
            updateLabel.value = if (offer == null) {
                if (installed.isBlank()) "Kein neueres Release." else "$installed ist aktuell"
            } else {
                "Neu: ${offer.version}"
            }
        }.onFailure {
            updateOffer.value = null
            updateLabel.value = "Die Prüfung ist fehlgeschlagen."
        }
    }
}

fun FaNotesViewModel.downloadAndroidUpdate(onReady: (java.io.File) -> Unit) {
    val offer = updateOffer.value ?: return
    if (updateBusy.value) return
    updateBusy.value = true
    updateLabel.value = "APK wird geladen…"
    viewModelScope.launch {
        val file = withContext(Dispatchers.IO) {
            runCatching { downloadAndroidApk(getApplication<Application>(), offer) }.getOrNull()
        }
        updateBusy.value = false
        if (file == null) {
            updateLabel.value = "Die APK konnte nicht geladen werden."
        } else {
            updateLabel.value = "APK bereit: ${offer.version}"
            onReady(file)
        }
    }
}

/** Offers a newer release found by [checkUpdate]. */
@Composable
internal fun UpdateOfferDialog(model: FaNotesViewModel) {
    val context = LocalContext.current
    val updateOffer by model.updateOffer.collectAsStateWithLifecycle()
    val updateBusy by model.updateBusy.collectAsStateWithLifecycle()
    val updateLabel by model.updateLabel.collectAsStateWithLifecycle()
    val offered = updateOffer
    if (offered != null) {
        AlertDialog(
            onDismissRequest = { model.clearUpdateOffer() },
            title = { Text("FaNotes ${offered.version}") },
            text = {
                Text(
                    updateLabel.ifBlank { ui("Eine neuere Version liegt auf GitHub bereit.") },
                    fontSize = 14.sp,
                )
            },
            confirmButton = {
                TextButton(
                    enabled = !updateBusy,
                    onClick = { model.downloadAndroidUpdate { file -> installAndroidApk(context, file) } },
                ) { Text(ui(if (updateBusy) "Lädt…" else "Installieren")) }
            },
            dismissButton = {
                TextButton(onClick = { model.clearUpdateOffer() }, enabled = !updateBusy) { Text(ui("Später")) }
            },
        )
    }
}

/** The Updates page of Settings: installed version, channel, automatic check and the manual check. */
@Composable
internal fun UpdatesSettings(model: FaNotesViewModel, settings: Map<String, String>, modifier: Modifier) {
    val update by model.updateLabel.collectAsStateWithLifecycle()
    val updateOffer by model.updateOffer.collectAsStateWithLifecycle()
    val updateBusy by model.updateBusy.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val channel = ch.fasrv.fanotes.desk.updateChannelId(settings["update-channel"])
    val copy = ch.fasrv.fanotes.desk.updateChannelCopy(channel)
    val offer = updateOffer
    val busy = updateBusy
    SettingCard("Updates", Icons.Filled.SystemUpdate, modifier) {
        SettingRow("Installiert", copy.small) {
            Column {
                Text(model.installedVersion.ifBlank { "—" }, fontSize = 12.sp)
                if (update.isNotBlank()) Text(ui(update), fontSize = 12.sp, color = LocalStatusInk.current.muted)
            }
        }
        SettingRow("Update-Kanal", copy.description) {
            Column {
                listOf("stable" to "Stable", "beta" to "Beta", "nightly" to "Nightly").forEach { (id, label) ->
                    Text(
                        ui(label),
                        fontSize = 12.sp,
                        fontWeight = if (channel == id) FontWeight.SemiBold else FontWeight.Normal,
                        color = if (channel == id) MaterialTheme.colorScheme.onSurface else LocalStatusInk.current.soft,
                        modifier = Modifier.clickable {
                            model.updateDesk("update-channel", id)
                            model.clearUpdateOffer()
                        }.padding(vertical = 4.dp),
                    )
                }
            }
        }
        SettingRow("Automatisch nach Updates suchen", copy.auto) {
            Switch(
                checked = settings["update-check"] != "off",
                onCheckedChange = { model.updateDesk("update-check", if (it) "on" else "off") },
            )
        }
        SettingRow("Release", divider = false) {
            Column {
                TextButton(onClick = { model.checkUpdate() }, enabled = !busy) { Text(ui("Nach einem Release suchen")) }
                if (offer != null) {
                    TextButton(
                        onClick = { model.downloadAndroidUpdate { file -> installAndroidApk(context, file) } },
                        enabled = !busy,
                    ) { Text(ui("APK laden und installieren")) }
                }
            }
        }
    }
}

/**
 * Whether the OneNote importer and the add-on store are offered. The sideload build ships the OneNote tools. (B-24)
 */
internal const val DESKTOP_ONLY_TOOLS = true
