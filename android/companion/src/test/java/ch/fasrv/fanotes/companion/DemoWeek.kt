package ch.fasrv.fanotes.companion

import android.app.Application
import android.os.Looper
import ch.fasrv.fanotes.commute.*
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.schulnetz.*
import ch.fasrv.fanotes.vault.NoteKind
import ch.fasrv.fanotes.vault.VaultNode
import java.io.File
import java.time.LocalDate
import org.robolectric.Shadows.shadowOf

/**
 * The synthetic demo week of the December 2026 redesign (docs/redesign-2026-12): Tuesday 15 December 2026, 09:38 in Zurich.
 * Lessons with one substitution and two cancellations, grades, absences, Mensa menus, one commute route, notes in folders.
 * Synthetic data only. [buildModel] needs the clock on that day (see android/scripts/redesign-shots.sh, which runs under faketime).
 * Nothing here reaches the network: the Mensa store reads the fixture file and never fetches, commute requests are off.
 */
object DemoWeek {
    val today: LocalDate = LocalDate.parse("2026-12-15")
    private fun idle() = shadowOf(Looper.getMainLooper()).idle()

    private val monday = LocalDate.parse("2026-12-14")
    private val slots = listOf("07:45" to "08:30", "08:35" to "09:20", "09:50" to "10:35", "10:40" to "11:25", "11:30" to "12:15", "13:20" to "14:05", "14:10" to "14:55", "15:00" to "15:45")
    private data class C(val name: String, val room: String, val teacher: String)
    private val c = mapOf(
        "D" to C("Deutsch", "104", "M. Keller"), "En" to C("Englisch", "112", "L. Steiner"), "Ma" to C("Mathematik", "201", "R. Weber"),
        "Ph" to C("Physik", "310", "T. Baumann"), "Fr" to C("Französisch", "108", "C. Meier"), "Bio" to C("Biologie", "301", "J. Roth"),
        "Sp" to C("Sport", "Halle B", "D. Frey"), "Ch" to C("Chemie", "305", "K. Brunner"), "Gs" to C("Geschichte", "020", "N. Fischer"),
        "Gg" to C("Geografie", "024", "E. Schmid"), "BG" to C("Bildnerisches Gestalten", "A01", "A. Wyss"), "Mu" to C("Musik", "A10", "H. Bühler"),
        "La" to C("Latein", "022", "B. Vogel"),
    )
    private val week = listOf(
        listOf(0 to "D", 1 to "Ma", 2 to "En", 3 to "En", 4 to "Bio", 5 to "Sp", 6 to "Sp"),
        listOf(0 to "D", 1 to "En", 2 to "Ma", 3 to "Ph", 4 to "Fr", 5 to "Bio", 6 to "Sp"),
        listOf(0 to "D", 1 to "Ch", 2 to "Ma", 3 to "Gs", 5 to "Bio", 6 to "Sp", 7 to "Mu"),
        listOf(0 to "Gg", 1 to "Fr", 2 to "Ma", 3 to "BG", 4 to "BG", 5 to "Mu", 6 to "En"),
        listOf(0 to "Ph", 1 to "Ch", 2 to "D", 3 to "Gs", 4 to "Fr", 5 to "Ma"),
    )

    private fun lesson(day: LocalDate, slot: Int, key: String, status: String = "", comment: String = "", sub: String = ""): AgendaEvent =
        lessonAt(day, slots[slot].first, slots[slot].second, key, "$slot", status, comment, sub)

    private fun lessonAt(day: LocalDate, start: String, end: String, key: String, id: String, status: String = "", comment: String = "", sub: String = ""): AgendaEvent {
        val k = c.getValue(key)
        return AgendaEvent("demo-$day-$id", "${day}T$start:00", "${day}T$end:00", k.name, comment, k.room,
            listOf(if (sub.isNotBlank()) sub else k.teacher), "c-$key", k.name, status, "0_stp", "", k.name, substitute = sub)
    }

