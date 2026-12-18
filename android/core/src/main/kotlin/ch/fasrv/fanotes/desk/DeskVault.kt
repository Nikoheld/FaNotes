package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.sync.jsStringify
import java.time.DateTimeException
import java.time.LocalDate
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import java.util.UUID

/** Homework note shared with the desktop client (`Hausaufgaben.md`). */
const val HOMEWORK_NOTE_PATH = "Hausaufgaben.md"

/** What [ch.fasrv.fanotes.vault.readManagedNoteText] gives for an archive it cannot read; both loaders refuse it. */
const val UNREADABLE_MANAGED_NOTE_TEXT = "<!-- fanotes-unreadable-archive -->"
private const val HOMEWORK_START = "<!-- fanotes-homework-v1"
private const val MARKER_END = "-->"

data class HomeworkTask(
    val id: String,
    val title: String,
    val notes: String = "",
    val subject: String = "",
    val dueDate: String? = null,
    val dueTime: String? = null,
    val done: Boolean = false,
    val kind: String = "homework",
    val priority: String = "normal",
    val createdAt: String = "",
    val updatedAt: String = "",
    /** The lesson this task belongs to (desktop contract), null when absent or malformed. */
    val lesson: HomeworkLesson? = null,
    /**
     * Fields this app does not know (a newer desktop wrote them), key to canonical JSON text, written back after
     * the known ones so an edit, completion or sync here never drops them. A malformed `lesson` is kept here too.
     */
    val extra: Map<String, String> = emptyMap(),
)

/** `lesson` of a task: [subject], [start] (`YYYY-MM-DDTHH:mm`, Europe/Zurich wall time) and an opaque optional [key]. */
data class HomeworkLesson(val subject: String, val start: String, val key: String? = null)

private val HOMEWORK_KNOWN_FIELDS = setOf(
    "id", "title", "notes", "subject", "dueDate", "dueTime", "done", "kind", "priority", "createdAt", "updatedAt",
)
private val LESSON_START = Regex("""\d{4}-\d{2}-\d{2}T\d{2}:\d{2}""")

/** Null for anything that is not an object with a string subject, a valid start and an optional string key. Never throws. */
internal fun homeworkLessonFromJson(value: JsonValue?): HomeworkLesson? {
    val obj = value as? JsonValue.Obj ?: return null
    val subject = obj.string("subject")?.takeIf { it.isNotBlank() && it.length <= 80 } ?: return null
    val start = obj.string("start")?.takeIf { LESSON_START.matches(it) } ?: return null
    val keyValue = obj["key"]
    val key = when (keyValue) {
        null, JsonValue.Null -> null
        is JsonValue.Str -> keyValue.value.takeIf { it.length <= 200 } ?: return null
        else -> return null
    }
    return HomeworkLesson(subject, start, key)
}

/** Everything of [obj] this app does not model, as key to canonical JSON; an unusable `lesson` stays untouched in it. */
internal fun homeworkExtraFromJson(obj: JsonValue.Obj): Map<String, String> {
    val out = LinkedHashMap<String, String>()
    val lessonOk = homeworkLessonFromJson(obj["lesson"]) != null
    for ((key, value) in obj.fields) {
        if (key in HOMEWORK_KNOWN_FIELDS || (key == "lesson" && lessonOk) || key == "__proto__") continue
        out[key] = jsStringify(value).replace(">", "\\u003e")
    }
    return out
}

/** A JSON string for the comment block: ">" is written as \u003e so "-->" can never end the container early. */
private fun jsonSafe(value: String) = json(value).replace(">", "\\u003e")

/** `,"lesson":{...},"futureField":...` for the end of a task object; empty when there is nothing to add. */
internal fun homeworkTaskTailJson(task: HomeworkTask): String = buildString {
    task.lesson?.let { lesson ->
        append(""","lesson":{"subject":${jsonSafe(lesson.subject)},"start":${jsonSafe(lesson.start)}""")
        lesson.key?.let { append(""","key":${jsonSafe(it)}""") }
        append("}")
    }
    for ((key, raw) in task.extra) {
        if (key in HOMEWORK_KNOWN_FIELDS || (key == "lesson" && task.lesson != null)) continue
        append(",${jsonSafe(key)}:$raw")
    }
}

/**
 * The homework note. [deletedTasks] are the desktop's tombstones (`deletedTasks` in the file): deletes the published
 * list or another device may not know yet. A merge keeps a tombstoned task deleted unless it was changed after
 * `deletedAt`. Kept and written back unchanged, so an Android save never drops them.
 */
data class HomeworkDocument(
    val tasks: List<HomeworkTask>,
    val publishedIds: List<String> = emptyList(),
    val deletedTasks: List<HomeworkTombstone> = emptyList(),
)

/** One deleted task: its id and when it was deleted (ISO time). */
data class HomeworkTombstone(val id: String, val deletedAt: String)

/** A note with no marker is new. A marker that does not parse must stay on disk. */
sealed class NoteMarkdownLoad<out T> {
    data class Ready<T>(val document: T) : NoteMarkdownLoad<T>()
    data object Unreadable : NoteMarkdownLoad<Nothing>()
}

fun loadHomeworkMarkdown(markdown: String): NoteMarkdownLoad<HomeworkDocument> {
    if (markdown == UNREADABLE_MANAGED_NOTE_TEXT) return NoteMarkdownLoad.Unreadable
    if (markdown.indexOf(HOMEWORK_START) < 0) return NoteMarkdownLoad.Ready(HomeworkDocument(emptyList()))
    val block = locateEmbeddedJsonComment(markdown, HOMEWORK_START) ?: return NoteMarkdownLoad.Unreadable
    return try {
        val parsed = parseJson(markdown.substring(block.jsonStart, block.jsonEnd)) as? JsonValue.Obj
            ?: return NoteMarkdownLoad.Unreadable
        val tasks = parsed.array("tasks")?.items.orEmpty().mapNotNull { item ->
            (item as? JsonValue.Obj)?.let(::homeworkTaskFromJson)
        }
        val published = parsed.array("publishedIds")?.items.orEmpty().mapNotNull { (it as? JsonValue.Str)?.value }
        val tombstones = parsed.array("deletedTasks")?.items.orEmpty().mapNotNull { item ->
            val entry = item as? JsonValue.Obj ?: return@mapNotNull null
            val id = entry.string("id") ?: return@mapNotNull null
            val deletedAt = entry.string("deletedAt") ?: return@mapNotNull null
            HomeworkTombstone(id, deletedAt)
        }
        NoteMarkdownLoad.Ready(HomeworkDocument(tasks, published, sanitizeHomeworkTombstones(tombstones)))
    } catch (_: Exception) {
        NoteMarkdownLoad.Unreadable
    }
}

fun parseHomeworkMarkdown(markdown: String): HomeworkDocument = when (val loaded = loadHomeworkMarkdown(markdown)) {
    is NoteMarkdownLoad.Ready -> loaded.document
    NoteMarkdownLoad.Unreadable -> HomeworkDocument(emptyList())
}

/**
 * Local copy of one school assignment. Returns null when that title, subject
 * and due date are already in the task list. The caller writes only the homework note.
 */
fun appendSchoolAssignment(
    document: HomeworkDocument,
    title: String,
    subject: String,
    dueDate: String?,
    notes: String,
    id: String,
    now: String,
): HomeworkDocument? {
    if (document.tasks.any { it.title == title && it.subject == subject && it.dueDate == dueDate }) return null
    val task = HomeworkTask(
        id = id,
        title = title,
        notes = notes.take(4000),
        subject = subject,
        dueDate = dueDate,
        createdAt = now,
        updatedAt = now,
    )
    return document.copy(tasks = document.tasks + task)
}

/** A missing file can be created. A present file that does not parse is left alone. */
fun managedNoteAllowsReplace(existing: String?, load: (String) -> NoteMarkdownLoad<*>): Boolean =
    existing == null || load(existing) is NoteMarkdownLoad.Ready

/** One task from the homework note or the publish API. Blank titles are dropped. */
fun homeworkTaskFromJson(obj: JsonValue.Obj): HomeworkTask? {
    val title = obj.string("title")?.trim().orEmpty()
    if (title.isEmpty()) return null
    return HomeworkTask(
        id = obj.string("id")?.trim()?.take(80)?.ifBlank { null } ?: UUID.randomUUID().toString(),
        title = title.take(240),
        notes = obj.string("notes").orEmpty().take(4000),
        subject = obj.string("subject")?.trim().orEmpty().take(80),
        dueDate = obj.string("dueDate")?.takeIf { Regex("""\d{4}-\d{2}-\d{2}""").matches(it) },
        dueTime = obj.string("dueTime")?.takeIf { Regex("""\d{2}:\d{2}""").matches(it) },
        done = obj.bool("done") == true,
        kind = if (obj.string("kind") == "appointment") "appointment" else "homework",
        priority = if (obj.string("priority") == "high") "high" else "normal",
        createdAt = obj.string("createdAt").orEmpty(),
        updatedAt = obj.string("updatedAt").orEmpty(),
        lesson = homeworkLessonFromJson(obj["lesson"]),
        extra = homeworkExtraFromJson(obj),
    )
}

