package ch.fasrv.fanotes.ink

import ch.fasrv.fanotes.famd.isoNow
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import java.nio.file.Files
import kotlin.math.abs
import kotlin.math.roundToLong
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotEquals
import kotlin.test.assertTrue

private const val NOW = "2026-12-28T08:00:00.000Z"

private fun px(value: Double): Long = (value * 1000).roundToLong()

/** Where each stroke lies on the paper, in thousandths of a page unit, in an order that a fold does not change. */
internal fun InkDocument.inkPlaces(): List<String> =
    strokes.map { s -> (0 until s.pointCount).joinToString(" ") { "${px(s.x(it) * sourceWidth)},${px(s.y(it) * sourceHeight)}" } }.sorted()

/** The shapes of all strokes, hidden ones too, without their place: a section edit moves strokes and changes none. */
private fun InkDocument.inkShapes(): List<DoubleArray> {
    fun shape(s: InkStroke, width: Double, height: Double) =
        DoubleArray(s.pointCount * 2) { if (it % 2 == 0) (s.x(it / 2) - s.x(0)) * width else (s.y(it / 2) - s.y(0)) * height }
    fun hidden(sections: List<InkSection>): List<DoubleArray> = sections.flatMap { section ->
        val box = section.hidden ?: return@flatMap emptyList()
        box.strokes.map { shape(it, box.widthPx, box.heightPx) } + hidden(box.sections)
    }
    return strokes.map { shape(it, sourceWidth, sourceHeight) } + hidden(sectionsOf(this))
}

/**
 * Every shape of [a] is one of [b] and the other way round, to a hundredth of a page unit (a folded section's strokes
 * are kept in the file's numbers).
 */
private fun sameShapes(a: List<DoubleArray>, b: List<DoubleArray>): Boolean {
    if (a.size != b.size) return false
    val left = b.toMutableList()
    return a.all { one ->
        val at = left.indexOfFirst { other -> other.size == one.size && one.indices.all { abs(one[it] - other[it]) < 0.01 } }
        if (at >= 0) left.removeAt(at)
        at >= 0
    }
}

// Writing near the top or left edge puts paper in there, and undoing the stroke leaves that paper (`originX`/`originY`
// count it). So two states of a note are compared on the paper it started with: exactly that growth is taken out.

/** The place of every point of every stroke, in page units from the corner of the first paper. */
private fun InkDocument.inkPoints(): List<DoubleArray> = strokes.map { s ->
    DoubleArray(s.pointCount * 2) { if (it % 2 == 0) s.x(it / 2) * sourceWidth - originX else s.y(it / 2) * sourceHeight - originY }
}

private fun InkDocument.bandPlaces(): List<String> =
    sectionsOf(this).map { "${it.id} ${px(it.top * sourceHeight - originY)} ${px(it.bodyTop * sourceHeight - originY)} ${it.collapsed}" }.sorted()

/** What the folded bodies keep, by section: the box, its ink, parked bands, pictures and text boxes, in page units. */
private fun InkDocument.foldedPlaces(): List<Pair<String, DoubleArray>> {
    fun visit(sections: List<InkSection>): List<Pair<String, DoubleArray>> = sections.sortedBy { it.id }.flatMap { section ->
        val box = section.hidden ?: return@flatMap emptyList()
        val places = arrayListOf(box.widthPx - originX, box.heightPx)
        for (s in box.strokes) for (i in 0 until s.pointCount) { places += s.x(i) * box.widthPx - originX; places += s.y(i) * box.heightPx }
        for (sub in box.sections) { places += sub.top * box.heightPx; places += sub.bodyTop * box.heightPx }
        for (p in box.pictures) places += p.y * box.heightPx
        for (t in box.textBoxes) places += t.y * box.heightPx
        val what = "${section.id} ${box.strokes.map { it.pointCount }} ${box.sections.map { it.id }} ${box.pictures.map { it.id }} ${box.textBoxes.map { it.id }}"
        listOf(what to places.toDoubleArray()) + visit(box.sections)
    }
    return visit(sectionsOf(this))
}

private fun sameFolded(a: List<Pair<String, DoubleArray>>, b: List<Pair<String, DoubleArray>>): Boolean =
    a.size == b.size && a.zip(b).all { (one, other) ->
        one.first == other.first && one.second.size == other.second.size && one.second.indices.all { abs(one.second[it] - other.second[it]) < 0.01 }
    }

