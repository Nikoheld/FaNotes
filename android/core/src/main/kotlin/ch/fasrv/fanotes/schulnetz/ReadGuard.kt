package ch.fasrv.fanotes.schulnetz

import java.net.URI

/** A log token: screen names, callers, and exception classes. Never free text. */
fun safeLogToken(raw: String): String {
    val cleaned = raw.lowercase().replace(Regex("[^a-z0-9_.:/+-]"), "").take(48)
    return cleaned.ifBlank { "unknown" }
}

/** Page identity for a log line. Query values stay out. */
fun pageToken(url: String): String {
    val page = Regex("""pageid=(\d+)""").find(url)?.groupValues?.get(1)
    if (page != null) return "pageid=$page"
    val path = runCatching { URI(url).path }.getOrNull()?.substringAfterLast('/').orEmpty().lowercase()
    return when {
        path.contains("scheduler_processor") -> "scheduler"
        path.endsWith(".ics") -> "ical"
        path.isBlank() -> "page"
        else -> "path"
    }
}

/** Secrets, raw markup, and full URLs are removed before a line is stored or shared. */
fun redactDiagnostic(value: String): String {
    var text = redactSchulnetzSecrets(value)
    text = Regex("""https?://[^\s"'<>]+""").replace(text) { pageToken(it.value) }
    text = text.replace(Regex("""<[^>\n]{0,300}>"""), " ")
    return text.replace(Regex("""[ \t]{2,}"""), " ").trim().take(600)
}

fun safeFrame(frame: String): String {
    val match = Regex("""[A-Za-z0-9_$.]+\.[A-Za-z0-9_$<>]+:\d+""").find(frame) ?: return "frame"
    return match.value.take(120)
}

fun formatCrashRecord(
    at: String,
    version: String,
    versionCode: Int,
    thread: String,
    exceptionClass: String,
    frames: List<String>,
    context: String,
): String {
    val stack = frames.take(24).joinToString(" | ") { safeFrame(it) }.ifBlank { "none" }
    return "CRASH at=${safeLogToken(at)} version=${safeLogToken(version)} versionCode=$versionCode thread=${safeLogToken(thread)} exception=${safeLogToken(exceptionClass)} ${redactDiagnostic(context)} frames=$stack"
}

/** Keep a logcat line only when it is this app and an AndroidRuntime, FATAL, or ANR record. */
fun logcatLineKept(line: String): Boolean {
    val app = line.contains("ch.fasrv.kantiplus") || line.contains("ch.fasrv.fanotes")
    if (!app) return false
    val lower = line.lowercase()
    return lower.contains("androidruntime") || lower.contains("fatal") || lower.contains("anr")
}

fun redactLogcatExcerpt(raw: String): String {
    if (raw.isBlank()) return ""
    return raw.lineSequence()
        .map { it.trim() }
        .filter { it.isNotEmpty() && logcatLineKept(it) }
        .take(12)
        .joinToString(" | ") { line ->
            val app = if (line.contains("ch.fasrv.kantiplus")) "ch.fasrv.kantiplus" else "ch.fasrv.fanotes"
            val kind = if (line.contains("anr", ignoreCase = true)) "anr" else "fatal"
            "$kind process=$app" // Arbitrary logcat messages may contain names or note content.
        }
        .take(1800)
}

fun exitUnclean(token: String): Boolean = token in setOf(
    "anr",
    "crash",
    "crash-native",
    "low-memory",
    "excessive-resource",
    "signaled",
)

/** How long a page schulNetz refused (loginto mode 1/6) is left out of the reads. Same as the server. */
const val FORBIDDEN_PAGE_MS = 24L * 60 * 60 * 1000

/**
 * The start page (a sign-in lands on it) and the grades page carry the grade promise, so one refusal never leaves
 * them out: it only drops the session. Refused again on the fresh one, they pause for an hour. Same as the server.
 */
val GRADE_PAGES = setOf("1", "21311")
const val GRADE_PAGE_PAUSE_MS = 60L * 60 * 1000
const val GRADE_PAGE_REFUSALS = 2

