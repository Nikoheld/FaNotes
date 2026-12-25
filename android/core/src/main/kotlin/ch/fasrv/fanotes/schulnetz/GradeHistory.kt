package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.jsonNull
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonObject
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.jsonBool

/**
 * The version history of every grade, ported from updateGradeHistory in fanotes-site/schulnetz-logic.mjs.
 * Both run the cases in core/src/test/resources/schulnetz/grade-history-cases.json, so the server's
 * history and the history the app keeps for a device-only connection follow the same rules.
 */
const val GRADE_HISTORY_MAX_VERSIONS = 30
const val GRADE_HISTORY_MAX_TRACKS = 3000

/**
 * The previous grades as the history should see them (gradeDiffBase in schulnetz-logic.mjs): a snapshot
 * from an older grade parser must not make versions or removals, so the history starts from the new list.
 */
fun gradeHistoryBase(previous: SchulnetzSnapshot?, next: SchulnetzSnapshot): List<SchoolGrade> {
    if (previous == null) return emptyList()
    if (previous.gradeParser >= GRADE_PARSER_VERSION || next.grades.isEmpty()) return previous.grades
    return next.grades
}

/** One state of a grade. A hidden grade's marks are null when the server redacted them. */
data class GradeVersion(
    val mark: Double?,
    val weight: Double,
    val title: String,
    val date: String,
    val seenAt: String,
)

/** The history of one grade; [removedAt] is set when it was deleted from Schulnetz (see [updateGradeHistory]). */
data class GradeTrack(
    val id: String,
    val gradeId: String,
    val courseId: String,
    val course: String,
    val title: String,
    val date: String,
    val firstSeenAt: String,
    val versions: List<GradeVersion>,
    val removedAt: String? = null,
    val hidden: Boolean = false,
) {
    val courseKey: String get() = courseId.ifBlank { course }
    val latest: GradeVersion get() = versions.last()
    val changed: Boolean get() = versions.size > 1
}

private fun historyText(raw: String): String = raw.trim().replace(Regex("""\s+"""), " ")

private fun gradeVersion(grade: SchoolGrade, at: String) = GradeVersion(
    mark = grade.mark?.takeIf { it.isFinite() },
    weight = grade.weight.takeIf { it.isFinite() } ?: 1.0,
    title = grade.title,
    date = grade.date,
    seenAt = at,
)

private fun sameGradeVersion(a: GradeVersion, b: GradeVersion): Boolean =
    numKey(a.mark) == numKey(b.mark) && numKey(a.weight) == numKey(b.weight) &&
        historyText(a.title) == historyText(b.title) && normalizeGradeDate(a.date) == normalizeGradeDate(b.date)

/** A track as a grade row, so the shared matcher can match it. Its content is its newest version. */
private fun trackAsGrade(track: GradeTrack): SchoolGrade {
    val last = track.latest
    return SchoolGrade(
        id = track.gradeId, course = track.course, courseId = track.courseId, subject = "", title = last.title,
        date = last.date, mark = last.mark, weight = last.weight, confirmed = true, courseGrade = null, comment = "",
    )
}

private class MutableTrack(source: GradeTrack) {
    val id = source.id
    var gradeId = source.gradeId
    var courseId = source.courseId
    var course = source.course
    var title = source.title
    var date = source.date
    val firstSeenAt = source.firstSeenAt
    val versions = source.versions.toMutableList()
    var removedAt: String? = source.removedAt
    val hidden = source.hidden

    fun freeze() = GradeTrack(id, gradeId, courseId, course, title, date, firstSeenAt, versions.toList(), removedAt, hidden)
}

