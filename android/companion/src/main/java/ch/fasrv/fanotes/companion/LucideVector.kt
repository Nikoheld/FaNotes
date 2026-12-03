package ch.fasrv.fanotes.companion

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp
import ch.fasrv.fanotes.icons.LucideIcons
import java.util.concurrent.ConcurrentHashMap

private val lucideCache = ConcurrentHashMap<String, ImageVector>()

/**
 * The Lucide icon [name] as a Compose vector, built from the path data the tablet app shares through
 * core ([LucideIcons]): 24-unit viewBox, 2-unit round stroke. Tint it through `Icon(tint = ...)`.
 */
fun lucide(name: String): ImageVector = lucideCache.getOrPut(name) {
    ImageVector.Builder(name = "lucide-$name", defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = LucideIcons.VIEWBOX, viewportHeight = LucideIcons.VIEWBOX).apply {
        LucideIcons.paths(name).forEach { data ->
            addPath(
                pathData = addPathNodes(data),
                stroke = SolidColor(Color.Black),
                strokeLineWidth = LucideIcons.STROKE,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
    }.build()
}
