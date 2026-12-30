package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.jsonString
import ch.fasrv.fanotes.json.parseJson
import java.nio.file.Files
import java.text.Normalizer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Whose `X.famd` is when a PDF and a text note have one name (FANOTE_FORMAT.md 11.3): the cases the desktop checks too
 * (`check-fanote-owner.mjs`). Checks that the file is well formed and that every expected answer follows from the rule as
 * written ([byRule], a reference for the test, not app code). It only PRINTS where today's conversion answers differently.
 * Synthetic data only.
 */
class FamdOwnerCasesTest {
    private val data = parseJson(java.io.File("../../fanotes/scripts/fixtures/famd-owner-cases.json").readText()) as JsonValue.Obj
    private val cases = data.objects("cases")

    private fun JsonValue.Obj.objects(key: String) = array(key)!!.items.map { it as JsonValue.Obj }
    private fun JsonValue.Obj.strings(key: String) = array(key)?.items.orEmpty().map { (it as JsonValue.Str).value }
    private fun JsonValue.Obj.number(key: String) = (fields[key] as? JsonValue.Num)?.value?.toInt()

    private class Note(val file: String, val text: String)

    private val order = listOf("md", "markdown", "fanote")
    private fun extensionOfName(name: String) = name.substringAfterLast('.').lowercase()
    private fun notesOf(entry: JsonValue.Obj) = entry.objects("notes").map { Note(it.string("file")!!, it.string("text")!!) }
        .sortedBy { order.indexOf(extensionOfName(it.file)) }
    private fun famdName(entry: JsonValue.Obj): String = entry.obj("famd")?.string("file")
        ?: ((notesOf(entry).firstOrNull()?.file ?: entry.string("pdf")!!).substringBeforeLast('.') + ".famd")

    // The rule of 11.3, step by step.

    private fun plain(text: String) = text.replace("\r\n", "\n").trim { it.isWhitespace() || it == '\uFEFF' }
    private fun typedText(text: String) = plain(text.replace(Regex("""<!--\s*fanotes-[\s\S]*?-->"""), ""))
    private fun inkLines(text: String) = Regex("""<!--\s*fanotes-ink:([a-zA-Z0-9_-]{1,96})\s*-->""").findAll(text).map { it.groupValues[1] }.toList()

    private data class Answer(val owner: String, val step: Int, val note: String? = null, val noteSide: String? = null)

    private fun byRule(entry: JsonValue.Obj): Answer {
        val notes = notesOf(entry)
        val famd = entry.obj("famd")
        val pdfHere = entry.string("pdf") != null
        fun note(step: Int, file: String) = Answer("note", step, file)
        fun pdf(step: Int) = Answer("pdf", step)
        fun unclear(step: Int) = Answer("unclear", step)
        val text = famd?.string("text").orEmpty()
        val ids = inkLines(text) + listOfNotNull(famd?.string("inkId"))
        val claim = if (famd == null) null else notes.firstOrNull { plain(it.text).isNotEmpty() && plain(it.text) == plain(text) }
            ?: notes.firstOrNull { note -> inkLines(note.text).any { it in ids } }
        if (entry.strings("unreadable").isNotEmpty()) return unclear(1)
        // A transfer alone does not take the file on disk from the note that claims it.
        if (entry.strings("pending").isNotEmpty()) return if (claim == null) unclear(1) else Answer("unclear", 1, claim.file, "note")
        if (famd == null) return if (notes.isEmpty()) pdf(2) else note(2, notes.first().file)
        if (claim != null) return note(3, claim.file)
        if (notes.isEmpty()) return if (pdfHere) pdf(4) else note(4, famdName(entry))
        if (famd.number("pdfFrame") != null && (typedText(text).isEmpty() || !pdfHere)) return pdf(5)
        if (!pdfHere) return note(6, notes.first().file)
        if (typedText(text).isNotEmpty()) return unclear(7)
        if (notes.any { typedText(it.text).isEmpty() }) return unclear(8)
        if (famd.bool("pdfLayout") == true) return pdf(9)
        return unclear(10)
    }

