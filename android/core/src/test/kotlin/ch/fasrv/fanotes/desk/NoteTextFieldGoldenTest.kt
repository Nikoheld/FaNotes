package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The text boxes of an open note merge as on the desktop, and are stored byte for byte as the desktop stores them. The
 * cases in `fanotes/scripts/fixtures/text-box-merge-golden.json` are generated from the desktop code
 * (`node scripts/gen-merge-golden.mjs`).
 */
class NoteTextFieldGoldenTest {
    private val cases: List<JsonValue.Obj> by lazy {
        val name = "fanotes/scripts/fixtures/text-box-merge-golden.json"
        val file = generateSequence(File(System.getProperty("user.dir")).absoluteFile) { it.parentFile }.map { File(it, name) }.firstOrNull { it.isFile }
        (parseJson(assertNotNull(file, "$name not found").readText(Charsets.UTF_8)) as JsonValue.Arr).items.map { it as JsonValue.Obj }
    }

    private fun JsonValue.Obj.boxes(key: String) = parseNoteTextFields(array(key))
    private fun stored(fields: List<NoteTextField>) = noteTextFieldsJson(fields).stringify()

    private fun failures(kind: String, atLeast: Int, check: (JsonValue.Obj) -> Pair<String?, String?>): List<String> {
        val some = cases.filter { it.string("kind") == kind }
        assertTrue(some.size >= atLeast, "$kind: ${some.size} cases")
        return some.mapNotNull { case ->
            val (expected, got) = check(case)
            if (expected == got) null else "${case.string("name")}:\n  desktop $expected\n  tablet  $got"
        }
    }

    @Test
    fun boxesOfTwoSidesMergeAsOnTheDesktop() {
        assertEquals(emptyList(), failures("merge", 80) { case ->
            val merged = mergeNoteTextFields(case.boxes("base"), case.boxes("local"), case.boxes("remote"))
            val known = noteTextFieldsKnown(case.boxes("base"), merged, case.boxes("remote"))
            case.array("expected")!!.stringify() + case.array("known")!!.stringify() to stored(merged) + stored(known)
        })
    }

    @Test
    fun aSaveOverAChangedFileKeepsWhatTheDesktopKeeps() {
        assertEquals(emptyList(), failures("save", 80) { case ->
            val now = case.double("now")!!.toLong()
            val ops = diffNoteTextFields(case.boxes("base"), case.boxes("local"), now)
            val result = applyNoteTextFieldOps(case.boxes("disk"), parseNoteTextFieldTombstones(case.array("tombstones")), ops, now)
            case.array("expected")!!.stringify() + case.array("expectedTombstones")!!.stringify() to
                stored(result.fields) + noteTextFieldTombstonesJson(result.tombstones).stringify()
        })
    }

    @Test
    fun oneTextTypedInOnBothSidesGivesTheDesktopsText() {
        assertEquals(emptyList(), failures("text", 5) { case ->
            case.string("expected") to mergeNoteTextFieldTexts(case.string("base")!!, case.string("local")!!, case.string("remote")!!)
        })
    }

    @Test
    fun aBoxFittedToAFormFieldKeepsItsFitAsOnTheDesktop() {
        assertEquals(emptyList(), failures("patch", 6) { case ->
            val field = parseNoteTextFields(JsonValue.Arr(mutableListOf(case.obj("field")!!))).single()
            val change = case.obj("patch")!!
            val next = patchNoteTextField(
                listOf(field), field.id, text = change.string("text"), x = change.double("x"), y = change.double("y"),
                width = change.double("width"), fontSize = change.double("fontSize")?.toInt(), now = case.double("now")!!.toLong(),
            )
            "[${case.obj("expected")!!.stringify()}]" to stored(next)
        })
    }
}
