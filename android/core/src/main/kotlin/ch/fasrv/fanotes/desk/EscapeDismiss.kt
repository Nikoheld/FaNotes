package ch.fasrv.fanotes.desk

/**
 * What Escape closes, in the desktop window order.
 * A dialog that sits on top of the note closes before a link, a palette,
 * or a full-screen destination. GlyphenWerk is not a surface here.
 * The pen closes back to the keyboard, and focus mode is last.
 */
data class EscapeLayer(
    val confirm: Boolean = false,
    val bugReport: Boolean = false,
    val workRequests: Boolean = false,
    val history: Boolean = false,
    val gotoLine: Boolean = false,
    val math: Boolean = false,
    val handwriting: Boolean = false,
    val textBox: Boolean = false,
    val firstRun: Boolean = false,
    val sync: Boolean = false,
    val createNote: Boolean = false,
    val createFolder: Boolean = false,
    val renaming: Boolean = false,
    val moving: Boolean = false,
    val placingText: Boolean = false,
    val placingLink: Boolean = false,
    val placingSection: Boolean = false,
    val selectedLink: Boolean = false,
    val worksheetImport: Boolean = false,
    val palette: Boolean = false,
    val ai: Boolean = false,
    val settings: Boolean = false,
    val destination: String = "notes",
    /** A panel of the note over the page: "Mehr", the find bar, the tags. */
    val editorMenu: Boolean = false,
    /** A panel of the pen tools: colour, width, figures, Zeichenstudio. */
    val penCard: Boolean = false,
    val selection: Boolean = false,
    val sheet: Boolean = false,
    val pen: Boolean = false,
    val focus: Boolean = false,
)

fun escapeDismisses(layer: EscapeLayer): String? {
    if (layer.confirm) return "confirm"
    if (layer.bugReport) return "bug-report"
    if (layer.workRequests) return "work-requests"
    if (layer.history) return "history"
    if (layer.gotoLine) return "goto-line"
    if (layer.math) return "math"
    if (layer.handwriting) return "handwriting"
    if (layer.textBox) return "text-box"
    if (layer.firstRun) return "first-run"
    if (layer.sync) return "sync"
    if (layer.createNote) return "create-note"
    if (layer.createFolder) return "create-folder"
    if (layer.renaming) return "rename"
    if (layer.moving) return "move"
    if (layer.placingText) return "placing-text"
    if (layer.placingLink) return "placing-link"
    if (layer.placingSection) return "placing-section"
    if (layer.selectedLink) return "selected-link"
    if (layer.worksheetImport) return "worksheet"
    if (layer.settings || layer.destination == "settings") return "settings"
    if (layer.ai || layer.destination == "ai") return "ai"
    if (layer.palette) return "palette"
    if (layer.destination == "search") return "search"
    when (layer.destination) {
        "calendar" -> return "calendar"
        "tasks" -> return "tasks"
        "overview" -> return "overview"
    }
    if (layer.editorMenu) return "editor-menu"
    if (layer.penCard) return "pen-card"
    if (layer.selection) return "selection"
    if (layer.sheet) return "sheet"
    if (layer.pen) return "pen"
    if (layer.focus) return "focus"
    return null
}

/** What the Android system Back gesture still has to close, beyond the Escape layers. */
data class BackLayer(
    val escape: EscapeLayer = EscapeLayer(),
    val tabsOpen: Boolean = false,
    val canGoBack: Boolean = false,
)

/**
 * What system Back closes, most specific first. The dialogs and destinations Escape closes come first, then any other
 * full-screen destination (Cards, Subject book, Study time, Conflicts), the tab strip, the More panel, a pen panel, a selection,
 * focus mode and finally the note history. The pen-to-keyboard switch and the sheet reset are Escape-only: Back must
 * never silently change the input mode. Null means nothing is left to close and the system may leave the app.
 */
fun backDismisses(layer: BackLayer): String? {
    val e = layer.escape
    escapeDismisses(e.copy(editorMenu = false, penCard = false, pen = false, sheet = false, focus = false, selection = false))?.let { return it }
    if (e.destination != "notes") return "destination"
    if (layer.tabsOpen) return "tabs"
    if (e.editorMenu) return "editor-menu"
    if (e.penCard) return "pen-card"
    if (e.selection) return "selection"
    if (e.focus) return "focus"
    if (layer.canGoBack) return "history-back"
    return null
}
