package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import java.text.Normalizer
import java.time.LocalDate

/*
 * Free-room finder: which rooms of the Alte Kanti have no lesson in a time window.
 * Input is the server's occupancy of all rooms (GET /timetables/rooms, from the school's PDF);
 * nothing here talks to a network. Ported 1:1 to fanotes-site/kanti-web/src/lib/freeRooms.ts and
 * checked by the shared cases in src/test/resources/schulnetz/free-rooms-cases.json; keep both in step.
 */

/** All rooms with their lessons of the week, as of [uploadedAt]. */
data class RoomOccupancy(val uploadedAt: String = "", val semester: String = "", val rooms: List<RoomWeek> = emptyList())

private val CLOCK_TEXT = Regex("^\\d{2}:\\d{2}$")

/** The server's `/timetables/rooms` answer; null when it is not an object with rooms. Bad lessons and rooms are dropped. */
fun parseRoomOccupancy(json: String): RoomOccupancy? {
    val obj = runCatching { parseJson(json) as? JsonValue.Obj }.getOrNull() ?: return null
    val array = obj.array("rooms") ?: return null
    val rooms = array.items.mapNotNull { item ->
        val room = item as? JsonValue.Obj ?: return@mapNotNull null
        val name = room.string("room")?.takeIf(::isRoomName) ?: return@mapNotNull null
        val lessons = room.array("lessons")?.items.orEmpty().mapNotNull lesson@{ entry ->
            val lesson = entry as? JsonValue.Obj ?: return@lesson null
            val day = lesson.double("day")?.toInt()?.takeIf { it in 1..5 } ?: return@lesson null
            val start = lesson.string("start")?.takeIf { CLOCK_TEXT.matches(it) } ?: return@lesson null
            RoomLesson(day, start, lesson.string("end").orEmpty(), lesson.string("class").orEmpty(), lesson.string("subject").orEmpty(), lesson.string("teacher").orEmpty())
        }
        RoomWeek(name, lessons)
    }
    return RoomOccupancy(obj.string("uploadedAt").orEmpty(), obj.string("semester").orEmpty().take(40), rooms)
}

// ---- Times ----

const val FREE_ROOMS_LESSON_MINUTES = 45
private const val DEFAULT_DAY_START = 7 * 60 + 45
private const val DEFAULT_DAY_END = 17 * 60 + 30

/** "HH:MM" -> minutes since midnight; null for anything else. */
fun clockMinutes(text: String): Int? {
    if (!CLOCK_TEXT.matches(text)) return null
    val minutes = text.substring(0, 2).toInt() * 60 + text.substring(3).toInt()
    return if (text.substring(0, 2).toInt() < 24 && text.substring(3).toInt() < 60) minutes else null
}

fun clockText(minutes: Int): String = "%02d:%02d".format(minutes / 60, minutes % 60)

/** A lesson slot of the school day, as the PDF's time labels give them. */
data class LessonSlot(val start: String, val end: String)

/** The PDF's row labels, used when the occupancy has no lessons to read slots from. */
private val DEFAULT_SLOT_STARTS = listOf("07:45", "08:35", "09:30", "10:30", "11:25", "12:15", "13:05", "14:00", "14:55", "15:50", "16:45", "17:35")

/**
 * The lesson slots: every distinct start time of the week, each ending when its shortest lesson ends
 * (a single lesson; double lessons are longer). Without lessons, the school's default slots.
 */
fun lessonSlots(occupancy: RoomOccupancy): List<LessonSlot> {
    val shortest = sortedMapOf<Int, Int>()
    for (room in occupancy.rooms) for (lesson in room.lessons) {
        val start = clockMinutes(lesson.start) ?: continue
        val end = lessonEnd(start, lesson.end)
        shortest[start] = minOf(shortest[start] ?: end, end)
    }
    if (shortest.isEmpty()) return DEFAULT_SLOT_STARTS.map { LessonSlot(it, clockText(clockMinutes(it)!! + FREE_ROOMS_LESSON_MINUTES)) }
    return shortest.map { (start, end) -> LessonSlot(clockText(start), clockText(end)) }
}

/** A blank, unreadable or not-after-start end means one lesson. */
private fun lessonEnd(start: Int, end: String): Int {
    val parsed = clockMinutes(end)
    return if (parsed != null && parsed > start) parsed else start + FREE_ROOMS_LESSON_MINUTES
}

// ---- Room names: area, floor, type ----

