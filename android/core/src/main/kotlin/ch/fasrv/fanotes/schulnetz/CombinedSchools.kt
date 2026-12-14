package ch.fasrv.fanotes.schulnetz

import java.time.LocalDate

/*
 * Several schools shown as one: one timetable, one grade list, one widget. Whoever goes to two schools (a vocational
 * school and the Berufsmaturität next to it) has one week, not two.
 *
 * Only the view is combined. Every connection keeps its own snapshot, sign-in, notices and files; what is built here is
 * never stored, sent or compared for news. Ids stay as they are unless two schools really use the same course id; then
 * the later school's id gets a suffix, and [CombinedSchools] translates both ways, so a grade is always revealed,
 * adjusted or archived in the school it belongs to.
 */

/** One connection's share of the combined view. */
data class SchoolPart(val slot: String, val label: String, val snapshot: SchulnetzSnapshot)

/** Entries of one school; the label is empty while only one school is shown. */
data class SchoolGroup<T>(val label: String, val items: List<T>, val slot: String = PRIMARY_SLOT)

class CombinedSchools(val parts: List<SchoolPart>) {
    private class Names(val courses: Map<String, String>, val targets: Map<String, String>, val events: Map<String, String>)

    /** Per slot: own course id and own grade target to the ones of the combined view; only where they differ. */
    private val renamed = HashMap<String, Names>()
    private val courseSlots = LinkedHashMap<String, String>()
    private val targetSlots = HashMap<String, String>()
    private val eventSlots = HashMap<String, String>()
    private val homeworkIds = HashSet<String>()

    val snapshot: SchulnetzSnapshot

    init {
        val shown = parts.map(::translated)
        snapshot = merge(shown)
    }

    private fun translated(part: SchoolPart): SchoolPart {
        val own = part.snapshot
        val keys = buildSet {
            own.grades.mapTo(this) { it.courseKey }
            own.events.mapNotNullTo(this) { it.courseId.ifBlank { null } }
            own.exams.mapNotNullTo(this) { it.courseId.ifBlank { null } }
            own.unreleasedGrades.orEmpty().mapTo(this) { it.courseId }
            own.gradeHistory.mapTo(this) { it.courseKey }
        }.filter { it.isNotBlank() }
        val courses = keys.filter { it in courseSlots }.associateWith { "$it@${part.slot.ifBlank { "1" }}" }
        fun course(key: String) = courses[key] ?: key
        for (key in keys) courseSlots[course(key)] = part.slot
        val targets = HashMap<String, String>()
        val grades = own.grades.map { grade ->
            val next = if (grade.courseKey in courses) grade.copy(courseId = course(grade.courseKey)) else grade
            val target = gradeTargetId(next)
            if (next !== grade) targets[gradeTargetId(grade)] = target
            targetSlots[target] = part.slot
            next
        }
        // Schools number their lessons on their own, so two of them can use the same number.
        val events = (own.events + own.exams).map { it.id }.filter { it.isNotBlank() && it in eventSlots }.associateWith { "$it@${part.slot.ifBlank { "1" }}" }
        renamed[part.slot] = Names(courses, targets, events)
        val seen = HashSet<String>()
        fun event(event: AgendaEvent): AgendaEvent {
            val id = events[event.id] ?: event.id
            seen += id
            return event.copy(id = id, courseId = course(event.courseId), school = part.label)
        }
        val shownEvents = own.events.map(::event)
        val shownExams = own.exams.map(::event)
        seen.forEach { eventSlots[it] = part.slot }
        return part.copy(snapshot = own.copy(
            grades = grades,
            events = shownEvents,
            exams = shownExams,
            homework = own.homework.map { if (homeworkIds.add(it.id)) it else it.copy(id = "${it.id}@${part.slot.ifBlank { "1" }}") },
            absences = own.absences.map { it.copy(school = part.label) },
            gradeHistory = own.gradeHistory.map { if (it.courseKey in courses) it.copy(courseId = course(it.courseKey)) else it },
            unreleasedGrades = own.unreleasedGrades?.map { it.copy(courseId = course(it.courseId)) },
        ))
    }

