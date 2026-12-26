package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.CalendarDocument
import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.mergeCalendarMarkdownText
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.planManagedNoteWrite
import ch.fasrv.fanotes.desk.loadCalendarMarkdown
import ch.fasrv.fanotes.desk.locateEmbeddedJsonComment
import ch.fasrv.fanotes.desk.ManagedNoteWrite
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.replaceFanoteEntries
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

/** The calendar and the task list are merged by entry, never by line: nothing one side added or changed is lost. */
class ManagedMergeTest {
    private fun event(id: String, title: String = id, hour: Int = 10, calendar: String = "school") =
        CalendarEvent(id, calendar, title, "2026-05-04T$hour:00", "2026-05-04T${hour + 1}:00", allDay = false)

    private fun note(vararg events: CalendarEvent, document: CalendarDocument = emptyCalendar()) = serializeCalendarMarkdown(document.copy(events = events.toList()))

    private fun merge(base: String?, local: String, remote: String) = mergeManagedText(ManagedKind.CALENDAR, base, local, remote)

    private fun events(text: String?) = parseCalendarMarkdown(assertNotNull(text, "merged")).events

    private fun ids(text: String?) = events(text).map { it.id }

    /** The cases the desktop's tests read too: both apps must merge the same way. */
    @Test
    fun theSharedCasesGiveTheSameResultAsOnTheDesktop() {
        val root = parseJson(File("../../fanotes/scripts/fixtures/calendar-merge-cases.json").readText()) as JsonValue.Obj
        val wrong = ArrayList<String>()
        for ((name, kind, least) in listOf(Triple("cases", ManagedKind.CALENDAR, 46), Triple("homeworkCases", ManagedKind.HOMEWORK, 28))) {
            fun read(text: String): Any =
                if (kind == ManagedKind.CALENDAR) parseCalendarMarkdown(text).copy(around = null) else parseHomeworkMarkdown(text).copy(around = null)
            val cases = root.array(name)!!.items.map { it as JsonValue.Obj }
            assertTrue(cases.size >= least, "${cases.size} $name")
            for (case in cases) for (archived in listOf(false, true)) {
                val (base, local, remote) = listOf("base", "local", "remote").map { case.string(it) }
                val merged = if (archived) mergeAsArchives(kind, base, local!!, remote!!, case.string("entryAt")) else mergeManagedText(kind, base, local!!, remote!!)
                val expected = (case["expected"] as? JsonValue.Obj)?.let { read("${kind.marker}\n${it.stringify()}\n-->\n") }
                val around = merged?.let { text -> locateEmbeddedJsonComment(text, kind.marker)!!.let { text.substring(0, it.start) to text.substring(it.end) } }
                val wanted = case.obj("around")?.let { it.string("before") to it.string("after") }
                if (merged?.let(::read) != expected || (wanted != null && around != wanted)) {
                    wrong += "${case.string("id")} ${case.string("title")}, archive: $archived\n  expected $expected $wanted\n  got      ${merged?.let(::read)} $around"
                }
            }
        }
        assertEquals(emptyList(), wrong)
    }

    /** The same merge with the texts as `note.md` of archives. [entryAt]: the side whose archive has one more entry. */
    private fun mergeAsArchives(kind: ManagedKind, base: String?, local: String, remote: String, entryAt: String?): String? {
        val now = "2026-10-01T10:00:00.000Z"
        val generator = FanoteGenerator("FaNotes", "1", "test")
        val entry = "assets/bild.png"
        fun archive(text: String, side: String? = null): ByteArray {
            val plain = newMarkdownFanote(kind.title, text.toByteArray(), generator, now)
            return if (side == null || side != entryAt) plain else assertNotNull(replaceFanoteEntries(plain, mapOf(entry to byteArrayOf(1, 2, 3)), generator, now))
        }
        val sha = "a".repeat(64)
        val record = base?.let { assertNotNull(parseFanoteBase(assertNotNull(buildFanoteBase(archive(it), sha)), sha)) }
        return mergeManagedFanote(kind, record, archive(local, "local"), archive(remote, "remote"), 0L)?.let { bytes ->
            val merged = openFanote(bytes)
            assertEquals(entryAt != null, merged.has(entry), "the other entry stays")
            merged.read(ENTRY_NOTE_MD).decodeToString()
        }
    }

