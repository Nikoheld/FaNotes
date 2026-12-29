package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.parseJson
import ch.fasrv.fanotes.json.stringify
import java.io.File
import kotlin.math.abs
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * A header raised to the top of the page could be left a fraction of a px above it, and no client then read its section:
 * the handwriting folded away in it was gone from the page, and the desktop's next save left it out of the file.
 */
class SectionHeadAboveTopTest {
    private val width = 900.0

    private fun stroke(color: String, x: Double, top: Double, bottom: Double) = InkStroke(
        baseWidth = 3.0,
        color = color,
        pressureEnabled = false,
        points = listOf(StrokePoint(x, top, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(x + 0.1, bottom, 12.0, 0.5, 0.0, 0.0, "pen")),
    )

    private fun emptyDocument(height: Double) =
        newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = width, sourceHeight = height)

    private fun documentWith(sections: JsonValue): InkDocument {
        val base = emptyDocument(2000.0)
        val extras = base.extras.deepCopy() as JsonValue.Obj
        extras.put("sections", sections.deepCopy())
        return base.copy(extras = extras)
    }

    /** The whole note written and read back. */
    private fun saved(document: InkDocument): InkDocument =
        parseInkDocument(parseJson(document.toJson().stringify()) as JsonValue.Obj, "Seite", "dots", "2026-01-01T00:00:00.000Z")

    private fun stored(document: InkDocument): List<JsonValue> = (document.extras["sections"] as? JsonValue.Arr)?.items.orEmpty()

    private fun all(sections: List<InkSection>): List<InkSection> = sections.flatMap { listOf(it) + all(it.hidden?.sections.orEmpty()) }

    @Test
    fun aHeaderRaisedToTheTopEndsExactlyThere() {
        val height = 1273.0
        // Header tops whose px have a fraction of a half and more: whole px rounded those past the top.
        for (topPx in listOf(67.68, 0.5000001, 10.5, 99.99, 300.75, 12.2)) {
            val blank = emptyDocument(height).copy(strokes = listOf(stroke("#111111", 0.2, 600 / height, 640 / height)))
            val inserted = insertSectionWithPictures(blank, topPx / height, id = "a").document
            val below = inserted.sourceHeight
            val byKey = moveSectionHeaderWithPictures(inserted, "a", -100_000.0)
            val byDrag = dragSectionWithPictures(inserted, "a", -0.5, -0.5)
            for (edit in listOf(byKey, byDrag)) {
                assertTrue(edit.changed, "$topPx moved")
                assertEquals(0.0, sectionsOf(edit.document).single().top, "$topPx")
                val folded = saved(toggleSection(edit.document, "a"))
                assertEquals(1, sectionsOf(folded).single().hidden!!.strokes.size, "$topPx")
                assertEquals(0.0, sectionsOf(folded).single().top, "$topPx")
                assertTrue(edit.document.sourceHeight <= below, "$topPx")
            }
            assertEquals(false, moveSectionHeaderWithPictures(byKey.document, "a", -48.0).changed, "nothing is left to raise")
        }
    }

    // ── The cases all readers share (fanotes/scripts/fixtures/section-read-cases.json) ──

    private val cases: List<JsonValue.Obj> by lazy {
        val name = "fanotes/scripts/fixtures/section-read-cases.json"
        val file = generateSequence(File("").absoluteFile) { it.parentFile }.map { File(it, name) }.firstOrNull { it.isFile }
        assertNotNull(file, "$name is found from the module directory")
        ((parseJson(file.readText()) as JsonValue.Obj)["cases"] as JsonValue.Arr).items.map { it as JsonValue.Obj }
    }

    private fun JsonValue.Obj.number(key: String) = (this[key] as JsonValue.Num).value
    private fun JsonValue.Obj.text(key: String) = (this[key] as JsonValue.Str).value
    private fun JsonValue.Obj.list(key: String) = (this[key] as? JsonValue.Arr)?.items.orEmpty().map { it as JsonValue.Obj }

