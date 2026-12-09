package ch.fasrv.fanotes

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class KeepTypedUsernameTest {
    @Test
    fun theUsernameTypedDuringTheRequestSurvivesTheSave() {
        val snapshot = ProfileState(username = "alt", claimed = true, public = false, busy = true)
        val result = snapshot.copy(public = true, busy = false, message = "Profil ist öffentlich.")
        val typedMeanwhile = snapshot.copy(username = "neuer-name")
        val saved = keepTypedUsername(result, typedMeanwhile)
        assertEquals("neuer-name", saved.username)
        assertTrue(saved.public)
        assertEquals("Profil ist öffentlich.", saved.message)
    }
}