private fun trimHistory(tracks: MutableList<MutableTrack>): List<GradeTrack> {
    for (track in tracks) {
        if (track.versions.size > GRADE_HISTORY_MAX_VERSIONS) {
            val kept = listOf(track.versions.first()) + track.versions.takeLast(GRADE_HISTORY_MAX_VERSIONS - 1)
            track.versions.clear()
            track.versions.addAll(kept)
        }
    }
    var excess = tracks.size - GRADE_HISTORY_MAX_TRACKS
    if (excess <= 0) return tracks.map { it.freeze() }
    val entries = tracks.mapIndexed { index, track -> index to track }
    fun age(entry: Pair<Int, MutableTrack>) = entry.second.removedAt ?: entry.second.firstSeenAt
    val order = compareBy<Pair<Int, MutableTrack>>({ age(it) }, { it.first })
    val drop = mutableSetOf<Int>()
    for (entry in entries.filter { it.second.removedAt != null }.sortedWith(order)) {
        if (excess <= 0) break
        drop += entry.first
        excess--
    }
    for (entry in entries.filter { it.second.removedAt == null }.sortedWith(order)) {
        if (excess <= 0) break
        drop += entry.first
        excess--
    }
    return tracks.filterIndexed { index, _ -> index !in drop }.map { it.freeze() }
}

/** From this many missing grades on, "nearly all" of a course or of the list can be the end of a period. */
const val GRADE_PERIOD_MIN_GONE = 3

/** Nearly all of what was listed is gone: at least [GRADE_PERIOD_MIN_GONE] grades and three quarters of them. */
private fun nearlyAllGone(gone: Int, known: Int): Boolean = gone >= GRADE_PERIOD_MIN_GONE && gone * 4 >= known * 3

private fun trackCourseIs(track: MutableTrack, grade: SchoolGrade): Boolean {
    val course = normalizeGradeText(track.course)
    return normalizeGradeText(track.courseId.ifBlank { track.course }) == normalizeGradeText(grade.courseKey) ||
        (course.isNotEmpty() && course == normalizeGradeText(grade.course.ifBlank { grade.subject }))
}

// How a row under a new id can still be the grade of a track. The website read's row ids hold the mark,
// so a changed mark is a new id that no matcher of the notification diff knows.
private fun sameDayAs(track: MutableTrack, grade: SchoolGrade): Boolean =
    normalizeGradeDate(grade.date).let { it.isNotEmpty() && normalizeGradeDate(track.versions.last().date) == it }

private fun sameNameAs(track: MutableTrack, grade: SchoolGrade): Boolean =
    normalizeGradeText(grade.title).let { it.isNotEmpty() && normalizeGradeText(track.versions.last().title) == it }

private fun sameValueAs(track: MutableTrack, grade: SchoolGrade): Boolean {
    val last = track.versions.last()
    return grade.mark != null && numKey(last.mark) == numKey(grade.mark) && numKey(last.weight) == numKey(grade.weight)
}

/** Same day and title: the mark or weight changed. */
private fun newValueOf(track: MutableTrack, grade: SchoolGrade): Boolean = sameDayAs(track, grade) && sameNameAs(track, grade)

/** Same day, mark and weight: the title changed. */
private fun newNameOf(track: MutableTrack, grade: SchoolGrade): Boolean = sameDayAs(track, grade) && sameValueAs(track, grade)

/** Same title, and the day changed or there never was one. Only for courses that go on: titles repeat every period. */
private fun newDayOf(track: MutableTrack, grade: SchoolGrade): Boolean = sameNameAs(track, grade) &&
    (sameValueAs(track, grade) || (normalizeGradeDate(grade.date).isEmpty() && normalizeGradeDate(track.versions.last().date).isEmpty()))

/** [added] begins in the very read that found [removed] missing, as the same course's grade of that day and name. */
private fun falseRemoval(removed: GradeTrack, added: GradeTrack): Boolean {
    if (removed === added || removed.removedAt == null || removed.removedAt != added.firstSeenAt) return false
    if (removed.courseKey != added.courseKey || removed.hidden || added.hidden) return false
    val before = removed.latest
    val after = added.versions.first()
    val day = normalizeGradeDate(before.date)
    val name = normalizeGradeText(before.title)
    return day.isNotEmpty() && name.isNotEmpty() && day == normalizeGradeDate(after.date) && name == normalizeGradeText(after.title)
}