private fun forbiddenPauseMs(page: String): Long = if (page in GRADE_PAGES) GRADE_PAGE_PAUSE_MS else FORBIDDEN_PAGE_MS

/**
 * The refused pages still left out at [now], from their stored text (`pageid:epochMillis` joined by commas).
 * Anything malformed, expired or from the future is dropped.
 */
fun forbiddenPagesKept(stored: String, now: Long): Map<String, Long> =
    stored.split(',').mapNotNull { part ->
        val page = part.substringBefore(':').trim()
        val at = part.substringAfter(':', "").trim().toLongOrNull() ?: return@mapNotNull null
        if (!page.matches(Regex("""\d{1,6}""")) || now - at >= forbiddenPauseMs(page) || at > now + 60_000) null else page to at
    }.toMap()

fun forbiddenPagesText(pages: Map<String, Long>): String = pages.entries.joinToString(",") { "${it.key}:${it.value}" }

/** Refusals in a row per grade page (`pageid:count` joined by commas), without the pages a read opened ([pagesRead]). */
fun pageRefusalsKept(stored: String, pagesRead: Set<String> = emptySet()): Map<String, Int> =
    stored.split(',').mapNotNull { part ->
        val page = part.substringBefore(':').trim()
        val count = part.substringAfter(':', "").trim().toIntOrNull() ?: return@mapNotNull null
        if (page !in GRADE_PAGES || count <= 0 || page in pagesRead) null else page to count
    }.toMap()

fun pageRefusalsText(counts: Map<String, Int>): String = counts.entries.joinToString(",") { "${it.key}:${it.value}" }

/** What is stored after a refusal: the pages left out, the refusals in a row, and how long this page pauses (0: not). */
data class PageRefusal(val forbidden: Map<String, Long>, val counts: Map<String, Int>, val pauseMs: Long)

/**
 * schulNetz refused [page]. A grade page is left out from its second refusal in a row on, and again after each pause
 * that ends with another one; every other page at once. Server mirror: pageRefused (schulnetz-logic.mjs).
 */
fun pageRefused(forbidden: String, refusals: String, page: String, now: Long): PageRefusal {
    val kept = forbiddenPagesKept(forbidden, now)
    val counts = pageRefusalsKept(refusals)
    if (!page.matches(Regex("""\d{1,6}"""))) return PageRefusal(kept, counts, 0)
    if (page !in GRADE_PAGES) return PageRefusal(kept + (page to now), counts, FORBIDDEN_PAGE_MS)
    val count = minOf(99, (counts[page] ?: 0) + 1)
    if (count < GRADE_PAGE_REFUSALS) return PageRefusal(kept, counts + (page to count), 0)
    return PageRefusal(kept + (page to now), counts + (page to count), GRADE_PAGE_PAUSE_MS)
}

/** Headers are never subjects, even when a permissive fallback found numeric cells below them. */
fun placeholderCourse(value: String): Boolean {
    val words = value.lowercase().trim().split(Regex("[^a-zäöü]+" )).filter { it.isNotBlank() }
    return words.isEmpty() || words.all { it in setOf("fach", "kurs", "course", "subject") }
}

private val GRADE_READ_FAILURE = Regex("inaktivit|ip.adresse|neu anmelden|anmeldung|login|not(en|es):.*(nicht lesbar|failed)", RegexOption.IGNORE_CASE)
fun SchulnetzSnapshot.trustedGradeRead(): Boolean = gradesReadComplete && readErrors.none { GRADE_READ_FAILURE.containsMatchIn(it) }

fun keepGradeRead(previous: List<SchoolGrade>, next: List<SchoolGrade>, complete: Boolean): List<SchoolGrade> =
    if (!complete || next.isEmpty() || next.any { placeholderCourse(it.courseLabel) }) previous else next

/**
 * A blocked start page or a failed timetable read must not replace the stored plan.
 * [blocked] is an IP rejection, inactivity page, login wall, or empty start page.
 * [timetableFailed] is a timeout, cancellation, or parser failure for the timetable.
 */
