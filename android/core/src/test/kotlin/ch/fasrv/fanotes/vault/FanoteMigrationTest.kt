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

    // --- FANOTE-REVIEW-1 ------------------------------------------------------------------------------------------

    private class Recorder(val root: Path) : MigrationSyncHooks {
        val removed = ArrayList<Pair<String, String>>()
        val archives = ArrayList<String>()
        val restored = ArrayList<String>()
        val presentWhenTold = ArrayList<Boolean>()
        override fun legacyRemoved(legacy: String, archive: String) {
            removed += legacy to archive
            presentWhenTold += Files.exists(root.resolve(legacy)) && Files.exists(root.resolve(archive))
        }
        override fun archiveRemoved(archive: String) { archives += archive }
        override fun legacyRestored(legacy: String) { restored += legacy }
    }

    private fun migration(root: Path, hooks: MigrationSyncHooks, excluded: List<String> = emptyList()) =
        FanoteMigration(DirectoryVault(root), Files.createTempDirectory("fanote-work").toFile(), FanoteTestVault.generator, deviceName = { "Test" }, now = { 1_765_000_000_000L }, hooks = hooks, excludedRoots = { excluded })

    /** Blocker 1: the sync learns every legacy file the conversion removes (and every one its undo writes back). */
    @Test
    fun theSyncIsToldOfEveryRemovedAndRestoredFile() {
        val root = FanoteTestVault.build()
        val before = FanoteTestVault.snapshot(root)
        val hooks = Recorder(root)
        assertTrue(migration(root, hooks).run().finished)
        val after = FanoteTestVault.snapshot(root)
        val gone = before.keys.filter { it !in after }.toSet()
        assertEquals(gone, hooks.removed.map { it.first }.toSet())
        assertTrue(hooks.presentWhenTold.all { it }, "told before the file goes, with its archive written")
        assertEquals("Bio/Zelle.fanote", hooks.removed.first { it.first == "Bio/Zelle.md" }.second)
        migration(root, hooks).revert()
        assertEquals(gone, hooks.restored.toSet())
        assertTrue("Bio/Zelle.fanote" in hooks.archives)
    }

    /** Medium: a worksheet picture two notes show ends up in both archives and stays in the vault. */
    @Test
    fun aWorksheetShownByTwoNotesIsInBothArchives() {
        val root = FanoteTestVault.build()
        Files.writeString(root.resolve("Bio/Zweites Blatt.md"), "# Zweites\n\n<!-- fanotes-worksheet:${FanoteTestVault.WORKSHEET_ID} -->\n")
        assertTrue(migration(root).run().finished)
        for (note in listOf("Bio/Blatt.fanote", "Bio/Zweites Blatt.fanote")) {
            val archive = openFanote(Files.readAllBytes(root.resolve(note)))
            assertTrue("pictures/${FanoteTestVault.WORKSHEET_ID}.png" in archive.names, "$note: ${archive.names}")
        }
        assertTrue(Files.exists(root.resolve(".fanotes/worksheets/${FanoteTestVault.WORKSHEET_ID}.png")))
    }

    /**
     * Worksheets are stored by id, so the notes of a duplicated folder share them. The copy that stays legacy (an
     * excluded root, the shared inbox) still shows the files: converting the other copy must not remove them.
     */
    @Test
    fun aWorksheetANoteOutsideTheConversionStillShowsIsKept() {
        val id = FanoteTestVault.WORKSHEET_ID
        val root = FanoteTestVault.build()
        Files.createDirectories(root.resolve("Geteilt/Bio"))
        Files.writeString(root.resolve("Geteilt/Bio/Blatt.md"), "# Blatt\n\n<!-- fanotes-worksheet:$id -->\n")
        Files.createDirectories(root.resolve("$SHARED_INBOX_FOLDER/Lea"))
        Files.writeString(root.resolve("$SHARED_INBOX_FOLDER/Lea/Blatt.md"), "# Blatt\n\n<!-- fanotes-worksheet:$id -->\n")
        val hooks = Recorder(root)
        assertTrue(migration(root, hooks, excluded = listOf("Geteilt")).run().finished)
        assertTrue(Files.exists(root.resolve("Bio/Blatt.fanote")))
        assertFalse(Files.exists(root.resolve("Bio/Blatt.md")))
        for (leaf in listOf("png", "json")) {
            assertTrue(Files.exists(root.resolve(".fanotes/worksheets/$id.$leaf")), "$leaf stays for the legacy notes")
            assertFalse(hooks.removed.any { it.first == ".fanotes/worksheets/$id.$leaf" }, "no delete is reported for $leaf")
        }
        assertTrue(Files.exists(root.resolve("Geteilt/Bio/Blatt.md")))
        // The converted note still carries its own copy.
        assertTrue("pictures/$id.png" in openFanote(Files.readAllBytes(root.resolve("Bio/Blatt.fanote"))).names)
    }

    /** The same, when the other copy only arrives after the plan was made (a sync brought it in mid-conversion). */
    @Test
    fun aNoteThatArrivesAfterThePlanKeepsItsWorksheet() {
        val id = FanoteTestVault.WORKSHEET_ID
        val root = FanoteTestVault.build()
        val conversion = migration(root, object : MigrationSyncHooks {})
        conversion.prepare()
        Files.createDirectories(root.resolve("Kopie"))
        Files.writeString(root.resolve("Kopie/Blatt.md"), "# Blatt\n\n<!-- fanotes-worksheet:$id -->\n")
        assertTrue(conversion.run().finished)
        assertTrue(Files.exists(root.resolve("Bio/Blatt.fanote")))
        assertTrue(Files.exists(root.resolve("Kopie/Blatt.md")) || Files.exists(root.resolve("Kopie/Blatt.fanote")))
        assertTrue(Files.exists(root.resolve(".fanotes/worksheets/$id.png")))
    }

    /** Medium: undoing a conversion whose backup is gone writes the note back from its archive and keeps the archive. */
    @Test
    fun undoWithoutTheBackupNeverJustDeletesTheArchive() {
        val root = FanoteTestVault.build()
        val before = FanoteTestVault.snapshot(root)
        val conversion = migration(root)
        assertTrue(conversion.run().finished)
        val journal = conversion.readJournal()!!
        root.resolve("$FANOTE_LEGACY_BACKUP_DIR/${journal.id}").toFile().walkTopDown().filter { it.isFile && it.name != "fanote-migration.json" }.forEach { it.delete() }
        val report = migration(root).revert()
        assertEquals(emptyList(), report.failed)
        val after = FanoteTestVault.snapshot(root)
        assertContentEquals(before.getValue("Chemie/Säuren.md"), after["Chemie/Säuren.md"])
        assertContentEquals(before.getValue("Bio/Zelle.famd"), after["Bio/Zelle.famd"])
        assertTrue(after.keys.any { it.startsWith("$FANOTE_LEGACY_BACKUP_DIR/${journal.id}/") && it.endsWith("Chemie/Säuren.fanote") }, "the archive is kept")
    }

    /** Lead decision: shares stay legacy in v1, both the desktop's inbox and roots the app names. */
    @Test
    fun sharedNotesAreNeverConverted() {
        val root = manyShared()
        val report = migration(root, object : MigrationSyncHooks {}, excluded = listOf("Geteilt/Klasse")).run()
        assertTrue(report.finished)
        assertTrue(Files.exists(root.resolve("$SHARED_INBOX_FOLDER/Lea/Notiz.md")))
        assertTrue(Files.exists(root.resolve("Geteilt/Klasse/Plan.md")))
        assertTrue(Files.exists(root.resolve("Eigen.fanote")))
        assertFalse(isMigrationCandidate("$SHARED_INBOX_FOLDER/Lea/Notiz.md"))
    }

    private fun manyShared(): Path {
        val root = Files.createTempDirectory("shared")
        Files.createDirectories(root.resolve("$SHARED_INBOX_FOLDER/Lea"))
        Files.writeString(root.resolve("$SHARED_INBOX_FOLDER/Lea/Notiz.md"), "# Von Lea\n")
        Files.createDirectories(root.resolve("Geteilt/Klasse"))
        Files.writeString(root.resolve("Geteilt/Klasse/Plan.md"), "# Plan\n")
        Files.writeString(root.resolve("Eigen.md"), "# Eigen\n")
        return root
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

    /**
     * Beta.5 check: a note open in an editor is not converted under it (its next save would find the files gone and
     * become a conflict copy). The rest of the vault converts; the open note is left as it is and converts once closed.
     */
    @Test
    fun aNoteOpenInAnEditorIsLeftAloneAndConvertedOnceClosed() {
        val root = FanoteTestVault.build()
        val before = FanoteTestVault.snapshot(root)
        val open = java.util.concurrent.ConcurrentHashMap.newKeySet<String>().apply { addAll(listOf("Bio/Zelle.md", "Bio/Zelle.famd")) }
        fun run() = FanoteMigration(DirectoryVault(root), Files.createTempDirectory("fanote-work").toFile(), FanoteTestVault.generator, inUse = { it in open }, busyWaitMs = 0).run()
        val first = run()
        assertFalse(first.finished)
        assertEquals(1, first.skipped)
        assertContentEquals(before.getValue("Bio/Zelle.md"), Files.readAllBytes(root.resolve("Bio/Zelle.md")))
        assertContentEquals(before.getValue("Bio/Zelle.famd"), Files.readAllBytes(root.resolve("Bio/Zelle.famd")))
        assertFalse(Files.exists(root.resolve("Bio/Zelle.fanote")), "no archive beside an open note")
        assertTrue(Files.exists(root.resolve("Skript.fanote")), "the rest converts")
        open.clear()
        val second = run()
        assertTrue(second.finished, second.failed.toString())
        assertEquals(0, second.skipped)
        assertContentEquals(before.getValue("Bio/Zelle.md"), openFanote(Files.readAllBytes(root.resolve("Bio/Zelle.fanote"))).read(ENTRY_NOTE_MD))
    }

    /** A note closed while the conversion waits for it is converted in the same run. */
    @Test
    fun aNoteClosedWhileTheConversionWaitsIsConvertedInTheSameRun() {
        val root = FanoteTestVault.build()
        val asked = java.util.concurrent.atomic.AtomicInteger()
        val report = FanoteMigration(
            DirectoryVault(root), Files.createTempDirectory("fanote-work").toFile(), FanoteTestVault.generator,
            inUse = { it.startsWith("Bio/Zelle.") && asked.getAndIncrement() == 0 }, busyWaitMs = 1,
        ).run()
        assertTrue(report.finished, report.failed.toString())
        assertEquals(0, report.skipped)
        assertTrue(Files.exists(root.resolve("Bio/Zelle.fanote")))
    }

    /** Bounded memory: PDFs and pictures go into the archives as streams; the conversion never reads them whole. */
    @Test
    fun bigEntriesAreStreamedNeverReadWhole() {
        val root = FanoteTestVault.build()
        val disk = DirectoryVault(root)
        val io = object : VaultIo by disk {
            override fun read(path: String): ByteArray? {
                check(!path.endsWith(".pdf", true) && !path.endsWith(".png", true)) { "$path was read whole" }
                return disk.read(path)
            }
        }
        val report = FanoteMigration(io, Files.createTempDirectory("fanote-work").toFile(), FanoteTestVault.generator).run()
        assertTrue(report.finished)
        assertEquals(emptyList(), report.failed)
        assertContentEquals(FanoteTestVault.pdfBytes, openFanote(Files.readAllBytes(root.resolve("Skript.fanote"))).read(ENTRY_DOCUMENT_PDF))
    }
}
