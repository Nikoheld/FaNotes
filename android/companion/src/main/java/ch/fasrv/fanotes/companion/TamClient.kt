package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.net.httpsOnly
import ch.fasrv.fanotes.schulnetz.AgendaEvent
import ch.fasrv.fanotes.schulnetz.GRADE_PARSER_VERSION
import ch.fasrv.fanotes.schulnetz.SchoolGrade
import ch.fasrv.fanotes.schulnetz.SchulnetzSnapshot
import ch.fasrv.fanotes.schulnetz.TamAnswer
import ch.fasrv.fanotes.schulnetz.TamCookieInterceptor
import ch.fasrv.fanotes.schulnetz.TamCookieStore
import ch.fasrv.fanotes.schulnetz.TamCourse
import ch.fasrv.fanotes.schulnetz.TamSetup
import ch.fasrv.fanotes.schulnetz.TamWeekKind
import ch.fasrv.fanotes.schulnetz.eventDayKey
import ch.fasrv.fanotes.schulnetz.isExamLike
import ch.fasrv.fanotes.schulnetz.isLesson
import ch.fasrv.fanotes.schulnetz.mergeTamHolidays
import ch.fasrv.fanotes.schulnetz.overlayDated
import ch.fasrv.fanotes.schulnetz.overlayLessons
import ch.fasrv.fanotes.schulnetz.parseIcs
import ch.fasrv.fanotes.schulnetz.parseTamAbsences
import ch.fasrv.fanotes.schulnetz.parseTamAppointments
import ch.fasrv.fanotes.schulnetz.parseTamCourses
import ch.fasrv.fanotes.schulnetz.parseTamCurrentPeriod
import ch.fasrv.fanotes.schulnetz.parseTamGrades
import ch.fasrv.fanotes.schulnetz.parseTamSetupPage
import ch.fasrv.fanotes.schulnetz.parseTamTimetable
import ch.fasrv.fanotes.schulnetz.tamAjaxAnswer
import ch.fasrv.fanotes.schulnetz.tamCourseKey
import ch.fasrv.fanotes.schulnetz.tamCoursesForm
import ch.fasrv.fanotes.schulnetz.tamGradesForm
import ch.fasrv.fanotes.schulnetz.tamPageAnswer
import ch.fasrv.fanotes.schulnetz.tamReadAllowed
import ch.fasrv.fanotes.schulnetz.tamSetupDue
import ch.fasrv.fanotes.schulnetz.tamSlug
import ch.fasrv.fanotes.schulnetz.tamStale
import ch.fasrv.fanotes.schulnetz.tamTimetableForm
import ch.fasrv.fanotes.schulnetz.tamWeekMonday
import ch.fasrv.fanotes.schulnetz.tamWeeks
import ch.fasrv.fanotes.schulnetz.weekMondayKey
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.util.concurrent.TimeUnit

data class TamRequest(val method: String, val url: String, val form: List<Pair<String, String>> = emptyList(), val headers: Map<String, String> = emptyMap())
data class TamResponse(val status: Int, val body: String, val finalUrl: String = "")

/** One exchange with the TAM intranet. The client checks every request against the read allow-list first. */
fun interface TamTransport {
    fun exchange(request: TamRequest): TamResponse
}

enum class TamProblem { NONE, SIGNED_OUT, FAILED }

/** A verdict that ends the read at once; everything stored stays. */
private class TamStop(val problem: TamProblem, val text: String) : RuntimeException(null, null, false, false)

/**
 * A read of one TAM connection, one request after the other: the set-up page when it is stale, grades
 * first (so a notice comes early), then timetable weeks, absences and school appointments. [light] reads
 * only what is due soon; a full read refreshes everything that is due. Whatever cannot be read keeps what the
 * previous snapshot had, and a signed-out answer ends the read and keeps everything.
 */
class TamClient(private val transport: TamTransport, private val pace: () -> Unit = {}) {
    /** [periodChanged]: the current semester differs from the stored one; the old semester's grades are not carried over. */
    data class Read(val snapshot: SchulnetzSnapshot, val problem: TamProblem, val setup: TamSetup?, val periodChanged: Boolean = false)

