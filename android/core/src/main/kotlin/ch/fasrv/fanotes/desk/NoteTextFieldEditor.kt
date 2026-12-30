package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.json.JsonValue

/**
 * The text boxes of one open note as this device edits them, with the desktop's rules: every real change stamps the
 * box (`updatedAt`), a deleted box leaves a tombstone, the 200-box limit holds, a box moved on a Markdown sheet records
 * the sheet's basis (`aspect`) and one moved on a PDF page drops it. [base] is the list as last read or saved: the
 * merge base [ch.fasrv.fanotes.vault.NoteStore.save] merges against when the file changed on disk meanwhile.
 */
class NoteTextFieldEditor(payload: JsonValue.Obj) {
    var fields: List<NoteTextField> = parseNoteTextFields(payload.array("textFields"))
        private set
    var tombstones: List<NoteTextFieldTombstone> = parseNoteTextFieldTombstones(payload.array("textFieldTombstones"))
        private set
    var base: List<NoteTextField> = fields
        private set
    /** Counts changes; the owner saves when it moved. */
    var revision = 0L
        private set

    private fun set(next: List<NoteTextField>): Boolean {
        if (next === fields || !noteTextFieldsDiffer(next, fields)) return false
        fields = next
        revision += 1
        return true
    }

    fun field(id: String): NoteTextField? = fields.firstOrNull { it.id == id }

    /** A box this client may change: any box except one on a desktop side page (see [NoteTextFieldSurface]). */
    private fun editable(id: String): Boolean = field(id)?.side == false

    /** True when the note already holds [NOTE_TEXT_FIELD_LIMIT] boxes: no new one can be placed. */
    val full: Boolean get() = fields.size >= NOTE_TEXT_FIELD_LIMIT

    /** Places a new empty box with its top-left corner at sheet px ([x], [y]); null at the limit. */
    fun place(surface: NoteTextFieldSurface, x: Double, y: Double, fontSize: Int, now: Long = System.currentTimeMillis()): NoteTextField? {
        if (full) return null
        val field = surface.place(x, y, fontSize, now) ?: return null
        val accepted = acceptPlacedTextField(fields, field)
        val placed = accepted.placed ?: return null
        set(accepted.fields)
        return placed
    }

    fun setText(id: String, text: String, now: Long = System.currentTimeMillis()): Boolean =
        editable(id) && set(patchNoteTextField(fields, id, text = text, now = now))

    /** Moves a box to [point] (a page point of [surface]); the basis follows the surface (none on a PDF page). */
    fun move(id: String, point: NoteLinkPoint, surface: NoteTextFieldSurface, now: Long = System.currentTimeMillis()): Boolean =
        editable(id) && set(patchNoteTextField(fields, id, page = point.page, x = point.x, y = point.y, now = now, sheetAspect = surface.sheetAspect))

    fun resize(id: String, width: Double, now: Long = System.currentTimeMillis()): Boolean =
        editable(id) && set(patchNoteTextField(fields, id, width = width, now = now))

    /** The desktop toolbar: size, colour (null with [setColor]: default ink) and bold. */
    fun restyle(id: String, fontSize: Int? = null, setColor: Boolean = false, color: String? = null, bold: Boolean? = null, now: Long = System.currentTimeMillis()): Boolean =
        editable(id) && set(restyleNoteTextField(fields, id, fontSize, setColor, color, bold, now))

    /** Ticks or unticks the task on 1-based source [line] of a box. */
    fun toggleTask(id: String, line: Int, now: Long = System.currentTimeMillis()): Boolean {
        val field = field(id)?.takeIf { !it.side } ?: return false
        val next = toggleNoteTextTask(field.text, line)
        return next != field.text && setText(id, next, now)
    }

    /** Deletes a box and records a tombstone so another device's copy of it does not bring it back. */
    fun delete(id: String, now: Long = System.currentTimeMillis()): Boolean {
        val gone = field(id)?.takeIf { !it.side } ?: return false
        val stamp = maxOf(now, (gone.updatedAt ?: 0L) + 1)
        val remaining = fields.filter { it.id != id }
        tombstones = (listOf(NoteTextFieldTombstone(id, stamp)) + tombstones.filter { it.id != id }).take(NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)
        fields = remaining
        revision += 1
        return true
    }

    /**
     * The sheet of a Markdown note grew (ink written beyond its edge): every box keeps its place on the paper
     * (desktop `noteTextFieldsAfterOriginGrow`). Not an edit of the boxes, so nothing is stamped.
     */
    fun afterGrow(prevWidth: Double, prevHeight: Double, nextWidth: Double, nextHeight: Double, padX: Double, padY: Double): Boolean {
        if (prevWidth == nextWidth && prevHeight == nextHeight && padX == 0.0 && padY == 0.0) return false
        // Side-page boxes are not on this sheet: they stay exactly as stored.
        val sheet = fields.filter { !it.side }
        if (sheet.isEmpty()) return false
        val moved = noteTextFieldsAfterOriginGrow(sheet, prevWidth, prevHeight, nextWidth, nextHeight, padX, padY)
        if (moved === sheet) return false
        val byId = moved.associateBy { it.id }
        return set(fields.map { byId[it.id] ?: it })
    }

