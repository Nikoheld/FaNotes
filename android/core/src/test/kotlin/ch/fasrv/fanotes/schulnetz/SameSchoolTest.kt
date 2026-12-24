package ch.fasrv.fanotes.schulnetz

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class SameSchoolTest {
    @Test fun aLeadingWwwDoesNotMakeASecondSchool() {
        val school = "https://www.schulnetz-ag.ch/aksa"
        assertTrue(sameSchool(school, "https://schulnetz-ag.ch/aksa"))
        assertTrue(sameSchool("https://Schulnetz-AG.ch//aksa/index.php", school))
        assertFalse(sameSchool(school, "https://schulnetz-ag.ch/aksb"))
        assertFalse(sameSchool(school, "https://www2.schulnetz-ag.ch/aksa"))
        assertFalse(sameSchool("https://schulnetz-ag.ch/aksa", "https://schulnetz-ag.ch/www.aksa"))
    }
}