fun keepStoredRead(
    previous: SchulnetzSnapshot?,
    next: SchulnetzSnapshot,
    blocked: Boolean,
    timetableFailed: Boolean,
    okPages: Int = 1,
    gradesComplete: Boolean = true,
): SchulnetzSnapshot {
    val trustedGrades = !blocked && okPages > 0 && gradesComplete
    val grades = keepGradeRead(previous?.grades.orEmpty(), next.grades, trustedGrades)
    // The stars are part of the grades page: replaced only when the grades are (same rule), else the stored list stays.
    val unreleased = if (trustedGrades && next.unreleasedGrades != null) next.unreleasedGrades else previous?.unreleasedGrades
    val guarded = (if (previous != null) keepAbsenceRead(previous, next) else next).copy(grades = grades, gradesReadComplete = trustedGrades, unreleasedGrades = unreleased)
    val prior = previous ?: return guarded
    val teachers = newerTeacherAbsences(next.teacherAbsences, prior.teacherAbsences)
    if (!blocked && okPages > 0 && !timetableFailed) return guarded.copy(teacherAbsences = teachers)
    var events = next.events
    var exams = next.exams
    var messages = next.messages
    var absences = guarded.absences
    var startMessages = next.startMessages
    var konto = next.konto
    var kontoSaldo = next.kontoSaldo
    var weekFetched = next.weekFetched
    var weekRead = next.weekRead
    var weekSpanStart = next.weekSpanStart
    var weekSpanEnd = next.weekSpanEnd
    if (blocked || okPages == 0) {
        if (exams.isEmpty()) exams = prior.exams
        if (messages.isEmpty()) messages = prior.messages
        if (absences.isEmpty()) absences = prior.absences
        if (startMessages.isEmpty()) startMessages = prior.startMessages
        if (konto.isEmpty()) konto = prior.konto
        if (kontoSaldo.isBlank()) kontoSaldo = prior.kontoSaldo
        if (events.isEmpty()) events = prior.events
        else if (events.none { it.isLesson() }) events = prior.events.filter { it.isLesson() } + events
        if (weekFetched.isEmpty()) weekFetched = prior.weekFetched
        if (weekRead.isEmpty()) weekRead = prior.weekRead
        if (weekSpanStart.isBlank()) weekSpanStart = prior.weekSpanStart
        if (weekSpanEnd.isBlank()) weekSpanEnd = prior.weekSpanEnd
    }
    if (timetableFailed) {
        val lessons = prior.events.filter { it.isLesson() }
        val carried = events.filter { !it.isLesson() }.ifEmpty { prior.events.filter { !it.isLesson() } }
        events = lessons + carried
        if (exams.isEmpty()) exams = prior.exams
        weekFetched = prior.weekFetched
        weekRead = prior.weekRead
        if (weekSpanStart.isBlank()) weekSpanStart = prior.weekSpanStart
        if (weekSpanEnd.isBlank()) weekSpanEnd = prior.weekSpanEnd
    }
    return guarded.copy(
        grades = grades,
        examWeekFetched = if (blocked || okPages == 0 || timetableFailed) prior.examWeekFetched else next.examWeekFetched,
        events = events,
        exams = exams,
        messages = messages,
        absences = absences,
        startMessages = startMessages,
        teacherAbsences = teachers,
        konto = konto,
        kontoSaldo = kontoSaldo,
        weekFetched = weekFetched,
        weekRead = weekRead,
        weekSpanStart = weekSpanStart,
        weekSpanEnd = weekSpanEnd,
        // A read that did not see the timetable page says nothing about hidden Agenda types.
        hiddenTypes = if (blocked || okPages == 0 || timetableFailed) prior.hiddenTypes else next.hiddenTypes,
        // Appointments that came from a read that did not see the timetable carry no stamp of their own.
        termineFetchedAt = if (blocked || okPages == 0 || timetableFailed) prior.termineFetchedAt else next.termineFetchedAt,
    )
}
