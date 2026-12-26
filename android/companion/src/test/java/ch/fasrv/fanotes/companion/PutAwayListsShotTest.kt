package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.SemanticsMatcher
import androidx.compose.ui.test.performSemanticsAction
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import java.io.File
import org.junit.After
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The question after a change of school, the rows in the connection settings and the delete dialog, on invented data.
 * Assertions always run; PNGs are written only with KANTI_SHOT_DIR set.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class PutAwayListsShotTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val apps = OpenedApps()
    private val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
    private val app get() = ApplicationProvider.getApplicationContext<Application>()
    private val old = "https://kanti-nord.example.ch"
    private val new = "https://kanti-sued.example.ch"

    @After fun close() = apps.release()

    private fun language(language: String) {
        AppLanguage.install(app)
        AppLanguage.choose(language)
        if (!androidx.work.WorkManager.isInitialized()) {
            androidx.work.WorkManager.initialize(app, androidx.work.Configuration.Builder().setExecutor(java.util.concurrent.Executors.newSingleThreadExecutor()).build())
        }
    }

    private fun model(prepare: (CompanionGraph) -> Unit = {}): CompanionModel {
        val graph = CompanionGraph(app).also { it.commuteRequestsAllowed = false }
        prepare(graph)
        return apps.add(CompanionModel(graph))
    }

    private fun show(content: @Composable () -> Unit) {
        rule.setContent {
            CompanionTheme(themeId = "system", systemDark = false) {
                Surface(Modifier.fillMaxWidth(), color = MaterialTheme.colorScheme.background) { content() }
            }
        }
        rule.waitForIdle()
    }

    private fun save(name: String, dialog: Boolean) {
        if (out.isBlank()) return
        val bitmap = (if (dialog) rule.onNode(isDialog()) else rule.onRoot()).captureToImage().asAndroidBitmap()
        File(out).mkdirs()
        File(out, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    private fun question(language: String) {
        language(language)
        val model = model()
        show { SchoolListsDialog(model) }
        model.listsQuestion = old to new
        rule.waitForIdle()
        rule.onNodeWithText(t(R.string.lists_question, "kanti-nord.example.ch", "kanti-sued.example.ch")).assertIsDisplayed()
        save("question-$language", dialog = true)
    }

    private fun settings(language: String) {
        language(language)
        val model = model { graph ->
            graph.writeLists()
            graph.vault.write("${PUT_AWAY_DIR}one.json", """{"version":1,"school":"$old","at":"2026-12-18T15:24:00Z","lists":{}}""".encodeToByteArray())
        }
        model.refreshListCopies()
        val until = System.currentTimeMillis() + 30_000
        while (model.listCopies.isEmpty()) {
            check(System.currentTimeMillis() < until)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        show {
            Column(Modifier.padding(16.dp)) {
                SectionLabel(t(R.string.lists_section))
                SchoolListsSettings(model)
            }
        }
        rule.onNodeWithText(t(R.string.lists_bring_back, "kanti-nord.example.ch")).assertIsDisplayed()
        rule.onNodeWithText(t(R.string.lists_put_away_all)).assertIsDisplayed()
        save("settings-$language", dialog = false)
    }

    private fun deleting(language: String) {
        language(language)
        show { ConfirmDialog(t(R.string.delete_my_kanti_data_2), t(R.string.school_data_stored_for_this_device_is_removed_fr), t(R.string.delete), {}) {} }
        rule.onNodeWithText(t(R.string.delete)).assertIsDisplayed()
        save("delete-$language", dialog = true)
    }

    /** Whether every text on screen is shown whole: nothing cut off, nothing ended with dots. */
    private fun assertNothingCut(where: String) {
        val nodes = rule.onAllNodes(SemanticsMatcher.keyIsDefined(SemanticsActions.GetTextLayoutResult), useUnmergedTree = true)
        val count = nodes.fetchSemanticsNodes().size
        assertTrue("$where shows texts", count > 0)
        for (index in 0 until count) {
            val layouts = mutableListOf<TextLayoutResult>()
            nodes[index].performSemanticsAction(SemanticsActions.GetTextLayoutResult) { it(layouts) }
            for (layout in layouts) {
                val text = layout.layoutInput.text.text
                assertFalse("$where ends with dots: $text", (0 until layout.lineCount).any(layout::isLineEllipsized))
                assertFalse("$where is cut: $text", layout.didOverflowHeight)
            }
        }
    }

    /** Large text on a narrow phone, in the language whose words are longest for each place. */
    private fun largeText(language: String) {
        language(language)
        val model = model { graph ->
            graph.writeLists()
            graph.vault.write("${PUT_AWAY_DIR}one.json", """{"version":1,"school":"$old","at":"2026-12-18T15:24:00Z","lists":{}}""".encodeToByteArray())
        }
        model.refreshListCopies()
        val until = System.currentTimeMillis() + 30_000
        while (model.listCopies.isEmpty()) {
            check(System.currentTimeMillis() < until)
            shadowOf(Looper.getMainLooper()).idle()
            Thread.sleep(5)
        }
        var question by mutableStateOf(false)
        show {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, 1.5f)) {
                Column(Modifier.verticalScroll(rememberScrollState()).padding(16.dp)) {
                    SectionLabel(t(R.string.lists_section))
                    SchoolListsSettings(model)
                }
                if (question) SchoolListsDialog(model)
            }
        }
        assertNothingCut("settings $language")
        save("settings-$language-large", dialog = false)
        model.listsQuestion = old to new
        question = true
        rule.waitForIdle()
        rule.onNodeWithText(t(R.string.lists_keep)).assertIsDisplayed()
        rule.onNodeWithText(t(R.string.lists_put_away)).assertIsDisplayed()
        assertNothingCut("question $language")
        save("question-$language-large", dialog = true)
    }

    @Config(sdk = [34], application = Application::class, qualifiers = "w320dp-h568dp-xhdpi")
    @Test fun largeTextGerman() = largeText("de")
    @Config(sdk = [34], application = Application::class, qualifiers = "w320dp-h568dp-xhdpi")
    @Test fun largeTextFrench() = largeText("fr")
    @Config(sdk = [34], application = Application::class, qualifiers = "w320dp-h568dp-xhdpi")
    @Test fun largeTextItalian() = largeText("it")

    @Test fun questionGerman() = question("de")
    @Test fun questionEnglish() = question("en")
    @Test fun settingsGerman() = settings("de")
    @Test fun settingsEnglish() = settings("en")
    @Test fun deleteGerman() = deleting("de")
    @Test fun deleteEnglish() = deleting("en")
}
