package ch.fasrv.fanotes

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.ArrowDropDown
import androidx.compose.material.icons.filled.Fullscreen
import androidx.compose.material.icons.filled.FullscreenExit
import androidx.compose.material.icons.filled.Menu
import androidx.compose.material.icons.filled.MoreVert
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.boundsInWindow
import androidx.compose.ui.layout.findRootCoordinates
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import ch.fasrv.fanotes.desk.Breadcrumb
import ch.fasrv.fanotes.desk.ChromeText

/**
 * The one slim bar of the app: file drawer button, note title (opens the open-notes panel),
 * save dot, search, focus and an overflow menu with everything the old ribbon, tab bar
 * and status bar offered. It replaces three stacked bars (about 160 dp) with 48 dp.
 */
/** Where the pen pill sits in the top row: window pixels, written by the bar, read by the note page. */
internal object BarSlot {
    var startPx by androidx.compose.runtime.mutableIntStateOf(0)
    var endPx by androidx.compose.runtime.mutableIntStateOf(0)
    var rowPx by androidx.compose.runtime.mutableIntStateOf(0)
    fun clear() {
        startPx = 0
        endPx = 0
        rowPx = 0
    }
}

/** Height of the top row. */
internal val TopRowHeight = ch.fasrv.fanotes.desk.NOTE_TOP_BAR_DP.dp

/**
 * The one slim row of the app (48 dp): file drawer button, note title (opens the open-notes card), save dot, search,
 * focus and an overflow menu with everything the old ribbon, tab bar and status bar offered. With [overlay] (a note is
 * open) it is drawn over the page as two rounded islands, the title on the left and the actions on the right; the gap
 * between them is where the pen tools sit, so the whole top of a note is one row. Without it (browse screens) it is a
 * normal bar above the content.
 */
