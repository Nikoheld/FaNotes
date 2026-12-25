package ch.fasrv.fanotes

import android.app.Activity
import android.graphics.Rect
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewTreeObserver

/**
 * Gives a key of a hardware keyboard to the note when nothing on the screen has the focus: after a note was opened from
 * the file list, or right after the start. The app's shortcuts and the note's text get keys only while something has it.
 *
 * Asked when the key goes down, not when a note opens, so opening one shows no keyboard and no focus ring.
 */
internal class PageKeys(private val activity: Activity) {
    /** Whether the page is in front: no dialog, palette, drawer, menu or other screen. */
    var pageInFront: () -> Boolean = { false }

    /** The notes on the screen, main view and split. */
    var shown: () -> Pair<String?, String?> = { null to null }

    /** The side used last (true: the split), and the notes that were shown then. */
    private var usedSplit = false
    private var usedWith: Pair<String?, String?>? = null
    private var wasNowhere = false

    private fun decor(): View = activity.window.decorView

    fun watch() {
        val decor = decor()
        decor.viewTreeObserver.addOnGlobalFocusChangeListener { _, now -> now?.let(::use) }
        // A letter ends the touch mode, and Android then gives the focus to the first button before the key arrives here.
        decor.viewTreeObserver.addOnTouchModeChangeListener(
            ViewTreeObserver.OnTouchModeChangeListener { touch ->
                if (!touch && decor().findFocus() == null) {
                    wasNowhere = true
                    decor.post { wasNowhere = false }
                }
            },
        )
    }

    /** A finger, pen or mouse went down: the pane under it is the one in use. */
    fun touched(event: MotionEvent) {
        if (event.actionMasked != MotionEvent.ACTION_DOWN || !pageInFront()) return
        val x = event.x.toInt()
        val y = event.y.toInt()
        val at = Rect()
        val origin = IntArray(2)
        panes().firstOrNull { pane ->
            pane.getLocationInWindow(origin)
            at.set(origin[0], origin[1], origin[0] + pane.width, origin[1] + pane.height)
            at.contains(x, y)
        }?.let(::use)
    }

    /** Before [event] goes its normal way: the note gets the focus if nothing has it and the key is one for a note. */
    fun beforeKey(event: KeyEvent) {
        if (event.action != KeyEvent.ACTION_DOWN || event.repeatCount != 0) return
        val nowhere = decor().findFocus() == null || wasNowhere
        wasNowhere = false
        if (!nowhere || !isPageKey(event) || !pageInFront()) return
        val panes = panes()
        // Another note in one of the panes since then: it is not known which one is meant, so the main view.
        val split = usedSplit && usedWith == shown()
        val pane = panes.firstOrNull { isSplit(it) == split } ?: panes.firstOrNull { !isSplit(it) } ?: return
        (if (pane is NotePageView) pane.keyField() else pane).requestFocus()
    }

    private fun use(view: View) {
        val pane = panes().firstOrNull { it === view || generateSequence(view.parent) { p -> p.parent }.any { p -> p === it } } ?: return
        usedSplit = isSplit(pane)
        usedWith = shown()
    }

    /** The notes that are visible, a text field over its page first. */
    private fun panes(): List<View> {
        val found = ArrayList<View>()
        fun look(view: View) {
            if (view.visibility != View.VISIBLE || view.width == 0 || view.height == 0) return
            if (view is NotePageView || view is InkSurfaceView || view is SplitEditorView) found += view
            else if (view is ViewGroup) for (index in 0 until view.childCount) look(view.getChildAt(index))
        }
        look(decor())
        return found.sortedBy { if (it is SplitEditorView) 0 else 1 }
    }

    private fun isSplit(pane: View) = pane is SplitEditorView || (pane as? InkSurfaceView)?.splitPane == true
}

/** Letters, digits, shortcuts and the keys that move in a text. Not Back, volume, media, a modifier alone, or a pen's button. */
internal fun isPageKey(event: KeyEvent): Boolean {
    val code = event.keyCode
    if (event.flags and KeyEvent.FLAG_SOFT_KEYBOARD != 0 || !event.isFromSource(InputDevice.SOURCE_KEYBOARD)) return false
    if (event.isSystem || KeyEvent.isModifierKey(code) || KeyEvent.isGamepadButton(code)) return false
    return when (code) {
        KeyEvent.KEYCODE_DPAD_UP, KeyEvent.KEYCODE_DPAD_DOWN, KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT,
        KeyEvent.KEYCODE_PAGE_UP, KeyEvent.KEYCODE_PAGE_DOWN, KeyEvent.KEYCODE_MOVE_HOME, KeyEvent.KEYCODE_MOVE_END,
        KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_DEL, KeyEvent.KEYCODE_FORWARD_DEL,
        -> true
        // Alone it moves through the buttons, as before.
        KeyEvent.KEYCODE_TAB -> event.isCtrlPressed || event.isMetaPressed
        else -> event.isPrintingKey || event.unicodeChar != 0
    }
}