/** Strokes with a point above or below the page. */
private fun InkDocument.offPage(): Int = strokes.count { it.bounds()[1] < -1e-9 || it.bounds()[3] > 1.0 + 1e-9 }

/** Section heads that end below the page, as stored: one far enough down is not read any more. */
private fun InkDocument.headsOffPage(): Int = (extras["sections"] as? ch.fasrv.fanotes.json.JsonValue.Arr)?.items.orEmpty().count {
    val bodyTop = (it as ch.fasrv.fanotes.json.JsonValue.Obj)["bodyTop"] as ch.fasrv.fanotes.json.JsonValue.Num
    bodyTop.value * sourceHeight > sourceHeight + 1e-3
}

private fun InkDocument.lowestPx(): Double = (strokes.maxOfOrNull { it.bounds()[3] } ?: 0.0) * sourceHeight

/** A page as the apps hold it: the ink, and the places of pictures and text boxes (in page widths). */
internal data class Page(val document: InkDocument, val pictures: List<SheetPictureSpan>, val boxes: List<SheetTextBoxSpan>)

internal data class Step(val before: Page, val kind: String, val id: String, val number: Double, val edit: SectionEdit)

private fun Page.after(edit: SectionEdit) = Page(
    edit.document,
    pictures.map { p -> edit.moves[p.id]?.let { SheetPictureSpan(p.id, it, it + p.bottom - p.top) } ?: p },
    boxes.map { b -> edit.textBoxMoves[b.id]?.let { SheetTextBoxSpan(b.id, it, it + b.bottom - b.top) } ?: b },
)

private fun InkSession.pen(points: List<Pair<Double, Double>>) {
    beginStroke()
    var t = 0.0
    for ((a, b) in points.zipWithNext()) {
        val steps = (maxOf(abs(b.first - a.first), abs(b.second - a.second)) / 8).toInt().coerceAtLeast(1)
        for (i in 0..steps) {
            val x = a.first + (b.first - a.first) * i / steps
            val y = a.second + (b.second - a.second) * i / steps
            t += 8.0
            addSample(StrokePoint(x / document.sourceWidth, y / document.sourceHeight, t, 0.6, 0.0, 0.0, "pen"))
        }
    }
    endStroke(StrokeStyle(), NOW)
}

