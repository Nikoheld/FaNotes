package ch.fasrv.fanotes.desk

import ch.fasrv.fanotes.schulnetz.schoolToday
import ch.fasrv.fanotes.vault.DirectoryVault
import ch.fasrv.fanotes.vault.NoteStore
import ch.fasrv.fanotes.vault.VaultIo
import ch.fasrv.fanotes.vault.historyDirectory
import ch.fasrv.fanotes.vault.historyIndexUnreadablePath
import ch.fasrv.fanotes.vault.listNoteHistory
import ch.fasrv.fanotes.vault.recordNoteHistory
import java.nio.file.Files
import java.time.Clock
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Beta 8 logic fixes (fix10 android-logic): data safety first, then the smaller logic errors. */
class Fix10LogicTest {
    // ---- #19 truncated backup restore ----
    @Test
    fun aCappedBackupNeverReplacesALongerNote() {
        val capped = "x".repeat(NOTE_BACKUP_MAX_CHARS)
        assertTrue(noteBackupRestoreTruncates(capped, capped + "tail"))
        assertFalse(noteBackupRestoreTruncates(capped, capped))
        assertFalse(noteBackupRestoreTruncates("short", "a longer current note"))
        assertFalse(noteBackupRestoreTruncates("x".repeat(NOTE_BACKUP_MAX_CHARS - 1), "y".repeat(NOTE_BACKUP_MAX_CHARS + 5)))
        // The snapshot itself is cut at the cap, which is why the restore must refuse.
        val list = createNoteBackup(emptyList(), "A.md", capped + "tail", id = "nb-1")
        assertEquals(NOTE_BACKUP_MAX_CHARS, list.single().content.length)
    }

    // ---- #21 account statistics are not reset by an unreadable own file ----
    private fun stats(io: VaultIo, clock: () -> Long = { 1_800_000_000_000L }) =
        AccountStatsRecorder(io, "tablet01", "tablet", clock, { ZoneOffset.UTC }).also { it.canCreate = true }

    @Test
    fun aReadErrorOrACorruptStatsFileDoesNotResetTheStoredStatistics() {
        val dir = DirectoryVault(Files.createTempDirectory("fanotes-fix10-stats"))
        val first = stats(dir)
        first.record(AccountActivity("Mathe/A.md", dwellMs = 60_000, opened = true))
        assertTrue(first.flush())
        val path = accountStatsPath("tablet01")
        val good = dir.read(path)!!

        var failReads = true
        val flaky = object : VaultIo by dir {
            override fun read(path: String): ByteArray? = if (failReads) throw java.io.IOException("provider hiccup") else dir.read(path)
        }
        val second = stats(flaky)
        second.record(AccountActivity("Mathe/A.md", dwellMs = 1_000))
        assertFalse(second.flush(), "a read error keeps the batch for the next try")
        assertContentEquals(good, dir.read(path), "the stored file is untouched")

        failReads = false
        dir.write(path, "{ truncated".encodeToByteArray())
        assertFalse(second.flush(), "an unparsable file is not an absent file")
        assertEquals("{ truncated", dir.read(path)!!.decodeToString())

        dir.write(path, good)
        assertTrue(second.flush())
        assertEquals(61_000L, stats(dir).totals(false).dwellMs, "stored time kept and the pending batch added once")
    }

    // ---- #33 unreadable history index ----
    @Test
    fun anUnreadableHistoryIndexIsKeptBeforeTheNewOneReplacesIt() {
        val vault = DirectoryVault(Files.createTempDirectory("fanotes-fix10-history"))
        recordNoteHistory(vault, "N.md", "one\n", "2026-10-14T12:00:00.000Z", "aa0001")
        val index = "${historyDirectory("N.md")}/index.json"
        val damaged = vault.read(index)!!.decodeToString().dropLast(40)
        vault.write(index, damaged.encodeToByteArray())
        recordNoteHistory(vault, "N.md", "two\n", "2026-10-15T00:00:00.000Z", "aa0002")
        val kept = vault.read(historyIndexUnreadablePath(historyDirectory("N.md")))
        assertNotNull(kept, "the damaged index is still on disk")
        assertEquals(damaged, kept.decodeToString())
        // A readable index is never copied.
        val other = DirectoryVault(Files.createTempDirectory("fanotes-fix10-history2"))
        recordNoteHistory(other, "N.md", "one\n", "2026-10-14T12:00:00.000Z", "aa0001")
        recordNoteHistory(other, "N.md", "two\n", "2026-10-15T00:00:00.000Z", "aa0002")
        assertNull(other.read(historyIndexUnreadablePath(historyDirectory("N.md"))))
        assertEquals(2, listNoteHistory(other, "N.md", Instant.parse("2026-10-15T00:00:00.000Z").toEpochMilli()).size)
    }

