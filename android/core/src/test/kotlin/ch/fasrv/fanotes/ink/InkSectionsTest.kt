package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.json.deepCopy
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class InkSectionsTest {
    @Test
    fun collapsingHidesTheBodyAndExpandingRestoresIt() {
        val stroke = InkStroke(
            points = listOf(StrokePoint(0.2, 0.6, 0.0, 0.5, 0.0, 0.0, "pen")),
            baseWidth = 3.0,
            pressureEnabled = false,
            color = "#202333",
        )
        val document = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(strokes = listOf(stroke))
        val inserted = insertSection(document, 0.2)
        val section = sectionsOf(inserted).single()
        val collapsed = toggleSection(inserted, section.id)
        assertTrue(collapsed.strokes.isEmpty())
        assertTrue(sectionsOf(collapsed).single().collapsed)
        val expanded = toggleSection(collapsed, section.id)
        assertEquals(1, expanded.strokes.size)
        assertTrue(!sectionsOf(expanded).single().collapsed)
        val again = insertSection(inserted, (section.top + section.bodyTop) / 2)
        assertEquals(SECTION_PLACE_BLOCKED, sectionInsertNotice(inserted, again))
        assertEquals(1, sectionsOf(again).size)
        val second = insertSection(inserted, 0.8)
        assertEquals(SECTION_PLACE_DONE, sectionInsertNotice(inserted, second))
        assertEquals(2, sectionsOf(second).size)
    }

    @Test
    fun lassoSelectsTheStrokeInsideTheLoop() {
        val stroke = InkStroke(listOf(StrokePoint(0.5, 0.5, 0.0, 0.4, 0.0, 0.0, "pen")), 2.0, false, "#000000")
        val loop = listOf(
            StrokePoint(0.2, 0.2, 0.0, 0.0, 0.0, 0.0, "pen"),
            StrokePoint(0.8, 0.2, 0.0, 0.0, 0.0, 0.0, "pen"),
            StrokePoint(0.8, 0.8, 0.0, 0.0, 0.0, 0.0, "pen"),
            StrokePoint(0.2, 0.8, 0.0, 0.0, 0.0, 0.0, "pen"),
        )
        assertEquals(setOf(0), lassoHits(listOf(stroke), loop))
        val half = InkStroke(
            listOf(
                StrokePoint(0.5, 0.5, 0.0, 0.4, 0.0, 0.0, "pen"),
                StrokePoint(0.0, 0.0, 0.0, 0.4, 0.0, 0.0, "pen"),
                StrokePoint(0.0, 1.0, 0.0, 0.4, 0.0, 0.0, "pen"),
            ),
            2.0,
            false,
            "#000000",
        )
        assertEquals(emptySet(), lassoHits(listOf(half), loop))
        val moved = applyLasso(listOf(stroke), setOf(0), "move")
        assertEquals(0.54, moved.single().points.single().x, 1e-9)
        val copied = applyLasso(listOf(stroke), setOf(0), "copy")
        assertEquals(2, copied.size)
        assertEquals("#2457d6", applyLasso(listOf(stroke), setOf(0), "recolor", color = "#2457d6").single().color)
        assertEquals(emptyList(), applyLasso(listOf(stroke), setOf(0), "delete"))
        assertEquals("Auswahl verschoben.", lassoActionNotice("move"))
        assertEquals(SELECT_DRAG_NOTICE, SELECT_DRAG_NOTICE)
    }
}

class InkSectionsInsertGeometryTest {
    private fun stroke(vararg ys: Double) = InkStroke(
        points = ys.map { StrokePoint(0.3, it, 0.0, 0.5, 0.0, 0.0, "pen") },
        baseWidth = 3.0,
        pressureEnabled = false,
        color = "#202333",
    )

    private fun docWith(vararg strokes: InkStroke) =
        newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(strokes = strokes.toList())

    @Test
    fun insertingKeepsInkAboveInPlaceAndMovesInkBelowByExactlyTheHeader() {
        val doc = docWith(stroke(0.2), stroke(0.8))
        val h = doc.sourceHeight
        val out = insertSection(doc, 0.5)
        val newH = out.sourceHeight
        assertEquals(h + SECTION_HEADER_PX, newH, 1e-9)
        assertEquals(0.2 * h, out.strokes[0].points[0].y * newH, 1e-6)
        assertEquals(0.8 * h + SECTION_HEADER_PX, out.strokes[1].points[0].y * newH, 1e-6)
        val section = sectionsOf(out).single()
        assertEquals(0.5 * h, section.top * newH, 1e-6)
        assertEquals(0.5 * h + SECTION_HEADER_PX, section.bodyTop * newH, 1e-6)
    }

