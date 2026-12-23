package ch.fasrv.fanotes

import org.junit.Assert.assertEquals
import org.junit.Test

class AutosaveLimitUnitTest {
    private var clock = 0L
    private val limit = AutosaveLimit { clock }

    /** Changes every [every] ms; the time of each save when a save takes [saveMs]. */
    private fun savesWhileChanging(every: Long, forMs: Long, saveMs: Long = 0): List<Long> {
        val saves = ArrayList<Long>()
        while (clock < forMs) {
            val wait = limit.changed(750)
            if (wait < every) {
                saves += clock + wait
                limit.taken()
                limit.wrote(saveMs)
            }
            clock += every
        }
        return saves
    }

    @Test
    fun aPauseStillSavesAfterTheShortWait() {
        assertEquals(750L, limit.changed(750))
        clock = 5_000
        assertEquals(750L, limit.changed(750))
    }

    @Test
    fun nonstopChangesAreSavedAtTheLimit() {
        assertEquals(listOf(10_000L, 20_500L, 31_000L), savesWhileChanging(every = 500, forMs = 35_000))
    }

    @Test
    fun aNoteThatIsSlowToWriteIsWrittenLessOften() {
        assertEquals(listOf(10_000L, 26_500L, 43_000L), savesWhileChanging(every = 500, forMs = 45_000, saveMs = 4_000))
        limit.taken()
        limit.wrote(60_000)
        limit.changed(750)
        clock += AutosaveLimit.LONGEST_LIMIT_MS
        assertEquals(0L, limit.changed(750))
    }

    @Test
    fun aFailedSaveDoesNotMakeEveryFollowingChangeSaveAtOnce() {
        limit.changed(750)
        clock = 10_000
        assertEquals(0L, limit.changed(750))
        limit.taken()
        clock = 10_100
        assertEquals(750L, limit.changed(750))
    }
}