/** One track of a false "removed + new" pair, under the old id and with every state of both. */
private fun joinedRemoval(removed: GradeTrack, added: GradeTrack): GradeTrack {
    val versions = removed.versions + added.versions.drop(if (sameGradeVersion(removed.latest, added.versions.first())) 1 else 0)
    return added.copy(id = removed.id, title = versions.last().title, date = versions.last().date, firstSeenAt = removed.firstSeenAt, versions = versions)
}

/**
 * Repairs histories of before newValueOf (joinFalseRemovals in schulnetz-logic.mjs): a changed mark under a new
 * row id was stored as one grade deleted and another added by the same read. Joined only where that is certain:
 * exactly one removed and one new track fit each other. Anything else stays as it is, no state is dropped, and a
 * second run finds nothing.
 */
fun joinFalseRemovals(tracks: List<GradeTrack>): List<GradeTrack> {
    var joined = tracks
    while (true) {
        val pair = joined.firstNotNullOfOrNull { removed ->
            val added = joined.filter { falseRemoval(removed, it) }.singleOrNull() ?: return@firstNotNullOfOrNull null
            if (joined.count { falseRemoval(it, added) } != 1) return@firstNotNullOfOrNull null
            // A longer history than is kept would lose states.
            if (removed.versions.size + added.versions.size > GRADE_HISTORY_MAX_VERSIONS) null else removed to added
        } ?: return joined
        val (removed, added) = pair
        joined = joined.filter { it !== added }.map { if (it === removed) joinedRemoval(removed, added) else it }
    }
}

/**
 * Same rules as the server (updateGradeHistory there): a changed mark, weight, title or day appends a
 * version, a row waiting for its mark makes none. The first call (no tracks) seeds one version per grade
 * and removes nothing. [previousGrades] is the list the notification diff compared against.
 *
 * `removedAt` says a grade was deleted, so it is only set when that is the likely reason (a missed
 * deletion is better than an invented one): the read is [trusted] (complete and taken over), the
 * previous list held the grade, its course still lists another grade it held before, and neither the
 * course nor the whole list lost nearly all of them (nearlyAllGone). Else the school started a new
 * period (or the read is not what it looks like), and the track stays as it is: not listed, not
 * deleted. A grade that reappears is its old track again and loses `removedAt`.
 */