    private fun merge(shown: List<SchoolPart>): SchulnetzSnapshot {
        if (shown.isEmpty()) return SchulnetzSnapshot()
        val all = shown.map { it.snapshot }
        val read = all.filter { it.fetchedAt.isNotBlank() }
        // A lesson both schools list (one school shows the other's) is there once.
        val events = ArrayList<AgendaEvent>()
        val slots = HashSet<String>()
        for (part in shown) {
            val fresh = part.snapshot.events.filter { !it.isLesson() || sharedLessonKey(it) !in slots }
            fresh.filter { it.isLesson() }.mapTo(slots, ::sharedLessonKey)
            events += fresh
        }
        return SchulnetzSnapshot(
            revision = all.sumOf { it.revision },
            // The oldest read: "last updated" never promises more than the school read longest ago.
            fetchedAt = read.minByOrNull { parseSchulnetzInstant(it.fetchedAt)?.toEpochMilli() ?: Long.MAX_VALUE }?.fetchedAt.orEmpty(),
            profile = all.firstNotNullOfOrNull { it.profile },
            grades = all.flatMap { it.grades },
            events = events,
            exams = all.flatMap { it.exams },
            absences = all.flatMap { it.absences },
            homework = all.flatMap { it.homework },
            messages = all.flatMap { it.messages },
            vacations = vacations(shown),
            konto = all.flatMap { it.konto },
            kontoSaldo = all.map { it.kontoSaldo }.firstOrNull { it.isNotBlank() }.orEmpty(),
            startMessages = all.flatMap { it.startMessages },
            teacherAbsences = all.firstNotNullOfOrNull { it.teacherAbsences },
            readErrors = all.flatMap { it.readErrors }.distinct(),
            weekFetched = all.map { it.weekFetched }.reduce { a, b -> a + b },
            weekRead = all.map { it.weekRead }.reduce { a, b -> a + b },
            weekSpanStart = all.map { it.weekSpanStart }.filter { it.isNotBlank() }.minOrNull().orEmpty(),
            weekSpanEnd = all.map { it.weekSpanEnd }.filter { it.isNotBlank() }.maxOrNull().orEmpty(),
            gradesReadComplete = all.all { it.gradesReadComplete },
            examWeekFetched = all.map { it.examWeekFetched }.reduce { a, b -> a + b },
            gradeParser = all.minOf { it.gradeParser },
            absenceQuota = all.firstNotNullOfOrNull { it.absenceQuota },
            absenceRemaining = all.firstOrNull { it.absenceQuota != null }?.absenceRemaining ?: all.firstNotNullOfOrNull { it.absenceRemaining },
            absenceParser = all.maxOf { it.absenceParser },
            gradeHistory = all.flatMap { it.gradeHistory },
            hiddenTypes = all.flatMap { it.hiddenTypes }.distinct(),
            termineFetchedAt = all.map { it.termineFetchedAt }.filter { it.isNotBlank() }.minOrNull().orEmpty(),
            unreleasedGrades = all.mapNotNull { it.unreleasedGrades }.takeIf { it.isNotEmpty() }?.flatten(),
            partialWeeks = partialWeeks(read),
        )
    }

    /** Weeks one school has read and another one offers but has not read yet. */
    private fun partialWeeks(read: List<SchulnetzSnapshot>): Set<String> {
        if (read.size < 2) return emptySet()
        val weeks = read.flatMap { it.weekRead.keys }.toSet()
        // "today" only matters for a school without known semester dates: the week itself then counts as near.
        return weeks.filterTo(HashSet()) { week ->
            val monday = runCatching { LocalDate.parse(week) }.getOrNull() ?: return@filterTo false
            read.any { lessonWeekCoverage(it, monday, monday) == WeekCoverage.UNREAD }
        }
    }

    /** Holidays every school has stay as they are; holidays of one school alone name it, because the other one has lessons. */
    private fun vacations(shown: List<SchoolPart>): List<SchoolVacation> {
        val out = LinkedHashMap<Triple<String, String, String>, SchoolVacation>()
        for (part in shown) for (vacation in part.snapshot.vacations) {
            val others = shown.filter { it.slot != part.slot && it.snapshot.fetchedAt.isNotBlank() }
            val common = others.all { other -> other.snapshot.vacations.any { overlaps(vacation, it) } }
            val name = if (common || part.label.isBlank()) vacation.name else "${vacation.name} (${part.label})"
            out.putIfAbsent(Triple(name, vacation.start, vacation.end), vacation.copy(name = name))
        }
        return out.values.sortedBy { it.start }
    }

