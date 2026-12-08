package ch.fasrv.fanotes.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LaunchNoticeTest {
    @Test fun `a first launch applies the notice and a recreated activity does not`() {
        assertTrue(launchNoticeApplies(restored = false))
        assertFalse(launchNoticeApplies(restored = true))
    }
}
