package ch.fasrv.fanotes.sync

import ch.fasrv.fanotes.share.ShareFolderMemory
import ch.fasrv.fanotes.share.judgeShareFolder
import ch.fasrv.fanotes.vault.displayNoteTitle
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** FN-95: `Konflikt` is written, four words are read. The cases are those of the desktop (`conflictNames.ts`). */
class ConflictNamesTest {
    /** Name, the original it records (null: no copy). */
    private val cases = listOf(
        "Mathe/Notiz (Konflikt Laptop 2026-12-25 14-05).fanote" to "Mathe/Notiz.fanote",
        "Notiz (Conflict Laptop 2026-12-25 14-05).md" to "Notiz.md",
        "Notiz (Conflit Mon PC 2026-12-25 14-05).fanote" to "Notiz.fanote",
        "Notiz (Conflitto PC (2) 2026-12-25 14-05).fanote" to "Notiz.fanote",
        "Notiz (Konflikt Laptop 2026-12-25 14-05 1766671500000).fanote" to "Notiz.fanote",
        "A (Conflict B 2026-12-25 14-05) (Konflikt Tablet 2026-12-26 09-00).fanote" to "A (Conflict B 2026-12-25 14-05).fanote",
        "Notiz (Konflikt importiert).fanote" to null,
        "Notiz (Conflict 2026-12-25 14-05).fanote" to null,
        "War (Conflict in Asia).fanote" to null,
        "Notiz (Conflicts Laptop 2026-12-25 14-05).fanote" to null,
        "Konflikt.fanote" to null,
    )

    @Test
    fun theNameRecordsTheOriginal() {
        for ((name, original) in cases) assertEquals(original, parseConflictCopyName(name), name)
    }

    /** A copy of the app's own data is no data of its own, whichever word it carries. */
    @Test
    fun aCopyOfADataFileIsNotMergedAsData() {
        assertNotNull(metaSyncPolicy(".fanotes/settings.json"))
        for (word in listOf("Konflikt", "Conflict", "Conflit", "Conflitto")) {
            assertNull(metaSyncPolicy(".fanotes/settings ($word Laptop 2026-12-25 14-05).json"), word)
        }
        assertNotNull(metaSyncPolicy(".fanotes/settings (Conflicts Laptop 2026-12-25 14-05).json"))
    }

    /** A folder that was gone and is back: only the copies in it are held back until the user says so. */
    @Test
    fun aSharedFolderHoldsBackCopiesAndNothingElse() {
        val archives = cases.map { it.first }.filter { it.endsWith(".fanote") }
        val verdict = judgeShareFolder(ShareFolderMemory(emptyList(), gone = true), archives, { null }, 0L)
        val copies = cases.filter { it.second != null }.map { it.first }.filter { it in archives } + "Notiz (Konflikt importiert).fanote"
        assertEquals(copies.toSet(), verdict.doubtful)
    }

    @Test
    fun theTitleShowsANormalClockForEveryWord() {
        for (word in listOf("Konflikt", "Conflict", "Conflit", "Conflitto")) {
            assertEquals("Notiz (Konflikt Laptop 25.12.2026 14:05)", displayNoteTitle("Notiz ($word Laptop 2026-12-25 14-05)", "Unbenannt"))
        }
    }

    @Test
    fun aNewCopyIsAlwaysCalledKonflikt() {
        val path = conflictCopyPath("Mathe/Notiz.fanote", "Laptop", java.time.Instant.parse("2026-12-25T14:05:00Z"), java.time.ZoneOffset.UTC)
        assertEquals("Mathe/Notiz (Konflikt Laptop 2026-12-25 14-05).fanote", path)
        assertTrue(parseConflictCopyName(path) == "Mathe/Notiz.fanote")
    }
}