/** GET `/api/v1/homework/:channel` body. Null when the payload has no task list. */
fun homeworkTasksFromApiJson(json: String): List<HomeworkTask>? = try {
    val parsed = parseJson(json) as? JsonValue.Obj ?: return null
    val tasks = parsed.array("tasks") ?: return null
    tasks.items.mapNotNull { (it as? JsonValue.Obj)?.let(::homeworkTaskFromJson) }
} catch (_: Exception) {
    null
}

fun serializeHomeworkMarkdown(document: HomeworkDocument): String {
    val tasks = document.tasks.joinToString(",\n") { task ->
        buildString {
            append("""{"id":${jsonSafe(task.id)},"title":${jsonSafe(task.title)},"notes":${jsonSafe(task.notes)}""")
            append(""","subject":${jsonSafe(task.subject)},"dueDate":${task.dueDate?.let(::jsonSafe) ?: "null"}""")
            append(""","dueTime":${task.dueTime?.let(::jsonSafe) ?: "null"},"done":${task.done}""")
            append(""","kind":${jsonSafe(task.kind)},"priority":${jsonSafe(task.priority)}""")
            append(""","createdAt":${jsonSafe(task.createdAt)},"updatedAt":${jsonSafe(task.updatedAt)}""")
            append(homeworkTaskTailJson(task))
            append("}")
        }
    }
    val published = if (document.publishedIds.isEmpty()) "" else ""","publishedIds":[${document.publishedIds.joinToString(",") { jsonSafe(it) }}]"""
    val tombstones = sanitizeHomeworkTombstones(document.deletedTasks)
    val deleted = if (tombstones.isEmpty()) "" else ""","deletedTasks":[${tombstones.joinToString(",") { """{"id":${jsonSafe(it.id)},"deletedAt":${jsonSafe(it.deletedAt)}}""" }}]"""
    return """
        |# Hausaufgaben
        |
        |Diese Notiz wird von der **Hausaufgaben-Ansicht** in FaNotes verwaltet.
        |Trage Aufgaben und Termine dort ein – sie bleiben in deinem lokalen Vault.
        |
        |$HOMEWORK_START
        |{
        |  "version": 1,
        |  "tasks": [
        |$tasks
        |  ]$published$deleted
        |}
        |$MARKER_END
        |
    """.trimMargin()
}

/** Calendar note shared with the desktop client (`Kalender.md`). */
const val CALENDAR_NOTE_PATH = "Kalender.md"
private const val CALENDAR_START = "<!-- fanotes-calendar-v1"

data class CalendarDef(val id: String, val name: String, val color: String, val visible: Boolean = true)
data class CalendarEvent(
    val id: String,
    val calendarId: String,
    val title: String,
    val start: String,
    val end: String,
    val allDay: Boolean = true,
    val location: String = "",
    val notes: String = "",
    val notePath: String = "",
    val recurrence: String = "none",
    val recurrenceUntil: String? = null,
    val exceptionDates: List<String> = emptyList(),
    /** Repeat every n-th day/week/month/year; 0 means every one (the desktop leaves the field out, it stores 2..999). */
    val recurrenceInterval: Int = 0,
    /** Weekly series: weekdays, 0 = Sunday .. 6 = Saturday. Empty means the weekday of the start. */
    val recurrenceDays: List<Int> = emptyList(),
    /** Monthly series: days of the month, 1..31. Empty means the day of the start. */
    val recurrenceMonthDays: List<Int> = emptyList(),
    /** Monthly series: the nth weekday of the month (2nd Monday, last Friday). Wins over [recurrenceMonthDays]. */
    val recurrenceNthWeekdays: List<NthWeekday> = emptyList(),
)

/** [n] is 1..5 or -5..-1 (-1 = last); [weekday] is 0 = Sunday .. 6 = Saturday. A month without that many clamps. */
data class NthWeekday(val n: Int, val weekday: Int)

/** Day of the month of the nth weekday, clamped into the month (the desktop `nthWeekdayDay`). */
fun nthWeekdayDay(year: Int, month: Int, entry: NthWeekday): Int {
    val first = java.time.LocalDate.of(year, month, 1)
    val length = first.lengthOfMonth()
    if (entry.n > 0) {
        var day = 1 + ((entry.weekday - first.dayOfWeek.value % 7 + 7) % 7) + (entry.n - 1) * 7
        while (day > length) day -= 7
        return day
    }
    val lastWeekday = first.withDayOfMonth(length).dayOfWeek.value % 7
    var day = length - ((lastWeekday - entry.weekday + 7) % 7) + (entry.n + 1) * 7
    while (day < 1) day += 7
    return day
}

/** Valid, de-duplicated entries in a stable order (the desktop `cleanNthWeekdays`). */
fun cleanNthWeekdays(entries: List<NthWeekday>): List<NthWeekday> = entries
    .filter { it.n != 0 && it.n in -5..5 && it.weekday in 0..6 }
    .distinct()
    .sortedWith(compareBy({ it.weekday }, { it.n }))

data class CalendarDocument(val calendars: List<CalendarDef>, val events: List<CalendarEvent>)

fun emptyCalendar(): CalendarDocument = CalendarDocument(
    listOf(
        CalendarDef("personal", "Persönlich", "#7f6df2"),
        CalendarDef("school", "Schule", "#3d8bfd"),
        CalendarDef("work", "Arbeit", "#2f9e6b"),
    ),
    emptyList(),
)

fun loadCalendarMarkdown(markdown: String): NoteMarkdownLoad<CalendarDocument> {
    if (markdown == UNREADABLE_MANAGED_NOTE_TEXT) return NoteMarkdownLoad.Unreadable
    if (markdown.indexOf(CALENDAR_START) < 0) return NoteMarkdownLoad.Ready(emptyCalendar())
    val block = locateEmbeddedJsonComment(markdown, CALENDAR_START) ?: return NoteMarkdownLoad.Unreadable
    return try {
        val parsed = parseJson(markdown.substring(block.jsonStart, block.jsonEnd)) as? JsonValue.Obj
            ?: return NoteMarkdownLoad.Unreadable
        val calendars = parsed.array("calendars")?.items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            val name = obj.string("name")?.trim().orEmpty()
            if (name.isEmpty()) return@mapNotNull null
            CalendarDef(obj.string("id") ?: name, name, obj.string("color") ?: "#2a6f97", obj.bool("visible") != false)
        }.ifEmpty { emptyCalendar().calendars }
        val ids = calendars.map { it.id }.toSet()
        val events = parsed.array("events")?.items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            val title = obj.string("title")?.trim().orEmpty()
            val calendarId = obj.string("calendarId").orEmpty()
            val eventStart = obj.string("start").orEmpty()
            val eventEnd = obj.string("end").orEmpty()
            if (title.isEmpty() || calendarId !in ids || eventStart.isEmpty()) return@mapNotNull null
            CalendarEvent(
                id = obj.string("id") ?: UUID.randomUUID().toString(),
                calendarId = calendarId,
                title = title,
                start = eventStart,
                end = eventEnd.ifBlank { eventStart },
                allDay = obj.bool("allDay") != false,
                location = obj.string("location").orEmpty(),
                notes = obj.string("notes").orEmpty(),
                notePath = obj.string("notePath").orEmpty(),
                recurrence = obj.string("recurrence")?.takeIf { it in setOf("daily", "weekly", "monthly", "yearly") } ?: "none",
                recurrenceUntil = obj.string("recurrenceUntil"),
                exceptionDates = obj.array("exceptionDates")?.items.orEmpty().mapNotNull { (it as? JsonValue.Str)?.value },
                recurrenceInterval = obj.double("recurrenceInterval")?.takeIf { it == Math.floor(it) && it in 2.0..999.0 }?.toInt() ?: 0,
                recurrenceDays = intList(obj.array("recurrenceDays"), 0, 6),
                recurrenceMonthDays = intList(obj.array("recurrenceMonthDays"), 1, 31),
                recurrenceNthWeekdays = cleanNthWeekdays(obj.array("recurrenceNthWeekdays")?.items.orEmpty().mapNotNull { item ->
                    val entry = item as? JsonValue.Obj ?: return@mapNotNull null
                    val n = entry.double("n")?.takeIf { it == Math.floor(it) }?.toInt() ?: return@mapNotNull null
                    val weekday = entry.double("weekday")?.takeIf { it == Math.floor(it) }?.toInt() ?: return@mapNotNull null
                    NthWeekday(n, weekday)
                }),
            )
        }
        NoteMarkdownLoad.Ready(CalendarDocument(calendars, events))
    } catch (_: Exception) {
        NoteMarkdownLoad.Unreadable
    }
}

/** Whole numbers of [array] inside [min]..[max], each once, ascending (the desktop `intList`). */
private fun intList(array: JsonValue.Arr?, min: Int, max: Int): List<Int> = array?.items.orEmpty()
    .mapNotNull { (it as? JsonValue.Num)?.value?.takeIf { value -> value == Math.floor(value) && value >= min && value <= max }?.toInt() }
    .distinct()
    .sorted()