    @Test
    fun eventsOfBothDevicesAreKeptAndDeletionsHold() {
        val x = event("x")
        val y = event("y")
        val (a, b) = event("a") to event("b")
        assertEquals(listOf("x", "b", "a"), ids(merge(note(x), note(x, a), note(x, b))))
        assertEquals(listOf("x", "b"), ids(merge(note(x, y), note(x), note(x, y, b))), "deleted here, unchanged there")
        assertEquals(12, events(merge(note(x, y), note(x), note(x, event("y", hour = 12)))).single { it.id == "y" }.start.substring(11, 13).toInt(), "deleted here, moved there: kept")
        assertEquals(listOf("x", "b", "y"), ids(merge(null, note(x, y), note(x, b))), "no common version: nothing counts as deleted")
        for (empty in listOf("", "  \n", "# Kalender\n")) {
            assertEquals(listOf("x", "y", "b"), ids(merge(note(x, y), empty, note(x, y, b))))
            assertEquals(listOf("x", "y", "b"), ids(merge(note(x, y), note(x, y, b), empty)))
        }
    }

    @Test
    fun oneEventChangedOnBothSidesIsUnitedOrKeptTwice() {
        val x = event("x", "Test")
        val renamed = events(merge(note(x), note(x.copy(title = "Test Mathe")), note(event("x", "Test", 11)))).single()
        assertEquals("Test Mathe" to "2026-05-04T11:00", renamed.title to renamed.start)
        assertEquals(listOf("x" to "2026-05-04T12:00", "x-2" to "2026-05-04T11:00"), events(merge(note(x), note(event("x", "Test", 11)), note(event("x", "Test", 12)))).map { it.id to it.start })
        assertEquals(listOf("x" to "2026-05-04T11:00", "x-2" to "2026-05-04T10:00"), events(merge(null, note(x), note(event("x", "Test", 11)))).map { it.id to it.start })
        val weekly = x.copy(recurrence = "weekly", exceptionDates = listOf("2026-05-01"))
        fun skip(day: String) = note(weekly.copy(exceptionDates = weekly.exceptionDates + day))
        assertEquals(listOf("2026-05-01", "2026-05-08", "2026-05-15"), events(merge(note(weekly), skip("2026-05-08"), skip("2026-05-15"))).single().exceptionDates)
        // Made from a task: never a second one.
        val hw = event("hw:1")
        assertEquals(listOf("✓" to "2026-05-04T12:00"), events(merge(note(hw), note(hw.copy(title = "✓")), note(event("hw:1", hour = 12)))).map { it.title to it.start })
        assertEquals(listOf("2026-05-04T12:00"), events(merge(note(hw), note(event("hw:1", hour = 11)), note(event("hw:1", hour = 12)))).map { it.start })
        // An exam both devices imported on their own.
        val exam = event("schulnetz-1")
        assertEquals(listOf("14" to "Formelblatt"), events(merge(null, note(exam.copy(location = "12", notes = "Formelblatt")), note(exam.copy(location = "14")))).map { it.location to it.notes })
        assertEquals("R\nL", events(merge(note(), note(exam.copy(notes = "L")), note(exam.copy(notes = "R")))).single().notes)
    }

    @Test
    fun calendarsFollowTheirEvents() {
        val own = emptyCalendar().let { it.copy(calendars = it.calendars + ch.fasrv.fanotes.desk.CalendarDef("c", "Chor", "#123456")) }
        val x = event("x", calendar = "c")
        val z = event("z", calendar = "c")
        val merged = merge(note(x, document = own), note(), note(x, z, document = own))
        assertEquals(listOf("z"), ids(merged))
        assertTrue(parseCalendarMarkdown(merged!!).calendars.any { it.id == "c" })
        fun named(name: String) = own.copy(calendars = own.calendars.map { if (it.id == "c") it.copy(name = name) else it })
        assertNull(merge(note(x, document = own), note(x, document = named("Eins")), note(x, document = named("Zwei"))), "renamed differently")
    }

