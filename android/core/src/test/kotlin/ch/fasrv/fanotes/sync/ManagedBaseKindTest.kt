package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.desk.CalendarEvent
import ch.fasrv.fanotes.desk.HomeworkDocument
import ch.fasrv.fanotes.desk.HomeworkTask
import ch.fasrv.fanotes.desk.emptyCalendar
import ch.fasrv.fanotes.desk.parseCalendarMarkdown
import ch.fasrv.fanotes.desk.parseHomeworkMarkdown
import ch.fasrv.fanotes.desk.serializeCalendarMarkdown
import ch.fasrv.fanotes.desk.serializeHomeworkMarkdown
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.FanoteGenerator
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.vault.newMarkdownFanote
import ch.fasrv.fanotes.vault.newPdfFanote
import ch.fasrv.fanotes.vault.replaceFanoteEntries
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull

/**
 * A PDF had the list's name and moved aside: its stored version is no common version of the two lists, also when the text
 * in it is that of one side. Else what the other side lacks counts as deleted. The desktop has the same check
 * (`check-managed-notes.mjs`, "names: the base of a note of another kind ...").
 */
class ManagedBaseKindTest {
    private val now = "2026-10-01T10:00:00.000Z"
    private val generator = FanoteGenerator("FaNotes", "1", "test")
    private val sha = "a".repeat(64)

    private fun text(kind: ManagedKind, vararg ids: String): String = when (kind) {
        ManagedKind.HOMEWORK -> serializeHomeworkMarkdown(HomeworkDocument(ids.map { HomeworkTask(id = it, title = it, createdAt = now, updatedAt = now) }))
        ManagedKind.CALENDAR -> emptyCalendar().let { empty ->
            serializeCalendarMarkdown(empty.copy(events = ids.map { CalendarEvent(it, empty.calendars.first().id, it, "2026-05-04T10:00", "2026-05-04T11:00", allDay = false) }))
        }
    }

    private fun ids(kind: ManagedKind, archive: ByteArray): List<String> {
        val text = openFanote(archive).read(ENTRY_NOTE_MD).decodeToString()
        return if (kind == ManagedKind.HOMEWORK) parseHomeworkMarkdown(text).tasks.map { it.id }.sorted() else parseCalendarMarkdown(text).events.map { it.id }.sorted()
    }

    @Test
    fun theBaseOfANoteOfAnotherKindIsNoCommonVersion() {
        for (kind in ManagedKind.entries) {
            fun list(vararg ids: String) = newMarkdownFanote(kind.title, text(kind, *ids).toByteArray(), generator, now)
            val (both, one) = list("x", "y") to list("x")
            val pdf = assertNotNull(replaceFanoteEntries(newPdfFanote(kind.title, "%PDF-1.4\n%%EOF\n".toByteArray(), generator, now), mapOf(ENTRY_NOTE_MD to text(kind, "x", "y").toByteArray()), generator, now))
            fun merged(base: ByteArray, local: ByteArray, remote: ByteArray): List<String> {
                val stored = assertNotNull(parseFanoteBase(assertNotNull(buildFanoteBase(base, sha)), sha))
                return ids(kind, assertNotNull(mergeManagedFanote(kind, stored, local, remote, 0L)))
            }
            // The list itself as the base: `y` was deleted on the other side.
            assertEquals(listOf("x"), merged(both, both, one), "$kind")
            assertEquals(listOf("x"), merged(both, one, both), "$kind")
            assertEquals(listOf("x", "y"), merged(pdf, both, one), "$kind")
            assertEquals(listOf("x", "y"), merged(pdf, one, both), "$kind")
        }
    }
}
