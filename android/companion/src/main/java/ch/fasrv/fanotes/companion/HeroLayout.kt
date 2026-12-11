package ch.fasrv.fanotes.companion

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.dp

/** True when the user's font scale is large enough that side-by-side hero parts would clip. */
@Composable
fun isLargeText(): Boolean = LocalDensity.current.fontScale > 1.15f

/** The hero's first line: label and chip side by side; with large text the chip moves under the label so neither is cut. */
@Composable
fun HeroHead(text: String, chip: (@Composable () -> Unit)?) {
    if (!isLargeText()) { HeroLabel(text, trailing = chip); return }
    Column {
        HeroLabel(text)
        if (chip != null) Box(Modifier.padding(top = 2.dp, bottom = 4.dp)) { chip() }
    }
}
