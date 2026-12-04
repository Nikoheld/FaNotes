package ch.fasrv.fanotes.companion

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DebouncedSaveTest {
    @Test
    fun aNewEditDuringARunningSaveDoesNotCancelIt() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val started = AtomicInteger()
        val finished = AtomicInteger()
        val debounce = DebouncedSave(scope, waitMs = 10) {
            started.incrementAndGet()
            delay(300) // the write on IO
            finished.incrementAndGet()
        }
        debounce.schedule()
        withTimeout(5_000) { while (started.get() == 0) delay(5) }
        debounce.schedule() // a new stroke while the first save is writing
        delay(600)
        assertTrue("the running save finished", finished.get() >= 1)
        assertEquals("every started save finished", started.get(), finished.get())
        scope.cancel()
    }

    @Test
    fun aNewEditWhileWaitingOnlyRestartsTheWait() = runBlocking {
        val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
        val saves = AtomicInteger()
        val debounce = DebouncedSave(scope, waitMs = 150) { saves.incrementAndGet() }
        debounce.schedule(); delay(50); debounce.schedule(); delay(50); debounce.schedule()
        delay(500)
        assertEquals(1, saves.get())
        scope.cancel()
    }
}