    private fun check(name: String, expected: List<JsonValue.Obj>, found: List<InkSection>) {
        assertEquals(expected.map { it.text("id") }, found.map { it.id }, name)
        for ((want, section) in expected.zip(found)) {
            val at = "$name, ${section.id}"
            assertTrue(abs(want.number("top") - section.top) < 1e-12, "$at: top ${section.top}")
            assertTrue(abs(want.number("bodyTop") - section.bodyTop) < 1e-12, "$at: bodyTop ${section.bodyTop}")
            assertEquals((want["collapsed"] as JsonValue.Bool).value, section.collapsed, at)
            assertEquals(want.number("hiddenStrokes").toInt(), hiddenSectionStrokeCount(section), at)
            check(at, want.list("nested"), section.hidden?.sections.orEmpty().sortedBy { it.top })
        }
    }

    private val colour = Regex("#[0-9a-f]{6}")

    /** Every stroke of the case is still in the file, once; none that no client reads went into the stroke list. */
    private fun assertAllThere(colours: List<String>, document: InkDocument, context: String) {
        val text = document.toJson().stringify()
        for (name in colours) assertEquals(1, text.split("\"$name\"").size - 1, "$context: $name in $text")
        assertEquals(0, document.opaqueStrokes.size, "$context: the desktop drops what it cannot read in the stroke list")
        for (section in all(sectionsOf(document))) assertTrue(section.top >= 0 && section.bodyTop > section.top, "$context: ${section.id}")
    }

    private fun coloursOf(case: JsonValue.Obj) = colour.findAll(case["sections"]!!.stringify()).map { it.value }.toList()

    @Test
    fun everySharedCaseLoadsSavesAndLoadsAsTheOtherReadersDo() {
        assertTrue(cases.size >= 39, "${cases.size} cases")
        for (case in cases) {
            val name = case.text("name")
            val input = (case["sections"] as JsonValue.Arr).items
            val opened = saved(documentWith(case["sections"]!!))
            // Opening alone writes nothing.
            assertEquals(input.map { it.stringify() }, stored(opened).map { it.stringify() }, name)
            check(name, case.list("read"), sectionsOf(opened))
            val written = saved(withSections(opened, sectionsOf(opened)))
            check("$name, saved", case.list("read"), sectionsOf(written))
            // What cannot be read is written back word for word, after the sections.
            val rejected = case.number("rejected").toInt()
            assertEquals(case.list("read").size + rejected, stored(written).size, name)
            for (entry in stored(written).takeLast(rejected)) assertTrue(input.any { it.stringify() == entry.stringify() }, "$name: ${entry.stringify()}")
            for (entry in stored(written).dropLast(rejected)) assertTrue((entry as JsonValue.Obj).number("top") >= 0, "$name: no top is written below 0")
            val counts = case["handwriting"] as JsonValue.Obj
            val colours = coloursOf(case)
            assertEquals(counts.number("shown").toInt(), sectionsOf(written).sumOf(::hiddenSectionStrokeCount), name)
            assertEquals(counts.number("shown").toInt() + counts.number("kept").toInt(), colours.size, name)
            assertAllThere(colours, written, name)
        }
    }

    @Test
    fun noSectionEditLosesOrDoublesHandwritingOfASharedCase() {
        for (case in cases) {
            val name = case.text("name")
            val colours = coloursOf(case)
            for (seed in 0 until 20) {
                val random = Random(seed)
                var page = saved(documentWith(case["sections"]!!))
                val steps = ArrayList<String>()
                repeat(12) {
                    val ids = sectionsOf(page).map { it.id }
                    if (ids.isEmpty()) return@repeat
                    val id = ids.random(random)
                    val (step, next) = when (random.nextInt(6)) {
                        0, 1, 2 -> "toggle $id" to toggleSection(page, id)
                        3 -> "remove $id" to removeSection(page, id)
                        4 -> "merge" to mergeSections(page, ids.shuffled(random).take(2))
                        else -> "raise $id" to moveSectionHeaderWithPictures(page, id, -100_000.0).document
                    }
                    steps += step
                    page = saved(next)
                    assertAllThere(colours, page, "$name, seed $seed, $steps")
                }
            }
        }
    }