fun updateGradeHistory(
    history: List<GradeTrack>,
    previousGrades: List<SchoolGrade>,
    nextGrades: List<SchoolGrade>,
    at: String,
    trusted: Boolean,
): List<GradeTrack> {
    val stored = history.filter { it.versions.isNotEmpty() }
    val tracks = joinFalseRemovals(stored).map { MutableTrack(it) }.toMutableList()
    val next = nextGrades.withoutSummaryGrades()
    val prev = previousGrades.withoutSummaryGrades()
    var seq = stored.maxOfOrNull { Regex("""^g(\d+)$""").find(it.id)?.groupValues?.get(1)?.toIntOrNull() ?: 0 } ?: 0
    fun addTrack(grade: SchoolGrade) {
        seq += 1
        tracks += MutableTrack(
            GradeTrack(
                id = "g$seq", gradeId = grade.id, courseId = grade.courseId, course = grade.course.ifBlank { grade.subject },
                title = grade.title, date = grade.date, firstSeenAt = at, versions = listOf(gradeVersion(grade, at)),
            ),
        )
    }
    if (tracks.isEmpty()) {
        for (grade in next) if (grade.mark != null) addTrack(grade)
        return trimHistory(tracks)
    }

    val live = tracks.filter { it.removedAt == null }
    val asGrade = { track: MutableTrack -> trackAsGrade(track.freeze()) }
    val prevToLive = matchGradeLists(live.map(asGrade), prev).matches
    val nextToPrev = matchGradeLists(prev, next).matches
    val claimed = mutableSetOf<MutableTrack>()
    val found = arrayOfNulls<MutableTrack>(next.size)
    next.indices.forEach { position ->
        val prevIndex = nextToPrev[position]
        val liveIndex = prevIndex?.let { prevToLive[it] }
        val track = liveIndex?.let { live[it] }
        if (track != null) {
            claimed += track
            found[position] = track
        }
    }
    fun direct(grade: SchoolGrade, pool: List<MutableTrack>): MutableTrack? {
        val candidates = pool.filter { it !in claimed }
        val index = matchGradeLists(candidates.map(asGrade), listOf(grade)).matches[0]
        return index?.let { candidates[it] }
    }
    val removed = tracks.filter { it.removedAt != null }
    next.forEachIndexed { position, grade ->
        if (found[position] != null || nextToPrev[position] != null) return@forEachIndexed
        val track = direct(grade, live) ?: direct(grade, removed)
        if (track != null) {
            found[position] = track
            claimed += track
        }
    }

    // What the previous list held, with the course it was listed under: only these can be missing now.
    val listed = LinkedHashMap<MutableTrack, String>()
    prevToLive.forEachIndexed { prevIndex, at -> if (at != null) listed[live[at]] = normalizeGradeText(prev[prevIndex].courseKey) }
    fun unmatchedRows() = next.indices.filter { found[it] == null && nextToPrev[it] == null }
    // Joins unmatched rows to tracks where [same] holds for exactly one of each within a course.
    fun join(pool: Collection<MutableTrack>, same: (MutableTrack, SchoolGrade) -> Boolean) {
        val rows = unmatchedRows().filter { next[it].mark != null }
        val open = pool.filter { it !in claimed }
        fun fits(track: MutableTrack, position: Int) = trackCourseIs(track, next[position]) && same(track, next[position])
        val pairs = rows.mapNotNull { position ->
            val track = open.filter { fits(it, position) }.singleOrNull() ?: return@mapNotNull null
            if (rows.count { fits(track, it) } == 1) position to track else null
        }
        for ((position, track) in pairs) {
            found[position] = track
            claimed += track
        }
    }
    join(live, ::newValueOf)
    join(live, ::newNameOf)

    val known = listed.values.groupingBy { it }.eachCount()
    val gone = listed.filterKeys { it !in claimed }.values.groupingBy { it }.eachCount()
    val listEnded = nearlyAllGone(gone.values.sum(), listed.size)
    fun ended(course: String): Boolean {
        val missing = gone[course] ?: 0
        val all = known.getValue(course)
        return listEnded || missing == all || nearlyAllGone(missing, all)
    }
    join(listed.filterValues { !ended(it) }.keys, ::newDayOf)

    next.forEachIndexed { position, grade ->
        val track = found[position]
        if (track == null) {
            if (grade.mark != null) addTrack(grade)
            return@forEachIndexed
        }
        track.removedAt = null
        track.gradeId = grade.id
        if (grade.mark == null) return@forEachIndexed
        val prevIndex = nextToPrev[position]
        val changed = prevIndex == null || !sameGradeContent(prev[prevIndex], grade)
        val version = gradeVersion(grade, at)
        if (grade.courseId.isNotBlank()) track.courseId = grade.courseId
        grade.course.ifBlank { grade.subject }.takeIf { it.isNotBlank() }?.let { track.course = it }
        if (changed && !sameGradeVersion(track.versions.last(), version)) track.versions += version
        track.title = track.versions.last().title
        track.date = track.versions.last().date
    }

    if (trusted && next.isNotEmpty()) {
        // A row that could be this grade but could not be joined to it leaves the reason open.
        val doubtful = unmatchedRows().map { next[it] }
        for ((track, course) in listed) {
            if (track in claimed || ended(course)) continue
            if (doubtful.any { trackCourseIs(track, it) && (newValueOf(track, it) || newNameOf(track, it)) }) continue
            track.removedAt = at
        }
    }
    return trimHistory(tracks)
}