@Composable
fun CompactTopBar(
    destination: String,
    title: String,
    noteOpen: Boolean,
    penOpen: Boolean,
    aiOpen: Boolean,
    tabCount: Int,
    tabsOpen: Boolean,
    saveLabel: String,
    canBack: Boolean,
    canForward: Boolean,
    syncText: String,
    syncState: ch.fasrv.fanotes.sync.SyncPublicState,
    conflicts: Int,
    onMenu: () -> Unit,
    onTabs: () -> Unit,
    onSearch: () -> Unit,
    onFocus: () -> Unit,
    onSave: () -> Unit,
    onDestination: (String) -> Unit,
    onPalette: () -> Unit,
    onPen: () -> Unit,
    onBack: () -> Unit,
    onForward: () -> Unit,
    onStatus: () -> Unit,
    modifier: Modifier = Modifier,
    overlay: Boolean = false,
) {
    val touch = LocalTouch.current
    val ink = LocalStatusInk.current
    var menu by remember { mutableStateOf(false) }
    val density = androidx.compose.ui.platform.LocalDensity.current
    val pill = RoundedCornerShape(ch.fasrv.fanotes.desk.PILL_DP.dp)
    val islandColor = MaterialTheme.colorScheme.surface

    val left: @Composable () -> Unit = {
        BarIcon(ui("Dateileiste"), onMenu) { Icon(Icons.Filled.Menu, contentDescription = null) }
        Row(
            Modifier
                .widthIn(max = if (overlay) 190.dp else 2000.dp)
                .heightIn(min = 40.dp)
                .clip(pill)
                .background(if (tabsOpen) MaterialTheme.colorScheme.surfaceVariant else Color.Transparent)
                .clickable(onClickLabel = ui("Offene Notizen"), enabled = tabCount > 0 || noteOpen, onClick = onTabs)
                .padding(start = 8.dp, end = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                presentTitle(title),
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (tabCount > 1) {
                Spacer(Modifier.size(6.dp))
                Text(
                    "$tabCount",
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                    color = ink.muted,
                    modifier = Modifier.clip(pill).background(MaterialTheme.colorScheme.surfaceVariant).padding(horizontal = 7.dp, vertical = 1.dp),
                )
            }
        }
    }
    val right: @Composable () -> Unit = {
        if (noteOpen && saveLabel.isNotBlank()) {
            // One dot for save and sync: the worse of the two tones, plus a tiny count of changes waiting for upload.
            val tone = when (ch.fasrv.fanotes.sync.noteDotTone(ch.fasrv.fanotes.desk.statusSaveTone(saveLabel), syncState)) {
                "danger" -> MaterialTheme.colorScheme.error
                "warning" -> ink.warning
                else -> ink.success
            }
            val saveText = ChromeText.ui(saveLabel) + ", " + ChromeText.ui(syncText)
            val badge = ch.fasrv.fanotes.sync.noteDotBadge(syncState)
            Box(
                Modifier
                    .size(40.dp)
                    .clip(CircleShape)
                    .clickable(onClickLabel = ui("Jetzt speichern"), onClick = onSave)
                    .semantics { contentDescription = saveText },
                contentAlignment = Alignment.Center,
            ) {
                Box(Modifier.size(10.dp).clip(CircleShape).background(tone))
                if (badge.isNotEmpty()) {
                    Text(
                        badge,
                        fontSize = 9.sp,
                        fontWeight = FontWeight.SemiBold,
                        color = ink.muted,
                        maxLines = 1,
                        modifier = Modifier.align(Alignment.TopEnd).padding(top = 5.dp, end = 3.dp),
                    )
                }
            }
        }
        if (conflicts > 0) {
            val conflictLabel = ui("Konflikte")
            Surface(
                onClick = { onDestination("conflicts") },
                modifier = Modifier.heightIn(min = 40.dp).padding(vertical = 6.dp).semantics { contentDescription = conflictLabel },
                shape = pill,
                color = MaterialTheme.colorScheme.error.copy(alpha = 0.14f),
            ) {
                Box(Modifier.padding(horizontal = 12.dp), contentAlignment = Alignment.Center) {
                    Text("$conflicts", color = MaterialTheme.colorScheme.error, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
                }
            }
        }
        BarIcon(ui("Suchen"), onSearch) { Icon(Icons.Filled.Search, contentDescription = null) }
        BarIcon(ui("Fokus"), onFocus) { Icon(Icons.Filled.Fullscreen, contentDescription = null) }
        Box {
            BarIcon(ui("Mehr"), { menu = true }) { Icon(Icons.Filled.MoreVert, contentDescription = null) }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                @Composable fun item(label: String, active: Boolean = false, enabled: Boolean = true, action: () -> Unit) {
                    DropdownMenuItem(
                        text = { Text(ChromeText.ui(label), fontWeight = if (active) FontWeight.SemiBold else FontWeight.Normal) },
                        enabled = enabled,
                        modifier = Modifier.heightIn(min = maxOf(touch.menuRowDp, 48).dp),
                        onClick = {
                            menu = false
                            action()
                        },
                    )
                }
                ch.fasrv.fanotes.desk.RIBBON_PRIMARY.forEach { entry ->
                    val active = ch.fasrv.fanotes.desk.ribbonItemActive(entry.id, destination, penOpen, aiOpen)
                    if (entry.id == "pen") {
                        item(if (penOpen) "Zur Tastatur wechseln" else "Stift", active) { onPen() }
                    } else {
                        item(entry.label, active) { onDestination(entry.id) }
                    }
                }
                item("Einstellungen", destination == "settings") { onDestination("settings") }
                HorizontalDivider()
                ch.fasrv.fanotes.desk.RIBBON_TOOLS.forEach { entry ->
                    val active = ch.fasrv.fanotes.desk.ribbonItemActive(entry.id, destination, penOpen, aiOpen)
                    item(entry.label, active) {
                        when (entry.id) {
                            "commands" -> onPalette()
                            "focus" -> onFocus()
                            else -> onDestination(entry.id)
                        }
                    }
                }
                HorizontalDivider()
                item("Zurück", enabled = canBack) { onBack() }
                item("Vor", enabled = canForward) { onForward() }
                item("Status") { onStatus() }
            }
        }
    }

    if (overlay) {
        androidx.compose.runtime.DisposableEffect(Unit) { onDispose { BarSlot.clear() } }
        Row(modifier.fillMaxWidth().height(TopRowHeight).padding(horizontal = 4.dp), verticalAlignment = Alignment.Top) {
            Row(
                Modifier
                    .height(TopRowHeight)
                    .shadow(6.dp, pill)
                    .clip(pill)
                    .background(islandColor)
                    .keepsTouches()
                    .onGloballyPositioned { coords ->
                        val bounds = coords.boundsInWindow()
                        BarSlot.startPx = bounds.right.toInt()
                        BarSlot.rowPx = coords.size.height
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) { left() }
            Spacer(Modifier.weight(1f))
            Row(
                Modifier
                    .height(TopRowHeight)
                    .shadow(6.dp, pill)
                    .clip(pill)
                    .background(islandColor)
                    .keepsTouches()
                    .onGloballyPositioned { coords ->
                        BarSlot.endPx = (coords.findRootCoordinates().size.width - coords.boundsInWindow().left).toInt()
                    },
                verticalAlignment = Alignment.CenterVertically,
            ) { right() }
        }
    } else {
        Surface(
            modifier = modifier.fillMaxWidth(),
            color = MaterialTheme.colorScheme.surface,
            shape = RoundedCornerShape(bottomStart = ch.fasrv.fanotes.desk.SHAPE_MEDIUM_DP.dp, bottomEnd = ch.fasrv.fanotes.desk.SHAPE_MEDIUM_DP.dp),
            shadowElevation = 3.dp,
        ) {
            Row(Modifier.fillMaxWidth().height(TopRowHeight).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) { left() }
                right()
            }
        }
    }
}

@Composable
private fun BarIcon(label: String, onClick: () -> Unit, icon: @Composable () -> Unit) {
    IconButton(onClick = onClick, modifier = Modifier.size(48.dp).semantics { contentDescription = label }) { icon() }
}

private fun presentTitle(text: String) = ch.fasrv.fanotes.desk.presentNoteText(text)

/** Round button that brings the chrome back after focus mode hid everything. */
@Composable
fun FocusRestoreButton(onClick: () -> Unit, modifier: Modifier = Modifier) {
    val label = ui("Fokus beenden")
    Surface(
        onClick = onClick,
        modifier = modifier.size(48.dp).semantics { contentDescription = label },
        shape = CircleShape,
        color = MaterialTheme.colorScheme.surface.copy(alpha = 0.88f),
        shadowElevation = 6.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)),
    ) {
        Box(contentAlignment = Alignment.Center) { Icon(Icons.Filled.FullscreenExit, contentDescription = null) }
    }
}

