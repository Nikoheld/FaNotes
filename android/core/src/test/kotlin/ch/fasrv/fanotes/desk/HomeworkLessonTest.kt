package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Synthetic data only. The desktop contract: `lesson` and unknown fields survive load, edit, complete and save. */
class HomeworkLessonTest {
    private val lessonJson = """{"subject":"Mathematik","start":"2026-12-14T08:00","key":"opaque-key-1"}"""
    private val futureJson = """{"a":[1,2.50,"x"],"b":null}"""

    private fun note(taskJson: String) = """
        |# Hausaufgaben
        |
        |<!-- fanotes-homework-v1
        |{"version":1,"tasks":[$taskJson]}
        |-->
    """.trimMargin()

    private val full = """{"id":"t1","title":"Aufgaben","notes":"","subject":"Mathematik","dueDate":"2026-12-14","dueTime":null,"done":false,"kind":"homework","priority":"normal","createdAt":"c","updatedAt":"u","lesson":$lessonJson,"futureField":$futureJson}"""

    @Test
    fun lessonAndUnknownFieldsSurviveEditCompleteAndSave() {
        val doc = parseHomeworkMarkdown(note(full))
        val task = doc.tasks.single()
        assertEquals(HomeworkLesson("Mathematik", "2026-12-14T08:00", "opaque-key-1"), task.lesson)
        val edited = task.copy(title = "Neuer Titel", updatedAt = "u2")
        val completed = edited.copy(done = true, updatedAt = "u3")
        val saved = serializeHomeworkMarkdown(doc.copy(tasks = listOf(completed)))
        assertTrue(saved.contains(""""lesson":$lessonJson"""), saved)
        assertTrue(saved.contains(""""futureField":{"a":[1,2.5,"x"],"b":null}"""), saved)
        val again = parseHomeworkMarkdown(saved).tasks.single()
        assertEquals("Neuer Titel", again.title)
        assertTrue(again.done)
        assertEquals(task.lesson, again.lesson)
        assertEquals(task.extra, again.extra)
        // A second round trip is stable.
        assertEquals(saved, serializeHomeworkMarkdown(parseHomeworkMarkdown(saved)))
    }

    @Test
    fun publishBodyCarriesLessonAndUnknownFields() {
        val task = parseHomeworkMarkdown(note(full)).tasks.single()
        val body = homeworkPublishBody(true, "secret-value-1", null, listOf(task))
        assertTrue(body.contains(""""lesson":$lessonJson"""), body)
        assertTrue(body.contains(""""futureField":"""), body)
        val parsed = homeworkTasksFromApiJson("""{"tasks":[${body.substringAfter("\"tasks\":[").dropLast(2)}]}""")!!.single()
        assertEquals(task.lesson, parsed.lesson)
        assertEquals(task.extra, parsed.extra)
    }

    @Test
    fun malformedLessonIsIgnoredButNotLost() {
        for (bad in listOf(
            "\"x\"", "5", "null", "[]", "{}",
            """{"subject":1,"start":"2026-12-14T08:00"}""",
            """{"subject":"M","start":"morgen"}""",
            """{"subject":"M","start":"2026-12-14T08:00","key":7}""",
        )) {
            val doc = parseHomeworkMarkdown(note(full.replace(lessonJson, bad)))
            val task = doc.tasks.single()
            assertNull(task.lesson, bad)
            val saved = serializeHomeworkMarkdown(doc)
            val reread = parseHomeworkMarkdown(saved).tasks.single()
            assertNull(reread.lesson, bad)
            assertEquals("Aufgaben", reread.title)
            assertNotNull(reread.extra["futureField"])
        }
    }

    @Test
    fun taskWithoutLessonIsUnchanged() {
        val old = """{"id":"t2","title":"Alt","notes":"","subject":"","dueDate":null,"dueTime":null,"done":false,"kind":"homework","priority":"normal","createdAt":"c","updatedAt":"u"}"""
        val doc = parseHomeworkMarkdown(note(old))
        val task = doc.tasks.single()
        assertNull(task.lesson)
        assertTrue(task.extra.isEmpty())
        assertTrue(serializeHomeworkMarkdown(doc).contains(old))
        assertEquals(task.copy(lesson = null), task)
    }

