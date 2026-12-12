package ch.fasrv.fanotes.companion

import ch.fasrv.fanotes.schulnetz.demoSnapshot
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class DemoModeTest {
    @Test fun theDemoNeverLooksLikeAMissingTimetable() {
        val today = LocalDate.parse("2026-11-13")
        assertFalse(timetableMissing(demoSnapshot(today), linked = true, today = today))
    }

    @Test fun onlyDummyAndDummyOpenThePreview() {
        assertTrue(isPreviewLogin("dummy", "dummy"))
        // Keyboards capitalise the first letter and add a space after a suggestion.
        assertTrue(isPreviewLogin("Dummy ", "dummy"))
        assertFalse(isPreviewLogin("dummy", "Dummy1"))
        assertFalse(isPreviewLogin("dummy", ""))
        assertFalse(isPreviewLogin("dummy@example.ch", "dummy"))
        assertFalse(isPreviewLogin("", ""))
    }
}
