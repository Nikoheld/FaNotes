package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.jsonNumber
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlin.test.fail

/**
 * Every section operation against the desktop: `fanotes/scripts/generate-android-section-fixtures.mjs` runs the
 * desktop functions (`inkSections.ts` plus the DrawingBoard steps around them) and stores input, operation and
 * result. Here the same operation runs on the Kotlin port and the results must agree field for field within 1e-9.
 * Fields the desktop does not know (`future…`) must survive on Android.
 */
class InkSectionsParityTest {
    private val vectors: List<JsonValue.Obj> by lazy {
        val stream = InkSectionsParityTest::class.java.classLoader!!.getResourceAsStream("sections/vectors.json")!!
        val root = parseJson(stream.bufferedReader().readText()) as JsonValue.Obj
        root.array("vectors")!!.items.map { it as JsonValue.Obj }
    }

    private fun documentOf(state: JsonValue.Obj): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z")
        val strokes = state.array("strokes")!!.items.map { parseStroke(it as JsonValue.Obj)!! }
        val extras = base.extras.deepCopy() as JsonValue.Obj
        val sections = state.array("sections")!!
        if (sections.items.isNotEmpty()) extras.put("sections", sections.deepCopy())
        return base.copy(sourceWidth = state.double("width")!!, sourceHeight = state.double("height")!!, strokes = strokes, extras = extras)
    }

    private fun picturesOf(state: JsonValue.Obj): List<SheetPictureSpan> = state.array("pictures")?.items.orEmpty().map {
        val entry = it as JsonValue.Obj
        SheetPictureSpan(entry.string("id")!!, entry.double("top")!!, entry.double("bottom")!!)
    }

    /** Text boxes are given like pictures: top and bottom edge in paper widths. */
    private fun textBoxesOf(state: JsonValue.Obj): List<SheetTextBoxSpan> = state.array("textFields")?.items.orEmpty().map {
        val entry = it as JsonValue.Obj
        SheetTextBoxSpan(entry.string("id")!!, entry.double("top")!!, entry.double("bottom")!!)
    }

    private fun run(document: InkDocument, pictures: List<SheetPictureSpan>, boxes: List<SheetTextBoxSpan>, op: JsonValue.Obj): Pair<SectionEdit, JsonValue.Obj?> {
        val id = op.string("id") ?: ""
        return when (val kind = op.string("kind")) {
            "insert" -> (if (op.bool("nested") == true) insertSubsectionWithPictures(document, op.double("y")!!, pictures, id, textBoxes = boxes)
            else insertSectionWithPictures(document, op.double("y")!!, pictures, id, textBoxes = boxes)) to null
            "toggle" -> toggleSectionWithPictures(document, id, pictures, textBoxes = boxes) to null
            "remove" -> removeSectionWithPictures(document, id, pictures, textBoxes = boxes) to null
            "merge" -> mergeSectionsWithPictures(document, op.array("ids")!!.items.map { (it as JsonValue.Str).value }, pictures, textBoxes = boxes) to null
            "resize" -> resizeSectionBodyWithPictures(document, id, op.double("deltaPx")!!, pictures, textBoxes = boxes) to null
            "header" -> moveSectionHeaderWithPictures(document, id, op.double("deltaPx")!!, pictures, textBoxes = boxes) to null
            "reorder" -> reorderSectionWithPictures(document, id, op.double("toIndex")!!.toInt(), pictures, textBoxes = boxes) to null
            "room" -> growSectionRoomWithPictures(document, op.double("strokeIndex")!!.toInt(), pictures, textBoxes = boxes) to null
            "edges" -> setSectionEdges(document, id, op.double("left"), op.double("right")) to null
            "title" -> setSectionTitle(document, id, op.string("value")!!) to null
            "page" -> pageEdit(growInkPage(document, op.double("width")!!, op.double("height")!!, op.double("padX")!!, op.double("padY")!!)) to null
            "extend" -> pageEdit(extendPage(document, op.double("width")!!, op.double("height")!!)) to null
            "resizeTo" -> {
                val target = sectionBodyResizeTarget(document, id, op.double("endY")!!, pictures, textBoxes = boxes)
                val result = target?.let { JsonValue.Obj().put("deltaPx", jsonNumber(it.deltaPx)).put("y", jsonNumber(it.guideY)) }
                resizeSectionBodyToWithPictures(document, id, op.double("endY")!!, pictures, textBoxes = boxes) to result
            }
            "drag" -> {
                val target = sectionDragTarget(document, id, op.double("pointerY")!!, op.double("topY")!!)
                val result = target?.let {
                    JsonValue.Obj()
                        .put("reorderTo", it.reorderTo?.let { to -> jsonNumber(to.toDouble()) } ?: JsonValue.Null)
                        .put("raisePx", it.raisePx?.let(::jsonNumber) ?: JsonValue.Null)
                        .put("markY", it.markY?.let(::jsonNumber) ?: JsonValue.Null)
                }
                dragSectionWithPictures(document, id, op.double("pointerY")!!, op.double("topY")!!, pictures, textBoxes = boxes) to result
            }
            else -> fail("unknown op $kind")
        }
    }

    /** A page grow moves no picture; the desktop reports none for it either. */
    private fun pageEdit(document: InkDocument) =
        SectionPicturesEdit(document, emptyMap(), hiddenSectionPictureIds(document), hiddenTextBoxes = hiddenSectionTextBoxIds(document))

    private fun near(expected: Double, actual: Double) = abs(expected - actual) <= 1e-9 || (expected.isNaN() && actual.isNaN())

    /** Expected desktop JSON against the Kotlin JSON. Hidden strokes compare by their points' x and y only. */
    private fun compare(expected: JsonValue?, actual: JsonValue?, path: String, problems: MutableList<String>) {
        when (expected) {
            is JsonValue.Num -> if (actual !is JsonValue.Num || !near(expected.value, actual.value)) problems += "$path: ${expected.value} != ${actual?.stringify()}"
            is JsonValue.Obj -> {
                if (actual !is JsonValue.Obj) { problems += "$path: object expected, got ${actual?.stringify()}"; return }
                val missing = expected.fields.keys - actual.fields.keys
                val extra = (actual.fields.keys - expected.fields.keys).filterNot { it.startsWith("future") }
                if (missing.isNotEmpty() || extra.isNotEmpty()) problems += "$path: keys differ, missing $missing, extra $extra"
                for ((key, value) in expected.fields) {
                    if (key == "strokes" && value is JsonValue.Arr) compareStrokes(value, actual[key], "$path.$key", problems)
                    else compare(value, actual[key], "$path.$key", problems)
                }
            }
            is JsonValue.Arr -> {
                if (actual !is JsonValue.Arr || actual.items.size != expected.items.size) {
                    problems += "$path: array of ${expected.items.size} expected, got ${(actual as? JsonValue.Arr)?.items?.size ?: actual?.stringify()}"
                    return
                }
                expected.items.forEachIndexed { index, item -> compare(item, actual.items[index], "$path[$index]", problems) }
            }
            else -> {
                // An unfold keeps what no client reads (unknown box fields) on the open section; the desktop drops it.
                val keptResidue = expected is JsonValue.Null && path.endsWith(".hidden") && actual is JsonValue.Obj &&
                    actual.fields.keys.all { it.startsWith("future") }
                if (!keptResidue && expected?.stringify() != actual?.stringify()) problems += "$path: ${expected?.stringify()} != ${actual?.stringify()}"
            }
        }
    }

    private fun compareStrokes(expected: JsonValue.Arr, actual: JsonValue?, path: String, problems: MutableList<String>) {
        val items = (actual as? JsonValue.Arr)?.items
        if (items == null || items.size != expected.items.size) {
            problems += "$path: ${expected.items.size} strokes expected, got ${items?.size}"
            return
        }
        expected.items.forEachIndexed { index, stroke ->
            val want = (stroke as JsonValue.Obj).array("points")!!.items
            val got = (items[index] as JsonValue.Obj).array("points")?.items.orEmpty()
            if (want.size != got.size) { problems += "$path[$index]: ${want.size} points expected, got ${got.size}"; return@forEachIndexed }
            want.forEachIndexed { at, point ->
                for (axis in listOf("x", "y")) {
                    val a = (point as JsonValue.Obj).double(axis)!!
                    val b = (got[at] as JsonValue.Obj).double(axis)
                    if (b == null || !near(a, b)) problems += "$path[$index].points[$at].$axis: $a != $b"
                }
            }
        }
    }

    /** Every `future…` field of an input section (parked ones too) is still on that section when it still exists. */
    private fun unknownFieldsKept(input: JsonValue?, output: JsonValue?, name: String, problems: MutableList<String>) {
        fun walk(value: JsonValue?, into: MutableMap<String, JsonValue.Obj>) {
            val items = (value as? JsonValue.Arr)?.items ?: return
            for (item in items) {
                val obj = item as? JsonValue.Obj ?: continue
                obj.string("id")?.let { into[it] = obj }
                walk(obj.obj("hidden")?.get("sections"), into)
            }
        }
        val before = LinkedHashMap<String, JsonValue.Obj>().also { walk(input, it) }
        val after = LinkedHashMap<String, JsonValue.Obj>().also { walk(output, it) }
        for ((id, section) in before) {
            val now = after[id] ?: continue
            for ((key, value) in section.fields) {
                if (key.startsWith("future") && now[key]?.stringify() != value.stringify()) problems += "$name: $id lost $key"
            }
            val box = section.obj("hidden") ?: continue
            val nowBox = now.obj("hidden") ?: continue
            for ((key, value) in box.fields) {
                if (key.startsWith("future") && nowBox[key]?.stringify() != value.stringify()) problems += "$name: $id hidden lost $key"
            }
        }
    }

    @Test
    fun everyDesktopSectionOperationGivesTheSameResult() {
        assertTrue(vectors.size >= 44, "fixture has ${vectors.size} cases")
        assertEquals(8, vectors.count { it.obj("op")!!.string("kind") in setOf("page", "extend") })
        val problems = ArrayList<String>()
        for (vector in vectors) {
            val name = vector.string("name")!!
            val input = vector.obj("input")!!
            val want = vector.obj("output")!!
            val document = documentOf(input)
            val (edit, result) = run(document, picturesOf(input), textBoxesOf(input), vector.obj("op")!!)
            val got = edit.document
            val found = ArrayList<String>()
            if (!near(want.double("height")!!, got.sourceHeight)) found += "height ${want.double("height")} != ${got.sourceHeight}"
            if (!near(want.double("width")!!, got.sourceWidth)) found += "width ${want.double("width")} != ${got.sourceWidth}"
            compareStrokes(want.array("strokes")!!, JsonValue.Arr(got.strokes.map { it.toJson() }.toMutableList()), "strokes", found)
            val sections = got.extras["sections"] ?: JsonValue.Arr()
            compare(want.array("sections")!!, sections, "sections", found)
            if (edit.changed) {
                compare(want.obj("moves")!!, JsonValue.Obj().also { obj -> edit.moves.forEach { (id, y) -> obj.put(id, jsonNumber(y)) } }, "moves", found)
                compare(want.obj("textMoves")!!, JsonValue.Obj().also { obj -> edit.textBoxMoves.forEach { (id, y) -> obj.put(id, jsonNumber(y)) } }, "textMoves", found)
            } else {
                // Nothing changed: Android reports no moves; the desktop reports every picture and box at the place it had.
                val places = picturesOf(input).associate { it.id to it.top }
                for ((id, y) in want.obj("moves")!!.fields) if (!near(places.getValue(id), (y as JsonValue.Num).value)) found += "moves.$id moved in a no-op"
                val boxPlaces = textBoxesOf(input).associate { it.id to it.top }
                for ((id, y) in want.obj("textMoves")!!.fields) if (!near(boxPlaces.getValue(id), (y as JsonValue.Num).value)) found += "textMoves.$id moved in a no-op"
                if (edit.textBoxMoves.isNotEmpty()) found += "a no-op reported text box moves"
                if (edit.document !== document) found += "a no-op returned a new document"
            }
            val hidden = want.array("hidden")!!.items.map { (it as JsonValue.Str).value }.toSet()
            if (hidden != edit.hidden) found += "hidden pictures $hidden != ${edit.hidden}"
            val hiddenBoxes = want.array("hiddenTextFields")!!.items.map { (it as JsonValue.Str).value }.toSet()
            if (hiddenBoxes != edit.hiddenTextBoxes) found += "hidden text boxes $hiddenBoxes != ${edit.hiddenTextBoxes}"
            val wantResult = vector["result"]
            if (wantResult is JsonValue.Obj) compare(wantResult, result, "result", found)
            unknownFieldsKept(input["sections"], sections, name, found)
            // A re-read of what Kotlin wrote gives the same sections (nothing is lost between save and load).
            val reread = withSections(got, sectionsOf(got)).extras["sections"]?.stringify()
            if (reread != got.extras["sections"]?.stringify()) found += "re-save changed the sections"
            problems += found.map { "$name: $it" }
        }
        assertTrue(problems.isEmpty(), problems.take(40).joinToString("\n"))
    }

    @Test
    fun theUnknownFieldCasesReallyCarryUnknownFields() {
        val cases = vectors.filter { it.string("name")!!.startsWith("unknown fields") }
        assertEquals(2, cases.size)
        for (case in cases) assertTrue("futureField" in case.obj("input")!!["sections"]!!.stringify())
        val fold = cases.first { it.string("name")!!.contains("fold elsewhere") }
        val edit = toggleSectionWithPictures(documentOf(fold.obj("input")!!), "b", picturesOf(fold.obj("input")!!))
        val text = edit.document.extras["sections"]!!.stringify()
        assertTrue("\"futureBox\":[1,2,3]" in text, text)
        assertTrue("\"futureParked\":\"yes\"" in text, text)
        assertEquals(3, Regex("\"futureField\"").findAll(text).count())
    }
    @Test
    fun textBoxesTakeTheirPlacesLikeTheDesktop() {
        val stream = InkSectionsParityTest::class.java.classLoader!!.getResourceAsStream("sections/vectors.json")!!
        val cases = (parseJson(stream.bufferedReader().readText()) as JsonValue.Obj).array("textFieldMoves")!!.items.map { it as JsonValue.Obj }
        assertTrue(cases.size >= 7)
        val problems = ArrayList<String>()
        for (case in cases) {
            val name = case.string("name")!!
            val fields = ch.fasrv.fanotes.desk.parseNoteTextFields(case.array("fields"))
            val sheet = case.obj("sheet")!!
            val width = sheet.double("width")!!
            val height = sheet.double("height")!!
            // Android gets the tops as paper widths, as SectionPicturesEdit.textBoxMoves reports them.
            val moves = case.obj("tops")!!.fields.mapValues { (_, value) -> (value as JsonValue.Num).value / width }
            val got = ch.fasrv.fanotes.desk.noteTextFieldsAfterSectionMoves(fields, moves, width, height)
            val want = case.array("output")!!.items.map { it as JsonValue.Obj }
            if (got.size != want.size) { problems += "$name: ${got.size} boxes"; continue }
            want.forEachIndexed { index, expected ->
                val field = got[index]
                if (field.id != expected.string("id")) problems += "$name[$index]: id ${field.id}"
                if (!near(expected.double("y")!!, field.y)) problems += "$name[$index]: y ${expected.double("y")} != ${field.y}"
                val aspect = expected.double("aspect")
                if (aspect == null && field.aspect != null || aspect != null && (field.aspect == null || !near(aspect, field.aspect!!))) problems += "$name[$index]: aspect $aspect != ${field.aspect}"
                if (field.text != expected.string("text") || field.x != expected.double("x") || field.width != expected.double("width")) problems += "$name[$index]: changed more than y"
                if (field.color != expected.string("color") || field.bold != (expected.bool("bold") == true)) problems += "$name[$index]: style changed"
                if (field.updatedAt != expected.double("updatedAt")?.toLong()) problems += "$name[$index]: stamp changed"
            }
            if (got.zip(fields).all { (a, b) -> a == b } && got !== fields) problems += "$name: an unmoved list must come back as itself"
        }
        assertTrue(problems.isEmpty(), problems.joinToString("\n"))
    }
}