    @Test
    fun whatCannotBeReadWholeIsNeverMerged() {
        val x = event("x")
        val good = note(x, event("b"))
        val broken = listOf(
            note(x, event("a")).replace("\"id\":\"a\",", ""),
            note(x, event("a")).replace("\"id\":\"a\",", "\"id\":\"x\","),
            note(x, event("a")).replace("\"title\":\"a\"", "\"title\":\" \""),
            note(x, event("a", calendar = "gone")),
            note(x, event("a")).replace("\"start\":\"2026-05-04T10:00\"", "\"start\":\"morgen\""),
            note(x).dropLast(40),
            "Meine Termine\n",
        )
        for (bad in broken) {
            assertNull(merge(note(x), bad, good), bad)
            assertNull(merge(note(x), good, bad), bad)
        }
        // A damaged common version is none.
        assertEquals(listOf("x", "b"), ids(merge(note(x).dropLast(40), note(x), good)))
    }

    @Test
    fun fieldsOfANewerAppAndTheTextAroundTheListStay() {
        val x = event("x").copy(extra = mapOf("f" to "1", "g" to """{"k":[1,"a-->b"]}"""))
        val plain = event("x")
        val merged = merge(note(x), note(plain.copy(title = "neu")), note(x))
        assertEquals("neu" to x.extra, events(merged).single().let { it.title to it.extra })
        assertTrue("a-->b" !in merged!!, "a field never ends the block")
        assertEquals(mapOf("f" to "3"), events(merge(note(plain.copy(extra = mapOf("f" to "1"))), note(plain.copy(extra = mapOf("f" to "2"))), note(plain.copy(extra = mapOf("f" to "3"))))).single().extra)
        // Reading and saving on this device keeps both.
        val own = "Mein Text\n\n" + note(x).replace("\"visible\":true}", "\"visible\":true,\"icon\":\"stern\"}") + "\nDarunter\n"
        val read = parseCalendarMarkdown(own)
        assertEquals(own, serializeCalendarMarkdown(read))
        val saved = serializeCalendarMarkdown(read.copy(events = read.events + event("a")))
        assertTrue(saved.startsWith("Mein Text\n\n# Kalender") && saved.endsWith("-->\n\nDarunter\n") && "\"icon\":\"stern\"" in saved, saved)
        // An older app put its fixed heading over it: that is no edit.
        assertEquals("Mein Text", merge(own, note(plain, event("b")), own)!!.substringBefore('\n'))
        assertNull(merge(own, own.replace("Mein", "Dein"), own.replace("Mein", "Sein")), "text changed on both sides")
        // A task note the user wrote by hand keeps its text when the first task is saved.
        val tasks = serializeHomeworkMarkdown(parseHomeworkMarkdown("# Hausaufgaben\n\n- [ ] Lesen\n").copy(tasks = listOf(HomeworkTask("t", "T"))))
        assertTrue(tasks.startsWith("# Hausaufgaben\n\n- [ ] Lesen\n\n<!-- fanotes-homework-v1\n"), tasks)
        assertEquals(listOf("t"), parseHomeworkMarkdown(tasks).tasks.map { it.id })
    }

    @Test
    fun theTaskListRefusesTheSameWay() {
        fun tasks(vararg ids: String) = serializeHomeworkMarkdown(HomeworkDocument(ids.map { HomeworkTask(it, it, createdAt = "2026-12-01T10:00:00Z", updatedAt = "2026-12-01T10:00:00Z") }))
        fun merged(local: String, remote: String) = mergeManagedText(ManagedKind.HOMEWORK, null, local, remote)
        assertEquals(listOf("b", "a"), parseHomeworkMarkdown(merged(tasks("a"), tasks("b"))!!).tasks.map { it.id })
        assertNull(merged(tasks("a", "c").replace("\"id\":\"c\",", ""), tasks("b")))
        assertNull(merged(tasks("a", "c").replace("\"title\":\"c\"", "\"title\":\"\""), tasks("b")))
        assertEquals(tasks("b"), merged("# Hausaufgaben\n", tasks("b")))
        assertEquals(tasks("a"), merged(tasks("a"), ""))
    }