/** The additive recurrence fields the desktop writes; empty when the event has none. A save must not drop them. */
private fun recurrenceFieldsJson(event: CalendarEvent): String = buildString {
    if (event.recurrence != "none" && event.recurrenceInterval >= 2) append(""","recurrenceInterval":${event.recurrenceInterval}""")
    if (event.recurrence == "weekly" && event.recurrenceDays.isNotEmpty()) append(""","recurrenceDays":[${event.recurrenceDays.joinToString(",")}]""")
    if (event.recurrence == "monthly" && event.recurrenceMonthDays.isNotEmpty()) append(""","recurrenceMonthDays":[${event.recurrenceMonthDays.joinToString(",")}]""")
    if (event.recurrence == "monthly" && event.recurrenceNthWeekdays.isNotEmpty()) {
        append(""","recurrenceNthWeekdays":[${event.recurrenceNthWeekdays.joinToString(",") { """{"n":${it.n},"weekday":${it.weekday}}""" }}]""")
    }
}

fun parseCalendarMarkdown(markdown: String): CalendarDocument = when (val loaded = loadCalendarMarkdown(markdown)) {
    is NoteMarkdownLoad.Ready -> loaded.document
    NoteMarkdownLoad.Unreadable -> emptyCalendar()
}

fun serializeCalendarMarkdown(document: CalendarDocument): String {
    val calendars = document.calendars.joinToString(",\n") {
        """{"id":${json(it.id)},"name":${json(it.name)},"color":${json(it.color)},"visible":${it.visible}}"""
    }
    val events = document.events.joinToString(",\n") {
        """{"id":${json(it.id)},"calendarId":${json(it.calendarId)},"title":${json(it.title)},"start":${json(it.start)},"end":${json(it.end)},"allDay":${it.allDay},"location":${json(it.location)},"notes":${json(it.notes)},"notePath":${json(it.notePath)},"recurrence":${json(it.recurrence)},"recurrenceUntil":${it.recurrenceUntil?.let(::json) ?: "null"},"exceptionDates":[${it.exceptionDates.joinToString(",") { date -> json(date) }}]${recurrenceFieldsJson(it)}}"""
    }
    // ">" only occurs inside JSON strings here: written as \u003e, a "-->" in a title or note never ends the comment.
    val calendarsJson = calendars.replace(">", "\\u003e")
    val eventsJson = events.replace(">", "\\u003e")
    return """
        |# Kalender
        |
        |Diese Notiz wird von der **Kalender-Ansicht** in FaNotes verwaltet.
        |Termine bleiben lokal in deinem Vault. Ziehe sie im Kalender — nicht in dieser Datei.
        |
        |$CALENDAR_START
        |{
        |  "version": 1,
        |  "calendars": [
        |$calendarsJson
        |  ],
        |  "events": [
        |$eventsJson
        |  ]
        |}
        |$MARKER_END
        |
    """.trimMargin()
}

data class FlashCard(
    val id: String,
    val front: String,
    val back: String,
    val ease: Double = 2.5,
    val intervalDays: Int = 0,
    val due: String,
    val reps: Int = 0,
    val lapses: Int = 0,
    /** Picture on the front (picture sheets). Derived from the note's study block, never stored with the schedule. */
    val frontImage: String? = null,
)

private const val CARDS_START = "<!-- fanotes-cards-v1"

private fun cardIdFor(front: String, used: MutableSet<String>): String {
    var hash = 2166136261u
    for (char in front) {
        hash = hash xor char.code.toUInt()
        hash *= 16777619u
    }
    val base = "card-${hash.toString(36)}"
    var id = base
    var suffix = 2
    while (id in used) {
        id = "$base-$suffix"
        suffix += 1
    }
    used += id
    return id.take(80)
}

fun cardsFromMarkdown(markdown: String, today: String): List<FlashCard> {
    val storedAll = parseStoredCards(markdown)
    // Definition cards and picture sheets feed the same schedule; their ids come from the block.
    val stored = storedAll.filterNot { ch.fasrv.fanotes.study.isStudyCardId(it.id) }
    val byFront = stored.associateBy { it.front }
    val questions = questionBlocks(markdown)
    val used = storedAll.map { it.id }.toMutableSet()
    val fromQuestions = if (questions.isEmpty()) stored else questions.map { pair ->
        byFront[pair.first]?.copy(back = pair.second.ifBlank { byFront[pair.first]?.back.orEmpty() })
            ?: FlashCard(cardIdFor(pair.first, used), pair.first, pair.second, due = today)
    }
    val byId = storedAll.associateBy { it.id }
    val fromStudy = ch.fasrv.fanotes.study.studyCardSources(markdown).map { source ->
        (byId[source.id] ?: FlashCard(source.id, source.front, source.back, due = today))
            .copy(front = source.front, back = source.back, frontImage = source.frontImage)
    }
    return fromQuestions + fromStudy
}

fun dueCards(cards: List<FlashCard>, today: String) = cards.filter { it.due <= today }

fun reviewCard(card: FlashCard, grade: String, today: String): FlashCard {
    if (grade == "again") {
        return card.copy(lapses = card.lapses + 1, reps = 0, intervalDays = 0, ease = (card.ease - 0.2).coerceAtLeast(1.3), due = today)
    }
    val ease = when (grade) {
        "hard" -> (card.ease - 0.15).coerceAtLeast(1.3)
        "easy" -> card.ease + 0.15
        else -> card.ease
    }
    val factor = when (grade) {
        "hard" -> 1.2
        "easy" -> card.ease * 1.3
        else -> card.ease
    }
    val interval = if (card.intervalDays <= 0) {
        when (grade) {
            "hard" -> 1
            "easy" -> 4
            else -> 2
        }
    } else {
        kotlin.math.max(1, kotlin.math.round(card.intervalDays * factor).toInt())
    }
    val due = LocalDate.parse(today).plusDays(interval.toLong()).toString()
    return card.copy(reps = card.reps + 1, ease = ease, intervalDays = interval, due = due)
}

fun embedCards(markdown: String, cards: List<FlashCard>): String {
    val block = locateEmbeddedJsonComment(markdown, CARDS_START)
    val without = if (block != null) markdown.removeRange(block.start, block.end) else markdown
    val body = cards.joinToString(",\n") {
        """{"id":${json(it.id)},"front":${json(it.front)},"back":${json(it.back)},"ease":${it.ease},"intervalDays":${it.intervalDays},"due":${json(it.due)},"reps":${it.reps},"lapses":${it.lapses}}"""
    }
    // ">" only occurs inside JSON strings here: written as \u003e, a "-->" on a card never ends the comment.
    val bodyJson = body.replace(">", "\\u003e")
    return without.trimEnd() + "\n$CARDS_START\n{\n  \"cards\": [\n$bodyJson\n  ]\n}\n$MARKER_END\n"
}

/** True when the note holds a stored-cards block that cannot be read: rewriting it would reset every schedule. */
fun storedCardsUnreadable(markdown: String): Boolean {
    if (!markdown.contains(CARDS_START)) return false
    val block = locateEmbeddedJsonComment(markdown, CARDS_START) ?: return true
    return try {
        parseJson(markdown.substring(block.jsonStart, block.jsonEnd)) !is JsonValue.Obj
    } catch (_: Exception) {
        true
    }
}

fun applyReview(markdown: String, cardId: String, grade: String, today: String): String {
    if (storedCardsUnreadable(markdown)) return markdown
    val next = cardsFromMarkdown(markdown, today).map { if (it.id == cardId) reviewCard(it, grade, today) else it }
    return embedCards(markdown, next)
}

data class SearchHit(
    val path: String,
    val line: Int,
    val text: String,
    val anchorY: Double? = null,
    val title: String = "",
    val matches: Int = 1,
    val kind: String = "note",
)

/**
 * One row per file, the way the desktop vault search lists notes and PDFs.
 * The excerpt is the text around the first match, or the filename when only
 * the path matches.
 */
fun searchVault(files: List<Pair<String, String>>, query: String): List<SearchHit> {
    val needle = query.trim().lowercase(Locale.GERMAN)
    if (needle.length < 2) return emptyList()
    val notes = mutableListOf<SearchHit>()
    val pdfs = mutableListOf<SearchHit>()
    for ((path, text) in files) {
        val markdown = path.endsWith(".md", true) || path.endsWith(".markdown", true)
        val pdf = path.endsWith(".pdf", true) && !path.startsWith(".")
        if (!markdown && !pdf) continue
        val content = text.replace("\r\n", "\n")
        val contentLower = content.lowercase(Locale.GERMAN)
        val pathLower = path.lowercase(Locale.GERMAN)
        val index = if (markdown) findSharpS(contentLower, needle)?.first ?: -1 else -1
        val pathMatch = containsSharpS(pathLower, needle)
        if (index < 0 && !pathMatch) continue
        val excerpt = when {
            pdf -> "PDF · $path"
            index >= 0 -> content
                .substring((index - 60).coerceAtLeast(0), (index + needle.length + 120).coerceAtMost(content.length))
                .replace(Regex("[#*_`]"), "")
            else -> "Dateiname · $path"
        }
        val haystack = "$path\n$content".lowercase(Locale.GERMAN)
        val count = countSharpS(haystack, needle)
        val line = if (index < 0) 1 else content.take(index).count { it == '\n' } + 1
        val hit = SearchHit(
            path,
            line,
            excerpt.take(180),
            title = searchHitTitle(path),
            matches = count.coerceAtLeast(1),
            kind = "note",
        )
        if (pdf) pdfs += hit else notes += hit
    }
    return (notes + pdfs).take(250)
}

