package ch.fasrv.fanotes.vault

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import kotlin.test.Test

class NoteGateTest {
    private val note = setOf("Bio/Zelle 2.md", "Bio/Zelle 2.famd")

    @Test
    fun whileEverythingIsHeldNoNoteIsTaken() {
        val gate = NoteGate()
        gate.holdingAll {
            assertFalse(gate.convert(note) { false })
        }
        assertTrue("released afterwards", gate.convert(note) { false })
        gate.converted()
    }

    @Test
    fun aFailedChangeReleasesItsHold() {
        val gate = NoteGate()
        runCatching { gate.holdingAll { error("synthetic") } }
        runCatching { gate.holding("Bio/Zelle 2.md") { error("synthetic") } }
        assertTrue(gate.convert(note) { false })
        gate.converted()
    }
}