    @Test
    fun theLineMergeNeverTouchesAList() {
        val base = note(event("x"), event("y")).toByteArray()
        val mine = note(event("x"), event("y"), event("a")).toByteArray()
        val theirs = note(event("b"), event("x"), event("y")).toByteArray()
        assertEquals(listOf("b", "x", "y", "a"), ids(mergeNoteStrict(base, mine, theirs)?.decodeToString()))
        val same = note(event("x")).toByteArray()
        assertSame(theirs, mergeManagedNote(ManagedKind.CALENDAR, base, base, theirs))
        assertSame(theirs, mergeManagedNote(ManagedKind.CALENDAR, same, same, theirs))
    }

    /** A list in a note that also holds ink or text boxes: the lines are not merged then either. */
    @Test
    fun aListBesideInkIsNeverMergedByLine() {
        fun drawn(vararg events: CalendarEvent) = ch.fasrv.fanotes.famd.serializeFamd(note(*events), ch.fasrv.fanotes.famd.emptyFamdPayload("2026-12-25T10:00:00.000Z"), "v1").toByteArray()
        // Far enough apart that a line merge would take both.
        val many = (1..12).map { event("x$it") }.toTypedArray()
        assertNull(mergeNoteStrict(drawn(*many), drawn(event("a"), *many), drawn(*many, event("b"))))
        val text = { body: String -> ch.fasrv.fanotes.famd.serializeFamd(body, ch.fasrv.fanotes.famd.emptyFamdPayload("2026-12-25T10:00:00.000Z"), "v1").toByteArray() }
        assertNotNull(mergeNoteStrict(text("one\ntwo\nthree\nfour\n"), text("ONE\ntwo\nthree\nfour\n"), text("one\ntwo\nthree\nFOUR\n")), "an ordinary note is")
    }

    /** A list written anew joins the account's list. What is not certain is null, and then both files stay. */
    @Test
    fun aNewListJoinsTheServersList() {
        val generator = FanoteGenerator("FaNotes", "1", "test")
        fun archive(text: String) = newMarkdownFanote("Kalender", text.toByteArray(), generator, "2026-12-01T10:00:00.000Z")
        fun text(bytes: ByteArray?, path: String) = assertNotNull(bytes, path).let { if (path.endsWith("fanote")) openFanote(it).read(ENTRY_NOTE_MD).decodeToString() else it.decodeToString() }
        for ((path, stored) in listOf<Pair<String, (String) -> ByteArray>>("Kalender.md" to { it.toByteArray() }, "Kalender.fanote" to ::archive)) {
            val server = stored(note(event("x"), event("y")))
            fun take(local: ByteArray) = takeListInto(ManagedKind.CALENDAR, path, local, server, 0L)
            assertEquals(listOf("x", "y", "new"), ids(text(take(stored(note(event("new")))), path)), path)
            for (nothing in listOf("", "# Kalender\n", note(), note(event("y")))) assertSame(server, take(stored(nothing)), "$path: $nothing")
            assertSame(server, take(ByteArray(0)))
            assertNull(take(stored("Mein Text ohne Kalender\n")), "$path: another note")
            assertNull(take(stored(note(event("new")).dropLast(20))), "$path: cut off")
        }
        val picture = assertNotNull(replaceFanoteEntries(archive(note(event("new"))), mapOf("assets/bild.png" to byteArrayOf(1, 2, 3)), generator, "2026-12-01T10:00:00.000Z"))
        assertNull(takeListInto(ManagedKind.CALENDAR, "Kalender.fanote", picture, archive(note(event("x"))), 0L), "a picture only the new list has")
        val joined = assertNotNull(takeListInto(ManagedKind.CALENDAR, "Kalender.fanote", archive(note(event("new"))), picture, 0L))
        assertTrue(openFanote(joined).has("assets/bild.png"), "the picture of the server's list stays")
    }

    /** The cases the desktop's tests read too, as the text file and as the archive. The entries come in the same order. */
    @Test
    fun theSharedCasesOfANewListGiveTheSameResultAsOnTheDesktop() = sharedCases("cases", 28) { kind, path, _, file ->
        null to takeListInto(kind, path, file("local"), file("server"), 1_790_000_000_000L)
    }