/** The grades a teacher changed or deleted (changedGradeTracks in schulnetz-logic.mjs). */
fun changedGradeTracks(history: List<GradeTrack>): List<GradeTrack> = history.filter { it.removedAt != null || it.changed }

// JSON as the server sends it (gradeHistory) and as the app stores it per connection.

fun GradeTrack.toJson(): JsonValue.Obj = jsonObject(
    "id" to jsonString(id),
    "gradeId" to jsonString(gradeId),
    "courseId" to jsonString(courseId),
    "course" to jsonString(course),
    "title" to jsonString(title),
    "date" to jsonString(date),
    "firstSeenAt" to jsonString(firstSeenAt),
    "versions" to JsonValue.Arr(versions.map { version ->
        jsonObject(
            "mark" to (version.mark?.let { jsonNumber(it) } ?: jsonNull()),
            "weight" to jsonNumber(version.weight),
            "title" to jsonString(version.title),
            "date" to jsonString(version.date),
            "seenAt" to jsonString(version.seenAt),
        )
    }.toMutableList()),
    "removedAt" to removedAt?.let { jsonString(it) },
    "hidden" to if (hidden) jsonBool(true) else null,
)

fun gradeTracksToJson(tracks: List<GradeTrack>): JsonValue.Arr = JsonValue.Arr(tracks.map { it.toJson() as JsonValue }.toMutableList())

/** Tracks from a server snapshot or the local file; anything not of the known shape is left out. */
fun parseGradeTracks(value: JsonValue?): List<GradeTrack> {
    val items = (value as? JsonValue.Arr)?.items ?: return emptyList()
    return items.mapNotNull { item ->
        val obj = item as? JsonValue.Obj ?: return@mapNotNull null
        val versions = obj.array("versions")?.items.orEmpty().mapNotNull { raw ->
            val version = raw as? JsonValue.Obj ?: return@mapNotNull null
            GradeVersion(
                mark = version.double("mark"),
                weight = version.double("weight") ?: 1.0,
                title = version.string("title").orEmpty(),
                date = version.string("date").orEmpty(),
                seenAt = version.string("seenAt").orEmpty(),
            )
        }
        val id = obj.string("id") ?: return@mapNotNull null
        if (versions.isEmpty()) return@mapNotNull null
        GradeTrack(
            id = id,
            gradeId = obj.string("gradeId").orEmpty(),
            courseId = obj.string("courseId").orEmpty(),
            course = obj.string("course").orEmpty(),
            title = obj.string("title").orEmpty(),
            date = obj.string("date").orEmpty(),
            firstSeenAt = obj.string("firstSeenAt").orEmpty(),
            versions = versions,
            removedAt = obj.string("removedAt")?.takeIf { it.isNotBlank() },
            hidden = obj.bool("hidden") == true,
        )
    }
}

// What the course page needs.

/** The target id of this grade (as gradeTargetId gives it) in one of its versions; the newest by default. */
fun GradeTrack.targetId(version: GradeVersion = latest): String = notifyHash(courseKey, version.date, version.title)

/** Every target id this grade ever had: a hidden (guess-the-grade) grade stays hidden while any is unrevealed. */
fun GradeTrack.targetIds(): Set<String> = (versions.map { targetId(it) } + targetId()).toSet()

/** The history of the listed grade with this target id, or null when it never changed. */
fun gradeTrackFor(history: List<GradeTrack>, targetId: String): GradeTrack? =
    history.firstOrNull { it.removedAt == null && it.changed && it.targetId() == targetId }

/** Grades of one subject Schulnetz no longer lists, most recently removed first. They are in no average. */
fun removedGradeTracks(history: List<GradeTrack>, courseId: String): List<GradeTrack> =
    history.filter { it.removedAt != null && it.courseKey == courseId }.sortedByDescending { it.removedAt }