    /** [answer] and what follows from it, in the shape of `expect`. */
    private fun consequences(entry: JsonValue.Obj, answer: Answer): Map<String, Any?> {
        val pdfHere = entry.string("pdf") != null
        val unreadable = entry.strings("unreadable").isNotEmpty()
        val hasNote = notesOf(entry).isNotEmpty()
        val outcome = when {
            unreadable -> "unreadable"
            answer.noteSide == "note" -> "pending-claimed"
            answer.owner == "unclear" -> "unclear"
            answer.owner == "pdf" -> if (!pdfHere) "pdf-not-here" else if (hasNote) "pdf" else "no-note"
            else -> if (pdfHere) "note" else "no-pdf"
        }
        val famd = entry.obj("famd")
        val marks = famd != null && (famd.strings("holds").isNotEmpty() || "<!-- fanotes-pdf-marks-" in famd.string("text")!!)
        val pdfSays = if (!pdfHere || answer.owner == "pdf") null else if (unreadable || marks) "maybe-hidden" else "name-taken"
        val noteSays = if (answer.owner == "pdf" && hasNote) (if (pdfHere) "pdf-has-name" else "pdf-not-here") else null
        return mapOf("owner" to answer.owner, "noteSide" to answer.noteSide, "note" to answer.note, "step" to answer.step, "outcome" to outcome, "pdfSays" to pdfSays, "noteSays" to noteSays)
    }

    private fun expected(entry: JsonValue.Obj): Map<String, Any?> {
        val expect = entry.obj("expect")!!
        return mapOf(
            "owner" to expect.string("owner"), "noteSide" to expect.string("noteSide"), "note" to expect.string("note"), "step" to expect.number("step"),
            "outcome" to expect.string("outcome"), "pdfSays" to expect.string("pdfSays"), "noteSays" to expect.string("noteSays"),
        )
    }

    private val operations = linkedMapOf(
        "show" to setOf("famd", "record", "none"),
        "writeText" to setOf("md+famd", "md"),
        "write" to setOf("famd", "copy-then-famd", "blocked", "refused"),
    ).apply {
        for (name in listOf("rename", "move", "delete", "trash", "duplicate", "convert", "import", "share")) {
            put(name, setOf("with-famd", "alone", "copy-then-with-famd", "copy-then-alone", "waits", "refused"))
        }
    }

    @Test
    fun theCaseFileIsWellFormed() {
        val outcomes = data.obj("outcomes")!!
        for ((name, row) in outcomes.fields) {
            val sides = (row as JsonValue.Obj).fields
            assertEquals(setOf("note", "pdf"), sides.keys, name)
            for ((side, value) in sides) {
                if (value !is JsonValue.Obj) continue
                // A PDF has no text of its own to type into.
                assertEquals(operations.keys.filter { side == "note" || it != "writeText" }, value.fields.keys.toList(), "$name.$side")
                for (operation in value.fields.keys) assertTrue(value.string(operation) in operations.getValue(operation), "$name.$side.$operation")
            }
        }
        assertEquals(cases.size, cases.map { it.string("name") }.toSet().size, "case names are unique")
        for (entry in cases) {
            val name = entry.string("name")!!
            assertTrue(entry.fields.keys.all { it in setOf("name", "notes", "famd", "pdf", "pending", "unreadable", "expect") }, name)
            assertTrue(notesOf(entry).all { extensionOfName(it.file) in order }, name)
            assertTrue(entry.string("pdf")?.let { extensionOfName(it) == "pdf" } != false, name)
            val famd = entry.obj("famd")
            if (famd != null) {
                val holds = famd.strings("holds")
                assertTrue(famd.string("text") != null && holds.all { it == "ink" || it == "textFields" }, name)
                assertTrue("ink" in holds || (famd.string("inkId") == null && famd.bool("pdfLayout") == null), name)
                assertTrue(famd.number("pdfFrame") in listOf(null, 1, 2), name)
            }
            val files = notesOf(entry).map { it.file } + listOfNotNull(entry.string("pdf"), famd?.string("file")) +
                entry.strings("pending") + entry.strings("unreadable").filter { it != "." }
            assertEquals(1, files.map { Normalizer.normalize(it.substringBeforeLast('.'), Normalizer.Form.NFC).lowercase() }.toSet().size, "$name: one name")
            val expect = entry.obj("expect")!!
            assertTrue(expect.string("outcome") in outcomes.fields.keys, name)
            if (expect.string("noteSide") != null) assertEquals(listOf("unclear", "note"), listOf(expect.string("owner"), expect.string("noteSide")), name)
        }
    }