    private fun overlaps(a: SchoolVacation, b: SchoolVacation): Boolean {
        val aStart = eventDate(a.start) ?: return false
        val bStart = eventDate(b.start) ?: return false
        val aEnd = eventDate(a.end) ?: aStart
        val bEnd = eventDate(b.end) ?: bStart
        return !aEnd.isBefore(bStart) && !bEnd.isBefore(aStart)
    }

    private fun sharedLessonKey(event: AgendaEvent): String =
        listOf(eventDay(event), eventClock(event), schulnetzClock(event.end), event.room.trim().lowercase(), event.label.lowercase()).joinToString("|")

    private val first: String get() = parts.firstOrNull()?.slot ?: PRIMARY_SLOT
    private fun slotOfCourse(key: String): String? = courseSlots[key]

    /** [items] by school, in the order of the connections: marks of two schools never share an average. */
    fun <T> bySchool(items: List<T>, courseKey: (T) -> String): List<SchoolGroup<T>> {
        val groups = items.groupBy { slotOfCourse(courseKey(it)) ?: first }
        return parts.mapNotNull { part -> groups[part.slot]?.let { SchoolGroup(part.label, it, part.slot) } }
    }

    /** The school with an absence quota. Only its lessons, exams and reports cost its points. */
    private val quotaSlot: String? = parts.firstOrNull { it.snapshot.absenceQuota != null }?.slot

    /** Points of the quota school, next to the absences of every school. */
    fun absenceTally(): AbsenceTally = absenceTally(pointsSnapshot())

    fun provisionalTally(planned: List<PlannedAbsence>, today: LocalDate): ProvisionalTally {
        val own = quotaSlot?.let { slot -> planned.filter { item -> eventSlots[item.lessonId].let { it == null || it == slot } } } ?: planned
        return provisionalTally(pointsSnapshot(), own, today).copy(items = matchPlanned(planned, snapshot, today))
    }

    private fun pointsSnapshot(): SchulnetzSnapshot = parts.firstOrNull { it.slot == quotaSlot }?.snapshot ?: snapshot

    /** The connection slot a course of the combined view belongs to. */
    fun slotOf(courseKey: String): String? = slotOfCourse(courseKey)

    /** The school a course of the combined view belongs to. */
    fun labelOfCourse(courseKey: String): String = parts.firstOrNull { it.slot == slotOfCourse(courseKey) }?.label.orEmpty()

    /** The connection that holds this grade, and the grade's target id there. Null when no school has it. */
    fun ownTarget(shownTarget: String): Pair<String, String>? {
        val slot = targetSlots[shownTarget] ?: return null
        return slot to (renamed[slot]?.targets?.entries?.firstOrNull { it.value == shownTarget }?.key ?: shownTarget)
    }

    fun shownTarget(slot: String, ownTarget: String): String = renamed[slot]?.targets?.get(ownTarget) ?: ownTarget
    fun shownCourse(slot: String, ownCourse: String): String = renamed[slot]?.courses?.get(ownCourse) ?: ownCourse
    private fun shownEvent(slot: String, own: String): String = renamed[slot]?.events?.get(own) ?: own
    private fun ownEvent(slot: String, shown: String): String = renamed[slot]?.events?.entries?.firstOrNull { it.value == shown }?.key ?: shown
    private fun ownCourse(slot: String, shown: String): String = renamed[slot]?.courses?.entries?.firstOrNull { it.value == shown }?.key ?: shown
    private fun ownTargetIn(slot: String, shown: String): String = renamed[slot]?.targets?.entries?.firstOrNull { it.value == shown }?.key ?: shown

    /** A notice of one connection, with its ids as the combined view knows them. */
    fun shownLink(slot: String, link: NotifyLink): NotifyLink =
        link.copy(ids = link.ids.map { shownTarget(slot, it) }, courseId = shownCourse(slot, link.courseId))

    fun shownBook(slot: String, book: GradeBook): GradeBook = book.copy(
        own = book.own.map { it.copy(courseId = shownCourse(slot, it.courseId)) },
        collective = book.collective.map { it.copy(courseId = shownCourse(slot, it.courseId)) },
        adjustments = book.adjustments.map { it.copy(targetId = shownTarget(slot, it.targetId)) },
        archivedCourseIds = book.archivedCourseIds.map { shownCourse(slot, it) },
    )