    /** With the mark of a trash or rename still open: a list written anew, or the old one put back. Without it always the old one. */
    @Test
    fun theSharedCasesOfAListPutBackGiveTheSameResultAsOnTheDesktop() = sharedCases("common", 12) { kind, path, case, file ->
        val marked = (case["marked"] as JsonValue.Bool).value
        val anew = isListWrittenAnew(kind, path, case.string("base")!!.toByteArray(), file("local"))
        val expected = (case["anew"] as? JsonValue.Bool)?.value
        val archived = path.endsWith(".fanote")
        val base = file("base")
        val got = if (marked && anew == true) takeListInto(kind, path, file("local"), file("server"), 1_790_000_000_000L)
        else if (archived) mergeManagedFanote(kind, parseFanoteBase(buildFanoteBase(base, sha256Hex(base))!!, sha256Hex(base)), file("local"), file("server"), 1_790_000_000_000L)
        else mergeManagedNote(kind, base, file("local"), file("server"))
        "anew is $anew".takeIf { marked && anew != expected } to got
    }

    /** What nobody can read: an archive says nothing, a common version cannot say that an entry was deleted. */
    @Test
    fun aListThatCannotBeReadIsNeither() {
        val (old, server) = note(event("x"), event("y")).toByteArray() to note(event("x"), event("y"), event("z")).toByteArray()
        assertNull(isListWrittenAnew(ManagedKind.CALENDAR, "Kalender.fanote", old, "PK broken".toByteArray()))
        assertNull(isListWrittenAnew(ManagedKind.CALENDAR, "Kalender.md", old, server.copyOf(server.size - 20)))
        for (unknown in listOf(null, old.copyOf(old.size - 20))) assertEquals(true, isListWrittenAnew(ManagedKind.CALENDAR, "Kalender.md", unknown, server))
    }

