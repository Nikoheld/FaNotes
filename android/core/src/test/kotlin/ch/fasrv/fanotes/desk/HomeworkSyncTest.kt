package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HomeworkSyncTest {
    @Test
    fun remoteEditsAndDeletesMergeTheWayTheDesktopDoes() {
        val local = HomeworkDocument(
            tasks = listOf(
                task("keep", "Lokal", "2026-10-15T12:00:00Z"),
                task("old", "Alt", "2026-10-14T08:00:00Z"),
                task("gone", "Weg", "2026-10-13T08:00:00Z"),
                task("mine", "Nur hier", "2026-10-15T09:00:00Z"),
            ),
            publishedIds = listOf("keep", "old", "gone"),
        )
        val remote = listOf(
            task("keep", "Lokal", "2026-10-15T11:00:00Z"),
            task("old", "Neu", "2026-10-15T18:00:00Z"),
            task("extra", "Vom Tablet", "2026-10-15T10:00:00Z"),
        )
        val merged = mergeHomeworkFromRemote(local, remote)
        assertEquals(listOf("keep", "old", "extra", "mine"), merged.tasks.map { it.id })
        assertEquals("Lokal", merged.tasks[0].title)
        assertEquals("Neu", merged.tasks[1].title)
        assertEquals(listOf("keep", "old", "gone"), merged.publishedIds)
        val remembered = rememberPublishedHomeworkIds(merged, merged.tasks.map { it.id })
        assertEquals(listOf("keep", "old", "extra", "mine"), remembered.publishedIds)
        val longId = "c".repeat(90)
        assertEquals(listOf("ab", "c".repeat(80)), sanitizePublishedHomeworkIds(listOf("  ab  ", "", " $longId")))
    }

    @Test
    fun apiPayloadBecomesTheSameTasksTheNoteParserKeeps() {
        val tasks = homeworkTasksFromApiJson(
            """{"schemaVersion":1,"tasks":[{"id":"a","title":"  Lesen  ","notes":"Seite","subject":"Deutsch","dueDate":"2026-10-20","dueTime":"08:00","done":true,"kind":"appointment","priority":"high","createdAt":"t","updatedAt":"2026-10-15T12:00:00Z"},{"title":"  "}]}""",
        )
        assertEquals(listOf("a"), tasks?.map { it.id })
        assertEquals("Lesen", tasks?.single()?.title)
        assertEquals("appointment", tasks?.single()?.kind)
        assertEquals(true, tasks?.single()?.done)
        assertNull(homeworkTasksFromApiJson("""{"ok":true}"""))
        assertNull(homeworkTasksFromApiJson("not-json"))
        assertEquals(false, homeworkLocalWins("", "2026-10-15T12:00:00Z"))
        assertEquals(true, homeworkLocalWins("2026-10-15T12:00:00Z", "nope"))
    }

    @Test
    fun documentMergeTakesTheNewerTaskInBothDirections() {
        val older = "2026-10-15T10:00:00Z"
        val newer = "2026-10-15T11:00:00Z"
        // Kanti+ ticked later: done reaches the remote document.
        val kantiNewer = mergeHomeworkDocuments(
            HomeworkDocument(listOf(task("a", "A", newer).copy(done = true))),
            HomeworkDocument(listOf(task("a", "A", older))),
        )
        assertEquals(true, kantiNewer.tasks.single().done)
        // FaNotes ticked later: done reaches Kanti+.
        val faNotesNewer = mergeHomeworkDocuments(
            HomeworkDocument(listOf(task("a", "A", older))),
            HomeworkDocument(listOf(task("a", "A", newer).copy(done = true))),
        )
        assertEquals(true, faNotesNewer.tasks.single().done)
        // A later untick wins too.
        val untick = mergeHomeworkDocuments(
            HomeworkDocument(listOf(task("a", "A", newer))),
            HomeworkDocument(listOf(task("a", "A", older).copy(done = true))),
        )
        assertEquals(false, untick.tasks.single().done)
    }

    @Test
    fun documentMergeKeepsTheUnionAndResolvesTies() {
        val at = "2026-10-15T10:00:00Z"
        val merged = mergeHomeworkDocuments(
            HomeworkDocument(
                listOf(task("t", "Tie", at).copy(done = true), task("mine", "Nur hier", at), task("bad", "Lokal", "")),
                listOf("p1"),
            ),
            HomeworkDocument(
                listOf(task("t", "Tie", at), task("theirs", "Nur dort", at), task("bad", "Remote", "")),
                listOf("p2", "p1"),
            ),
        )
        assertEquals(setOf("t", "mine", "theirs", "bad"), merged.tasks.map { it.id }.toSet())
        assertEquals(4, merged.tasks.size)
        assertEquals(true, merged.tasks.first { it.id == "t" }.done)
        assertEquals("Remote", merged.tasks.first { it.id == "bad" }.title)
        assertEquals(listOf("p2", "p1"), merged.publishedIds)
        val tieRemoteDone = mergeHomeworkDocuments(
            HomeworkDocument(listOf(task("t", "Lokal", at))),
            HomeworkDocument(listOf(task("t", "Remote", at))),
        )
        assertEquals("Remote", tieRemoteDone.tasks.single().title)
    }

    @Test
    fun markdownMergeRoundTripsAndRefusesUnreadableFiles() {
        val a = serializeHomeworkMarkdown(HomeworkDocument(listOf(task("a", "A", "2026-10-15T10:00:00Z"))))
        val b = serializeHomeworkMarkdown(HomeworkDocument(listOf(task("b", "B", "2026-10-15T10:00:00Z"))))
        val merged = mergeHomeworkMarkdownText(null, a, b)!!
        assertEquals(setOf("a", "b"), parseHomeworkMarkdown(merged).tasks.map { it.id }.toSet())
        assertNull(mergeHomeworkMarkdownText(null, a, "<!-- fanotes-homework-v1 {"))
    }

    /** `Hausaufgaben.md` as the desktop writes it (homeworkStore.serializeHomeworkMarkdown), with a deleted task. */
    private fun desktopNote(tasks: List<String>, deleted: List<Pair<String, String>>): String {
        val list = tasks.joinToString(",\n") { id ->
            """    {"id": "$id", "title": "Aufgabe $id", "notes": "", "subject": "Mathe", "dueDate": null, "dueTime": null, "done": false, "kind": "homework", "priority": "normal", "createdAt": "2026-12-01T10:00:00.000Z", "updatedAt": "2026-12-01T10:00:00.000Z"}"""
        }
        val stones = deleted.joinToString(",\n") { (id, at) -> """    {"id": "$id", "deletedAt": "$at"}""" }
        return "# Hausaufgaben\n\nDiese Notiz wird von der **Hausaufgaben-Ansicht** in FaNotes verwaltet.\n" +
            "Trage Aufgaben und Termine dort ein – sie bleiben in deinem lokalen Vault.\n\n<!-- fanotes-homework-v1\n{\n  \"version\": 1,\n  \"tasks\": [\n$list\n  ],\n  \"deletedTasks\": [\n$stones\n  ]\n}\n-->\n"
    }

    private val tombstoneOfB = Regex(""""deletedTasks"\s*:\s*\[\s*\{\s*"id"\s*:\s*"b"\s*,\s*"deletedAt"\s*:\s*"2026-12-02T09:00:00.000Z"\s*}\s*]""")

    @Test
    fun anAndroidSaveKeepsTheDesktopTombstones() {
        val desktop = desktopNote(listOf("a", "c"), listOf("b" to "2026-12-02T09:00:00.000Z"))
        val document = parseHomeworkMarkdown(desktop)
        val saved = serializeHomeworkMarkdown(document.copy(tasks = document.tasks.map { if (it.id == "a") it.copy(done = true) else it }))
        assertTrue(tombstoneOfB.containsMatchIn(saved), saved)
        assertEquals(listOf(HomeworkTombstone("b", "2026-12-02T09:00:00.000Z")), parseHomeworkMarkdown(saved).deletedTasks)
    }

    @Test
    fun theFileMergeHonoursTheDesktopTombstonesLikeTheDesktop() {
        // Kanti+ still has b (and ticked a); the desktop deleted b meanwhile.
        val android = serializeHomeworkMarkdown(
            HomeworkDocument(listOf(task("a", "Aufgabe a", "2026-12-02T10:00:00Z").copy(done = true), task("b", "Aufgabe b", "2026-12-01T10:00:00.000Z"), task("c", "Aufgabe c", "2026-12-01T10:00:00.000Z"))),
        )
        val desktop = desktopNote(listOf("a", "c"), listOf("b" to "2026-12-02T09:00:00.000Z"))
        for (merged in listOf(mergeHomeworkMarkdownText(null, android, desktop)!!, mergeHomeworkMarkdownText(null, desktop, android)!!)) {
            val document = parseHomeworkMarkdown(merged)
            assertEquals(listOf("a", "c"), document.tasks.map { it.id }.sorted(), "b stays deleted")
            assertTrue(document.tasks.single { it.id == "a" }.done)
            assertTrue(tombstoneOfB.containsMatchIn(merged), "the tombstone is kept")
        }
        // Changed after the delete (on another device): the task is kept, as on the desktop.
        val editedLater = serializeHomeworkMarkdown(HomeworkDocument(listOf(task("b", "Aufgabe b neu", "2026-12-02T11:00:00Z"))))
        assertEquals(listOf("a", "b", "c"), parseHomeworkMarkdown(mergeHomeworkMarkdownText(null, editedLater, desktop)!!).tasks.map { it.id }.sorted())
    }

    /** The other device's clock is an hour ahead: what is done last here still wins. */
    @Test
    fun aChangeIsStampedAfterTheNewestTimeTheTaskHas() {
        val now = java.time.Instant.parse("2026-12-02T09:00:00Z")
        val ahead = HomeworkDocument(listOf(task("a", "A", "2026-12-02T10:00:00.500Z")))
        val deleted = deleteHomeworkTask(ahead, "a", now)!!
        assertEquals("2026-12-02T10:00:00.501Z", deleted.deletedTasks.single().deletedAt)
        assertEquals(emptyList(), mergeHomeworkDocuments(ahead, deleted).tasks)
        // Undone: after the delete.
        val back = deleted.copy(tasks = listOf(ahead.tasks.single().copy(updatedAt = homeworkStamp(deleted, "a", now))))
        assertEquals(listOf("a"), mergeHomeworkDocuments(back, deleted).tasks.map { it.id })
        // An edit, also over a time with microseconds; without a newer time it is simply now.
        assertEquals("2026-12-02T10:00:00.501Z", homeworkStamp(ahead, "a", now))
        assertEquals("2026-12-02T09:00:00.000Z", homeworkStamp(ahead, "b", now))
    }

    @Test
    fun deletesOnAndroidRecordATombstoneAndThePublishedListHonoursIt() {
        val start = HomeworkDocument(listOf(task("a", "A", "2026-12-01T10:00:00Z"), task("b", "B", "2026-12-01T10:00:00Z")), publishedIds = listOf("a", "b"))
        val deleted = deleteHomeworkTask(start, "b", java.time.Instant.parse("2026-12-02T09:00:00Z"))!!
        assertEquals(listOf("a"), deleted.tasks.map { it.id })
        assertEquals(listOf(HomeworkTombstone("b", "2026-12-02T09:00:00.000Z")), deleted.deletedTasks)
        assertNull(deleteHomeworkTask(start, "missing"))
        // The published list does not know the delete yet: b stays gone and the tombstone waits for the publish.
        val pulled = mergeHomeworkFromRemote(deleted, listOf(task("a", "A", "2026-12-01T10:00:00Z"), task("b", "B", "2026-12-01T10:00:00Z")))
        assertEquals(listOf("a"), pulled.tasks.map { it.id })
        assertEquals(listOf("b"), pulled.deletedTasks.map { it.id })
        // Changed on the server after the delete: kept.
        assertEquals(listOf("a", "b"), mergeHomeworkFromRemote(deleted, listOf(task("a", "A", "2026-12-01T10:00:00Z"), task("b", "B", "2026-12-02T10:00:00Z"))).tasks.map { it.id })
        // The server no longer lists b, or the list was published: the file on another device may still hold it.
        for (later in listOf(mergeHomeworkFromRemote(deleted, listOf(task("a", "A", "2026-12-01T10:00:00Z"))), rememberPublishedHomeworkIds(pulled, listOf("a")))) {
            assertEquals(listOf("b"), later.deletedTasks.map { it.id })
            assertEquals(listOf("a"), mergeHomeworkDocuments(start, later).tasks.map { it.id })
        }
        // Sanitised like the desktop: invalid entries dropped, the later delete of an id kept.
        assertEquals(
            listOf(HomeworkTombstone("x", "2026-12-03T00:00:00Z")),
            sanitizeHomeworkTombstones(listOf(HomeworkTombstone("x", "2026-12-01T00:00:00Z"), HomeworkTombstone(" ", "2026-12-01T00:00:00Z"), HomeworkTombstone("y", "kein Datum"), HomeworkTombstone("x", "2026-12-03T00:00:00Z"))),
        )
    }

    private fun task(id: String, title: String, updatedAt: String) =
        HomeworkTask(id, title, updatedAt = updatedAt, createdAt = updatedAt)
}
