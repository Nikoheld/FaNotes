package ch.fasrv.fanotes.schulnetz

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class RefreshPolicyTest {
    private val now = 1_800_000_000_000L

    @Test
    fun openingTheAppSyncsAtOnceButNotTwiceWithinThirtySeconds() {
        assertTrue(foregroundSyncDue(lastSuccessAt = 0L, now = now, inFlight = false))
        assertFalse(foregroundSyncDue(now - 10_000, now, inFlight = false))
        assertFalse(foregroundSyncDue(now - 29_999, now, inFlight = false))
        assertTrue(foregroundSyncDue(now - FOREGROUND_DEBOUNCE_MS, now, inFlight = false))
        // A sync already running is not started again.
        assertFalse(foregroundSyncDue(now - 120_000, now, inFlight = true))
        // A clock that went back never blocks syncing.
        assertTrue(foregroundSyncDue(now + 60_000, now, inFlight = false))
    }

    @Test
    fun theAppReadsSchulnetzItselfOnlyWhenTheServerCopyIsOldOrItsOwnReadIs() {
        val fresh = now - 2 * 60_000
        // Server copy fresh, own read recent: the server's copy is enough.
        assertFalse(ownReadDue(serverLinked = true, serverFetchedAt = fresh, serverNeedsReauth = false, lastOwnReadAt = now - 5 * 60_000, now = now))
        // Opening the app every half hour or hour does not read Schulnetz again while the server copy is fresh.
        assertFalse(ownReadDue(true, fresh, false, now - 60 * 60_000, now))
        assertFalse(ownReadDue(true, fresh, false, now - 5 * 3_600_000L, now))
        // Server copy old, unknown, or the server needs a new sign-in.
        assertTrue(ownReadDue(true, now - SERVER_FRESH_MS, false, now - 60_000, now))
        assertTrue(ownReadDue(true, 0L, false, now - 60_000, now))
        assertTrue(ownReadDue(true, fresh, true, now - 60_000, now))
        // The app's own read is old: a safety net a few times a day.
        assertTrue(ownReadDue(true, fresh, false, now - OWN_READ_EVERY_MS, now))
        assertTrue(ownReadDue(true, fresh, false, 0L, now))
        // Without a server link the app is the only reader: at most once a minute, as before.
        assertFalse(ownReadDue(false, 0L, false, now - 30_000, now))
        assertTrue(ownReadDue(false, 0L, false, now - LOCAL_READ_EVERY_MS, now))
    }

    @Test
    fun theBackgroundCheckIsRareAndNeverBelowWorkManagersMinimum() {
        assertEquals(240L, backgroundCheckMinutes(BackgroundMode.NORMAL, pushReady = true))
        assertEquals(30L, backgroundCheckMinutes(BackgroundMode.NORMAL, pushReady = false))
        assertEquals(480L, backgroundCheckMinutes(BackgroundMode.SAVER, pushReady = true))
        assertEquals(120L, backgroundCheckMinutes(BackgroundMode.SAVER, pushReady = false))
        for (mode in BackgroundMode.entries) for (push in listOf(true, false)) {
            val minutes = backgroundCheckMinutes(mode, push)
            assertTrue(minutes >= 15, "$mode $push")
            val flex = backgroundFlexMinutes(minutes)
            assertTrue(flex in 5..minutes / 2, "$mode $push flex $flex")
        }
        assertEquals(6, backgroundChecksPerDay(BackgroundMode.NORMAL, true))
        assertEquals(3, backgroundChecksPerDay(BackgroundMode.SAVER, true))
        // Normal is the default; an unknown stored value falls back to it.
        assertEquals(BackgroundMode.NORMAL, BackgroundMode.of(null))
        assertEquals(BackgroundMode.NORMAL, BackgroundMode.of("turbo"))
        assertEquals(BackgroundMode.SAVER, BackgroundMode.of("saver"))
    }

    @Test
    fun aChangeIsShownOnceWhetherThePushOrTheAppsOwnReadBringsItFirst() {
        // The app's own read and the server produce the same id for the same school change.
        val before = SchulnetzSnapshot(absences = emptyList(), absenceParser = ABSENCE_PARSER_VERSION)
        val report = SchoolAbsence("abs-open-1", "10.11.2026", "10.11.2026", "10:30", "11:15", "mat 2.1", "", false, false, "offen", pending = true)
        val after = before.copy(absences = listOf(report), absenceQuota = 30.0, absenceRemaining = 30.0)
        val local = diffSnapshots(before, after, today = LocalDate.of(2026, 11, 10)).single { it.category == "absence" }
        assertEquals("absence:abs-open-1", local.id)
        // The open-absence estimate from beta.21 is still in the notice.
        assertTrue(local.body.contains("geschätzt 2 Punkte"), local.body)
        val ledger = NoticeLedger()
        assertTrue(ledger.firstTime("absence:abs-open-1"))   // the push arrived first
        assertFalse(ledger.firstTime(local.id))               // the app's own read brings the same change
        assertFalse(ledger.firstTime(""))
    }

    @Test
    fun theLedgerKeepsTheNewestIds() {
        val ledger = NoticeLedger(cap = 3)
        listOf("a", "b", "c", "d").forEach { assertTrue(ledger.firstTime(it)) }
        assertEquals(listOf("b", "c", "d"), ledger.ids())
        // The oldest was dropped and could show again; the newest never do.
        assertFalse(ledger.firstTime("d"))
        assertTrue(NoticeLedger(listOf("x", "y")).ids() == listOf("x", "y"))
    }

    @Test
    fun serverReadFirstNeedsALinkedWorkingSchulnetzServer() {
        assertTrue(serverReadFirst(serverLinked = true, serverNeedsReauth = false, schulnetz = true))
        assertFalse(serverReadFirst(serverLinked = false, serverNeedsReauth = false, schulnetz = true))
        assertFalse(serverReadFirst(serverLinked = true, serverNeedsReauth = true, schulnetz = true))
        assertFalse(serverReadFirst(serverLinked = true, serverNeedsReauth = false, schulnetz = false))
    }

    @Test
    fun theSnapshotIsSkippedOnlyForAKnownEqualRevision() {
        assertFalse(serverSnapshotNeeded(7, 7))
        assertTrue(serverSnapshotNeeded(8, 7))
        assertTrue(serverSnapshotNeeded(0, 0))
        assertTrue(serverSnapshotNeeded(7, 0))
        assertTrue(serverSnapshotNeeded(0, 7))
    }

    @Test
    fun onlyTheStaleOrMissingServerReasonsAreUrgent() {
        val now = 10_000_000_000L
        val min = 60_000L
        // Night: the server grade-checked, but its full copy is 12 minutes old.
        assertTrue(ownReadUrgent(true, now - 12 * min, false, now))
        // The server copy is fresh and only the app's own read is 7 hours old: due, not urgent.
        assertTrue(ownReadDue(true, now - 3 * min, false, now - 7 * 60 * min, now))
        assertFalse(ownReadUrgent(true, now - 3 * min, false, now))
        assertTrue(ownReadUrgent(false, now - 3 * min, false, now))
        assertTrue(ownReadUrgent(true, now - 3 * min, true, now))
        assertTrue(ownReadUrgent(true, 0L, false, now))
    }
}