fun searchHitTitle(path: String): String {
    val name = path.substringAfterLast('/')
    val dot = name.lastIndexOf('.')
    return if (dot > 0) name.substring(0, dot) else name
}

fun dailyNotePath(
    folder: String,
    day: LocalDate = LocalDate.now(ZoneId.systemDefault()),
    pattern: String = "YYYY-MM-DD",
): String {
    val dir = folder.trim().trim('/').ifBlank { "Tagesnotizen" }
    return "$dir/${dailyNoteFileName(pattern, day)}.md"
}

/** `YYYY` `YY` `MM` `DD`, in that order, matching the desktop daily-note title. */
fun formatNoteDate(pattern: String, day: LocalDate): String {
    val source = pattern.trim().ifBlank { "YYYY-MM-DD" }.take(80)
    return source
        .replace("YYYY", day.year.toString())
        .replace("YY", day.year.toString().takeLast(2))
        .replace("MM", day.monthValue.toString().padStart(2, '0'))
        .replace("DD", day.dayOfMonth.toString().padStart(2, '0'))
}

/** A date title that would become a path is replaced by the ISO day. */
/** Desktop toasts when a calendar day opens its daily note. */
fun dailyNoteStatus(created: Boolean, title: String): String =
    if (created) "Tagesnotiz $title ist bereit." else "Tagesnotiz $title geöffnet."

fun dailyNoteFileName(pattern: String, day: LocalDate): String {
    val formatted = formatNoteDate(pattern, day).trim()
    val illegal = formatted.isEmpty() || formatted == "." || formatted == ".." ||
        formatted.any { it == '/' || it == '\\' || it.code < 32 }
    return if (illegal) day.toString() else formatted.take(120)
}

const val NOT_A_DAILY_NOTE = "Diese Notiz ist keine Tagesnotiz."

private data class CompiledDatePattern(val expression: Regex, val order: List<Char>)

/** `YYYY`/`YY`, `MM`, and `DD` in the order the daily-note title uses them. */
private fun compileDatePattern(pattern: String): CompiledDatePattern? {
    val source = pattern.trim().ifBlank { "YYYY-MM-DD" }.take(80)
    val order = mutableListOf<Char>()
    val body = StringBuilder()
    var index = 0
    while (index < source.length) {
        when {
            source.startsWith("YYYY", index) -> {
                body.append("(\\d{4})")
                order += 'Y'
                index += 4
            }
            source.startsWith("YY", index) -> {
                body.append("(\\d{2})")
                order += 'y'
                index += 2
            }
            source.startsWith("MM", index) -> {
                body.append("(\\d{2})")
                order += 'M'
                index += 2
            }
            source.startsWith("DD", index) -> {
                body.append("(\\d{2})")
                order += 'D'
                index += 2
            }
            else -> {
                body.append(Regex.escape(source[index].toString()))
                index += 1
            }
        }
    }
    if ('M' !in order || 'D' !in order || ('Y' !in order && 'y' !in order)) return null
    return CompiledDatePattern(Regex(body.toString()), order)
}

private fun yearFromTwoDigits(yy: Int, referenceYear: Int): Int {
    val pivot = (referenceYear % 100) + 10
    return if (yy <= pivot) 2000 + yy else 1900 + yy
}

/** Local calendar day of a daily-note title. An impossible day is not a date. */
fun parseNoteDate(title: String, pattern: String, referenceYear: Int = LocalDate.now(ZoneId.systemDefault()).year): LocalDate? {
    val compiled = compileDatePattern(pattern) ?: return null
    val match = compiled.expression.matchEntire(title.trim()) ?: return null
    var year = 0
    var month = 0
    var day = 0
    compiled.order.forEachIndexed { index, token ->
        val value = match.groupValues[index + 1].toInt()
        when (token) {
            'Y' -> year = value
            'y' -> year = yearFromTwoDigits(value, referenceYear)
            'M' -> month = value
            else -> day = value
        }
    }
    return try {
        LocalDate.of(year, month, day)
    } catch (_: DateTimeException) {
        null
    }
}

private fun vaultFolder(folder: String): String =
    folder.replace('\\', '/').trim().trim('/')

/** Stem of a daily note that lives in the daily-notes folder and matches the date format. */
fun dailyNoteStem(relativePath: String, folder: String, pattern: String): String? {
    val normalized = relativePath.replace('\\', '/').trim().trimStart('/')
    if (!normalized.endsWith(".md", ignoreCase = true)) return null
    val parent = if ('/' in normalized) normalized.substringBeforeLast('/') else ""
    if (parent != vaultFolder(folder)) return null
    val stem = normalized.substringAfterLast('/').replace(Regex("""\.md$""", RegexOption.IGNORE_CASE), "")
    return if (parseNoteDate(stem, pattern) != null) stem else null
}

/**
 * The calendar day `days` away from the open daily note.
 * Null when this file is not a daily note in [folder] for [pattern], so the day does not move.
 */
fun shiftDailyNote(relativePath: String, folder: String, pattern: String, days: Int): LocalDate? {
    val stem = dailyNoteStem(relativePath, folder, pattern) ?: return null
    val parsed = parseNoteDate(stem, pattern) ?: return null
    return try {
        parsed.plusDays(days.toLong())
    } catch (_: DateTimeException) {
        null
    }
}

/**
 * Folder for a new root note. A missing setting is Eingang when that folder
 * exists. A blank setting, or a folder that is not in the vault, is the root.
 */
/** A chosen sidebar folder wins. Otherwise the PDF note uses the default folder. */
fun pdfNoteImportParent(requested: String?, defaultFolder: String): String {
    val asked = requested?.replace('\\', '/')?.trim()?.trim('/')
    if (!asked.isNullOrEmpty()) return asked
    return defaultFolder.replace('\\', '/').trim().trim('/')
}

fun pdfNoteImportMessage(path: String): String {
    val title = path.substringAfterLast('/').substringBeforeLast('.')
    return "PDF „$title“ ist jetzt eine Notiz."
}

fun defaultNoteParent(setting: String?, folders: Set<String>): String {
    if (setting != null && setting.isBlank()) return ""
    val raw = (setting ?: "Eingang").replace('\\', '/').trim().trim('/')
    if (raw.isEmpty() || raw.split('/').any { it.isEmpty() || it == "." || it == ".." }) return ""
    return if (raw in folders) raw else ""
}

data class SubjectBook(val subjectPath: String, val bookPath: String, val lastPage: Int)

const val SUBJECT_BOOKS_PATH = ".fanotes/subject-books.json"
val SUBJECT_BOOK_PLACEMENTS = listOf("links", "rechts", "oben", "unten", "popout")

data class SubjectBookView(val controlVisible: Boolean, val paneVisible: Boolean, val placement: String?)

data class SubjectBookToggle(val open: Boolean, val placement: String)

/** The book control and pane follow the desktop: hidden until the view is opened. */
fun subjectBookViewPolicy(hasBook: Boolean, open: Boolean, placement: String?): SubjectBookView {
    if (!hasBook) return SubjectBookView(controlVisible = false, paneVisible = false, placement = null)
    val place = placement?.takeIf { it in SUBJECT_BOOK_PLACEMENTS }
    if (!open || place == null) return SubjectBookView(controlVisible = true, paneVisible = false, placement = place)
    return SubjectBookView(controlVisible = true, paneVisible = true, placement = place)
}

fun toggleSubjectBookView(open: Boolean, placement: String?): SubjectBookToggle {
    val next = placement?.takeIf { it in SUBJECT_BOOK_PLACEMENTS } ?: "rechts"
    return SubjectBookToggle(open = !open, placement = next)
}

/** A book is a PDF, or a PDF note converted to `.fanote`; a path with a `..` segment never leaves the vault. */
private fun isSubjectBookPath(path: String): Boolean =
    (path.endsWith(".pdf", true) || path.endsWith(".fanote", true)) &&
        path.replace('\\', '/').split('/').none { it == ".." }

fun parseSubjectBooks(json: String): List<SubjectBook> {
    val root = parseJson(json) as? JsonValue.Obj ?: return emptyList()
    val items = root.array("books")?.items ?: (root as? JsonValue.Arr)?.items ?: return emptyList()
    return items.mapNotNull { item ->
        val obj = item as? JsonValue.Obj ?: return@mapNotNull null
        val subject = obj.string("subjectPath")?.trim('/').orEmpty()
        val book = obj.string("bookPath").orEmpty()
        // A book is a PDF, or a PDF note converted to `.fanote`.
        if (subject.isEmpty() || !isSubjectBookPath(book)) return@mapNotNull null
        SubjectBook(subject, book, obj.double("lastPage")?.toInt()?.coerceAtLeast(1) ?: 1)
    }
}

