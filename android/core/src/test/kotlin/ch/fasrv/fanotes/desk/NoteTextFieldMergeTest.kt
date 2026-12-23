package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.famd.emptyFamdPayload
import ch.fasrv.fanotes.famd.parseFamd
import ch.fasrv.fanotes.famd.serializeFamd
import ch.fasrv.fanotes.json.JsonValue
import ch.fasrv.fanotes.json.stringify
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertSame
import kotlin.test.assertTrue

class NoteTextFieldMergeTest {
    private fun fixture(encoding: String): String =
        requireNotNull(javaClass.getResourceAsStream("/textfields/desktop-$encoding.famd")).use { it.readBytes().decodeToString() }

    private fun box(id: String, text: String, stamp: Long? = null, x: Double = 0.2) =
        NoteTextField(id = id, page = 1, x = x, y = 0.3, width = 0.3, text = text, fontSize = 16, updatedAt = stamp)

    @Test
    fun aDesktopFileWithStampsTombstonesAndMarkdownRoundTripsThroughAnAndroidEdit() {
        for (encoding in listOf("v1", "v2")) {
            val document = parseFamd(fixture(encoding))
            val payload = document.payload!!
            val fields = parseNoteTextFields(payload.array("textFields"))
            assertEquals(listOf("tf-desk-md", "tf-plain"), fields.map { it.id }, encoding)
            val desk = fields.first()
            assertEquals(1763368200000L, desk.updatedAt, encoding)
            assertEquals("#2563c9", desk.color)
            assertTrue(desk.bold)
            assertEquals(20, desk.fontSize)
            assertTrue(desk.text.startsWith("# Aufgabe\n- [ ] lesen"), "Markdown is stored raw")
            assertNull(fields[1].updatedAt, "a box from an older build has no stamp")
            assertEquals(listOf(NoteTextFieldTombstone("tf-weg", 1763368100000L)), parseNoteTextFieldTombstones(payload.array("textFieldTombstones")))

            // Android ticks the task, resets the colour and deletes the old box.
            val now = 1763368300000L
            val ticked = patchNoteTextField(fields, "tf-desk-md", text = toggleNoteTextTask(desk.text, 2), now = now)
            val black = restyleNoteTextField(ticked, "tf-desk-md", setColor = true, color = null, now = now + 1)
            val (afterDelete, remaining) = deleteNoteTextFieldInPayload(writeNoteTextFields(payload, black), black, "tf-plain", now + 2)
            val saved = serializeFamd(document.markdown, afterDelete, encoding)

            val back = parseFamd(saved).payload!!
            val boxes = parseNoteTextFields(back.array("textFields"))
            assertEquals(remaining, boxes)
            val edited = boxes.single()
            assertEquals("# Aufgabe\n- [x] lesen\n- [x] **fertig**\n[Quelle](https://example.org)", edited.text)
            assertNull(edited.color, "default ink is written without a colour, as desktop does")
            assertTrue(edited.bold)
            assertEquals(now + 1, edited.updatedAt, "the newest edit stamps the box")
            val tombstones = parseNoteTextFieldTombstones(back.array("textFieldTombstones"))
            assertEquals(listOf("tf-plain", "tf-weg"), tombstones.map { it.id }, "newest first, the desktop's tombstone kept")
            assertEquals(now + 2, tombstones.first().deletedAt)
            // Exactly the keys and number forms the desktop parser reads.
            val json = back.array("textFields")!!.stringify()
            assertTrue(json.contains("\"updatedAt\":1763368300001"), json)
            assertFalse(json.contains("\"color\""), json)
            assertTrue(back.array("textFieldTombstones")!!.stringify().contains("\"deletedAt\":1763368300002"))
        }
    }