/**
 * How a room name maps to an area (building) and a floor. The first matching rule wins; the area is the
 * text shown in the filter. Real names look like "N301" (area N, floor 3), "036" (numbered room, floor 0),
 * "Wed_A" (area WED) and "Telli" (no area).
 */
private data class AreaRule(val pattern: Regex, val area: (MatchResult) -> String, val floor: (MatchResult) -> Int?)

private val AREA_RULES = listOf(
    // Letters then digits: the letters are the building, the first digit the floor ("N301", "A001", "Halle 1").
    AreaRule(Regex("^([A-Za-z]{1,6})[ _.\\-]?(\\d)\\d{0,3}$"), { it.groupValues[1].uppercase() }, { it.groupValues[2].toInt() }),
    // Digits only: rooms of the main building by number, the first digit the floor ("036", "227").
    AreaRule(Regex("^(\\d)\\d{1,3}$"), { AREA_NUMBERED }, { it.groupValues[1].toInt() }),
    // A prefix before a separator ("Wed_A"): the prefix is the area, no floor.
    AreaRule(Regex("^([A-Za-z]{1,6})[_.\\-].+$"), { it.groupValues[1].uppercase() }, { null }),
)

/** Area of rooms named only by digits. */
const val AREA_NUMBERED = "#"

/** Area of everything else ("Telli"). */
const val AREA_OTHER = "*"

const val ROOM_TYPE_CLASSROOM = "classroom"
const val ROOM_TYPE_SPORT = "sport"
const val ROOM_TYPE_LAB = "lab"
const val ROOM_TYPE_MUSIC = "music"
const val ROOM_TYPE_ART = "art"
const val ROOM_TYPE_COMPUTER = "computer"
val ROOM_TYPES = listOf(ROOM_TYPE_CLASSROOM, ROOM_TYPE_SPORT, ROOM_TYPE_LAB, ROOM_TYPE_MUSIC, ROOM_TYPE_ART, ROOM_TYPE_COMPUTER)

/** Room type by name, tried in this order. */
private val TYPE_BY_NAME = listOf(
    ROOM_TYPE_SPORT to Regex("halle|turn|telli|sport|gym|kraft|fitness", RegexOption.IGNORE_CASE),
    ROOM_TYPE_LAB to Regex("labor|^lab|chem|phys|bio|prakt", RegexOption.IGNORE_CASE),
    ROOM_TYPE_MUSIC to Regex("musik|^mus|chor|orchester", RegexOption.IGNORE_CASE),
    ROOM_TYPE_ART to Regex("bild|zeichn|kunst|atelier|werk", RegexOption.IGNORE_CASE),
    ROOM_TYPE_COMPUTER to Regex("info|^inf|computer|^pc", RegexOption.IGNORE_CASE),
)

/** Room type by the subjects usually taught there (subject short codes and full names, lowercase). */
private val TYPE_BY_SUBJECT = mapOf(
    ROOM_TYPE_SPORT to setOf("sp", "spf", "sps", "sport", "sportunterricht"),
    ROOM_TYPE_LAB to setOf("bio", "biologie", "ch", "chem", "chemie", "phy", "phys", "physik", "nw", "pra", "praktikum"),
    ROOM_TYPE_MUSIC to setOf("mu", "musik", "chor", "orchester"),
    ROOM_TYPE_ART to setOf("bg", "bild", "kunst", "bildnerisches gestalten"),
    ROOM_TYPE_COMPUTER to setOf("inf", "info", "informatik"),
)

/** A room needs this many lessons, and this share of them in one group, before its subjects decide its type. */
private const val TYPE_MIN_LESSONS = 3
private const val TYPE_MIN_SHARE = 0.6

/** Area, floor and type of one room; [floor] is null when the name has no floor digit. */
data class RoomMeta(val room: String, val area: String, val floor: Int?, val type: String)

fun roomMeta(week: RoomWeek): RoomMeta {
    val name = week.room
    val rule = AREA_RULES.firstNotNullOfOrNull { r -> r.pattern.find(name)?.let { r to it } }
    val area = rule?.let { (r, m) -> r.area(m) } ?: AREA_OTHER
    val floor = rule?.let { (r, m) -> r.floor(m) }
    return RoomMeta(name, area, floor, roomType(week))
}

