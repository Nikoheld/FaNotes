package ch.fasrv.fanotes.icons

import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The shared Lucide path data (both apps draw from it) and the unified-toolbar rules that can be pinned on the JVM:
 * the Compose and View code cannot run here, so the source checks read the files.
 */
class LucideIconsTest {
    private fun repoFile(relative: String): File {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, relative) }
            .firstOrNull { it.isFile }
        assertNotNull(file, "$relative is found from the module directory")
        return file
    }

    private fun app(name: String) = repoFile("android/app/src/main/java/ch/fasrv/fanotes/$name").readText()
    private fun companion(name: String) = repoFile("android/companion/src/main/java/ch/fasrv/fanotes/companion/$name").readText()

    /** Every icon the two toolbars name. */
    private val needed = listOf(
        "pen-line", "highlighter", "eraser", "type", "move", "undo-2", "redo-2", "ellipsis",
        "bold", "italic", "heading", "list", "list-checks", "list-ordered", "link", "quote", "code", "table", "strikethrough",
        "a-arrow-down", "a-arrow-up", "trash-2", "sigma", "minus", "chevron-right",
        "subscript", "superscript", "chevrons-up-down", "square-code", "rotate-ccw", "hand",
    )

    @Test
    fun everyToolbarIconExists() {
        for (name in needed) {
            assertTrue(LucideIcons.has(name), "icon $name is missing")
            assertTrue(LucideIcons.paths(name).isNotEmpty(), "icon $name has no paths")
        }
        assertEquals(emptyList(), LucideIcons.paths("no-such-icon"))
    }

    @Test
    fun pathDataIsWellFormedAndInsideTheViewBox() {
        val command = Regex("[MmLlHhVvCcSsQqTtAaZz]")
        val number = Regex("-?(?:\\d+\\.?\\d*|\\.\\d+)")
        for (name in LucideIcons.names) {
            for (data in LucideIcons.paths(name)) {
                assertTrue(data.isNotBlank() && data.first() in "Mm", "$name: a path starts with a moveto: $data")
                // Only path commands, numbers, separators.
                val rest = data.replace(command, " ").replace(number, " ").replace(",", " ").trim()
                assertEquals("", rest, "$name: unexpected characters in $data")
                // Absolute coordinates of the simple commands stay in the 24-unit box.
                for (match in Regex("[MLHVml]\\s*(-?[\\d.]+)").findAll(data)) {
                    if (match.value.first().isUpperCase()) assertTrue(match.groupValues[1].toDouble() in -0.01..24.01, "$name: $data")
                }
            }
        }
    }

    @Test
    fun noIconIsDefinedTwice() {
        val source = repoFile("android/core/src/main/kotlin/ch/fasrv/fanotes/icons/LucideIcons.kt").readLines()
        val keys = source.mapNotNull { Regex("^\\s+\"([a-z0-9-]+)\" to listOf").find(it)?.groupValues?.get(1) }
        assertEquals(keys.size, keys.toSet().size, "duplicate keys: ${keys.groupBy { it }.filter { it.value.size > 1 }.keys}")
        assertEquals(LucideIcons.names, keys.toSet())
    }

    @Test
    fun theTabletParsesTheSharedData() {
        val pen = app("PenIcons.kt")
        assertTrue("LucideIcons.paths(name)" in pen)
        assertFalse("\"pen-line\" to listOf" in pen, "the path data lives in core now")
    }

    @Test
    fun phoneInkToolbarIsAPillOfLucideIcons() {
        val ink = companion("InkEditorUi.kt")
        for (icon in listOf("pen-line", "highlighter", "eraser", "type", "move", "undo-2", "redo-2", "ellipsis")) assertTrue("lucide(\"$icon\")" in ink, icon)
        assertFalse("ChoiceRow(listOf(\"pen\" to" in ink, "no text pills for the tools")
        assertTrue("ToolbarDot(" in ink && "ToolbarChip(" in ink)
        val kit = companion("ToolbarKit.kt")
        assertTrue("0.24f else 0.16f" in kit, "accent wash 16 % light / 24 % dark")
        assertTrue("CircleShape" in kit && "shadowElevation = 6.dp" in kit)
        assertFalse("Icons.Outlined.Check" in kit, "a selected dot has a ring, not a check")
        // 48 dp touch targets.
        assertTrue("Modifier.size(48.dp)" in kit)
    }

    @Test
    fun phoneMarkdownBarUsesLucideAndKeepsEveryAction() {
        val bar = companion("MarkdownToolbar.kt")
        assertFalse("Icons.Outlined" in bar, "no Material icons in the format bar")
        assertTrue("lucide(\"undo-2\")" in bar && "lucide(\"redo-2\")" in bar && "lucide(\"ellipsis\")" in bar)
        val keptInPill = listOf("bold", "italic", "bulletList", "checklist", "link")
        for (action in keptInPill) assertTrue("\"$action\"" in bar, action)
    }

    @Test
    fun modeSwitchHasNoCheckAndAccentText() {
        val components = companion("CompanionComponents.kt")
        val tabs = components.substringAfter("fun SegmentedTabs(").substringBefore("fun SettingRow(")
        assertFalse("Check" in tabs)
        assertTrue("scheme.primary" in tabs, "selected segment text is accent")
    }

    @Test
    fun textFieldBarUsesIconsAndThemeColours() {
        val bar = app("NoteTextFieldBar.kt")
        for (literal in listOf("0xFFA33F56", "0xFF2563C9", "0x4020222B", "Color.WHITE", "\"A−\"", "\"A+\"", "\"B\"", "🗑")) assertFalse(literal in bar, literal)
        for (icon in listOf("a-arrow-down", "a-arrow-up", "bold", "trash-2")) assertTrue("\"$icon\"" in bar, icon)
    }

    @Test
    fun tabletPillWashAndDividerFollowTheDesign() {
        val kit = app("PenToolbarKit.kt")
        assertTrue("0x3D shl 24 else 0x29 shl 24" in kit, "24 % dark / 16 % light wash")
        assertTrue("LinearLayout.LayoutParams(dp(1), dp(24))" in kit, "1 dp divider, 24 dp tall")
    }

    @Test
    fun moreSheetsFollowTheApprovedMock() {
        val ink = companion("InkEditorUi.kt")
        assertTrue("InkMoreSheet(" in ink && "Slider(" in ink, "stroke width slider in the ink sheet")
        assertTrue("R.string.more_colours" in ink && "R.string.reset_zoom" in ink && "two_fingers_move_and_zoom_the_page" in ink)
        assertTrue("resetInkZoom" in ink && "zoomResets" in companion("NoteEditorController.kt"))
        val bar = companion("MarkdownToolbar.kt")
        assertTrue("MarkdownMoreSheet(" in bar && "\"H${'$'}{index + 1}\"" in bar, "H1-H6 chips")
        for (action in listOf("strike", "subscript", "superscript", "inlineCode", "quote", "table", "mathBlock", "details", "codeBlock", "horizontalRule")) assertTrue("\"$action\"" in bar, action)
        val res = "android/companion/src/main/res/"
        for (locale in listOf("values", "values-de")) {
            val strings = repoFile("$res$locale/strings.xml").readText()
            for (name in listOf("more_options", "stroke_width", "more_colours", "reset_zoom", "fmt_group_text", "fmt_group_insert")) assertTrue("name=\"$name\"" in strings, "$locale $name")
        }
    }
}
