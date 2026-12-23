package ch.fasrv.fanotes

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Color
import android.graphics.drawable.GradientDrawable
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import ch.fasrv.fanotes.desk.ChromeText
import ch.fasrv.fanotes.desk.NOTE_TEXT_FIELD_COLORS
import ch.fasrv.fanotes.desk.NoteTextField
import ch.fasrv.fanotes.desk.stepNoteTextFieldFontSize

/**
 * Size, bold and colour controls of the open text field (desktop `NoteTextFieldToolbar`): Schrift kleiner, the size,
 * Schrift grösser, Fett, the six inks, Tabelle einfügen and Textfeld entfernen. It floats next to the field at touch size (48 dp), so
 * a finger or the pen reaches it without leaving the box. Its buttons never take focus, so the field stays open.
 */
@SuppressLint("ViewConstructor")
internal class NoteTextFieldBar(context: Context) : LinearLayout(context) {
    /** fontSize, whether to set the colour, the colour (null: default ink), bold. */
    var onStyle: (Int?, Boolean, String?, Boolean?) -> Unit = { _, _, _, _ -> }
    var onRemove: () -> Unit = {}
    var onTable: () -> Unit = {}

    /** A button is under a finger or the pen; the field's focus loss then is not a close. */
    var pressed = false
        private set

    /** Theme colours; until [applyColors] runs the light default of the pen chrome. */
    private var chrome: PenChromeColors = penChromeColors("", false, false, 0xFF2A6F97.toInt())

    private val smaller = button("a-arrow-down", "Schrift kleiner")
    private val size = label()
    private val larger = button("a-arrow-up", "Schrift größer")
    private val bold = button("bold", "Fett")
    private val swatches = NOTE_TEXT_FIELD_COLORS.map { color -> color to swatch(color.css, color.label) }
    private val table = button("table", "Tabelle einfügen")
    private val remove = button("trash-2", "Textfeld entfernen")
    private var field: NoteTextField? = null
    private var appliedOnce = false

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        setPadding(dp(4), 0, dp(4), 0)
        elevation = dp(6).toFloat()
        background = GradientDrawable().apply {
            cornerRadius = dp(12).toFloat()
            setColor(chrome.panel)
            setStroke(dp(1).coerceAtLeast(1), chrome.border)
        }
        // A touch between the buttons ends here; the page below must not get it.
        isClickable = true
        isFocusable = false
        addView(smaller)
        addView(size)
        addView(larger)
        addView(separator())
        addView(bold)
        addView(separator())
        swatches.forEach { addView(it.second) }
        addView(separator())
        addView(table)
        addView(remove)
        smaller.setOnClickListener { field?.let { onStyle(stepNoteTextFieldFontSize(it.fontSize, -1), false, null, null) } }
        larger.setOnClickListener { field?.let { onStyle(stepNoteTextFieldFontSize(it.fontSize, 1), false, null, null) } }
        bold.setOnClickListener { field?.let { onStyle(null, false, null, !it.bold) } }
        swatches.forEach { (color, view) -> view.setOnClickListener { onStyle(null, true, color.value, null) } }
        table.setOnClickListener { onTable() }
        remove.setOnClickListener { onRemove() }
    }

    /** Theme colours of the pen chrome (dark themes get a dark bar, as on desktop). */
    fun applyColors(colors: PenChromeColors) {
        if (colors == chrome && appliedOnce) return
        appliedOnce = true
        chrome = colors
        (background as? GradientDrawable)?.apply {
            setColor(colors.panel)
            setStroke(dp(1).coerceAtLeast(1), colors.border)
        }
        size.setTextColor(colors.ink)
        for (index in 0 until childCount) {
            val child = getChildAt(index)
            if (child !is TextView && child !is ImageView && child.layoutParams?.width == dp(1).coerceAtLeast(1)) child.setBackgroundColor(colors.border)
        }
        recolorIcons()
        field?.let { bind(it) }
    }

    fun bind(next: NoteTextField) {
        field = next
        size.text = next.fontSize.toString()
        smaller.isEnabled = next.fontSize > 10
        smaller.alpha = if (smaller.isEnabled) 1f else 0.4f
        larger.isEnabled = next.fontSize < 48
        larger.alpha = if (larger.isEnabled) 1f else 0.4f
        bold.isSelected = next.bold
        bold.background = if (next.bold) pill(chrome.active) else null
        icon(bold)?.color = if (next.bold) chrome.activeInk else chrome.ink
        swatches.forEach { (color, view) ->
            val on = color.value == next.color
            // Selected: a 2 dp accent ring around the dot, never a check mark.
            (view.background as? GradientDrawable)?.setStroke(if (on) dp(2) else dp(1).coerceAtLeast(1), if (on) chrome.accent else chrome.border)
            view.isSelected = on
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    private fun keepFocus(view: View) {
        view.isFocusable = false
        view.isFocusableInTouchMode = false
        view.setOnTouchListener { _, event ->
            when (event.actionMasked) {
                MotionEvent.ACTION_DOWN -> pressed = true
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> post { pressed = false }
            }
            false
        }
    }

    /** A Lucide icon button: 44 dp target, 22 dp glyph, no text and no emoji. */
    private fun button(iconName: String, description: String) = ImageView(context).apply {
        setImageDrawable(PenIconDrawable(iconName, chrome.ink))
        scaleType = ImageView.ScaleType.CENTER_INSIDE
        setPadding(dp(11), dp(11), dp(11), dp(11))
        contentDescription = ui(description)
        tooltipText = ui(description)
        layoutParams = LayoutParams(dp(TOUCH_DP), dp(TOUCH_DP))
        keepFocus(this)
    }

    private fun icon(view: ImageView): PenIconDrawable? = view.drawable as? PenIconDrawable

    private fun recolorIcons() {
        listOf(smaller, larger, table, remove).forEach { icon(it)?.color = chrome.ink }
        icon(bold)?.color = if (field?.bold == true) chrome.activeInk else chrome.ink
    }

    private fun label() = TextView(context).apply {
        gravity = Gravity.CENTER
        textSize = 14f
        setTextColor(chrome.ink)
        contentDescription = ui("Schriftgröße")
        minWidth = dp(30)
        layoutParams = LayoutParams(LayoutParams.WRAP_CONTENT, dp(TOUCH_DP))
    }

    private fun swatch(css: String, label: String) = View(context).apply {
        contentDescription = ui(label)
        tooltipText = ui(label)
        background = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(Color.parseColor(css))
            setStroke(dp(1).coerceAtLeast(1), chrome.border)
        }
        // A 28 dp dot inside a 44 dp target.
        layoutParams = LayoutParams(dp(28), dp(28)).apply { setMargins(dp(8), dp(8), dp(8), dp(8)) }
        keepFocus(this)
    }

    private fun separator() = View(context).apply {
        setBackgroundColor(chrome.border)
        layoutParams = LayoutParams(dp(1).coerceAtLeast(1), dp(24)).apply { setMargins(dp(4), 0, dp(4), 0) }
    }

    private fun pill(color: Int) = GradientDrawable().apply {
        cornerRadius = dp(8).toFloat()
        setColor(color)
    }

    /** Desktop wording (the English catalogue is keyed by it), shown in Swiss spelling. */
    private fun ui(key: String) = ChromeText.ui(key).replace("ß", "ss")

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    companion object {
        const val TOUCH_DP = 44
    }
}