fun serializeSubjectBooks(books: List<SubjectBook>): String {
    val body = books.take(200).mapNotNull { book ->
        val subject = book.subjectPath.trim('/')
        val path = book.bookPath.trim('/')
        if (subject.isEmpty() || subject.contains("..") || !isSubjectBookPath(path)) null
        else """{"subjectPath":${json(subject)},"bookPath":${json(path)},"lastPage":${book.lastPage.coerceAtLeast(1)}}"""
    }.joinToString(",\n")
    return "{\n  \"version\": 1,\n  \"books\": [\n$body\n  ]\n}\n"
}

fun subjectBookForNote(books: List<SubjectBook>, notePath: String): SubjectBook? {
    val normalized = notePath.replace('\\', '/').trim('/')
    if (normalized.isEmpty() || normalized.contains("..")) return null
    books.find { it.subjectPath == normalized }?.let { return it }
    val parts = normalized.split('/').filter { it.isNotEmpty() }
    for (index in parts.size - 1 downTo 1) {
        val folder = parts.take(index).joinToString("/")
        books.find { it.subjectPath == folder }?.let { return it }
    }
    return null
}

fun detachSubjectBook(books: List<SubjectBook>, subjectPath: String): List<SubjectBook> {
    val subject = subjectPath.trim('/')
    if (subject.isEmpty()) return books
    return books.filter { it.subjectPath != subject }
}

fun attachSubjectBook(books: List<SubjectBook>, subjectPath: String, bookPath: String, lastPage: Int = 1): List<SubjectBook> {
    val subject = subjectPath.trim('/')
    val book = bookPath.trim('/')
    if (subject.isEmpty() || !isSubjectBookPath(book)) throw IllegalArgumentException("Das Buch konnte dem Fach nicht zugeordnet werden.")
    val next = SubjectBook(subject, book, lastPage.coerceAtLeast(1))
    return (books.filter { it.subjectPath != subject } + next).take(200)
}

fun recordSubjectBookPage(books: List<SubjectBook>, subjectPath: String, page: Int): List<SubjectBook> {
    if (page < 1) return books
    return books.map { if (it.subjectPath == subjectPath) it.copy(lastPage = page) else it }
}

/** Tag, 3 Tage, Woche and Agenda windows. Monday starts the week, matching the desktop grid. */
fun calendarRange(view: String, anchor: java.time.LocalDate): List<java.time.LocalDate> = when (view) {
    "day" -> listOf(anchor)
    "three" -> (0..2).map { anchor.plusDays(it.toLong()) }
    "week" -> {
        val monday = anchor.minusDays(((anchor.dayOfWeek.value + 6) % 7).toLong())
        (0..6).map { monday.plusDays(it.toLong()) }
    }
    "agenda" -> {
        val start = anchor.minusDays(1)
        (0..20).map { start.plusDays(it.toLong()) }
    }
    "month" -> {
        val first = anchor.withDayOfMonth(1)
        val start = first.minusDays(((first.dayOfWeek.value + 6) % 7).toLong())
        (0..41).map { start.plusDays(it.toLong()) }
    }
    else -> emptyList()
}

/** Desktop calendar rail: 248px beside the grid, hidden at 960px and below. */
const val CAL_SIDE_DP = 248
const val CAL_SIDE_BREAK_DP = 960

/**
 * Desktop `.cal-side` gap. The Notion chrome block does not restyle it.
 * `.cal-file` is the last child and `margin-top: auto` pins it to the bottom.
 */
const val CAL_SIDE_GAP_DP = 14
const val CAL_MINI_CELL_DP = 28
const val CAL_MINI_DOT_DP = 4
const val CAL_ICON_DP = 28
const val CAL_MONTH_DAY_DP = 24
const val CAL_MONTH_ROWS = 6
const val CAL_MONTH_CELL_MIN_DP = 88
const val CAL_CHIP_RADIUS_DP = 6
const val CAL_MONTH_LIMIT = 3
const val CAL_CHIP_ALPHA = 0.22f
const val CAL_MORE = "weitere"
const val CAL_TOOL_DP = 30
const val CAL_VIEW_RADIUS_DP = 9
/**
 * Desktop `.cal-toolbar` gap. The shared flex rule is 8px; the later toolbar
 * rule sets 6px and wins. The toolbar stays one line (`flex-wrap` is not set).
 */
const val CAL_TOOLBAR_GAP_DP = 6

/** Desktop `.cal-search` is `flex: 1` and cannot shrink below this. */
const val CAL_SEARCH_MIN_DP = 120
const val CAL_SEARCH = "Termine suchen"
const val CAL_ALL_DAY = "Ganztägig"
const val CAL_DAILY = "Tagesnotiz"
const val CAL_EMPTY = "Keine Termine in diesem Zeitraum."
const val CAL_NEW_EVENT = "Neuer Termin"
/**
 * Desktop toolbar, immediately after `.cal-primary` (Neuer Termin).
 * Both use `.cal-today`: 30px tall, 10px horizontal padding, 8px radius,
 * panel fill and a border. The toolbar stays one line.
 */
val CAL_TOOLBAR_FILE_ACTIONS = listOf("Exportieren", "Importieren")
const val CAL_WEEK = "KW"
const val CAL_EVENT_RADIUS_DP = 6
const val CAL_EVENT_PAD_X_DP = 6
const val CAL_EVENT_PAD_Y_DP = 3
const val CAL_EVENT_INSET_DP = 2
/**
 * Desktop `.cal-resize` is a 6px strip on the bottom of a timed event.
 * The rule sets no background, and the Notion chrome block does not restyle it,
 * so the card stays visually the same and only the bottom edge resizes.
 */
const val CAL_RESIZE_DP = 6
const val CAL_GUTTER_DP = 56
const val CAL_NOW_DOT_DP = 8
const val CAL_HEAD_NUM_SP = 16

fun calendarShowsSide(widthDp: Int): Boolean = widthDp > CAL_SIDE_BREAK_DP

/**
 * Where "Als Notiz öffnen" sits in the side rail.
 * It is the last child. It pins only while the rail is visible; at 960dp and
 * below the rail stays hidden and the narrow header keeps its own button.
 */
data class CalendarNotePin(val lastChild: Boolean, val pins: Boolean, val gapDp: Int)

fun calendarNoteButtonPins(sideVisible: Boolean): CalendarNotePin = CalendarNotePin(
    lastChild = true,
    pins = sideVisible,
    gapDp = CAL_SIDE_GAP_DP,
)

fun calendarMoreLabel(hidden: Int): String = "+$hidden $CAL_MORE"

/**
 * Equal week-row height for `repeat(rows, minmax(minDp, 1fr))`.
 * A short calendar keeps every row at [minDp] (the month region can scroll).
 * Extra space is shared, so each row is [availableDp] / [rows].
 */
fun monthRowHeightDp(availableDp: Int, rows: Int = CAL_MONTH_ROWS, minDp: Int = CAL_MONTH_CELL_MIN_DP): Int {
    val count = rows.coerceAtLeast(1)
    val share = availableDp.coerceAtLeast(0) / count
    return maxOf(minDp, share)
}

/** How far the desktop calendar moves: a week for Woche and Agenda, a month for Monat. */
fun calendarShift(view: String, anchor: java.time.LocalDate, step: Int): java.time.LocalDate = when (view) {
    "three" -> anchor.plusDays(3L * step)
    "week", "agenda" -> anchor.plusDays(7L * step)
    "month" -> anchor.plusMonths(step.toLong())
    else -> anchor.plusDays(step.toLong())
}

/** Month chip: the start clock, then the title. All-day events are the title alone. */
fun monthEventLabel(event: CalendarEvent): String {
    if (event.allDay || !event.start.contains('T')) return event.title
    val start = event.start.substringAfter('T').take(5)
    return if (Regex("""\d{2}:\d{2}""").matches(start)) "$start ${event.title}" else event.title
}

/** Agenda place line. Blank locations stay hidden, matching a missing map pin. */
fun agendaPlace(event: CalendarEvent): String? = event.location.trim().takeIf { it.isNotEmpty() }

fun calendarHeading(view: String, anchor: LocalDate): String {
    val german = calendarLocale()
    val english = german == Locale.ENGLISH
    if (view == "month") return anchor.format(DateTimeFormatter.ofPattern("MMMM yyyy", german))
    if (view == "day") return anchor.format(DateTimeFormatter.ofPattern(if (english) "EEEE, d MMMM" else "EEEE, d. MMMM", german))
    val days = calendarRange(view, anchor)
    val format = DateTimeFormatter.ofPattern(if (english) "d MMM" else "d. MMM", german)
    return "${days.first().format(format)} – ${days.last().format(format)}"
}

fun agendaWhenLabel(event: CalendarEvent): String = eventClock(event) ?: CAL_ALL_DAY

/** ISO week number, the same Monday-based week the desktop calendar prints as KW. */
fun calendarIsoWeek(date: LocalDate): Int =
    date.get(java.time.temporal.WeekFields.ISO.weekOfWeekBasedYear())