    /** The grade books of all schools as one. */
    fun book(stored: Map<String, GradeBook>): GradeBook {
        val shown = parts.map { shownBook(it.slot, stored[it.slot] ?: GradeBook()) }
        return GradeBook(shown.flatMap { it.own }, shown.flatMap { it.collective }, shown.flatMap { it.adjustments }, shown.flatMap { it.archivedCourseIds }.distinct())
    }

    /** [next] (an edited [book]) back to the schools: what a school already had stays there, new entries follow their course. */
    fun splitBook(next: GradeBook, stored: Map<String, GradeBook>): Map<String, GradeBook> {
        val shown = parts.associate { it.slot to shownBook(it.slot, stored[it.slot] ?: GradeBook()) }
        val own = divide(next.own, shown.mapValues { (_, b) -> b.own }, { it.id }) { slotOfCourse(it.courseId) }
        val collective = divide(next.collective, shown.mapValues { (_, b) -> b.collective }, { it.id }) { slotOfCourse(it.courseId) }
        val adjustments = divide(next.adjustments, shown.mapValues { (_, b) -> b.adjustments }, { it.targetId }) { targetSlots[it.targetId] }
        val archived = divide(next.archivedCourseIds, shown.mapValues { (_, b) -> b.archivedCourseIds }, { it }) { slotOfCourse(it) }
        return parts.associate { (slot) ->
            slot to GradeBook(
                own.getValue(slot).map { it.copy(courseId = ownCourse(slot, it.courseId)) },
                collective.getValue(slot).map { it.copy(courseId = ownCourse(slot, it.courseId)) },
                adjustments.getValue(slot).map { it.copy(targetId = ownTargetIn(slot, it.targetId)) },
                archived.getValue(slot).map { ownCourse(slot, it) },
            )
        }
    }

    fun guesses(stored: Map<String, List<HypotheticalGrade>>): List<HypotheticalGrade> =
        parts.flatMap { part -> stored[part.slot].orEmpty().map { it.copy(courseId = shownCourse(part.slot, it.courseId)) } }

    fun splitGuesses(next: List<HypotheticalGrade>, stored: Map<String, List<HypotheticalGrade>>): Map<String, List<HypotheticalGrade>> =
        divide(next, stored, { it.id }) { slotOfCourse(it.courseId) }
            .mapValues { (slot, list) -> list.map { it.copy(courseId = ownCourse(slot, it.courseId)) } }

    fun hidden(stored: Map<String, List<HiddenLesson>>): List<HiddenLesson> = parts.flatMap { part -> stored[part.slot].orEmpty().map { it.copy(eventId = shownEvent(part.slot, it.eventId)) } }.distinctBy { it.id }

    fun splitHidden(next: List<HiddenLesson>, stored: Map<String, List<HiddenLesson>>): Map<String, List<HiddenLesson>> =
        divide(next, stored, { it.id }) { eventSlots[it.eventId] }
            .mapValues { (slot, list) -> list.map { it.copy(eventId = ownEvent(slot, it.eventId)) } }

    fun planned(stored: Map<String, List<PlannedAbsence>>): List<PlannedAbsence> = parts.flatMap { part -> stored[part.slot].orEmpty().map { it.copy(lessonId = shownEvent(part.slot, it.lessonId)) } }.distinctBy { it.id }

    fun splitPlanned(next: List<PlannedAbsence>, stored: Map<String, List<PlannedAbsence>>): Map<String, List<PlannedAbsence>> =
        divide(next, stored, { it.id }) { eventSlots[it.lessonId] }
            .mapValues { (slot, list) -> list.map { it.copy(lessonId = ownEvent(slot, it.lessonId)) } }

    /**
     * Shares [next] out to the schools. An entry a school already holds stays in that school (also when its course is no
     * longer listed), a removed one leaves every school, a new one goes where [home] says, else to the first school.
     */
    private fun <T> divide(next: List<T>, stored: Map<String, List<T>>, key: (T) -> String, home: (T) -> String?): Map<String, List<T>> {
        val had = parts.associate { part -> part.slot to stored[part.slot].orEmpty().mapTo(HashSet(), key) }
        val out = parts.associate { it.slot to ArrayList<T>() }
        for (item in next) {
            val holders = had.filterValues { key(item) in it }.keys
            for (slot in holders.ifEmpty { setOf(home(item)?.takeIf { it in out } ?: first) }) out.getValue(slot) += item
        }
        return out
    }
}
