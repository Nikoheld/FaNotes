package ch.fasrv.fanotes

import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier

// The Play build: Google Play installs and updates it. It has no updater, no APK download or install code,
// no Updates page and no REQUEST_INSTALL_PACKAGES (src/play/AndroidManifest.xml). Same entry points as
// src/github/java/ch/fasrv/fanotes/SelfUpdate.kt, which does the work in the sideload build.

/** False in the Play build: Settings has no Updates page. */
internal const val SELF_UPDATE = false

/** Play checks for updates itself. */
@Suppress("UNUSED_PARAMETER")
internal fun FaNotesViewModel.checkUpdateOnStart(desk: Map<String, String>) = Unit

@Suppress("UNUSED_PARAMETER")
@Composable
internal fun UpdateOfferDialog(model: FaNotesViewModel) = Unit

@Suppress("UNUSED_PARAMETER")
@Composable
internal fun UpdatesSettings(model: FaNotesViewModel, settings: Map<String, String>, modifier: Modifier) = Unit

/**
 * Whether the OneNote importer and the add-on store are offered. The Play build leaves the OneNote tools out (16 KB page size) and never runs add-ons, so both are hidden. (B-24)
 */
internal const val DESKTOP_ONLY_TOOLS = false
