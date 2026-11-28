package ch.fasrv.fanotes.sync

import kotlin.test.Test
import kotlin.test.assertEquals

class SyncChipTextTest {
    private val id: (String) -> String = { it }

    @Test
    fun pendingChangesShowWhenIdleOrOffline() {
        assertEquals("Synchron", syncChipText(SyncPublicState(status = SyncStatus.IDLE), id))
        assertEquals("Offline · Wartet 3", syncChipText(SyncPublicState(status = SyncStatus.OFFLINE, pendingLocal = 3), id))
        assertEquals("Synchron · Wartet 1", syncChipText(SyncPublicState(status = SyncStatus.IDLE, pendingLocal = 1), id))
    }

    @Test
    fun errorsStayShortAndProgressIsKept() {
        assertEquals("Sync-Fehler", syncChipText(SyncPublicState(status = SyncStatus.ERROR, error = "java.net.UnknownHostException: x"), id))
        val syncing = SyncPublicState(status = SyncStatus.SYNCING, progress = SyncProgress("push", 2, 5), pendingLocal = 3)
        assertEquals("Senden 2/5", syncChipText(syncing, id))
    }

    @Test
    fun translatesFixedPhrasesOnly() {
        val en = mapOf("Offline" to "Offline", "Wartet" to "Pending")
        assertEquals("Offline · Pending 2", syncChipText(SyncPublicState(status = SyncStatus.OFFLINE, pendingLocal = 2)) { en[it] ?: it })
    }
}