/** Plain keys while the calendar is open and no field is focused. Ctrl+N stays the new-note shortcut. */
fun calendarKeyAction(key: String, ctrl: Boolean, alt: Boolean, meta: Boolean): String? {
    if (ctrl || alt || meta) return null
    return when (key) {
        "t" -> "today"
        "n" -> "new"
        "left" -> "previous"
        "right" -> "next"
        "1" -> "day"
        "2" -> "three"
        "3" -> "week"
        "4" -> "month"
        "5" -> "agenda"
        else -> null
    }
}

data class SnappedClock(val dayOffset: Int, val hour: Int, val minute: Int)

/** Round to the desktop 15-minute step. 24:00 rolls into the next day. */
fun snapCalendarClock(hour: Int, minute: Int, step: Int = 15): SnappedClock {
    val total = hour.coerceIn(0, 23) * 60 + minute.coerceIn(0, 59)
    val next = Math.round(total / step.toDouble()).toInt() * step
    val dayOffset = if (next >= 24 * 60) 1 else 0
    val clipped = if (dayOffset == 1) 0 else next
    return SnappedClock(dayOffset, clipped / 60, clipped % 60)
}

fun calendarRangeIsEmpty(view: String, occupiedDays: Int): Boolean = view != "month" && occupiedDays == 0

private val CAL_WEEKDAYS = listOf("Mo", "Di", "Mi", "Do", "Fr", "Sa", "So")

private val CAL_WEEKDAYS_EN = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")

fun calendarWeekdayShort(date: LocalDate): String =
    (if (calendarLocale() == Locale.ENGLISH) CAL_WEEKDAYS_EN else CAL_WEEKDAYS)[date.dayOfWeek.value - 1]

/** Desktop `.cal-hour-line` / `.cal-hours`: each of the 24 rows is 48px. */
const val CAL_HOUR_DP = 48

/**
 * Height of the day/week hour scroller.
 * Desktop `.cal-scroll` is `flex: 1; min-height: 0; overflow: auto` under the
 * toolbar, weekday headers, and all-day row, while `.cal-hours` stays `24 * 48px`.
 * [availableDp] is that leftover. The result is the leftover when it is at least
 * [minDp], and [minDp] otherwise, so the viewport never goes negative or collapses to zero.
 */
fun hourViewportDp(availableDp: Int, minDp: Int = CAL_HOUR_DP): Int {
    val floor = minDp.coerceAtLeast(0)
    return availableDp.coerceAtLeast(floor)
}

/**
 * Width of one day column on `.cal-dayheads`, `.cal-allday`, and `.cal-hours`.
 * Desktop uses `56px repeat(n, minmax(0, 1fr))`, so day, three-day, and week
 * columns share whatever the pane has left after the gutter. The share is
 * never negative. Zero days returns 0 instead of dividing by zero.
 */
fun calendarColumnDp(paneDp: Int, days: Int, gutterDp: Int = CAL_GUTTER_DP): Int {
    if (days <= 0) return 0
    return (paneDp - gutterDp).coerceAtLeast(0) / days
}

/** Distance from midnight down the 48dp hour grid. */
fun calendarNowOffsetDp(hour: Int, minute: Int, hourDp: Int = CAL_HOUR_DP): Float =
    ((hour.coerceIn(0, 23) * 60 + minute.coerceIn(0, 59)) / 60f) * hourDp

fun eventClock(event: CalendarEvent): String? {
    if (event.allDay || !event.start.contains('T')) return null
    val start = event.start.substringAfter('T').take(5)
    if (!Regex("""\d{2}:\d{2}""").matches(start)) return null
    val end = event.end.substringAfter('T', "").take(5)
    return if (Regex("""\d{2}:\d{2}""").matches(end)) "$start–$end" else start
}

data class WorksheetHighlight(
    val id: String,
    val page: Int,
    val x: Double,
    val y: Double,
    val width: Double,
    val height: Double,
    val color: String = "#ffe566",
)

/**
 * One page of a PDF (or worksheet) on the ink sheet, in sheet px. [left] is where the page starts horizontally: the
 * desktop centres its PDF column in the sheet, so pages rarely start at 0.
 */
data class PageFrame(val page: Int, val top: Double, val height: Double, val width: Double, val left: Double = 0.0)

data class SheetRect(val x: Double, val y: Double, val width: Double, val height: Double)

fun parseWorksheetHighlights(json: String): List<WorksheetHighlight> {
    val root = parseJson(json) as? JsonValue.Obj ?: return emptyList()
    return root.array("highlights")?.items.orEmpty().mapNotNull { item ->
        val obj = item as? JsonValue.Obj ?: return@mapNotNull null
        val id = obj.string("id") ?: return@mapNotNull null
        WorksheetHighlight(
            id = id,
            page = obj.double("page")?.toInt()?.coerceAtLeast(1) ?: 1,
            x = (obj.double("x") ?: 0.0).coerceIn(0.0, 1.0),
            y = (obj.double("y") ?: 0.0).coerceIn(0.0, 1.0),
            width = (obj.double("width") ?: 0.0).coerceIn(0.0, 1.0),
            height = (obj.double("height") ?: 0.0).coerceIn(0.0, 1.0),
            color = obj.string("color")?.takeIf { Regex("""#[0-9a-fA-F]{6}""").matches(it) } ?: "#ffe566",
        )
    }
}

/** Page-local highlight → 0–1 of the stacked sheet. One frame uses the whole sheet. */
fun highlightToSheet(mark: WorksheetHighlight, frames: List<PageFrame>, sourceWidth: Double, sourceHeight: Double): SheetRect {
    val frame = frames.firstOrNull { it.page == mark.page } ?: frames.singleOrNull()
    if (frame == null || sourceWidth <= 0 || sourceHeight <= 0 || frame.height <= 0 || frame.width <= 0) {
        return SheetRect(mark.x, mark.y, mark.width, mark.height)
    }
    return SheetRect(
        x = (frame.left + mark.x * frame.width) / sourceWidth,
        y = (frame.top + mark.y * frame.height) / sourceHeight,
        width = (mark.width * frame.width) / sourceWidth,
        height = (mark.height * frame.height) / sourceHeight,
    )
}

/** A drag on the stacked sheet becomes a page-local highlight, pages numbered from 1. */
fun highlightFromDrag(
    x: Double,
    y: Double,
    width: Double,
    height: Double,
    frames: List<PageFrame>,
    sourceWidth: Double,
    sourceHeight: Double,
    id: String,
): WorksheetHighlight? {
    if (width < 0.012 || height < 0.008) return null
    val centerPx = (y + height / 2) * sourceHeight
    val frame = frames.firstOrNull { centerPx >= it.top && centerPx <= it.top + it.height }
        ?: return WorksheetHighlight(id, 1, x.coerceIn(0.0, 1.0), y.coerceIn(0.0, 1.0), width.coerceIn(0.0, 1.0), height.coerceIn(0.0, 1.0))
    if (frame.width <= 0 || frame.height <= 0) return null
    val localX = ((x * sourceWidth - frame.left) / frame.width).coerceIn(0.0, 1.0)
    val localY = (((y * sourceHeight) - frame.top) / frame.height).coerceIn(0.0, 1.0)
    val localW = ((width * sourceWidth) / frame.width).coerceIn(0.008, 1.0)
    val localH = ((height * sourceHeight) / frame.height).coerceIn(0.008, 1.0)
    if (localW < 0.012 || localH < 0.008) return null
    return WorksheetHighlight(id, frame.page, localX, localY, localW, localH)
}

const val FOLDER_COLORS_PATH = ".fanotes/folder-colors.json"

/**
 * [parse] of a synced vault metadata file (a JSON file under `.fanotes`), or null when it throws: a truncated, hand-edited or
 * foreign-format copy must read as "unreadable", never end the app.
 */
fun <T> parseVaultMetaOrNull(raw: String, parse: (String) -> T): T? = try {
    parse(raw)
} catch (error: Exception) {
    null
} catch (error: StackOverflowError) {
    null
}

/** A vault metadata file exists but cannot be read; it is left as it is instead of being replaced. */
class UnreadableVaultFileException(val path: String) : java.io.IOException(
    "${path.substringAfterLast('/')} konnte nicht gelesen werden. Die Datei bleibt unverändert.",
)

/** Swatches from the desktop file tree. */
const val FOLDER_COLOR_MENU = "Darstellung"
const val FOLDER_COLOR_CLEAR = "Standardfarbe"
const val FOLDER_COLOR_PICK = "Ordnerfarbe wählen"
const val FOLDER_COLOR_REMOVE = "Ordnerfarbe entfernen"
const val FOLDER_SWATCH_DP = 23
const val FOLDER_SWATCH_GAP_DP = 5
const val FOLDER_SWATCH_COLUMNS = 6

/** Folder titles mix 54% of the folder color into the text and use weight 620. */
const val FOLDER_NAME_WEIGHT = 620

fun folderNameInk(folderColor: String?, accent: String, text: String): String {
    val source = parseAccent(folderColor) ?: normalizeAccent(accent)
    val body = parseAccent(text) ?: "#37352f"
    return mixColors(source, body, 0.54)
}

