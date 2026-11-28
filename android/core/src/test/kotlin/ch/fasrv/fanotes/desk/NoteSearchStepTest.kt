package ch.fasrv.fanotes.desk

import kotlin.test.Test
import kotlin.test.assertEquals

class NoteSearchStepTest {
    @Test
    fun enterStepsForwardShiftBack() {
        assertEquals(1, noteSearchEnterStep(false, 4))
        assertEquals(-1, noteSearchEnterStep(true, 4))
        assertEquals(0, noteSearchEnterStep(false, 0))
    }
}
