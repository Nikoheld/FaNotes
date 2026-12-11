package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.MensaMenu
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZonedDateTime
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class KantiKitLogicTest {
    private val day = LocalDate.parse("2026-12-15")

    private fun lesson(slot: String, end: String, name: String, status: String = "", comment: String = "", sub: String = "", d: LocalDate = day): AgendaEntry {
        val event = AgendaEvent("l-$d-$slot", "${d}T$slot:00", "${d}T$end:00", name, comment, "201", listOf("R. Weber"), "c-$name", name, status, "0_stp", "", name, substitute = sub)
        return AgendaEntry("school:${event.id}", name, AgendaKind.Lesson, d, slot, end, school = event)
    }

    private val tuesday = listOf(
        lesson("07:45", "08:30", "Deutsch"), lesson("08:35", "09:20", "Englisch"), lesson("09:50", "10:35", "Mathematik"),
        lesson("10:40", "11:25", "Physik", comment = "Vertretung", sub = "S. Huber"), lesson("11:30", "12:15", "Französisch", status = "entfällt", comment = "Lektion fällt aus"),
        lesson("13:20", "14:05", "Biologie"), lesson("14:10", "14:55", "Sport"), lesson("15:00", "15:45", "Mathematik"),
    )

    @Test fun urgencyKindsAndTones() {
        assertEquals(Urgency(UrgencyKind.Overdue, -1), urgencyOf(day.minusDays(1), day))
        assertEquals(UrgencyKind.Today, urgencyOf(day, day).kind)
        assertEquals(UrgencyKind.Tomorrow, urgencyOf(day.plusDays(1), day).kind)
        assertEquals(Urgency(UrgencyKind.InDays, 3), urgencyOf(day.plusDays(3), day))
        assertEquals(UrgencyKind.Later, urgencyOf(day.plusDays(7), day).kind)
        assertEquals(KitTone.Danger, urgencyTone(urgencyOf(day.minusDays(2), day), exam = false))
        assertEquals(KitTone.Accent, urgencyTone(urgencyOf(day.plusDays(1), day), exam = false))
        assertEquals(KitTone.Warning, urgencyTone(urgencyOf(day.plusDays(3), day), exam = true))
        assertEquals(KitTone.Neutral, urgencyTone(urgencyOf(day.plusDays(3), day), exam = false))
        assertEquals(KitTone.Neutral, urgencyTone(urgencyOf(day.plusDays(20), day), exam = true))
    }

    @Test fun shortSubjectNames() {
        assertEquals("D", subjectShort("Deutsch"))
        assertEquals("E", subjectShort("Englisch"))
        assertEquals("Ma", subjectShort("Mathematik"))
        assertEquals("Fr", subjectShort("Französisch"))
        assertEquals("BG", subjectShort("Bildnerisches Gestalten"))
        assertEquals("Ma", subjectShort("Mathematik GF"))
        assertEquals("Bio", subjectShort("Bio"))
        assertEquals("M4a", subjectShort("M4a"))
        assertEquals("AS", subjectShort("Angewandte Statistik"))
        assertEquals("Ka", subjectShort("Kalligrafie"))
        assertEquals("", subjectShort("  "))
        assertTrue(subjectShort("Some Very Long Unknown Subject Name").length <= 4)
    }

    @Test fun taskGoesToTheFirstLessonOfItsSubjectOnItsDueDay() {
        val task = HomeworkTask("t1", "Übungsblatt 4", subject = "Mathematik", dueDate = "2026-12-15")
        assertEquals(tuesday[2].key, lessonForTask(task, tuesday)?.key)
        assertEquals(listOf(task), tasksForLesson(tuesday[2], listOf(task), tuesday))
        assertEquals(emptyList<HomeworkTask>(), tasksForLesson(tuesday[7], listOf(task), tuesday))
        // Case and spacing do not matter; another day, another subject or no subject never match.
        assertEquals(tuesday[2].key, lessonForTask(task.copy(subject = " mathematik "), tuesday)?.key)
        assertNull(lessonForTask(task.copy(dueDate = "2026-12-16"), tuesday))
        assertNull(lessonForTask(task.copy(subject = "Chemie"), tuesday))
        assertNull(lessonForTask(task.copy(subject = ""), tuesday))
        assertNull(lessonForTask(task.copy(dueDate = null), tuesday))
        // A cancelled lesson does not take homework; the alias the user gave the course does match.
        assertNull(lessonForTask(task.copy(subject = "Französisch"), tuesday))
        assertEquals(tuesday[3].key, lessonForTask(task.copy(subject = "Phys"), tuesday, mapOf("Physik" to "Phys"))?.key)
    }

    @Test fun lessonNoteSlotIsHiddenWithoutAMatcher() {
        assertNull(LessonNotes.noteFor(tuesday[2], emptyList()))
        LessonNotes.matcher = { _, _ -> error("broken matcher") }
        try { assertNull(LessonNotes.noteFor(tuesday[2], emptyList())) } finally { LessonNotes.matcher = null }
    }

    @Test fun bandBetweenTwoLessons() {
        val band = dayBandModel(tuesday.take(7), clock = 9 * 60 + 38, focusKey = tuesday[2].key)
        assertEquals(listOf("D", "E", "Ma", "Ph", "Fr", "Bio", "Sp"), band.segments.map { it.short })
        assertEquals(listOf(SegmentState.Past, SegmentState.Past, SegmentState.Focus, SegmentState.Upcoming), band.segments.take(4).map { it.state })
        assertEquals(SegmentChange.Substitution, band.segments[3].change)
        assertEquals(SegmentChange.Cancelled, band.segments[4].change)
        assertEquals(2, band.nowBefore)
        assertEquals(2, band.focusIndex)
        assertEquals(6, band.held)
        assertEquals("14:55", band.end)
    }

    @Test fun bandNowTickOnlyBetweenLessons() {
        // Inside a lesson: that lesson is the focus, no tick. Before school: no tick. Another day: nothing is past.
        val inside = dayBandModel(tuesday, clock = 10 * 60, focusKey = null)
        assertNull(inside.nowBefore)
        assertEquals(2, inside.focusIndex)
        assertNull(dayBandModel(tuesday, clock = 7 * 60, focusKey = tuesday[0].key).nowBefore)
        val tomorrow = dayBandModel(tuesday, clock = -1, focusKey = tuesday[0].key)
        assertTrue(tomorrow.segments.none { it.state == SegmentState.Past })
        assertNull(tomorrow.nowBefore)
    }

    @Test fun changesOfTheDay() {
        val changes = dayChanges(tuesday)
        assertEquals(listOf(SegmentChange.Substitution, SegmentChange.Cancelled), changes.map { it.change })
        assertEquals("Vertretung", changes[0].note)
        // "Lektion fällt aus" only repeats the cancellation; a real reason stays.
        assertEquals("", changes[1].note)
        assertEquals(45, changes[1].minutes)
        val gym = dayChanges(listOf(lesson("14:10", "14:55", "Sport", status = "entfällt", comment = "Halle B gesperrt")))
        assertEquals("Halle B gesperrt", gym.single().note)
    }

    @Test fun averagesAlwaysHaveTwoDecimals() {
        assertEquals("4,50", fixedMark(4.5))
        assertEquals("4,63", fixedMark(4.625))
        assertEquals("5,00", fixedMark(5.0))
        assertEquals("3,8", fixedMark(3.75, 1))
        assertEquals("–", fixedMark(null))
        assertEquals("–", fixedMark(Double.NaN))
    }

    @Test fun editAgoSteps() {
        val zone = ZoneId.of("Europe/Zurich")
        val now = ZonedDateTime.of(2026, 12, 15, 9, 38, 0, 0, zone)
        fun ago(at: ZonedDateTime) = editAgo(at.toInstant().toEpochMilli(), now.toInstant().toEpochMilli(), zone)
        assertEquals(EditAgoKind.JustNow, ago(now.minusSeconds(20)).kind)
        assertEquals(EditAgo(EditAgoKind.Minutes, 12, now.minusMinutes(12)), ago(now.minusMinutes(12)))
        assertEquals(EditAgoKind.Hours, ago(now.minusHours(1)).kind)
        assertEquals(EditAgoKind.TodayAt, ago(now.withHour(1)).kind)
        assertEquals(EditAgoKind.Yesterday, ago(now.minusDays(1)).kind)
        assertEquals(EditAgoKind.Weekday, ago(now.minusDays(2)).kind)
        assertEquals(EditAgoKind.Date, ago(now.minusDays(9)).kind)
    }

    @Test fun editAgoUsesElapsedTimeAcrossMidnight() {
        val zone = ZoneId.of("Europe/Zurich")
        fun ago(at: ZonedDateTime, now: ZonedDateTime) = editAgo(at.toInstant().toEpochMilli(), now.toInstant().toEpochMilli(), zone)
        val late = ZonedDateTime.of(2026, 12, 14, 23, 30, 0, 0, zone)
        // 23:30 -> 00:45 is 75 minutes ago, not "yesterday".
        assertEquals(EditAgo(EditAgoKind.Hours, 1, late), ago(late, late.plusMinutes(75)))
        assertEquals(EditAgoKind.Minutes, ago(late, late.plusMinutes(20)).kind)
        assertEquals(EditAgoKind.Hours, ago(late, late.plusMinutes(5 * 60 + 59)).kind)
        // Past the hours window the calendar day decides again.
        assertEquals(EditAgoKind.Yesterday, ago(late, late.plusHours(6)).kind)
        assertEquals(EditAgoKind.Yesterday, ago(late, late.plusHours(14)).kind)
        assertEquals(EditAgoKind.TodayAt, ago(late.withHour(8), late.withHour(16)).kind)
        assertEquals(EditAgoKind.Weekday, ago(late, late.plusDays(2).withHour(10)).kind)
    }

    @Test fun hiddenLessonsChangeTheLunchBreak() {
        val zone = ZoneId.of("Europe/Zurich")
        fun ev(slot: String, end: String) = AgendaEvent("h-$slot", "${day}T$slot:00", "${day}T$end:00", "Fach $slot", "", "", listOf("R. Weber"), "c-$slot", "Fach $slot", "", "0_stp", "", "Fach $slot")
        val a = ev("08:00", "10:00"); val b = ev("10:05", "12:30"); val c = ev("13:30", "15:00")
        val snapshot = ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot(events = listOf(a, b, c))
        fun breakWith(hidden: List<ch.fasrv.fanotes.schulnetz.HiddenLesson>) =
            lunchBreakOf(agendaForDay(day, snapshot, emptyCalendar(), emptyList(), hidden, zone))
        val shown = breakWith(emptyList())
        val hideB = listOf(ch.fasrv.fanotes.schulnetz.HiddenLesson("x", "once", b.id, day.toString(), "", 0, ""))
        val hiddenBreak = breakWith(hideB)
        assertEquals(12 * 60 + 30, shown?.start)
        assertEquals(10 * 60, hiddenBreak?.start)
        assertTrue(shown != hiddenBreak)
    }

    @Test fun mensaGlancePicksMainVegiAndCountsTheRest() {
        val meat = MensaMenu("Älplermagronen", "Mit Apfelmus", "Fleisch", 11.5, 8.5)
        val vegi = MensaMenu("Linsen-Dal", "Basmatireis", "Vegi", 11.0, 8.0)
        val salad = MensaMenu("Salatteller", "Saisonsalat", "Salat", 10.5, 7.5)
        assertEquals(MensaGlance(meat, vegi, 1), mensaGlance(listOf(meat, vegi, salad)))
        // The main dish is vegetarian: no separate vegi line.
        assertEquals(MensaGlance(vegi, null, 2), mensaGlance(listOf(vegi, meat, salad)))
        // A salad is never the main dish when there is another one.
        assertEquals(MensaGlance(meat, null, 1), mensaGlance(listOf(salad, meat)))
        assertNull(mensaGlance(emptyList()))
    }

    @Test fun mensaDishTextShowsTheWholeVegiDish() {
        val main = MensaMenu("Spaghetti Bolognese", "mit Parmesan", "Daily", 11.5, 8.5)
        // A lower-case description continues the name, a capitalised one follows after a comma; nothing is cut.
        assertEquals("Hörnligratin mit Wintergemüse und Käsesauce", mensaDishText(MensaMenu("Hörnligratin", "mit Wintergemüse und Käsesauce", "Vegi", 11.5, 8.5), main))
        assertEquals("Ungarisches Kartoffelgulasch, Griechischer Joghurt und Menüsalat", mensaDishText(MensaMenu("Ungarisches Kartoffelgulasch", "Griechischer Joghurt und Menüsalat", "Vegi", 11.5, 8.5), main))
        assertEquals("als Vegivariante", mensaDishText(MensaMenu("als Vegivariante", "", "Vegi", null, null), main))
        // A different student price is shown, so the tile never hides it.
        assertEquals("Linsen-Dal, Basmatireis · ${ch.fasrv.fanotes.schulnetz.mensaPrice(7.5)}", mensaDishText(MensaMenu("Linsen-Dal", "Basmatireis", "Vegi", 10.0, 7.5), main))
        assertEquals("Linsen-Dal, Basmatireis", mensaDishText(MensaMenu("Linsen-Dal", "Basmatireis", "Vegi", 10.0, 7.5)))
    }

    @Test fun weakestCourseNeedsFourAndAHalf() {
        fun m(mark: Double, w: Double) = ch.fasrv.fanotes.schulnetz.WeightedMark(mark, w)
        fun course(id: String, label: String, marks: List<ch.fasrv.fanotes.schulnetz.WeightedMark>): ch.fasrv.fanotes.schulnetz.CourseSummary {
            val avg = ch.fasrv.fanotes.schulnetz.weightedAverage(marks)
            return ch.fasrv.fanotes.schulnetz.CourseSummary(id, label, avg, avg?.let { ch.fasrv.fanotes.schulnetz.roundToHalf(it) }, 0.0, true, 1.0, marks)
        }
        val math = course("c-Ma", "Mathematik", listOf(m(4.0, 1.0), m(3.0, 1.0), m(3.75, 2.0), m(3.5, 0.5)))
        val german = course("c-D", "Deutsch", listOf(m(4.5, 1.0)))
        val sport = course("c-Sp", "Sport", listOf(m(3.0, 1.0)))
        val outlook = weakestCourse(listOf(german, math, sport))!!
        assertEquals("c-Ma", outlook.course.courseId)
        assertEquals(4.5, outlook.needed!!, 1e-9)
        assertEquals("3,77", fixedMark(outlook.after))
        assertTrue(outlook.achievable)
        assertEquals(listOf("c-Ma"), belowFour(listOf(german, math, sport)).map { it.courseId })
        assertNull(weakestCourse(listOf(german, sport)))
    }
}