/** What a walk found: the first thing that was wrong, or null. [onStep] sees every section edit. */
internal fun foldWalk(seed: Int, rounds: Int = 40, onStep: (Step) -> Unit = {}): Pair<String?, InkDocument> {
    val random = Random(seed)
    val session = InkSession(newInkDocument("P", "dots", NOW))
    // In page widths, all on the first page (1273 units = 1.41 widths).
    var pictures = listOf(SheetPictureSpan("p1", 0.2, 0.35), SheetPictureSpan("p2", 0.9, 1.0))
    var boxes = listOf(SheetTextBoxSpan("t1", 0.1, 0.16), SheetTextBoxSpan("t2", 1.1, 1.18))
    val pages = arrayListOf(Triple(session.document, pictures, boxes))
    var at = 0
    var id = 0
    val log = StringBuilder()
    fun samePlaces(a: InkDocument, b: InkDocument) =
        sameShapes(a.inkPoints(), b.inkPoints()) && a.bandPlaces() == b.bandPlaces() && sameFolded(a.foldedPlaces(), b.foldedPlaces())
    fun sameSize(a: InkDocument, b: InkDocument) =
        a.sourceWidth == b.sourceWidth && a.sourceHeight == b.sourceHeight && a.originX == b.originX && a.originY == b.originY
    fun push() {
        while (pages.size > at + 1) pages.removeAt(pages.size - 1)
        pages += Triple(session.document, pictures, boxes)
        at++
    }
    for (round in 0 until rounds) {
        val kind = random.nextInt(20)
        log.append("$kind ")
        val height = session.document.sourceHeight
        val bands = sectionsOf(session.document)
        val band = bands.randomOrNull(random)
        var op: Triple<String, String, Double>? = null
        fun y(from: Double = 150.0) = random.nextDouble(from, maxOf(from + 1, height - 30))
        when (kind) {
            0, 1, 2 -> { val x = random.nextDouble(150.0, 550.0); val at0 = y(); session.pen(listOf(x to at0, x + random.nextDouble(20.0, 200.0) to at0)); push() }
            // Long strokes that start high and reach far down: a margin line, a frame, an arrow.
            3 -> { val top = random.nextDouble(150.0, 500.0); session.pen(listOf(130.0 to top, 130.0 to y(top))); push() }
            4 -> { val top = y(); val bottom = y(top); session.pen(listOf(160.0 to top, 740.0 to top, 740.0 to bottom, 160.0 to bottom, 160.0 to top)); push() }
            5 -> { val top = y(); val bottom = y(top); session.pen(listOf(250.0 to top, 600.0 to bottom, 570.0 to bottom - 30, 600.0 to bottom, 560.0 to bottom)); push() }
            6, 7 -> if (bands.size < 4) op = Triple(if (kind == 7 && bands.isNotEmpty()) "insertSub" else "insert", "s${++id}", random.nextDouble(0.03, 0.95))
            8, 9, 10 -> band?.let { op = Triple("toggle", it.id, 0.0) }
            11 -> band?.let { op = Triple("reorder", it.id, random.nextInt(bands.size).toDouble()) }
            12 -> band?.let { op = Triple("resize", it.id, random.nextDouble(-600.0, 400.0).roundToLong().toDouble()) }
            13 -> band?.let { op = Triple("header", it.id, random.nextDouble(-500.0, 300.0).roundToLong().toDouble()) }
            14 -> band?.let { op = Triple("remove", it.id, 0.0) }
            in 15..17 -> if (at > 0 && session.undo()) {
                at--
                pictures = pages[at].second; boxes = pages[at].third
                if (!samePlaces(session.document, pages[at].first)) return "undo does not give page $at back [$log]" to session.document
            }
            else -> if (at < pages.size - 1 && session.redo()) {
                at++
                pictures = pages[at].second; boxes = pages[at].third
                if (!samePlaces(session.document, pages[at].first)) return "redo does not give page $at back [$log]" to session.document
            }
        }
        op?.let { (name, target, number) ->
            val before = Page(session.document, pictures, boxes)
            val edit = sectionOp(before, name, target, number)
            if (!edit.changed) return@let
            onStep(Step(before, name, target, number, edit))
            if (!sameShapes(before.document.inkShapes(), edit.document.inkShapes())) return "$name changed a stroke [$log]" to edit.document
            if (before.document.offPage() == 0 && edit.document.offPage() > 0) return "$name left ink off the page, page ${edit.document.sourceHeight}, lowest ${edit.document.lowestPx()} [$log]" to edit.document
            if (edit.document.headsOffPage() > 0) return "$name left a section head below the page [$log]" to edit.document
            // A body of no height folds into a box of 1 px, which the unfold gives the page (as on the desktop): not checked here.
            val boxed = if (name == "toggle") sectionsOf(edit.document).first { it.id == target }.let { if (it.collapsed) it.hidden?.heightPx else null } else null
            if (boxed != null && boxed > 1.0) {
                val folded = before.after(edit)
                val open = folded.after(sectionOp(folded, "toggle", target, 0.0))
                if (!sameShapes(open.document.inkPoints(), before.document.inkPoints())) return "fold and unfold moved ink [$log]" to edit.document
                if (open.document.bandPlaces() != before.document.bandPlaces()) return "fold and unfold moved a band [$log]" to edit.document
                for ((a, b) in open.pictures.zip(before.pictures)) if (abs(a.top - b.top) > 1e-6) return "fold and unfold moved picture ${a.id} [$log]" to edit.document
                for ((a, b) in open.boxes.zip(before.boxes)) if (abs(a.top - b.top) > 1e-6) return "fold and unfold moved box ${a.id} [$log]" to edit.document
            }
            session.updateDocument(edit.document)
            // The step's own undo and redo give the height and every place back exactly.
            val made = session.document
            if (session.undo()) {
                if (!samePlaces(session.document, before.document) || !sameSize(session.document, before.document)) return "undo of $name gives another page [$log]" to session.document
                if (!session.redo() || !samePlaces(session.document, made) || !sameSize(session.document, made)) return "redo of $name gives another page [$log]" to session.document
            }
            val next = before.after(edit)
            pictures = next.pictures; boxes = next.boxes
            push()
        }
        if (session.document.offPage() > 0) return "ink off the page after round $round [$log]" to session.document
        if (session.document.headsOffPage() > 0) return "a section head below the page after round $round [$log]" to session.document
    }
    return null to session.document
}

