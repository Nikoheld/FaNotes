package ch.fasrv.fanotes

import ch.fasrv.fanotes.share.ProfileException
import ch.fasrv.fanotes.share.PublicProfile
import ch.fasrv.fanotes.share.ShareException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ApplyOverviewFetchTest {
    private val publicState = ProfileState(username = "anna", claimed = true, public = true)
    private val overview = PublicProfile("anna", "https://example.test/anna", "2026-01-01", 3, 1000, "1 s", emptyList())

    @Test
    fun anUnreachableServerKeepsThePublicProfile() {
        val next = applyOverviewFetch(publicState, Result.failure(ShareException("offline")))
        assertTrue(next.public)
        assertNotNull(next.message)
    }

    @Test
    fun anErrorResponseKeepsThePublicProfile() {
        val next = applyOverviewFetch(publicState, Result.failure(ProfileException("500", 500)))
        assertTrue(next.public)
    }

    @Test
    fun aMissingPageSetsNoProfile() {
        val next = applyOverviewFetch(publicState, Result.success(null))
        assertEquals(false, next.public)
        assertNull(next.overview)
    }

    @Test
    fun aFoundPageUpdatesTheOverview() {
        val next = applyOverviewFetch(publicState, Result.success(overview))
        assertTrue(next.public)
        assertEquals(overview, next.overview)
    }

    @Test
    fun aCaptivePortalPageKeepsThePublicProfile() {
        val transport = ch.fasrv.fanotes.share.ShareTransport { ch.fasrv.fanotes.share.ShareHttpResponse(200, "<html>Login</html>") }
        val result = runCatching { ch.fasrv.fanotes.share.fetchPublicProfile(transport, "anna") }
        assertTrue(applyOverviewFetch(publicState, result).public)
    }
}