    @Test
    fun existingHeadersMoveLikeInk() {
        val doc = docWith()
        val h = doc.sourceHeight
        val first = insertSection(doc, 0.2)
        val second = insertSection(first, 0.7)
        val newH = second.sourceHeight
        val sections = sectionsOf(second)
        // The first header stays on its paper pixel; the second sits where the tap was, in the first insert's sheet.
        assertEquals(0.2 * h, sections[0].top * newH, 1e-6)
        assertEquals(0.2 * h + SECTION_HEADER_PX, sections[0].bodyTop * newH, 1e-6)
        assertEquals(0.7 * first.sourceHeight, sections[1].top * newH, 1e-6)
        // A header below the tap moves down by exactly the grow.
        val third = insertSection(second, 0.1)
        // Everything below moves by the planned grow (header plus the room that keeps the new body 144 px); the
        // page itself grows by that amount rounded to whole px, as on the desktop.
        val growth = SECTION_HEADER_PX + maxOf(0.0, SECTION_MIN_BODY_PX - (sections[0].top - 0.1) * second.sourceHeight)
        assertEquals(Math.round(second.sourceHeight + growth).toDouble(), third.sourceHeight, 1e-9)
        val after = sectionsOf(third)
        assertEquals(sections[0].top * second.sourceHeight + growth, after[1].top * third.sourceHeight, 1e-6)
        assertEquals(sections[1].top * second.sourceHeight + growth, after[2].top * third.sourceHeight, 1e-6)
    }

    @Test
    fun aHeaderRightAboveAnotherLeavesRoomForTheBody() {
        val first = insertSection(docWith(), 0.5)
        val existing = sectionsOf(first).single()
        val out = insertSection(first, existing.top - 0.02)
        val (added, next) = sectionsOf(out)
        assertTrue((next.top - added.bodyTop) * out.sourceHeight >= 144.0 - 1e-6)
        assertEquals(SECTION_HEADER_PX, (added.bodyTop - added.top) * out.sourceHeight, 1e-6)
    }

    @Test
    fun collapsingKeepsTheTailOfAStrokeThatCrossesTheNextHeader() {
        val long = stroke(0.3, 0.45, 0.6)
        var doc = insertSection(docWith(long), 0.1)
        doc = insertSection(doc, 0.5 * 1.0)
        val sections = sectionsOf(doc)
        val a = sections.first()
        val collapsed = toggleSection(doc, a.id)
        val hidden = sectionsOf(collapsed).first { it.id == a.id }.hidden!!
        // No clamp: the tail below the body end keeps its place relative to the body.
        val tail = hidden.strokes.single().points.maxOf { it.y }
        assertTrue(tail > 1.0, "tail was clamped to $tail")
        val expanded = toggleSection(collapsed, a.id)
        val back = expanded.strokes.single().points.map { it.y * expanded.sourceHeight }
        val before = doc.strokes.single().points.map { it.y * doc.sourceHeight }
        before.zip(back).forEach { (x, y) -> assertEquals(x, y, 1e-6) }
    }
}