    @Test
    fun deletingTheLastBoxKeepsOnlyTheTombstone() {
        val payload = parseFamd(fixture("v1")).payload!!
        var fields = parseNoteTextFields(payload.array("textFields"))
        var current = payload
        for (id in fields.map { it.id }) {
            val (next, left) = deleteNoteTextFieldInPayload(current, fields, id, 1763368400000L)
            current = next
            fields = left
        }
        assertNull(current.array("textFields"))
        assertEquals(3, parseNoteTextFieldTombstones(current.array("textFieldTombstones")).size)
        val (same, unchanged) = deleteNoteTextFieldInPayload(current, fields, "nope", 1763368400000L)
        assertEquals(emptyList(), unchanged)
        assertEquals(current.stringify(), same.stringify())
    }

    @Test
    fun applyOpsFollowsTheDesktopRules() {
        val now = 1_000_000L
        val disk = listOf(box("a", "disk a", 500), box("b", "disk b", 900))
        // An older edit loses to a newer one on disk; a newer one wins.
        val stale = applyNoteTextFieldOps(disk, emptyList(), NoteTextFieldOps(listOf(box("b", "old b", 800)), emptyList()), now)
        assertEquals("disk b", stale.fields.first { it.id == "b" }.text)
        val fresh = applyNoteTextFieldOps(disk, emptyList(), NoteTextFieldOps(listOf(box("b", "new b", 950)), emptyList()), now)
        assertEquals("new b", fresh.fields.first { it.id == "b" }.text)
        // A delete older than the edit on disk does not remove the box; a newer one does and leaves a tombstone.
        val keep = applyNoteTextFieldOps(disk, emptyList(), NoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("a", 400))), now)
        assertEquals(2, keep.fields.size)
        val gone = applyNoteTextFieldOps(disk, emptyList(), NoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("a", 600))), now)
        assertEquals(listOf("b"), gone.fields.map { it.id })
        assertEquals(listOf(NoteTextFieldTombstone("a", 600)), gone.tombstones)
        // An edit older than a tombstone stays deleted; the very same millisecond keeps the box.
        val dead = applyNoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("c", 700)), NoteTextFieldOps(listOf(box("c", "late", 650)), emptyList()), now)
        assertTrue(dead.fields.isEmpty())
        val tie = applyNoteTextFieldOps(listOf(box("d", "x", 700)), emptyList(), NoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("d", 700))), now)
        assertEquals(listOf("d"), tie.fields.map { it.id })
        // A clock far ahead is clamped, so it cannot win every later conflict.
        val skewed = applyNoteTextFieldOps(listOf(box("e", "future", now + 10 * NOTE_TEXT_FIELD_CLOCK_SKEW_MS)), emptyList(), NoteTextFieldOps(listOf(box("e", "now", now + NOTE_TEXT_FIELD_CLOCK_SKEW_MS)), emptyList()), now)
        assertEquals("now", skewed.fields.single().text)
        // Old tombstones expire.
        val expired = applyNoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("f", now - NOTE_TEXT_FIELD_TOMBSTONE_TTL_MS - 1)), NoteTextFieldOps(emptyList(), emptyList()), now)
        assertTrue(expired.tombstones.isEmpty())
    }

    @Test
    fun threeWayMergeKeepsBothSidesWork() {
        val base = listOf(box("a", "a", 1), box("b", "b", 1), box("c", "c", 1))
        val local = listOf(box("a", "a local", 5), box("c", "c", 1), box("n", "new here", 6))
        val remote = listOf(box("a", "a", 1), box("b", "b remote", 4), box("r", "new there", 7))
        val merged = mergeNoteTextFields(base, local, remote)
        // c was deleted on the other side and not edited here; b was deleted here but edited there.
        assertEquals(listOf("a", "n", "b", "r"), merged.map { it.id })
        assertEquals("a local", merged.first().text)
        assertEquals("b remote", merged.first { it.id == "b" }.text)
        // Both edited: the newer stamp wins, a tie stays local.
        assertEquals("there", mergeNoteTextFields(base, listOf(box("a", "here", 3)), listOf(box("a", "there", 4))).single().text)
        assertEquals("here", mergeNoteTextFields(base, listOf(box("a", "here", 4)), listOf(box("a", "there", 4))).single().text)
    }

    @Test
    fun saveMergeLeavesAnUnchangedDiskAloneAndAppliesOnlyOwnChangesOtherwise() {
        val base = listOf(box("a", "a", 10), box("b", "b", 10))
        val local = listOf(box("a", "a edited", 20))
        val quiet = noteTextFieldsForSave(base, local, emptyList(), base, emptyList(), 100)
        assertSame(local, quiet.fields)
        // Meanwhile the desktop added a box and edited b; this device edited a and deleted b earlier than that edit.
        val disk = listOf(box("a", "a", 10), box("b", "b desktop", 30), box("d", "desktop new", 30))
        val merged = noteTextFieldsForSave(base, local, emptyList(), disk, listOf(NoteTextFieldTombstone("x", 50)), 25)
        assertEquals(listOf("a", "b", "d"), merged.fields.map { it.id })
        assertEquals("a edited", merged.fields.first().text)
        assertEquals("b desktop", merged.fields[1].text, "the newer desktop edit beats this device's older delete")
        assertEquals(listOf("x"), merged.tombstones.map { it.id })
    }

    @Test
    fun fontSizeLadderAndStylesMatchTheDesktopToolbar() {
        assertEquals(18, stepNoteTextFieldFontSize(16, 1))
        assertEquals(14, stepNoteTextFieldFontSize(16, -1))
        assertEquals(48, stepNoteTextFieldFontSize(48, 1))
        assertEquals(10, stepNoteTextFieldFontSize(10, -1))
        assertEquals(24, stepNoteTextFieldFontSize(22, 1), "an odd size snaps up to the next rung")
        assertEquals(20, stepNoteTextFieldFontSize(22, -1))
        assertEquals(6, NOTE_TEXT_FIELD_COLORS.size)
        assertNull(NOTE_TEXT_FIELD_COLORS.first().value)
        val fields = listOf(box("a", "x", 10))
        assertSame(fields, restyleNoteTextField(fields, "a", bold = false), "no change, no new stamp")
        val big = restyleNoteTextField(fields, "a", fontSize = 28, now = 5)
        assertEquals(28, big.single().fontSize)
        assertEquals(11L, big.single().updatedAt, "always newer than the old stamp")
        assertEquals(16, restyleNoteTextField(fields, "a", fontSize = 99).single().fontSize, "outside the ladder range is ignored")
        val red = restyleNoteTextField(fields, "a", setColor = true, color = "#C62F4A", now = 20)
        assertEquals("#c62f4a", red.single().color)
        assertNull(restyleNoteTextField(red, "a", setColor = true, color = null, now = 30).single().color)
        assertEquals(24, placeNoteTextField(NoteLinkPoint(1, 0.1, 0.1), fontSize = 24).fontSize, "a new box takes the remembered size")
    }

    @Test
    fun junkTombstonesAreDropped() {
        val array = ch.fasrv.fanotes.json.parseJson(
            """[{"id":"ok","deletedAt":5},{"id":"ok","deletedAt":9},{"id":"bad id!","deletedAt":5},{"id":"z","deletedAt":-1},{"id":"y"},"x"]""",
        ) as JsonValue.Arr
        assertEquals(listOf(NoteTextFieldTombstone("ok", 9)), parseNoteTextFieldTombstones(array))
    }

    @Test
    fun desktopsSheetBasisSurvivesAnAndroidRoundTripAndIsDroppedWhenAndroidMovesTheBox() {
        val basis = box("tf-basis", "Text", stamp = 1763368200000L).copy(aspect = 2.25)
        val plain = box("tf-plain", "Alt", stamp = 1763368200000L)
        val payload = writeNoteTextFields(emptyFamdPayload("2026-11-01T00:00:00.000Z"), listOf(basis, plain))
        for (encoding in listOf("v1", "v2")) {
            val back = parseNoteTextFields(parseFamd(serializeFamd("# x", payload, encoding)).payload!!.array("textFields"))
            assertEquals(2.25, back.first { it.id == "tf-basis" }.aspect, encoding)
            assertNull(back.first { it.id == "tf-plain" }.aspect, "an old box stays without a basis")
        }
        val texted = patchNoteTextField(listOf(basis), "tf-basis", text = "neu", now = 1763368300000L)
        assertEquals(2.25, texted.single().aspect, "editing the text keeps the basis of y")
        val moved = patchNoteTextField(listOf(basis), "tf-basis", y = 0.5, now = 1763368300000L)
        assertNull(moved.single().aspect, "moved on a PDF page (no sheet basis): no basis, as on the desktop")
        val movedOnSheet = patchNoteTextField(listOf(basis), "tf-basis", y = 0.5, now = 1763368300000L, sheetAspect = 1.8)
        assertEquals(1.8, movedOnSheet.single().aspect, "moved on a note sheet: the basis is that sheet, as on the desktop")
        assertFalse(sameNoteTextFieldContent(basis, basis.copy(aspect = 2.5)), "a changed basis is a change that gets saved")
        assertEquals(2.25, parseNoteTextFieldList(listOf(basis.copy(aspect = 2.25))).single().aspect)
        assertNull(parseNoteTextFieldList(listOf(basis.copy(aspect = 0.0))).single().aspect, "an implausible basis is ignored")
    }

    // A section edit moved every box below it (new y and basis, new stamp) while another device typed into one of them.
    private val base = NoteTextField(id = "tf-1", page = 1, x = 0.2, y = 0.5, width = 0.3, text = "old", fontSize = 16, updatedAt = 100, aspect = 1.4)
    private val moved = base.copy(y = 0.6, aspect = 1.6, updatedAt = 300)
    private val typed = base.copy(text = "typed on B", updatedAt = 200)

    private fun assertMovedAndTyped(result: NoteTextField, stamp: Long, what: String) {
        assertEquals("typed on B", result.text, "$what: the typed text stays")
        assertEquals(listOf(0.6, 1.6), listOf(result.y, result.aspect), "$what: the move stays, y with its basis")
        assertEquals(stamp, result.updatedAt, "$what: the newer stamp")
    }

    @Test
    fun aSectionMoveNeverTakesBackTextTypedOnAnotherDeviceAndTypingNeverTakesBackTheMove() {
        assertMovedAndTyped(mergeNoteTextFields(listOf(base), listOf(moved), listOf(typed)).single(), 300, "move newer, local")
        assertMovedAndTyped(mergeNoteTextFields(listOf(base), listOf(typed), listOf(moved)).single(), 300, "move newer, remote")
        assertMovedAndTyped(mergeNoteTextFields(listOf(base), listOf(typed.copy(updatedAt = 400)), listOf(moved)).single(), 400, "typing newer")

        // The save path: this device's ops (with the copies they were made from) applied on top of the disk.
        val ops = diffNoteTextFields(listOf(base), listOf(moved.copy(updatedAt = 100)), 300)
        assertEquals(listOf("tf-1"), ops.bases.map { it.id }, "the ops carry the copy each box was edited from")
        assertMovedAndTyped(applyNoteTextFieldOps(listOf(typed), emptyList(), ops, 1000).fields.single(), 300, "apply, the disk has the typing")
        val typingOps = diffNoteTextFields(listOf(base), listOf(typed.copy(updatedAt = 100)), 400)
        assertMovedAndTyped(applyNoteTextFieldOps(listOf(moved), emptyList(), typingOps, 1000).fields.single(), 400, "apply, the disk has the move")
        assertMovedAndTyped(noteTextFieldsForSave(listOf(base), listOf(moved), emptyList(), listOf(typed), emptyList(), 1000).fields.single(), 300, "save over a disk another device changed")

        // Ops without bases (an older build) keep the whole-box rule; the disk unchanged since the base takes the op as is.
        assertEquals("old", applyNoteTextFieldOps(listOf(typed), emptyList(), NoteTextFieldOps(listOf(moved), emptyList()), 1000).fields.single().text)
        assertEquals(moved, applyNoteTextFieldOps(listOf(base), emptyList(), ops, 1000).fields.single())
    }

    @Test
    fun eachPartOfABoxComesFromTheSideThatChangedIt() {
        val bothTyped = mergeNoteTextFields(listOf(base), listOf(moved.copy(text = "typed on A")), listOf(typed)).single()
        assertEquals("typed on A", bothTyped.text, "both typed: the newer text, as before")
        assertEquals(0.6, bothTyped.y)
        val restyled = base.copy(bold = true, color = "#c62f4a", fontSize = 20, updatedAt = 250)
        val styled = mergeNoteTextFields(listOf(base), listOf(restyled), listOf(moved.copy(text = "neu"))).single()
        assertEquals(listOf<Any?>(true, "#c62f4a", 20, "neu", 0.6, 1.6), listOf(styled.bold, styled.color, styled.fontSize, styled.text, styled.y, styled.aspect))
        val regrown = base.copy(y = 0.3, aspect = 2.8, updatedAt = 150)
        val place = mergeNoteTextFields(listOf(base), listOf(regrown), listOf(moved)).single()
        assertEquals(listOf(0.6, 1.6), listOf(place.y, place.aspect), "both moved it: the newer place as a whole, never a y with the other basis")
        val tie = mergeNoteTextFields(listOf(base), listOf(typed.copy(text = "here")), listOf(typed.copy(text = "there"))).single()
        assertEquals("here", tie.text, "a tie stays local")
    }

    @Test
    fun aDeleteAndAMoveOfTheSameBoxLeaveItDeletedWhicheverIsNewer() {
        // Disk: a tombstone at 250; this side only moved the box (stamp 300): it does not come back.
        val moveOps = diffNoteTextFields(listOf(base), listOf(moved.copy(updatedAt = 100)), 300)
        val afterTomb = applyNoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("tf-1", 250)), moveOps, 1000)
        assertTrue(afterTomb.fields.isEmpty(), "a move stamped after the delete does not bring the box back")
        assertEquals(listOf(NoteTextFieldTombstone("tf-1", 250)), afterTomb.tombstones)
        assertTrue(applyNoteTextFieldOps(emptyList(), emptyList(), moveOps, 1000).fields.isEmpty(), "nor after its tombstone expired")

        // Disk: the moved box (at 300 or 200); this side deleted it at 250: it goes either way.
        val deleteOps = diffNoteTextFields(listOf(base), emptyList(), 250)
        assertEquals(listOf("tf-1"), deleteOps.bases.map { it.id }, "a delete carries the copy it deleted")
        for (stored in listOf(moved, moved.copy(updatedAt = 200))) {
            val result = applyNoteTextFieldOps(listOf(stored), emptyList(), deleteOps, 1000)
            assertTrue(result.fields.isEmpty(), "move at ${stored.updatedAt}, delete at 250")
        }

        // Typing the deleting side had not seen keeps the box, whatever the stamps, in both orders.
        for (at in listOf(300L, 200L)) {
            val typingOps = diffNoteTextFields(listOf(base), listOf(typed.copy(updatedAt = 100)), at)
            val result = applyNoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("tf-1", 250)), typingOps, 1000)
            assertEquals("typed on B", result.fields.single().text, "typed at $at arriving after a delete at 250")
            assertTrue(result.tombstones.isEmpty())
        }
        for (stamp in listOf(200L, 300L)) {
            val result = applyNoteTextFieldOps(listOf(typed.copy(updatedAt = stamp)), emptyList(), deleteOps, 1000)
            assertEquals("typed on B", result.fields.single().text, "a delete at 250 of the old text after typing at $stamp")
        }
        val seenOps = diffNoteTextFields(listOf(typed), emptyList(), 150)
        assertTrue(applyNoteTextFieldOps(listOf(typed.copy(updatedAt = 200)), emptyList(), seenOps, 1000).fields.isEmpty(), "the typed text was seen: deleted")
        assertTrue(applyNoteTextFieldOps(listOf(typed.copy(y = 0.9, updatedAt = 400)), emptyList(), seenOps, 1000).fields.isEmpty(), "a later move does not keep it")
        // An older build without bases keeps the time rule.
        val tomb = listOf(NoteTextFieldTombstone("tf-1", 250))
        assertEquals("typed on B", applyNoteTextFieldOps(emptyList(), tomb, NoteTextFieldOps(listOf(typed.copy(updatedAt = 300)), emptyList()), 1000).fields.single().text)
        assertTrue(applyNoteTextFieldOps(emptyList(), tomb, NoteTextFieldOps(listOf(typed), emptyList()), 1000).fields.isEmpty())
        assertTrue(applyNoteTextFieldOps(listOf(typed), emptyList(), NoteTextFieldOps(emptyList(), tomb), 1000).fields.isEmpty())
        // The save path: this device typed while the disk deleted the box.
        assertEquals("typed on B", noteTextFieldsForSave(listOf(base), listOf(typed), emptyList(), emptyList(), tomb, 1000).fields.single().text)

        // The window-side merge, both ways.
        assertTrue(mergeNoteTextFields(listOf(base), listOf(moved), emptyList()).isEmpty(), "moved here, deleted elsewhere")
        assertTrue(mergeNoteTextFields(listOf(base), emptyList(), listOf(moved)).isEmpty(), "deleted here, moved elsewhere")
        assertEquals("typed on B", mergeNoteTextFields(listOf(base), listOf(typed), emptyList()).single().text)
        assertEquals("typed on B", mergeNoteTextFields(listOf(base), emptyList(), listOf(typed)).single().text)
        // The save path over a disk where the box was deleted.
        assertTrue(noteTextFieldsForSave(listOf(base), listOf(moved), emptyList(), emptyList(), listOf(NoteTextFieldTombstone("tf-1", 250)), 1000).fields.isEmpty())
    }

    @Test
    fun aStaleBaseStillKeepsEachPartWithTheSideThatChangedItAndSignedZeroIsNoMove() {
        val disk = base.copy(text = "typed on B", y = 0.7, aspect = 1.5, updatedAt = 250)
        val ops = diffNoteTextFields(listOf(base), listOf(moved.copy(updatedAt = 100)), 300)
        val result = applyNoteTextFieldOps(listOf(disk), emptyList(), ops, 1000).fields.single()
        assertEquals("typed on B", result.text)
        assertEquals(listOf(0.6, 1.6), listOf(result.y, result.aspect))
        val diskNewer = applyNoteTextFieldOps(listOf(disk.copy(updatedAt = 400)), emptyList(), ops, 1000).fields.single()
        assertEquals(listOf<Any?>("typed on B", 0.7, 1.5), listOf(diskNewer.text, diskNewer.y, diskNewer.aspect))

        // -0.0 and 0.0 are the same place (as on the desktop): a box only typed into keeps its place.
        val atZero = base.copy(x = 0.0, y = 0.0)
        val merged = combineNoteTextFields(atZero, atZero.copy(x = -0.0, text = "neu", updatedAt = 200), atZero.copy(y = 0.4, updatedAt = 150))
        assertEquals(listOf<Any?>("neu", 0.4), listOf(merged.text, merged.y), "a signed zero is no move, so the other side's move stays")
    }

    // The same cases as the desktop's check-note-text-field-merge.mjs and check-note-text-field-convergence.mjs.
    @Test
    fun typingInDifferentPlacesOfOneBoxKeepsBoth() {
        val base = NoteTextField(id = "a", page = 1, x = 0.1, y = 0.1, width = 0.3, text = "Zeile eins\nZeile zwei", fontSize = 16, updatedAt = 100)
        val here = base.copy(text = "AZeile eins\nZeile zwei", updatedAt = 200)
        val there = base.copy(text = "Zeile eins\nZeile zwei REMOTE", updatedAt = 300)
        for ((local, remote) in listOf(here to there, there to here)) {
            assertEquals("AZeile eins\nZeile zwei REMOTE", mergeNoteTextFields(listOf(base), listOf(local), listOf(remote)).single().text)
            val stored = applyNoteTextFieldOps(listOf(remote), emptyList(), NoteTextFieldOps(listOf(local), emptyList(), listOf(base)), 1000).fields.single()
            assertEquals("AZeile eins\nZeile zwei REMOTE" to 301L, stored.text to stored.updatedAt)
        }
        val same = mergeNoteTextFields(listOf(base), listOf(here.copy(text = "BZeile eins\nZeile zwei")), listOf(there.copy(text = "CZeile eins\nZeile zwei"))).single()
        assertEquals("CZeile eins\nZeile zwei", same.text)
        assertEquals(null, mergeNoteTextFieldTexts("ab", "aXb", "aYb"))
        assertEquals(null, mergeNoteTextFieldTexts("x".repeat(7999), "a" + "x".repeat(7999), "x".repeat(7999) + "b"))
    }

    @Test
    fun theJoinedTextDoesNotDependOnTheSideAndNeverCutsAnEmoji() {
        val random = kotlin.random.Random(7)
        val base = "Einkauf für Zürich 🍎\n- [ ] Äpfel kaufen\n\n| Größe | Wert 😀 |\n| --- | --- |\n| eins | 1 |\n\nEnde 😀😀"
        val points = base.codePoints().toArray().map { String(Character.toChars(it)) }
        val marks = listOf("ä", "😀", "x", "\n", "🍎", "| ", "- [ ] ")
        fun change(): String {
            val next = points.toMutableList()
            val at = random.nextInt(next.size + 1)
            repeat(minOf(random.nextInt(6), next.size - at)) { next.removeAt(at) }
            repeat(random.nextInt(4)) { next.add(at, marks.random(random)) }
            return next.joinToString("")
        }
        var joined = 0
        repeat(5000) {
            val here = change()
            val there = change()
            val both = mergeNoteTextFieldTexts(base, here, there)
            assertEquals(both, mergeNoteTextFieldTexts(base, there, here))
            if (both == null) return@repeat
            joined += 1
            assertEquals(here.length + there.length - base.length, both.length)
            assertEquals(both, String(both.toByteArray(Charsets.UTF_8), Charsets.UTF_8))
        }
        assertTrue(joined > 1000, "$joined")
    }

    @Test
    fun aSlowClockLosesNoTypedText() {
        val base = NoteTextField(id = "a", page = 1, x = 0.1, y = 0.1, width = 0.3, text = "alt", fontSize = 16, updatedAt = 100)
        val typed = base.copy(text = "alt getippt", updatedAt = 150)
        val ahead = NoteTextFieldOps(listOf(typed), emptyList(), listOf(base))
        assertEquals("alt getippt", applyNoteTextFieldOps(listOf(base.copy(updatedAt = 900)), emptyList(), ahead, 1000).fields.single().text)
        // Deleted elsewhere, re-read here while the typing is not saved yet: the next save still knows what it was typed into.
        val merged = mergeNoteTextFields(listOf(base), listOf(typed), emptyList())
        val known = noteTextFieldsKnown(listOf(base), merged, emptyList())
        val saved = applyNoteTextFieldOps(emptyList(), listOf(NoteTextFieldTombstone("a", 900)), diffNoteTextFields(known, merged, 200), 1000)
        assertEquals("alt getippt", saved.fields.single().text)
    }
}
