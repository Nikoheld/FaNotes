package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.desk.penWidthPresets
import ch.fasrv.fanotes.icons.LucideIcons
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/** The Android pen bar follows the desktop ink toolbar (registry.ts, inkPalette.ts, DrawingBoard.tsx). */
class DesktopToolbarParityTest {
    private fun repoFile(relative: String): File {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, relative) }.firstOrNull { it.isFile }
        assertNotNull(file, "$relative is found from the module directory")
        return file
    }

    private fun desktopList(name: String): List<String> {
        val source = repoFile("fanotes/src/lib/inkPalette.ts").readText()
        val body = Regex("export const $name = \\[(.*?)\\] as const", RegexOption.DOT_MATCHES_ALL).find(source)!!.groupValues[1]
        return Regex("'(#[0-9a-fA-F]{6})'").findAll(body).map { it.groupValues[1].lowercase() }.toList()
    }

    @Test
    fun paletteMatchesTheDesktop() {
        assertEquals(desktopList("PEN_COLOR_CHOICES"), PEN_COLOR_CHOICES)
        assertEquals(desktopList("ART_COLOR_CHOICES"), ART_COLOR_CHOICES)
        assertEquals(desktopList("QUICK_ART_COLOR_CHOICES"), QUICK_ART_COLORS)
    }

    @Test
    fun widthPresetsMatchTheDesktopSizeChip() {
        val source = repoFile("fanotes/src/components/DrawingBoard.tsx").readText()
        val desktop = Regex("presets: \\[([0-9., ]+)]").find(source)!!.groupValues[1].split(',').map { it.trim().toDouble() }
        // The desktop shows widths from 1 (penWidthScale.ts), so its smallest preset is the thinnest pen, 0.1 (shown as 1).
        // The tablet still shows the stored number and keeps the rounder 0.3; every other preset is the same pen.
        assertEquals(0.1, desktop.first())
        assertEquals(0.3, penWidthPresets(false).first())
        assertEquals(desktop.drop(1), penWidthPresets(false).drop(1))
    }

    @Test
    fun barToolsFollowTheDesktopOrderAndIcons() {
        val source = repoFile("android/app/src/main/java/ch/fasrv/fanotes/NotePageView.kt").readText()
        val bar = Regex("""toolButton\("(\w+)", "([\w-]+)"""").findAll(source.substringAfter("private fun addInkTools").substringBefore("private fun addTextTools"))
            .map { it.groupValues[1] to it.groupValues[2] }.toList()
        val desktopOrder = listOf("write" to "pen-line", "draw" to "brush", "fill" to "paint-bucket", "eraser" to "eraser", "lasso" to "lasso", "figures" to "shapes", "ruler" to "ruler")
        assertEquals(desktopOrder, bar.take(desktopOrder.size))
        for ((_, icon) in bar) assertTrue(LucideIcons.has(icon), "icon $icon exists")
    }
}
