package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AbsenceStatusTest {
    @Test fun unexcusedStatusesAreNotExcused() {
        assertFalse(isExcusedStatus("unentschuldigt"))
        assertFalse(isExcusedStatus("nicht entschuldigt"))
        assertFalse(isExcusedStatus("Nicht entschuldigt"))
        assertTrue(isExcusedStatus("entschuldigt"))
        assertTrue(isExcusedStatus("Ja"))
        assertTrue(isExcusedStatus("bewilligt"))
    }
}
