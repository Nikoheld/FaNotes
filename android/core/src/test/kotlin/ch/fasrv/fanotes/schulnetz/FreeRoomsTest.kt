package ch.fasrv.fanotes.schulnetz

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

class FreeRoomsTest {
    private val root = parseJson(checkNotNull(javaClass.getResource("/schulnetz/free-rooms-cases.json")).readText()) as JsonValue.Obj
    private val occupancy = checkNotNull(parseRoomOccupancy(root.fields["occupancy"]!!.stringify()))

    private fun strings(value: JsonValue?): List<String> = (value as? JsonValue.Arr)?.items.orEmpty().map { (it as JsonValue.Str).value }
    private fun ref(l: FreeLessonRef?) = if (l == null) "-" else "${l.subject}@${l.start}-${l.end}"
    private fun line(r: FreeRoom) = listOf(r.meta.room, r.from, r.until, r.minutes, ref(r.before), ref(r.after), if (r.wholeDay) "day" else "", r.guess?.let(::ref) ?: "").joinToString("|")

    private fun vacations(value: JsonValue?): List<SchoolVacation> = (value as? JsonValue.Arr)?.items.orEmpty().map {
        val o = it as JsonValue.Obj
        SchoolVacation(o.string("id")!!, o.string("name")!!, o.string("start")!!, o.string("end")!!)
    }

    private fun absences(value: JsonValue?): TeacherAbsenceDay? = (value as? JsonValue.Obj)?.let {
        TeacherAbsenceDay(it.string("day")!!, strings(it["absent"]), strings(it["excursion"]))
    }

    /** The same cases run in kanti-web/test/freeRooms.test.ts, so app and web list the same rooms. */
    @Test
    fun sharedCasesFindTheSameRooms() {
        val cases = (root.fields["cases"] as JsonValue.Arr).items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 20)
        for (case in cases) {
            val name = case.string("name")!!
            val q = case.obj("query")!!
            val query = FreeRoomsQuery(
                day = q.double("day")!!.toInt(), from = q.string("from")!!, to = q.string("to")!!,
                minPartial = q.double("minPartial")?.toInt() ?: 20, date = q.string("date").orEmpty(),
                vacations = vacations(q["vacations"]), absences = absences(q["absences"]),
            )
            val f = case.obj("filter")
            val filter = FreeRoomsFilter(
                areas = strings(f?.get("areas")).toSet(), floors = (f?.array("floors")?.items.orEmpty().map { (it as JsonValue.Num).value.toInt() }).toSet(),
                types = strings(f?.get("types")).toSet(), minMinutes = f?.double("minMinutes")?.toInt() ?: 0, search = f?.string("search").orEmpty(),
                favourites = strings(f?.get("favourites")).toSet(), onlyFavourites = f?.bool("onlyFavourites") ?: false, hidden = strings(f?.get("hidden")).toSet(),
            )
            val result = findFreeRooms(occupancy, query, filter)
            val expect = case.obj("expect")!!
            assertEquals(expect.string("holiday"), result.holiday, name)
            assertEquals(strings(expect["free"]), result.free.map(::line), "$name free")
            assertEquals(strings(expect["partial"]), result.partial.map(::line), "$name partial")
            assertEquals(strings(expect["likely"]), result.likely.map(::line), "$name likely")
        }
    }

    @Test
    fun sharedRoomMetaAndSlots() {
        assertEquals(strings(root.fields["meta"]), occupancy.rooms.map { roomMeta(it) }.map { "${it.room}|${it.area}|${it.floor ?: ""}|${it.type}" })
        assertEquals(strings(root.fields["slots"]), lessonSlots(occupancy).map { "${it.start}-${it.end}" })
        val facets = roomFacets(occupancy)
        assertEquals(listOf("A", "N", "WED", "#", "*"), facets.areas)
        assertEquals(listOf(0, 1, 2, 3), facets.floors)
        assertEquals(listOf("classroom", "sport", "lab", "music", "art"), facets.types)
    }

    @Test
    fun presetsAndDays() {
        val slots = lessonSlots(occupancy)
        assertEquals("09:30" to "10:15", slotWindow(slots, 2, 2))
        assertEquals("08:35" to "10:15", slotWindow(slots, 2, 1))
        assertEquals("10:00" to "10:01", nowWindow(600))
        assertEquals("09:30", nextSlot(slots, 9 * 60 + 10)?.start)
        assertNull(nextSlot(slots, 15 * 60))
        assertEquals("13:00" to "17:00", afternoonWindow(slots))
        assertEquals(1, defaultFreeRoomsDay(LocalDate.of(2026, 11, 28)))
        assertEquals(3, defaultFreeRoomsDay(LocalDate.of(2026, 11, 25)))
        // Weekend: the next Monday.
        assertEquals(LocalDate.of(2026, 11, 30), freeRoomsDate(LocalDate.of(2026, 11, 28), 1))
        assertEquals(LocalDate.of(2026, 11, 25), freeRoomsDate(LocalDate.of(2026, 11, 25), 3))
        assertEquals(slotWindow(emptyList(), 0, 0), null)
        assertEquals(12, lessonSlots(RoomOccupancy()).size)
    }

    @Test
    fun nowWindowFindsRoomsWithoutARunningLesson() {
        val result = findFreeRooms(occupancy, FreeRoomsQuery(1, "09:00", "09:01"))
        assertTrue("N302" !in result.free.map { it.meta.room })
        assertTrue("N301" in result.free.map { it.meta.room })
    }

    @Test
    fun parsesTheServerAnswerAndDropsBadParts() {
        assertNull(parseRoomOccupancy("nope"))
        assertNull(parseRoomOccupancy("{}"))
        val parsed = parseRoomOccupancy("""{"semester":"S","rooms":[{"room":"../x","lessons":[]},{"room":"B1","lessons":[{"day":9,"start":"07:45"},{"day":1,"start":"7:45"},{"day":2,"start":"07:45","end":"","class":"G26A","subject":"deu","teacher":"X"}]}]}""")
        assertNotNull(parsed)
        assertEquals(listOf("B1"), parsed.rooms.map { it.room })
        assertEquals(1, parsed.rooms[0].lessons.size)
    }

    @Test
    fun teacherShortsMatchListedNamesOnlyWhenBothPartsFit() {
        assertTrue(teacherIsAbsent("MusAn", listOf("Muster Anna")))
        assertTrue(teacherIsAbsent("MusAn", listOf("Anna Muster")))
        assertTrue(teacherIsAbsent("MüsAn/MusAn", listOf("Muster Anna", "Müster Anne")))
        assertFalse(teacherIsAbsent("MusAn", listOf("Muster Peter")))
        assertFalse(teacherIsAbsent("MusAn/TstBb", listOf("Muster Anna")))
        assertFalse(teacherIsAbsent("", listOf("Muster Anna")))
        assertFalse(teacherIsAbsent("MusAn", emptyList()))
    }
}