/** A chosen folder color is used as-is. Otherwise the icon is 72% accent mixed into the text. */
fun folderIconInk(folderColor: String?, accent: String, text: String): String {
    parseAccent(folderColor)?.let { return it }
    val body = parseAccent(text) ?: "#37352f"
    return mixColors(normalizeAccent(accent), body, 0.72)
}

/** The folder pip uses the chosen color, or the accent when the folder has none. */
fun folderDotInk(folderColor: String?, accent: String): String =
    parseAccent(folderColor) ?: normalizeAccent(accent)

/** Note and PDF icons mix 52% of the accent into the muted text. */
fun fileIconInk(accent: String, muted: String): String {
    val faint = parseAccent(muted) ?: "#5e5c57"
    return mixColors(normalizeAccent(accent), faint, 0.52)
}

val FOLDER_COLOR_CHOICES = listOf(
    "#6b7280", "#2a6f97", "#337ea9", "#0f7b6c", "#448361",
    "#ba9b4a", "#d9730d", "#c4554d", "#9065b0", "#787774",
)

fun parseFolderColors(json: String): Map<String, String> {
    val root = parseJson(json) as? JsonValue.Obj ?: return emptyMap()
    val colors = root.obj("colors") ?: return emptyMap()
    return colors.fields.mapNotNull { (path, value) ->
        val color = (value as? JsonValue.Str)?.value?.lowercase() ?: return@mapNotNull null
        if (!Regex("#[0-9a-f]{6}").matches(color)) return@mapNotNull null
        path to color
    }.toMap()
}

fun serializeFolderColors(colors: Map<String, String>): String {
    val entries = colors.mapNotNull { (rawPath, rawColor) ->
        val color = rawColor.trim().lowercase()
        val path = rawPath.replace('\\', '/').trim('/')
        if (!Regex("#[0-9a-f]{6}").matches(color) || path.isEmpty() || path.split('/').any { it == "." || it == ".." }) {
            null
        } else {
            path to color
        }
    }.sortedWith(compareBy(java.text.Collator.getInstance(java.util.Locale.GERMAN)) { it.first })
    val body = entries.joinToString(",\n") { (path, color) -> "    ${ch.fasrv.fanotes.json.escapeJson(path)}: ${ch.fasrv.fanotes.json.escapeJson(color)}" }
    val colorsJson = if (body.isEmpty()) "{}" else "{\n$body\n  }"
    return "{\n  \"version\": 1,\n  \"colors\": $colorsJson\n}\n"
}

/** Folder colours follow a rename or move, the way a desktop folder record keeps its colour. */
fun remapFolderColors(colors: Map<String, String>, from: String, to: String): Map<String, String> {
    val source = from.replace('\\', '/').trim('/')
    val target = to.replace('\\', '/').trim('/')
    if (source.isEmpty() || source == target) return colors
    var changed = false
    val next = LinkedHashMap<String, String>(colors.size)
    for ((path, color) in colors) {
        val mapped = if (path == source || path.startsWith("$source/")) target + path.substring(source.length) else path
        if (mapped != path) changed = true
        if (mapped !in next) next[mapped] = color
    }
    return if (changed) next else colors
}

/** Folder colours of a trashed entry leave with it. A restore does not bring them back. */
fun dropFolderColors(colors: Map<String, String>, path: String): Map<String, String> {
    val source = path.replace('\\', '/').trim('/')
    if (source.isEmpty()) return colors
    val next = colors.filterKeys { it != source && !it.startsWith("$source/") }
    return if (next.size == colors.size) colors else next
}

fun withFolderColor(colors: Map<String, String>, path: String, color: String?): Map<String, String> {
    val key = path.replace('\\', '/').trim('/')
    if (color == null) return colors - key
    val hex = color.trim().lowercase()
    if (!Regex("#[0-9a-f]{6}").matches(hex)) throw IllegalArgumentException("Ungültige Ordnerfarbe.")
    return colors + (key to hex)
}

fun outlineOf(markdown: String) = ch.fasrv.fanotes.text.paperLines(markdown)
    .filter { it.kind.name.startsWith("H") }
    .map { it.kind.name.last().digitToInt() to it.text }

fun wordCount(markdown: String) = markdown.replace(Regex("""<!--[\s\S]*?-->"""), " ")
    .split(Regex("""\s+"""))
    .count { it.any(Char::isLetterOrDigit) }

private val INSPECTOR_MARKERS = Regex("""<!--\s*fanotes-(?:ink|worksheet):[a-zA-Z0-9_-]{1,96}\s*-->""")
private val STATUS_INK_MARKER = Regex("""<!--\s*fanotes-ink:[a-zA-Z0-9_-]{1,96}\s*-->""")
private val STATUS_WORKSHEET_MARKER = Regex("""<!--\s*fanotes-worksheet:[a-zA-Z0-9_-]{1,96}\s*-->""")
private val FAMD_TAIL = Regex("""(?:^|\n)<!--\s*fanotes-famd:v[12][\s\S]*$""")
private val INSPECTOR_PUNCTUATION = Regex("""[`#>*_~\[\]()-]""")

/** Status-bar count: trimmed visible note text, split on whitespace. */
fun statusWordCount(content: String): Int {
    val visible = content
        .replaceFirst(STATUS_INK_MARKER, "")
        .replace(STATUS_WORKSHEET_MARKER, "")
        .replace(FAMD_TAIL, "")
        .trim()
    if (visible.isEmpty()) return 0
    return visible.split(Regex("""\s+""")).size
}

data class InspectorDocument(val words: Int, val characters: Int, val readingMinutes: Int)

/** Live inspector counts from `RightInspector`, including the one-minute floor. */
fun inspectorDocument(content: String): InspectorDocument {
    val visible = content
        .replace(INSPECTOR_MARKERS, "")
        .replace(FAMD_TAIL, "")
    val plain = visible.replace(INSPECTOR_PUNCTUATION, " ").trim()
    val words = if (plain.isEmpty()) 0 else plain.split(Regex("""\s+""")).size
    val reading = maxOf(1, kotlin.math.ceil(words / 210.0).toInt())
    return InspectorDocument(words, visible.length, reading)
}

/** Outline row inset from `.outline-list`: 10px plus 12px per level. */
fun outlineIndentDp(level: Int) = 10 + (level - 1).coerceAtLeast(0) * 12

/** Right inspector chrome from the stylesheet. */
const val INSPECTOR_HEADER_DP = 36
const val INSPECTOR_TAB_DP = 27
const val INSPECTOR_TAB_RADIUS_DP = 6
const val INSPECTOR_OUTLINE_DP = 26
const val INSPECTOR_OUTLINE_RADIUS_DP = 6
const val INSPECTOR_STAT_RADIUS_DP = 8
const val INSPECTOR_HEADING_TRACKING = 0.07f
const val INSPECTOR_VALUE_WEIGHT = 650

/**
 * True when a series instance of [event] starts on [day]: the desktop expansion (`expandOccurrences`) for one day.
 * Honours the interval (every n-th day, week, month or year), weekly weekday lists, monthly month-day lists and the
 * clamping of a day that a short month lacks (the 31st falls on the last day).
 */
fun occurrencesOn(event: CalendarEvent, day: java.time.LocalDate): Boolean {
    val startDay = runCatching { java.time.LocalDate.parse(event.start.take(10)) }.getOrNull() ?: return false
    if (day < startDay) return false
    if (event.exceptionDates.contains(day.toString())) return false
    val until = event.recurrenceUntil?.let { runCatching { java.time.LocalDate.parse(it) }.getOrNull() }
    if (until != null && day > until) return false
    val interval = event.recurrenceInterval.coerceAtLeast(1).toLong()
    val daysBetween = java.time.temporal.ChronoUnit.DAYS.between(startDay, day)
    val monthsBetween = java.time.temporal.ChronoUnit.MONTHS.between(startDay.withDayOfMonth(1), day.withDayOfMonth(1))
    fun clamped(monthDay: Int) = minOf(monthDay, day.lengthOfMonth())
    return when (event.recurrence) {
        "daily" -> daysBetween % interval == 0L
        "weekly" -> if (event.recurrenceDays.isEmpty()) {
            daysBetween % (7 * interval) == 0L
        } else {
            // Weeks start on Monday; a weekday earlier in the first week than the start begins one interval later.
            val weekStart = startDay.minusDays((startDay.dayOfWeek.value - 1).toLong())
            event.recurrenceDays.any { weekday ->
                var origin = weekStart.plusDays(((weekday + 6) % 7).toLong())
                if (origin < startDay) origin = origin.plusDays(7 * interval)
                day >= origin && java.time.temporal.ChronoUnit.DAYS.between(origin, day) % (7 * interval) == 0L
            }
        }
        "monthly" -> if (event.recurrenceNthWeekdays.isNotEmpty()) {
            event.recurrenceNthWeekdays.any { entry ->
                val firstMonths = if (java.time.LocalDate.of(startDay.year, startDay.month, nthWeekdayDay(startDay.year, startDay.monthValue, entry)) < startDay) interval else 0L
                monthsBetween >= firstMonths && (monthsBetween - firstMonths) % interval == 0L &&
                    day.dayOfMonth == nthWeekdayDay(day.year, day.monthValue, entry)
            }
        } else if (event.recurrenceMonthDays.isEmpty()) {
            monthsBetween % interval == 0L && day.dayOfMonth == clamped(startDay.dayOfMonth)
        } else {
            event.recurrenceMonthDays.any { monthDay ->
                val firstMonths = if (clampedIn(startDay, monthDay) < startDay) interval else 0L
                monthsBetween >= firstMonths && (monthsBetween - firstMonths) % interval == 0L && day.dayOfMonth == clamped(monthDay)
            }
        }
        "yearly" -> monthsBetween % (12 * interval) == 0L && day.dayOfMonth == clamped(startDay.dayOfMonth)
        else -> day == startDay
    }
}