internal fun sectionOp(page: Page, name: String, id: String, number: Double): SectionEdit {
    val (document, pictures, boxes) = page
    return when (name) {
        "insert" -> insertSectionWithPictures(document, number, pictures, id, textBoxes = boxes)
        "insertSub" -> insertSubsectionWithPictures(document, number, pictures, id, textBoxes = boxes)
        "toggle" -> toggleSectionWithPictures(document, id, pictures, textBoxes = boxes)
        "reorder" -> reorderSectionWithPictures(document, id, number.toInt(), pictures, textBoxes = boxes)
        "resize" -> resizeSectionBodyWithPictures(document, id, number, pictures, textBoxes = boxes)
        "header" -> moveSectionHeaderWithPictures(document, id, number, pictures, textBoxes = boxes)
        "remove" -> removeSectionWithPictures(document, id, pictures, textBoxes = boxes)
        else -> error(name)
    }
}

/** A section edit never leaves handwriting below the end of the page, where it is not seen and cannot be rubbed out. */
class SectionFoldKeepsInkTest {
    private fun line(x: Double, top: Double, bottom: Double, height: Double) = InkStroke(
        listOf(StrokePoint(x / 900, top / height, 0.0, 0.5, 0.0, 0.0, "pen"), StrokePoint(x / 900, bottom / height, 8.0, 0.5, 0.0, 0.0, "pen")), 3.0, true, "#202333",
    )

    private fun page(height: Double, strokes: List<InkStroke>, vararg bands: Pair<String, Pair<Double, Double>>) = withSections(
        newInkDocument("P", "lines", NOW).copy(sourceHeight = height, strokes = strokes),
        bands.map { InkSection(it.first, it.second.first / height, it.second.second / height) },
    )

    /** A margin line beside two sections, the upper one empty: the smallest fold that left ink below the end. */
    private val margin = page(1144.0, listOf(line(130.0, 10.0, 1000.0, 1144.0)), "a" to (100.0 to 180.0), "b" to (500.0 to 580.0))

    @Test
    fun aFoldKeepsTheLineOnThePage() {
        val folded = toggleSection(margin, "a")
        assertEquals(1144.0, folded.sourceHeight)
        assertEquals(margin.inkPlaces(), folded.inkPlaces())
        assertEquals(0, folded.offPage())
        // The band below moved up by what was folded, as before.
        assertEquals(px(180.0), px(sectionsOf(folded).first { it.id == "b" }.top * folded.sourceHeight))
    }

    @Test
    fun theOtherSectionEditsThatShortenThePageKeepItToo() {
        val short = resizeSectionBodyWithPictures(margin, "a", -250.0).document
        val raised = moveSectionHeaderWithPictures(margin, "b", -250.0).document
        for (next in listOf(short, raised)) {
            assertNotEquals(margin.bandPlaces(), next.bandPlaces())
            assertEquals(margin.inkPlaces(), next.inkPlaces())
            assertEquals(1144.0, next.sourceHeight)
        }
        // A section moved down takes a stroke that reaches past its end with it.
        val tall = page(1144.0, listOf(line(130.0, 200.0, 1000.0, 1144.0)), "a" to (100.0 to 180.0), "b" to (500.0 to 580.0))
        val moved = reorderSectionWithPictures(tall, "a", 1).document
        assertEquals(0, moved.offPage())
        assertEquals(moved.lowestPx() + WRITE_MARGIN_Y, moved.sourceHeight, 0.5)
    }

    @Test
    fun tenFoldsAndUnfoldsMakeThePageLongerOnce() {
        val start = page(
            1144.0, listOf(line(130.0, 10.0, 1000.0, 1144.0), line(300.0, 300.0, 330.0, 1144.0), line(300.0, 700.0, 730.5, 1144.0)),
            "a" to (100.0 to 180.0), "b" to (500.0 to 580.0),
        )
        var document = start
        val heights = ArrayList<Double>()
        repeat(10) {
            document = toggleSection(document, "a")
            assertEquals(0, document.offPage())
            heights += document.sourceHeight
            document = toggleSection(document, "a")
            heights += document.sourceHeight
            assertEquals(start.inkPlaces(), document.inkPlaces())
            assertEquals(start.bandPlaces(), document.bandPlaces())
        }
        assertEquals(1, heights.filterIndexed { index, _ -> index % 2 == 1 }.distinct().size, "$heights")
        assertEquals(1, heights.filterIndexed { index, _ -> index % 2 == 0 }.distinct().size, "$heights")
    }