    /**
     * The odd variant of the shown week: Wednesday at a special class's odd times (08:15, 09:00, 10:00, 10:45, 12:15),
     * Thursday's two BG periods as one 90-minute lesson, and on Friday a Latin lesson beside Physics (two lanes).
     */
    private fun oddDay(day: LocalDate): List<AgendaEvent>? = when (day.toString()) {
        "2026-12-16" -> listOf(lessonAt(day, "08:15", "09:00", "D", "o1"), lessonAt(day, "09:00", "09:45", "Ch", "o2"), lessonAt(day, "10:00", "10:45", "Ma", "o3"),
            lessonAt(day, "10:45", "11:30", "Gs", "o4"), lessonAt(day, "12:15", "13:00", "Mu", "o5"), lesson(day, 5, "Bio"), lesson(day, 6, "Sp", status = "entfällt", comment = "Halle B gesperrt"))
        "2026-12-17" -> listOf(lesson(day, 0, "Gg"), lesson(day, 1, "Fr"), lesson(day, 2, "Ma"), lessonAt(day, "10:40", "12:15", "BG", "o34"), lesson(day, 5, "Mu"), lesson(day, 6, "En"))
        "2026-12-18" -> listOf(lesson(day, 0, "Ph"), lessonAt(day, "07:45", "08:30", "La", "o0"), lesson(day, 1, "Ch"), lesson(day, 2, "D"), lesson(day, 3, "Gs"), lesson(day, 4, "Fr"), lesson(day, 5, "Ma"))
        else -> null
    }

    private fun exam(day: LocalDate, slot: Int, key: String, topic: String): AgendaEvent {
        val k = c.getValue(key)
        return AgendaEvent("exam-$day-$key", "${day}T${slots[slot].first}:00", "${day}T${slots[slot].second}:00", "${k.name}: $topic", topic, k.room,
            listOf(k.teacher), "c-$key", k.name, "", "exam", "", "Prüfung ${k.name}")
    }