/** The open notes (what the tab bar was) in a rounded card that drops from the title; all tab actions stay. */
@Composable
fun TabsPanel(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Surface(
        modifier = modifier.padding(horizontal = 8.dp, vertical = 6.dp).fillMaxWidth(),
        shape = RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_MEDIUM_DP.dp),
        color = MaterialTheme.colorScheme.surface,
        shadowElevation = 8.dp,
        border = BorderStroke(1.dp, MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f)),
    ) {
        Box(Modifier.clip(RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_MEDIUM_DP.dp))) { content() }
    }
}

/** What the status bar showed (words, language, sync, save, path), now one tap away from the overflow menu. */
@Composable
fun StatusDialog(
    words: Int,
    showWords: Boolean,
    language: String,
    syncText: String,
    conflicts: Int,
    saveLabel: String,
    mode: String,
    worksheets: String?,
    crumbs: List<Breadcrumb>,
    onCrumb: (String) -> Unit,
    onSync: () -> Unit,
    onSave: () -> Unit,
    onDismiss: () -> Unit,
) {
    val ink = LocalStatusInk.current
    Dialog(onDismissRequest = onDismiss) {
        Surface(
            shape = RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_LARGE_DP.dp),
            color = MaterialTheme.colorScheme.surface,
            shadowElevation = 12.dp,
        ) {
            Column(Modifier.padding(20.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                Text(ui("Status"), fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
                if (crumbs.isNotEmpty()) {
                    Row(Modifier.horizontalScroll(rememberScrollState()), verticalAlignment = Alignment.CenterVertically) {
                        crumbs.forEachIndexed { index, crumb ->
                            if (index > 0) Text("›", color = ink.muted, modifier = Modifier.padding(horizontal = 4.dp))
                            val label = ch.fasrv.fanotes.desk.presentNoteText(crumb.label)
                            Text(
                                label,
                                fontWeight = if (crumb.isNote) FontWeight.SemiBold else FontWeight.Normal,
                                color = if (crumb.isNote) MaterialTheme.colorScheme.onSurface else ink.muted,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_SMALL_DP.dp))
                                    .clickable(enabled = !crumb.isNote) { onDismiss(); onCrumb(crumb.path) }
                                    .heightIn(min = 40.dp)
                                    .padding(horizontal = 8.dp, vertical = 10.dp)
                                    .widthIn(max = 200.dp),
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
                StatusRow(ui("Modus"), listOfNotNull(mode.takeIf { it.isNotBlank() }, worksheets).joinToString(" · ").ifBlank { "-" })
                if (showWords) StatusRow(ui("Wörter"), "$words")
                if (language.isNotBlank()) StatusRow(ui("Sprache"), language)
                StatusRow(ui("Synchronisation"), ChromeText.ui(syncText), onClick = { onDismiss(); onSync() })
                if (conflicts > 0) StatusRow(ui("Konflikte"), "$conflicts", onClick = { onDismiss(); onSync() })
                if (saveLabel.isNotBlank()) StatusRow(ui("Speichern"), ChromeText.ui(saveLabel), onClick = { onSave() })
                StatusRow(ui("Speicherort"), ChromeText.ui(ch.fasrv.fanotes.desk.STATUS_LOCAL_PRIVATE))
            }
        }
    }
}

@Composable
private fun StatusRow(label: String, value: String, onClick: (() -> Unit)? = null) {
    Row(
        Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(ch.fasrv.fanotes.desk.SHAPE_SMALL_DP.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .heightIn(min = 44.dp)
            .padding(horizontal = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(label, color = LocalStatusInk.current.muted, modifier = Modifier.weight(1f))
        Text(value, fontWeight = FontWeight.Medium, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 260.dp))
    }
}

/**
 * For everything drawn over the page that is no [Surface]: pen, finger and palm end here, also between the buttons.
 * Compose hands a touch to the page below when nothing at that place takes pointer input, and the pen would then write
 * on the covered page. Buttons and scrolling inside work as before.
 */
internal fun Modifier.keepsTouches(): Modifier = pointerInput(Unit) {}
