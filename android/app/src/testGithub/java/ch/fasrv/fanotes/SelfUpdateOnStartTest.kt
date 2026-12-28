package ch.fasrv.fanotes

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Every start on a test emulator asked the real GitHub twice; one address has 60 requests an hour for everything. */
class SelfUpdateOnStartTest {
    @Test
    fun `an emulator and Robolectric do not look for updates by themselves, a tablet does`() {
        assertTrue(isTestDevice("robolectric", "robolectric"))
        assertTrue(isTestDevice("google/sdk_gphone64_x86_64/emu64xa:15/AE3A/1:userdebug/dev-keys", "ranchu"))
        assertTrue(isTestDevice("generic", "goldfish"))
        assertFalse(isTestDevice("samsung/gts9xx/gts9:15/AP3A/1:user/release-keys", "qcom"))
        assertFalse(isTestDevice(null, null))
    }
}
