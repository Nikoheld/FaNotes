package ch.fasrv.fanotes.companion

import java.io.IOException
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class Fix9CompanionTest {
    @get:Rule val tmp = TemporaryFolder()

    @Test fun textTabReloadsOnlyWhenTheNoteWasLoadedAgain() {
        assertFalse(textTabNeedsReload(1, 1))
        assertTrue(textTabNeedsReload(1, 2))
    }

    @Test fun unsavedTextIsKeptAndReplacedAtomically() {
        val recovery = TextRecovery(tmp.newFolder("rec"))
        assertNull(recovery.read("a/b.txt"))
        recovery.write("a/b.txt", "first")
        recovery.write("/a/b.txt", "second äö")
        assertEquals("second äö", recovery.read("a/b.txt"))
        assertEquals(1, recovery.fileFor("a/b.txt").parentFile!!.listFiles()!!.size)
    }

    @Test fun indexPassWaitsForBootBeforeRunning() = runBlocking {
        val order = mutableListOf<String>()
        val more = runIndexPassAfterBoot({ order += "boot" }) { order += "pass"; false }
        assertEquals(listOf("boot", "pass"), order)
        assertFalse(more)
    }

    @Test fun indexPassDoesNotRunWhenBootFails() = runBlocking {
        var ran = false
        val more = runIndexPassAfterBoot({ throw IOException("boot") }) { ran = true; false }
        assertFalse(ran); assertTrue(more)
    }

    @Test fun failureIsReportedNotThrown() = runBlocking {
        var seen: Exception? = null
        val ok = reportFailure({ seen = it }) { throw IOException("disk full") }
        assertFalse(ok)
        assertTrue(seen is IOException)
        assertTrue(reportFailure({ fail("no failure") }) { })
    }

    @Test fun cancellationStillPropagates() {
        try { runBlocking { reportFailure({ fail("not a failure") }) { throw CancellationException("x") } }; fail("swallowed") }
        catch (_: CancellationException) { }
    }
}