private fun roomType(week: RoomWeek): String {
    TYPE_BY_NAME.firstOrNull { it.second.containsMatchIn(week.room) }?.let { return it.first }
    val subjects = week.lessons.map { it.subject.trim().lowercase() }.filter { it.isNotEmpty() }
    if (subjects.size < TYPE_MIN_LESSONS) return ROOM_TYPE_CLASSROOM
    for ((type, names) in TYPE_BY_SUBJECT) {
        if (subjects.count { it in names }.toDouble() / subjects.size >= TYPE_MIN_SHARE) return type
    }
    return ROOM_TYPE_CLASSROOM
}

/** What the filter sheet offers: the areas, floors and types that exist in this occupancy. */
data class RoomFacets(val areas: List<String>, val floors: List<Int>, val types: List<String>)

fun roomFacets(occupancy: RoomOccupancy): RoomFacets {
    val metas = occupancy.rooms.map(::roomMeta)
    return RoomFacets(
        areas = metas.map { it.area }.distinct().sortedWith(compareBy({ it == AREA_OTHER }, { it == AREA_NUMBERED }, { it })),
        floors = metas.mapNotNull { it.floor }.distinct().sorted(),
        types = ROOM_TYPES.filter { type -> metas.any { it.type == type } },
    )
}

/** Digit runs compare as numbers, everything else case-insensitively ("A2" before "A10"). */
fun naturalCompare(a: String, b: String): Int {
    val left = Regex("\\d+|\\D+").findAll(a.lowercase()).map { it.value }.toList()
    val right = Regex("\\d+|\\D+").findAll(b.lowercase()).map { it.value }.toList()
    for (i in 0 until minOf(left.size, right.size)) {
        val x = left[i]
        val y = right[i]
        val result = if (x[0].isDigit() && y[0].isDigit()) {
            val l = x.trimStart('0').ifEmpty { "0" }
            val r = y.trimStart('0').ifEmpty { "0" }
            if (l.length != r.length) l.length - r.length else l.compareTo(r)
        } else x.compareTo(y)
        if (result != 0) return result
    }
    return left.size - right.size
}

// ---- Query and result ----

/** One lesson of a room as the finder shows it (classes sharing subject, teacher and time are one lesson). */
data class FreeLessonRef(val start: String, val end: String, val subject: String, val teacher: String, val classes: List<String>)

/**
 * A room in the answer. For a free room [from]/[until] are when it is free from and until (previous lesson end or
 * start of the school day, next lesson start or end of the school day) and [minutes] how long it stays free from
 * the start of the window. For a partial room they are the longest free gap inside the window.
 */
data class FreeRoom(
    val meta: RoomMeta,
    val from: String,
    val until: String,
    val minutes: Int,
    val before: FreeLessonRef?,
    val after: FreeLessonRef?,
    val wholeDay: Boolean,
    /** The lesson that makes the room only probably free (its teacher is listed as absent); null for sure results. */
    val guess: FreeLessonRef? = null,
)

data class FreeRoomsResult(
    /** Name of the school holiday on the chosen date; the timetable does not apply then and no rooms are listed. */
    val holiday: String? = null,
    val free: List<FreeRoom> = emptyList(),
    val partial: List<FreeRoom> = emptyList(),
    val likely: List<FreeRoom> = emptyList(),
)

/**
 * [day] 1 = Monday ... 5 = Friday; [from]/[to] "HH:MM" (the window is half open: a lesson ending at [from] or
 * starting at [to] does not block it). [minPartial] is the shortest gap in minutes for the partial group
 * (0 turns it off). [date] (ISO) enables the holiday and teacher-absence hints.
 */
data class FreeRoomsQuery(
    val day: Int,
    val from: String,
    val to: String,
    val minPartial: Int = 20,
    val date: String = "",
    val vacations: List<SchoolVacation> = emptyList(),
    val absences: TeacherAbsenceDay? = null,
)

/** An empty set or text means "no restriction". [hidden] rooms are never listed. */
data class FreeRoomsFilter(
    val areas: Set<String> = emptySet(),
    val floors: Set<Int> = emptySet(),
    val types: Set<String> = emptySet(),
    val minMinutes: Int = 0,
    val search: String = "",
    val favourites: Set<String> = emptySet(),
    val onlyFavourites: Boolean = false,
    val hidden: Set<String> = emptySet(),
)

private class Block(val start: Int, val end: Int, val subject: String, val teacher: String, val classes: List<String>, val absent: Boolean) {
    fun ref() = FreeLessonRef(clockText(start), clockText(end), subject, teacher, classes)
}