    fun snapshot(odd: Boolean = false): SchulnetzSnapshot {
        val stamp = "2026-12-15T08:31:00Z"
        val weeks = (-2L..5L).map { monday.plusWeeks(it) }
        val lessons = mutableListOf<AgendaEvent>()
        weeks.forEach { w ->
            if (w >= LocalDate.parse("2026-12-21") && w < LocalDate.parse("2027-01-04")) return@forEach
            week.forEachIndexed { d, entries ->
                val day = w.plusDays(d.toLong())
                val special = if (odd) oddDay(day) else null
                if (special != null) { lessons += special; return@forEachIndexed }
                entries.forEach { (slot, key) ->
                    lessons += when {
                        day.toString() == "2026-12-15" && slot == 3 -> lesson(day, slot, key, comment = "Vertretung", sub = "S. Huber")
                        day.toString() == "2026-12-15" && slot == 4 -> lesson(day, slot, key, status = "entfällt", comment = "Lektion fällt aus")
                        day.toString() == "2026-12-16" && slot == 6 -> lesson(day, slot, key, status = "entfällt", comment = "Halle B gesperrt")
                        else -> lesson(day, slot, key)
                    }
                }
            }
        }
        val exams = listOf(
            exam(LocalDate.parse("2026-12-18"), 1, "Ch", "Säuren und Basen"),
            exam(LocalDate.parse("2027-01-12"), 2, "En", "Unit 5 und 6"),
            exam(LocalDate.parse("2027-01-19"), 3, "Gs", "Industrialisierung"),
            exam(LocalDate.parse("2026-12-08"), 2, "Ma", "Funktionen"),
        )
        fun g(key: String, i: Int, title: String, date: String, mark: Double, w: Double = 1.0): SchoolGrade {
            val k = c.getValue(key)
            return SchoolGrade("g-$key-$i", k.name, "c-$key", k.name, title, date, mark, w, true, null, "")
        }
        val grades = listOf(
            g("D", 1, "Aufsatz", "2026-09-18", 4.5), g("D", 2, "Lektüretest", "2026-11-12", 4.5),
            g("En", 1, "Vocabulary Test", "2026-09-24", 5.0), g("En", 2, "Essay", "2026-11-05", 5.0),
            g("Fr", 1, "Test 1", "2026-09-30", 4.0), g("Fr", 2, "Test 2", "2026-11-25", 4.0),
            g("Ma", 1, "Test 1", "2026-09-10", 4.0), g("Ma", 2, "Test 2", "2026-10-08", 3.0),
            g("Ma", 3, "Prüfung Funktionen", "2026-12-08", 3.75, 2.0), g("Ma", 4, "Kurztest Integrale", "2026-12-11", 3.5, 0.5),
            g("Bio", 1, "Zelle", "2026-10-01", 4.5), g("Bio", 2, "Genetik", "2026-11-26", 4.75),
            g("Ch", 1, "Atombau", "2026-09-17", 4.0), g("Ch", 2, "Bindungen", "2026-11-19", 4.25),
            g("Ph", 1, "Kinematik", "2026-10-15", 4.5), g("Ph", 2, "Dynamik", "2026-12-03", 4.5),
            g("Gs", 1, "Revolutionen", "2026-10-22", 5.0), g("Gs", 2, "Quellenarbeit", "2026-12-01", 5.25),
            g("Gg", 1, "Klima", "2026-10-29", 4.5), g("Gg", 2, "Karten", "2026-12-02", 4.25),
            g("BG", 1, "Perspektive", "2026-11-04", 4.5),
            g("Mu", 1, "Rhythmus", "2026-10-06", 4.0), g("Mu", 2, "Gehörbildung", "2026-11-30", 4.25),
        )
        val absences = listOf(
            SchoolAbsence("a1", "2026-12-11", "2026-12-11", "10:40", "11:25", "Geschichte", "", false, false, "offen", excuseUntil = "2026-12-18", pending = true),
            SchoolAbsence("a2", "2026-12-11", "2026-12-11", "11:30", "12:15", "Französisch", "", false, false, "offen", excuseUntil = "2026-12-18", pending = true),
            SchoolAbsence("a3", "2026-11-24", "2026-11-24", "07:45", "09:20", "Deutsch", "Krankheit", true, true, "gebucht", points = 2.0),
            SchoolAbsence("a4", "2026-11-03", "2026-11-03", "13:20", "14:55", "Sport", "Arzttermin", true, true, "gebucht", points = 1.0),
            SchoolAbsence("a5", "2026-10-14", "2026-10-14", "08:35", "09:20", "Mathematik", "Verspätung", false, true, "gebucht", points = 1.0),
        )
        val homework = listOf(
            SchoolHomework("hw1", "Arbeitsblatt Säuren", "Aufgaben 1 bis 6", "2026-12-17", "c-Ch", "Chemie"),
            SchoolHomework("hw2", "Kapitel 4 und 5 lesen", "Für die Diskussion", "2026-12-16", "c-D", "Deutsch"),
        )
        return SchulnetzSnapshot(
            revision = 7, fetchedAt = stamp, profile = SchoolProfile("demo", "Lea", "Muster", "K26b", ""),
            grades = grades, events = lessons, exams = exams, absences = absences, homework = homework,
            // Mathematik has a grade the school entered but has not released yet; Sport has no visible grade at all yet.
            unreleasedGrades = listOf(
                UnreleasedGrade("c-Ma", "Mathematik", "Kurztest Folgen", "2026-12-14"),
                UnreleasedGrade("c-Sp", "Sport"),
            ),
            messages = listOf(
                SchoolMessage("m1", "Weihnachtskonzert", "Donnerstag, 17. Dezember, 19:00 in der Aula.", "2026-12-14T10:00:00Z"),
                SchoolMessage("m2", "Sporthalle B gesperrt", "Am Mittwoch fällt der Sportunterricht in Halle B aus.", "2026-12-15T07:10:00Z"),
            ),
            vacations = listOf(SchoolVacation("v1", "Weihnachtsferien", "2026-12-19", "2027-01-03")),
            weekFetched = weeks.associate { it.toString() to stamp }, weekRead = weeks.associate { it.toString() to stamp },
            examWeekFetched = weeks.associate { it.toString() to stamp },
            weekSpanStart = weeks.first().toString(), weekSpanEnd = weeks.last().plusDays(4).toString(),
            absenceQuota = 12.0, absenceRemaining = 6.0, absenceParser = ABSENCE_PARSER_VERSION,
            teacherAbsences = TeacherAbsenceDay("2026-12-15", absent = listOf("M. Frei", "S. Kunz", "P. Moser"), excursion = listOf("A. Graf")),
        )
    }

    private val mensaWeek = mapOf(
        "2026-12-14" to listOf(Triple("Spaghetti Bolognese", "Reibkäse, Blattsalat", "Fleisch") to 8.5, Triple("Gemüselasagne", "Tomatensauce, Blattsalat", "Vegi") to 8.0),
        "2026-12-15" to listOf(Triple("Älplermagronen", "Mit Apfelmus und Röstzwiebeln", "Fleisch") to 8.5, Triple("Linsen-Dal", "Basmatireis, Joghurt", "Vegi") to 8.0, Triple("Salatteller", "Saisonsalat", "Salat") to 7.5),
        "2026-12-16" to listOf(Triple("Pouletgeschnetzeltes", "Rahmsauce, Nudeln", "Fleisch") to 9.0, Triple("Gemüsecurry", "Reis, Kokosmilch", "Vegi") to 8.0, Triple("Salatteller", "Saisonsalat", "Salat") to 7.5),
        "2026-12-17" to listOf(Triple("Fischknusperli", "Remoulade, Kartoffeln", "Fisch") to 9.0, Triple("Falafel", "Hummus, Fladenbrot", "Vegi") to 8.0),
        "2026-12-18" to listOf(Triple("Weihnachtsmenü", "Braten, Rotkraut, Spätzli", "Fleisch") to 10.0, Triple("Spinatknödel", "Brauner Butter, Parmesan", "Vegi") to 8.5),
    )

