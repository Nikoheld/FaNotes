package ch.fasrv.fanotes.vault

import ch.fasrv.fanotes.fanote.ENTRY_DOCUMENT_PDF
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_FAMD
import ch.fasrv.fanotes.fanote.ENTRY_NOTE_MD
import ch.fasrv.fanotes.fanote.ENTRY_PREVIEW_PDF
import ch.fasrv.fanotes.fanote.ENTRY_SIDE_PAGES
import ch.fasrv.fanotes.fanote.openFanote
import ch.fasrv.fanotes.fanote.sha256Hex
import java.nio.file.Files
import java.nio.file.Path
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertTrue

/**
 * The conversion of a vault to `.fanote` (FANOTE_FORMAT.md 11.3/11.5): families are packed byte for byte, legacy files
 * are backed up before they go, a killed conversion resumes to the same result, a rerun writes the same bytes, and
 * "convert back" gives back the original files exactly.
 */
class FanoteMigrationTest {
    private val skipInternal = listOf(".fanotes/legacy-backup/", FANOTE_MIGRATION_JOURNAL, FANOTE_ALIASES_PATH)

    private fun migration(root: Path, work: Path = Files.createTempDirectory("fanote-work")) =
        FanoteMigration(DirectoryVault(root), work.toFile(), FanoteTestVault.generator, deviceName = { "Test" }, now = { 1_765_000_000_000L })

    @Test
    fun convertsEveryKindBacksUpAndRemovesTheLegacyFiles() {
        val root = FanoteTestVault.build()
        val before = FanoteTestVault.snapshot(root)
        val report = migration(root).run()
        assertTrue(report.finished, report.failed.toString())
        assertEquals(emptyList(), report.failed)
        val after = FanoteTestVault.snapshot(root)
        // Legacy notes are gone; archives are there; stories and ink assets stay.
        for (gone in listOf("Bio/Zelle.md", "Bio/Zelle.famd", "Bio/Skizze.famd", "Skript.pdf", "Skript.famd", ".fanotes/pdf-side/Skript.pdf.famd", "Mix.md", "Mix.pdf", "Hausaufgaben.md", "Kalender.md", "Chemie/Basen.markdown")) {
            assertFalse(gone in after, "$gone should be converted")
        }
        for (made in listOf("Bio/Zelle.fanote", "Bio/Skizze.fanote", "Skript.fanote", "Mix.fanote", "Mix (2).fanote", "Alt (2).fanote", "Hausaufgaben.fanote", "Kalender.fanote", "Chemie/Säuren.fanote", "Chemie/Basen.fanote", "Bio/Blatt.fanote")) {
            assertTrue(made in after, "$made should exist")
        }
        assertTrue("Roman.story/story.json" in after)
        assertContentEquals(before.getValue("Alt.fanote"), after.getValue("Alt.fanote"))
        // Entries are the legacy bytes.
        val zelle = openFanote(after.getValue("Bio/Zelle.fanote"))
        assertContentEquals(before.getValue("Bio/Zelle.md"), zelle.read(ENTRY_NOTE_MD))
        assertContentEquals(before.getValue("Bio/Zelle.famd"), zelle.read(ENTRY_NOTE_FAMD))
        assertTrue(zelle.names.any { it.startsWith("assets/") }, "the ink record is copied in")
        val skript = openFanote(after.getValue("Skript.fanote"))
        assertEquals("pdf", skript.manifest.kind)
        assertContentEquals(FanoteTestVault.pdfBytes, skript.read(ENTRY_DOCUMENT_PDF))
        assertContentEquals(before.getValue(".fanotes/pdf-side/Skript.pdf.famd"), skript.read(ENTRY_SIDE_PAGES))
        // The preview of a marked PDF is the bare document, stale (the desktop renders the marks in).
        assertContentEquals(FanoteTestVault.pdfBytes, skript.read(ENTRY_PREVIEW_PDF))
        assertTrue(skript.manifest.preview!!.stale)
        val blatt = openFanote(after.getValue("Bio/Blatt.fanote"))
        assertTrue("pictures/${FanoteTestVault.WORKSHEET_ID}.png" in blatt.names)
        assertFalse(".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png" in after, "the picture moved into the note")
        val basen = openFanote(after.getValue("Chemie/Basen.fanote"))
        assertEquals(".markdown", basen.manifest.legacyExtension)
        // The famd went to the PDF of the same stem (it mirrors no prose); the text note got the numbered name.
        assertEquals("pdf", openFanote(after.getValue("Mix.fanote")).manifest.kind)
        assertEquals("markdown", openFanote(after.getValue("Mix (2).fanote")).manifest.kind)
        assertEquals(mapOf("Mix.md" to "Mix (2).fanote", "Alt.md" to "Alt (2).fanote"), report.aliases)
        assertTrue(after.getValue(FANOTE_ALIASES_PATH).decodeToString().contains("Mix (2).fanote"))
        // Every removed file is in the backup, byte for byte.
        val journal = assertNotNull(migration(root).readJournal())
        for ((path, bytes) in before) {
            if (path in after || path.startsWith(".fanotes/assets/") || path == "Alt.fanote") continue
            val backup = root.resolve("$FANOTE_LEGACY_BACKUP_DIR/${journal.id}/$path")
            assertContentEquals(bytes, Files.readAllBytes(backup), "backup of $path")
        }
    }