    // ── What the engine itself writes ──

    /** Every section entry as it is stored, those in folded boxes included. */
    private fun entries(items: List<JsonValue>): List<JsonValue.Obj> = items.map { it as JsonValue.Obj }.flatMap { entry ->
        listOf(entry) + entries(((entry["hidden"] as? JsonValue.Obj)?.get("sections") as? JsonValue.Arr)?.items.orEmpty())
    }

    /**
     * No head is above the page, below its own body or below the end of the page, no stroke ends below it, and every
     * section is read again.
     */
    private fun assertReadable(document: InkDocument, context: String) {
        for (entry in entries(stored(document))) {
            val top = entry.number("top")
            assertTrue(top >= 0 && entry.number("bodyTop") > top && entry.number("bodyTop") <= 1.5, "$context: ${entry.stringify()}")
        }
        for (stroke in document.strokes) {
            val px = stroke.points.maxOf { it.y } * document.sourceHeight
            assertTrue(px <= document.sourceHeight + 1e-3, "$context: a stroke ends ${px - document.sourceHeight} px below the page")
        }
        for (entry in stored(document)) {
            val px = (entry as JsonValue.Obj).number("bodyTop") * document.sourceHeight
            assertTrue(px <= document.sourceHeight + 1e-3, "$context: a head ends ${px - document.sourceHeight} px below the page")
        }
        assertEquals(stored(document).map { (it as JsonValue.Obj).text("id") }.sorted(), sectionsOf(saved(document)).map { it.id }.sorted(), context)
    }

    @Test
    fun walksThroughSectionEditsKeepEveryHeadOnThePage() {
        for (seed in 0 until 600) {
            val random = Random(seed)
            var height = 1273.0 + random.nextInt(1500)
            var page = emptyDocument(height)
            var ids = 0
            val steps = ArrayList<String>()
            repeat(40) {
                height = page.sourceHeight
                val sections = sectionsOf(page)
                val id = sections.randomOrNull(random)?.id
                // Taps near and at the very top as often as anywhere else.
                val y = when (random.nextInt(4)) {
                    0 -> 0.0
                    1 -> random.nextDouble(0.0, 80.0) / height
                    else -> random.nextDouble(0.0, 1.0)
                }
                val (step, next) = when (if (id == null) 0 else random.nextInt(13)) {
                    0 -> "insert $y" to insertSectionWithPictures(page, y, id = "s${ids++}").document
                    1 -> "sub $y" to insertSubsectionWithPictures(page, y, id = "s${ids++}").document
                    2, 3 -> "toggle $id" to toggleSection(page, id!!)
                    4 -> "remove $id" to removeSection(page, id!!)
                    5 -> "merge" to mergeSections(page, sections.map { it.id }.shuffled(random).take(2))
                    6 -> "reorder $id" to reorderSectionWithPictures(page, id!!, random.nextInt(4)).document
                    7 -> "resize $id" to resizeSectionBodyWithPictures(page, id!!, random.nextDouble(-600.0, 600.0)).document
                    8 -> "raise $id" to moveSectionHeaderWithPictures(page, id!!, -random.nextDouble(0.0, 900.0)).document
                    9 -> "to the top $id" to moveSectionHeaderWithPictures(page, id!!, -100_000.0).document
                    10 -> "drag $id" to dragSectionWithPictures(page, id!!, random.nextDouble(-0.2, 1.2), random.nextDouble(-0.2, 1.2)).document
                    11 -> "lower $id" to moveSectionHeaderWithPictures(page, id!!, random.nextDouble(0.0, 400.0)).document
                    else -> {
                        val top = random.nextDouble(0.0, 0.9)
                        val written = page.copy(strokes = page.strokes + stroke("#222222", random.nextDouble(0.0, 0.8), top, top + random.nextDouble(0.001, 0.1)))
                        "write $top" to growSectionRoomWithPictures(written, written.strokes.lastIndex).document
                    }
                }
                steps += step
                page = next
                assertReadable(page, "seed $seed, $steps")
                if (random.nextInt(5) == 0) page = saved(page)
            }
        }
    }
}