    private fun sharedCases(block: String, atLeast: Int, run: (ManagedKind, String, JsonValue.Obj, (String) -> ByteArray) -> Pair<String?, ByteArray?>) {
        val cases = (parseJson(File("../../fanotes/scripts/fixtures/new-list-cases.json").readText()) as JsonValue.Obj).array(block)!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= atLeast, "${cases.size} cases")
        val generator = FanoteGenerator("FaNotes", "1.0.0", "test")
        val wrong = ArrayList<String>()
        for (case in cases) for (archived in listOf(false, true)) {
            val kind = if (case.string("kind") == "calendar") ManagedKind.CALENDAR else ManagedKind.HOMEWORK
            val files = HashMap<String, ByteArray>()
            fun file(side: String) = files.getOrPut(side) { case.string(side)!!.toByteArray().let { if (archived) newMarkdownFanote("Liste", it, generator, "2026-10-01T08:00:00.000Z") else it } }
            fun read(text: String): Any =
                if (kind == ManagedKind.CALENDAR) parseCalendarMarkdown(text).copy(around = null) else parseHomeworkMarkdown(text).copy(around = null)
            val server = file("server")
            val (problem, got) = run(kind, if (archived) ch.fasrv.fanotes.vault.fanoteTwinOf(kind.path) else kind.path, case, ::file)
            val same = when (val expected = case["expected"]) {
                is JsonValue.Obj -> got != null &&
                    read("${kind.marker}\n${expected.stringify()}\n-->\n") == read((if (archived) openFanote(got).read(ENTRY_NOTE_MD) else got).decodeToString())
                else -> when (case.string("expected")) {
                    "server" -> got.contentEquals(server)
                    "refuse" -> got == null
                    else -> error("an unknown expectation: $expected")
                }
            }
            if (!same || problem != null) wrong += "${case.string("id")} ${case.string("title")}${if (archived) " (.fanote)" else ""}: ${problem.orEmpty()} ${if (got == null) "refused" else (if (archived) openFanote(got).read(ENTRY_NOTE_MD) else got).decodeToString()}"
        }
        assertEquals(emptyList(), wrong)
    }

    private fun take(kind: ManagedKind, local: String, server: String) = takeListInto(kind, kind.path, local.toByteArray(), server.toByteArray(), 0L)?.decodeToString()

    /** The same task on both sides: the later change counts. Without one both files stay. */
    @Test
    fun aTaskOfBothListsIsTakenFromTheLaterChange() {
        fun task(id: String, hour: Int?, done: Boolean = false, title: String = id) =
            HomeworkTask(id, title, done = done, createdAt = "2026-12-01T08:00:00Z", updatedAt = hour?.let { "2026-12-01T$it:00:00Z" }.orEmpty())
        fun list(vararg tasks: HomeworkTask) = serializeHomeworkMarkdown(HomeworkDocument(tasks.toList()))
        fun taken(mine: HomeworkTask, theirs: HomeworkTask) = take(ManagedKind.HOMEWORK, list(mine, task("new", 12)), list(theirs, task("other", 9)))?.let(::parseHomeworkMarkdown)?.tasks
        val done = assertNotNull(taken(task("a", 11, done = true), task("a", 10)))
        assertEquals(setOf("a", "other", "new"), done.map { it.id }.toSet())
        assertTrue(done.single { it.id == "a" }.done, "ticked off later in the short list")
        assertEquals("neu", taken(task("a", 11, title = "neu"), task("a", 10, title = "alt"))!!.single { it.id == "a" }.title)
        assertEquals("neu", taken(task("a", 10, title = "alt"), task("a", 11, title = "neu"))!!.single { it.id == "a" }.title)
        assertNull(taken(task("a", 10, done = true), task("a", 10)), "the same time")
        assertNull(taken(task("a", 10, title = "neu"), task("a", 10, title = "alt")), "the same time, another text")
        assertNull(taken(task("a", null, title = "neu"), task("a", 10, title = "alt")), "no time")
        assertNotNull(taken(task("a", 10), task("a", 10)), "the same task")
    }

    /** An event both sides have differently is kept twice, and what the user wrote around the list is never lost. */
    @Test
    fun aNewListLosesNoEventAndNoTextAroundIt() {
        val events = events(take(ManagedKind.CALENDAR, note(event("x", "neu")), note(event("x", "alt"), event("y"))))
        assertEquals(setOf("neu", "alt", "y"), events.map { it.title }.toSet())
        val tasks = serializeHomeworkMarkdown(HomeworkDocument(listOf(HomeworkTask("t", "T", updatedAt = "2026-12-01T10:00:00Z"))))
        for ((kind, list, more) in listOf(Triple(ManagedKind.CALENDAR, note(event("x")), note(event("x"), event("y"))), Triple(ManagedKind.HOMEWORK, tasks, tasks))) {
            val joined = assertNotNull(take(kind, "Oben von mir\n\n$list\nUnten von mir\n", more), "$kind")
            assertTrue(joined.startsWith("Oben von mir\n") && joined.endsWith("Unten von mir\n"), joined)
            assertTrue("Text vom Server" in assertNotNull(take(kind, list, "Text vom Server\n\n$more")))
            // Both sides have a text of their own: null, so the short list stays as a copy.
            assertNull(take(kind, "Oben von mir\n\n$list", "Text vom Server\n\n$more"))
        }
    }

    /** Every new calendar list starts with the three standard calendars. They are not the user's choice. */
    @Test
    fun theStandardCalendarsOfANewListChangeNothing() {
        val own = emptyCalendar().let { it.copy(calendars = listOf(it.calendars[0], it.calendars[1].copy(name = "Gymnasium", color = "#123456"))) }
        val server = note(event("x"), document = own)
        val joined = parseCalendarMarkdown(assertNotNull(take(ManagedKind.CALENDAR, note(event("new")), server)))
        assertEquals(setOf("x", "new"), joined.events.map { it.id }.toSet())
        assertEquals(own.calendars.toSet(), joined.calendars.toSet(), "renamed stays renamed, deleted stays deleted")
        assertEquals(server, take(ManagedKind.CALENDAR, note(), server))
        val work = parseCalendarMarkdown(take(ManagedKind.CALENDAR, note(event("new", calendar = "work")), server)!!)
        assertEquals("Arbeit", work.calendars.single { it.id == "work" }.name, "an event is in it")
    }

    @Test
    fun aScreenSavesItsEventOverAChangedFile() {
        val base = note(event("x"), event("y"))
        val plan = planManagedNoteWrite(note(event("x"), event("y"), event("b")), base, note(event("x"), event("a")), ::loadCalendarMarkdown) { local, disk -> mergeCalendarMarkdownText(base, local, disk) }
        assertEquals(listOf("x", "b", "a"), ids((plan as ManagedNoteWrite.Write).text))
    }
}