    @Test
    fun convertBackGivesTheOriginalFilesByteForByte() {
        val root = FanoteTestVault.build()
        val before = FanoteTestVault.snapshot(root, skipInternal)
        val migration = migration(root)
        assertTrue(migration.run().finished)
        val revert = migration.revert()
        assertEquals(emptyList(), revert.failed)
        assertEquals(0, revert.rewritten)
        val after = FanoteTestVault.snapshot(root, skipInternal)
        assertEquals(before.keys, after.keys)
        for ((path, bytes) in before) assertContentEquals(bytes, after.getValue(path), path)
    }

    @Test
    fun aRerunOnAnEqualVaultWritesTheSameBytes() {
        val root = FanoteTestVault.build()
        val twin = FanoteTestVault.copy(root)
        assertTrue(migration(root).run().finished)
        assertTrue(migration(twin).run().finished)
        val a = FanoteTestVault.snapshot(root, skipInternal).filterKeys { it.endsWith(".fanote") }
        val b = FanoteTestVault.snapshot(twin, skipInternal).filterKeys { it.endsWith(".fanote") }
        assertEquals(a.keys, b.keys)
        for ((path, bytes) in a) assertEquals(sha256Hex(bytes), sha256Hex(b.getValue(path)), path)
    }

    @Test
    fun aKilledConversionResumesToTheSameResult() {
        val base = FanoteTestVault.build()
        val reference = FanoteTestVault.copy(base)
        assertTrue(migration(reference).run().finished)
        val expected = FanoteTestVault.snapshot(reference, skipInternal)
        // Kill after the 1st, 5th, 12th ... state change (written / verified / removed of some note), then resume.
        for (killAt in listOf(1, 2, 3, 5, 12, 20, 30)) {
            val root = FanoteTestVault.copy(base)
            val first = migration(root)
            var steps = 0
            first.checkpoint = { if (++steps == killAt) throw MigrationKilled() }
            runCatching { first.run() }.exceptionOrNull()?.let { assertTrue(it is MigrationKilled) }
            val report = migration(root).run()
            assertTrue(report.finished, "kill at $killAt: ${report.failed}")
            val actual = FanoteTestVault.snapshot(root, skipInternal)
            assertEquals(expected.keys, actual.keys, "kill at $killAt")
            for ((path, bytes) in expected) assertEquals(sha256Hex(bytes), sha256Hex(actual.getValue(path)), "kill at $killAt: $path")
        }
    }

    @Test
    fun convertBackOfAnEditedNoteWritesItsNewContentAndParksTheArchive() {
        val root = FanoteTestVault.build()
        val migration = migration(root)
        assertTrue(migration.run().finished)
        val io = DirectoryVault(root)
        val edited = replaceFanoteEntries(Files.readAllBytes(root.resolve("Chemie/Säuren.fanote")), mapOf(ENTRY_NOTE_MD to "# Säuren\n\nneu\n".toByteArray()), FanoteTestVault.generator, "2026-12-02T10:00:00.000Z")!!
        io.write("Chemie/Säuren.fanote", edited)
        val revert = migration.revert()
        assertEquals(1, revert.rewritten)
        assertEquals("# Säuren\n\nneu\n", Files.readString(root.resolve("Chemie/Säuren.md")))
        assertFalse(Files.exists(root.resolve("Chemie/Säuren.fanote")))
        val journal = migration.readJournal()!!
        assertTrue(Files.exists(root.resolve("$FANOTE_LEGACY_BACKUP_DIR/${journal.id}/Chemie/Säuren.fanote")))
    }

    @Test
    fun aStragglerRunConvertsOnlyWhatIsLeft() {
        val root = FanoteTestVault.build()
        assertTrue(migration(root).run().finished)
        Files.writeString(root.resolve("Neu.md"), "# Neu\n")
        val report = migration(root).run()
        assertTrue(report.finished)
        assertEquals(1, report.converted)
        assertTrue(Files.exists(root.resolve("Neu.fanote")))
    }

    @Test
    fun syncLeavesTheJournalAndTheBackupOnTheDevice() {
        assertFalse(ch.fasrv.fanotes.sync.isSyncablePath(FANOTE_MIGRATION_JOURNAL))
        assertFalse(ch.fasrv.fanotes.sync.isSyncablePath("$FANOTE_LEGACY_BACKUP_DIR/x/Bio/Zelle.md"))
        assertTrue(ch.fasrv.fanotes.sync.isSyncablePath(FANOTE_ALIASES_PATH))
        assertTrue(ch.fasrv.fanotes.sync.isSyncablePath("Bio/Zelle.fanote"))
    }
}