    fun fetch(
        root: String,
        previous: SchulnetzSnapshot?,
        stored: TamSetup?,
        icsUrl: String?,
        today: LocalDate,
        now: Instant,
        light: Boolean,
        trace: (String) -> Unit = {},
    ): Read {
        val school = tamSlug(root)
        val nowIso = now.toString()
        var setup = stored?.takeIf { it.school == school }
        var before = previous ?: SchulnetzSnapshot()
        var requests = 0
        var answered = 0
        fun call(method: String, url: String, form: List<Pair<String, String>> = emptyList()): TamResponse? {
            if (!tamReadAllowed(method, url, root)) {
                trace("tam blocked method=$method")
                return null
            }
            val headers = if (method == "POST") mapOf("X-Requested-With" to "XMLHttpRequest", "Accept" to "application/json, text/javascript, */*; q=0.01", "Referer" to "$root/default/calendar/index") else emptyMap()
            if (requests > 0) pace()
            requests += 1
            return runCatching { transport.exchange(TamRequest(method, url, form, headers)) }
                .onFailure { trace("tam failed error=${it.javaClass.simpleName}${tamErrorHint(it)}") }
                .getOrNull()
        }
        /** The body of an ajax answer; null when the read failed. A signed-out answer ends the whole read. */
        fun ajax(url: String, form: List<Pair<String, String>>, method: String = "POST"): String? {
            val answer = call(method, url, form) ?: return null
            return when (tamAjaxAnswer(answer.status, answer.body)) {
                TamAnswer.OK -> answer.body.also { answered += 1 }
                TamAnswer.SIGNED_OUT -> throw TamStop(TamProblem.SIGNED_OUT, "Bei TAM neu anmelden")
                TamAnswer.FAILED -> null
            }
        }
        /** The HTML of a page; null when the read failed. */
        fun page(url: String): String? {
            val answer = call("GET", url) ?: return null
            return when (tamPageAnswer(answer.status, answer.finalUrl.ifBlank { url }, answer.body, root)) {
                TamAnswer.OK -> answer.body.also { answered += 1 }
                TamAnswer.SIGNED_OUT -> throw TamStop(TamProblem.SIGNED_OUT, "Bei TAM neu anmelden")
                TamAnswer.FAILED -> null
            }
        }
        var periodChanged = false
        try {
            if (tamSetupDue(setup, school, now, today)) {
                val html = page("$root/default/calendar/index") ?: throw TamStop(TamProblem.FAILED, "TAM: nicht erreichbar")
                val info = parseTamSetupPage(html) ?: throw TamStop(TamProblem.FAILED, "TAM: Person nicht gefunden")
                // The session belongs to one school: another school's page means ours is gone.
                if (info.school.isNotBlank() && info.school != school) throw TamStop(TamProblem.SIGNED_OUT, "Bei TAM neu anmelden")
                val periodId = info.periodId.ifBlank { setup?.periodId.orEmpty() }
                periodChanged = setup != null && setup.periodId.isNotBlank() && periodId.isNotBlank() && periodId != setup.periodId
                val old = setup?.takeIf { it.personId == info.personId }
                setup = (old ?: TamSetup(school, info.personId)).copy(
                    periods = info.periods, periodId = periodId, workWeekEnd = info.workWeekEnd, readAt = nowIso,
                )
                trace("tam setup periods=${info.periods.size} workWeekEnd=${info.workWeekEnd}")
            }
            var current = setup ?: throw TamStop(TamProblem.FAILED, "TAM: Person nicht gefunden")
            // A new semester starts clean: the old one's grades are not this one's.
            if (periodChanged) before = before.copy(grades = emptyList(), gradeHistory = emptyList())

            // 1. Grades.
            val errors = mutableListOf<String>()
            var periodId = current.periodId
            if (periodId.isBlank()) {
                periodId = ajax("$root/gradebook/ajax-get-periods", emptyList(), "GET")?.let(::parseTamCurrentPeriod).orEmpty()
                if (periodId.isNotBlank()) current = current.copy(periodId = periodId)
            }
            var grades = before.grades
            var gradesComplete = before.gradesReadComplete
            if (periodId.isBlank()) {
                errors += "TAM: Noten nicht lesbar"
                gradesComplete = false
            } else {
                var courses = current.courses
                val coursesDue = !light || tamStale(current.coursesAt, now, Duration.ofHours(24)) || current.coursesPeriod != periodId
                var coursesKnown = !coursesDue
                if (coursesDue) {
                    val list = ajax("$root/gradebook/ajax-get-courses-for-period", tamCoursesForm(periodId))?.let(::parseTamCourses)
                    if (list != null) {
                        courses = list
                        coursesKnown = true
                        current = current.copy(courses = list, coursesAt = nowIso, coursesPeriod = periodId)
                    } else {
                        // Keep the cached list of this period, if there is one.
                        coursesKnown = current.coursesPeriod == periodId
                    }
                }
                if (!coursesKnown) {
                    errors += "TAM: Noten nicht lesbar"
                    gradesComplete = false
                } else {
                    val result = mutableListOf<SchoolGrade>()
                    var ok = 0
                    var failed = 0
                    for (course in courses) {
                        val rows = ajax("$root/gradebook/ajax-list-get-grades", tamGradesForm(current.personId, course.id, periodId))
                            ?.let { parseTamGrades(it, school, course) }
                        if (rows != null) {
                            ok += 1
                            result += rows
                        } else {
                            failed += 1
                            // A course that did not answer keeps its stored grades.
                            val key = tamCourseKey(school, course.id)
                            result += before.grades.filter { it.courseId == key }
                        }
                    }
                    trace("tam grades courses=${courses.size} ok=$ok failed=$failed rows=${result.size}")
                    gradesComplete = courses.isEmpty() || ok >= 1
                    if (gradesComplete) grades = result else errors += "TAM: Noten nicht lesbar"
                }
            }

            // 2. Timetable weeks.
            val weeks = tamWeeks(current, before.weekFetched, today, now, light)
            val newLessons = mutableListOf<AgendaEvent>()
            val newExams = mutableListOf<AgendaEvent>()
            val newEvents = mutableListOf<AgendaEvent>()
            val holidayRows = mutableListOf<ch.fasrv.fanotes.schulnetz.TamHoliday>()
            val readWeeks = mutableSetOf<String>()
            val answeredWeeks = mutableSetOf<String>()
            for (monday in weeks) {
                val key = monday.toString()
                val body = ajax("$root/timetable/ajax-get-timetable", tamTimetableForm(current.personId, monday, current.workWeekEnd))
                val read = body?.let { parseTamTimetable(it, school) }
                trace("tam week kind=${read?.kind?.name?.lowercase() ?: "failed"} lessons=${read?.week?.lessons?.size ?: -1}")
                when (read?.kind) {
                    TamWeekKind.OK -> {
                        val week = read.week ?: continue
                        newLessons += week.lessons.filter { weekMondayKey(it.start) == key }
                        newExams += week.exams.filter { weekMondayKey(it.start) == key }
                        newEvents += week.events.filter { weekMondayKey(it.start) == key }
                        holidayRows += week.holidays.filter { tamWeekMonday(LocalDate.parse(it.date)).toString() == key }
                        readWeeks += key
                        answeredWeeks += key
                    }
                    TamWeekKind.NOT_OFFERED -> answeredWeeks += key
                    else -> Unit
                }
            }
            if (weeks.isNotEmpty() && readWeeks.isEmpty()) errors += "TAM: Stundenplan nicht lesbar"

            // 3. Absences, with the lessons known so far.
            var absences = before.absences
            var absencesAt = current.absencesAt
            if (!light || tamStale(current.absencesAt, now, Duration.ofHours(3))) {
                val html = page("$root/default/list/index/list/102")
                val rows = html?.let { parseTamAbsences(it, school, newLessons + before.events) }
                trace("tam absences rows=${rows?.size ?: -1}")
                if (rows != null) {
                    absences = rows
                    absencesAt = nowIso
                } else {
                    errors += "TAM: Absenzen nicht lesbar"
                }
            }

            // 4. School appointments, once a day on a full read.
            var appointments: List<AgendaEvent>? = null
            var appointmentsAt = current.appointmentsAt
            if (!light && tamStale(current.appointmentsAt, now, Duration.ofHours(24))) {
                val html = page("$root/index/all-appointments")
                appointments = html?.let { parseTamAppointments(it, school) }
                trace("tam appointments rows=${appointments?.size ?: -1}")
                if (appointments != null) appointmentsAt = nowIso
            }

            // The calendar export the user added, as before.
            var calendar: List<AgendaEvent>? = null
            if (!icsUrl.isNullOrBlank() && (!light || tamStale(before.icalFetchedAt, now, Duration.ofHours(3)))) {
                val body = call("GET", icsUrl)?.takeIf { it.status in 200..299 && it.body.contains("BEGIN:VCALENDAR") }?.body
                calendar = body?.let(::parseIcs)?.map { event -> event.copy(id = "tam-cal-${event.id}", eventType = if (event.isExamLike()) "exam" else "event") }
                trace("tam calendar rows=${calendar?.size ?: -1}")
            }

            if (requests > 0 && answered == 0) throw TamStop(TamProblem.FAILED, "TAM: nicht erreichbar")

            // Assemble.
            var events = overlayLessons(before.events, newLessons, readWeeks)
            events = events.filterNot { isTimetableEvent(it, school) && weekMondayKey(it.start) in readWeeks } + newEvents
            if (appointments != null) events = events.filterNot { isAppointment(it, school) && !keepPastAppointment(it, today) } + appointments
            if (calendar != null) {
                val known = events.filterNot { it.id.startsWith("tam-cal-") }.mapTo(HashSet()) { dayTitle(it) }
                events = events.filterNot { it.id.startsWith("tam-cal-") } + calendar.filter { dayTitle(it) !in known }
            }
            val period = current.period
            val span = period?.start?.takeIf { it.isNotBlank() }
            val snapshot = before.copy(
                revision = before.revision + 1,
                fetchedAt = nowIso,
                grades = grades,
                gradesReadComplete = gradesComplete,
                gradeParser = GRADE_PARSER_VERSION,
                events = events,
                exams = overlayDated(before.exams, newExams, readWeeks),
                absences = absences,
                vacations = mergeTamHolidays(before.vacations, readWeeks, holidayRows, school),
                weekFetched = before.weekFetched + answeredWeeks.associateWith { nowIso },
                weekRead = before.weekRead + readWeeks.associateWith { nowIso },
                examWeekFetched = before.examWeekFetched + readWeeks.associateWith { nowIso },
                weekSpanStart = listOf(before.weekSpanStart, span.orEmpty()).filter { it.isNotBlank() }.minOrNull().orEmpty(),
                weekSpanEnd = period?.end?.takeIf { it.isNotBlank() } ?: before.weekSpanEnd,
                termineFetchedAt = if (appointments != null) nowIso else before.termineFetchedAt,
                icalFetchedAt = if (calendar != null) nowIso else before.icalFetchedAt,
                readErrors = errors,
            )
            trace("tam read light=$light requests=$requests weeks=${readWeeks.size}/${weeks.size} lessons=${events.count { it.isLesson() }} absences=${absences.size} grades=${grades.size}")
            return Read(snapshot, TamProblem.NONE, current.copy(absencesAt = absencesAt, appointmentsAt = appointmentsAt), periodChanged)
        } catch (stop: TamStop) {
            trace("tam stopped problem=${stop.problem.name.lowercase()} requests=$requests")
            // Everything stored stays; the set-up is kept as it was.
            return Read(before.copy(readErrors = listOf(stop.text)), stop.problem, setup ?: stored, periodChanged = false)
        }
    }