    @Test
    fun aPageThatAlreadyHasAStrokeBelowItsEndTakesItBackAndCutsNothing() {
        val hanging = page(800.0, listOf(line(130.0, 10.0, 1000.0, 800.0)), "a" to (100.0 to 180.0))
        val next = toggleSection(hanging, "a")
        assertEquals(hanging.inkPlaces(), next.inkPlaces())
        assertEquals(1144.0, next.sourceHeight)
        // Naming a section or moving its edges is no edit of the page: it stays as it is.
        assertEquals(800.0, setSectionTitle(hanging, "a", "Neu").document.sourceHeight)
        assertEquals(800.0, setSectionEdges(hanging, "a", null, 0.6).document.sourceHeight)
    }

    @Test
    fun atTheLengthLimitNothingIsCut() {
        val cap = WRITE_CAP_HEIGHT
        val full = page(cap, listOf(line(130.0, 10.0, cap - 20, cap)), "a" to (100.0 to 180.0), "b" to (5000.0 to 5080.0))
        val folded = toggleSection(full, "a")
        assertEquals(cap, folded.sourceHeight)
        assertEquals(full.inkPlaces(), folded.inkPlaces())
        // Past the limit already: the page grows to it and the stroke stays where it is.
        val over = page(20_000.0, listOf(line(130.0, 10.0, cap + 500, 20_000.0)), "a" to (100.0 to 180.0))
        val next = toggleSection(over, "a")
        assertEquals(cap, next.sourceHeight)
        assertEquals(over.inkPlaces(), next.inkPlaces())
    }

    /** The desktop leaves a PDF's sheet to its pages (`fitPageToInk`); a sheet with `ink.pdfLayout` is one. */
    @Test
    fun aPdfSheetIsNotFitted() {
        val pdf = margin.copy(extras = margin.extras.let { extras -> ch.fasrv.fanotes.json.JsonValue.Obj(LinkedHashMap(extras.fields)).also { it.put(PDF_INK_LAYOUT_KEY, ch.fasrv.fanotes.json.JsonValue.Obj()) } })
        assertEquals(1144.0 - 320.0, toggleSection(withSections(pdf, listOf(InkSection("a", 100.0 / 1144, 180.0 / 1144), InkSection("b", 500.0 / 1144, 580.0 / 1144))), "a").sourceHeight)
    }

    /**
     * 600 walks: writing with long strokes among it, insert, fold, unfold, move, height, header, dissolve, undo and
     * redo, then saved, opened and folded again. No ink off the page, no stroke changed, everything back on unfold.
     */
    @Test
    fun walksThroughSectionEditsKeepEveryStrokeOnThePage() {
        val root = Files.createTempDirectory("fold-walk")
        val store = NoteStore(DirectoryVault(root))
        val path = store.createMarkdown("", "Walk", NOW)
        val failures = ArrayList<String>()
        var folds = 0
        for (seed in 1..600) {
            val (failure, last) = foldWalk(seed) { if (it.kind == "toggle") folds++ }
            if (failure != null) { failures += "seed $seed: $failure"; continue }
            val opened = store.readNote(path)
            store.save(opened, last, opened.markdown, isoNow(1_780_000_000_000L + seed * 1000L))
            val read = store.readNote(path).document
            if (read.sourceHeight != last.sourceHeight || read.strokes.size != last.strokes.size || read.offPage() > 0) {
                failures += "seed $seed: the saved page is another one"
                continue
            }
            // Saved packed: a quantized place is within a hundredth of a page unit.
            for ((a, b) in read.strokes.zip(last.strokes)) for (i in 0 until a.pointCount) {
                if (abs(a.x(i) - b.x(i)) * read.sourceWidth > 0.05 || abs(a.y(i) - b.y(i)) * read.sourceHeight > 0.6) { failures += "seed $seed: a saved point moved"; break }
            }
            for (band in sectionsOf(read)) {
                val next = toggleSection(read, band.id)
                if (next.headsOffPage() > 0) failures += "seed $seed: the opened page loses a section head"
                if (next.offPage() > 0) failures += "seed $seed: the opened page loses ink on ${if (band.collapsed) "unfold" else "fold"}"
            }
        }
        root.toFile().deleteRecursively()
        assertTrue(failures.isEmpty(), "${failures.size} of 600 walks:\n" + failures.take(8).joinToString("\n"))
        assertTrue(folds > 1000, "the walks fold ($folds)")
    }
}