    /**
     * A handwriting section edit gave boxes new places ([moves]: top edge in paper widths, see
     * [ch.fasrv.fanotes.ink.SectionPicturesEdit.textBoxMoves]) on the sheet it left ([sourceWidth] × [sourceHeight]).
     * Only `y` and its basis change (desktop `noteTextFieldsAfterSectionMoves`); like [afterGrow] nothing is stamped
     * here, the save stamps what differs from [base].
     */
    fun afterSectionMoves(moves: Map<String, Double>, sourceWidth: Double, sourceHeight: Double): Boolean =
        set(noteTextFieldsAfterSectionMoves(fields, moves, sourceWidth, sourceHeight))

    /** An undo or redo of a section edit: the places ([SectionTextBoxHistory]) by id; text typed since stays. */
    fun withPlaces(places: Map<String, SectionTextBoxHistory.Place>): Boolean = set(noteTextFieldsWithPlaces(fields, places))

    /**
     * An undo or redo of a page step gave boxes other places. Matched by id; page, x, y with its basis and width are taken from
     * [next], and nothing else: text and style stay, no box comes or goes, one [next] does not know (typed or arrived since)
     * stays as it is, and so does one whose new place is none. Side-page boxes and form fields are never moved. Like
     * [afterGrow] nothing is stamped: a move alone must never look newer than text typed elsewhere.
     */
    fun withBoxes(next: List<NoteTextField>): Boolean {
        val places = next.associateBy { it.id }
        return set(fields.map { field ->
            val at = places[field.id]
            if (at == null || field.side || field.form != null || at.side || at.form != null || !noteTextFieldPlaceValid(at)) field
            else field.copy(page = at.page, x = at.x, y = at.y, width = at.width, aspect = at.aspect)
        })
    }

    /**
     * A redo brings back a box its undo had deleted: the same box (id, text, place), newer than its tombstone, so that no
     * other device deletes it again. False, and nothing changes, when it is there already or the note is full
     * ([NOTE_TEXT_FIELD_LIMIT]): the caller has to say so, the box is not back then.
     */
    fun putBack(field: NoteTextField, now: Long = System.currentTimeMillis()): Boolean {
        if (full || field(field.id) != null) return false
        val dead = tombstones.firstOrNull { it.id == field.id }?.deletedAt ?: 0L
        tombstones = tombstones.filter { it.id != field.id }
        return set(fields + field.copy(updatedAt = maxOf(now, dead + 1, (field.updatedAt ?: 0L) + 1)))
    }

    /** Writes the boxes and tombstones into [payload] (an empty list removes its key, as the desktop does). */
    fun writeInto(payload: JsonValue.Obj) {
        val written = writeNoteTextFieldsAndTombstones(payload, fields, tombstones)
        payload.put("textFields", written.fields["textFields"])
        payload.put("textFieldTombstones", written.fields["textFieldTombstones"])
    }

    /**
     * The save of [sent] (the boxes as they were when the save started) stored [savedPayload] (merged with the disk
     * when another device changed the boxes meanwhile). The stored boxes become the base; edits made here while the
     * save ran are kept on top of them.
     */
    fun saved(sent: List<NoteTextField>, savedPayload: JsonValue.Obj) {
        val stored = parseNoteTextFields(savedPayload.array("textFields"))
        val storedTombstones = parseNoteTextFieldTombstones(savedPayload.array("textFieldTombstones"))
        val next = if (fields === sent || !noteTextFieldsDiffer(fields, sent)) stored else mergeNoteTextFields(sent, fields, stored)
        base = noteTextFieldsKnown(sent, next, stored)
        val dead = storedTombstones.map { it.id }.toSet()
        // A box deleted here while the save ran keeps its own tombstone.
        tombstones = (tombstones.filter { it.id !in dead && fields.none { box -> box.id == it.id } } + storedTombstones)
            .sortedByDescending { it.deletedAt }.distinctBy { it.id }.take(NOTE_TEXT_FIELD_TOMBSTONE_LIMIT)
        if (noteTextFieldsDiffer(next, fields)) fields = next
    }

    /** The note was read again (a conflict copy took this edit): start over from [payload]. */
    fun reset(payload: JsonValue.Obj) {
        fields = parseNoteTextFields(payload.array("textFields"))
        tombstones = parseNoteTextFieldTombstones(payload.array("textFieldTombstones"))
        base = fields
        revision += 1
    }
}