    fun mensaJson(): String {
        val days = mensaWeek.entries.joinToString(",") { (day, menus) ->
            val list = menus.joinToString(",") { (m, price) -> """{"name":"${m.first}","description":"${m.second}","label":"${m.third}","price":${price + 3},"studentPrice":$price}""" }
            """{"date":"$day","closed":false,"note":"","menus":[$list]}"""
        }
        return """{"fetchedAt":"2026-12-15T07:00:00Z","stale":false,"days":[$days]}"""
    }

    fun commuteFiles(): Pair<String, String> {
        val route = Route("r-home", "Zuhause", Stop("8590001", "Kantonsschule", StopType.BUS), Stop("8500002", "Seedorf, Post", StopType.BUS),
            emptyList(), Schedule(ScheduleMode.LAST_LESSON, bufferMinutes = 5), null, true)
        val routes = commuteBody(listOf(route), CommuteSettings())
        fun s(clock: String) = "\"2026-12-15T$clock:00+01:00\""
        fun pt(name: String, t: String, p: String = t, delay: Int = 0, platform: String = "") =
            """{"name":"$name","stopId":"1","time":${s(t)},"planned":${s(p)},"delay":$delay,"platform":"$platform","platformChanged":false}"""
        fun trip(id: String, dep: String, depReal: String, delay: Int, change: String, sDep: String, arr: String, arrReal: String, status: String, first: Int, second: Int) = """
            {"id":"$id","departure":${s(depReal)},"arrival":${s(arrReal)},"plannedDeparture":${s(dep)},"plannedArrival":${s(arr)},
            "depDelay":$delay,"arrDelay":$delay,"minutes":36,"transfers":1,"status":"$status",
            "legs":[{"kind":"ride","line":"7","category":"B","type":"bus","direction":"Aarau, Bahnhof","fgColor":"fff","bgColor":"039",
               "from":${pt("Kantonsschule", depReal, dep, delay, "B")},"to":${pt("Aarau, Bahnhof", change, change, delay)},"occupancy":null,"cancelled":false,"notes":[],"minutes":11},
              {"kind":"walk","from":${pt("Aarau, Bahnhof", change)},"to":${pt("Aarau", change)},"minutes":4},
              {"kind":"ride","line":"S12","category":"S","type":"train","direction":"Seedorf","fgColor":"fff","bgColor":"e2001a",
               "from":${pt("Aarau", sDep, sDep, 0, "3")},"to":${pt("Seedorf, Post", arrReal, arr, delay, "2")},"occupancy":{"first":$first,"second":$second},"cancelled":false,"notes":[],"minutes":17}],
            "changes":[{"at":"Aarau","minutes":4,"plannedMinutes":4,"broken":false,"tight":false}],
            "occupancy":{"first":$first,"second":$second},"issues":[],"quietest":false}"""
        val trips = listOf(
            trip("t1", "15:04", "15:06", 2, "15:17", "15:21", "15:40", "15:42", "delayed", 1, 2),
            trip("t2", "15:19", "15:19", 0, "15:30", "15:36", "15:55", "15:55", "ok", 1, 1),
            trip("t3", "15:34", "15:34", 0, "15:45", "15:51", "16:10", "16:10", "ok", 1, 2),
            trip("t4", "15:49", "15:49", 0, "16:00", "16:06", "16:25", "16:25", "ok", 2, 3),
        ).joinToString(",")
        val board = """{"boards":[{"routeId":"r-home","target":{"kind":"lastLesson","at":${s("15:00")},"timeType":"depart","lesson":{"start":${s("14:10")},"end":${s("14:55")},"label":"Sport"},"lessonChange":"none","plannedAt":null},
            "trips":[$trips],"alternatives":[],"viaDropped":false,"updatedAt":${s("09:36")},"stale":false}],"provider":{"name":"search.ch","occupancy":"train-class","formation":false}}"""
        return routes to board
    }