class InkSectionsCorruptInkTest {
    private fun documentWith(sectionsJson: String): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z")
        val extras = base.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("sections", ch.fasrv.fanotes.json.parseJson(sectionsJson))
        return base.copy(extras = extras)
    }

    private val goodStroke = """{"points":[{"x":0.1,"y":0.5,"t":0,"pressure":0.5}],"baseWidth":3,"pressureEnabled":false,"color":"#000000"}"""

    @Test
    fun aHiddenStrokeThatDoesNotParseSurvivesAReSave() {
        val bad = """{"points":[],"color":"#ff0000","note":"broken"}"""
        val doc = documentWith(
            """[{"id":"s1","top":0.1,"bodyTop":0.2,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":[$goodStroke,$bad]}}]""",
        )
        val resaved = withSections(doc, sectionsOf(doc))
        val text = resaved.extras.stringify()
        assertTrue("\"note\":\"broken\"" in text, text)
        assertEquals(1, sectionsOf(resaved).single().hidden!!.strokes.size)
        assertEquals(1, sectionsOf(resaved).single().hidden!!.rawStrokes.size)
        // Expanding keeps it in an entry of the section list that every reader writes back. Not in the stroke list: the
        // desktop drops what it cannot read there.
        val expanded = toggleSection(resaved, "s1")
        assertEquals(0, expanded.opaqueStrokes.size)
        assertTrue("broken" in expanded.extras["sections"]!!.stringify())
    }

    @Test
    fun foldedPicturePlacesSurviveSectionEdits() {
        // Desktop keeps the place of a picture folded away with the body in hidden.pictures (and parked subsections
        // in hidden.sections). Android does not read them, but no edit may drop them.
        val doc = documentWith(
            """[{"id":"s1","top":0.1,"bodyTop":0.2,"collapsed":true,"hidden":{"widthPx":900,"heightPx":300,"strokes":[$goodStroke],""" +
                """"pictures":[{"id":"ws1","y":0.25}],"sections":[{"id":"c1","top":0.5,"bodyTop":0.6,"collapsed":false,"hidden":null}]}},""" +
                """{"id":"s2","top":0.6,"bodyTop":0.65,"collapsed":false,"hidden":null}]""",
        )
        val pictures = """"pictures":[{"id":"ws1","y":0.25}]"""
        // A plain re-save.
        val resaved = withSections(doc, sectionsOf(doc))
        assertTrue(pictures in resaved.extras.stringify(), resaved.extras.stringify())
        assertTrue(""""id":"c1"""" in resaved.extras.stringify())
        // Another section folds and unfolds.
        val folded = toggleSection(toggleSection(resaved, "s2"), "s2")
        assertTrue(pictures in folded.extras.stringify(), folded.extras.stringify())
        // A new header and a left-pad grow rewrite every section.
        val inserted = insertSection(folded, 0.9)
        assertTrue(pictures in inserted.extras.stringify(), inserted.extras.stringify())
        val padded = keepHiddenSectionInkOnPage(inserted, 120.0)
        assertTrue(pictures in padded.extras.stringify(), padded.extras.stringify())
        assertEquals(1020.0, sectionsOf(padded).first { it.id == "s1" }.hidden!!.widthPx)
        // Unfolding the section that holds it brings the ink back; the box and its extra fields go with it.
        val expanded = toggleSection(padded, "s1")
        assertTrue(sectionsOf(expanded).first { it.id == "s1" }.hidden == null)
        assertEquals(1, expanded.strokes.size)
    }

    @Test
    fun aSectionWithAnUnreadableHiddenBoxOrBodyIsKept() {
        val doc = documentWith(
            """[{"id":"s1","top":0.1,"bodyTop":0.2,"collapsed":true,"hidden":{"heightPx":300,"strokes":[$goodStroke]}},""" +
                """{"id":"s2","top":0.5},"junk"]""",
        )
        val resaved = withSections(doc, sectionsOf(doc) + InkSection("s3", 0.7, 0.8))
        val text = resaved.extras.stringify()
        assertTrue("\"heightPx\":300" in text, text)
        assertTrue("\"id\":\"s2\"" in text, text)
        assertTrue("\"junk\"" in text, text)
        assertTrue("\"id\":\"s3\"" in text, text)
        val emptied = withSections(doc, emptyList())
        assertTrue("\"id\":\"s2\"" in emptied.extras.stringify())
    }

    // Sheet 900 x 2400 px. Section "a" header 240-312 px, body to the next header at 1200 px; "b" below it.
    // Picture p1 lies in a's body (top 600 px), p2 below b's header (top 1500 px). Paper widths = px / 900.
    private fun pictureDocument(): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 2400.0)
        val ink = InkStroke(listOf(StrokePoint(0.3, 450.0 / 2400.0, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, "#202333")
        val sections = listOf(
            InkSection("a", 0.1, 0.13),
            InkSection("b", 0.5, 0.53),
        )
        return withSections(base.copy(strokes = listOf(ink)), sections)
    }

    private val p1 = SheetPictureSpan("p1", 600.0 / 900.0, 600.0 / 900.0 + 0.25 * 0.75)
    private val p2 = SheetPictureSpan("p2", 1500.0 / 900.0, 1500.0 / 900.0 + 0.25 * 0.75)

    @Test
    fun foldingMovesThePictureBelowAndHidesTheOneInside() {
        val folded = toggleSectionWithPictures(pictureDocument(), "a", listOf(p1, p2))
        // Hidden body 312 -> 1200 px = 888 px, so what lay below moves up by 888 px.
        assertEquals((1500.0 - 888.0) / 900.0, folded.moves.getValue("p2"), 1e-9)
        assertEquals(setOf("p1"), folded.hidden)
        assertTrue("p1" !in folded.moves)
        assertEquals(setOf("p1"), hiddenSectionPictureIds(folded.document))
        val place = sectionsOf(folded.document).first { it.id == "a" }.hidden!!.pictures.single()
        assertEquals("p1", place.id)
        assertEquals((600.0 - 312.0) / 888.0, place.y, 1e-9)
        assertTrue(folded.document.strokes.none { it.color.startsWith("sheet-picture") })
        assertEquals(0, folded.document.strokes.size)
        assertTrue(folded.document.extras["sections"]!!.stringify().contains("\"pictures\""))
    }

    @Test
    fun unfoldingPutsBothPicturesBackAndDropsTheEntries() {
        val folded = toggleSectionWithPictures(pictureDocument(), "a", listOf(p1, p2))
        // The caller stores the move of p2; p1 stays folded away and is not a span any more.
        val moved = SheetPictureSpan("p2", folded.moves.getValue("p2"), folded.moves.getValue("p2") + 0.1875)
        val unfolded = toggleSectionWithPictures(folded.document, "a", listOf(p1, moved))
        assertEquals(600.0 / 900.0, unfolded.moves.getValue("p1"), 1e-9)
        assertEquals(1500.0 / 900.0, unfolded.moves.getValue("p2"), 1e-9)
        assertTrue(unfolded.hidden.isEmpty())
        assertTrue(hiddenSectionPictureIds(unfolded.document).isEmpty())
        assertEquals(1, unfolded.document.strokes.size)
        assertEquals(2400.0, unfolded.document.sourceHeight, 1e-6)
        assertTrue(!unfolded.document.extras["sections"]!!.stringify().contains("pictures"))
    }

    @Test
    fun foldingTheLowerSectionLeavesAPictureAboveAlone() {
        val folded = toggleSectionWithPictures(pictureDocument(), "b", listOf(p1, p2))
        assertEquals(setOf("p2"), folded.hidden)
        assertEquals(600.0 / 900.0, folded.moves.getValue("p1"), 1e-9)
    }

    @Test
    fun aDesktopFoldIsUnfoldedWithoutLosingThePicture() {
        // Saved by the desktop: section "a" folded with p1 at 0.25 of its hidden box (888 px).
        val hiddenBox = ch.fasrv.fanotes.json.parseJson(
            """{"widthPx":900,"heightPx":888,"strokes":[],"pictures":[{"id":"p1","y":0.25},{"id":"bad id","y":0.5}]}""",
        ) as ch.fasrv.fanotes.json.JsonValue.Obj
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 1512.0)
        val section = ch.fasrv.fanotes.json.JsonValue.Obj().also {
            it.put("id", ch.fasrv.fanotes.json.jsonString("a"))
            it.put("top", ch.fasrv.fanotes.json.jsonNumber(0.1))
            it.put("bodyTop", ch.fasrv.fanotes.json.jsonNumber(0.13))
            it.put("collapsed", ch.fasrv.fanotes.json.jsonBool(true))
            it.put("hidden", hiddenBox)
        }
        val extras = base.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("sections", ch.fasrv.fanotes.json.JsonValue.Arr(mutableListOf(section)))
        val document = base.copy(extras = extras)
        assertEquals(setOf("p1"), hiddenSectionPictureIds(document))
        val unfolded = toggleSectionWithPictures(document, "a", emptyList())
        // Body top 0.13 of 1512 = 196.56 px; hidden y 0.25 of 888 px = 222 px below it, on the regrown sheet of 2400 px.
        assertEquals((0.13 * 1512.0 + 0.25 * 888.0) / 900.0, unfolded.moves.getValue("p1"), 1e-9)
        assertTrue(unfolded.hidden.isEmpty())
        // The readable place is used up; the entry no client reads stays in the file (on the open section).
        val saved = unfolded.document.extras["sections"]!!.stringify()
        assertTrue("\"p1\"" !in saved && "\"bad id\"" in saved, saved)
    }

    @Test
    fun insertingASectionMovesPicturesLikeInk() {
        val document = pictureDocument()
        val inserted = insertSectionWithPictures(document, 0.8, listOf(p1, p2))
        // Header 72 px at y = 1920 px; nothing below it, so the page grows to 2472 px and the pictures keep their paper pixel.
        assertEquals(600.0 / 900.0, inserted.moves.getValue("p1"), 1e-9)
        assertEquals(1500.0 / 900.0, inserted.moves.getValue("p2"), 1e-9)
        // A header at 120 px, 120 px above section "a": 72 px header plus 24 px so the new body is not squeezed.
        val above = insertSectionWithPictures(document, 0.05, listOf(p1, p2))
        assertEquals((600.0 + 96.0) / 900.0, above.moves.getValue("p1"), 1e-9)
        assertEquals((1500.0 + 96.0) / 900.0, above.moves.getValue("p2"), 1e-9)
    }

    @Test
    fun withoutPicturesTheEditIsTheOldOne() {
        val document = pictureDocument()
        val plain = toggleSection(document, "a")
        val edit = toggleSectionWithPictures(document, "a", emptyList())
        assertEquals(plain.sourceHeight, edit.document.sourceHeight, 1e-9)
        assertEquals(plain.strokes.size, edit.document.strokes.size)
        assertTrue(edit.moves.isEmpty() && edit.hidden.isEmpty())
    }
}