private fun blocksOf(week: RoomWeek, day: Int, absentNames: List<String>): List<Block> =
    week.lessons.filter { it.day == day }.mapNotNull { lesson ->
        val start = clockMinutes(lesson.start) ?: return@mapNotNull null
        Triple(lesson, start, lessonEnd(start, lesson.end))
    }.groupBy { (lesson, start, end) -> listOf(start, end, lesson.subject, lesson.teacher) }
        .map { (key, group) ->
            val lesson = group.first().first
            Block(key[0] as Int, key[1] as Int, lesson.subject, lesson.teacher, group.map { it.first.schoolClass }.filter { it.isNotBlank() }.distinct().sorted(), teacherIsAbsent(lesson.teacher, absentNames))
        }
        .sortedWith(compareBy({ it.start }, { it.end }, { it.subject }))

private fun plain(text: String): String = Normalizer.normalize(text, Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase()

private val TEACHER_SHORT_PART = Regex("[A-ZÄÖÜ][a-zäöüéè]{1,3}")

/**
 * A guess, nothing more: the teacher short "MusAn" is taken as two name starts ("Mus", "An"); the short belongs to
 * a listed name when two of the name's words start with them. Several teachers ("A/B", "A,B") all have to be listed.
 */
fun teacherIsAbsent(teacher: String, absentNames: List<String>): Boolean {
    if (teacher.isBlank() || absentNames.isEmpty()) return false
    val words = absentNames.map { name -> plain(name).split(Regex("[^a-z]+")).filter { it.isNotEmpty() } }
    return teacher.split('/', ',').map { it.trim() }.filter { it.isNotEmpty() }.let { shorts ->
        shorts.isNotEmpty() && shorts.all { short ->
            val parts = TEACHER_SHORT_PART.findAll(short).map { plain(it.value) }.toList()
            parts.size == 2 && words.any { list ->
                list.indices.any { i -> list[i].startsWith(parts[0]) && list.indices.any { j -> j != i && list[j].startsWith(parts[1]) } }
            }
        }
    }
}

private fun holidayOn(date: String, vacations: List<SchoolVacation>): String? {
    val day = runCatching { LocalDate.parse(date) }.getOrNull() ?: return null
    return vacations.firstOrNull { v ->
        val start = eventDate(v.start) ?: return@firstOrNull false
        val end = eventDate(v.end) ?: start
        !day.isBefore(start) && !day.isAfter(end)
    }?.let { it.name.ifBlank { "-" } }
}

private fun matches(meta: RoomMeta, filter: FreeRoomsFilter): Boolean {
    if (meta.room in filter.hidden) return false
    if (filter.onlyFavourites && meta.room !in filter.favourites) return false
    if (filter.areas.isNotEmpty() && meta.area !in filter.areas) return false
    if (filter.floors.isNotEmpty() && (meta.floor == null || meta.floor !in filter.floors)) return false
    if (filter.types.isNotEmpty() && meta.type !in filter.types) return false
    val text = filter.search.trim().lowercase()
    return text.isEmpty() || meta.room.lowercase().contains(text)
}

/** Rooms free for the whole window, rooms free for a while inside it, and rooms only probably free (see [FreeRoom.guess]). */
fun findFreeRooms(occupancy: RoomOccupancy, query: FreeRoomsQuery, filter: FreeRoomsFilter = FreeRoomsFilter()): FreeRoomsResult {
    val from = clockMinutes(query.from)
    val to = clockMinutes(query.to)
    if (query.day !in 1..5 || from == null || to == null || to < from) return FreeRoomsResult()
    holidayOn(query.date, query.vacations)?.let { return FreeRoomsResult(holiday = it) }
    // The start page lists today's absences only; a stamp of another day says nothing about this date.
    val absent = query.absences?.takeIf { it.day == query.date }?.let { it.absent + it.excursion }.orEmpty()
    val perRoom = occupancy.rooms.map { week -> Triple(week, roomMeta(week), blocksOf(week, query.day, absent)) }
    val dayLessons = perRoom.flatMap { it.third }
    val dayStart = dayLessons.minOfOrNull { it.start } ?: DEFAULT_DAY_START
    val dayEnd = dayLessons.maxOfOrNull { it.end } ?: DEFAULT_DAY_END
    val free = mutableListOf<FreeRoom>()
    val partial = mutableListOf<FreeRoom>()
    val likely = mutableListOf<FreeRoom>()
    for ((_, meta, blocks) in perRoom) {
        if (!matches(meta, filter)) continue
        val overlapping = blocks.filter { it.start < to && it.end > from }
        if (overlapping.isEmpty()) {
            free += freeRoom(meta, blocks, from, to, dayStart, dayEnd, null)
            continue
        }
        val sure = overlapping.filter { !it.absent }
        if (sure.isEmpty()) {
            // Every lesson in the window has an absent teacher: free if those lessons are cancelled.
            val rest = blocks.filter { !it.absent }
            likely += freeRoom(meta, rest, from, to, dayStart, dayEnd, overlapping.first().ref())
            continue
        }
        if (query.minPartial <= 0) continue
        var cursor: Int = from
        var best: Pair<Int, Int>? = null
        for (block in sure) {
            if (block.start - cursor >= query.minPartial && (best == null || block.start - cursor > best.second - best.first)) best = cursor to block.start
            cursor = maxOf(cursor, block.end)
        }
        if (to - cursor >= query.minPartial && (best == null || to - cursor > best.second - best.first)) best = cursor to to
        if (best == null) continue
        val (gapFrom, gapUntil) = best
        partial += FreeRoom(meta, clockText(gapFrom), clockText(gapUntil), gapUntil - gapFrom, blocks.filter { it.end <= gapFrom }.maxByOrNull { it.end }?.ref(), blocks.filter { it.start >= gapUntil }.minByOrNull { it.start }?.ref(), false)
    }
    val order = compareByDescending<FreeRoom> { it.minutes }.thenComparator { a, b -> naturalCompare(a.meta.room, b.meta.room) }
    val longEnough = { room: FreeRoom -> room.minutes >= filter.minMinutes }
    return FreeRoomsResult(
        free = free.filter(longEnough).sortedWith(order),
        partial = partial.filter(longEnough).sortedWith(order),
        likely = likely.filter(longEnough).sortedWith(order),
    )
}

private fun freeRoom(meta: RoomMeta, blocks: List<Block>, from: Int, to: Int, dayStart: Int, dayEnd: Int, guess: FreeLessonRef?): FreeRoom {
    val before = blocks.filter { it.end <= from }.maxByOrNull { it.end }
    val after = blocks.filter { it.start >= to }.minByOrNull { it.start }
    val freeFrom = before?.end ?: minOf(dayStart, from)
    val freeUntil = after?.start ?: maxOf(dayEnd, to)
    return FreeRoom(meta, clockText(freeFrom), clockText(freeUntil), freeUntil - from, before?.ref(), after?.ref(), blocks.isEmpty(), guess)
}

// ---- Windows: presets and slots ----

/** The window between two slot indices (inclusive, any order). */
fun slotWindow(slots: List<LessonSlot>, first: Int, last: Int): Pair<String, String>? {
    if (slots.isEmpty()) return null
    val a = first.coerceIn(0, slots.lastIndex)
    val b = last.coerceIn(0, slots.lastIndex)
    return slots[minOf(a, b)].start to slots[maxOf(a, b)].end
}

/** Window of "Jetzt frei": one minute from [nowMinutes], so a room counts when no lesson is running now. */
fun nowWindow(nowMinutes: Int): Pair<String, String> = clockText(nowMinutes) to clockText(minOf(nowMinutes + 1, 24 * 60 - 1))

/** The first slot that starts after [nowMinutes], or null when school is over for the day. */
fun nextSlot(slots: List<LessonSlot>, nowMinutes: Int): LessonSlot? = slots.firstOrNull { (clockMinutes(it.start) ?: 0) > nowMinutes }

/** "Heute Nachmittag": from 13:00 to the end of the last slot (at least 17:00). */
fun afternoonWindow(slots: List<LessonSlot>): Pair<String, String> {
    val end = maxOf(slots.maxOfOrNull { clockMinutes(it.end) ?: 0 } ?: 0, 17 * 60)
    return "13:00" to clockText(end)
}

/** Day shown first: today on a school day, otherwise the next Monday (1). */
fun defaultFreeRoomsDay(today: LocalDate): Int = if (today.dayOfWeek.value in 1..5) today.dayOfWeek.value else 1

/** The date of weekday [day] in the week shown first: this week, or next week when today is a weekend. */
fun freeRoomsDate(today: LocalDate, day: Int): LocalDate {
    val monday = today.minusDays((today.dayOfWeek.value - 1).toLong()).let { if (today.dayOfWeek.value > 5) it.plusWeeks(1) else it }
    return monday.plusDays((day - 1).toLong())
}
