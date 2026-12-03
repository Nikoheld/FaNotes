package ch.fasrv.fanotes.companion

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp

/*
 * The touch toolbar kit of the unified toolbar design (same look as the tablet pen pill): a floating, fully rounded
 * pill of Lucide icon buttons. 48 dp pill height and touch targets, 40 dp visual button with a 12 dp wash, 22 dp icon.
 * Selected = accent at 16 % (24 % in dark themes) behind an accent icon; no check marks, no inverted fills.
 */

/** Accent wash of a selected button: ~16 % light, ~24 % dark. */
@Composable
fun toolbarWash(): Color = MaterialTheme.colorScheme.primary.copy(alpha = if (LocalCompanionSemantics.current.dark) 0.24f else 0.16f)

/** Floating pill: 48 dp tall, round, 6 dp elevation, 1 dp hairline. It scrolls sideways when the buttons outgrow the screen. */
@Composable
fun ToolbarPill(modifier: Modifier = Modifier, content: @Composable RowScope.() -> Unit) {
    Surface(modifier.widthIn(max = 560.dp), shape = CircleShape, color = LocalCompanionSemantics.current.raised, shadowElevation = 6.dp,
        border = BorderStroke(1.dp, LocalCompanionSemantics.current.hairline)) {
        Row(Modifier.heightIn(min = 48.dp).horizontalScroll(rememberScrollState()).padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

/** An icon button of the pill. [selected] null = a plain button, true/false = a tool with the accent wash. */
@Composable
fun ToolbarButton(icon: ImageVector, label: String, selected: Boolean? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    val press = if (selected == null) Modifier.clickable(enabled = enabled, role = Role.Button, onClick = onClick)
    else Modifier.selectable(selected, enabled = enabled, role = Role.RadioButton, onClick = onClick)
    Box(Modifier.size(48.dp).then(press).alpha(if (enabled) 1f else 0.48f).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(40.dp).background(if (selected == true) toolbarWash() else Color.Transparent, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
            Icon(icon, null, Modifier.size(22.dp), tint = if (selected == true) scheme.primary else scheme.onSurface)
        }
    }
}

/** 1 dp divider, 24 dp tall, between the groups of a pill. */
@Composable
fun ToolbarDivider() {
    Box(Modifier.padding(horizontal = 4.dp).width(1.dp).height(24.dp).background(LocalCompanionSemantics.current.hairline))
}

/** Colour swatch: a 22 dp dot in a 40 dp target; the selected one gets a 2 dp accent ring (no check mark). */
@Composable
fun ToolbarDot(color: Color, label: String, selected: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(48.dp).selectable(selected, role = Role.RadioButton, onClick = onClick).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(32.dp).then(if (selected) Modifier.border(2.dp, MaterialTheme.colorScheme.primary, CircleShape) else Modifier), contentAlignment = Alignment.Center) {
            Box(Modifier.size(22.dp).background(color, CircleShape).border(1.dp, LocalCompanionSemantics.current.hairline, CircleShape))
        }
    }
}

/** Compact chip with a dot and a short value (pen size); [onClick] opens its popover. */
@Composable
fun ToolbarChip(value: String, label: String, onClick: () -> Unit) {
    val scheme = MaterialTheme.colorScheme
    Box(Modifier.heightIn(min = 48.dp).clickable(role = Role.Button, onClick = onClick).semantics { contentDescription = label }, contentAlignment = Alignment.Center) {
        Row(Modifier.height(32.dp).background(LocalCompanionSemantics.current.sunken, RoundedCornerShape(12.dp)).padding(horizontal = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(6.dp).background(scheme.onSurface, CircleShape))
            Spacer(Modifier.width(6.dp))
            Text(value, style = MaterialTheme.typography.labelLarge, color = scheme.onSurface, maxLines = 1)
        }
    }
}