/** Desktop section fields (title, edges, subsections, fields from newer clients) survive every Android save path. */
class InkSectionsDesktopFieldsTest {
    private val desktopSections = """[""" +
        """{"id":"a","top":0.1,"bodyTop":0.13,"collapsed":false,"left":0.1,"width":0.8,"title":"Kapitel 1","hidden":null,"futureField":{"kept":[1,"x"]}},""" +
        """{"id":"a1","top":0.2,"bodyTop":0.22,"collapsed":false,"parentId":"a","left":0.1,"width":0.8,"title":"Teil","hidden":null,"futureSub":true},""" +
        """{"id":"b","top":0.5,"bodyTop":0.53,"collapsed":true,"left":0.1,"width":0.8,"title":"Zu","hidden":{"widthPx":900,"heightPx":300,"strokes":[],""" +
        """"sections":[{"id":"b1","top":0.2,"bodyTop":0.3,"collapsed":false,"parentId":"b","left":0.1,"width":0.8,"title":"Geparkt","hidden":null,"futureParked":1}],""" +
        """"pictures":[{"id":"w1","y":0.5}],"futureBox":"box"}}""" +
        """]"""

    private fun document(): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 2000.0)
        val extras = base.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("sections", ch.fasrv.fanotes.json.parseJson(desktopSections))
        return base.copy(extras = extras)
    }

    /** Every field of every stored section (parked ones too) except the edges a page change remaps. */
    private fun fieldsOf(document: InkDocument, skip: Set<String> = setOf("top", "bodyTop")): Map<String, String> {
        val out = LinkedHashMap<String, String>()
        fun walk(value: ch.fasrv.fanotes.json.JsonValue?) {
            val items = (value as? ch.fasrv.fanotes.json.JsonValue.Arr)?.items ?: return
            for (item in items) {
                val obj = item as ch.fasrv.fanotes.json.JsonValue.Obj
                val id = obj.string("id")!!
                for ((key, field) in obj.fields) {
                    if (key in skip) continue
                    if (key == "hidden" && field is ch.fasrv.fanotes.json.JsonValue.Obj) {
                        for ((boxKey, boxField) in field.fields) if (boxKey != "sections") out["$id.hidden.$boxKey"] = boxField.stringify()
                        walk(field["sections"])
                    } else {
                        out["$id.$key"] = field.stringify()
                    }
                }
            }
        }
        walk(document.extras["sections"])
        return out
    }

    /** The whole note written and read back, as a save and the next open do. */
    private fun saved(document: InkDocument): InkDocument =
        parseInkDocument(parseJson(document.toJson().stringify()) as ch.fasrv.fanotes.json.JsonValue.Obj, "Seite", "dots", "2026-01-01T00:00:00.000Z")

    private fun parseJson(text: String) = ch.fasrv.fanotes.json.parseJson(text)

    @Test
    fun aSheetGrowOnAndroidKeepsTitlesEdgesSubsectionsAndUnknownFields() {
        val before = document()
        val grown = growDocument(before, 450.0, before.sourceHeight - 10.0)
        assertTrue(grown.document.sourceHeight > before.sourceHeight)
        val after = saved(grown.document)
        assertEquals(fieldsOf(before), fieldsOf(after))
        val sections = sectionsOf(after)
        assertEquals(listOf("a", "a1", "b"), sections.map { it.id })
        assertEquals("a", sections[1].parentId)
        assertEquals("Kapitel 1", sections[0].title)
        assertEquals(0.1, sections[0].left, 1e-12)
        assertEquals(0.8, sections[0].width, 1e-12)
        assertEquals("b", sections[2].hidden!!.sections.single().parentId)
        assertEquals(0.1 * before.sourceHeight, sections[0].top * after.sourceHeight, 1e-6)
    }

    @Test
    fun aLeftPadMovesTheBandEdgesWithThePaper() {
        val before = document()
        val grown = growDocument(before, 5.0, 1000.0)
        assertTrue(grown.padX > 0.0)
        val width = grown.document.sourceWidth
        val section = sectionsOf(grown.document).first()
        assertEquals((0.1 * 900.0 + grown.padX) / width, section.left, 1e-12)
        assertEquals((0.8 * 900.0 + grown.padX) / width, section.width, 1e-12)
        // Parked bands share the edges.
        assertEquals(section.left, sectionsOf(grown.document)[2].hidden!!.sections.single().left, 1e-12)
        val keep = fieldsOf(before, setOf("top", "bodyTop", "left", "width")).filterKeys { !it.startsWith("b.hidden.") }
        assertEquals(keep, fieldsOf(saved(grown.document), setOf("top", "bodyTop", "left", "width")).filterKeys { !it.startsWith("b.hidden.") })
    }

    @Test
    fun otherSavePathsKeepEveryField() {
        val before = document()
        val expected = fieldsOf(before)
        // A plain re-save, a right/bottom extend, an edit of another band, and the hidden-ink pad.
        assertEquals(expected, fieldsOf(saved(withSections(before, sectionsOf(before)))))
        assertEquals(expected, fieldsOf(saved(extendPage(before, 900.0, 2600.0))))
        val inserted = insertSectionWithPictures(before, 0.9, emptyList(), "c")
        assertEquals(expected, fieldsOf(saved(inserted.document)).filterKeys { !it.startsWith("c.") })
        val retitled = setSectionTitle(before, "a1", "Neu").document
        assertEquals(expected + ("a1.title" to "\"Neu\""), fieldsOf(saved(retitled)))
        val padded = keepHiddenSectionInkOnPage(before, 120.0)
        assertEquals(expected - "b.hidden.widthPx", fieldsOf(saved(padded)) - "b.hidden.widthPx")
        // Folding the open band keeps its own fields; unfolding the folded one brings its parked band back intact.
        val folded = toggleSection(before, "a")
        assertEquals("{\"kept\":[1,\"x\"]}", fieldsOf(saved(folded))["a.futureField"])
        val unfolded = saved(toggleSection(before, "b"))
        assertEquals("1", fieldsOf(unfolded)["b1.futureParked"])
        assertEquals("\"Geparkt\"", fieldsOf(unfolded)["b1.title"])
        assertEquals("b", sectionsOf(unfolded).first { it.id == "b1" }.parentId)
    }

    @Test
    fun aStoredSubsectionWithoutItsSectionStaysInTheFile() {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z")
        val extras = base.extras.deepCopy() as ch.fasrv.fanotes.json.JsonValue.Obj
        extras.put("sections", parseJson("""[{"id":"o","top":0.2,"bodyTop":0.25,"collapsed":false,"parentId":"gone","hidden":null}]"""))
        val document = base.copy(extras = extras)
        assertTrue(sectionsOf(document).isEmpty())
        val next = insertSection(document, 0.6)
        val text = next.extras["sections"]!!.stringify()
        assertTrue("\"parentId\":\"gone\"" in text, text)
        assertEquals(1, sectionsOf(next).size)
    }

    @Test
    fun bandEdgesAtTheSheetEdgeStickAndNarrowedEdgesFollowTheInk() {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 2000.0)
        fun doc(vararg bands: InkSection) = withSections(base, bands.toList())
        fun band(id: String, left: Double, right: Double, parked: List<InkSection> = emptyList()) = InkSection(
            id, 0.1, 0.136, collapsed = parked.isNotEmpty(), left = left, width = right,
            hidden = if (parked.isEmpty()) null else HiddenSectionInk(900.0, 100.0, emptyList(), sections = parked),
        )
        // Untouched full width: a right grow, a left pad and a rescale (prev = 900 / 1153, next = 1) leave it on both edges.
        val full = doc(band("f", 0.0, 1.0, parked = listOf(InkSection("p", 0.2, 0.3, parentId = "f"))))
        assertTrue(keepSectionEdgesOnPage(full, 900.0, 1200.0, 0.0) === full, "a full-width band does not move")
        val padded = keepSectionEdgesOnPage(keepSectionEdgesOnPage(full, 900.0, 1000.0, 100.0), 900.0 / 1153.0, 1.0, 0.0)
        val f = sectionsOf(padded).single()
        assertEquals(0.0 to 1.0, f.left to f.width)
        assertEquals(0.0 to 1.0, f.hidden!!.sections.single().let { it.left to it.width }, "a parked band too")
        // One narrowed edge follows the ink; the other stays on the sheet edge.
        val leftOnly = sectionsOf(keepSectionEdgesOnPage(doc(band("l", 0.2, 1.0)), 900.0, 1000.0, 100.0)).single()
        assertEquals(280.0, leftOnly.left * 1000.0, 1e-9)
        assertEquals(1.0, leftOnly.width)
        val rightOnly = sectionsOf(keepSectionEdgesOnPage(doc(band("r", 0.0, 0.7)), 900.0 / 1153.0, 1.0, 0.0)).single()
        assertEquals(0.0, rightOnly.left)
        assertEquals(630.0, rightOnly.width * 1153.0, 1e-9)
        // The 0.28 minimum span is kept after the remap: the left edge stays on its ink, the right edge moves out,
        // and a reload reads the same edges back.
        val narrow = keepSectionEdgesOnPage(doc(band("n", 0.3, 0.58)), 900.0 / 1153.0, 1.0, 0.0)
        val n = sectionsOf(narrow).single()
        assertEquals(270.0, n.left * 1153.0, 1e-9)
        assertEquals(SUBSECTION_WIDTH_MIN, n.width - n.left, 1e-9)
        val reread = sectionsOf(withSections(narrow, sectionsOf(narrow))).single()
        assertEquals(n.left, reread.left)
        assertEquals(n.width, reread.width)
        // A left edge pushed past the minimum span stops at the last minimum span of the sheet.
        val squeezed = sectionsOf(keepSectionEdgesOnPage(doc(band("s", 0.75, 1.0)), 900.0, 1000.0, 100.0)).single()
        assertEquals(1.0 - SUBSECTION_WIDTH_MIN, squeezed.left, 1e-12)
        assertEquals(1.0, squeezed.width)
        assertEquals(0.72 to 1.0, fitSectionEdges(0.9, 0.95).let { (l, r) -> (Math.round(l * 100) / 100.0) to r })
    }
}

