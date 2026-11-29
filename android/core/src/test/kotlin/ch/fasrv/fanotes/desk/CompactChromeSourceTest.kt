package ch.fasrv.fanotes.desk

import java.io.File
import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * Guards the structure of the compact note chrome. The Compose and View code cannot run on the JVM, so this reads
 * the sources: one slim top bar instead of ribbon + tab bar + status bar, a drawer sidebar while a note is open,
 * a floating toolbar, and English strings for every new label.
 */
class CompactChromeSourceTest {
    private fun repoFile(relative: String): File {
        val file = generateSequence(File("").absoluteFile) { it.parentFile }
            .map { File(it, relative) }
            .firstOrNull { it.isFile }
        assertNotNull(file, "$relative is found from the module directory")
        return file
    }

    private val app = "android/app/src/main/java/ch/fasrv/fanotes/"
    private fun source(name: String) = repoFile(app + name).readText()

    @Test
    fun theScreenUsesOneTopBarAndNoStackedBars() {
        val screen = source("MainActivity.kt")
        assertTrue("CompactTopBar(" in screen)
        assertFalse("DeskRibbon(" in screen, "the ribbon is gone")
        assertFalse("DeskStatusBar(" in screen, "the status bar is gone")
        val desktop = source("DesktopScreens.kt")
        assertFalse("fun DeskRibbon(" in desktop)
        assertFalse("fun DeskStatusBar(" in desktop)
        // The tab bar only exists inside the open-notes card.
        assertTrue("TabsPanel(" in screen)
    }

    @Test
    fun theSidebarIsADrawerWhileANoteIsOpen() {
        val screen = source("MainActivity.kt")
        assertTrue("sidebarPermanent(" in screen)
        assertFalse(Regex("""val wide = widthClass\s*==""").containsMatchIn(screen), "wide no longer follows the window width alone")
    }

    @Test
    fun focusModeHidesTheSystemBarsAndOffersARestoreButton() {
        val screen = source("MainActivity.kt")
        assertTrue("FocusRestoreButton(" in screen)
        assertTrue("systemBars()" in screen)
        assertTrue("chromeHidden" in screen)
    }

    @Test
    fun theToolbarFloatsInsteadOfSpanningTheTop() {
        val view = source("NotePageView.kt")
        assertTrue("installGrip" in view)
        assertTrue("positionBars" in view)
        assertFalse(
            Regex("""addView\(toolbar, LayoutParams\(LayoutParams\.MATCH_PARENT""").containsMatchIn(view),
            "the toolbar no longer spans the full width",
        )
        // The ink path is not touched by the chrome: no chrome code in the surface view.
        val surface = source("InkSurfaceView.kt")
        assertFalse("toolbarPosition" in surface || "positionBars" in surface)
    }

    @Test
    fun everyLabelOfTheNewChromeHasAnEnglishString() {
        val english = repoFile("fanotes/resources/i18n/en.json").readText()
        val labels = Regex("""\b(?:ui|item|BarIcon)\(\s*"([^"$]+)"""").findAll(source("CompactChrome.kt")).map { it.groupValues[1] }.toSet()
        val hosted = listOf("Werkzeugleiste verschieben", "Werkzeugleiste einklappen", ToolbarPosition.FLOAT.label)
        val missing = (labels + hosted).filter { "\"$it\":" !in english }
        assertTrue(missing.isEmpty(), "missing en.json entries: $missing")
    }
}
