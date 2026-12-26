package ch.fasrv.fanotes.vault

import java.nio.file.Files
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class ConflictResolveTest {
    private fun vault() = DirectoryVault(Files.createTempDirectory("fanotes-conflict"))

    @Test
    fun keepingTheLocalVersionOfABinaryFileKeepsEveryByte() {
        val io = vault()
        val bytes = byteArrayOf(0x25, 0x50, 0x44, 0x46, 0x2d, 0x80.toByte(), 0xff.toByte(), 0xc3.toByte(), 0x00, 0x1b)
        io.write("Blatt.pdf", byteArrayOf(1, 2, 3))
        io.write("Blatt (Konflikt Tab 2026-11-22 10-00).pdf", bytes)
        resolveConflictFiles(io, "Blatt.pdf", "Blatt (Konflikt Tab 2026-11-22 10-00).pdf", "local") {}
        assertContentEquals(bytes, io.read("Blatt.pdf"))
        assertFalse(io.exists("Blatt (Konflikt Tab 2026-11-22 10-00).pdf"))
    }

    @Test
    fun mergingKeepsBothTextsAndRemovesTheCopy() {
        val io = vault()
        io.write("A.md", "Eins\n".encodeToByteArray())
        io.write("A (Konflikt Tab 2026-11-22 10-00).md", "Zwei\n".encodeToByteArray())
        resolveConflictFiles(io, "A.md", "A (Konflikt Tab 2026-11-22 10-00).md", "both") {}
        assertEquals("Eins\n\nZwei\n", io.read("A.md")!!.decodeToString())
        assertFalse(io.exists("A (Konflikt Tab 2026-11-22 10-00).md"))
    }

    /** Two calendars pasted below each other cannot be read any more: they are united event by event, or both stay. */
    @Test
    fun keepingBothCalendarsUnitesTheirEvents() {
        fun calendar(vararg ids: String) = ch.fasrv.fanotes.desk.serializeCalendarMarkdown(ch.fasrv.fanotes.desk.emptyCalendar().copy(events = ids.map {
            ch.fasrv.fanotes.desk.CalendarEvent(it, "school", it, "2026-05-04T10:00", "2026-05-04T11:00", allDay = false)
        }))
        val io = vault()
        val copy = "Kalender (Konflikt Tab 2026-11-22 10-00).md"
        io.write("Kalender.md", calendar("x", "a").encodeToByteArray())
        io.write(copy, calendar("x", "b").encodeToByteArray())
        resolveConflictFiles(io, "Kalender.md", copy, "both") {}
        assertEquals(setOf("x", "a", "b"), ch.fasrv.fanotes.desk.parseCalendarMarkdown(io.read("Kalender.md")!!.decodeToString()).events.map { it.id }.toSet())
        assertFalse(io.exists(copy))
        val broken = calendar("x", "c").replace("\"id\":\"c\",", "").encodeToByteArray()
        val before = io.read("Kalender.md")!!
        io.write(copy, broken)
        assertFailsWith<IllegalStateException> { resolveConflictFiles(io, "Kalender.md", copy, "both") {} }
        assertContentEquals(before, io.read("Kalender.md"))
        assertContentEquals(broken, io.read(copy))
    }

    @Test
    fun anUnmergeableFileIsNotReportedAsResolved() {
        val io = vault()
        io.write("B.png", byteArrayOf(1))
        io.write("B (Konflikt Tab 2026-11-22 10-00).png", byteArrayOf(2))
        assertFailsWith<IllegalArgumentException> { resolveConflictFiles(io, "B.png", "B (Konflikt Tab 2026-11-22 10-00).png", "both") {} }
        assertTrue(io.exists("B (Konflikt Tab 2026-11-22 10-00).png"))
        assertContentEquals(byteArrayOf(1), io.read("B.png"))
    }

    @Test
    fun pendingEditsSurviveChoosingTheServerVersion() {
        val io = vault()
        io.write("A.md", "Server\n".encodeToByteArray())
        io.write("A (Konflikt Tab 2026-11-22 10-00).md", "Lokal\n".encodeToByteArray())
        val kept = resolveConflictKeepingPending(
            io, "A.md", "A (Konflikt Tab 2026-11-22 10-00).md", "remote",
            "Server\nneu getippt\n", java.time.Instant.parse("2026-11-22T10:05:00Z"), "Tab",
        ) {}
        assertEquals("Server\n", io.read("A.md")!!.decodeToString())
        assertFalse(io.exists("A (Konflikt Tab 2026-11-22 10-00).md"))
        assertEquals("Server\nneu getippt\n", io.read(kept!!)!!.decodeToString())
    }

    @Test
    fun noCopyIsWrittenWhenThereAreNoPendingEdits() {
        val io = vault()
        io.write("A.md", "Server\n".encodeToByteArray())
        io.write("A (Konflikt Tab 2026-11-22 10-00).md", "Lokal\n".encodeToByteArray())
        val at = java.time.Instant.parse("2026-11-22T10:05:00Z")
        assertEquals(null, resolveConflictKeepingPending(io, "A.md", "A (Konflikt Tab 2026-11-22 10-00).md", "local", "Server\n", at, "Tab") {})
        assertEquals("Lokal\n", io.read("A.md")!!.decodeToString())
    }

    /** The sync is told about the copy only once it is gone; a choice that fails tells it nothing and leaves the copy. */
    @Test
    fun theRemovedCopyIsReportedOnlyOnceItIsGone() {
        val copy = "A (Konflikt Tab 2026-11-22 10-00).md"
        for (choice in listOf("remote", "local", "both")) {
            val io = vault()
            io.write("A.md", "Eins\n".encodeToByteArray())
            io.write(copy, "Zwei\n".encodeToByteArray())
            val removed = mutableListOf<String>()
            resolveConflictFiles(io, "A.md", copy, choice) { assertFalse(io.exists(it)); removed += it }
            assertEquals(listOf(copy), removed, choice)
        }
        val full = vault()
        full.write("A.md", "Eins\n".encodeToByteArray())
        full.write(copy, "Zwei\n".encodeToByteArray())
        val noRoom = object : VaultIo by full {
            override fun write(path: String, bytes: ByteArray) = throw java.io.IOException("No space left on device")
        }
        for (choice in listOf("local", "both")) {
            assertFailsWith<java.io.IOException> { resolveConflictFiles(noRoom, "A.md", copy, choice) { error("reported $it") } }
        }
        assertEquals("Zwei\n", full.read(copy)!!.decodeToString())
        // Without the note the copy is the only version left.
        full.delete("A.md")
        assertFailsWith<IllegalStateException> { resolveConflictFiles(full, "A.md", copy, "remote") { error("reported $it") } }
        assertEquals("Zwei\n", full.read(copy)!!.decodeToString())
    }
}
