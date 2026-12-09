package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.sync.ConflictPreview
import ch.fasrv.fanotes.sync.conflictSummary
import kotlinx.coroutines.CancellationException
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class AppFlowGuardsTest {
    private val english = loadEnglishCatalogResource()
    private val en: (String) -> String = { translateChrome(it, "en", english) }

    @Test
    fun vaultWriteFailuresAreCaughtButCancellationPropagates() {
        assertTrue(isVaultWriteFailure(java.io.IOException("disk")))
        assertTrue(isVaultWriteFailure(IllegalStateException("no file")))
        assertFalse(isVaultWriteFailure(CancellationException("cancelled")))
        assertFalse(isVaultWriteFailure(IllegalArgumentException("bug")))
    }

    @Test
    fun textBoxLimitMatchesTheDesktopInput() {
        assertEquals(8000, TEXT_FIELD_MAX_CHARS)
    }

    @Test
    fun aStaleAiPreviewIsDetected() {
        assertFalse(aiPreviewOutdated("abc", "abc"))
        assertTrue(aiPreviewOutdated("abc", "abc and more typed later"))
        assertFalse(aiPreviewOutdated(null, "anything"))
    }

    @Test
    fun restoringKeepsTheReplacedTextAsABackup() {
        val first = createNoteBackup(emptyList(), "A.md", "old", id = "nb-1")
        val (list, content) = restoreNoteBackupKeepingCurrent(first, "nb-1", "A.md", "typed since")!!
        assertEquals("old", content)
        assertEquals(listOf("old", "typed since"), list.map { it.content })
        // Nothing to keep when the note already equals the snapshot.
        assertEquals(first, restoreNoteBackupKeepingCurrent(first, "nb-1", "A.md", "old")!!.first)
        assertNull(restoreNoteBackupKeepingCurrent(first, "nb-missing", "A.md", "x"))
    }

    @Test
    fun indexStatusIsEnglishForEnglishUsers() {
        assertEquals("Search index: Build failed", docIndexStatusLabel(DocIndexStatus(error = "Fehler beim Aufbau"), en))
        assertEquals("Building search index · 3 of 10", docIndexStatusLabel(DocIndexStatus(total = 10, indexed = 3, running = true), en))
        assertEquals("Search index up to date · 10 files", docIndexStatusLabel(DocIndexStatus(total = 10, indexed = 10), en))
        assertEquals("Search index incomplete · 4 pending", docIndexStatusLabel(DocIndexStatus(total = 10, indexed = 6), en))
        assertEquals("Search index empty", docIndexStatusLabel(DocIndexStatus(), en))
        assertEquals("Suchindex aktuell · 10 Dateien", docIndexStatusLabel(DocIndexStatus(total = 10, indexed = 10)))
    }

    @Test
    fun conflictSummaryIsEnglishForEnglishUsers() {
        assertEquals("Missing", conflictSummary(ConflictPreview.Missing, en))
        assertEquals("PDF · 4 KB", conflictSummary(ConflictPreview.Pdf(ByteArray(0), 4096), en))
        assertEquals("Damaged · 4 KB", conflictSummary(ConflictPreview.Damaged(4096), en))
        assertEquals("Nicht vorhanden", conflictSummary(ConflictPreview.Missing))
    }

    @Test
    fun worksheetRemoveLabelKeepsTheUsersLabel() {
        assertEquals("Remove worksheet", worksheetRemoveLabel("", en))
        assertEquals("Remove Demo", worksheetRemoveLabel("Demo", en))
        assertEquals("Demo entfernen", worksheetRemoveLabel("Demo") { it })
    }
}