    fun buildModel(app: Application, odd: Boolean = false): CompanionModel {
        check(LocalDate.now().toString() == "2026-12-15") { "run under faketime: today is ${LocalDate.now()}" }
        slotFile(app, PRIMARY_SLOT, "schulnetz-snapshot.json").writeText(snapshot(odd).toNormalizedJson())
        app.getSharedPreferences("fanotes-companion", android.content.Context.MODE_PRIVATE).edit().putBoolean("school-linked", true).commit()
        File(app.filesDir, "mensa.json").writeText(mensaJson())
        val (commuteState, commuteBoard) = commuteFiles()
        File(app.filesDir, "commute").also { dir -> dir.mkdirs(); File(dir, CommuteStore.STATE_FILE).writeText(commuteState); File(dir, CommuteStore.BOARD_FILE).writeText(commuteBoard) }
        val graph = CompanionGraph(app)
        graph.commuteRequestsAllowed = false
        // The Mensa page and Heute ask for a refresh; this store only reads the fixture file.
        graph.mensaStoreOverride = MensaStore(File(app.filesDir, "mensa.json"), fetch = { null })
        val waitStart = System.currentTimeMillis()
        while (!graph.snapshotReady.value && System.currentTimeMillis() - waitStart < 20_000) { idle(); Thread.sleep(10) }
        graph.saveDeskPrefs(ch.fasrv.fanotes.schulnetz.DeskPrefs(theme = "system", showMensa = true, showTeacherAbsences = true, showPluspunkte = true))
        fun task(id: String, title: String, subject: String, due: String, done: Boolean = false, notes: String = "", priority: String = "normal") =
            graph.saveHomeworkTask(HomeworkTask(id = id, title = title, subject = subject, dueDate = due, done = done, notes = notes, priority = priority, createdAt = "2026-12-01T08:00:00Z"))
        task("t1", "Übungsblatt 4 lösen", "Mathematik", "2026-12-15")
        task("t2", "Vokabeln Unit 5 lernen", "Englisch", "2026-12-16")
        task("t3", "Lesejournal Kapitel 3", "Deutsch", "2026-12-14")
        task("t4", "Lernkarten Säuren und Basen", "Chemie", "2026-12-17", priority = "high")
        task("t5", "Referat Industrialisierung vorbereiten", "Geschichte", "2027-01-12", notes = "Folien und Handout")
        task("t6", "Bild fertig malen", "Bildnerisches Gestalten", "2026-12-11", done = true)
        graph.markOnboardingSeen(); graph.setLocalAccess(true)
        val model = CompanionModel(graph)
        val readyStart = System.currentTimeMillis()
        while ((!model.schoolReady || model.loading || model.tasks.isEmpty()) && System.currentTimeMillis() - readyStart < 20_000) { idle(); Thread.sleep(10) }
        model.mensa = graph.mensaStore.cached()
        val commuteBy = System.currentTimeMillis() + 10_000
        while (!model.commute.loaded && System.currentTimeMillis() < commuteBy) { idle(); Thread.sleep(10) }
        // Library: three folders and recent notes, with Markdown bodies so the rows show excerpts.
        val h = 3_600_000L
        val now = System.currentTimeMillis()
        fun note(path: String, body: String, age: Long): VaultNode {
            val f = model.graph.root.resolve(path); f.parentFile?.mkdirs(); f.writeText(body)
            return VaultNode(path.substringAfterLast('/').removeSuffix(".md"), path, NoteKind.MARKDOWN, now - age)
        }
        val ma = listOf(note("Mathematik/Integralrechnung.md", "# Integralrechnung\nStammfunktion, bestimmtes Integral und Flächen zwischen Kurven.", h),
            note("Mathematik/Funktionen.md", "# Funktionen\nDefinitionsbereich, Nullstellen, Symmetrie.", 9 * 24 * h))
        val de = listOf(note("Deutsch/Lesejournal.md", "# Lesejournal\nKapitel 1 bis 3: erste Eindrücke und Fragen.", 2 * 24 * h))
        val ch = listOf(note("Chemie/Säuren und Basen.md", "# Säuren und Basen\npH-Wert, Neutralisation, Indikatoren.", 5 * h))
        val loose = listOf(
            note("Projektwoche.md", "# Projektwoche\nIdeen sammeln: Stadtführung, Kurzfilm, Podcast.", 26 * h),
            note("Leseliste.md", "# Leseliste\nDürrenmatt, Frisch, Keller.", 3 * 24 * h),
            note("Ferienplan.md", "# Ferienplan\nWas ich in den Weihnachtsferien lernen will.", 6 * 24 * h),
        )
        val folders = listOf(
            VaultNode("Mathematik", "Mathematik", NoteKind.FOLDER, now - h, ma),
            VaultNode("Chemie", "Chemie", NoteKind.FOLDER, now - 5 * h, ch),
            VaultNode("Deutsch", "Deutsch", NoteKind.FOLDER, now - 2 * 24 * h, de),
        )
        model.tree = folders + loose
        model.notes = folders + loose
        model.notesAccount = true
        return model
    }
}
