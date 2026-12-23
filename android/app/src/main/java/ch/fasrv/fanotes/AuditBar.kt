package ch.fasrv.fanotes

import android.app.Activity
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import ch.fasrv.fanotes.desk.ChromeText
import java.text.DateFormat
import java.util.Date
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.collectLatest
import kotlinx.coroutines.launch

/**
 * "Prüfzugriff aktiv bis 14:30 · Zugriff beenden" at the top of a window of the app, as long as a program may look. It takes a
 * line of its own; what the window shows begins below it. While the access is off there is no view and nothing runs.
 */
internal class AuditBar(private val activity: Activity, private val graph: AppGraph) {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private var bar: View? = null
    private var margin = 0
    private var darkIcons = false
    private val icons get() = WindowCompat.getInsetsController(activity.window, activity.window.decorView)

    /** One waiting call while the window is on the screen; when the time is over it wakes once and takes the bar away. */
    fun shown(): Job = scope.launch {
        graph.auditAccess.session.collectLatest { session ->
            if (session == null || graph.auditAccess.state() == AuditAccess.State.OFF) { hide(); return@collectLatest }
            show(session.until)
            while (graph.auditAccess.state() != AuditAccess.State.OFF) delay((session.endsAt - android.os.SystemClock.elapsedRealtime()).coerceAtLeast(100))
        }
    }

    fun gone() {
        scope.cancel()
        hide()
    }

    private fun dp(value: Int) = (value * activity.resources.displayMetrics.density).toInt()

    private fun show(until: Long) {
        hide()
        val content = activity.findViewById<FrameLayout>(android.R.id.content) ?: return
        val app = content.getChildAt(0) ?: return
        val text = TextView(activity).apply {
            this.text = words(until)
            setTextColor(INK)
            textSize = 14f
            maxLines = 1
            ellipsize = android.text.TextUtils.TruncateAt.END
            typeface = android.graphics.Typeface.DEFAULT_BOLD
        }
        val stop = TextView(activity).apply {
            this.text = ChromeText.ui("Zugriff beenden")
            setTextColor(PAPER)
            textSize = 14f
            gravity = Gravity.CENTER
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            setPadding(dp(16), 0, dp(16), 0)
            background = android.graphics.drawable.GradientDrawable().apply { setColor(INK); cornerRadius = dp(8).toFloat() }
            isClickable = true
            isFocusable = true
            ViewCompat.setAccessibilityDelegate(this, object : androidx.core.view.AccessibilityDelegateCompat() {
                override fun onInitializeAccessibilityNodeInfo(host: View, info: androidx.core.view.accessibility.AccessibilityNodeInfoCompat) {
                    super.onInitializeAccessibilityNodeInfo(host, info)
                    info.className = android.widget.Button::class.java.name
                }
            })
            // Off in this moment; only the line for the log is written elsewhere.
            setOnClickListener { graph.auditAccess.end("stopped-by-owner") }
        }
        val row = LinearLayout(activity).apply {
            tag = TAG
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(AMBER)
            accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
            addView(text, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(stop, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, dp(48)))
        }
        bar = row
        fun place(insets: WindowInsetsCompat?) {
            val edge = insets?.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()) ?: Insets.NONE
            margin = edge.top + dp(BAR_DP)
            row.setPadding(edge.left + dp(16), edge.top, edge.right + dp(8), 0)
            row.layoutParams = FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, margin, Gravity.TOP)
            app.layoutParams = (app.layoutParams as FrameLayout.LayoutParams).apply { topMargin = margin }
        }
        content.addView(row)
        // The clock lies on the bar's amber now.
        darkIcons = icons.isAppearanceLightStatusBars
        icons.isAppearanceLightStatusBars = true
        place(ViewCompat.getRootWindowInsets(content))
        // What is above the app is no concern of its own any more: it begins below the bar.
        ViewCompat.setOnApplyWindowInsetsListener(content) { _, insets -> place(insets); insets.inset(0, margin, 0, 0) }
        ViewCompat.requestApplyInsets(content)
    }

    private fun hide() {
        val row = bar ?: return
        bar = null
        icons.isAppearanceLightStatusBars = darkIcons
        val content = row.parent as? FrameLayout ?: return
        content.removeView(row)
        ViewCompat.setOnApplyWindowInsetsListener(content, null)
        content.getChildAt(0)?.let { app -> app.layoutParams = (app.layoutParams as FrameLayout.LayoutParams).apply { topMargin = 0 } }
        ViewCompat.requestApplyInsets(content)
    }

    companion object {
        const val TAG = "audit-bar"
        const val BAR_DP = 52
        const val AMBER = 0xFFFFD27A.toInt()
        const val INK = 0xFF2B1D00.toInt()
        const val PAPER = 0xFFFFFFFF.toInt()

        fun words(until: Long): String = ChromeText.ui("Prüfzugriff aktiv bis {p1}").replace("{p1}", DateFormat.getTimeInstance(DateFormat.SHORT, ChromeText.locale).format(Date(until)))
    }
}

/**
 * The same bar for a dialog that fills the screen: it is a window of its own and covers the app's. Draws nothing while the
 * access is off. The dialog begins below what this returns; a test finds one that does not ask.
 */
@Composable
internal fun auditBarOver(graph: AppGraph): Dp {
    val session by graph.auditAccess.session.collectAsStateWithLifecycle()
    val until = session?.until ?: return 0.dp
    Row(
        Modifier.fillMaxWidth().height(AuditBar.BAR_DP.dp).background(Color(AuditBar.AMBER)).padding(start = 16.dp, end = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(AuditBar.words(until), Modifier.weight(1f), color = Color(AuditBar.INK), fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
        Box(
            Modifier.height(48.dp).clip(RoundedCornerShape(8.dp)).background(Color(AuditBar.INK)).clickable(role = Role.Button, onClick = { graph.auditAccess.end("stopped-by-owner") }).padding(horizontal = 16.dp),
            contentAlignment = Alignment.Center,
        ) { Text(ChromeText.ui("Zugriff beenden"), color = Color(AuditBar.PAPER), fontSize = 14.sp, fontWeight = FontWeight.Bold) }
    }
    return AuditBar.BAR_DP.dp
}