    @Test
    fun lessonStringsWithCommentEndersNeverBreakTheNote() {
        val lesson = HomeworkLesson("A --> B >", "2026-12-14T08:00", "x-->y")
        val task = HomeworkTask("t3", "Titel", lesson = lesson, extra = mapOf("fut-->ure" to "\"a-->b\"".replace(">", "\\u003e")))
        val saved = serializeHomeworkMarkdown(HomeworkDocument(listOf(task)))
        val block = saved.substringAfter("<!-- fanotes-homework-v1")
        assertEquals(1, Regex("-->").findAll(block).count(), saved)
        val again = (loadHomeworkMarkdown(saved) as NoteMarkdownLoad.Ready).document.tasks.single()
        assertEquals(lesson, again.lesson)
        assertEquals(task.extra.keys, again.extra.keys)
        assertEquals(saved, serializeHomeworkMarkdown(parseHomeworkMarkdown(saved)))
    }
    private val lessonA = HomeworkLesson("Mathematik", "2026-12-14T08:00", "k1")
    private fun withLesson(updatedAt: String, lesson: HomeworkLesson?, extra: Map<String, String> = emptyMap()) =
        HomeworkTask("t1", "Aufgaben", updatedAt = updatedAt, lesson = lesson, extra = extra)

    @Test
    fun syncMergesTakeLessonAndExtraFromTheWinningSide() {
        val older = "2026-12-01T08:00:00.000Z"
        val newer = "2026-12-02T08:00:00.000Z"
        val future = mapOf("futureField" to "1")
        // Remote newer without lesson (explicit null): clears the local lesson.
        var merged = mergeHomeworkFromRemote(HomeworkDocument(listOf(withLesson(older, lessonA, future))), listOf(withLesson(newer, null)))
        assertNull(merged.tasks.single().lesson)
        // Remote older with null: the newer local one keeps lesson and extra.
        merged = mergeHomeworkFromRemote(HomeworkDocument(listOf(withLesson(newer, lessonA, future))), listOf(withLesson(older, null)))
        assertEquals(lessonA, merged.tasks.single().lesson)
        assertEquals(future, merged.tasks.single().extra)
        // Remote newer with lesson and extra replaces a local task without.
        merged = mergeHomeworkFromRemote(HomeworkDocument(listOf(withLesson(older, null))), listOf(withLesson(newer, lessonA, future)))
        assertEquals(lessonA, merged.tasks.single().lesson)
        assertEquals(future, merged.tasks.single().extra)
        // File merge (mergeHomeworkDocuments): same rule.
        var docs = mergeHomeworkDocuments(HomeworkDocument(listOf(withLesson(older, lessonA, future))), HomeworkDocument(listOf(withLesson(newer, null))))
        assertNull(docs.tasks.single().lesson)
        docs = mergeHomeworkDocuments(HomeworkDocument(listOf(withLesson(newer, lessonA, future))), HomeworkDocument(listOf(withLesson(older, null))))
        assertEquals(lessonA, docs.tasks.single().lesson)
        assertEquals(future, docs.tasks.single().extra)
        // Through the markdown bytes the lesson survives as well.
        val local = serializeHomeworkMarkdown(HomeworkDocument(listOf(withLesson(newer, lessonA, future)))).encodeToByteArray()
        val remote = serializeHomeworkMarkdown(HomeworkDocument(listOf(withLesson(older, null)))).encodeToByteArray()
        val back = parseHomeworkMarkdown(mergeHomeworkMarkdownBytes(local, remote)!!.decodeToString()).tasks.single()
        assertEquals(lessonA, back.lesson)
        assertEquals(future, back.extra)
    }

    @Test
    fun titleAndNotesWithCommentEndersNeverBreakTheNote() {
        val task = HomeworkTask("t4", "Kapitel 3 --> 4", notes = "siehe --> S. 5 <!-- x", subject = "M --> N", createdAt = "c", updatedAt = "u")
        val saved = serializeHomeworkMarkdown(HomeworkDocument(listOf(task), listOf("p-->1")))
        assertEquals(1, Regex("-->").findAll(saved.substringAfter("<!-- fanotes-homework-v1")).count(), saved)
        val ready = loadHomeworkMarkdown(saved) as NoteMarkdownLoad.Ready
        assertEquals(task, ready.document.tasks.single())
        assertEquals(listOf("p-->1"), ready.document.publishedIds)
        assertEquals(saved, serializeHomeworkMarkdown(ready.document))
    }

    @Test
    fun anOldFileWithoutCommentEndersReadsAndWritesByteIdentically() {
        val old = serializeHomeworkMarkdown(HomeworkDocument(listOf(HomeworkTask("t5", "Alt", notes = "a\nb", subject = "Fach", dueDate = "2026-12-14", createdAt = "c", updatedAt = "u"))))
        assertEquals(old, serializeHomeworkMarkdown(parseHomeworkMarkdown(old)))
        assertTrue(!old.contains("u003e"))
    }
}