    @Test
    fun everyExpectedAnswerFollowsFromTheRule() {
        for (entry in cases) assertEquals(expected(entry), consequences(entry, byRule(entry)), entry.string("name"))
        assertEquals((1..10).toList(), cases.map { it.obj("expect")!!.number("step")!! }.distinct().sorted())
        assertEquals(data.obj("outcomes")!!.fields.keys, cases.map { it.obj("expect")!!.string("outcome")!! }.toSet())
    }

    private fun famdText(famd: JsonValue.Obj): String {
        val templates = data.obj("payload")!!
        val payload = emptyFamdPayload(templates.string("updatedAt")!!)
        val holds = famd.strings("holds")
        if ("ink" in holds) {
            val ink = templates.obj("ink")!!.deepCopy() as JsonValue.Obj
            ink.fields["strokes"] = JsonValue.Arr(mutableListOf(templates.obj("stroke")!!.deepCopy()))
            famd.string("inkId")?.let { ink.fields["id"] = jsonString(it) }
            if (famd.bool("pdfLayout") == true) ink.fields["pdfLayout"] = templates.obj("pdfLayout")!!.deepCopy()
            payload.fields["ink"] = ink
        }
        if ("textFields" in holds) payload.fields["textFields"] = JsonValue.Arr(mutableListOf(templates.obj("textField")!!.deepCopy()))
        payload.fields["pageStats"] = templates.obj("pageStats")!!.deepCopy()
        famd.number("pdfFrame")?.let { payload.fields["pdfFrame"] = jsonNumber(it.toDouble()) }
        return serializeFamd(famd.string("text")!!, payload)
    }

    /** What the conversion does today with these files: `note:<file>` or `pdf` (also: waits for its PDF). */
    private fun today(entry: JsonValue.Obj): String {
        val root = Files.createTempDirectory("famd-owner")
        val work = Files.createTempDirectory("famd-owner-work").toFile()
        try {
            fun put(name: String, bytes: ByteArray) = Files.write(root.resolve(name), bytes)
            fun migration() = FanoteMigration(DirectoryVault(root), work, FanoteTestVault.generator, deviceName = { "Test" })
            val notes = notesOf(entry)
            val archives = notes.filter { extensionOfName(it.file) == "fanote" }
            // A typed archive is made the way a user gets one: by converting its text.
            for (note in archives) put(note.file.substringBeforeLast('.') + ".md", note.text.encodeToByteArray())
            if (archives.isNotEmpty()) assertTrue(migration().run().finished)
            val loose = notes - archives.toSet()
            for (note in loose) put(note.file, note.text.encodeToByteArray())
            val pdf = entry.string("pdf")
            if (pdf != null) put(pdf, FanoteTestVault.pdfBytes)
            val famd = famdName(entry)
            put(famd, famdText(entry.obj("famd")!!).encodeToByteArray())
            val plan = migration().plan()
            // The conversion leaves a file alone that a note claims and that says it was made on the PDF beside it: all of the name waits.
            if (plan.isEmpty() && pdf != null && entry.obj("expect")!!.double("step") == 3.0 && entry.obj("famd")!!.let { it["pdfLayout"] != null || it["pdfFrame"] != null }) return "unclear"
            for (main in loose.map { it.file } + listOfNotNull(pdf)) assertTrue(plan.any { it.main == main }, "${entry.string("name")}: $main is not planned")
            val owner = plan.firstOrNull { famd in it.legacy.keys } ?: return "pdf"
            return if (owner.main == pdf) "pdf" else "note:${owner.main}"
        } finally {
            root.toFile().deleteRecursively()
            work.deleteRecursively()
        }
    }

    @Test
    fun whereTodaysConversionAnswersDifferently() {
        var compared = 0
        val different = ArrayList<String>()
        for (entry in cases) {
            // Today's function knows no transfer and no "unclear"; without a .famd there is nothing to own.
            if (entry.obj("famd") == null || entry.strings("pending").isNotEmpty() || entry.strings("unreadable").isNotEmpty()) continue
            val expect = entry.obj("expect")!!
            val rule = if (expect.string("owner") == "note") "note:${expect.string("note")}" else expect.string("owner")!!
            val answer = today(entry)
            compared += 1
            if (answer != rule) different += "${entry.string("name")}: today $answer, rule $rule"
        }
        println("${different.size} of $compared comparable cases differ today")
        different.forEach(::println)
    }
}
