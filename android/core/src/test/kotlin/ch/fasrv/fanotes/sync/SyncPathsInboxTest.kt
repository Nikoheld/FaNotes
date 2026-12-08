package ch.fasrv.fanotes.sync

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SyncPathsInboxTest {
    @Test
    fun theSharedInboxStaysOutOfTheOwnCloud() {
        assertFalse(isSyncablePath("Mit mir geteilt/Notiz.md"))
        assertTrue(isSyncablePath("Mit mir geteilt am Montag/Notiz.md"))
        assertTrue(isSyncablePath("Mathe/Mit mir geteilt/Notiz.md"))
    }
}
