package ch.fasrv.fanotes

import android.app.Activity
import android.graphics.Rect
import android.os.SystemClock
import android.view.InputDevice
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup

/**
 * Gives a key of a hardware keyboard to the note when nothing on the screen has the focus: after a note was opened from
 * the file list, or right after the start. The app's shortcuts and the note's text get keys only while something has it.
 *
 * Asked when the key goes down, not when a note opens, so opening one shows no keyboard and no focus ring.
 *
 * While another note opens, the page still shows the note before, and the drawer's list or a button has the focus. Android itself
 * gives it to the first button when a key ends the touch mode, and that is no choice of the user either. What is typed then waits
 * for the chosen note (as in the desktop app's editorHandoff.ts) and never goes to another one; every other key goes nowhere.
 */
internal class PageKeys(private val activity: Activity) {
    /** Whether the page is in front: no dialog, palette, drawer, menu or other screen. */
    var pageInFront: () -> Boolean = { false }

    /** The notes on the screen, main view and split. */
    var shown: () -> Pair<String?, String?> = { null to null }

    /** The side used last (true: the split), and the notes that were shown then. */
    private var usedSplit = false
    private var usedWith: Pair<String?, String?>? = null
    private var usedSince = 0

    /** Whether the main view is about to show another note than the one it shows. */
    var opening: () -> Boolean = { false }

    /** How often the user asked for a note, and what the main view shows now (another object after every change). */
    var asked: () -> Int = { 0 }
    var opened: () -> Any? = { null }

    /** Whether only the page, or the file list from which a note was just chosen, takes the keys. */
    var nothingOver: () -> Boolean = { false }

    /** Tab was used since the last touch and the last chosen note ([asked]): the focus is where the user wants it. */
    private var walking = false
    private var walkingSince = 0

    /** Keys whose press went nowhere: their repeats and their release do so too. */
    private val dropped = HashSet<Int>()
    private var droppedAt = 0L
    private var droppedOn: Any? = null

    /** The note that is typed for now, with the turn it was chosen in (see FaNotesViewModel.typedFor). */
    var typedFor: () -> Pair<Int, String>? = { null }

    /** What was typed for [note] before the page had it. */
    private class Held(val note: Pair<Int, String>, val since: Long) { val keys = ArrayList<KeyEvent>() }
    private var held: Held? = null

    private fun decor(): View = activity.window.decorView

    fun watch() {
        decor().viewTreeObserver.addOnGlobalFocusChangeListener { _, now -> now?.let(::use) }
    }