class InkSectionsGeometryTest {
    // Sheet 900 x 2000 px; section "a" header 200-272 px, band from 90 to 720 px; "b" header at 1000 px.
    private fun document(): InkDocument {
        val base = newInkDocument("Seite", "dots", "2026-01-01T00:00:00.000Z").copy(sourceWidth = 900.0, sourceHeight = 2000.0)
        val title = InkStroke(listOf(StrokePoint(0.5, 230.0 / 2000.0, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(0.6, 300.0 / 2000.0, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, "#202333")
        val body = InkStroke(listOf(StrokePoint(0.5, 400.0 / 2000.0, 0.0, 0.5, 0.0, 0.0, "pen")), 3.0, false, "#202333")
        return withSections(
            base.copy(strokes = listOf(title, body)),
            listOf(
                InkSection("a", 0.1, 0.136, left = 0.1, width = 0.8),
                InkSection("b", 0.5, 0.536, left = 0.1, width = 0.8),
            ),
        )
    }

    private fun at(document: InkDocument, xPx: Double, yPx: Double, slop: Double = 0.0) = sectionHitAt(document, xPx / 900.0, yPx / 2000.0, slop)

    @Test
    fun controlsSitWhereTheDesktopDrawsThem() {
        val doc = document()
        // Fold arrow: 30 px box 14 px in from the band's left edge (90 px), centred in the header (236 px).
        assertEquals(SectionHit("a", SectionHitPart.TOGGLE), at(doc, 90.0 + 14.0 + 15.0, 236.0))
        assertEquals(SectionHit("a", SectionHitPart.MOVE), at(doc, 90.0 + 48.0 + 11.0, 236.0))
        assertEquals(SectionHit("a", SectionHitPart.REMOVE), at(doc, 720.0 - 14.0 - 11.0, 236.0))
        assertEquals(SectionHit("a", SectionHitPart.TITLE), at(doc, 400.0, 236.0))
        assertEquals(SectionHit("a", SectionHitPart.HEADER), at(doc, 400.0, 203.0))
        // Width grips reach 6 px outside the band and 8 px into it.
        assertEquals(SectionHit("a", SectionHitPart.LEFT_EDGE), at(doc, 85.0, 210.0))
        assertEquals(SectionHit("a", SectionHitPart.RIGHT_EDGE), at(doc, 725.0, 210.0))
        assertEquals(null, at(doc, 728.0, 210.0))
        // Height bar: 96 x 16 centred on the band, bottom on b's header top (1000 px).
        assertEquals(SectionHit("a", SectionHitPart.HEIGHT_BAR), at(doc, 405.0, 990.0))
        assertEquals(SectionHit("a", SectionHitPart.BODY), at(doc, 405.0, 980.0))
        assertEquals(SectionHit("a", SectionHitPart.HEIGHT_BAR), at(doc, 405.0, 980.0, slop = 8.0))
        // The last band has no bar; the body reaches the page end. Above the first header there is nothing.
        assertEquals(null, sectionGeometry(doc)[1].heightBar)
        assertEquals(SectionHit("b", SectionHitPart.BODY), at(doc, 50.0, 1900.0))
        assertEquals(null, at(doc, 400.0, 100.0))
    }

    @Test
    fun aTouchFindsTheFoldArrowInAGrownBoxWithoutTheGripsInTheWay() {
        val bands = sectionGeometry(document())
        fun at(xPx: Double, yPx: Double, slopPx: Double = 0.0) = sectionToggleAt(bands, xPx / 900.0, yPx / 2000.0, slopPx / 900.0, slopPx / 2000.0)
        // The desktop box is 104-134 x 221-251 px.
        assertEquals("a", at(119.0, 236.0))
        assertEquals(null, at(95.0, 236.0))
        // Grown (for example to 48 dp on screen while zoomed out) it reaches over the left grip.
        assertEquals("a", at(95.0, 236.0, slopPx = 20.0))
        assertEquals("a", at(119.0, 265.0, slopPx = 20.0))
        assertEquals(null, at(119.0, 300.0, slopPx = 20.0))
        // Two grown boxes overlapping: the nearer arrow wins.
        assertEquals("b", at(119.0, 1000.0, slopPx = 1000.0))
        assertEquals("a", at(119.0, 300.0, slopPx = 1000.0))
    }

    @Test
    fun handwritingInTheHeaderIsTheTitle() {
        val doc = document()
        // The first stroke starts in a's header (230 px) and reaches into the body: it still counts, by its top.
        assertEquals(listOf(0), sectionHeaderStrokeIndexes(doc, "a"))
        assertTrue(sectionHasHandwrittenTitle(doc, "a"))
        assertTrue(!sectionHasHandwrittenTitle(doc, "b"))
        val infos = sectionInfos(doc)
        assertEquals(listOf(true, false), infos.map { it.headerHasInk })
        assertEquals(0.8, infos[0].right, 1e-12)
        assertEquals(0, infos[0].hiddenStrokeCount)
        val folded = toggleSection(doc, "a")
        assertEquals(1, sectionInfos(folded).first { it.id == "a" }.hiddenStrokeCount)
    }

    @Test
    fun subsectionsAreNotHeadingSlots() {
        val doc = insertSubsection(document(), 600.0 / 2000.0)
        val sub = sectionsOf(doc).single { it.parentId == "a" }
        assertEquals(-1, topLevelSectionIndex(doc, sub.id))
        assertEquals(1, topLevelSectionIndex(doc, "b"))
        assertEquals(SUBSECTION_HEADER_PX, (sub.bodyTop - sub.top) * doc.sourceHeight, 1e-6)
        assertEquals(0.1, sub.left, 1e-12)
    }
}
