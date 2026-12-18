package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class KnownSchoolTest {
    @Test
    fun aksaIsTheDefaultAndFirst() {
        assertEquals(KnownSchool.AKSA, KnownSchool.DEFAULT)
        assertEquals(KnownSchool.AKSA, KnownSchool.entries.first())
    }

    @Test
    fun everyAddressIsWhatTheSignInAccepts() {
        for (school in KnownSchool.entries) {
            val normal = when (school.provider) {
                SchoolProvider.SCHULNETZ -> normalizeSchoolBase(school.baseUrl)?.takeIf { usesWebsiteSession(it) }
                SchoolProvider.TAM -> tamSchoolRoot(school.baseUrl)
            }
            assertEquals(school.baseUrl, normal, school.code)
        }
        assertEquals(AKSA_SCHULNETZ_BASE, KnownSchool.AKSA.baseUrl)
    }

    @Test
    fun codesReadBack() {
        assertEquals(KnownSchool.TBZ, KnownSchool.of(" tbz "))
        assertNull(KnownSchool.of("other"))
        assertNull(KnownSchool.of(null))
    }
}