private fun clampedIn(month: java.time.LocalDate, monthDay: Int): java.time.LocalDate =
    month.withDayOfMonth(minOf(monthDay, month.lengthOfMonth()))

data class NoteLinkMark(
    val id: String,
    val sourcePath: String,
    val targetPath: String,
    val x: Double,
    val y: Double,
    val page: Int = 1,
    val style: String = "symbol",
    val label: String = "",
    /** Desktop placed the marker on the blank side page of [page]; Android shows it on the PDF page and keeps the flag. */
    val side: Boolean = false,
)

fun parseNoteLinkMarks(payload: JsonValue.Obj?): List<NoteLinkMark> = parseNoteLinks(payload?.array("noteLinks"))

fun noteLinksJson(links: List<NoteLinkMark>): JsonValue.Arr = JsonValue.Arr(links.map { link ->
    jsonObject(
        "id" to jsonString(link.id),
        "sourcePath" to jsonString(link.sourcePath),
        "targetPath" to jsonString(link.targetPath),
        "page" to jsonNumber(link.page.toDouble()),
        "x" to jsonNumber(link.x),
        "y" to jsonNumber(link.y),
        "style" to jsonString(link.style),
        "label" to jsonString(link.label.ifBlank { linkedNoteDefaultLabel(link.targetPath) }),
        "appearance" to jsonString(noteLinkAppearanceToken(link.style)),
    ).also { if (link.side) it.put("side", JsonValue.Bool(true)) }
}.toMutableList())

data class WorksheetBox(val id: String, val page: Int, val x: Double, val y: Double, val width: Double, val text: String, val fontSize: Double)

/** Same clamp as a desktop worksheet text tool: x stays in 0–0.78, y in 0–0.94. */
fun placeWorksheetTextBox(page: Int, localX: Double, localY: Double, id: String): WorksheetBox {
    val x = if (localX.isFinite()) localX.coerceIn(0.0, 0.78) else 0.0
    val y = if (localY.isFinite()) localY.coerceIn(0.0, 0.94) else 0.0
    return WorksheetBox(
        id = id,
        page = page.coerceIn(1, 2000),
        x = x,
        y = y,
        width = 0.28,
        text = "",
        fontSize = 16.0,
    )
}

fun worksheetBoxTextError(text: String): String? =
    if (text.indexOf('\u0000') >= 0 || text.length > 20_000) "Ein Arbeitsblatt-Text ist ungültig." else null

/** Wrapped lines for a worksheet text box. Existing line breaks stay. */
fun wrapBoxLines(text: String, maxChars: Int): List<String> {
    val width = maxChars.coerceAtLeast(1)
    if (text.isEmpty()) return listOf("")
    val lines = mutableListOf<String>()
    for (paragraph in text.replace("\r\n", "\n").replace('\r', '\n').split('\n')) {
        if (paragraph.isEmpty()) {
            lines += ""
            continue
        }
        var rest = paragraph
        while (rest.length > width) {
            val space = rest.lastIndexOf(' ', width)
            val breakAt = if (space > 0) space else width
            lines += rest.substring(0, breakAt).trimEnd()
            rest = rest.substring(if (space > 0) space + 1 else breakAt).trimStart()
            if (rest.isEmpty()) break
        }
        if (rest.isNotEmpty()) lines += rest
    }
    return lines.ifEmpty { listOf("") }
}

/** How many characters fit on one line of a worksheet card. */
fun worksheetCharsPerLine(widthPx: Float, fontSizePx: Float, scale: Float): Int {
    val font = fontSizePx.coerceAtLeast(1f)
    val inner = (widthPx - 12f * scale).coerceAtLeast(font)
    return (inner / (font * 0.52f)).toInt().coerceAtLeast(1)
}

/** Card height in screen pixels. Line height 1.35 matches the desktop textarea. */
fun worksheetCardHeightPx(text: String, widthPx: Float, fontSizePx: Float, scale: Float): Float {
    val font = fontSizePx.coerceAtLeast(1f)
    val lines = wrapBoxLines(text.ifEmpty { "Text" }, worksheetCharsPerLine(widthPx, font, scale))
    return (lines.size * font * 1.35f + 10f * scale).coerceAtLeast(38f * scale)
}

fun parseWorksheetBoxes(json: String): List<WorksheetBox> {
    val root = parseJson(json) as? JsonValue.Obj ?: return emptyList()
    return root.array("textBoxes")?.items.orEmpty().mapNotNull { item ->
        val obj = item as? JsonValue.Obj ?: return@mapNotNull null
        WorksheetBox(
            id = obj.string("id") ?: return@mapNotNull null,
            page = obj.double("page")?.toInt() ?: 1,
            x = obj.double("x") ?: 0.1,
            y = obj.double("y") ?: 0.1,
            width = obj.double("width") ?: 0.4,
            text = obj.string("text").orEmpty(),
            fontSize = obj.double("fontSize") ?: 18.0,
        )
    }
}

fun wikiTargets(markdown: String) = wikilinkTargets(markdown)

private val TASK_LINE = Regex("""^(\s*[-*+]\s+)\[([ xX])](.*)$""")

fun taskLines(markdown: String) = markdown.replace("\r\n", "\n").lineSequence()
    .mapIndexedNotNull { index, line ->
        val match = TASK_LINE.find(line) ?: return@mapIndexedNotNull null
        Triple(index, match.groupValues[2].equals("x", true), match.groupValues[3].trim())
    }
    .toList()

fun toggleTask(markdown: String, lineIndex: Int): String {
    val lines = markdown.replace("\r\n", "\n").split('\n').toMutableList()
    val line = lines.getOrNull(lineIndex) ?: return markdown
    // The checkbox is the bracket after the list marker; a `[ ]` written later in the text must not be the one flipped.
    val checkbox = TASK_LINE.find(line)
    lines[lineIndex] = when {
        checkbox != null -> {
            val box = checkbox.groups[2]!!.range.first
            line.substring(0, box) + (if (line[box] == ' ') 'x' else ' ') + line.substring(box + 1)
        }
        line.contains("[ ]") -> line.replaceFirst("[ ]", "[x]")
        line.contains("[x]", true) -> line.replace(Regex("""\[[xX]]"""), "[ ]")
        else -> line
    }
    return lines.joinToString("\n")
}

private fun questionBlocks(markdown: String): List<Pair<String, String>> {
    val section = markdown.split(Regex("""(?m)^##\s+Lernfragen\s*$""")).getOrNull(1) ?: return emptyList()
    val body = section.split(Regex("""(?m)^##\s+""")).first()
    val details = Regex("""<details>\s*<summary>([\s\S]*?)</summary>([\s\S]*?)</details>""", RegexOption.IGNORE_CASE)
        .findAll(body)
        .map { clean(it.groupValues[1]) to clean(it.groupValues[2]) }
        .filter { it.first.isNotEmpty() }
        .toList()
    if (details.isNotEmpty()) return details
    return Regex("""(?m)^(?:\d+\.\s+)(.+)$""").findAll(body).map { clean(it.groupValues[1]) to "" }.filter { it.first.isNotEmpty() }.toList()
}

internal fun parseStoredCards(markdown: String): List<FlashCard> {
    val block = locateEmbeddedJsonComment(markdown, CARDS_START) ?: return emptyList()
    return try {
        val parsed = parseJson(markdown.substring(block.jsonStart, block.jsonEnd)) as? JsonValue.Obj ?: return emptyList()
        parsed.array("cards")?.items.orEmpty().mapNotNull { item ->
            val obj = item as? JsonValue.Obj ?: return@mapNotNull null
            val front = obj.string("front")?.let(::clean).orEmpty()
            if (front.isEmpty()) return@mapNotNull null
            FlashCard(
                id = obj.string("id") ?: front.take(12),
                front = front,
                back = obj.string("back")?.let(::clean).orEmpty(),
                ease = obj.double("ease")?.takeIf { it > 1 } ?: 2.5,
                intervalDays = obj.double("intervalDays")?.toInt()?.coerceAtLeast(0) ?: 0,
                due = obj.string("due") ?: "1970-01-01",
                reps = obj.double("reps")?.toInt() ?: 0,
                lapses = obj.double("lapses")?.toInt() ?: 0,
            )
        }
    } catch (_: Exception) {
        emptyList()
    }
}

private fun clean(value: String) = value.replace(Regex("""\s+"""), " ").trim().take(600)

/** A JSON string literal. Tabs and other control characters must be escaped: the parser refuses them raw. */
private fun json(value: String) = ch.fasrv.fanotes.json.escapeJson(value)