    /** A finger, pen or mouse went down: the pane under it is the one in use. */
    fun touched(event: MotionEvent) {
        if (event.actionMasked != MotionEvent.ACTION_DOWN) return
        walking = false
        if (!pageInFront()) return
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

    /**
     * Before [event] goes its normal way: the note gets the focus if the user put it nowhere else and the key is one for a note.
     * True: the key goes nowhere, because the note it is meant for is not on the page yet.
     */
    fun beforeKey(event: KeyEvent): Boolean {
        val code = event.keyCode
        if (event.action != KeyEvent.ACTION_DOWN) return event.action == KeyEvent.ACTION_UP && dropped.remove(code)
        if (event.repeatCount != 0) return code in dropped
        dropped -= code
        if (code == KeyEvent.KEYCODE_TAB && !event.isCtrlPressed && !event.isMetaPressed) {
            walking = true
            walkingSince = asked()
        }
        if (!isPageKey(event)) return false
        val focus = decor().findFocus()
        val panes = panes()
        val focused = focus?.let { paneOf(it, panes) }
        // A name or search field has the keys.
        if (focus != null && focused == null && focus.onCheckIsTextEditor()) return false
        // The split keeps the keys until a note is chosen for the main view.
        val inSplit = focused != null && isSplit(focused) && usedSince == asked()
        if (!inSplit && nothingOver() && waits(event, panes)) {
            dropped += code
            return true
        }
        // What waits was typed before this key.
        typeHeld()
        if (inSplit || (focused != null && !isSplit(focused)) || (focused == null && focus != null && walking && walkingSince == asked()) || !pageInFront()) return false
        // Another note in one of the panes since then: it is not known which one is meant, so the main view.
        val split = usedSplit && usedWith == shown()
        val pane = panes.firstOrNull { isSplit(it) == split } ?: panes.firstOrNull { !isSplit(it) } ?: return false
        (if (pane is NotePageView) pane.keyField() else pane).requestFocus()
        return false
    }

    /** Whether the main view does not show yet, or never came to show, the note [event] is typed for. */
    private fun waits(event: KeyEvent, panes: List<View>): Boolean {
        val now = opened()
        if (opening()) {
            droppedAt = event.eventTime
            droppedOn = now
            hold(event)
            return true
        }
        // The opening failed while the user types on: the rest of the word is not for the note that stayed.
        if (droppedOn != null && droppedOn === now && event.eventTime - droppedAt < TYPING_PAUSE_MS) {
            droppedAt = event.eventTime
            held = null
            return true
        }
        droppedOn = null
        // The page takes over a new note with its next frame; until then it holds the text of the one before.
        if (panes.none { it is NotePageView && it.shows !== now }) return false
        hold(event)
        return true
    }

    /** Keeps [event] for the chosen note if it is one of typing. A shortcut is gone: it was meant for what was on the screen. */
    private fun hold(event: KeyEvent) {
        val note = typedFor()
        val waiting = held?.takeIf { it.note == note } ?: note?.let { Held(it, event.eventTime) }
        held = waiting
        if (waiting == null || !isTyping(event) || event.eventTime - waiting.since > HOLD_MS) return
        waiting.keys += KeyEvent(event)
    }

    /** Types what waits into the chosen note once the page has it; throws it away if that note did not come or the user went elsewhere. */
    fun typeHeld() {
        val waiting = held ?: return
        if (opening()) return
        if (typedFor() != waiting.note) { held = null; return }
        val panes = panes()
        val page = panes.firstOrNull { it is NotePageView } as NotePageView? ?: return
        if (page.shows !== opened()) return
        held = null
        if (waiting.keys.isEmpty() || SystemClock.uptimeMillis() - waiting.since > HOLD_MS || !pageInFront()) return
        val focus = decor().findFocus()
        val focused = focus?.let { paneOf(it, panes) }
        if (focused != null && isSplit(focused) && usedSince == asked()) return
        if (focus != null && focused == null && (focus.onCheckIsTextEditor() || walking && walkingSince == asked())) return
        val field = page.keyField()
        // Without the text a letter is a shortcut of the pen tools.
        if (field === page || !field.requestFocus()) return
        for (key in waiting.keys) {
            page.dispatchKeyEvent(key)
            page.dispatchKeyEvent(KeyEvent.changeAction(key, KeyEvent.ACTION_UP))
        }
    }

    private fun paneOf(view: View, panes: List<View>): View? =
        panes.firstOrNull { it === view || generateSequence(view.parent) { p -> p.parent }.any { p -> p === it } }

    private fun use(view: View) {
        val pane = paneOf(view, panes()) ?: return
        usedSplit = isSplit(pane)
        usedWith = shown()
        usedSince = asked()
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

    private companion object {
        const val TYPING_PAUSE_MS = 1000L
        /** As on the desktop: what is older surprises more than it helps. */
        const val HOLD_MS = 15_000L
    }
}

/** A key that writes, or takes the last one back. Not one that moves in the text: until it is laid out there is no line to move in. */
private fun isTyping(event: KeyEvent): Boolean {
    // The right Alt key writes characters such as @.
    if (event.isCtrlPressed || event.isMetaPressed || event.metaState and KeyEvent.META_ALT_LEFT_ON != 0) return false
    return when (event.keyCode) {
        KeyEvent.KEYCODE_SPACE, KeyEvent.KEYCODE_ENTER, KeyEvent.KEYCODE_NUMPAD_ENTER, KeyEvent.KEYCODE_DEL -> true
        else -> event.unicodeChar != 0
    }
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
