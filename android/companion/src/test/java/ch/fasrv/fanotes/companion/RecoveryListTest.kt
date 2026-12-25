package ch.fasrv.fanotes.companion

import android.app.Application
import android.graphics.Bitmap
import android.os.Looper
import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asAndroidBitmap
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.test.SemanticsNodeInteraction
import androidx.compose.ui.test.captureToImage
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.Density
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.noteTextFieldsJson
import ch.fasrv.fanotes.desk.parseNoteTextFields
import ch.fasrv.fanotes.famd.FamdTooLargeException
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.vault.recoverySizeLabel
import java.io.File
import java.io.IOException
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * The list of recovery copies: opening one as something new, deleting it, and where it is found. Synthetic work only.
 * PNGs are written only with KANTI_SHOT_DIR set.
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w412dp-h879dp-xhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class RecoveryListTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val out = System.getenv("KANTI_SHOT_DIR").orEmpty()
    private lateinit var fixture: ReaderFixture
    private lateinit var model: CompanionModel
    private val graph get() = model.graph
    private val list get() = model.recovery
    private val hour = 3_600_000L
    private val base = 1_798_000_000_000L

    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private fun settle(what: String, done: () -> Boolean) {
        val start = System.currentTimeMillis()
        while (!done() && System.currentTimeMillis() - start < 20_000) { idle(); Thread.sleep(5) }
        idle()
        assertTrue("timed out: $what", done())
    }

    @Before fun start() {
        fixture = ReaderFixture()
        AppLanguage.install(fixture.app)
        AppLanguage.choose("en")
        model = fixture.model()
        settle("library read") { !model.loading }
    }

    @After fun language() { AppLanguage.choose("en") }

    private fun ink() = SectionFixtures.base(listOf(SectionFixtures.stroke(0.2)))

    /** A recovery copy of [path] kept [hoursAgo] before the others' time. */
    private fun keep(path: String, hoursAgo: Int = 0, markdown: String = "Kept text\n", payload: JsonValue.Obj? = null): File {
        val at = base - hoursAgo * hour
        val file = graph.noteRecovery.newFile(path)
        graph.noteRecovery.write(path, markdown, ink(), Instant.ofEpochMilli(at).toString(), payload, file)
        assertTrue(file.setLastModified(at))
        return file
    }

    private fun refresh() {
        list.refresh()
        var spins = 0
        settle("list read") { list.loaded && spins++ > 20 }
    }

    private fun only(): LostWork { refresh(); return list.items.single() }

    private fun open(item: LostWork) {
        list.open(item)
        settle("opened") { list.opening == null }
    }

    private fun noteFiles() = fixture.vault.walkTopDown().onEnter { it.name != ".fanotes" }.filter { it.isFile && (it.extension == "md" || it.extension == "fanote") }
        .map { it.relativeTo(fixture.vault).path }.sorted().toList()

    /** The notes of the vault without their ending: a new note may be a `.fanote` archive. */
    private fun notes() = noteFiles().map { it.substringBeforeLast('.') }

    // ---- the list ----------------------------------------------------------------------------------------------------

    @Test
    fun theNewestComesFirstWithItsNameAndADamagedOneIsIncomplete() {
        keep("Bio/Zellen.md", hoursAgo = 2)
        val cut = keep("Mathe.md", hoursAgo = 1)
        cut.writeBytes(cut.readBytes().copyOf(cut.length().toInt() - 20))
        assertTrue(cut.setLastModified(base - hour))
        keep("Bio/Zellen.md")
        refresh()
        assertEquals(listOf("Zellen", "Mathe", "Zellen"), list.items.map { it.name })
        assertEquals(listOf(true, false, true), list.items.map { it.complete })
        assertEquals(base, list.items.first().keptAt)
        assertTrue(list.items.first().size > 0)
    }

    // ---- open ----------------------------------------------------------------------------------------------------------

    @Test
    fun openingMakesANewNoteBesideTheOldOneAndKeepsTheCopy() {
        fixture.writeInkNote("Bio/Zellen", "# Old\n", SectionFixtures.base())
        val old = File(fixture.vault, "Bio/Zellen.md").readBytes()
        val oldInk = File(fixture.vault, "Bio/Zellen.famd").readBytes()
        val box = NoteTextField("tf-eins", 1, 0.2, 0.1, 0.4, "Kasten", 16)
        val copy = keep("Bio/Zellen.md", payload = JsonValue.Obj().also { it.put("textFields", noteTextFieldsJson(listOf(box))) })
        val kept = copy.readBytes()
        model.navigate(Page.Recovery)
        open(only())
        assertNull(list.problem)
        assertEquals(listOf("Bio/Zellen", "Bio/Zellen (recovered)"), notes().sorted())
        assertArrayEquals(old, File(fixture.vault, "Bio/Zellen.md").readBytes())
        assertArrayEquals(oldInk, File(fixture.vault, "Bio/Zellen.famd").readBytes())
        val path = noteFiles().single { it.startsWith("Bio/Zellen (recovered)") }
        val made = graph.store.readNote(path)
        assertEquals(1, made.document.strokes.size)
        assertTrue(made.markdown.contains("Kept text"))
        assertEquals(listOf(box), parseNoteTextFields(made.payload.array("textFields")))
        assertArrayEquals(kept, copy.readBytes())
        assertTrue(model.message!!.contains("Zellen (recovered)"))
        assertEquals(Page.Editor, model.route.page)
        assertEquals("Bio/Zellen (recovered)", model.editor!!.path.substringBeforeLast('.'))
    }

    @Test
    fun aDoubleTapMakesOneNote() {
        keep("Heft.md")
        val item = only()
        val release = CountDownLatch(1)
        list.beforeOpen = { release.await(20, TimeUnit.SECONDS) }
        list.open(item)
        list.open(item)
        // Nothing is asked about deleting while it is opened.
        list.ask(item)
        assertNull(list.asking)
        release.countDown()
        settle("opened") { list.opening == null }
        assertEquals(listOf("Heft (recovered)"), notes())
    }

    @Test
    fun leavingThePageInTheMiddleLosesNothingAndDoesNotPullTheUserBack() {
        val copy = keep("Heft.md")
        model.navigate(Page.Recovery)
        val item = only()
        val release = CountDownLatch(1)
        list.beforeOpen = { release.await(20, TimeUnit.SECONDS) }
        list.open(item)
        model.back()
        release.countDown()
        settle("opened") { list.opening == null }
        assertEquals(listOf("Heft (recovered)"), notes())
        assertTrue(copy.isFile)
        assertNull(model.editor)
        assertNotNull(model.message)
    }

    @Test
    fun aMissingPdfIsSaidPlainly() {
        val copy = keep("Scan.pdf", markdown = "")
        open(only())
        assertEquals(t(R.string.recovery_missing_attachment, "Scan (recovered)"), list.problem!!.second)
        assertEquals(listOf("Scan (recovered)"), notes())
        assertTrue(copy.isFile)
    }

    @Test
    fun aMissingWorksheetIsSaidPlainly() {
        keep("Heft.md", markdown = "Text\n\n<!-- fanotes-worksheet:blatt1 -->\n")
        open(only())
        assertEquals(t(R.string.recovery_missing_attachment, "Heft (recovered)"), list.problem!!.second)
    }

    @Test
    fun aDamagedCopyOpensAsFarAsItReadsAndSaysSo() {
        val copy = keep("Heft.md")
        copy.writeBytes(copy.readBytes().copyOf(copy.length().toInt() - 4))
        open(only())
        assertEquals(t(R.string.recovery_damaged, "Heft (recovered)"), list.problem!!.second)
        assertTrue(copy.isFile)
    }

    @Test
    fun tooLargeOrNoMemorySaysSoAndKeepsTheCopy() {
        val copy = keep("Heft.md")
        val item = only()
        list.beforeOpen = { throw FamdTooLargeException(1L) }
        open(item)
        assertEquals(t(R.string.recovery_problem_title) to t(R.string.recovery_too_large), list.problem)
        list.dismissProblem()
        list.beforeOpen = { throw OutOfMemoryError("synthetic") }
        open(item)
        assertEquals(t(R.string.recovery_problem_title) to t(R.string.recovery_no_memory), list.problem)
        assertTrue(copy.isFile)
        assertNull(list.asking)
        assertEquals(emptyList<String>(), notes())
        // In no language does either message suggest deleting.
        for (language in listOf("en", "de", "fr", "it")) {
            AppLanguage.choose(language)
            val shown = (t(R.string.recovery_too_large) + t(R.string.recovery_no_memory)).lowercase()
            for (word in listOf("delet", "lösch", "supprim", "elimin")) assertFalse("$language: $word", shown.contains(word))
        }
    }

    // ---- delete --------------------------------------------------------------------------------------------------------

    @Test
    fun deletingAsksFirst() {
        val copy = keep("Heft.md")
        val other = keep("Mathe.md", hoursAgo = 1)
        refresh()
        list.ask(list.items.first())
        assertNotNull(list.asking)
        list.dismissQuestion()
        list.delete()
        assertTrue(copy.isFile)
        list.ask(list.items.first())
        list.delete()
        settle("deleted") { !copy.exists() && list.items.size == 1 }
        assertTrue(other.isFile)
        assertEquals(t(R.string.recovery_deleted), model.message)
    }

    @Test
    fun aCopyThatChangedMeanwhileIsNotDeletedAndTheListIsReadAgain() {
        val copy = keep("Heft.md")
        val item = only()
        list.ask(item)
        copy.appendText(" ")
        list.delete()
        settle("read again") { list.items.singleOrNull()?.size == copy.length() && model.message != null }
        assertTrue(copy.isFile)
        assertEquals(t(R.string.recovery_changed), model.message)
    }

    // ---- the note that is open -----------------------------------------------------------------------------------------

    @Test
    fun theCopyOfTheOpenNoteIsNeitherOfferedNorDeleted() {
        val earlier = keep("Heft.md", hoursAgo = 1)
        fixture.writeInkNote("Heft", "# Heft\n", SectionFixtures.base())
        val editor = fixture.open(model, "Heft.md")
        editor.beforeSave = { throw IOException("synthetic: no space") }
        editor.editText("# Heft\nmore\n")
        kotlinx.coroutines.runBlocking { assertFalse(editor.save()) }
        val own = editor.openRecoveryFile!!
        assertTrue(own.isFile)
        refresh()
        assertEquals(listOf(earlier), list.items.map { it.file })
        // Even a row read before the note was opened cannot take it away.
        val row = graph.noteRecovery.list().single { it.file == own }
        list.ask(LostWork(own, row.path, row.modifiedAt, row.size, row.modifiedAt, true, row))
        list.delete()
        idle()
        assertTrue(own.isFile)
        assertEquals(t(R.string.recovery_in_use), model.message)
        editor.beforeSave = {}
    }

    // ---- text files ----------------------------------------------------------------------------------------------------

    @Test
    fun theKeptTextOfATextFileOpensAsANewFileAndCanBeDeleted() {
        fixture.write("Bio/liste.txt", "old\n")
        val kept = graph.textRecovery.write("Bio/liste.txt", "new text\n")
        val item = only()
        assertEquals("liste.txt", item.name)
        model.navigate(Page.Recovery)
        open(item)
        assertEquals("new text\n", File(fixture.vault, "Bio/liste (recovered).txt").readText())
        assertEquals("old\n", File(fixture.vault, "Bio/liste.txt").readText())
        assertTrue(kept.isFile)
        list.ask(only())
        list.delete()
        settle("deleted") { !kept.exists() }
    }

    @Test
    fun theKeptTextOfAFileThatIsGoneStillOpens() {
        graph.textRecovery.write("Weg/alt.csv", "a;b\n")
        val item = only()
        assertNull(item.name)
        open(item)
        assertEquals("a;b\n", File(fixture.vault, "Recovered text.txt").readText())
    }

    // ---- where it is found, and what is read out -----------------------------------------------------------------------

    private fun show(dark: Boolean = false, fontScale: Float = 1f, content: @androidx.compose.runtime.Composable () -> Unit) {
        rule.setContent {
            val density = LocalDensity.current
            CompositionLocalProvider(LocalDensity provides Density(density.density, fontScale)) {
                CompanionTheme(themeId = "system", systemDark = dark, reducedMotion = true) {
                    Surface(Modifier.fillMaxSize(), color = MaterialTheme.colorScheme.background) { content() }
                }
            }
        }
        rule.waitForIdle()
    }

    private fun await(what: String, done: () -> Boolean) = rule.waitUntil(what, 20_000) { idle(); done() }

    private fun there(text: String) = rule.onAllNodes(hasText(text)).fetchSemanticsNodes().isNotEmpty()

    private fun shot(name: String, node: SemanticsNodeInteraction = rule.onRoot()) {
        if (out.isBlank()) return
        val bitmap = node.captureToImage().asAndroidBitmap()
        File(out).mkdirs()
        File(out, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test
    fun theLibraryOffersTheListOnlyWhileThereAreCopies() {
        model.selectNav("notes")
        show { NotesScreen(model) }
        await("list read") { list.loaded }
        rule.onNodeWithContentDescription(t(R.string.library_options)).performClick()
        assertTrue(there(t(R.string.recently_deleted)))
        assertFalse(there(t(R.string.recovery_copies)))
        assertFalse(there(t(R.string.recovery_notice_title)))
    }

    @Test
    fun aNewCopyIsNamedOnceAtTheTopOfTheLibrary() {
        keep("Heft.md")
        model.selectNav("notes")
        show { NotesScreen(model) }
        await("line shown") { there(t(R.string.recovery_notice_title)) }
        shot("library-light-en")
        rule.onNodeWithText(t(R.string.recovery_notice_title)).performClick()
        assertEquals(Page.Recovery, model.route.page)
        list.seen()
        rule.waitForIdle()
        assertFalse(there(t(R.string.recovery_notice_title)))
        // The menu still has it, and another copy brings the line back.
        rule.onNodeWithContentDescription(t(R.string.library_options)).performClick()
        assertTrue(there(t(R.string.recovery_copies)))
        keep("Mathe.md", hoursAgo = -1)
        rule.runOnUiThread { list.refresh() }
        await("line back") { list.unseen }
    }

    private fun sample() {
        keep("Biologie/Zellteilung.md", hoursAgo = 1, markdown = "# Zellteilung\n" + "Synthetic. ".repeat(400))
        val cut = keep("Geschichte/Industrialisierung in der Schweiz.md", hoursAgo = 30)
        cut.writeBytes(cut.readBytes().copyOf(cut.length().toInt() - 20))
        assertTrue(cut.setLastModified(base - 30 * hour))
        fixture.write("Vokabeln.txt", "old\n")
        graph.textRecovery.write("Vokabeln.txt", "maison\n").setLastModified(base - 50 * hour)
    }

    private fun listShot(name: String, dark: Boolean, fontScale: Float = 1f) {
        AppLanguage.choose("de")
        sample()
        model.navigate(Page.Recovery)
        show(dark, fontScale) { RecoveryScreen(model) }
        await("rows") { there("Zellteilung") }
        // TalkBack hears which copy each button is about.
        rule.onNodeWithContentDescription(t(R.string.recovery_open_note_label, "Zellteilung")).assertExists()
        rule.onNodeWithContentDescription(t(R.string.recovery_delete_label, "Zellteilung")).assertExists()
        rule.onNodeWithContentDescription(t(R.string.recovery_open_file_label, "Vokabeln.txt")).assertExists()
        assertTrue(there(t(R.string.recovery_incomplete)))
        shot(name)
    }

    @Test fun theListLight() = listShot("list-light", dark = false)
    @Test fun theListDark() = listShot("list-dark", dark = true)
    @Test fun theListInLargeText() = listShot("list-light-large", dark = false, fontScale = 1.6f)

    private fun questionShot(name: String, dark: Boolean) {
        AppLanguage.choose("de")
        sample()
        model.navigate(Page.Recovery)
        show(dark) { RecoveryScreen(model) }
        await("rows") { there("Zellteilung") }
        rule.onNodeWithContentDescription(t(R.string.recovery_delete_label, "Zellteilung")).performClick()
        rule.waitForIdle()
        val item = list.asking!!
        rule.onNodeWithText(t(R.string.recovery_delete_body, "Zellteilung", recoverySizeLabel(item.size))).assertExists()
        shot(name, rule.onNode(isDialog()))
    }

    @Test fun theDeleteQuestionLight() = questionShot("delete-question-light", dark = false)
    @Test fun theDeleteQuestionDark() = questionShot("delete-question-dark", dark = true)

    private fun tooLargeShot(name: String, dark: Boolean) {
        AppLanguage.choose("de")
        keep("Biologie/Zellteilung.md")
        model.navigate(Page.Recovery)
        show(dark) { RecoveryScreen(model); RecoveryProblemDialog(model) }
        await("rows") { there("Zellteilung") }
        list.beforeOpen = { throw FamdTooLargeException(1L) }
        rule.onNodeWithContentDescription(t(R.string.recovery_open_note_label, "Zellteilung")).performClick()
        await("message") { list.problem != null }
        rule.onNodeWithText(t(R.string.recovery_too_large)).assertExists()
        shot(name, rule.onNode(isDialog()))
    }

    @Test fun theTooLargeMessageLight() = tooLargeShot("too-large-light", dark = false)
    @Test fun theTooLargeMessageDark() = tooLargeShot("too-large-dark", dark = true)
}
