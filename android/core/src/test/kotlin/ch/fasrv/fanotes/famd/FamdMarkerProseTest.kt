package ch.fasrv.fanotes.famd

import kotlin.test.Test
import kotlin.test.assertEquals

class FamdMarkerProseTest {
    @Test fun proseNamingTheMarkerIsAPresentNoteNotAnUnreadableOne() {
        val prose = "# Notes on the format\n\nThe file starts with fanotes-famd:v2 or fanotes-famd:v1 and a chars= field.\n".encodeToByteArray()
        assertEquals(NoteSyncKind.PRESENT, noteSyncKind("Format.md", prose))
        assertEquals(NoteSyncKind.PRESENT, noteSyncKind("Format.famd", prose))
    }

    @Test fun aTruncatedRealHeaderStaysUnreadable() {
        val cut = "Text\n<!-- fanotes-famd:v1 chars=900 -->\n{\"ink\":".encodeToByteArray()
        assertEquals(NoteSyncKind.UNREADABLE, noteSyncKind("Cut.famd", cut))
    }
}
