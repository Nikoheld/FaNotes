package ch.fasrv.fanotes.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Test

/** The sign-in log lines say whether the session changed, never the session ids (they reach shared diagnostics). */
class SessionChangeLogTest {
    @Test fun saysWhatChangedWithoutTheIds() {
        assertEquals("previous=none changed=true", sessionChange("", "a1b2c3d4"))
        assertEquals("previous=set changed=true", sessionChange("a1b2c3d4", "e5f60718"))
        assertEquals("previous=set changed=false", sessionChange("a1b2c3d4", "a1b2c3d4"))
        assertFalse("a1b2c3d4" in sessionChange("a1b2c3d4", "e5f60718"))
    }
}