    private fun isAppointment(event: AgendaEvent, school: String) = event.id.startsWith("tam-$school-termin-")

    private fun isTimetableEvent(event: AgendaEvent, school: String) =
        !event.isLesson() && !event.isExamLike() && event.id.startsWith("tam-$school-") && !event.id.contains("-termin-")

    /** Past appointments stay for a while; the list shows only what is ahead. */
    private fun keepPastAppointment(event: AgendaEvent, today: LocalDate): Boolean {
        val day = runCatching { LocalDate.parse(eventDayKey(event.start)) }.getOrNull() ?: return false
        return day.isBefore(today) && !day.isBefore(today.minusDays(60))
    }

    private fun dayTitle(event: AgendaEvent) = eventDayKey(event.start) + "|" + event.text.trim().lowercase()

    companion object {
        /** One client for every read, so connections are reused. */
        private val http: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(15, TimeUnit.SECONDS)
                .readTimeout(25, TimeUnit.SECONDS)
                .followRedirects(true)
                .httpsOnly()
                .addNetworkInterceptor(TamCookieInterceptor())
                .build()
        }

        internal fun sharedHttp(): OkHttpClient = http
    }
}

/** OkHttp with the connection's own cookie jar (its WebView profile); the cookies of every hop go back into it. */
/** A short reason for the log when it is plain words (never an address, an id or a value). */
internal fun tamErrorHint(error: Throwable): String {
    val text = error.message.orEmpty().trim().take(80)
    return if (text.isNotEmpty() && Regex("""[A-Za-z ,.'-]+""").matches(text)) " reason=${text.replace(' ', '_')}" else ""
}

class OkHttpTamTransport(private val slot: String) : TamTransport {
    private val store = object : TamCookieStore {
        private val cookies get() = SchoolCookies.manager(slot)
        override fun get(url: String): String? = cookies.getCookie(url)
        override fun set(url: String, setCookieLine: String) = cookies.setCookie(url, setCookieLine)
        override fun flush() = cookies.flush()
    }

    override fun exchange(request: TamRequest): TamResponse {
        val builder = Request.Builder().url(request.url).header("User-Agent", ch.fasrv.fanotes.schulnetz.SCHULNETZ_USER_AGENT)
            .tag(TamCookieStore::class.java, store)
        request.headers.forEach { (name, value) -> builder.header(name, value) }
        if (request.method == "POST") {
            val form = FormBody.Builder().apply { request.form.forEach { (name, value) -> add(name, value) } }.build()
            builder.post(form)
        } else {
            builder.get()
        }
        TamClient.sharedHttp().newCall(builder.build()).execute().use { response ->
            return TamResponse(response.code, response.body?.string().orEmpty(), response.request.url.toString())
        }
    }
}
