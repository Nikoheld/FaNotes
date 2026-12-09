package ch.fasrv.fanotes

import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DiskWriteGateTest {
    @Test
    fun anIdleGateReturnsAtOnce() {
        assertTrue(DiskWriteGate().awaitIdle(2_000))
    }

    @Test
    fun aRunningWriteIsWaitedForUntilItEnds() {
        val gate = DiskWriteGate()
        val ticket = gate.begin()
        val started = CountDownLatch(1)
        val thread = Thread { started.await(); Thread.sleep(100); ticket.end() }
        thread.start()
        started.countDown()
        assertTrue(gate.awaitIdle(5_000))
        thread.join()
    }

    @Test
    fun theWaitNeverLastsLongerThanTheLimit() {
        val gate = DiskWriteGate()
        gate.begin() // never ends: a stuck disk
        val t0 = System.nanoTime()
        assertFalse(gate.awaitIdle(300))
        val ms = (System.nanoTime() - t0) / 1_000_000
        assertTrue("waited $ms ms", ms in 250..1_500)
    }

    @Test
    fun endingATicketTwiceCountsOnce() {
        val gate = DiskWriteGate()
        val a = gate.begin()
        val b = gate.begin()
        a.end(); a.end()
        assertFalse("b still runs", gate.awaitIdle(50))
        b.end()
        assertTrue(gate.awaitIdle(50))
        assertEquals(2_000L, DiskWriteGate.STOP_WAIT_MS)
    }
}
