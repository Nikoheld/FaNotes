package ch.fasrv.fanotes

import android.os.Looper
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.semantics.SemanticsNode
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import androidx.lifecycle.ViewModelProvider
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import java.time.Duration
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import org.robolectric.shadows.ShadowChoreographer

/** The app's own window with real touches and keys: panels over the page, who gets the typing, and renaming in the file list. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = TestFaNotesApplication::class, qualifiers = "de-rCH-w1280dp-h800dp-land-mdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class TabletPanelsTest {
    private val graph get() = ApplicationProvider.getApplicationContext<FaNotesApplication>().graph
    private lateinit var window: ActivityController<MainActivity>
    private val activity get() = window.get()
    private val model get() = ViewModelProvider(activity)[FaNotesViewModel::class.java]

    private fun file(path: String) = File(graph.defaultRoot, path)
    private fun put(path: String, text: String) { file(path).parentFile?.mkdirs(); file(path).writeText(text) }

    /** A note with one stroke and one text box. */
    private fun note(path: String, box: String) {
        val markdown = "# ${path.substringAfterLast('/')}\n"
        val json = """{"schema":"fanotes-famd-v1","updatedAt":"2026-12-01T10:00:00.000Z","ink":{"schemaVersion":1,"title":"Handschrift","paperStyle":"lines","sourceWidth":900,"sourceHeight":1273,"createdAt":"2026-12-01T10:00:00.000Z","updatedAt":"2026-12-01T10:00:00.000Z","strokes":[{"baseWidth":4,"color":"#112233","pressureEnabled":true,"points":[{"x":0.2,"y":0.05,"t":1,"pressure":0.5},{"x":0.3,"y":0.05,"t":2,"pressure":0.5}]}]},"worksheets":[],"textFields":[{"id":"feld","page":1,"x":0.4,"y":0.2,"width":0.3,"fontSize":16,"text":"$box"}]}"""
        put("$path.md", markdown)
        put("$path.famd", "$markdown\n<!-- fanotes-famd:v1 chars=${json.length} -->\n$json")
    }

    /** Lets time pass. Nothing is drawn here, and Compose measures while drawing, so it is asked to. */
    private fun idle(ms: Long = 40) {
        shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))
        windows().flatMap { under(it).filterIsInstance<RootForTest>().toList() }.forEach { it.measureAndLayoutForTest() }
    }

    /** Real time for work in the background, where a test looks for something that must not happen. */
    private fun rest(ms: Long = 700) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { idle(10); Thread.sleep(10) }
    }

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what; message: ${model.message.value}; window ${activity.window.decorView.run { "$width x $height" }}; on screen: ${texts()}", until())
    }

    private fun start(open: String? = null, after: android.os.Bundle? = null) {
        // AndroidX keeps one factory with the application of the first test in this process.
        ViewModelProvider.AndroidViewModelFactory::class.java.getDeclaredField("_instance").apply { isAccessible = true }.set(null, null)
        // So does the FileProvider with the folders of the first test that took a photo.
        (androidx.core.content.FileProvider::class.java.getDeclaredField("sCache").apply { isAccessible = true }.get(null) as MutableMap<*, *>).clear()
        graph.writeDesk(mapOf("welcomed" to "yes", "ui-language" to "de", "reduce-motion" to "on"))
        // A finger is in use: without touch mode Android gives the first text field the focus at the start.
        InstrumentationRegistry.getInstrumentation().setInTouchMode(true)
        earlier += windows()
        // A window is attached with its first frame, which must not wait for time to pass (a second start in one test).
        ShadowChoreographer.setPaused(false)
        window = Robolectric.buildActivity(MainActivity::class.java).let { if (after == null) it.setup() else it.setup(after) }
        // An open menu waits for the next frame for ever: frames have to cost time.
        ShadowChoreographer.setPaused(true)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16))
        window.windowFocusChanged(true)
        settle("the start") { model.startupFinished && model.tree.value.isNotEmpty() }
        // Without a real window manager the first field, the file list's search, gets the focus at the start and opens the search.
        model.showDestination("notes")
        idle(300)
        if (open != null) {
            // The start opens a note by itself, perhaps this one: the end of this loading is what counts.
            val before = model.open.value
            model.openPath(open)
            settle("$open open") { model.open.value !== before && model.open.value?.path == open && page() != null }
            idle(300)
        }
    }

    @After
    fun close() {
        FaNotesViewModel.vaultIo = kotlinx.coroutines.Dispatchers.IO
        FaNotesViewModel.noteIo = kotlinx.coroutines.Dispatchers.IO
        FaNotesViewModel.reminderClock = java.time.ZonedDateTime::now
        if (::window.isInitialized) window.pause().stop().destroy()
        idle()
    }

    // ---- what is on the screen ----

    /** Windows of tests before this one: Robolectric never takes them away. */
    private val earlier = mutableSetOf<View>()

    private fun windows(): List<View> {
        val global = Class.forName("android.view.WindowManagerGlobal")
        val field = global.getDeclaredField("mViews").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        return (field.get(global.getMethod("getInstance").invoke(null)) as List<View>).filter { it !in earlier }
    }

    private fun under(view: View): Sequence<View> = sequence {
        yield(view)
        if (view is ViewGroup) for (i in 0 until view.childCount) yieldAll(under(view.getChildAt(i)))
    }

    private fun page(): NotePageView? = under(activity.window.decorView).filterIsInstance<NotePageView>().firstOrNull()

    private class Seen(val window: View, val node: SemanticsNode, val box: Rect)

    private fun seen(): List<Seen> = windows().asReversed().flatMap { window ->
        under(window).filter { it is RootForTest }.flatMap { root ->
            val at = IntArray(2).also(root::getLocationInWindow)
            (root as RootForTest).semanticsOwner.getAllSemanticsNodes(mergingEnabled = false).asSequence()
                .map { Seen(window, it, it.boundsInRoot.translate(Offset(at[0].toFloat(), at[1].toFloat()))) }
        }.toList()
    }

    private fun Seen.says(): List<String> =
        node.config.getOrNull(SemanticsProperties.Text).orEmpty().map { it.text } + node.config.getOrNull(SemanticsProperties.ContentDescription).orEmpty()

    /** The view that gets the keys; Robolectric's own Activity.getCurrentFocus does not know it. */
    private fun focusedView(): View? = activity.window.decorView.findFocus()

    private fun texts() = seen().flatMap { it.says() }

    private fun find(text: String): Seen {
        settle("„$text“ on screen") { seen().any { text in it.says() && !it.box.isEmpty } }
        return seen().first { text in it.says() && !it.box.isEmpty }
    }

    /** The Compose text field that has the focus, or null. */
    private fun typingField() = seen().firstOrNull {
        it.node.config.getOrNull(SemanticsActions.SetText) != null && it.node.config.getOrNull(SemanticsProperties.Focused) == true
    }

    private fun typed(field: Seen?) = field?.node?.config?.getOrNull(SemanticsProperties.EditableText)?.text

    // ---- pen, finger, keys ----

    private fun touch(window: View, action: Int, x: Float, y: Float, down: Long, tool: Int, size: Float) {
        val properties = arrayOf(MotionEvent.PointerProperties().apply { id = 0; toolType = tool })
        val coords = arrayOf(MotionEvent.PointerCoords().apply { this.x = x; this.y = y; pressure = 0.6f; this.size = size; touchMajor = size * 200; touchMinor = size * 160 })
        val source = if (tool == MotionEvent.TOOL_TYPE_STYLUS) InputDevice.SOURCE_STYLUS or InputDevice.SOURCE_TOUCHSCREEN else InputDevice.SOURCE_TOUCHSCREEN
        val event = MotionEvent.obtain(down, SystemClock.uptimeMillis(), action, 1, properties, coords, 0, 0, 1f, 1f, 0, 0, source, 0)
        window.dispatchTouchEvent(event)
        event.recycle()
        idle(10)
    }

    private fun drag(from: Offset, to: Offset, tool: Int, size: Float = 0.05f, window: View = activity.window.decorView) {
        val down = SystemClock.uptimeMillis()
        touch(window, MotionEvent.ACTION_DOWN, from.x, from.y, down, tool, size)
        for (i in 1..12) touch(window, MotionEvent.ACTION_MOVE, from.x + (to.x - from.x) * i / 12, from.y + (to.y - from.y) * i / 12, down, tool, size)
        touch(window, MotionEvent.ACTION_UP, to.x, to.y, down, tool, size)
        idle(400)
    }

    private fun tap(x: Float, y: Float, window: View = activity.window.decorView, tool: Int = MotionEvent.TOOL_TYPE_FINGER) {
        val down = SystemClock.uptimeMillis()
        touch(window, MotionEvent.ACTION_DOWN, x, y, down, tool, 0.05f)
        touch(window, MotionEvent.ACTION_UP, x, y, down, tool, 0.05f)
        idle(400)
    }

    private fun tap(text: String) = find(text).let { tap(it.box.center.x, it.box.center.y, it.window) }

    private fun key(code: Int, meta: Int = 0) {
        val now = SystemClock.uptimeMillis()
        for (action in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) {
            val event = KeyEvent(now, SystemClock.uptimeMillis(), action, code, 0, meta, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD)
            // The order of Android's own window: first past the soft keyboard, then the usual way.
            if (!activity.window.decorView.dispatchKeyEventPreIme(event)) activity.window.decorView.dispatchKeyEvent(event)
            idle(20)
        }
    }

    private fun type(text: String) {
        val keys = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray())
        keys.forEach { key -> if (key.action == KeyEvent.ACTION_DOWN && !KeyEvent.isModifierKey(key.keyCode)) key(key.keyCode, key.metaState) }
    }

    private fun strokes() = model.session.document.strokes.size

    // ---- 1: a text box from the "Mehr" panel ----

    @Test
    fun aTextBoxFromTheMorePanelLandsOnAVisiblePageWithTheFocus() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.openEditorMenu("more")
        tap("Textfeld einfügen")
        assertTrue("placing is armed", model.textFieldPlacing.value)
        assertNull("the panel covers the page", model.editorMenu.value)
        assertFalse("Textfeld einfügen" in texts())
        tap(700f, 500f, tool = MotionEvent.TOOL_TYPE_STYLUS)
        settle("a new box") { model.noteTextFields.value.size == 2 }
        val id = model.noteTextFieldFocus.value
        assertNotNull("the new box is open", id)
        assertTrue("the box has the keys", focusedView() is SplitEditorView)
        val at = IntArray(2).also(focusedView()!!::getLocationInWindow)
        assertTrue("the box is where the tap was: ${at.toList()}", at[0] in 500..720 && at[1] in 400..520)
        type("neu")
        assertEquals("neu", model.noteTextFields.value.first { it.id == id }.text)
    }

    // ---- 2: panels keep pen, finger and palm ----

    @Test
    fun penFingerAndPalmOnAPanelNeverReachThePage() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.fingerDraws.value = true
        idle(200)
        val before = strokes()
        val camera = page()!!.ink.cameraScale()
        fun everyTool(from: Offset, to: Offset, where: String) {
            val before = strokes()
            drag(from, to, MotionEvent.TOOL_TYPE_STYLUS)
            assertEquals("pen on $where", before, strokes())
            drag(from, to, MotionEvent.TOOL_TYPE_FINGER)
            assertEquals("finger on $where", before, strokes())
            drag(from, to, MotionEvent.TOOL_TYPE_FINGER, size = 0.9f)
            assertEquals("palm on $where", before, strokes())
        }
        model.openEditorMenu("more")
        val first = find("Textfeld einfügen").box
        everyTool(Offset(1000f, first.top + 4), Offset(1200f, first.top + 60), "the empty part of the Mehr panel")
        everyTool(find("In die Notiz").box.center, Offset(400f, first.top - 6), "a heading of the Mehr panel")
        model.openEditorMenu(null)

        model.showDestination("search")
        val title = find("Notizen durchsuchen").box
        everyTool(title.center, Offset(title.left + 20, title.bottom + 200), "the search panel")
        // The page beside the open panel is still the page.
        drag(Offset(700f, 400f), Offset(900f, 480f), MotionEvent.TOOL_TYPE_STYLUS)
        assertEquals("pen beside the search panel", before + 1, strokes())
        model.showDestination("notes")
        idle(200)

        model.message.value = "Die Notiz konnte nicht erstellt werden."
        everyTool(find("Die Notiz konnte nicht erstellt werden.").box.let { Offset(it.left + 4, it.center.y) }, find("Die Notiz konnte nicht erstellt werden.").box.center, "the notice")
        model.message.value = null
        idle(200)
        drag(Offset(700f, 500f), Offset(900f, 580f), MotionEvent.TOOL_TYPE_STYLUS)
        assertEquals("the page without a panel", before + 2, strokes())
        assertEquals(camera, page()!!.ink.cameraScale(), 0.001f)
    }

    // ---- 3: who gets the typing ----

    /** Opens the box of [note] as a user does: a tap of the pen on it. */
    private fun openBox() {
        // The note is on the screen before its loading has ended, and the page gets the box with the next frame.
        settle("the page with the box, ready for the pen") {
            val page = page()!!
            model.openJob?.isCompleted != false && page.isAttachedToWindow && page.ink.width > 0 && page.ink.height > 0 &&
                page.ink.session === model.session && page.ink.noteTextFields.any { it.id == "feld" }
        }
        tap(700f, 427f, tool = MotionEvent.TOOL_TYPE_STYLUS)
        settle("the box open: ${model.noteTextFieldFocus.value} ${focusedView()}") { model.noteTextFieldFocus.value == "feld" && focusedView() is SplitEditorView }
    }

    private fun withOpenBox(): String {
        note("Notiz", "Text der Box")
        start("Notiz.md")
        openBox()
        key(KeyEvent.KEYCODE_MOVE_END)
        type("x")
        assertEquals("Text der Boxx", boxText())
        return boxText()
    }

    private fun boxText() = model.noteTextFields.value.single { it.id == "feld" }.text

    private fun assertBoxDone(text: String) {
        assertNull("the box is finished", model.noteTextFieldFocus.value)
        assertEquals(text, boxText())
        settle("$text saved") { !model.unsaved.value && text in file("Notiz.famd").readText() }
    }

    @Test
    fun theSearchTakesTheTypingFromAnOpenTextBox() {
        val text = withOpenBox()
        tap("Suchen")
        type("abc")
        assertEquals("abc", model.searchQuery.value)
        assertTrue("the search field has the soft keyboard", focusedView()!!.onCheckIsTextEditor())
        assertBoxDone(text)
        // A box opened beside the search panel, then the search again: the same, behind the words already there.
        openBox()
        tap("Suchen")
        type("d")
        assertEquals("abcd", model.searchQuery.value)
        assertBoxDone(text)
    }

    @Test
    fun thePageSearchAndTheTagFieldTakeTheTypingFromAnOpenTextBox() {
        val text = withOpenBox()
        for ((menu, value) in listOf<Pair<String, () -> String?>>("search" to { model.noteSearchQuery.value }, "tags" to { typed(typingField()) })) {
            if (model.noteTextFieldFocus.value == null) openBox()
            model.openEditorMenu(menu)
            settle("the field of $menu") { typingField() != null }
            type("abc")
            assertEquals(menu, "abc", value())
            assertBoxDone(text)
            model.openEditorMenu(null)
            idle(200)
        }
    }

    @Test
    fun searchingFromTheNoteTextLeavesTheTextAlone() {
        put("Text.md", "Erste Zeile\nZweite Zeile\n")
        start("Text.md")
        model.showText.value = true
        settle("the editor has the keys") { focusedView() is EditText }
        val before = model.markdown.value
        key(KeyEvent.KEYCODE_F, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON)
        settle("the find bar") { model.editorMenu.value == "search" && typingField() != null }
        // Each letter finds something in the text, and Enter goes to the next hit: neither may reach the text.
        type("zeile")
        key(KeyEvent.KEYCODE_ENTER)
        assertEquals("zeile", model.noteSearchQuery.value)
        assertEquals(before, model.markdown.value)
        val editor = under(page()!!).filterIsInstance<EditText>().first { it.text.toString() == before }
        // The app's mark for other places with the same words is a subclass and does not count.
        fun marks() = editor.text.getSpans(0, editor.length(), android.text.style.BackgroundColorSpan::class.java).filter { it.javaClass == android.text.style.BackgroundColorSpan::class.java }.map { editor.text.substring(editor.text.getSpanStart(it), editor.text.getSpanEnd(it)) }
        assertEquals("the hit is marked", listOf("Zeile"), marks())
        model.openEditorMenu(null)
        idle(200)
        assertEquals("and only while searching", emptyList<String>(), marks())
        tap("Suchen")
        type("abc")
        assertEquals("abc", model.searchQuery.value)
        assertEquals(before, model.markdown.value)
    }

    // ---- 4: renaming in the file list ----

    private fun showTree() {
        if (!model.showList.value) model.setDrawerOpen(true)
        model.setSidebarOpen(true)
        idle(300)
    }

    private fun longPress(at: Seen) {
        val down = SystemClock.uptimeMillis()
        touch(at.window, MotionEvent.ACTION_DOWN, at.box.center.x, at.box.center.y, down, MotionEvent.TOOL_TYPE_FINGER, 0.05f)
        // Compose counts a long press in real time; the menu comes when the finger leaves without having moved.
        rest(1000)
        touch(at.window, MotionEvent.ACTION_UP, at.box.center.x, at.box.center.y, down, MotionEvent.TOOL_TYPE_FINGER, 0.05f)
        idle(300)
    }

    private fun renameByMenu(from: String, to: String) {
        longPress(treeRow(from))
        tap("Umbenennen")
        nameInField(from, to)
    }

    private fun treeRow(name: String): Seen {
        settle("$name in the list") { seen().any { name in it.says() && it.box.top > 100f } }
        return seen().first { name in it.says() && it.box.top > 100f }
    }

    private fun nameInField(from: String, to: String) {
        settle("the name field of $from") { typed(typingField()) == from }
        key(KeyEvent.KEYCODE_MOVE_END)
        repeat(from.length) { key(KeyEvent.KEYCODE_DEL) }
        assertEquals("", typed(typingField()))
        type(to)
        assertEquals(to, typed(typingField()))
        key(KeyEvent.KEYCODE_ENTER)
        idle(300)
    }

    @Test
    fun umbenennenWorksForEveryKindOfEntry() {
        note("Alt", "bleibt")
        put("Rein.md", "[[Alt]]\n")
        put("Fach/Drin.md", "# Drin\n")
        file("Archiv.fanote").writeBytes(newMarkdownFanote("Archiv", "# Archiv\n".toByteArray(), FanoteGenerator("FaNotes", "2026.12.3", "linux"), "2026-12-01T10:00:00.000Z"))
        file("Skript.pdf").writeBytes("%PDF-1.4\n%%EOF\n".toByteArray())
        start("Alt.md")
        val ink = strokes()
        showTree()
        renameByMenu("Alt", "Neu")
        settle("the open note follows") { model.open.value?.path == "Neu.md" }
        assertFalse(file("Alt.md").exists() || file("Alt.famd").exists())
        assertTrue(file("Neu.md").exists() && file("Neu.famd").exists())
        settle("the note is back") { strokes() == ink }
        assertEquals(listOf("bleibt"), model.noteTextFields.value.map { it.text })
        assertTrue("Neu.md" in model.openTabs.value && "Alt.md" !in model.openTabs.value)

        renameByMenu("Archiv", "Kiste")
        settle("the archive") { file("Kiste.fanote").exists() && !file("Archiv.fanote").exists() }
        renameByMenu("Skript", "Buch")
        settle("the PDF") { file("Buch.pdf").exists() && !file("Skript.pdf").exists() }
        renameByMenu("Fach", "Physik")
        settle("the folder") { file("Physik/Drin.md").exists() && !file("Fach").exists() }
    }

    @Test
    fun f2RenamesAndKeysInTheNameFieldStayThere() {
        put("Eins.md", "1\n")
        put("Zwei.md", "2\n")
        start("Eins.md")
        showTree()
        tap(treeRow("Zwei").box.center.x, treeRow("Zwei").box.center.y)
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && !model.showList.value }
        showTree()
        // Opening the row's menu gives the list the keys; Back closes the menu again.
        longPress(treeRow("Zwei"))
        windows().last().dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK))
        windows().last().dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK))
        idle(300)
        key(KeyEvent.KEYCODE_F2)
        settle("the name field") { typed(typingField()) == "Zwei" }
        key(KeyEvent.KEYCODE_MOVE_HOME)
        key(KeyEvent.KEYCODE_FORWARD_DEL)
        assertNull("Delete is the field's, not the list's", model.confirmRequest.value)
        assertEquals("wei", typed(typingField()))
        key(KeyEvent.KEYCODE_ESCAPE)
        rest()
        assertTrue("Escape changes nothing: ${graph.defaultRoot.list()?.toList()}", file("Zwei.md").exists())
        assertNull(typingField())
    }

    @Test
    fun aNameThatIsTakenOrForbiddenIsRefusedWithWords() {
        note("Alt", "bleibt")
        put("Neu.md", "andere\n")
        start("Alt.md")
        showTree()
        renameByMenu("Alt", "Neu")
        settle("the refusal") { model.message.value == "An diesem Ort existiert bereits ein Eintrag mit diesem Namen." }
        model.message.value = null
        renameByMenu("Alt", "a:b")
        settle("the refusal") { model.message.value == "Dieser Name ist nicht erlaubt." }
        assertEquals("andere\n", file("Neu.md").readText())
        assertTrue(file("Alt.md").exists() && file("Alt.famd").exists())
        assertEquals("Alt.md", model.open.value?.path)
    }

    @Test
    fun namesAreRefusedLikeOnTheDesktop() {
        for (name in listOf("a/b", "a\\b", "Was?", "a:b", "...", "con", "NUL.txt")) assertEquals(name, "Dieser Name ist nicht erlaubt.", treeNameRefusal(name))
        assertEquals("Der Name darf nicht leer sein.", treeNameRefusal("  "))
        assertEquals("Dieser Name ist zu lang.", treeNameRefusal("a".repeat(121)))
        assertEquals("Namen dürfen nicht mit einem Punkt beginnen, sonst wären sie unsichtbar.", treeNameRefusal(".versteckt"))
        for (name in listOf("Mathe 3. Kapitel", "Übung (2)", "Konzert", "a".repeat(120))) assertNull(name, treeNameRefusal(name))
    }

    /** The system's Back, by button or gesture. */
    private fun back() {
        activity.onBackPressedDispatcher.onBackPressed()
        idle(300)
    }

    @Test
    fun backWhileRenamingChangesNothing() {
        put("Alt.md", "1\n")
        start("Alt.md")
        showTree()
        for (leave in listOf<Pair<String, () -> Unit>>("Back" to { back() }, "Back as a key" to { key(KeyEvent.KEYCODE_BACK) })) {
            longPress(treeRow("Alt"))
            tap("Umbenennen")
            settle("the name field") { typed(typingField()) != null }
            type("Halb")
            leave.second()
            rest()
            assertTrue("${leave.first} changes nothing: ${graph.defaultRoot.list()?.toList()}", file("Alt.md").exists() && !file("Halb.md").exists())
            assertNull(typingField())
            assertEquals("the list stays", "Alt", treeRow("Alt").says().single { it == "Alt" })
        }
    }

    @Test
    fun theFirstLettersTypedReplaceTheSelectedName() {
        put("Alt.md", "1\n")
        start("Alt.md")
        showTree()
        longPress(treeRow("Alt"))
        // Not a moment to wait: the menu is still closing.
        val item = find("Umbenennen")
        val down = SystemClock.uptimeMillis()
        touch(item.window, MotionEvent.ACTION_DOWN, item.box.center.x, item.box.center.y, down, MotionEvent.TOOL_TYPE_FINGER, 0.05f)
        touch(item.window, MotionEvent.ACTION_UP, item.box.center.x, item.box.center.y, down, MotionEvent.TOOL_TYPE_FINGER, 0.05f)
        idle(40)
        assertEquals("the name is selected", androidx.compose.ui.text.TextRange(0, 3), typingField()?.node?.config?.getOrNull(SemanticsProperties.TextSelectionRange))
        type("Neu")
        assertEquals("Neu", typed(typingField()))
        key(KeyEvent.KEYCODE_ENTER)
        settle("the new name") { file("Neu.md").exists() && !file("Alt.md").exists() }
    }

    // ---- 5: the find bar and the pills of the top row ----

    private fun theFindBarIsBelowThePills() {
        put("Text.md", "Erste Zeile\nZweite Zeile\n")
        start("Text.md")
        model.openEditorMenu("search")
        settle("the find bar") { typingField() != null }
        type("zeile")
        settle("the hits") { model.noteSearchHits.value.size == 2 }
        val pills = seen().filter { seen -> seen.says().any { it == "Dateileiste" || it == "Suchen" } && seen.box.top < 48f && !seen.box.isEmpty }
        assertTrue("the pills: ${texts()}", pills.isNotEmpty())
        val floor = pills.maxOf { it.box.bottom }
        val wide = activity.window.decorView.width.toFloat()
        val parts = listOf("Vorheriger Treffer", "Nächster Treffer", "Ganzes Wort", "Ersetzen", "Treffer anzeigen", "Schliessen").map { it to find(it) } + ("field" to typingField()!!)
        for ((name, part) in parts) {
            assertTrue("$name at ${part.box} is under a pill ending at $floor", part.box.top >= floor)
            assertTrue("$name at ${part.box} is outside $wide", part.box.left >= 0 && part.box.right <= wide)
        }
        assertTrue("room to type: ${parts.last().second.box}", parts.last().second.box.width >= 180f)
        tap("Ganzes Wort")
        assertTrue(model.noteSearchWholeWord.value)
        tap("Treffer anzeigen")
        settle("the hit list") { texts().any { "Zweite Zeile" in it } }
        tap("Schliessen")
        assertNull(model.editorMenu.value)
    }

    @Test
    fun theFindBarIsBelowThePillsOnAWideTablet() = theFindBarIsBelowThePills()

    @Test
    @Config(qualifiers = "de-rCH-w800dp-h1280dp-port-mdpi")
    fun theFindBarIsBelowThePillsUpright() = theFindBarIsBelowThePills()

    /** Split screen, or a window as high as what an open keyboard leaves. */
    @Test
    @Config(qualifiers = "de-rCH-w400dp-h500dp-port-mdpi")
    fun theFindBarIsBelowThePillsInANarrowWindow() = theFindBarIsBelowThePills()

    // ---- 6: Back and Escape close the open panel first ----

    @Test
    fun backAndEscapeCloseThePanelOverThePageAndKeepTheNote() {
        put("Erste.md", "1\n")
        put("Zweite.md", "2\n")
        start("Erste.md")
        model.openPath("Zweite.md")
        settle("Zweite open") { model.open.value?.path == "Zweite.md" }
        model.showText.value = false
        idle(300)
        fun cardOpen() = under(page()!!).any { it is PenCardFrame && it.cardId != null }
        fun button(word: String) = under(page()!!).first { it.isClickable && it.contentDescription?.startsWith(word) == true }
        val leaves = listOf<Pair<String, () -> Unit>>("Back" to { back() }, "Escape" to { key(KeyEvent.KEYCODE_ESCAPE) })
        for ((name, leave) in leaves) {
            for (word in listOf("Eigene Farbe", "Figuren")) {
                button(word).performClick()
                idle(300)
                assertTrue("$word is open", cardOpen())
                leave()
                assertFalse("$name closes $word", cardOpen())
                assertEquals("Zweite.md", model.open.value?.path)
                assertFalse("the pen stays", model.showText.value)
            }
            model.openEditorMenu("more")
            idle(300)
            leave()
            assertNull("$name closes Mehr", model.editorMenu.value)
            assertEquals("Zweite.md", model.open.value?.path)
            assertFalse("the pen stays", model.showText.value)
        }
        // With nothing open Back walks the history as before.
        back()
        settle("the note before") { model.open.value?.path == "Erste.md" }
    }

    // ---- 7: the promise in the settings ----

    @Test
    fun theSettingsDoNotPromiseAnUndoTheTabletDoesNotHave() {
        val source = listOf("src/main", "app/src/main", "android/app/src/main").map { File("$it/java/ch/fasrv/fanotes/FanoteSettings.kt") }.first { it.isFile }.readText()
        val promise = Regex("\"(Jede Notiz wird eine Datei mit Text[^\"]+)\"").find(source)!!.groupValues[1]
        assertTrue(promise, "nicht auf dem Tablet" in promise && "Desktop-App" in promise && "FaNotes-Konto" in promise)
        for (language in listOf("en", "fr", "it")) {
            assertTrue(language, promise in ch.fasrv.fanotes.desk.loadCatalogResource(language))
        }
    }

    // ---- 5: keys while nothing has the focus ----

    private val ctrl = KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON

    /** As after opening a note from the file list: no view has the keys. */
    private fun nowhere() {
        repeat(3) { focusedView()?.clearFocus() }
        assertNull("nothing has the focus", focusedView())
    }

    private fun fromTheList(name: String) {
        showTree()
        treeRow(name).let { tap(it.box.center.x, it.box.center.y, it.window) }
        settle("$name open") { model.open.value?.path == "$name.md" && model.openJob?.isCompleted != false }
        idle(300)
        nowhere()
    }

    private fun assertPaletteOpens(where: String) {
        key(KeyEvent.KEYCODE_P, ctrl)
        assertTrue("Ctrl+P $where", model.paletteOpen.value)
        model.paletteOpen.value = false
        idle(300)
    }

    @Test
    fun aNoteFromTheFileListTakesShortcutsAndTyping() {
        put("Eins.md", "Eins\n")
        put("Zwei.md", "Zwei\n")
        start("Eins.md")
        fromTheList("Zwei")
        assertPaletteOpens("from the list")
        model.showText.value = true
        idle(200)
        fromTheList("Eins")
        assertPaletteOpens("in text mode")
        nowhere()
        type("abc")
        assertEquals("every letter once, the first too", "Einsabc", model.markdown.value)
        fromTheList("Zwei")
        type("d")
        assertEquals("Zweid", model.markdown.value)
        settle("both saved") { !model.unsaved.value && file("Eins.md").readText().startsWith("Einsabc") && file("Zwei.md").readText().startsWith("Zweid") }
    }

    /** Reading a note for the page takes until [go]. */
    private class SlowDisk : kotlinx.coroutines.CoroutineDispatcher() {
        private val held = java.util.concurrent.CountDownLatch(1)
        override fun dispatch(context: kotlin.coroutines.CoroutineContext, block: Runnable) =
            kotlinx.coroutines.Dispatchers.IO.dispatch(context) { held.await(20, java.util.concurrent.TimeUnit.SECONDS); block.run() }
        fun go() = held.countDown()
    }

    private fun slowDisk() = SlowDisk().also { FaNotesViewModel.noteIo = it }

    /** A tap on a row, and then what Android does when a key ends the touch mode: the first button gets the focus. */
    private fun tapInTheList(name: String) {
        treeRow(name).let { tap(it.box.center.x, it.box.center.y, it.window) }
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        if (focusedView() == null) activity.window.decorView.restoreDefaultFocus()
        idle(50)
        assertNotNull("Android gave the focus to something", focusedView())
    }

    private fun threeNotes() {
        for (name in listOf("Eins", "Zwei", "Drei")) put("$name.md", "$name\n")
        start("Eins.md")
        model.showText.value = true
        idle(200)
        nowhere()
    }

    private fun assertOnDisk(vararg texts: Pair<String, String>) {
        settle("saved") { !model.unsaved.value }
        rest()
        for ((name, text) in texts) assertEquals(text, file("$name.md").readText().trim())
    }

    @Test
    fun keysTypedWhileANoteOpensWaitForIt() {
        threeNotes()
        showTree()
        val disk = slowDisk()
        tapInTheList("Zwei")
        type("abc")
        key(KeyEvent.KEYCODE_SPACE)
        key(KeyEvent.KEYCODE_ENTER)
        key(KeyEvent.KEYCODE_DEL)
        assertTrue("space and enter do not press the menu button", model.showList.value)
        assertEquals("the note before", "Eins", model.markdown.value)
        disk.go()
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && !model.showList.value && page()?.shows === model.shownPage }
        idle(50)
        assertEquals("in order, and without another key", "Zweiabc ", model.markdown.value)
        type("d")
        key(KeyEvent.KEYCODE_SPACE)
        type("e")
        assertEquals("without a tap on the page", "Zweiabc d e", model.markdown.value)
        assertFalse("the menu button was not pressed", model.showList.value)
        assertOnDisk("Eins" to "Eins", "Zwei" to "Zweiabc d e", "Drei" to "Drei")
    }

    @Test
    fun keysTypedWhileTheTextStillHasTheFocusStayOutOfTheNoteBefore() {
        threeNotes()
        type("x")
        assertTrue(focusedView() is EditText)
        showTree()
        val disk = slowDisk()
        tapInTheList("Zwei")
        type("abc")
        disk.go()
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && page()?.shows === model.shownPage }
        type("d")
        assertTrue(model.markdown.value, model.markdown.value.replace("\n", "") in listOf("Zweiabcd", "abcdZwei"))
        assertOnDisk("Eins" to "Einsx")
    }

    @Test
    fun switchingFastOnlyTheLastChosenNoteGetsTheKeys() {
        threeNotes()
        showTree()
        val disk = slowDisk()
        tapInTheList("Zwei")
        type("ab")
        tapInTheList("Drei")
        type("cd")
        disk.go()
        settle("Drei open") { model.open.value?.path == "Drei.md" && page()?.shows === model.shownPage }
        type("e")
        assertEquals("Dreicde", model.markdown.value)
        assertOnDisk("Eins" to "Eins", "Zwei" to "Zwei", "Drei" to "Dreicde")
    }

    @Test
    fun aNoteChosenAgainGetsOnlyWhatWasTypedSince() {
        threeNotes()
        showTree()
        val disk = slowDisk()
        for ((name, typed) in listOf("Zwei" to "ab", "Drei" to "", "Zwei" to "ef")) { tapInTheList(name); type(typed) }
        disk.go()
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && page()?.shows === model.shownPage }
        idle(50)
        assertEquals("Zweief", model.markdown.value)
        assertOnDisk("Eins" to "Eins", "Zwei" to "Zweief", "Drei" to "Drei")
    }

    /** What is typed for Zwei while it opens and [meanwhile] happens does not come into it. */
    private fun nothingWaitsAfter(meanwhile: () -> Unit, back: () -> Unit = {}) {
        threeNotes()
        showTree()
        val disk = slowDisk()
        tapInTheList("Zwei")
        type("ab[")
        meanwhile()
        disk.go()
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && page()?.shows === model.shownPage }
        idle(300)
        back()
        idle(300)
        assertEquals("Zwei", model.markdown.value)
        assertOnDisk("Eins" to "Eins", "Zwei" to "Zwei", "Drei" to "Drei")
    }

    @Test
    fun keysOlderThanFifteenSecondsAreGone() = nothingWaitsAfter({ idle(16_000) })

    @Test
    fun keysForANoteAreGoneWhenTheUserOpensThePalette() = nothingWaitsAfter({ model.paletteOpen.value = true; idle(300) }, { model.paletteOpen.value = false })

    @Test
    fun lettersWaitForNoTextWhileOnlyThePenIsInUse() = nothingWaitsAfter({ model.showText.value = false; idle(300) }) {
        assertEquals("[ turns the sheet, but not one typed for a text", 0.0, page()!!.ink.cameraSample()!!.rotation.toDouble(), 0.0)
    }

    @Test
    fun onlyTypingWaitsForANote() {
        threeNotes()
        showTree()
        val disk = slowDisk()
        tapInTheList("Zwei")
        key(KeyEvent.KEYCODE_DPAD_LEFT)
        key(KeyEvent.KEYCODE_FORWARD_DEL)
        type("ac")
        key(KeyEvent.KEYCODE_P, ctrl)
        key(KeyEvent.KEYCODE_A, ctrl)
        key(KeyEvent.KEYCODE_DPAD_LEFT)
        type("B")
        disk.go()
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && page()?.shows === model.shownPage }
        idle(300)
        assertFalse(model.paletteOpen.value)
        assertEquals("ZweiacB", model.markdown.value)
    }

    @Test
    fun theRestOfAWordForANoteThatDoesNotOpenStaysOutOfTheNoteBefore() {
        file("Kaputt.fanote").apply { parentFile?.mkdirs() }.writeBytes(newMarkdownFanote("Kaputt", "# Kaputt\n".toByteArray(), FanoteGenerator("FaNotes", "2026.12.2", "android"), "2026-12-01T08:00:00.000Z"))
        threeNotes()
        showTree()
        val disk = slowDisk()
        tapInTheList("Kaputt")
        type("ab")
        assertTrue(file("Kaputt.fanote").delete())
        disk.go()
        settle("the failure") { model.openJob?.isCompleted == true && !model.anotherNoteOpens() }
        assertEquals("Eins.md", model.open.value?.path)
        model.setDrawerOpen(false)
        idle(50)
        type("cd")
        assertEquals("Eins", model.markdown.value)
        idle(1500)
        type("e")
        assertEquals("after a pause the shown note is meant", "Einse", model.markdown.value)
        model.openPath("Zwei.md")
        settle("Zwei open") { model.open.value?.path == "Zwei.md" && page()?.shows === model.shownPage }
        idle(300)
        assertEquals("nor into the next note", "Zwei", model.markdown.value)
    }

    @Test
    fun aKeyBeforeThePageHasTheNewTextWaitsForIt() {
        threeNotes()
        type("x")
        openedBeforeThePageHears("Zwei.md") { type("a") }
        settle("the page has Zwei") { page()?.shows === model.shownPage }
        type("b")
        assertTrue(model.markdown.value, model.markdown.value in listOf("Zweiab", "abZwei"))
        assertOnDisk("Eins" to "Einsx")
    }

    @Test
    fun keysTypedWhileANewNoteIsMadeStayOutOfTheNoteBefore() {
        threeNotes()
        type("x")
        model.createNoteIn("")
        type("abc")
        settle("the new note") { model.open.value?.path.let { it != null && it != "Eins.md" } && page()?.shows === model.shownPage }
        val before = model.markdown.value
        type("d")
        assertEquals("the letter is in the new note", before.length + 1, model.markdown.value.length)
        assertOnDisk("Eins" to "Einsx")
    }

    @Test
    fun aButtonReachedWithTabKeepsSpaceAndEnter() {
        threeNotes()
        InstrumentationRegistry.getInstrumentation().setInTouchMode(false)
        key(KeyEvent.KEYCODE_TAB)
        // Which button Tab reaches is Android's own choice: here one of the test, which is above the page and counts its presses.
        var presses = 0
        val button = android.widget.Button(activity)
        button.isFocusableInTouchMode = true
        button.setOnClickListener { presses++ }
        activity.addContentView(button, android.widget.FrameLayout.LayoutParams(80, 80))
        idle(300)
        fun toTheButton() {
            button.requestFocus()
            assertSame("the button has the focus", button, focusedView())
        }
        toTheButton()
        type("a")
        assertSame("the focus stays with the button", button, focusedView())
        key(KeyEvent.KEYCODE_ENTER)
        idle(300)
        assertEquals("Enter presses the button", 1, presses)
        assertEquals("Eins", model.markdown.value)
        // A touch ends the walk through the buttons.
        val now = SystemClock.uptimeMillis()
        activity.pageKeys.touched(MotionEvent.obtain(now, now, MotionEvent.ACTION_DOWN, 0f, 0f, 0))
        toTheButton()
        type("b")
        assertEquals("the focus is ${focusedView()}", "Einsb", model.markdown.value)
        assertEquals(1, presses)
    }

    @Test
    fun aNoteChosenForTheMainViewTakesTheKeysFromTheSplit() {
        threeNotes()
        model.loadSplit("Zwei.md")
        settle("the split") { model.splitPath.value == "Zwei.md" && model.splitEditable.value }
        idle(300)
        tap("Text")
        fun field() = under(activity.window.decorView).firstOrNull { it is SplitEditorView && it.isShown } as SplitEditorView?
        settle("the split's text") { field()?.text.toString().trim() == "Zwei" }
        field()!!.requestFocus()
        type("a")
        assertTrue("typed into the split", "a" in model.splitMarkdown.value)
        val split = model.splitMarkdown.value
        val disk = slowDisk()
        model.openPath("Drei.md")
        type("b")
        disk.go()
        settle("Drei open") { model.open.value?.path == "Drei.md" && page()?.shows === model.shownPage }
        type("c")
        assertEquals("Dreibc", model.markdown.value)
        assertEquals(split, model.splitMarkdown.value)
        assertOnDisk("Eins" to "Eins")
    }

    @Test
    fun onlyKeysForANoteGiveItTheFocus() {
        put("Eins.md", "Eins\n")
        start("Eins.md")
        model.showText.value = true
        idle(200)
        nowhere()
        val none = listOf(KeyEvent.KEYCODE_VOLUME_UP, KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_SHIFT_LEFT, KeyEvent.KEYCODE_CTRL_LEFT, KeyEvent.KEYCODE_STYLUS_BUTTON_PRIMARY, KeyEvent.KEYCODE_BUTTON_A, KeyEvent.KEYCODE_TAB, KeyEvent.KEYCODE_ESCAPE)
        for (code in none) activity.pageKeys.beforeKey(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, code, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD))
        assertFalse("Back", isPageKey(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK)))
        fun a(action: Int, flags: Int = 0, repeat: Int = 0) = KeyEvent(0, 0, action, KeyEvent.KEYCODE_A, repeat, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, flags, InputDevice.SOURCE_KEYBOARD)
        activity.pageKeys.beforeKey(a(KeyEvent.ACTION_DOWN, flags = KeyEvent.FLAG_SOFT_KEYBOARD))
        activity.pageKeys.beforeKey(a(KeyEvent.ACTION_DOWN, repeat = 1))
        activity.pageKeys.beforeKey(a(KeyEvent.ACTION_UP))
        assertNull(focusedView())
        activity.pageKeys.beforeKey(a(KeyEvent.ACTION_DOWN))
        assertTrue(focusedView() is EditText)
    }

    @Test
    fun thePageTakesNoKeysWhileSomethingLiesOverIt() {
        put("Eins.md", "Eins\n")
        start("Eins.md")
        model.showText.value = true
        idle(200)
        val covers = listOf<Pair<String, (Boolean) -> Unit>>(
            "the palette" to { model.paletteOpen.value = it },
            "the drawer" to { model.setDrawerOpen(it) },
            "a menu" to { model.openEditorMenu(if (it) "more" else null) },
            "the settings" to { model.settingsOpen.value = it },
            "the trash" to { model.trashOpen.value = it },
            "the calendar" to { model.showDestination(if (it) "calendar" else "notes") },
        )
        for ((what, show) in covers) {
            show(true)
            idle(300)
            nowhere()
            activity.pageKeys.beforeKey(KeyEvent(0, 0, KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_A, 0, 0, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD))
            assertNull(what, focusedView())
            show(false)
            idle(300)
        }
        nowhere()
        type("a")
        assertEquals("Einsa", model.markdown.value)
    }

    @Test
    fun withTwoPanesTheOneUsedLastTakesTheKeys() {
        put("Eins.md", "Eins\n")
        put("Zwei.md", "Zwei\n")
        put("Drei.md", "Drei\n")
        start("Eins.md")
        model.showText.value = true
        model.loadSplit("Zwei.md")
        settle("the split") { model.splitPath.value == "Zwei.md" && model.splitEditable.value }
        idle(300)
        nowhere()
        type("a")
        assertEquals("not known: the main view", "Einsa", model.markdown.value)
        // „Text“ of the split, then a tap into it.
        tap("Text")
        settle("the split's text") { under(activity.window.decorView).any { it is SplitEditorView && it.isShown && it.text.toString().trim() == "Zwei" } }
        val field = under(activity.window.decorView).first { it is SplitEditorView && it.isShown && it.text.toString().trim() == "Zwei" } as SplitEditorView
        val at = IntArray(2).also(field::getLocationInWindow)
        tap(at[0] + field.width / 2f, at[1] + field.height - 40f)
        field.setSelection(0)
        nowhere()
        type("b")
        assertEquals("bZwei", model.splitMarkdown.value.trim())
        assertEquals("Einsa", model.markdown.value)
        nowhere()
        assertPaletteOpens("in the split")
        // Another note in the main view: that one, not the split.
        model.openPath("Drei.md")
        settle("Drei open") { model.open.value?.path == "Drei.md" && model.openJob?.isCompleted != false }
        idle(300)
        nowhere()
        type("c")
        assertEquals("Dreic", model.markdown.value)
        assertEquals("bZwei", model.splitMarkdown.value.trim())
    }

    @Test
    fun aNoteWithoutItsHandwritingTakesShortcutsButNoText() {
        note("Kaputt", "Feld")
        put("Eins.md", "Eins\n")
        val famd = file("Kaputt.famd").let { f -> f.writeText(f.readText().replace("\"strokes\":[{", "\"strokes\":[xx")); f.readBytes() }
        start("Eins.md")
        model.showText.value = true
        idle(200)
        model.openPath("Kaputt.md")
        settle("shown to read") { model.unloaded.value?.path == "Kaputt.md" }
        idle(300)
        nowhere()
        type("abc")
        key(KeyEvent.KEYCODE_Z, ctrl)
        assertPaletteOpens("on a read-only page")
        rest()
        assertEquals("# Kaputt\n", file("Kaputt.md").readText())
        assertTrue(famd.contentEquals(file("Kaputt.famd").readBytes()))
        assertEquals("Eins\n", file("Eins.md").readText())
    }

    // ---- 5: what is typed, ticked or photographed belongs to the note it was made in ----

    /** Finger taps down the left edge of the text until one meets a task box. */
    private fun tickOnThePaper(done: () -> Boolean) {
        val ink = page()!!.ink
        val at = IntArray(2).also(ink::getLocationInWindow)
        val scale = ink.cameraScale()
        for (x in listOf(6, 14, 24)) for (y in 0..60) {
            val top = at[1] + ink.cameraTop() + 78 * scale + 5 + y * 10
            if (top > at[1] + ink.height - 20) break
            tap(at[0] + ink.cameraLeft() + (72 + x) * scale, top)
            if (done()) return
        }
        throw AssertionError("no task box met; the paper shows: ${ink.markdown}")
    }

    private fun pageEditor(text: String) = under(page()!!).filterIsInstance<EditText>().first { it.text.toString() == text }

    @Test
    fun aTaskTickedOnThePaperKeepsTheFoldedTextOfTheNote() {
        // The app reads a note without the line break that ends its file, and writes it again when it saves.
        val text = "# Kapitel\nerste Zeile\nzweite Zeile\n# Liste\n- [ ] Aufgabe\n- [ ] Rest"
        put("Aufgaben.md", text + "\n")
        put("Andere.md", "andere\n")
        start("Aufgaben.md")
        model.fingerDraws.value = false
        model.showText.value = true
        settle("the text to type in") { focusedView() is EditText }
        idle(500)
        // Folded with the mark beside the heading, as a user does.
        val mark = under(page()!!).filterIsInstance<android.widget.TextView>().first { it !is EditText && it.visibility == View.VISIBLE && "▾" in it.text }
        val at = IntArray(2).also(mark::getLocationInWindow)
        tap(at[0] + mark.width / 2f, at[1] + mark.layout.getLineBottom(0) / 2f)
        settle("the heading folded") { model.foldedHeadings.value.isNotEmpty() }
        model.showText.value = false
        settle("the paper without the folded text") { page()!!.ink.showMarkdown && "erste Zeile" !in page()!!.ink.markdown && "Aufgabe" in page()!!.ink.markdown }
        idle(500)
        tickOnThePaper { "- [x]" in model.markdown.value }
        val ticked = text.replace("- [ ] Aufgabe", "- [x] Aufgabe")
        assertEquals("the note still has its folded text", ticked, model.markdown.value)
        settle("saved") { !model.unsaved.value && file("Aufgaben.md").readText() == ticked + "\n" }
        model.openPath("Andere.md")
        settle("another note") { model.open.value?.path == "Andere.md" && model.openJob?.isCompleted == true }
        model.openPath("Aufgaben.md")
        settle("opened again") { model.open.value?.path == "Aufgaben.md" }
        assertEquals(ticked, model.markdown.value)
    }

    /**
     * Runs [act] as a touch or key that comes right after [change] turned [state] to what [until] waits for: after that piece
     * of work on the main thread, and before everything it left for later, so before the page hears of it.
     */
    private fun <T> beforeThePageHears(state: kotlinx.coroutines.flow.StateFlow<T>, until: (T) -> Boolean, change: () -> Unit, act: () -> Unit) {
        val main = android.os.Handler(Looper.getMainLooper())
        var result: Result<Unit>? = null
        val watch = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Dispatchers.Main.immediate).launch {
            state.first { until(it) }
            main.postAtFrontOfQueue { result = runCatching(act) }
        }
        change()
        val end = System.currentTimeMillis() + 10_000
        while (result == null && System.currentTimeMillis() < end) { shadowOf(Looper.getMainLooper()).idle(); Thread.sleep(2) }
        watch.cancel()
        (result ?: throw AssertionError("the change never came")).getOrThrow()
    }

    private fun openedBeforeThePageHears(path: String, act: () -> Unit) = beforeThePageHears(model.open, { it?.path == path }, { model.openPath(path) }, act)

    private fun assertUntouched(path: String, text: String) {
        assertEquals("the note opened meanwhile", text, model.markdown.value)
        rest()
        assertEquals(text + "\n", file(path).readText())
    }

    @Test
    fun aLetterTypedWhileAnotherNoteOpensStaysInItsOwnNote() {
        put("Eins.md", "Text eins\n")
        put("Zwei.md", "Text zwei\n")
        start("Eins.md")
        model.showText.value = true
        settle("the text to type in") { focusedView() is EditText }
        val editor = pageEditor("Text eins")
        editor.setSelection(editor.length())
        openedBeforeThePageHears("Zwei.md") {
            assertEquals("the page still shows the note before", "Text eins", editor.text.toString())
            editor.text.insert(editor.length(), " a")
            editor.text.insert(editor.length(), "b")
        }
        assertUntouched("Zwei.md", "Text zwei")
        settle("typed text in its own note: ${file("Eins.md").readText()}") { file("Eins.md").readText() == "Text eins ab\n" }
        // The page has the new note now, and typing goes there.
        val now = pageEditor("Text zwei")
        now.text.insert(0, "c")
        settle("the next letter") { file("Zwei.md").readText() == "cText zwei\n" }
        assertEquals("Text eins ab\n", file("Eins.md").readText())
        assertEquals("no copy was needed", listOf("Eins.md", "Zwei.md"), graph.defaultRoot.list()!!.filter { it.endsWith(".md") }.sorted())
    }

    @Test
    fun aBoxAndAMarkChangedWhileAnotherNoteOpensStayInTheirOwnNote() {
        note("Eins", "Box eins")
        note("Zwei", "Box zwei")
        start("Eins.md")
        openBox()
        key(KeyEvent.KEYCODE_MOVE_END)
        openedBeforeThePageHears("Zwei.md") {
            val marks = page()!!.ink.study
            // Both notes come from one template: their boxes have the same id.
            page()!!.onNoteTextFieldText("feld", "Box eins neu")
            marks.onChange(marks.items, marks.items + ch.fasrv.fanotes.study.StudyStamp("an-eins", 1, 0.2, 0.2, "event"))
        }
        assertEquals("Box zwei", boxText())
        assertEquals(emptyList<Any>(), model.studyAnnotations.value)
        rest()
        val saved = { graph.store.readNote("Eins.md").payload }
        settle("both in their own note") {
            ch.fasrv.fanotes.desk.parseNoteTextFields(saved().array("textFields")).single().text == "Box eins neu" &&
                ch.fasrv.fanotes.study.readStudyAnnotations(saved()).map { it.id } == listOf("an-eins")
        }
        assertEquals("the handwriting stays", 1, graph.store.readNote("Eins.md").document.strokes.size)
        assertFalse("Box eins" in file("Zwei.famd").readText() || "an-eins" in file("Zwei.famd").readText())
    }

    @Test
    fun aTaskTickedInTheSplitWhileAnotherNoteOpensThereStaysInItsOwnNote() {
        put("Haupt.md", "haupt\n")
        put("Eins.md", "- [ ] eins\n")
        put("Zwei.md", "- [ ] zwei\n")
        start("Haupt.md")
        model.openInSplit("Eins.md")
        fun pane() = under(activity.window.decorView).filterIsInstance<InkSurfaceView>().first { it.splitPane }
        settle("the split") { pane().markdown == "- [ ] eins" }
        beforeThePageHears(model.splitPath, { it == "Zwei.md" }, { model.loadSplit("Zwei.md") }) {
            assertEquals("the pane still shows the note before", "- [ ] eins", pane().markdown)
            pane().onTogglePaperTask(0)
        }
        assertEquals("- [ ] zwei", model.splitMarkdown.value)
        settle("ticked in its own note") { file("Eins.md").readText() == "- [x] eins\n" }
        assertEquals("- [ ] zwei\n", file("Zwei.md").readText())
    }

    @Test
    fun aTextForASheetBoxThatIsNotThereChangesNoSheet() {
        val sheet = """{"schemaVersion":1,"id":"blatt-1","kind":"image","sourceRelativePath":".fanotes/worksheets/blatt-1.png"}"""
        put("Blatt.md", "# Blatt\n\n<!-- fanotes-worksheet:blatt-1 -->\n")
        put(".fanotes/worksheets/blatt-1.json", sheet)
        start("Blatt.md")
        model.updateWorksheetBox("box-von-woanders", "Text der anderen Notiz")
        rest()
        assertEquals(sheet, file(".fanotes/worksheets/blatt-1.json").readText())
    }

    private fun picture(): ByteArray = java.io.ByteArrayOutputStream().also {
        android.graphics.Bitmap.createBitmap(40, 20, android.graphics.Bitmap.Config.ARGB_8888).compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it)
    }.toByteArray()

    private fun pictures(path: String) = ch.fasrv.fanotes.study.readStudyAnnotations(graph.store.readNote(path).payload).filterIsInstance<ch.fasrv.fanotes.study.StudyImage>()

    /** Asks for a picture as the Lernen menu does; the answer comes later, from the other app. */
    private fun ask(camera: Boolean): org.robolectric.shadows.ShadowActivity.IntentForResult {
        model.message.value = null
        page()!!.run { if (camera) onStudyCamera() else onStudyImage() }
        model.message.value?.let { throw AssertionError("no other app: $it") }
        settle("the other app") { shadowOf(activity).peekNextStartedActivityForResult() != null }
        return shadowOf(activity).nextStartedActivityForResult
    }

    private fun answer(asked: org.robolectric.shadows.ShadowActivity.IntentForResult, camera: Boolean) {
        val data = if (camera) {
            @Suppress("DEPRECATION")
            val to = asked.intent.getParcelableExtra<android.net.Uri>(android.provider.MediaStore.EXTRA_OUTPUT)!!
            activity.contentResolver.openOutputStream(to)!!.use { it.write(picture()) }
            null
        } else {
            val picked = File(graph.defaultRoot.parentFile, "gewählt.png").apply { writeBytes(picture()) }
            android.content.Intent().setData(android.net.Uri.fromFile(picked))
        }
        shadowOf(activity).callOnActivityResult(asked.requestCode, android.app.Activity.RESULT_OK, data)
    }

    private fun photosKept() = listOf(activity.filesDir, activity.cacheDir).flatMap { File(it, "study-camera").listFiles().orEmpty().toList() }.filter { it.extension == "jpg" }

    private fun openAndSettle(path: String) {
        model.openPath(path)
        settle("$path open") { model.open.value?.path == path && model.openJob?.isCompleted == true }
        idle(300)
    }

    private fun aPictureGoesToItsNote(camera: Boolean) {
        note("Eins", "eins")
        note("Zwei", "zwei")
        start("Eins.md")
        val asked = ask(camera)
        openAndSettle("Zwei.md")
        answer(asked, camera)
        settle("the picture in its note; message: ${model.message.value}") { pictures("Eins.md").size == 1 }
        rest()
        assertEquals("and in no other", 0, pictures("Zwei.md").size)
        assertEquals(emptyList<Any>(), model.studyAnnotations.value)
        assertEquals("the handwriting stays", 1, graph.store.readNote("Eins.md").document.strokes.size)
        assertEquals("said where it is", "Das Bild ist in „Eins“ eingefügt.", model.message.value)
        assertEquals("no photo is left behind", emptyList<File>(), photosKept())
        openAndSettle("Eins.md")
        assertEquals(1, model.studyAnnotations.value.size)
    }

    @Test
    fun aPickedPictureGoesToTheNoteItWasPickedFor() = aPictureGoesToItsNote(camera = false)

    @Test
    fun aPhotoGoesToTheNoteItWasTakenFor() = aPictureGoesToItsNote(camera = true)

    private fun aPictureSurvivesTheEndOfTheApp(camera: Boolean) {
        note("Eins", "eins")
        note("Zwei", "zwei")
        start("Eins.md")
        val asked = ask(camera)
        idle(300)
        // Android ends the app while the other one is in front, and starts it again with the answer.
        val state = android.os.Bundle()
        window.pause().stop().saveInstanceState(state).destroy()
        idle()
        start("Zwei.md", after = state)
        answer(asked, camera)
        settle("the picture in its note; message: ${model.message.value}") { pictures("Eins.md").size == 1 }
        assertEquals("and in no other", 0, pictures("Zwei.md").size)
        // It goes only once the note's file is written.
        settle("no photo left behind") { photosKept().isEmpty() }
    }

    @Test
    fun aPickedPictureSurvivesTheEndOfTheApp() = aPictureSurvivesTheEndOfTheApp(camera = false)

    @Test
    fun aPhotoSurvivesTheEndOfTheApp() = aPictureSurvivesTheEndOfTheApp(camera = true)

    @Test
    fun aPictureWhoseNoteIsGoneBecomesANoteOfItsOwn() {
        note("Eins", "eins")
        note("Zwei", "zwei")
        start("Eins.md")
        for (camera in listOf(false, true)) {
            openAndSettle("Eins.md")
            val asked = ask(camera)
            openAndSettle("Zwei.md")
            val before = graph.defaultRoot.list()!!.toSet()
            val texts = listOf("Eins.md", "Eins.famd").associateWith { file(it).readBytes() }
            texts.keys.forEach { assertTrue(file(it).delete()) }
            model.message.value = null
            answer(asked, camera)
            settle("said where it is") { model.message.value?.startsWith("Das Bild liegt in der neuen Notiz „") == true }
            val made = graph.defaultRoot.list()!!.toSet() - before
            assertTrue("a note with the picture: $made", made.isNotEmpty())
            assertEquals("the note that is gone does not come back", false, file("Eins.md").exists())
            assertEquals(0, pictures("Zwei.md").size)
            settle("no photo left behind") { photosKept().isEmpty() }
            texts.forEach { (path, bytes) -> file(path).writeBytes(bytes) }
        }
    }

    @Test
    fun aPhotoThatCannotBeStoredIsTriedAgainAtTheNextStart() {
        note("Eins", "eins")
        note("Zwei", "zwei")
        start("Eins.md")
        val asked = ask(camera = true)
        openAndSettle("Zwei.md")
        val root = graph.defaultRoot
        val locked = root.walkTopDown().filter { it.isDirectory }.toList()
        locked.forEach { it.setWritable(false) }
        try {
            answer(asked, camera = true)
            settle("said that it is kept") { model.message.value == "Das Foto konnte nicht gespeichert werden. Es wird beim nächsten Start noch einmal versucht." }
        } finally {
            locked.forEach { it.setWritable(true) }
        }
        assertEquals(1, photosKept().size)
        window.pause().stop().destroy()
        idle()
        start("Zwei.md")
        settle("the photo in its note") { pictures("Eins.md").size == 1 && photosKept().isEmpty() }
        assertEquals(0, pictures("Zwei.md").size)
    }

    /** Another folder with a note of the same name, open before the app starts. */
    private fun anotherFolder(): File {
        note("Eins", "eins")
        note("Zwei", "zwei")
        val other = java.nio.file.Files.createTempDirectory("other-folder").toFile()
        for (name in listOf("Eins.md", "Eins.famd")) file(name).copyTo(File(other, name))
        graph.useDirectory(other)
        return other
    }

    private fun content(root: File) = root.walkTopDown().filter { it.isFile && !it.relativeTo(root).path.startsWith(".") }.associate { it.relativeTo(root).path to it.readText() }

    private fun backToTheFirstFolder() {
        model.usePrivateVault()
        settle("the other folder") { graph.vault.exists("Zwei.md") && model.open.value?.path?.let { graph.vault.exists(it) } != false }
    }

    @Test
    fun aPickedPictureNeverGoesIntoAnotherFolder() = aPictureNeverGoesIntoAnotherFolder(camera = false, "Das Bild wurde nicht eingefügt, weil inzwischen ein anderer Ordner geöffnet ist.")

    @Test
    fun aPhotoNeverGoesIntoAnotherFolder() = aPictureNeverGoesIntoAnotherFolder(camera = true, "Das Foto gehört zu einem anderen Ordner. Es wird eingefügt, sobald dieser wieder geöffnet ist.")

    /** The page that asked for the picture is gone with its folder when the answer comes. */
    private fun aPictureNeverGoesIntoAnotherFolder(camera: Boolean, said: String) {
        val other = anotherFolder()
        start("Eins.md")
        val asked = ask(camera)
        backToTheFirstFolder()
        val before = content(other) to content(graph.defaultRoot)
        answer(asked, camera)
        settle("said that it is not inserted") { model.message.value == said }
        rest()
        assertEquals("only a photo is kept, nobody else has it", if (camera) 1 else 0, photosKept().size)
        assertEquals(before, content(other) to content(graph.defaultRoot))
    }

    @Test
    fun aPhotoWaitsUntilItsOwnFolderIsOpenAgain() {
        val other = anotherFolder()
        graph.useDirectory(graph.defaultRoot)
        start("Eins.md")
        val asked = ask(camera = true)
        idle(300)
        val state = android.os.Bundle()
        window.pause().stop().saveInstanceState(state).destroy()
        idle()
        graph.useDirectory(other)
        start("Eins.md", after = state)
        val before = content(other)
        answer(asked, camera = true)
        settle("said that it waits; message: ${model.message.value}") { model.message.value == "Das Foto gehört zu einem anderen Ordner. Es wird eingefügt, sobald dieser wieder geöffnet ist." }
        rest()
        assertEquals("the folder that is open now", before, content(other))
        assertEquals(1, photosKept().size)
        // The next start with that folder leaves it alone, without a word.
        window.pause().stop().destroy()
        idle()
        start("Eins.md")
        model.message.value = null
        rest()
        assertEquals(null, model.message.value)
        assertEquals(before, content(other))
        assertEquals(1, photosKept().size)
        backToTheFirstFolder()
        settle("the photo in its note; message: ${model.message.value}") { pictures("Eins.md").size == 1 && photosKept().isEmpty() }
        assertEquals(before, content(other))
    }

    /** The app ended after the photo was in the note and before its file was removed: the next start finds it once more. */
    private fun aStoredPhotoFoundAgainStaysOne(open: String) {
        note("Eins", "eins")
        note("Zwei", "zwei")
        start(open)
        val before = content(graph.defaultRoot).keys
        val photo = model.studyPhotos.begin(StudyTarget(graph.vaultId, "Eins.md", 1))!!
        val target = File(photo.parentFile, photo.name + ".json")
        val kept = listOf(File(photo.parentFile, "taken-" + photo.name) to picture(), target to target.readBytes())
        photo.writeBytes(kept[0].second)
        model.importStudyPhoto(photo)
        settle("the photo in its note") { pictures("Eins.md").size == 1 && photosKept().isEmpty() }
        kept.forEach { (file, bytes) -> file.writeBytes(bytes) }
        assertEquals("the start will find it", listOf(kept[0].first.name), model.studyPhotos.waiting().map { it.file.name })
        model.storeWaitingPhotos()
        settle("the photo is dealt with") { photosKept().isEmpty() }
        rest()
        assertEquals("once in its note", 1, pictures("Eins.md").size)
        assertEquals("no copy and no note beside it", before, content(graph.defaultRoot).keys)
    }

    @Test
    fun aPhotoStoredJustBeforeTheAppEndedIsNotStoredAgain() = aStoredPhotoFoundAgainStaysOne(open = "Zwei.md")

    @Test
    fun aPhotoStoredInTheOpenNoteJustBeforeTheAppEndedIsNotStoredAgain() = aStoredPhotoFoundAgainStaysOne(open = "Eins.md")

    @Test
    fun aLetterTypedWhileAnotherFolderOpensStaysInItsOwnFolder() {
        val other = anotherFolder()
        start("Eins.md")
        model.showText.value = true
        settle("the text to type in") { focusedView() is EditText }
        val editor = pageEditor(model.markdown.value)
        val before = content(graph.defaultRoot)
        // The new folder is read only when this lets it, and only then is a note of it opened. Held from before the change: with a
        // fast disk the change runs on without a pause until its note is being read, before anything here gets a turn.
        val held = HeldDispatcher()
        FaNotesViewModel.vaultIo = held
        beforeThePageHears(model.open, { it == null }, { model.usePrivateVault() }) {
            editor.text.insert(editor.length(), "sp")
            assertEquals("typed before the page heard of it", null, model.open.value)
        }
        // The page has heard of it, but it is still there until the next frame: what is typed belongs to the note it shows.
        repeat(8) { shadowOf(Looper.getMainLooper()).idle() }
        assertEquals("no note of the new folder is open yet", null, model.open.value)
        assertTrue("the page is still there", editor.isAttachedToWindow)
        editor.text.insert(editor.length(), "ät")
        assertTrue("the new folder is still to be read", held.waiting > 0)
        held.release()
        settle("the text in its own folder: ${File(other, "Eins.md").readText()}") { "# Einsspät" in File(other, "Eins.md").readText().lines() }
        rest()
        assertEquals("the folder that is open now", before, content(graph.defaultRoot))
        assertEquals("no copy was needed", emptyList<Any>(), graph.noteRecovery.list())
    }

    // ---- tasks and calendar ----

    /** Pulls the list up until [text] is on the screen. */
    private fun reach(text: String): Seen {
        for (i in 1..12) {
            if (seen().any { text in it.says() && it.box.height > 6 }) {
                // A list that still rolls takes the next tap as "stop".
                rest(300)
                return find(text)
            }
            drag(Offset(900f, 650f), Offset(900f, 400f), MotionEvent.TOOL_TYPE_FINGER)
        }
        return find(text)
    }

    private fun press(text: String) = reach(text).let { tap(it.box.center.x, it.box.center.y, it.window) }

    private fun oneTask() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("tasks")
        model.addHomework("Aufsatz", "Deutsch", "2099-12-26", "homework")
        settle("the task saved") { graph.defaultRoot.walk().any { it.name.startsWith("Hausaufgaben.") } }
        // The page reads its file at the same time; what was added shows again once both are done.
        rest()
        settle("the task on the screen") { model.homework.value.tasks.size == 1 }
    }

    @Test
    fun aDeletedTaskComesBackWithTheButtonOfTheNotice() {
        oneTask()
        val task = model.homework.value.tasks.single()
        press("Eintrag löschen")
        settle("the task gone") { model.homework.value.tasks.isEmpty() }
        tap("Rückgängig")
        settle("the task back") { model.homework.value.tasks.size == 1 }
        assertEquals(task.copy(updatedAt = ""), model.homework.value.tasks.single().copy(updatedAt = ""))
        assertTrue("no mark of the delete stays", model.homework.value.deletedTasks.isEmpty())
        // Read again from the file.
        model.showDestination("notes")
        rest()
        model.showDestination("tasks")
        rest()
        assertEquals(listOf(task.id), model.homework.value.tasks.map { it.id })
    }

    @Test
    fun aTapOnATaskOpensItAndSavesTheChange() {
        oneTask()
        press("Aufsatz")
        settle("the task open") { seen().any { typed(it) == "Aufsatz" } }
        reach("Speichern")
        val field = seen().first { typed(it) == "Aufsatz" }
        assertTrue("the title is on the screen: ${field.box}", field.box.height > 6)
        tap(field.box.center.x, field.box.center.y, field.window)
        key(KeyEvent.KEYCODE_MOVE_END)
        type(" zwei")
        press("Speichern")
        settle("the change") { model.homework.value.tasks.single().title == "Aufsatz zwei" }
        assertEquals("Deutsch" to "2099-12-26", model.homework.value.tasks.single().let { it.subject to it.dueDate })
        assertNull("the form is closed", model.editedTask(model.homework.value.tasks.single().id))
    }

    private fun listed(vararg titles: String) = ch.fasrv.fanotes.desk.HomeworkDocument(
        titles.map { ch.fasrv.fanotes.desk.HomeworkTask("id-$it", it, dueDate = "2099-12-26", createdAt = "2026-12-01T10:00:00.000Z", updatedAt = "2026-12-01T10:00:00.000Z") },
    )

    private fun shownTasks() = model.homework.value.tasks.map { it.title }.toSet()

    /** The tasks as the file has them: the page reads it anew. */
    private fun tasksOfTheFile(): Set<String> {
        rest()
        model.homework.value = ch.fasrv.fanotes.desk.HomeworkDocument(emptyList())
        model.loadHomework()
        rest()
        return shownTasks()
    }

    private fun calendarOf(vararg titles: String, tasksPageFirst: Boolean) {
        put("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(listed(*titles)))
        note("Notiz", "alt")
        start("Notiz.md")
        if (tasksPageFirst) {
            model.showDestination("tasks")
            settle("the tasks") { shownTasks() == titles.toSet() }
        }
        model.showDestination("calendar")
        settle("the tasks in the calendar") { model.calendar.value.events.count { it.id.startsWith("hw:") } == titles.size }
        rest()
    }

    private fun undoOfADeleteInTheCalendar(tasksPageFirst: Boolean) {
        calendarOf("Aufsatz", "Vokabeln", "Blatt", tasksPageFirst = tasksPageFirst)
        model.deleteCalendarEvent("hw:id-Aufsatz")
        find("Rückgängig")
        rest()
        assertEquals("deleted", setOf("Vokabeln", "Blatt"), shownTasks())
        assertEquals(setOf("Vokabeln", "Blatt"), tasksOfTheFile())
        tap("Rückgängig")
        settle("the tasks on the screen") { shownTasks() == setOf("Aufsatz", "Vokabeln", "Blatt") }
        assertEquals("the file", setOf("Aufsatz", "Vokabeln", "Blatt"), tasksOfTheFile())
        settle("the calendar") { model.calendar.value.events.count { it.id.startsWith("hw:") } == 3 }
        model.showDestination("tasks")
        rest()
        for (title in listOf("Aufsatz", "Vokabeln", "Blatt")) reach(title)
    }

    @Test
    fun aTaskDeletedInTheCalendarComesBackWhenTheTasksPageWasOpenBefore() = undoOfADeleteInTheCalendar(tasksPageFirst = true)

    @Test
    fun aTaskDeletedInTheCalendarComesBackWithAllOthersWhenTheTasksPageWasNeverOpen() = undoOfADeleteInTheCalendar(tasksPageFirst = false)

    @Test
    fun aChangeOnTheTasksPageRightAfterOneInTheCalendarKeepsBoth() {
        calendarOf("Aufsatz", "Vokabeln", tasksPageFirst = true)
        // Both at once: the page still has the list from before the calendar's change.
        model.shiftCalendarEvent("hw:id-Aufsatz", 1)
        model.toggleHomework("id-Vokabeln")
        rest()
        model.toggleHomework("id-Aufsatz")
        assertEquals(setOf("Aufsatz", "Vokabeln"), tasksOfTheFile())
        assertEquals("2099-12-27", model.homework.value.tasks.first { it.title == "Aufsatz" }.dueDate)
        assertTrue("both ticks", model.homework.value.tasks.all { it.done })
    }

    @Test
    fun whatWasTypedOnATaskDeletedElsewhereBecomesANewTask() {
        put("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(listed("Aufsatz", "Vokabeln")))
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("tasks")
        settle("the tasks") { shownTasks().size == 2 }
        press("Aufsatz")
        settle("the task open") { seen().any { typed(it) == "Aufsatz" } }
        reach("Speichern")
        val field = seen().first { typed(it) == "Aufsatz" }
        tap(field.box.center.x, field.box.center.y, field.window)
        key(KeyEvent.KEYCODE_MOVE_END)
        type(" zwei")
        // Another device deletes the task.
        put("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(ch.fasrv.fanotes.desk.deleteHomeworkTask(listed("Aufsatz", "Vokabeln"), "id-Aufsatz")!!))
        model.loadHomework()
        settle("the task gone") { shownTasks() == setOf("Vokabeln") }
        idle(300)
        assertTrue("what was typed is still there", seen().any { typed(it) == "Aufsatz zwei" })
        press("Speichern")
        settle("a new task") { shownTasks() == setOf("Vokabeln", "Aufsatz zwei") }
        assertFalse("not under the deleted one", model.homework.value.tasks.any { it.id == "id-Aufsatz" })
        assertEquals(setOf("Vokabeln", "Aufsatz zwei"), tasksOfTheFile())
        assertFalse("the form is closed", seen().any { typed(it) == "Aufsatz zwei" })
    }

    @Test
    fun theDateOfTheLastTaskIsNotThereAtTheNextVisit() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("tasks")
        tap(ch.fasrv.fanotes.desk.HOMEWORK_TASK_PLACEHOLDER)
        type("Blatt")
        tap("JJJJ-MM-TT")
        type("2099-12-26")
        settle("the date") { seen().any { typed(it) == "2099-12-26" } }
        press("Eintrag hinzufügen")
        settle("the task") { model.homework.value.tasks.singleOrNull()?.dueDate == "2099-12-26" }
        assertTrue("the next task of the same day needs no date", seen().any { typed(it) == "2099-12-26" })
        model.showDestination("calendar")
        rest()
        model.showDestination("tasks")
        rest()
        assertFalse("an old date with nothing typed", seen().any { typed(it) == "2099-12-26" })
    }

    @Test
    fun aHalfTypedTaskIsStillThereAfterALookAtTheCalendar() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("tasks")
        tap(ch.fasrv.fanotes.desk.HOMEWORK_TASK_PLACEHOLDER)
        settle("the title field ready") { typingField() != null }
        type("Vergessen")
        model.showDestination("calendar")
        idle(400)
        model.showDestination("tasks")
        settle("the typed title") { seen().any { typed(it) == "Vergessen" } }
    }

    @Test
    fun aDeletedSeriesComesBackWhole() {
        // Shortly before the event the page says so, and that moves what the test presses.
        FaNotesViewModel.reminderClock = { java.time.LocalDate.now().atTime(9, 0).atZone(java.time.ZoneId.systemDefault()) }
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("calendar")
        val today = java.time.LocalDate.now().toString()
        model.addCalendarEvent("Training", today, model.calendar.value.calendars.first().id, "weekly", "18:00")
        settle("the series") { model.calendar.value.events.size == 1 }
        val series = model.calendar.value.events.single()
        press("Serie löschen")
        settle("the series gone") { model.calendar.value.events.isEmpty() }
        tap("Rückgängig")
        settle("the series back") { model.calendar.value.events == listOf(series) }
        press("Serie +1 Tag")
        settle("the series moved") { model.calendar.value.events.single().start != series.start }
        tap("Rückgängig")
        settle("the series where it was") { model.calendar.value.events == listOf(series) }
    }

    @Test
    fun aTapBesideATypedEventKeepsIt() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("calendar")
        tap("Neuer Termin")
        settle("the title field") { typingField() != null }
        // The dialog is a window of its own.
        val events = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents("mathe".toCharArray())
        events.forEach { windows().last().dispatchKeyEvent(it); idle(20) }
        assertEquals("only what was typed", "mathe", typed(typingField()))
        tap(10f, 10f, windows().last())
        assertTrue("still open with the text", seen().any { typed(it) == "mathe" })
    }

    // ---- the small steps of the school pages ----

    /** The dates a dialog shows in its fields. */
    private fun datesTyped() = seen().filter { it.window == windows().last() }.mapNotNull { typed(it) }.filter { Regex("""\d{4}-\d\d-\d\d""").matches(it) }

    @Test
    fun aNewEventIsOnTheDayThatIsShown() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("calendar")
        tap("Tag")
        // The other arrow belongs to the small month at the side.
        repeat(3) { seen().filter { "›" in it.says() }.maxByOrNull { it.box.left }!!.let { tap(it.box.center.x, it.box.center.y) } }
        tap("Neuer Termin")
        val wanted = java.time.LocalDate.now().plusDays(3).toString()
        settle("the dialog with $wanted, it has ${datesTyped()}") { datesTyped().firstOrNull() == wanted }
    }

    @Test
    fun aNewEventStartsNowAndNeverSlipsPastTheShownDay() {
        val day = java.time.LocalDate.of(2026, 9, 16)
        assertEquals("2026-09-16T10:15", newEventStart(day, day.atTime(10, 8)).toString())
        assertEquals("2026-09-24T10:15", newEventStart(day.plusDays(8), day.atTime(10, 8)).toString())
        assertEquals("2026-09-24T23:45", newEventStart(day.plusDays(8), day.atTime(23, 56)).toString())
        assertEquals("2026-09-17T00:00", newEventStart(day, day.atTime(23, 56)).toString())
    }

    @Test
    fun theSearchOfTheCalendarGoesToAMatchWeeksAway() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("calendar")
        val far = java.time.LocalDate.now().plusDays(70)
        model.addCalendarEvent("Zahnarzt", far.toString(), model.calendar.value.calendars.first().id, "none", "10:00")
        settle("the event") { model.calendar.value.events.size == 1 }
        tap("Woche")
        val heading = ch.fasrv.fanotes.desk.calendarHeading("week", far)
        assertFalse("not there yet", heading in texts())
        tap("Termine suchen")
        settle("the search ready") { typingField() != null }
        type("zahn")
        find("Keine Treffer in diesem Zeitraum.")
        tap("Zum nächsten Treffer")
        settle("the week of the match") { heading in texts() }
        find("Zahnarzt")
        assertFalse("Zum nächsten Treffer" in texts())
        tap("Heute")
        settle("this week again") { heading !in texts() }
        // The key of the keyboard does the same.
        val field = seen().first { typed(it) == "zahn" }
        tap(field.box.center.x, field.box.center.y)
        key(KeyEvent.KEYCODE_ENTER)
        settle("the week of the match with Enter") { heading in texts() }
    }

    @Test
    fun theNextMatchIsTheNearestOne() {
        val event = ch.fasrv.fanotes.desk.CalendarEvent("e", "c", "Probe", "2026-10-05T10:00", "2026-10-05T11:00")
        val week = ch.fasrv.fanotes.desk.calendarRange("week", java.time.LocalDate.of(2026, 9, 16))
        val later = event.copy(id = "l", start = "2026-11-02T10:00", end = "2026-11-02T11:00")
        val before = event.copy(id = "b", start = "2026-06-01T10:00", end = "2026-06-01T11:00")
        assertEquals("2026-10-05", nextCalendarMatch(listOf(later, event, before), week)?.first.toString())
        assertEquals("2026-06-01", nextCalendarMatch(listOf(before), week)?.first.toString())
        assertEquals("2026-09-23", nextCalendarMatch(listOf(event.copy(start = "2026-01-07T10:00", end = "2026-01-07T11:00", recurrence = "weekly")), week)?.first.toString())
        assertNull(nextCalendarMatch(emptyList(), week))
    }

    @Test
    fun aTapOnATaskInTheWeekOpensItInSight() {
        val today = java.time.LocalDate.now().toString()
        put("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(listed("Aufsatz").let { list -> list.copy(tasks = list.tasks.map { it.copy(dueDate = today) }) }))
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("tasks")
        settle("the task") { shownTasks() == setOf("Aufsatz") }
        // The first of the two is in the week, the second in the list.
        reach("Woche").let { tap(it.box.center.x, it.box.center.y) }
        rest(300)
        val screen = activity.window.decorView.height
        // Only what is on the screen: a box below its edge is empty.
        fun chip() = seen().filter { "Aufsatz" in it.says() && it.box.height > 6 && it.box.bottom < screen - 20 }.minByOrNull { it.box.top }
        for (i in 1..6) {
            if (chip() != null) break
            drag(Offset(900f, 600f), Offset(900f, 450f), MotionEvent.TOOL_TYPE_FINGER)
            rest(300)
        }
        val at = chip()!!.box
        tap(at.center.x, at.center.y)
        settle("the form of the task in sight, tapped at $at") { seen().any { typed(it) == "Aufsatz" && it.box.top >= 0 && it.box.bottom <= screen && it.box.height > 6 } }
        assertFalse("the day of a new task is not touched", model.typedTask().due.value == today)
    }

    /** Under the filter [list]: the done task opens in sight, with the form of the other one open that cannot be saved. */
    private fun aDoneTaskOpensInSight(list: String, fold: Boolean) {
        val today = java.time.LocalDate.now().toString()
        put("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(listed("Aufsatz", "Vokabeln").let { all -> all.copy(tasks = all.tasks.map { it.copy(dueDate = today, done = it.title == "Vokabeln") }) }))
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("tasks")
        settle("the tasks") { shownTasks() == setOf("Aufsatz", "Vokabeln") }
        model.editTask(model.homework.value.tasks.first { it.title == "Aufsatz" })
        model.editedTask("id-Aufsatz")!!.due.value = "Unsinn"
        press("Woche")
        press(list)
        if (fold) {
            press(ch.fasrv.fanotes.desk.HOMEWORK_COLLAPSE)
            repeat(8) { drag(Offset(900f, 400f), Offset(900f, 650f), MotionEvent.TOOL_TYPE_FINGER) }
            rest(300)
        }
        val screen = activity.window.decorView.height
        fun chip() = seen().filter { "Vokabeln" in it.says() && it.box.height > 6 && it.box.bottom < screen - 20 }.minByOrNull { it.box.top }
        for (i in 1..6) {
            if (chip() != null) break
            drag(Offset(900f, 600f), Offset(900f, 450f), MotionEvent.TOOL_TYPE_FINGER)
            rest(300)
        }
        // Tapped at once: a list that still rolls takes the first tap as "stop", and the form has to come into sight all the same.
        for (tries in 1..3) if (model.editedTask("id-Vokabeln") == null) chip()!!.box.let { tap(it.center.x, it.center.y) }
        settle("the form of the done task in sight") { seen().any { typed(it) == "Vokabeln" && it.box.top >= 0 && it.box.bottom <= screen && it.box.height > 6 } }
        assertEquals("the other form keeps what was typed", "Unsinn", model.editedTask("id-Aufsatz")?.due?.value)
        assertTrue("and is on the page", seen().any { typed(it) == "Unsinn" })
    }

    @Test
    fun aDoneTaskTappedInTheWeekOpensInSightUnderAll() = aDoneTaskOpensInSight("Alle", fold = true)

    @Test
    fun aDoneTaskTappedInTheWeekOpensInSightUnderDone() = aDoneTaskOpensInSight("Erledigt", fold = false)

    @Test
    fun theViewOfTheCalendarAndTheListOfTheTasksAreRemembered() {
        put("Hausaufgaben.md", ch.fasrv.fanotes.desk.serializeHomeworkMarkdown(listed("Aufsatz")))
        note("Notiz", "alt")
        start("Notiz.md")
        val today = java.time.LocalDate.now()
        val week = ch.fasrv.fanotes.desk.calendarHeading("week", today)
        val heading = ch.fasrv.fanotes.desk.calendarHeading("month", today)
        // The small month at the side has the same heading.
        fun inMonth() = texts().count { it == heading } == 2
        model.showDestination("calendar")
        settle("the month") { inMonth() }
        tap("Woche")
        find(week)
        model.showDestination("tasks")
        settle("the task") { shownTasks() == setOf("Aufsatz") }
        press("Erledigt")
        settle("no done task") { "Aufsatz" !in texts() }
        model.showDestination("calendar")
        settle("the week again, on screen: ${texts()}") { week in texts() }
        model.showDestination("tasks")
        rest()
        assertFalse("still the done ones", "Aufsatz" in texts())
        // A look at one day from the month is no choice.
        model.showDestination("calendar")
        tap("Monat")
        settle("the month") { inMonth() }
        seen().filter { today.dayOfMonth.toString() in it.says() }.maxByOrNull { it.box.left }!!.let { tap(it.box.center.x, it.box.center.y) }
        settle("the day") { !inMonth() }
        model.showDestination("notes")
        rest(300)
        model.showDestination("calendar")
        settle("the month again, not the day") { inMonth() }
    }

    // ---- sharing in ----

    @Test
    fun theTextBesideASharedPictureAndTheNumberOfFilesTaken() {
        note("Notiz", "alt")
        start("Notiz.md")
        val files = (1..ch.fasrv.fanotes.vault.INCOMING_MAX_FILES + 3).map { FaNotesViewModel.IncomingFile("Blatt $it.md", "text/markdown", "Text $it".toByteArray()) }
        model.importIncoming(files, "Dazu" to "Der Text daneben")
        val taken = ch.fasrv.fanotes.vault.INCOMING_MAX_FILES
        settle("the notice") { model.message.value == "$taken von ${files.size} Dateien übernommen." }
        assertTrue("the text", graph.defaultRoot.walk().filter { it.isFile }.any { "Der Text daneben" in it.readText() })
    }

    @Test
    fun aLongTextSharedWithAPictureArrivesWhole() {
        note("Notiz", "alt")
        start("Notiz.md")
        val long = "Wort ".repeat(60_000) + "Ende"
        val picture = android.net.Uri.parse("content://bilder/foto.png")
        val bitmap = android.graphics.Bitmap.createBitmap(20, 20, android.graphics.Bitmap.Config.ARGB_8888)
        val png = java.io.ByteArrayOutputStream().also { bitmap.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        shadowOf(activity.contentResolver).registerInputStreamSupplier(picture) { png.inputStream() }
        val share = android.content.Intent(android.content.Intent.ACTION_SEND).setClass(activity, ShareIntakeActivity::class.java).setType("image/png")
            .putExtra(android.content.Intent.EXTRA_STREAM, picture).putExtra(android.content.Intent.EXTRA_TEXT, long)
        Robolectric.buildActivity(ShareIntakeActivity::class.java, share).setup()
        val app = shadowOf(ApplicationProvider.getApplicationContext<android.app.Application>())
        lateinit var handed: android.content.Intent
        settle("the hand-off") { app.nextStartedActivity?.also { handed = it } != null }
        window.newIntent(handed)
        settle("the whole text in the open note") { model.markdown.value.length > long.length && "Wort Ende" in model.markdown.value }
        settle("the picture in a note") { model.tree.value.any { "foto" in it.name } }
    }

    // ---- the trash in the file list ----

    @Test
    fun theFileListEndsWithTheTrash() {
        note("Notiz", "alt")
        start("Notiz.md")
        showTree()
        tap("Papierkorb")
        settle("the trash") { model.trashOpen.value }
    }

    // ---- dialogs ----

    @Test
    fun manyFoldersLeaveCancelOnTheScreen() {
        note("Notiz", "alt")
        for (i in 1..40) put("Ordner $i/x.md", "# x\n")
        start("Notiz.md")
        showTree()
        longPress(treeRow("Ordner 1"))
        tap("Verschieben")
        val cancel = find("Abbrechen").box
        assertTrue("within the window: $cancel", cancel.bottom <= 800f && cancel.height > 8f)
        tap("Abbrechen")
        assertFalse("Abbrechen" in texts())
    }

    @Test
    fun aTakenNameKeepsTheDialogOpen() {
        note("Mathe", "alt")
        start("Mathe.md")
        showTree()
        fun button() = seen().firstOrNull { it.node.config.getOrNull(SemanticsActions.OnClick)?.label == "Neue Notiz" && !it.box.isEmpty }
        settle("the button for a new note") { button() != null }
        button()!!.let { tap(it.box.center.x, it.box.center.y, it.window) }
        settle("the name field") { typingField() != null }
        val events = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents("Mathe".toCharArray())
        events.forEach { windows().last().dispatchKeyEvent(it); idle(20) }
        tap("Erstellen")
        settle("the notice") { model.message.value == "Eine Notiz mit diesem Namen gibt es schon." }
        assertTrue("the name stays", seen().any { typed(it) == "Mathe" })
    }

    /** [run] while it is about [hour] o'clock here: a new event from 23:00 on ends on the next day. */
    private fun atHour(hour: Int, run: () -> Unit) {
        val before = java.util.TimeZone.getDefault()
        val ahead = Math.floorMod(hour - java.time.OffsetDateTime.now(java.time.ZoneOffset.UTC).hour + 11, 24) - 11
        java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("GMT%+03d:00".format(ahead)))
        try { run() } finally { java.util.TimeZone.setDefault(before) }
    }

    @Test
    fun theDialogsHaveRoomForTheirFields() = atHour(12) {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("calendar")
        tap("Neuer Termin")
        val day = java.time.LocalDate.now().toString()
        settle("the days") { seen().count { typed(it) == day } == 2 }
        for (field in seen().filter { typed(it) == day }) assertTrue("the day is readable: ${field.box}", field.box.width > 90f)
        tap("Abbrechen")
        model.showDestination("notes")
        model.openTextHand()
        settle("the text to write") { seen().any { it.node.config.getOrNull(SemanticsActions.SetText) != null && it.box.width > 300f && it.box.height > 60f } }
    }

    @Test
    fun aQuickEventTakesOneHourDigitAndNoWrongTime() {
        note("Notiz", "alt")
        start("Notiz.md")
        model.showDestination("calendar")
        settle("the calendar") { model.calendar.value.calendars.isNotEmpty() }
        val list = model.calendar.value.calendars.first().id
        model.addCalendarEvent("Falsch", "2099-01-05", list, "none", "25:99")
        idle(300)
        assertEquals(emptyList<String>(), model.calendar.value.events.map { it.title })
        model.addCalendarEvent("Arzt", "2099-01-05", list, "none", "9:00")
        settle("the event") { model.calendar.value.events.size == 1 }
        assertEquals("2099-01-05T09:00", model.calendar.value.events.single().start)
    }

    // ---- finding and filing with few steps ----

    @Test
    fun enterInTheSearchOpensTheFirstHitOfTheWordsInTheField() {
        put("Obst.md", "# Obst\n\nEin Kirschbaum.\n")
        put("Gemuese.md", "# Gemuese\n\nTomaten.\n")
        put("Notiz.md", "# Notiz\n")
        start("Notiz.md")
        model.refreshDocIndex()
        tap("Suchen")
        type("kirschbaum")
        settle("the hit") { model.searchHits.value.any { it.path == "Obst.md" } }
        key(KeyEvent.KEYCODE_ENTER)
        settle("the note of the hit") { model.open.value?.path == "Obst.md" }
        // Other words and Enter at once: the hits are still those of the words before.
        tap("Suchen")
        tap("Suchbegriff löschen")
        type("kirschbaum")
        settle("the hit again") { model.searchHits.value.any { it.path == "Obst.md" } }
        repeat("kirschbaum".length) { key(KeyEvent.KEYCODE_DEL) }
        type("tomaten")
        key(KeyEvent.KEYCODE_ENTER)
        settle("the note of the new words") { model.open.value?.path == "Gemuese.md" }
        tap("Suchen")
        tap("Suchbegriff löschen")
        type("xyzxyz")
        key(KeyEvent.KEYCODE_ENTER)
        rest()
        assertEquals("nothing found, nothing opened", "Gemuese.md", model.open.value?.path)
        assertEquals("xyzxyz", model.searchQuery.value)
    }

    @Test
    fun aMovedNoteGoesBackWithTheButtonOfTheNotice() {
        put("Garten/Obst.md", "# Obst\n")
        put("Brief.md", "# Brief\n\nLiebe Anna\n")
        start("Brief.md")
        showTree()
        longPress(treeRow("Brief"))
        tap("Verschieben")
        tap("Garten")
        settle("the note in the folder") { file("Garten/Brief.md").exists() && !file("Brief.md").exists() }
        settle("the open note follows") { model.open.value?.path == "Garten/Brief.md" }
        settle("the notice") { "„Brief“ nach „Garten“ verschoben." in texts() }
        tap("Rückgängig")
        settle("the note back") { file("Brief.md").exists() && !file("Garten/Brief.md").exists() }
        assertEquals("# Brief\n\nLiebe Anna\n", file("Brief.md").readText())
        settle("the open note back too") { model.open.value?.path == "Brief.md" }
    }

    // ---- the page of a note with a picture ----

    /** Pen strokes at the left, right and top edge of the page in [pane]. */
    private fun writeAtTheEdges(pane: InkSurfaceView, document: () -> ch.fasrv.fanotes.ink.InkDocument) {
        val at = IntArray(2).also { pane.getLocationInWindow(it) }
        var place = Triple(0f, 0f, 1f)
        pane.onCamera = { x, y, s -> place = Triple(x, y, s) }
        for ((from, to) in listOf(Offset(200f, 400f) to Offset(50f, 400f), Offset(700f, 400f) to Offset(850f, 400f), Offset(400f, 40f) to Offset(500f, 40f))) {
            pane.resetView()
            idle(200)
            val had = document().strokes.size
            fun Offset.onScreen() = Offset(at[0] + place.first + x * place.third, at[1] + place.second + y * place.third)
            drag(from.onScreen(), to.onScreen(), MotionEvent.TOOL_TYPE_STYLUS)
            assertEquals("a stroke $from to $to, page at $place", had + 1, document().strokes.size)
        }
    }

    private fun page(document: ch.fasrv.fanotes.ink.InkDocument) = listOf(document.sourceWidth, document.sourceHeight, document.originX, document.originY)

    /** The file of the picture has not arrived: nothing of it is on the screen, but the note names it. */
    @Test
    fun aNoteThatNamesAPictureKeepsItsPage() {
        put("Bild.md", "# Bild\n\n<!-- fanotes-worksheet:ws-1 -->\n")
        put("Ohne.md", "# Ohne\n")
        start("Bild.md")
        settle("the page") { page()?.ink?.isShown == true && model.open.value?.path == "Bild.md" }
        writeAtTheEdges(page()!!.ink) { model.session.document }
        assertEquals(listOf(900.0, 1273.0, 0.0, 0.0), page(model.session.document))
        model.openPath("Ohne.md")
        settle("the other note") { model.open.value?.path == "Ohne.md" }
        writeAtTheEdges(page()!!.ink) { model.session.document }
        assertTrue("a note without a picture grows: ${page(model.session.document)}", model.session.document.run { sourceWidth > 900 && originX > 0 && originY > 0 })
    }

    @Test
    fun aNoteThatNamesAPictureKeepsItsPageInTheSplitToo() {
        put("Haupt.md", "haupt\n")
        put("Bild.md", "# Bild\n\n<!-- fanotes-worksheet:ws-1 -->\n")
        start("Haupt.md")
        model.openInSplit("Bild.md")
        settle("the split") { model.splitPath.value == "Bild.md" && model.splitEditable.value }
        fun surface() = under(activity.window.decorView).filterIsInstance<InkSurfaceView>().firstOrNull { it.splitPane && it.width > 0 }
        // The note is there one frame before the sheet that shows it.
        settle("the sheet of the split") { surface() != null }
        val pane = surface()!!
        writeAtTheEdges(pane) { model.splitSession.document }
        assertEquals(listOf(900.0, 1273.0, 0.0, 0.0), page(model.splitSession.document))
    }

    // ---- a move taken back when something came in between ----

    private fun everyFile(word: String) = graph.defaultRoot.walk().onEnter { !it.name.startsWith(".") }.filter { it.isFile && word in it.name }.map { it.relativeTo(graph.defaultRoot).path }.sorted().joinToString()

    private fun moveWithTheMenu(name: String, folder: String) {
        longPress(treeRow(name))
        tap("Verschieben")
        tap(folder)
        settle("the notice of the move") { texts().any { "„$name“ nach „$folder“ verschoben." in it } }
    }

    private fun saysAfterwards(text: String) = settle("„$text“") { texts().any { text in it } }

    @Test
    fun aMoveTakenBackNeverReplacesANoteThatHasTheNameByThen() {
        put("Garten/Obst.md", "# Obst\n")
        note("Brief", "mein Feld")
        start()
        showTree()
        moveWithTheMenu("Brief", "Garten")
        put("Brief.md", "# Andere\n")
        tap("Rückgängig")
        saysAfterwards("„Brief“ ist zurück und heisst jetzt „Brief 2“")
        assertEquals("# Andere\n", file("Brief.md").readText())
        assertEquals("Brief 2.famd, Brief 2.md, Brief.md", everyFile("Brief"))
        assertTrue("its box and ink went along", "mein Feld" in file("Brief 2.famd").readText())
    }

    @Test
    fun aMoveTakenBackDoesNotMakeAFolderThatIsGone() {
        put("Fach/Brief.md", "# Brief\n")
        put("Garten/Obst.md", "# Obst\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        assertTrue(file("Fach").deleteRecursively())
        tap("Rückgängig")
        saysAfterwards("„Brief“ bleibt in „Garten“, den alten Ordner „Fach“ gibt es nicht mehr.")
        assertEquals("Garten/Brief.md", everyFile("Brief"))
        assertFalse(file("Fach").exists())
    }

    @Test
    fun aMoveTakenBackFollowsTheOldFolderToItsNewName() {
        put("Fach/Brief.md", "# Brief\n")
        put("Garten/Obst.md", "# Obst\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        model.rename("Fach", "Kurs")
        settle("the folder renamed") { file("Kurs").exists() && !file("Fach").exists() }
        tap("Rückgängig")
        saysAfterwards("Wieder am alten Ort.")
        assertEquals("Kurs/Brief.md", everyFile("Brief"))
        assertFalse(file("Fach").exists())
    }

    /** Holds the first rename, move or trashing from here on until [go]: after its files have gone, or [before] that; it can [fail] then. */
    private inner class SlowMove(before: Boolean = false, fail: Boolean = false) {
        private val held = java.util.concurrent.CountDownLatch(1)
        private val first = java.util.concurrent.atomic.AtomicBoolean(true)
        @Volatile var reached = false
            private set
        init {
            graph.store = ch.fasrv.fanotes.vault.NoteStore(graph.vault, changes = object : ch.fasrv.fanotes.vault.NoteChanges {
                override fun moving(from: String, to: String?, move: () -> Unit) {
                    if (!first.getAndSet(false)) return move()
                    if (!before) move()
                    reached = true
                    assertTrue("let go", held.await(20, java.util.concurrent.TimeUnit.SECONDS))
                    if (fail) throw java.io.IOException("the disk refuses")
                    if (before) move()
                }
            })
        }
        fun go() = held.countDown()
    }

    /** The way back is asked for while the rename still runs: the files have moved, the app does not know it yet. */
    private fun takenBackDuringTheRename(folder: String, name: String, meanwhile: () -> Unit = {}) {
        val slow = SlowMove()
        model.rename(folder, name)
        settle("the folder renamed on the disk") { file(name).exists() && !file(folder).exists() }
        meanwhile()
        tap("Rückgängig")
        rest(300)
        slow.go()
        saysAfterwards("Wieder am alten Ort.")
    }

    @Test
    fun aMoveTakenBackWhileItsOldFolderIsBeingRenamedGoesToTheNewName() {
        put("Fach/Brief.md", "# Brief\n")
        put("Garten/Obst.md", "# Obst\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        takenBackDuringTheRename("Fach", "Kurs")
        assertEquals("Kurs/Brief.md", everyFile("Brief"))
        assertFalse(file("Fach").exists())
        settle("the open note back too") { model.open.value?.path == "Kurs/Brief.md" }
    }

    @Test
    fun aMoveTakenBackWhileTheFolderItIsInIsBeingRenamedFindsTheNote() {
        put("Fach/Brief.md", "# Brief\n")
        put("Fach/Rest.md", "# Rest\n")
        put("Garten/Obst.md", "# Obst\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        // The list is read again in between, as after every sync: the note is in neither place it knows.
        takenBackDuringTheRename("Garten", "Hof") {
            model.refreshTree()
            settle("the list has seen it") { model.flatNotes().any { it.path == "Hof/Brief.md" } }
        }
        assertEquals("Fach/Brief.md", everyFile("Brief"))
    }

    @Test
    fun aMoveTakenBackWhileARenameFailsGoesToTheOldFolder() {
        put("Fach/Brief.md", "# Brief\n")
        put("Garten/Obst.md", "# Obst\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        val slow = SlowMove(before = true, fail = true)
        model.rename("Fach", "Kurs")
        settle("the rename runs") { slow.reached }
        tap("Rückgängig")
        rest(300)
        slow.go()
        saysAfterwards("Wieder am alten Ort.")
        assertEquals("Fach/Brief.md", everyFile("Brief"))
        assertFalse(file("Kurs").exists())
    }

    @Test
    fun aMoveTakenBackWhileItsOldFolderGoesToTheTrashDoesNotGoThereToo() {
        put("Fach/Brief.md", "# Brief\n")
        put("Garten/Obst.md", "# Obst\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        val slow = SlowMove(before = true)
        model.delete("Fach")
        settle("the trashing runs") { slow.reached }
        tap("Rückgängig")
        rest(300)
        slow.go()
        saysAfterwards("„Brief“ bleibt in „Garten“, den alten Ordner „Fach“ gibt es nicht mehr.")
        assertEquals("Garten/Brief.md", everyFile("Brief"))
        assertFalse(file("Fach").exists())
    }

    @Test
    fun aMoveTakenBackWhileItsOldFolderIsBeingMovedFollowsIt() {
        put("Fach/Brief.md", "# Brief\n")
        put("Garten/Obst.md", "# Obst\n")
        put("Ziel/Punkt.md", "# Punkt\n")
        start("Fach/Brief.md")
        showTree()
        moveWithTheMenu("Brief", "Garten")
        val slow = SlowMove()
        model.moveEntry("Fach", "Ziel")
        settle("the folder moved on the disk") { slow.reached && file("Ziel/Fach").exists() }
        tap("Rückgängig")
        rest(300)
        slow.go()
        settle("the note in its folder") { file("Ziel/Fach/Brief.md").exists() }
        assertEquals("Ziel/Fach/Brief.md", everyFile("Brief"))
    }

    @Test
    fun aMoveTakenBackAfterARenameTakesThatNoteAndNoOther() {
        put("Garten/Obst.md", "# Obst\n")
        put("Brief.md", "# Brief\n")
        start()
        showTree()
        moveWithTheMenu("Brief", "Garten")
        model.rename("Garten/Brief.md", "Brief neu")
        settle("renamed") { file("Garten/Brief neu.md").exists() }
        put("Garten/Brief.md", "# Andere\n")
        tap("Rückgängig")
        saysAfterwards("Wieder am alten Ort.")
        assertEquals("# Andere\n", file("Garten/Brief.md").readText())
        assertEquals("Brief neu.md, Garten/Brief.md", everyFile("Brief"))
    }

    @Test
    fun aMoveTakenBackLeavesAnotherNoteInItsPlaceAlone() {
        put("Garten/Obst.md", "# Obst\n")
        put("Ziel/Punkt.md", "# Punkt\n")
        put("Brief.md", "# Brief\n")
        start()
        showTree()
        moveWithTheMenu("Brief", "Garten")
        assertTrue(file("Garten/Brief.md").renameTo(file("Ziel/Brief.md")))
        model.refreshTree()
        settle("the list has seen it") { model.flatNotes().none { it.path == "Garten/Brief.md" } }
        put("Garten/Brief.md", "# Andere\n")
        tap("Rückgängig")
        saysAfterwards("„Brief“ liegt nicht mehr in „Garten“.")
        assertEquals("Garten/Brief.md, Ziel/Brief.md", everyFile("Brief"))
        assertEquals("# Andere\n", file("Garten/Brief.md").readText())
    }

    @Test
    fun oneOfSeveralThatCannotGoBackKeepsNoneOfTheOthersAndIsNamed() {
        put("Garten/Obst.md", "# Obst\n")
        for (name in listOf("Reihe A", "Reihe C")) put("$name.md", "# $name\n")
        put("Fach/Reihe B.md", "# Reihe B\n")
        start()
        showTree()
        model.moveEntries(listOf("Reihe A.md", "Fach/Reihe B.md", "Reihe C.md"), "Garten")
        settle("the notice") { "3 Einträge verschoben." in texts() }
        assertTrue(file("Fach").deleteRecursively())
        tap("Rückgängig")
        saysAfterwards("„Reihe B“ bleibt in „Garten“")
        saysAfterwards("Die anderen sind wieder am alten Ort.")
        assertEquals("Garten/Reihe B.md, Reihe A.md, Reihe C.md", everyFile("Reihe"))
    }

    @Test
    fun whatIsTypedAroundAMoveTakenBackIsInTheNoteOnce() {
        put("Garten/Obst.md", "# Obst\n")
        put("Brief.md", "# Brief\n\nLiebe Anna\n")
        start("Brief.md")
        showTree()
        model.updateMarkdown("# Brief\n\nLiebe Anna, vor\n")
        moveWithTheMenu("Brief", "Garten")
        settle("the open note follows") { model.open.value?.path == "Garten/Brief.md" }
        model.updateMarkdown("# Brief\n\nLiebe Anna, vor kurz davor\n")
        tap("Rückgängig")
        model.updateMarkdown(model.markdown.value.trimEnd() + " danach\n")
        settle("the note back") { model.open.value?.path == "Brief.md" && !file("Garten/Brief.md").exists() }
        settle("the words saved") { "danach" in file("Brief.md").readText() }
        rest()
        assertEquals("# Brief\n\nLiebe Anna, vor kurz davor danach", file("Brief.md").readText().trimEnd())
        assertEquals("Brief.md", everyFile("Brief"))
    }
}