    // ---- #0 template creation ----
    @Test
    fun aTemplateFailureIsNotReportedAsAClashAndLeavesNoNoteBehind() {
        val dir = DirectoryVault(Files.createTempDirectory("fanotes-fix10-template"))
        val created = createNoteFromTemplate(NoteStore(dir), "", "Vorlage", "# Vorlage\nbody\n")
        assertIs<TemplateCreateResult.Created>(created)
        assertIs<TemplateCreateResult.Exists>(createNoteFromTemplate(NoteStore(dir), "", "Vorlage", "# Vorlage\nbody\n"))

        val failing = object : VaultIo by dir {
            override fun write(path: String, bytes: ByteArray) {
                if (bytes.decodeToString().contains("TEMPLATE-BODY")) throw java.io.IOException("disk full")
                dir.write(path, bytes)
            }
        }
        val result = createNoteFromTemplate(NoteStore(failing), "", "Andere", "# Andere\nTEMPLATE-BODY\n")
        assertIs<TemplateCreateResult.Failed>(result)
        assertFalse(dir.exists("Andere.md"), "the half-created note is removed")
        // The retry works instead of hitting a leftover.
        assertIs<TemplateCreateResult.Created>(createNoteFromTemplate(NoteStore(dir), "", "Andere", "# Andere\nok\n"))
    }

    // ---- #1 / #2 / #16 stale background work ----
    @Test
    fun aRequestDuringARunIsRunAgainAfterwards() {
        val gate = RefreshGate()
        assertTrue(gate.request())
        assertFalse(gate.request(), "a run is active: remembered, not started")
        assertTrue(gate.finished(), "another run is due")
        assertFalse(gate.finished(), "nothing was requested during the second run")
        assertTrue(gate.request(), "the gate is free again")
        gate.abandon()
        assertTrue(gate.request())
    }

    @Test
    fun resultsOfAClosedVaultOrDocumentAreNotStored() {
        assertTrue(stillCurrent("vault-a", "vault-a"))
        assertFalse(stillCurrent("vault-a", "vault-b"))
        assertFalse(stillCurrent("doc|1", null))
        assertFalse(stillCurrent(null, null))
    }

    // ---- #20 footnote after a stray backtick ----
    @Test
    fun aStrayBacktickDoesNotHideAFootnote() {
        val prepared = prepareFootnotes("don`t, see[^1]\n\n[^1]: Die Quelle")
        assertEquals(listOf("Die Quelle"), prepared.notes)
        assertTrue(prepared.body.contains("\u00031\u0003"), prepared.body)
        assertFalse(prepared.body.contains("[^1]"), prepared.body)
        // A closed code span still protects its content.
        val code = prepareFootnotes("`[^1]` und [^1]\n\n[^1]: Q")
        assertTrue(code.body.contains("`[^1]`"), code.body)
        assertTrue(code.body.contains("\u00031\u0003"), code.body)
    }

    // ---- #26 command palette ----
    @Test
    fun theCommandPaletteListsEachCommandOnce() {
        val commands = paletteCommands()
        val rows = commands.map { Triple(it.label, it.group, it.detail) }
        assertEquals(rows.distinct(), rows, "duplicate rows: ${rows.groupBy { it }.filter { it.value.size > 1 }.keys}")
        assertEquals(1, commands.count { it.label == "Unterordner anlegen" })
        assertEquals(1, commands.count { it.label == "Jetzt synchronisieren" })
        assertTrue(commands.any { it.id == "pen" } && commands.any { it.id == "sync" })
    }

    // ---- #29 search transcript ----
    @Test
    fun aMultiLineRecognitionIsNotAppendedAgainAfterEveryStroke() {
        val first = mergeRecognizedTranscript("", 0.1, "Hallo\nWelt")
        assertEquals("0.1000\tHallo Welt", first)
        assertNull(mergeRecognizedTranscript(first!!, 0.1, "Hallo\nWelt"))
        assertNull(mergeRecognizedTranscript(first, 0.4, "  hallo   WELT "))
        val grown = mergeRecognizedTranscript(first, 0.1, "Hallo\nWelt\nNeu")
        assertEquals(2, grown!!.lines().size)
    }

    // ---- #32 Zurich date ----
    @Test
    fun theSchoolDayFollowsZurichNotTheDeviceZone() {
        val late = Clock.fixed(Instant.parse("2026-12-08T23:30:00Z"), ZoneId.of("UTC"))
        assertEquals(LocalDate.parse("2026-12-09"), schoolToday(late))
        val early = Clock.fixed(Instant.parse("2026-12-08T22:30:00Z"), ZoneId.of("Pacific/Auckland"))
        assertEquals(LocalDate.parse("2026-12-08"), schoolToday(early))
    }
}
