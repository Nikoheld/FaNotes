package ch.fasrv.fanotes.companion

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.test.advanceTimeBy
import kotlinx.coroutines.test.currentTime
import kotlinx.coroutines.test.runTest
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

    /** The editors' shape: one writer at a time, each save takes the newest revision. Virtual time only. */
    private class Editor(var writeMs: Long = 0, var fails: Boolean = false) {
        var revision = 0
        var stored = 0
        var started = 0
        var finished = 0
        val savedAt = ArrayList<Long>()
    }

    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private fun kotlinx.coroutines.test.TestScope.debounce(editor: Editor): DebouncedSave {
        val mutex = Mutex()
        lateinit var debounce: DebouncedSave
        debounce = DebouncedSave(this, now = { currentTime }) {
            mutex.withLock {
                if (editor.stored == editor.revision) return@withLock
                val target = editor.revision
                editor.started++
                debounce.write { delay(editor.writeMs) }
                editor.finished++
                editor.savedAt += currentTime
                if (!editor.fails) editor.stored = target
            }
        }
        return debounce
    }

    /** An edit every [every] ms; returns the longest time one was not stored. */
    @OptIn(kotlinx.coroutines.ExperimentalCoroutinesApi::class)
    private fun kotlinx.coroutines.test.TestScope.write(editor: Editor, debounce: DebouncedSave, edits: Int, every: Long = 200): Long {
        val madeAt = ArrayList<Long>()
        var longest = 0L
        repeat(edits) {
            editor.revision++
            madeAt += currentTime
            debounce.schedule()
            advanceTimeBy(every)
            madeAt.getOrNull(editor.stored)?.let { longest = maxOf(longest, currentTime - it) }
        }
        return longest
    }

    @Test
    fun editsWithoutAPauseAreSavedWithinTheLimit() = runTest {
        val editor = Editor()
        val longest = write(editor, debounce(editor), edits = 300)
        assertTrue("an edit was not stored for $longest ms", longest <= 10_200)
        assertTrue("${editor.started} saves in 60 s", editor.started in 5..7)
    }

    @Test
    fun anEditDuringASlowSaveIsStoredByALaterOneAndNoSaveIsCancelled() = runTest {
        val editor = Editor(writeMs = 3_000)
        val longest = write(editor, debounce(editor), edits = 300)
        // At the latest 10 s until the first save, then 4 x the write; plus the write itself.
        assertTrue("an edit was not stored for $longest ms", longest <= 12_000 + 3_000 + 200)
        advanceTimeBy(10_000)
        assertEquals(editor.revision, editor.stored)
        assertEquals(editor.started, editor.finished)
        val gaps = editor.savedAt.zipWithNext { a, b -> b - a }
        assertTrue("saves follow each other without a break: $gaps", gaps.dropLast(1).all { it >= 12_000 })
    }

    @Test
    fun aFailedSaveDoesNotRetryInATightLoop() = runTest {
        val editor = Editor(fails = true)
        write(editor, debounce(editor), edits = 300)
        assertTrue("${editor.started} tries in 60 s", editor.started in 5..7)
    }
}
