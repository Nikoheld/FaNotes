package ch.fasrv.fanotes.companion

import android.app.Application
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = Application::class)
class GradeLedgerClaimTest {
    private val context get() = ApplicationProvider.getApplicationContext<Application>()

    @Test fun `a grade is claimed once and a second claim is a duplicate`() {
        assertTrue(CompanionAlerts.claimGradeKeys(context, "claim-a", listOf("c:1", "l:1")))
        assertFalse(CompanionAlerts.claimGradeKeys(context, "claim-a", listOf("c:1")))
        assertTrue(CompanionAlerts.claimGradeKeys(context, "claim-a", listOf("c:2")))
    }

    @Test fun `claims made at the same time keep every key`() {
        val pool = Executors.newFixedThreadPool(8)
        val start = CountDownLatch(1)
        val results = (0 until 40).map { index -> pool.submit<Boolean> { start.await(); CompanionAlerts.claimGradeKeys(context, "claim-b", listOf("c:$index")) } }
        start.countDown()
        assertEquals(40, results.count { it.get() })
        pool.shutdown()
        assertEquals(40, readGradeLedger(context, "claim-b")?.size)
    }
}
