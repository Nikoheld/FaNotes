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
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.vault.newMarkdownFanote
import java.io.File
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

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

    private fun idle(ms: Long = 40) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

    private fun settle(what: String, until: () -> Boolean) {
        val end = System.currentTimeMillis() + 10_000
        while (System.currentTimeMillis() < end) {
            idle()
            if (runCatching(until).getOrDefault(false)) return
            Thread.sleep(5)
        }
        assertTrue("timed out waiting for $what; message: ${model.message.value}; on screen: ${texts()}", until())
    }

    private fun start(open: String? = null) {
        graph.writeDesk(mapOf("welcomed" to "yes", "ui-language" to "de", "reduce-motion" to "on"))
        window = Robolectric.buildActivity(MainActivity::class.java).setup()
        window.windowFocusChanged(true)
        settle("the start") { model.startupFinished && model.tree.value.isNotEmpty() }
        if (open != null) {
            model.openPath(open)
            settle("$open open") { model.open.value?.path == open && page() != null }
            idle(300)
        }
    }

    @After
    fun close() {
        if (::window.isInitialized) window.pause().stop().destroy()
        idle()
    }

    // ---- what is on the screen ----

    private fun windows(): List<View> {
        val global = Class.forName("android.view.WindowManagerGlobal")
        val field = global.getDeclaredField("mViews").apply { isAccessible = true }
        @Suppress("UNCHECKED_CAST")
        return (field.get(global.getMethod("getInstance").invoke(null)) as List<View>).toList()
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
            activity.window.decorView.dispatchKeyEvent(KeyEvent(now, SystemClock.uptimeMillis(), action, code, 0, meta, KeyCharacterMap.VIRTUAL_KEYBOARD, 0, 0, InputDevice.SOURCE_KEYBOARD))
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
        tap(700f, 500f)
        settle("a new box") { model.noteTextFields.value.size == 2 }
        val id = model.noteTextFieldFocus.value
        assertNotNull("the new box is open", id)
        assertTrue("the box has the keys", activity.currentFocus is SplitEditorView)
        val at = IntArray(2).also(activity.currentFocus!!::getLocationInWindow)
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

    private fun withOpenBox(): String {
        note("Notiz", "Text der Box")
        start("Notiz.md")
        model.focusNoteTextField("feld")
        settle("the box open") { activity.currentFocus is SplitEditorView }
        type("x")
        assertEquals("Text der Boxx", boxText())
        return boxText()
    }

    private fun boxText() = model.noteTextFields.value.single { it.id == "feld" }.text

    private fun assertBoxDone(text: String) {
        assertNull("the box is finished", model.noteTextFieldFocus.value)
        assertEquals(text, boxText())
        settle("saved") { !model.unsaved.value }
        assertTrue(text in file("Notiz.famd").readText())
    }

    @Test
    fun theSearchTakesTheTypingFromAnOpenTextBox() {
        val text = withOpenBox()
        tap("Suchen")
        type("abc")
        assertEquals("abc", model.searchQuery.value)
        assertTrue("the search field has the soft keyboard", activity.currentFocus!!.onCheckIsTextEditor())
        assertBoxDone(text)
        // A box opened beside the search panel, then the search again: the same, behind the words already there.
        model.focusNoteTextField("feld")
        settle("the box open again") { activity.currentFocus is SplitEditorView }
        tap("Suchen")
        type("d")
        assertEquals("abcd", model.searchQuery.value)
        assertBoxDone(text)
    }

    @Test
    fun thePageSearchAndTheTagFieldTakeTheTypingFromAnOpenTextBox() {
        val text = withOpenBox()
        for ((menu, value) in listOf<Pair<String, () -> String?>>("search" to { model.noteSearchQuery.value }, "tags" to { typed(typingField()) })) {
            model.focusNoteTextField("feld")
            settle("the box open") { activity.currentFocus is SplitEditorView }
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
        put("Text.md", "Erste Zeile\n")
        start("Text.md")
        model.showText.value = true
        settle("the editor has the keys") { activity.currentFocus is EditText }
        val before = model.markdown.value
        key(KeyEvent.KEYCODE_F, KeyEvent.META_CTRL_ON or KeyEvent.META_CTRL_LEFT_ON)
        settle("the find bar") { model.editorMenu.value == "search" && typingField() != null }
        type("zeile")
        assertEquals("zeile", model.noteSearchQuery.value)
        model.openEditorMenu(null)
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
        idle(800)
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
        assertEquals(listOf("Neu.md"), model.openTabs.value)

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
        settle("Zwei open") { model.open.value?.path == "Zwei.md" }
        showTree()
        // The row that was tapped has the list's focus again after one arrow each way.
        val list = treeRow("Zwei")
        longPress(list)
        key(KeyEvent.KEYCODE_ESCAPE)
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
        idle(200)
        assertTrue("Escape changes nothing", file("Zwei.md").exists())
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

    // ---- 5: the promise in the settings ----

    @Test
    fun theSettingsDoNotPromiseAnUndoTheTabletDoesNotHave() {
        val source = listOf("src/main", "app/src/main", "android/app/src/main").map { File("$it/java/ch/fasrv/fanotes/FanoteSettings.kt") }.first { it.isFile }.readText()
        val promise = Regex("\"(Jede Notiz wird eine Datei mit Text[^\"]+)\"").find(source)!!.groupValues[1]
        assertTrue(promise, "nicht auf dem Tablet" in promise && "Desktop-App" in promise && "FaNotes-Konto" in promise)
        for (language in listOf("en", "fr", "it")) {
            assertTrue(language, promise in ch.fasrv.fanotes.desk.loadCatalogResource(language))
        }
    }
}
