package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.json.JsonValue
import java.nio.file.Files
import java.text.Normalizer
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/**
 * Whose `X.famd` is when a PDF and a text note have one name (FANOTE_FORMAT.md 11.3): the cases the desktop checks too
 * (`check-fanote-owner.mjs`), against [famdName] and against the conversion. Synthetic data only.
 */
class FamdOwnerCasesTest {
    private val data = famdOwnerCases()
    private val cases = data.objects("cases")

    private fun JsonValue.Obj.objects(key: String) = array(key)!!.items.map { it as JsonValue.Obj }
    private fun JsonValue.Obj.strings(key: String) = array(key)?.items.orEmpty().map { (it as JsonValue.Str).value }
    private fun JsonValue.Obj.number(key: String) = (fields[key] as? JsonValue.Num)?.value?.toInt()

    private class Note(val file: String, val text: String)

    private val order = listOf("md", "markdown", "fanote")
    private fun extensionOfName(name: String) = name.substringAfterLast('.').lowercase()
    private fun notesOf(entry: JsonValue.Obj) = entry.objects("notes").map { Note(it.string("file")!!, it.string("text")!!) }
        .sortedBy { order.indexOf(extensionOfName(it.file)) }
    private fun famdName(entry: JsonValue.Obj) = caseFamdName(entry)

    /** What the app's function answers for the files of [entry], with what follows from it in the shape of `expect`. */
    private fun answered(entry: JsonValue.Obj): Map<String, Any?> = CaseVault(data, entry).use { case ->
        val name = famdName(case.io, famdName(entry), case.awaited)!!
        val answer = name.answer
        val pdfHere = entry.string("pdf") != null
        val hasNote = notesOf(entry).isNotEmpty()
        val noteSide = if (answer.noteSide != answer.owner) answer.noteSide.name.lowercase() else null
        val outcome = when {
            answer.unreadable -> "unreadable"
            name.damaged && hasNote -> "damaged"
            name.newer && hasNote -> "newer"
            name.contradicts -> "contradiction"
            noteSide == "note" -> "pending-claimed"
            answer.owner == FamdSide.UNCLEAR -> "unclear"
            answer.owner == FamdSide.PDF -> if (!pdfHere) "pdf-not-here" else if (hasNote) "pdf" else "no-note"
            else -> if (pdfHere) "note" else "no-pdf"
        }
        val pdfSays = if (!pdfHere || answer.owner == FamdSide.PDF) null else if (answer.unreadable || name.holdsMarks) "maybe-hidden" else "name-taken"
        val noteSays = if (answer.owner == FamdSide.PDF && hasNote) (if (pdfHere) "pdf-has-name" else "pdf-not-here") else null
        mapOf(
            "owner" to answer.owner.name.lowercase(), "noteSide" to noteSide, "note" to answer.note, "step" to answer.step,
            "outcome" to outcome, "pdfSays" to pdfSays, "noteSays" to noteSays,
        )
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
    fun theFunctionGivesEveryExpectedAnswer() {
        val wrong = cases.mapNotNull { entry ->
            val got = answered(entry)
            if (got == expected(entry)) null else "${entry.string("name")}: expected ${expected(entry)}, got $got"
        }
        assertEquals(emptyList(), wrong)
        assertEquals((1..10).toList(), cases.map { it.obj("expect")!!.number("step")!! }.distinct().sorted())
        assertEquals(data.obj("outcomes")!!.fields.keys, cases.map { it.obj("expect")!!.string("outcome")!! }.toSet())
    }

    /** Where the `.famd` ends up: with the owner the case names, and nothing of the name is converted while it waits. */
    @Test
    fun theConversionFollowsEveryExpectedAnswer() {
        val wrong = ArrayList<String>()
        var compared = 0
        for (entry in cases) {
            // A file that cannot be read makes the run wait by its own rules; without a .famd there is nothing to own.
            if (entry.obj("famd") == null || entry.strings("unreadable").isNotEmpty()) continue
            val expect = entry.obj("expect")!!
            CaseVault(data, entry).use { case ->
                val work = Files.createTempDirectory("famd-owner-work").toFile()
                val plan = try {
                    FanoteMigration(case.io, work, FanoteTestVault.generator, deviceName = { "Test" }, awaited = { case.awaited }).plan()
                } finally {
                    work.deleteRecursively()
                }
                val famd = famdName(entry)
                val mains = plan.map { it.main }
                val holder = plan.firstOrNull { famd in it.legacy.keys }?.main
                val names = notesOf(entry).map { it.file }.filterNot { extensionOfName(it) == "fanote" } + listOfNotNull(entry.string("pdf"))
                val got = if (names.isNotEmpty() && names.none { it in mains }) "waits" else holder ?: "loose"
                val owner = expect.string("owner")
                // Spelled apart, the conversion leaves the files alone: not every storage finds the .famd beside its note then.
                val apart = (names + famd).map { it.substringBeforeLast('.') }.toSet().size > 1
                val wanted = when {
                    owner == "unclear" || apart -> "waits"
                    owner == "pdf" -> entry.string("pdf") ?: if (names.isEmpty()) famd else "loose"
                    // A converted note that has it: the loose file stays where it is.
                    else -> expect.string("note")?.takeIf { extensionOfName(it) != "fanote" } ?: "loose"
                }
                compared += 1
                if (got != wanted) wrong += "${entry.string("name")}: expected $wanted, got $got"
                if (wanted != "waits") assertTrue(names.all { it in mains }, "${entry.string("name")}: not all are converted: $mains")
            }
        }
        assertTrue(compared > 25, "$compared")
        assertEquals(emptyList(), wrong)
    }
}
