package ch.fasrv.fanotes.companion

import android.app.Application
import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import ch.fasrv.fanotes.commute.*
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.SCHOOL_ZONE
import ch.fasrv.fanotes.schulnetz.WidgetExam
import ch.fasrv.fanotes.schulnetz.WidgetRow
import java.io.File
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * A gallery of both widgets at three launcher sizes (small 150x80, medium 260x150, large 320x300 dp), light and dark,
 * German, with invented lessons and trips, under build/widget-gallery/after. For eyes, not for asserting: the size and
 * clipping checks are in [WidgetShotTest].
 */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [34], application = Application::class, qualifiers = "w411dp-h891dp-xxhdpi")
@GraphicsMode(GraphicsMode.Mode.NATIVE)
class WidgetGalleryTest {
    private val out = File("build/widget-gallery/after").also { it.mkdirs() }
    private val today = LocalDate.of(2026, 11, 13)
    private val sizes = listOf(Triple("small", 150f, 80f), Triple("medium", 260f, 150f), Triple("large", 320f, 300f))

    private fun prepare(night: Boolean): Context {
        RuntimeEnvironment.setQualifiers(if (night) "+night" else "+notnight")
        RuntimeEnvironment.setFontScale(1f)
        val app = ApplicationProvider.getApplicationContext<Application>()
        AppLanguage.install(app); AppLanguage.choose("de")
        return app
    }

    private fun at(clock: String, day: LocalDate = today): Instant = day.atTime(LocalTime.parse(clock)).atZone(SCHOOL_ZONE).toInstant()

    private fun row(clock: String, title: String, room: String, cancelled: Boolean = false, substitution: Boolean = false, exam: Boolean = false, nextDay: Boolean = false, teacher: String = "MÜL"): WidgetRow {
        val day = if (nextDay) today.plusDays(1) else today
        val (a, b) = clock.split('–')
        return WidgetRow(false, day, nextDay, clock, title, room, cancelled, substitution, exam, startsAt = at(a, day), endsAt = at(b, day), teacher = teacher)
    }

    private val rows = listOf(
        row("08:00–08:45", "Mathematik", "201"),
        row("08:55–09:40", "Physik", "B 2.14", substitution = true, teacher = "KEL"),
        row("10:00–10:45", "Geschichte", "105", cancelled = true),
        row("10:55–11:40", "Englisch", "312", exam = true),
        row("13:30–14:15", "Biologie", "Lab 2"),
        WidgetRow(true, today.plusDays(1), true),
        row("08:00–08:45", "Chemie", "Lab 3", nextDay = true),
        row("08:55–09:40", "Geografie", "210", nextDay = true),
    )
    private val exam = WidgetExam("Französisch", today.plusDays(4), AgendaEvent("x", "", "", "", "", "", emptyList(), "", "", "", "", "", ""))

    private fun draw(context: Context, views: android.widget.RemoteViews, w: Float, h: Float, night: Boolean, name: String) {
        val density = context.resources.displayMetrics.density
        val frame = FrameLayout(context)
        frame.setBackgroundColor(if (night) 0xFF14161A.toInt() else 0xFF8FA3B5.toInt())
        frame.setPadding(Math.round(8 * density), Math.round(8 * density), Math.round(8 * density), Math.round(8 * density))
        val root = views.apply(context, frame)
        frame.addView(root, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        val wPx = Math.round((w + 16) * density); val hPx = Math.round((h + 16) * density)
        frame.measure(View.MeasureSpec.makeMeasureSpec(wPx, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(hPx, View.MeasureSpec.EXACTLY))
        frame.layout(0, 0, wPx, hPx)
        val bitmap = Bitmap.createBitmap(wPx, hPx, Bitmap.Config.ARGB_8888)
        frame.draw(Canvas(bitmap))
        File(out, "$name.png").outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun gallery() {
        for (night in listOf(false, true)) {
            val context = prepare(night)
            val mode = if (night) "dark" else "light"
            data class Case(val name: String, val content: LessonWidgetContent, val rows: List<WidgetRow>, val now: Instant, val extras: LessonExtras = LessonExtras())
            val lessonCases = listOf(
                // The same three states as the "before" gallery, then what is new.
                Case("next", LessonWidgetContent.Next(rows[0]), rows, at("07:48"), LessonExtras(exam = exam)),
                Case("tomorrow", LessonWidgetContent.Next(rows[6]), rows.drop(5), at("15:10"), LessonExtras(exam = exam)),
                Case("signed-out", LessonWidgetContent.SignedOut, emptyList(), at("07:48")),
                Case("running", LessonWidgetContent.Next(rows[1]), rows.drop(1), at("09:12")),
                Case("reauth", LessonWidgetContent.Next(rows[3]), rows.drop(3), at("10:50"), LessonExtras(reauth = true)),
            )
            for (case in lessonCases) for ((size, w, h) in sizes) {
                val variants = lessonWidgetVariants(context, 1, case.content, case.rows, today, case.now, case.extras)
                draw(context, pickVariant(variants, w, h).make(), w, h, night, "lesson-${case.name}-$size-$mode")
            }
            val now = CommuteSamples.NOW
            fun content(ui: CommuteUi): CommuteWidgetContent {
                val board = ui.relevant(now); val route = ui.routes.firstOrNull { it.id == board?.routeId }
                return commuteContent(ui, route, board, now)
            }
            val next = CommuteSamples.route(mode = ScheduleMode.NEXT)
            // Invented trips with arrivals that fit their departures (42 minutes door to door).
            fun trip(dep: String, delay: Int = 0, status: TripStatus = if (delay > 0) TripStatus.DELAYED else TripStatus.OK, id: String = "t-$dep") =
                CommuteSamples.trip(dep, delay, status, id = id, arr = CommuteSamples.plus(dep, 42))
            val back = CommuteSamples.board(trip("07:12", id = "b1"), trip("07:42", id = "b2"), trip("08:12", id = "b3"))
            val home = CommuteSamples.route(mode = ScheduleMode.LAST_LESSON, name = "Heimweg")
            val commuteCases = listOf(
                "delayed" to content(CommuteSamples.ui(CommuteSamples.board(trip("07:05", delay = 4), trip("07:20"), trip("07:35"), trip("07:50"), trip("08:05", delay = 12)))),
                "cancelled" to content(CommuteSamples.ui(CommuteSamples.board(trip("07:05", status = TripStatus.CANCELLED), trip("07:35"), trip("08:05"), trip("08:35"), alternatives = listOf(trip("07:20", id = "alt"))))),
                "both-ways" to content(CommuteSamples.ui(CommuteSamples.board(trip("07:05"), trip("07:35"), trip("08:05"), target = TripTarget()).copy(back = back), listOf(next))),
                "no-route" to content(CommuteUi(loaded = true)),
                "leave" to content(CommuteSamples.ui(CommuteSamples.board(trip("07:05"), trip("07:35"), trip("08:05"), trip("08:35"), target = CommuteSamples.target("lastLesson")), listOf(home))),
            )
            for ((case, c) in commuteCases) for ((size, w, h) in sizes) {
                draw(context, pickVariant(commuteWidgetVariants(context, 1, c, switchable = true), w, h).make(), w, h, night, "commute-$case-$size-$mode")
            }
        }
    }
}
