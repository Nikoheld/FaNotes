package ch.fasrv.fanotes.companion

import java.io.File
import java.nio.file.Files
import javax.crypto.AEADBadTagException
import org.junit.Test
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue

/** Connection secrets: an unreadable file is never replaced by one that holds only the new entry (beta 8 #22). */
class SealedSecretFileTest {
    private var mode = "ok"
    private val file: File = File(Files.createTempDirectory("fanotes-secrets").toFile(), "connection-secrets.bin")
    private val store = SealedSecretFile(
        file,
        seal = { plain -> ByteArray(12) { 1 } + plain.reversedArray() },
        unseal = { sealed ->
            when (mode) {
                "transient" -> throw java.security.KeyStoreException("keystore busy")
                "badtag" -> throw AEADBadTagException("wrong key")
                else -> sealed.copyOfRange(12, sealed.size).reversedArray()
            }
        },
    )

    @Test
    fun aTransientReadFailureKeepsTheOtherSecrets() {
        assertTrue(store.put("web-session", "cookie"))
        assertTrue(store.put("guest", "identity"))
        val before = file.readBytes()
        mode = "transient"
        assertNull(store.read())
        assertFalse("no write while the file cannot be read", store.put("tam-ics", "https://x/rest/ics/a"))
        assertTrue(before.contentEquals(file.readBytes()))
        mode = "ok"
        assertTrue(store.put("tam-ics", "https://x/rest/ics/a"))
        assertEquals(mapOf("web-session" to "cookie", "guest" to "identity", "tam-ics" to "https://x/rest/ics/a"), store.read())
    }

    @Test
    fun aFileTheKeyCanNeverOpenIsKeptAsACopyAndReplaced() {
        assertTrue(store.put("web-session", "cookie"))
        val old = file.readBytes()
        mode = "badtag"
        assertTrue(store.put("guest", "identity"))
        assertTrue(old.contentEquals(File(file.parentFile, file.name + ".unreadable").readBytes()))
        mode = "ok"
        assertEquals(mapOf("guest" to "identity"), store.read())
    }

    @Test
    fun aMissingFileIsEmptyAndTheLastRemovalDeletesIt() {
        assertEquals(emptyMap<String, String>(), store.read())
        assertTrue(store.put("a", "1"))
        assertTrue(store.put("a", null))
        assertFalse(file.exists())
    }
}
